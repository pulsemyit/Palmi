//! Activité d'un appareil (issue #456) : réunion des tables métier et du journal d'audit, action
//! groupée vue sur chaque appareil, droit de lire le journal, cloisonnement, bornes, et mesure sur un
//! journal de 200 000 entrées. Job `rust-db`.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use std::time::Instant;

use common::*;
use rmm_protocol::command::{CommandFinished, CommandStatus, ExecContext, Shell};
use rmm_protocol::help::HelpOrigin;
use rmm_server_core::repo::activity::{
    ActivityAction, ActivityActor, ActivityEntry, ActivityFilter, ActivityKind, ActivityOutcome,
    RebootCancelScripts,
};
use rmm_server_core::repo::ai_actions::{AiActionTargets, NewAiActionRequest};
use rmm_server_core::repo::commands::NewCommandJob;
use rmm_server_core::repo::deployments::{
    DeploymentPayload, DeploymentTargets, NewDeployment, TargetClaim, TargetOutcome,
};
use rmm_server_core::repo::help_requests::HelpCloseReason;
use rmm_server_core::repo::packages::{NewPackage, NewPackageVersion, PackageKind};
use rmm_server_core::repo::scheduled_tasks::{ManualRun, NewScheduledTask, ScheduledTargets};
use rmm_server_core::repo::scripts::NewScript;
use rmm_server_core::repo::terminal_recordings::NewTerminalRecording;
use rmm_server_core::store::StoredFile;
use rmm_server_core::{AuditEvent, Database, MachineId, OrgRole, OrgScope, Outcome, PageRequest};
use serde_json::{Value, json};
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

/// Avec le journal, comme pour qui a le droit de le lire.
fn full() -> ActivityFilter {
    ActivityFilter {
        journal: true,
        ..ActivityFilter::default()
    }
}

fn only(kind: ActivityKind) -> ActivityFilter {
    ActivityFilter {
        kind: Some(kind),
        ..full()
    }
}

async fn activity(
    db: &Database,
    scope: &OrgScope,
    machine: MachineId,
    filter: &ActivityFilter,
) -> Vec<ActivityEntry> {
    db.list_machine_activity(scope, machine, filter, PageRequest::first(200))
        .await
        .expect("activité")
        .items
}

fn script(machines: Vec<MachineId>, body: &str) -> NewCommandJob {
    NewCommandJob {
        shell: Shell::PowerShell,
        context: ExecContext::System,
        script: body.into(),
        parameters: Vec::new(),
        script_id: None,
        timeout_secs: 60,
        max_output_bytes: 1024,
        machines,
    }
}

fn patches(machines: Vec<MachineId>) -> NewDeployment {
    NewDeployment {
        name: "Correctifs de décembre".into(),
        payload: DeploymentPayload::WindowsUpdates(Vec::new()),
        targets: DeploymentTargets::Machines(machines),
        start_at: None,
        expires_at: None,
        maintenance_window: None,
        max_concurrency: None,
        max_attempts: None,
        timeout_secs: None,
    }
}

async fn audit(
    db: &Database,
    scope: &OrgScope,
    machine: MachineId,
    action: &'static str,
    outcome: Outcome,
    details: Value,
) {
    db.record_audit(
        scope,
        AuditEvent::new(action)
            .target("machine", machine)
            .outcome(outcome)
            .details(details),
    )
    .await
    .expect("audit");
}

/// Entrée de session datée, que [`audit`] ne permet pas : il écrit toujours « maintenant ».
async fn session_audit(
    scope: &OrgScope,
    machine: MachineId,
    action: &str,
    session: Uuid,
    at: OffsetDateTime,
) {
    sqlx::query(
        "INSERT INTO rmm.audit_log (organization_id, occurred_at, actor_kind, actor_id, action, \
                                    target_kind, target_id, outcome, details) \
         VALUES ($1, $2, 'user', $3, $4, 'machine', $5, 'success', $6)",
    )
    .bind(scope.org_id().as_str())
    .bind(at)
    .bind(scope.actor().id())
    .bind(action)
    .bind(machine.to_string())
    .bind(json!({ "session_id": session }))
    .execute(&pool().await)
    .await
    .expect("entrée datée");
}

async fn pool() -> sqlx::PgPool {
    let url = std::env::var("DATABASE_URL").expect("DATABASE_URL");
    sqlx::PgPool::connect(&url).await.expect("connexion")
}

/// Le journal n'a qu'une entrée pour l'ordre entier : filtré par appareil, il ne rend rien. L'activité
/// le montre sur chacun, avec l'issue de cet appareil.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_script_lance_sur_quarante_appareils_apparait_sur_chacun() {
    let db = database().await;
    let org = random_org();
    let scope = owner(&org);
    let group = group(&db, &scope, "Siège").await;
    let mut machines = Vec::new();
    for i in 0..40 {
        let session = enrolled_machine(&db, &scope, &group, &format!("PC-{i:02}")).await;
        machines.push(session.machine.id);
    }
    let job = db
        .create_command_job(&scope, script(machines.clone(), "\n  Get-Date\nexit 0"))
        .await
        .expect("exécution")
        .job;
    for (machine, code) in [(machines[0], 0), (machines[1], 3)] {
        db.finish_command(
            &scope,
            machine,
            &CommandFinished {
                job_id: job.id,
                status: CommandStatus::Completed { exit_code: code },
                context: ExecContext::System,
                started_at: OffsetDateTime::now_utc(),
                duration_ms: 1_500,
                output_truncated: false,
            },
        )
        .await
        .expect("fin");
    }
    db.create_deployment(&scope, patches(machines.clone()), OffsetDateTime::now_utc())
        .await
        .expect("déploiement");

    for (i, machine) in machines.iter().enumerate() {
        let scripts = activity(&db, &scope, *machine, &only(ActivityKind::Script)).await;
        assert_eq!(scripts.len(), 1, "appareil {i}");
        assert_eq!(scripts[0].execution_id, Some(job.id.0));
        assert_eq!(scripts[0].label.as_deref(), Some("Get-Date"));
        assert_eq!(scripts[0].actor, ActivityActor::User(scope.actor().id()));
        let expected = match i {
            0 => ActivityOutcome::Succeeded,
            1 => ActivityOutcome::Failed,
            _ => ActivityOutcome::Pending,
        };
        assert_eq!(scripts[0].outcome, expected, "appareil {i}");
        let patched = activity(&db, &scope, *machine, &only(ActivityKind::Patch)).await;
        assert_eq!(patched.len(), 1, "appareil {i}");
        assert_eq!(patched[0].label.as_deref(), Some("Correctifs de décembre"));
        assert!(patched[0].deployment_id.is_some());
    }

    // Preuve que la source « journal filtré par appareil » mentirait par omission.
    let filter = rmm_server_core::AuditFilter {
        target_kind: Some("machine".into()),
        target_id: Some(machines[0].to_string()),
        action: Some("command.".into()),
        ..Default::default()
    };
    let journal = db
        .list_audit_filtered(&scope, &filter, PageRequest::first(200))
        .await
        .expect("journal");
    assert!(journal.items.is_empty(), "{:?}", journal.items);
}

/// Un passage planifié lancé à la main garde sa tâche et porte la personne qui l'a lancé (#460).
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_passage_lance_a_la_main_garde_sa_tache_et_son_auteur() {
    let db = database().await;
    let scope = owner(&random_org());
    let siege = group(&db, &scope, "Siège").await;
    let machine = enrolled_machine(&db, &scope, &siege, "PC-TACHE")
        .await
        .machine
        .id;
    let library = db
        .create_script(
            &scope,
            NewScript {
                name: "Nettoyage".into(),
                description: String::new(),
                shell: Shell::PowerShell,
                body: "Get-Process".into(),
                parameters: Vec::new(),
            },
        )
        .await
        .expect("script");
    let task = db
        .create_scheduled_task(
            &scope,
            NewScheduledTask {
                name: "Nettoyage du lundi".into(),
                script_id: library.id,
                targets: ScheduledTargets::Machines(vec![machine]),
                context: ExecContext::System,
                cron: "0 7 * * 1".into(),
                timezone: "Europe/Paris".into(),
                catchup_minutes: 60,
                timeout_secs: 60,
                maintenance_window_id: None,
                enabled: true,
            },
            OffsetDateTime::now_utc(),
        )
        .await
        .expect("tâche");
    let run = db
        .run_scheduled_task_now(&scope, task.id, OffsetDateTime::now_utc())
        .await
        .expect("lancement");
    let ManualRun::Created(job) = run else {
        panic!("passage non créé : {run:?}");
    };
    let entries = activity(&db, &scope, machine, &full()).await;
    assert_eq!(entries.len(), 1, "{entries:?}");
    assert_eq!(entries[0].execution_id, Some(job.0));
    assert_eq!(entries[0].scheduled_task_id, Some(task.id.0));
    assert_eq!(entries[0].actor, ActivityActor::User(scope.actor().id()));
    assert_eq!(entries[0].outcome, ActivityOutcome::Pending);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn les_sessions_les_fichiers_et_le_groupe_viennent_du_journal() {
    let db = database().await;
    let org = random_org();
    let scope = owner(&org);
    let first = group(&db, &scope, "Siège").await;
    let second = group(&db, &scope, "Atelier").await;
    let machine = enrolled_machine(&db, &scope, &first, "PC-SESSIONS")
        .await
        .machine
        .id;
    let ok = Outcome::Success;

    // Terminal enregistré, clos par le relais.
    let terminal = Uuid::new_v4();
    db.create_terminal_recording(
        &scope,
        &NewTerminalRecording {
            id: terminal,
            machine_id: machine,
            opened_at: OffsetDateTime::now_utc(),
            shell: Shell::PowerShell,
            context: ExecContext::System,
            cols: 80,
            rows: 24,
        },
    )
    .await
    .expect("enregistrement");
    let open = json!({ "session_id": terminal, "recorded": true });
    audit(&db, &scope, machine, "terminal.open", ok, open).await;
    let close = json!({ "session_id": terminal, "agent_attached": true, "duration_ms": 65_000 });
    audit(&db, &scope, machine, "terminal.close", ok, close).await;

    // Prise en main par un agent IA, refusée au poste : l'agent n'a jamais rejoint la session.
    let refused = Uuid::new_v4();
    let open = json!({ "session_id": refused, "via": "mcp" });
    audit(&db, &scope, machine, "desktop.open", ok, open).await;
    let close = json!({ "session_id": refused, "agent_attached": false, "duration_ms": 10 });
    audit(&db, &scope, machine, "desktop.close", ok, close).await;
    // Prise en main sans fin au journal, puis une autre sur une machine hors ligne.
    let open = json!({ "session_id": Uuid::new_v4() });
    audit(&db, &scope, machine, "desktop.open", ok, open).await;
    let offline = json!({ "reason": "machine_offline" });
    audit(
        &db,
        &scope,
        machine,
        "desktop.open",
        Outcome::Failure,
        offline,
    )
    .await;

    // Envoi d'un fichier : une seule ligne pour l'ouverture et la fin. Puis une suppression.
    let transfer = Uuid::new_v4();
    let open = json!({
        "session_id": transfer,
        "transfer": { "direction": "to_agent", "path": "C:\\Temp\\outil.msi" },
    });
    audit(&db, &scope, machine, "files.open", ok, open).await;
    let end = json!({ "session_id": transfer, "agent_attached": true, "duration_ms": 900 });
    audit(&db, &scope, machine, "file.upload", Outcome::Failure, end).await;
    let deleted = json!({ "path": "C:\\Temp\\vieux.log" });
    audit(&db, &scope, machine, "file.delete", ok, deleted).await;
    // Le parcours des dossiers n'est pas une activité.
    let listed = json!({ "path": "C:\\Temp" });
    audit(&db, &scope, machine, "file.list", ok, listed).await;

    db.move_machine_to_group(&scope, machine, second.id)
        .await
        .expect("changement de groupe");

    let entries = activity(&db, &scope, machine, &full()).await;
    let seen: Vec<_> = entries
        .iter()
        .map(|e| (e.kind, e.outcome, e.action, e.label.as_deref()))
        .collect();
    assert_eq!(
        seen,
        [
            (
                ActivityKind::Group,
                ActivityOutcome::Succeeded,
                None,
                Some("Atelier")
            ),
            (
                ActivityKind::File,
                ActivityOutcome::Succeeded,
                Some(ActivityAction::Delete),
                Some("C:\\Temp\\vieux.log")
            ),
            (
                ActivityKind::File,
                ActivityOutcome::Failed,
                Some(ActivityAction::Upload),
                Some("C:\\Temp\\outil.msi")
            ),
            (
                ActivityKind::RemoteControl,
                ActivityOutcome::Failed,
                None,
                None
            ),
            (
                ActivityKind::RemoteControl,
                ActivityOutcome::Unfinished,
                None,
                None
            ),
            (
                ActivityKind::RemoteControl,
                ActivityOutcome::Failed,
                None,
                None
            ),
            (
                ActivityKind::Terminal,
                ActivityOutcome::Succeeded,
                None,
                None
            ),
        ]
    );
    let by_ai: Vec<bool> = entries.iter().map(|e| e.via_ai).collect();
    assert_eq!(by_ai, [false, false, false, false, false, true, false]);
    assert_eq!(entries[6].recording_id, Some(terminal));
    assert_eq!(entries[6].duration_ms, Some(65_000));

    // Enregistrement disparu : plus de lien vers une page introuvable.
    sqlx::query("DELETE FROM rmm.terminal_recordings WHERE id = $1")
        .bind(terminal)
        .execute(&pool().await)
        .await
        .expect("suppression");
    let terminals = activity(&db, &scope, machine, &only(ActivityKind::Terminal)).await;
    assert_eq!(terminals.len(), 1);
    assert_eq!(terminals[0].recording_id, None);
}

/// Ouvre une session de `channel`, y fait entrer l'ouvreur, puis une autre personne dans deux onglets, qui
/// en repart ; rend les entrées de cette nature, de la plus récente à la plus ancienne.
async fn joined_session(
    channel: [&'static str; 3],
    kind: ActivityKind,
) -> (OrgScope, OrgScope, Vec<ActivityEntry>, Vec<ActivityEntry>) {
    let [open, join, leave] = channel;
    let db = database().await;
    let org = random_org();
    let opener = owner(&org);
    let joiner = user_scope(&org, OrgRole::Technician);
    let siege = group(&db, &opener, "Siège").await;
    let machine = enrolled_machine(&db, &opener, &siege, "PC-REJOINT")
        .await
        .machine
        .id;
    let session = Uuid::new_v4();
    let start = OffsetDateTime::now_utc() - Duration::minutes(10);
    let at = |secs| start + Duration::seconds(secs);
    session_audit(&opener, machine, open, session, at(0)).await;
    // Le relais note aussi l'arrivée de l'ouvreur : elle ne fait pas de ligne.
    session_audit(&opener, machine, join, session, at(1)).await;
    assert_eq!(activity(&db, &opener, machine, &only(kind)).await.len(), 1);

    session_audit(&joiner, machine, join, session, at(10)).await;
    let during = activity(&db, &opener, machine, &only(kind)).await;
    // Second onglet de la même personne, ouvert en même temps que le premier.
    session_audit(&joiner, machine, join, session, at(20)).await;
    session_audit(&joiner, machine, leave, session, at(70)).await;
    session_audit(&joiner, machine, leave, session, at(80)).await;
    let after = activity(&db, &opener, machine, &only(kind)).await;
    (opener, joiner, during, after)
}

fn check_joined(
    (opener, joiner, during, after): &(OrgScope, OrgScope, Vec<ActivityEntry>, Vec<ActivityEntry>),
) {
    for (entries, outcome, duration) in [
        (during, ActivityOutcome::Unfinished, None),
        // Du premier `join` au dernier `leave`, et non la somme des deux onglets (110 s).
        (after, ActivityOutcome::Succeeded, Some(70_000)),
    ] {
        assert_eq!(entries.len(), 2, "{entries:?}");
        assert_eq!(entries[0].action, Some(ActivityAction::Join));
        assert_eq!(entries[0].actor, ActivityActor::User(joiner.actor().id()));
        assert_eq!(entries[0].outcome, outcome);
        assert_eq!(entries[0].duration_ms, duration);
        assert_eq!(entries[1].action, None);
        assert_eq!(entries[1].actor, ActivityActor::User(opener.actor().id()));
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn rejoindre_une_prise_en_main_ouverte_laisse_une_ligne_a_son_nom() {
    let channel = ["desktop.open", "desktop.join", "desktop.leave"];
    check_joined(&joined_session(channel, ActivityKind::RemoteControl).await);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn regarder_un_terminal_ouvert_laisse_une_ligne_a_son_nom() {
    let channel = ["terminal.open", "terminal.join", "terminal.leave"];
    check_joined(&joined_session(channel, ActivityKind::Terminal).await);
}

/// L'ouvreur revient dans sa session pendant la période demandée, ouverte bien avant elle : ce n'est pas une
/// session rejointe. Une autre personne arrivée au même moment, si.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn l_ouvreur_qui_revient_apres_le_debut_demande_ne_rejoint_pas_sa_session() {
    let db = database().await;
    let org = random_org();
    let opener = owner(&org);
    let other = user_scope(&org, OrgRole::Technician);
    let siege = group(&db, &opener, "Siège").await;
    let machine = enrolled_machine(&db, &opener, &siege, "PC-RETOUR")
        .await
        .machine
        .id;
    let now = OffsetDateTime::now_utc();
    let since = now - Duration::hours(1);
    let filter = ActivityFilter {
        since: Some(since),
        ..full()
    };
    // Six jours : plus que la durée par défaut d'une session, moins que la plus longue réglable.
    let opened = since - Duration::days(6);
    let back = now - Duration::minutes(30);
    for (channel, session) in [("desktop", Uuid::new_v4()), ("terminal", Uuid::new_v4())] {
        let (open, join) = (format!("{channel}.open"), format!("{channel}.join"));
        session_audit(&opener, machine, &open, session, opened).await;
        session_audit(&opener, machine, &join, session, back).await;
        let seen = activity(&db, &opener, machine, &filter).await;
        assert!(seen.is_empty(), "{channel} : {seen:?}");
    }
    let session = Uuid::new_v4();
    session_audit(&opener, machine, "desktop.open", session, opened).await;
    session_audit(&other, machine, "desktop.join", session, back).await;
    let seen = activity(&db, &opener, machine, &filter).await;
    assert_eq!(seen.len(), 1, "{seen:?}");
    assert_eq!(seen[0].action, Some(ActivityAction::Join));
    assert_eq!(seen[0].actor, ActivityActor::User(other.actor().id()));
}

/// La personne qui rejoint la session de son propre agent IA la regarde : même identifiant, mais une
/// ligne à part. L'arrivée de l'agent dans sa session n'en fait pas.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn rejoindre_la_session_de_son_agent_ia_se_voit() {
    let db = database().await;
    let scope = owner(&random_org());
    let siege = group(&db, &scope, "Siège").await;
    let machine = enrolled_machine(&db, &scope, &siege, "PC-IA")
        .await
        .machine
        .id;
    let session = Uuid::new_v4();
    let by_ai = json!({ "session_id": session, "via": "mcp" });
    let ok = Outcome::Success;
    audit(&db, &scope, machine, "desktop.open", ok, by_ai.clone()).await;
    audit(&db, &scope, machine, "desktop.join", ok, by_ai).await;
    let by_hand = json!({ "session_id": session });
    audit(&db, &scope, machine, "desktop.join", ok, by_hand).await;
    let seen: Vec<_> = activity(&db, &scope, machine, &full())
        .await
        .into_iter()
        .map(|e| (e.action, e.via_ai))
        .collect();
    assert_eq!(seen, [(Some(ActivityAction::Join), false), (None, true)]);
}

/// Une ouverture de transfert refusée n'écrit pas le sens du transfert : l'activité ne l'invente pas.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_transfert_sans_sens_au_journal_n_en_affirme_aucun() {
    let db = database().await;
    let scope = owner(&random_org());
    let siege = group(&db, &scope, "Siège").await;
    let machine = enrolled_machine(&db, &scope, &siege, "PC-TRANSFERTS")
        .await
        .machine
        .id;
    let refused = json!({ "session_id": Uuid::new_v4(), "reason": "machine_offline" });
    let failure = Outcome::Failure;
    audit(&db, &scope, machine, "files.open", failure, refused).await;
    let from_agent = json!({
        "session_id": Uuid::new_v4(),
        "transfer": { "direction": "from_agent", "path": "/tmp/a" },
    });
    let ok = Outcome::Success;
    audit(&db, &scope, machine, "files.open", ok, from_agent).await;
    let seen: Vec<_> = activity(&db, &scope, machine, &full())
        .await
        .into_iter()
        .map(|e| (e.action, e.outcome))
        .collect();
    assert_eq!(
        seen,
        [
            (Some(ActivityAction::Download), ActivityOutcome::Unfinished),
            (None, ActivityOutcome::Failed),
        ]
    );
}

/// Un redémarrage n'est reconnu que dans une exécution faite depuis la fiche : ni script de bibliothèque, ni
/// action d'agent IA, ni script écrit à la main, dont la première ligne reste le libellé.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_redemarrage_n_est_reconnu_que_depuis_la_fiche_et_l_agent_ia_est_nomme() {
    const REBOOT: &str = "# rmm:reboot delay=5\nshutdown.exe /r /t 300\n";
    const CANCEL: &str = "# rmm:reboot-cancel\ntexte exact pour Windows\n";
    const CANCEL_LINUX: &str = "# rmm:reboot-cancel\ntexte exact pour Linux\n";
    let db = database().await;
    let scope = owner(&random_org());
    let siege = group(&db, &scope, "Siège").await;
    let machine = enrolled_machine(&db, &scope, &siege, "PC-REDEMARRAGE")
        .await
        .machine
        .id;
    let from_page = db
        .create_command_job(&scope, script(vec![machine], REBOOT))
        .await
        .expect("redémarrage")
        .job;
    db.finish_command(
        &scope,
        machine,
        &CommandFinished {
            job_id: from_page.id,
            status: CommandStatus::Completed { exit_code: 1190 },
            context: ExecContext::System,
            started_at: OffsetDateTime::now_utc(),
            duration_ms: 100,
            output_truncated: false,
        },
    )
    .await
    .expect("fin");
    db.create_command_job(&scope, script(vec![machine], CANCEL))
        .await
        .expect("annulation");
    // Écrits à la main : même première ligne, mais un autre texte, celui d'un autre système, un autre shell
    // ou un autre contexte.
    let edited = script(vec![machine], "# rmm:reboot-cancel\nshutdown.exe /a\n");
    let other_os = script(vec![machine], CANCEL_LINUX);
    let mut other_shell = script(vec![machine], REBOOT);
    other_shell.shell = Shell::Cmd;
    let mut as_user = script(vec![machine], CANCEL);
    as_user.context = ExecContext::LoggedOnUser;
    for by_hand in [edited, other_os, other_shell, as_user] {
        db.create_command_job(&scope, by_hand)
            .await
            .expect("script libre");
    }
    let library = db
        .create_script(
            &scope,
            NewScript {
                name: "Redémarrage maison".into(),
                description: String::new(),
                shell: Shell::PowerShell,
                body: REBOOT.into(),
                parameters: Vec::new(),
            },
        )
        .await
        .expect("script");
    let mut from_library = script(vec![machine], REBOOT);
    from_library.script_id = Some(library.id);
    db.create_command_job(&scope, from_library)
        .await
        .expect("bibliothèque");
    let request = db
        .create_ai_action_request(
            &scope,
            NewAiActionRequest {
                client_id: "client-de-test".into(),
                reason: "Redémarrer après la mise à jour".into(),
                shell: Shell::PowerShell,
                context: ExecContext::System,
                timeout_secs: 60,
                script_id: None,
                script_body: REBOOT.into(),
                parameters: Vec::new(),
                targets: AiActionTargets::Machines(vec![machine]),
            },
        )
        .await
        .expect("proposition");
    db.reserve_ai_action_request(&scope, request.id)
        .await
        .expect("réservation");
    db.create_command_job_from(&scope, script(vec![machine], REBOOT), Some(request.id))
        .await
        .expect("agent IA");

    let filter = ActivityFilter {
        reboot_cancel: RebootCancelScripts {
            windows: Some(CANCEL),
            linux: Some(CANCEL_LINUX),
            macos: None,
        },
        ..full()
    };
    let entries = activity(&db, &scope, machine, &filter).await;
    let seen: Vec<_> = entries
        .iter()
        .map(|e| (e.action, e.via_ai, e.exit_code))
        .collect();
    assert_eq!(
        seen,
        [
            (None, true, None),
            (None, false, None),
            (None, false, None),
            (None, false, None),
            (None, false, None),
            (None, false, None),
            (Some(ActivityAction::CancelReboot), false, None),
            (Some(ActivityAction::Reboot), false, Some(1190)),
        ]
    );
    for entry in &entries[..2] {
        assert_eq!(entry.label.as_deref(), Some("# rmm:reboot delay=5"));
        assert_eq!(entry.actor, ActivityActor::User(scope.actor().id()));
    }
}

/// Un paquet déployé porte son nom et sa version ; « réussi, redémarrage requis » n'est pas un simple succès.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_paquet_installe_dit_sa_version_et_le_redemarrage_requis() {
    let db = database().await;
    let scope = owner(&random_org());
    let now = OffsetDateTime::now_utc();
    let siege = group(&db, &scope, "Siège").await;
    let machine = enrolled_machine(&db, &scope, &siege, "PC-PAQUET")
        .await
        .machine
        .id;
    let package = db
        .create_package(
            &scope,
            NewPackage {
                name: "Lecteur PDF".into(),
                description: String::new(),
            },
        )
        .await
        .expect("paquet");
    let version = db
        .create_package_version(
            &scope,
            package.id,
            NewPackageVersion {
                version: "24.5".into(),
                kind: PackageKind::Msi,
                install_args: Vec::new(),
                success_exit_codes: Vec::new(),
                timeout_secs: None,
                winget_id: None,
                winget_version: None,
                winget_source: None,
            },
        )
        .await
        .expect("version");
    db.attach_package_file(
        &scope,
        version.id,
        "lecteur.msi",
        StoredFile {
            sha256: [0xa1; 32],
            size: 10,
        },
        1 << 30,
    )
    .await
    .expect("fichier");
    let deployment = db
        .create_deployment(
            &scope,
            NewDeployment {
                payload: DeploymentPayload::Package(version.id),
                ..patches(vec![machine])
            },
            now,
        )
        .await
        .expect("déploiement");
    let claim = TargetClaim {
        machine_id: machine,
        download_token_hash: Some([0x5a; 32]),
    };
    db.claim_targets(
        &scope,
        deployment.id,
        &[claim],
        10,
        now,
        now + Duration::hours(1),
    )
    .await
    .expect("réservation");
    db.record_target_outcome(
        &scope,
        deployment.id,
        machine,
        None,
        TargetOutcome {
            success: true,
            cancelled: false,
            reboot_required: true,
            exit_code: Some(3010),
            failure_reason: None,
            log_tail: String::new(),
            started_at: None,
            update_results: None,
            attempt: None,
        },
        now,
    )
    .await
    .expect("issue");

    let entries = activity(&db, &scope, machine, &full()).await;
    assert_eq!(entries.len(), 1, "{entries:?}");
    assert_eq!(entries[0].kind, ActivityKind::Package);
    assert_eq!(entries[0].label.as_deref(), Some("Lecteur PDF 24.5"));
    assert_eq!(entries[0].deployment_id, Some(deployment.id.0));
    assert_eq!(entries[0].exit_code, Some(3010));
    assert_eq!(entries[0].outcome, ActivityOutcome::SucceededRebootRequired);
}

/// À date égale, l'ordre reste le même d'une page à l'autre : rien n'est répété ni sauté.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn des_dates_egales_ne_repetent_ni_ne_sautent_rien_entre_deux_pages() {
    let db = database().await;
    let org = random_org();
    let scope = owner(&org);
    let siege = group(&db, &scope, "Siège").await;
    let machine = enrolled_machine(&db, &scope, &siege, "PC-EGALITE")
        .await
        .machine
        .id;
    for i in 0..5 {
        db.create_command_job(&scope, script(vec![machine], &format!("echo {i}")))
            .await
            .expect("exécution");
    }
    let pool = pool().await;
    let at = OffsetDateTime::now_utc();
    for statement in [
        "UPDATE rmm.command_jobs SET created_at = $2 WHERE organization_id = $1",
        "UPDATE rmm.command_results SET dispatched_at = $2 WHERE organization_id = $1",
    ] {
        sqlx::query(statement)
            .bind(org.as_str())
            .bind(at)
            .execute(&pool)
            .await
            .expect("même date");
    }
    let all: Vec<_> = activity(&db, &scope, machine, &full())
        .await
        .into_iter()
        .map(|e| (e.occurred_at, e.id))
        .collect();
    assert_eq!(all.len(), 5);
    assert!(all.iter().all(|(date, _)| *date == all[0].0), "{all:?}");
    let mut paged = Vec::new();
    for offset in 0..5 {
        let page = db
            .list_machine_activity(&scope, machine, &full(), PageRequest::new(1, offset))
            .await
            .expect("page");
        paged.extend(page.items.into_iter().map(|e| (e.occurred_at, e.id)));
    }
    assert_eq!(paged, all);
}

/// Sans le droit de lire le journal : rien qui en vienne, quelle que soit la nature demandée.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn sans_le_journal_rien_de_ce_qu_il_est_seul_a_dire() {
    let db = database().await;
    let org = random_org();
    let scope = owner(&org);
    let siege = group(&db, &scope, "Siège").await;
    let machine = enrolled_machine(&db, &scope, &siege, "PC-DROITS")
        .await
        .machine
        .id;
    db.create_command_job(&scope, script(vec![machine], "Get-Date"))
        .await
        .expect("exécution");
    let open = json!({ "session_id": Uuid::new_v4() });
    let joined = open.clone();
    audit(&db, &scope, machine, "desktop.open", Outcome::Success, open).await;
    let other = user_scope(&org, OrgRole::Technician);
    audit(
        &db,
        &other,
        machine,
        "desktop.join",
        Outcome::Success,
        joined,
    )
    .await;
    let deleted = json!({ "path": "C:\\Temp\\secret.txt" });
    audit(
        &db,
        &scope,
        machine,
        "file.delete",
        Outcome::Success,
        deleted,
    )
    .await;
    db.move_machine_to_group(&scope, machine, siege.id)
        .await
        .expect("groupe");
    db.record_help_request(&scope, machine, HelpOrigin::Home, Some("Écran noir"))
        .await
        .expect("demande")
        .expect("ouverte");
    db.close_help_request(&scope, machine, HelpCloseReason::Operator)
        .await
        .expect("clôture");
    db.record_help_request(&scope, machine, HelpOrigin::Home, None)
        .await
        .expect("demande")
        .expect("ouverte");

    let kinds = |entries: Vec<ActivityEntry>| -> Vec<(ActivityKind, ActivityOutcome)> {
        entries.into_iter().map(|e| (e.kind, e.outcome)).collect()
    };
    let without = ActivityFilter::default();
    assert_eq!(
        kinds(activity(&db, &scope, machine, &without).await),
        [
            (ActivityKind::HelpRequest, ActivityOutcome::Open),
            (ActivityKind::Script, ActivityOutcome::Pending),
        ]
    );
    for kind in ActivityKind::ALL.into_iter().filter(|k| k.needs_journal()) {
        let filter = ActivityFilter {
            kind: Some(kind),
            ..without.clone()
        };
        assert!(
            activity(&db, &scope, machine, &filter).await.is_empty(),
            "{kind:?}"
        );
        assert!(
            !activity(&db, &scope, machine, &only(kind)).await.is_empty()
                || kind == ActivityKind::Terminal,
            "{kind:?} : le témoin avec le journal doit rendre quelque chose"
        );
    }
    let all = activity(&db, &scope, machine, &full()).await;
    assert_eq!(all.len(), 7, "{all:?}");
    // Le texte de l'utilisateur n'est rendu à personne ici.
    assert!(!format!("{all:?}").contains("Écran noir"));
}

/// L'activité d'une machine transférée reste à l'organisation où elle a eu lieu.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn c3_l_activite_reste_dans_son_organisation() {
    let db = database().await;
    let (a, b) = (owner(&random_org()), owner(&random_org()));
    let group_a = group(&db, &a, "Siège").await;
    let group_b = group(&db, &b, "Filiale").await;
    let machine = enrolled_machine(&db, &a, &group_a, "PC-TRANSFERT")
        .await
        .machine
        .id;
    let seed = async |scope: &OrgScope, group| {
        db.create_command_job(scope, script(vec![machine], "Get-Date"))
            .await
            .expect("exécution");
        db.create_deployment(scope, patches(vec![machine]), OffsetDateTime::now_utc())
            .await
            .expect("déploiement");
        db.record_help_request(scope, machine, HelpOrigin::Home, None)
            .await
            .expect("demande")
            .expect("ouverte");
        let open = json!({ "session_id": Uuid::new_v4() });
        audit(&db, scope, machine, "desktop.open", Outcome::Success, open).await;
        db.move_machine_to_group(scope, machine, group)
            .await
            .expect("groupe");
    };

    seed(&a, group_a.id).await;
    assert!(activity(&db, &b, machine, &full()).await.is_empty());
    let of_a = activity(&db, &a, machine, &full()).await;
    assert_eq!(of_a.len(), 5, "{of_a:?}");

    db.transfer_machine(&a, &b, machine, group_b.id)
        .await
        .expect("transfert");
    assert!(
        activity(&db, &b, machine, &full()).await.is_empty(),
        "B lit l'activité que la machine avait dans A"
    );
    seed(&b, group_b.id).await;
    let of_b = activity(&db, &b, machine, &full()).await;
    assert_eq!(of_b.len(), 5, "{of_b:?}");
    let ids_a: Vec<_> = of_a.iter().map(|e| (e.kind, e.id.clone())).collect();
    assert!(
        of_b.iter()
            .all(|e| !ids_a.contains(&(e.kind, e.id.clone())))
    );
    let after: Vec<_> = activity(&db, &a, machine, &full())
        .await
        .into_iter()
        .map(|e| (e.kind, e.id))
        .collect();
    assert_eq!(after, ids_a, "A garde son historique, sans rien de B");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn l_activite_est_paginee_et_bornee_par_la_periode() {
    let db = database().await;
    let scope = owner(&random_org());
    let siege = group(&db, &scope, "Siège").await;
    let machine = enrolled_machine(&db, &scope, &siege, "PC-PAGES")
        .await
        .machine
        .id;
    for i in 0..5 {
        db.create_command_job(&scope, script(vec![machine], &format!("echo {i}")))
            .await
            .expect("exécution");
    }
    let labels = |entries: &[ActivityEntry]| -> Vec<String> {
        entries.iter().filter_map(|e| e.label.clone()).collect()
    };
    let mut seen = Vec::new();
    let mut offset = 0;
    loop {
        let page = db
            .list_machine_activity(&scope, machine, &full(), PageRequest::new(2, offset))
            .await
            .expect("page");
        assert!(page.items.len() <= 2);
        seen.extend(labels(&page.items));
        match page.next_offset {
            Some(next) => offset = next,
            None => break,
        }
    }
    assert_eq!(seen, ["echo 4", "echo 3", "echo 2", "echo 1", "echo 0"]);

    // Début inclus, fin exclue.
    let all = activity(&db, &scope, machine, &full()).await;
    let filter = ActivityFilter {
        since: Some(all[3].occurred_at),
        until: Some(all[1].occurred_at),
        ..full()
    };
    let some = activity(&db, &scope, machine, &filter).await;
    assert_eq!(labels(&some), ["echo 2", "echo 1"]);

    // La fin d'une session suit la période demandée : son issue reste juste.
    let session = Uuid::new_v4();
    let open = json!({ "session_id": session });
    audit(&db, &scope, machine, "desktop.open", Outcome::Success, open).await;
    let opened = activity(&db, &scope, machine, &only(ActivityKind::RemoteControl)).await;
    let close = json!({ "session_id": session, "agent_attached": true, "duration_ms": 5 });
    audit(
        &db,
        &scope,
        machine,
        "desktop.close",
        Outcome::Success,
        close,
    )
    .await;
    let filter = ActivityFilter {
        until: Some(opened[0].occurred_at + Duration::microseconds(1)),
        ..only(ActivityKind::RemoteControl)
    };
    let closed = activity(&db, &scope, machine, &filter).await;
    assert_eq!(closed[0].outcome, ActivityOutcome::Succeeded);
}

/// Mesure sur un journal inventé : une organisation, 500 appareils, 200 000 entrées sur un an, et 105 120
/// passages d'une tâche sur un appareil.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn l_activite_reste_rapide_sur_un_journal_de_200_000_entrees() {
    let db = database().await;
    let org = random_org();
    let scope = owner(&org);
    let siege = group(&db, &scope, "Siège").await;
    let busy = enrolled_machine(&db, &scope, &siege, "PC-ACTIF").await;
    let quiet = enrolled_machine(&db, &scope, &siege, "PC-CALME").await;
    let pool = pool().await;
    // Une entrée sur 500 vise PC-ACTIF. Une session y tient en six entrées : ouverture, arrivée de l'ouvreur,
    // arrivée puis départ d'une autre personne, départ de l'ouvreur, fin. Les autres visent des
    // appareils inventés, une sur dix portant un script de 2 Ko (comme `command.run`).
    sqlx::query(
        "INSERT INTO rmm.audit_log (organization_id, occurred_at, actor_kind, actor_id, action, \
                                    target_kind, target_id, outcome, details) \
         SELECT $1, now() - make_interval(secs => (200000 - i) * 157.0), 'user', \
                CASE WHEN (i / 500) % 6 IN (2, 3) THEN 'user_autre' ELSE 'user_mesure' END, \
                CASE WHEN i % 10 = 5 THEN 'command.run' \
                     ELSE (ARRAY['desktop.open', 'desktop.join', 'desktop.join', 'desktop.leave', \
                                 'desktop.leave', 'desktop.close'])[(i / 500) % 6 + 1] END, \
                CASE WHEN i % 10 = 5 THEN 'command_job' ELSE 'machine' END, \
                CASE WHEN i % 500 = 0 THEN $2 ELSE md5((i % 500)::text)::uuid::text END, 'success', \
                jsonb_build_object('session_id', md5((i / 3000)::text || '-' || (i % 500))::uuid, \
                    'agent_attached', true, 'duration_ms', 60000, \
                    'script', CASE WHEN i % 10 = 5 THEN repeat(md5(i::text), 64) END) \
         FROM generate_series(1, 200000) AS i",
    )
    .bind(org.as_str())
    .bind(busy.machine.id.to_string())
    .execute(&pool)
    .await
    .expect("journal inventé");
    sqlx::query("ANALYZE rmm.audit_log")
        .execute(&pool)
        .await
        .expect("statistiques");

    // PC-TACHE : une tâche toutes les 5 minutes pendant un an, avec un script de 3 Ko qui se compresse mal.
    let frequent = enrolled_machine(&db, &scope, &siege, "PC-TACHE").await;
    sqlx::query(
        "WITH corps AS (SELECT string_agg(md5(n::text), E'\\n') AS script \
                        FROM generate_series(1, 96) AS n), \
         jobs AS ( \
           INSERT INTO rmm.command_jobs (id, organization_id, author, shell, context, script, script_id, \
                                         timeout_secs, max_output_bytes, created_at, scheduled_task_id) \
           SELECT gen_random_uuid(), $1, 'system:scheduled_task', 'powershell', 'system', corps.script, \
                  md5('script')::uuid, 60, 1024, now() - make_interval(mins => i * 5), md5('tâche')::uuid \
           FROM corps, generate_series(1, 105120) AS i \
           RETURNING id, organization_id, created_at) \
         INSERT INTO rmm.command_results (job_id, machine_id, organization_id, status, exit_code, \
                                          duration_ms, stdout, dispatched_at) \
         SELECT id, $2, organization_id, 'completed', 0, 1500, 'ok', created_at FROM jobs",
    )
    .bind(org.as_str())
    .bind(frequent.machine.id.0)
    .execute(&pool)
    .await
    .expect("passages inventés");
    sqlx::query("ANALYZE rmm.command_jobs, rmm.command_results")
        .execute(&pool)
        .await
        .expect("statistiques");

    for (name, machine, filter, expected) in [
        (
            "tâche toutes les 5 minutes",
            frequent.machine.id,
            full(),
            50,
        ),
        ("actif", busy.machine.id, full(), 50),
        ("calme (parcours entier)", quiet.machine.id, full(), 0),
        (
            "actif, 30 jours",
            busy.machine.id,
            ActivityFilter {
                since: Some(OffsetDateTime::now_utc() - Duration::days(30)),
                ..full()
            },
            // Cinq ouvertures et six arrivées, dont celle d'une session ouverte juste avant la période.
            11,
        ),
        (
            "actif, sans le journal",
            busy.machine.id,
            ActivityFilter::default(),
            0,
        ),
    ] {
        let mut times = Vec::new();
        for _ in 0..7 {
            let started = Instant::now();
            let page = db
                .list_machine_activity(&scope, machine, &filter, PageRequest::first(50))
                .await
                .expect("activité");
            times.push(started.elapsed());
            assert_eq!(page.items.len(), expected, "{name}");
        }
        times.sort_unstable();
        println!(
            "activité, 200 000 entrées, {name} : médiane {:?}, pire {:?}",
            times[3], times[6]
        );
        assert!(times[3].as_secs_f64() < 2.0, "{name} : {times:?}");
    }
}
