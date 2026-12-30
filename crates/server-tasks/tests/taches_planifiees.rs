//! Tâches planifiées (issue #98) passées par le planificateur, contre une vraie base, agents joués
//! par [`common::FakeHub`] :
//! - un passage échu crée **une** exécution, même si deux tours se croisent ;
//! - une machine hors ligne au passage est servie à son retour, dans le délai de rattrapage, et son
//!   délai d'exécution court depuis l'envoi ; au-delà du rattrapage, elle est close hors ligne ;
//! - la fenêtre de maintenance de la tâche retient les envois ;
//! - le groupe est résolu à chaque passage ; un passage remplace les attentes du précédent ;
//! - fonctionnalité « scripts » coupée ou serveur arrêté au-delà du rattrapage : passage sauté ;
//! - paramètres (#97) : défauts non secrets envoyés, secret ou obligatoire refusé, agent trop ancien
//!   en échec.
//!
//! Exécutés l'un après l'autre (`--test-threads=1` dans le job `rust-db`) : un passage parcourt les
//! tâches de toutes les organisations.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use common::*;
use rmm_protocol::command::{ExecContext, Shell};
use rmm_protocol::ids::JobId;
use rmm_protocol::messages::ServerMessage;
use rmm_server_core::repo::commands::{ResultCounts, ResultStatus};
use rmm_server_core::repo::enrollment::NewEnrollmentToken;
use rmm_server_core::repo::machines::MachineStatus;
use rmm_server_core::repo::maintenance::{NewMaintenanceWindow, WindowRule};
use rmm_server_core::repo::scheduled_tasks::{
    CATCHUP_EXPIRED_REASON, FireOutcome, MANUAL_RUN_DEDUP_SECS, ManualRun, NewScheduledTask,
    SUPERSEDED_REASON, ScheduledTargets, ScheduledTask, ScheduledTaskUpdate, TASK_SUSPENDED_REASON,
};
use rmm_server_core::repo::scripts::{NewScript, ParameterSpec, Script, ScriptUpdate};
use rmm_server_core::{
    Database, DatabaseConfig, Error, MachineId, OrgFeatures, OrgRole, OrgScope, PageRequest, UserId,
};
use rmm_server_tasks::scheduled::tick;
use rmm_server_tasks::scheduler::COMMAND_RESULT_GRACE_SECS;
use time::OffsetDateTime;
use time::macros::datetime;

/// Création des tâches : le premier passage « chaque jour à 3 h UTC » est le 2026-12-08 à 3 h.
const CREATED: OffsetDateTime = datetime!(2026-12-07 12:00 UTC);
const OCCURRENCE: OffsetDateTime = datetime!(2026-12-08 03:00 UTC);

async fn script(db: &Database, fleet: &Fleet) -> Script {
    db.create_script(
        &fleet.scope,
        NewScript {
            name: format!("Contrôle {}", uuid::Uuid::new_v4().simple()),
            description: String::new(),
            shell: Shell::PowerShell,
            body: "Get-Date".into(),
            parameters: Vec::new(),
        },
    )
    .await
    .expect("script")
}

fn daily(script: &Script, targets: ScheduledTargets) -> NewScheduledTask {
    NewScheduledTask {
        name: "Contrôle quotidien".into(),
        script_id: script.id,
        targets,
        context: ExecContext::System,
        cron: "0 3 * * *".into(),
        timezone: "UTC".into(),
        catchup_minutes: 6 * 60,
        timeout_secs: 600,
        maintenance_window_id: None,
        enabled: true,
    }
}

fn machines(fleet: &Fleet, indexes: &[usize]) -> ScheduledTargets {
    ScheduledTargets::Machines(indexes.iter().map(|i| fleet.machines[*i].id).collect())
}

async fn create(db: &Database, fleet: &Fleet, task: NewScheduledTask) -> ScheduledTask {
    db.create_scheduled_task(&fleet.scope, task, CREATED)
        .await
        .expect("tâche planifiée")
}

/// Exécutions issues de la tâche, de la plus récente à la plus ancienne.
async fn runs(db: &Database, fleet: &Fleet, task: &ScheduledTask) -> Vec<JobId> {
    db.list_command_jobs_filtered(&fleet.scope, None, Some(task.id), PageRequest::first(50))
        .await
        .expect("exécutions")
        .items
        .into_iter()
        .map(|job| job.id)
        .collect()
}

async fn status(db: &Database, fleet: &Fleet, job: JobId, machine: MachineId) -> ResultStatus {
    db.get_command_result(&fleet.scope, job, machine)
        .await
        .expect("résultat")
        .status
}

/// Ordres `RunCommand` reçus par l'agent de la machine `index`.
fn run_orders(hub: &FakeHub, fleet: &Fleet, index: usize) -> Vec<JobId> {
    hub.sent_to(&fleet.agent(index))
        .into_iter()
        .filter_map(|message| match message {
            ServerMessage::RunCommand(order) => Some(order.job_id),
            _ => None,
        })
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_passage_echu_cree_une_seule_execution() {
    let db = database().await;
    let hub = FakeHub::new();
    let fleet = fleet(&db, &hub, 2).await;
    let script = script(&db, &fleet).await;
    let task = create(&db, &fleet, daily(&script, machines(&fleet, &[0, 1]))).await;
    assert_eq!(task.next_run_at, Some(OCCURRENCE));

    // Avant l'heure : rien.
    tick(&db, hub.as_ref(), OCCURRENCE - time::Duration::seconds(1))
        .await
        .expect("passage");
    assert!(runs(&db, &fleet, &task).await.is_empty());

    // À l'heure, deux tours qui se croisent : une seule exécution.
    let now = OCCURRENCE + time::Duration::seconds(5);
    let (a, b) = tokio::join!(tick(&db, hub.as_ref(), now), tick(&db, hub.as_ref(), now));
    let fired = a.expect("passage").fired + b.expect("passage").fired;
    assert!(fired >= 1);
    let jobs = runs(&db, &fleet, &task).await;
    assert_eq!(jobs.len(), 1, "un passage, une exécution");
    let job = db
        .get_command_job(&fleet.scope, jobs[0])
        .await
        .expect("exécution");
    assert_eq!(job.scheduled_task_id, Some(task.id));
    assert_eq!(job.script_id, Some(script.id));
    assert_eq!(job.script, "Get-Date");
    assert_eq!(job.author, "system:scheduled_task");
    // Chaque machine en ligne a reçu l'ordre une fois.
    for index in 0..2 {
        assert_eq!(run_orders(&hub, &fleet, index), vec![job.id]);
        assert_eq!(
            status(&db, &fleet, job.id, fleet.machines[index].id).await,
            ResultStatus::Pending
        );
    }
    let task = db
        .get_scheduled_task(&fleet.scope, task.id)
        .await
        .expect("tâche");
    assert_eq!(task.last_run_at, Some(OCCURRENCE));
    assert_eq!(task.next_run_at, Some(OCCURRENCE + time::Duration::days(1)));
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_machine_hors_ligne_est_rattrapee_a_son_retour() {
    let db = database().await;
    let hub = FakeHub::new();
    let fleet = fleet(&db, &hub, 2).await;
    hub.set_online(fleet.agent(1), false);
    let script = script(&db, &fleet).await;
    let task = create(&db, &fleet, daily(&script, machines(&fleet, &[0, 1]))).await;

    tick(&db, hub.as_ref(), OCCURRENCE).await.expect("passage");
    let job = runs(&db, &fleet, &task).await[0];
    let late = fleet.machines[1].id;
    assert_eq!(status(&db, &fleet, job, late).await, ResultStatus::Queued);
    assert!(run_orders(&hub, &fleet, 1).is_empty());
    // Bilan de la liste des exécutions (#125) : la machine en file compte « en cours », pas en échec.
    let counts = db
        .command_result_counts(&fleet.scope, &[job])
        .await
        .expect("bilan");
    assert_eq!(
        counts.get(&job).copied(),
        Some(ResultCounts {
            total: 2,
            succeeded: 0,
            failed: 0,
            active: 2,
            offline: 0,
            queued: 1,
            cancelled: 0,
        })
    );

    // Une heure plus tard, toujours hors ligne : en attente, rien n'est clos.
    let report = tick(&db, hub.as_ref(), OCCURRENCE + time::Duration::hours(1))
        .await
        .expect("passage");
    assert_eq!(report.expired, 0);
    assert_eq!(status(&db, &fleet, job, late).await, ResultStatus::Queued);

    // Retour à 3 h + 3 h : envoyé, le délai court depuis l'envoi.
    let back = OCCURRENCE + time::Duration::hours(3);
    hub.set_online(fleet.agent(1), true);
    let report = tick(&db, hub.as_ref(), back).await.expect("passage");
    assert_eq!(report.dispatched, 1);
    assert_eq!(run_orders(&hub, &fleet, 1), vec![job]);
    assert_eq!(status(&db, &fleet, job, late).await, ResultStatus::Pending);

    // L'échéance d'une exécution ordinaire (création + délai + marge) est passée depuis longtemps,
    // celle de l'envoi pas encore.
    let deadline = back + time::Duration::seconds(600 + i64::from(COMMAND_RESULT_GRACE_SECS));
    let scope = &fleet.scope;
    db.expire_overdue_commands(
        scope,
        deadline - time::Duration::seconds(1),
        COMMAND_RESULT_GRACE_SECS,
    )
    .await
    .expect("échéance");
    assert_eq!(status(&db, &fleet, job, late).await, ResultStatus::Pending);
    db.expire_overdue_commands(scope, deadline, COMMAND_RESULT_GRACE_SECS)
        .await
        .expect("échéance");
    assert_eq!(status(&db, &fleet, job, late).await, ResultStatus::Failed);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn sans_rattrapage_seules_les_machines_en_ligne_sont_servies() {
    let db = database().await;
    let hub = FakeHub::new();
    let fleet = fleet(&db, &hub, 2).await;
    hub.set_online(fleet.agent(1), false);
    let script = script(&db, &fleet).await;
    let mut request = daily(&script, machines(&fleet, &[0, 1]));
    request.catchup_minutes = 0;
    let task = create(&db, &fleet, request).await;

    // Un seul tour, quelques secondes après l'heure : la machine en ligne reçoit l'ordre, l'autre
    // est close aussitôt.
    let report = tick(&db, hub.as_ref(), OCCURRENCE + time::Duration::seconds(5))
        .await
        .expect("passage");
    let job = runs(&db, &fleet, &task).await[0];
    assert_eq!(run_orders(&hub, &fleet, 0), vec![job]);
    assert_eq!(
        status(&db, &fleet, job, fleet.machines[0].id).await,
        ResultStatus::Pending
    );
    let closed = db
        .get_command_result(&fleet.scope, job, fleet.machines[1].id)
        .await
        .expect("résultat");
    assert_eq!(closed.status, ResultStatus::Offline);
    assert_eq!(
        closed.failure_reason.as_deref(),
        Some(CATCHUP_EXPIRED_REASON)
    );
    assert!(report.dispatched >= 1);
    assert!(report.expired >= 1);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn au_bout_du_rattrapage_la_machine_est_close_hors_ligne() {
    let db = database().await;
    let hub = FakeHub::new();
    let fleet = fleet(&db, &hub, 1).await;
    hub.set_online(fleet.agent(0), false);
    let script = script(&db, &fleet).await;
    let task = create(&db, &fleet, daily(&script, machines(&fleet, &[0]))).await;

    tick(&db, hub.as_ref(), OCCURRENCE).await.expect("passage");
    let job = runs(&db, &fleet, &task).await[0];
    let report = tick(&db, hub.as_ref(), OCCURRENCE + time::Duration::hours(6))
        .await
        .expect("passage");
    assert_eq!(report.expired, 1);
    let result = db
        .get_command_result(&fleet.scope, job, fleet.machines[0].id)
        .await
        .expect("résultat");
    assert_eq!(result.status, ResultStatus::Offline);
    assert_eq!(
        result.failure_reason.as_deref(),
        Some(CATCHUP_EXPIRED_REASON)
    );

    // Revenue ensuite : rien n'est envoyé.
    hub.set_online(fleet.agent(0), true);
    tick(&db, hub.as_ref(), OCCURRENCE + time::Duration::hours(7))
        .await
        .expect("passage");
    assert!(run_orders(&hub, &fleet, 0).is_empty());
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn la_fenetre_de_maintenance_retient_les_envois() {
    let db = database().await;
    let hub = FakeHub::new();
    let fleet = fleet(&db, &hub, 1).await;
    let script = script(&db, &fleet).await;
    // Fenêtre chaque jour de 5 h à 6 h UTC.
    let window = db
        .create_maintenance_window(
            &fleet.scope,
            NewMaintenanceWindow {
                name: "Nuit".into(),
                rule: WindowRule {
                    timezone: "UTC".into(),
                    days_mask: 0x7f,
                    start_minute: 5 * 60,
                    duration_minutes: 60,
                },
            },
        )
        .await
        .expect("fenêtre");
    let mut request = daily(&script, machines(&fleet, &[0]));
    request.maintenance_window_id = Some(window.id);
    let task = create(&db, &fleet, request).await;

    tick(&db, hub.as_ref(), OCCURRENCE).await.expect("passage");
    let job = runs(&db, &fleet, &task).await[0];
    assert!(run_orders(&hub, &fleet, 0).is_empty(), "fenêtre fermée");
    assert_eq!(
        status(&db, &fleet, job, fleet.machines[0].id).await,
        ResultStatus::Queued
    );
    tick(&db, hub.as_ref(), OCCURRENCE + time::Duration::hours(2))
        .await
        .expect("passage");
    assert_eq!(run_orders(&hub, &fleet, 0), vec![job], "fenêtre ouverte");

    // La fenêtre utilisée par une tâche ne se supprime pas.
    assert!(matches!(
        db.delete_maintenance_window(&fleet.scope, window.id).await,
        Err(Error::Conflict(_))
    ));
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn le_groupe_est_resolu_a_chaque_passage_et_remplace_les_attentes() {
    let db = database().await;
    let hub = FakeHub::new();
    let fleet = fleet(&db, &hub, 1).await;
    hub.set_online(fleet.agent(0), false);
    let script = script(&db, &fleet).await;
    let task = create(
        &db,
        &fleet,
        daily(&script, ScheduledTargets::Group(fleet.group.id)),
    )
    .await;

    tick(&db, hub.as_ref(), OCCURRENCE).await.expect("passage");
    let first = runs(&db, &fleet, &task).await[0];
    assert_eq!(
        db.list_command_results(&fleet.scope, first, PageRequest::first(10))
            .await
            .expect("résultats")
            .items
            .len(),
        1
    );

    // Une machine rejoint le groupe : servie au passage suivant.
    let (_, secret) = db
        .create_enrollment_token(
            &fleet.scope,
            NewEnrollmentToken {
                group_id: fleet.group.id,
                label: "nouvelle".into(),
                valid_for: time::Duration::hours(1),
                max_uses: 1,
            },
        )
        .await
        .expect("jeton");
    let joined = db
        .enroll_agent(secret.expose(), &random_key(), &agent_info("PC-NEW"))
        .await
        .expect("enrôlement")
        .machine;
    hub.set_online(joined.agent_id, true);

    let next = OCCURRENCE + time::Duration::days(1);
    tick(&db, hub.as_ref(), next).await.expect("passage");
    let jobs = runs(&db, &fleet, &task).await;
    assert_eq!(jobs.len(), 2);
    let second = jobs[0];
    assert_eq!(
        db.list_command_results(&fleet.scope, second, PageRequest::first(10))
            .await
            .expect("résultats")
            .items
            .len(),
        2
    );
    assert_eq!(
        status(&db, &fleet, second, joined.id).await,
        ResultStatus::Pending
    );
    // L'attente du premier passage est remplacée par le second.
    let replaced = db
        .get_command_result(&fleet.scope, first, fleet.machines[0].id)
        .await
        .expect("résultat");
    assert_eq!(replaced.status, ResultStatus::Offline);
    assert_eq!(replaced.failure_reason.as_deref(), Some(SUPERSEDED_REASON));
    assert_eq!(
        status(&db, &fleet, second, fleet.machines[0].id).await,
        ResultStatus::Queued
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn fonctionnalite_coupee_ou_passage_manque_saute_le_passage() {
    let db = database().await;
    let hub = FakeHub::new();
    let fleet = fleet(&db, &hub, 1).await;
    let script = script(&db, &fleet).await;
    let task = create(&db, &fleet, daily(&script, machines(&fleet, &[0]))).await;

    // Serveur arrêté deux jours : le passage est manqué, le suivant part de maintenant.
    let restart = OCCURRENCE + time::Duration::days(2) + time::Duration::hours(1);
    let outcome = db
        .fire_scheduled_task(&fleet.scope, task.id, restart)
        .await
        .expect("passage");
    assert!(matches!(outcome, Some(FireOutcome::Skipped(_))));
    assert!(runs(&db, &fleet, &task).await.is_empty());
    let after = db
        .get_scheduled_task(&fleet.scope, task.id)
        .await
        .expect("tâche");
    assert_eq!(
        after.next_run_at,
        Some(OCCURRENCE + time::Duration::days(3))
    );

    // Fonctionnalité « scripts » coupée : sauté, même à l'heure.
    db.set_org_features(
        &fleet.scope,
        OrgFeatures {
            scripts: false,
            ..OrgFeatures::default()
        },
    )
    .await
    .expect("interrupteurs");
    let report = tick(&db, hub.as_ref(), OCCURRENCE + time::Duration::days(3))
        .await
        .expect("passage");
    assert!(report.skipped >= 1);
    assert!(runs(&db, &fleet, &task).await.is_empty());
    assert!(run_orders(&hub, &fleet, 0).is_empty());
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn suspendre_supprimer_et_annuler() {
    let db = database().await;
    let hub = FakeHub::new();
    let fleet = fleet(&db, &hub, 1).await;
    hub.set_online(fleet.agent(0), false);
    let script = script(&db, &fleet).await;
    let task = create(&db, &fleet, daily(&script, machines(&fleet, &[0]))).await;

    // Le script et le groupe d'une tâche ne se suppriment pas.
    assert!(matches!(
        db.delete_script(&fleet.scope, script.id).await,
        Err(Error::Conflict(_))
    ));

    // Suspendue : plus de passage.
    let paused = db
        .update_scheduled_task(
            &fleet.scope,
            task.id,
            ScheduledTaskUpdate {
                enabled: Some(false),
                ..ScheduledTaskUpdate::default()
            },
            CREATED,
        )
        .await
        .expect("suspendue");
    assert_eq!(paused.next_run_at, None);
    tick(&db, hub.as_ref(), OCCURRENCE).await.expect("passage");
    assert!(runs(&db, &fleet, &task).await.is_empty());

    // Reprise avec une autre récurrence : prochain passage recalculé.
    let resumed = db
        .update_scheduled_task(
            &fleet.scope,
            task.id,
            ScheduledTaskUpdate {
                enabled: Some(true),
                cron: Some("30 4 * * *".into()),
                ..ScheduledTaskUpdate::default()
            },
            OCCURRENCE,
        )
        .await
        .expect("reprise");
    assert_eq!(resumed.next_run_at, Some(datetime!(2026-12-08 04:30 UTC)));

    // Annuler une exécution clôt ses attentes.
    tick(&db, hub.as_ref(), datetime!(2026-12-08 04:30 UTC))
        .await
        .expect("passage");
    let job = runs(&db, &fleet, &task).await[0];
    assert_eq!(
        db.cancel_queued_commands(&fleet.scope, job)
            .await
            .expect("annulation"),
        1
    );
    assert_eq!(
        status(&db, &fleet, job, fleet.machines[0].id).await,
        ResultStatus::Cancelled
    );

    // Supprimée : ses exécutions restent.
    db.delete_scheduled_task(&fleet.scope, task.id)
        .await
        .expect("suppression");
    assert!(matches!(
        db.get_scheduled_task(&fleet.scope, task.id).await,
        Err(Error::NotFound)
    ));
    assert_eq!(runs(&db, &fleet, &task).await, vec![job]);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_retouche_ne_fait_pas_sauter_un_passage_echu() {
    let db = database().await;
    let hub = FakeHub::new();
    let fleet = fleet(&db, &hub, 1).await;
    let script = script(&db, &fleet).await;
    let task = create(&db, &fleet, daily(&script, machines(&fleet, &[0]))).await;

    // Renommée juste après l'heure, avant le tour du planificateur : le passage reste dû.
    let renamed = db
        .update_scheduled_task(
            &fleet.scope,
            task.id,
            ScheduledTaskUpdate {
                name: Some("Contrôle renommé".into()),
                ..ScheduledTaskUpdate::default()
            },
            OCCURRENCE + time::Duration::seconds(2),
        )
        .await
        .expect("renommée");
    assert_eq!(renamed.next_run_at, Some(OCCURRENCE));
    tick(&db, hub.as_ref(), OCCURRENCE + time::Duration::seconds(5))
        .await
        .expect("passage");
    assert_eq!(runs(&db, &fleet, &task).await.len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_saisie_invalide_est_refusee() {
    let db = database().await;
    let hub = FakeHub::new();
    let fleet = fleet(&db, &hub, 1).await;
    let script = script(&db, &fleet).await;
    let base = daily(&script, machines(&fleet, &[0]));
    for (label, request) in [
        (
            "trop fréquente",
            NewScheduledTask {
                cron: "* * * * *".into(),
                ..base.clone()
            },
        ),
        (
            "fuseau inconnu",
            NewScheduledTask {
                timezone: "Europe/Atlantide".into(),
                ..base.clone()
            },
        ),
        (
            "rattrapage trop long",
            NewScheduledTask {
                catchup_minutes: 10_081,
                ..base.clone()
            },
        ),
        (
            "aucune machine",
            NewScheduledTask {
                targets: ScheduledTargets::Machines(Vec::new()),
                ..base.clone()
            },
        ),
    ] {
        assert!(
            matches!(
                db.create_scheduled_task(&fleet.scope, request, CREATED)
                    .await,
                Err(Error::Invalid(_))
            ),
            "{label}"
        );
    }
}

fn spec(name: &str, default: Option<&str>, secret: bool) -> ParameterSpec {
    ParameterSpec {
        name: name.into(),
        description: String::new(),
        default: default.map(Into::into),
        secret,
    }
}

/// #97 : un passage planifié porte les valeurs par défaut du script ; un script à paramètre secret
/// ou obligatoire ne se planifie pas (et un passage dont le script l'est devenu est sauté) ; un
/// agent qui ne sait pas recevoir de paramètres n'en reçoit pas l'ordre.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn les_parametres_par_defaut_sont_envoyes_et_les_secrets_refuses() {
    use rmm_protocol::handshake::AgentCapability;

    let db = database().await;
    let hub = FakeHub::new();
    let fleet = fleet(&db, &hub, 2).await;
    db.set_machine_connected(
        &fleet.scope,
        fleet.machines[0].id,
        "0.9.0",
        &[AgentCapability::Command, AgentCapability::CommandParameters],
    )
    .await
    .expect("capacités");
    db.set_machine_connected(
        &fleet.scope,
        fleet.machines[1].id,
        "0.1.0",
        &[AgentCapability::Command],
    )
    .await
    .expect("capacités");
    let script = script(&db, &fleet).await;
    let with = |parameters: Vec<ParameterSpec>| ScriptUpdate {
        parameters: Some(parameters),
        ..ScriptUpdate::default()
    };

    // Secret ou obligatoire sans défaut : la planification est refusée.
    for parameters in [
        vec![spec("WIFI_KEY", None, true)],
        vec![spec("CIBLE", None, false)],
    ] {
        let bad = db
            .update_script(&fleet.scope, script.id, with(parameters))
            .await
            .expect("script");
        let refused = db
            .create_scheduled_task(&fleet.scope, daily(&bad, machines(&fleet, &[0])), CREATED)
            .await;
        assert!(matches!(refused, Err(Error::Invalid(_))), "{refused:?}");
    }

    let script = db
        .update_script(
            &fleet.scope,
            script.id,
            with(vec![spec("DRY_RUN", Some("1"), false)]),
        )
        .await
        .expect("script");
    let task = create(&db, &fleet, daily(&script, machines(&fleet, &[0, 1]))).await;
    let report = tick(&db, hub.as_ref(), OCCURRENCE + time::Duration::seconds(5))
        .await
        .expect("passage");
    assert_eq!(report.unsupported, 1);
    let jobs = runs(&db, &fleet, &task).await;
    assert_eq!(jobs.len(), 1);
    let job = db
        .get_command_job(&fleet.scope, jobs[0])
        .await
        .expect("exécution");
    assert_eq!(job.parameters.len(), 1);
    assert_eq!(job.parameters[0].name, "DRY_RUN");
    assert_eq!(job.parameters[0].value.as_deref(), Some("1"));
    let order = hub
        .sent_to(&fleet.agent(0))
        .into_iter()
        .find_map(|message| match message {
            ServerMessage::RunCommand(order) => Some(order),
            _ => None,
        })
        .expect("ordre");
    assert_eq!(order.parameters.len(), 1);
    assert_eq!(order.parameters[0].value.expose(), "1");
    assert!(run_orders(&hub, &fleet, 1).is_empty(), "agent trop ancien");
    assert_eq!(
        status(&db, &fleet, job.id, fleet.machines[1].id).await,
        ResultStatus::Failed
    );

    // Le script devient secret après la planification : le passage suivant est sauté.
    db.update_script(
        &fleet.scope,
        script.id,
        with(vec![spec("WIFI_KEY", None, true)]),
    )
    .await
    .expect("script");
    let report = tick(
        &db,
        hub.as_ref(),
        OCCURRENCE + time::Duration::days(1) + time::Duration::seconds(5),
    )
    .await
    .expect("passage");
    assert!(report.skipped >= 1);
    assert_eq!(runs(&db, &fleet, &task).await.len(), 1);
}

/// Motif écrit sur le résultat d'une machine que le passage n'a pas servie.
async fn closed_reason(db: &Database, fleet: &Fleet, job: JobId, index: usize) -> String {
    let result = db
        .get_command_result(&fleet.scope, job, fleet.machines[index].id)
        .await
        .expect("résultat");
    assert_eq!(result.status, ResultStatus::Offline);
    result.failure_reason.expect("motif")
}

/// #464 : à la fin du rattrapage, le motif dit ce que le serveur sait. Textes en toutes lettres : la
/// console les reconnaît pour les traduire.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn le_motif_distingue_la_fenetre_fermee_de_la_machine_hors_ligne() {
    const OFFLINE: &str =
        "machine hors ligne pendant tout le délai de rattrapage : rien n'a été envoyé";
    const WINDOW_CLOSED: &str =
        "fenêtre de maintenance fermée à la fin du délai de rattrapage : rien n'a été envoyé";
    const NOT_SENT: &str = "script non envoyé avant la fin du délai de rattrapage";

    let db = database().await;
    let hub = FakeHub::new();
    let fleet = fleet(&db, &hub, 4).await;
    let script = script(&db, &fleet).await;
    // Fenêtre chaque jour de 5 h à 6 h UTC ; le rattrapage du passage de 3 h finit à 4 h.
    let window = db
        .create_maintenance_window(
            &fleet.scope,
            NewMaintenanceWindow {
                name: "Nuit".into(),
                rule: WindowRule {
                    timezone: "UTC".into(),
                    days_mask: 0x7f,
                    start_minute: 5 * 60,
                    duration_minutes: 60,
                },
            },
        )
        .await
        .expect("fenêtre");
    let mut request = daily(&script, machines(&fleet, &[0, 1, 2, 3]));
    request.maintenance_window_id = Some(window.id);
    request.catchup_minutes = 60;
    let task = create(&db, &fleet, request).await;

    // 0 : connectée d'un bout à l'autre. 1 : jamais revue. 2 : connectée au passage, partie ensuite.
    // 3 : désactivée après le passage.
    hub.set_online(fleet.agent(1), false);
    tick(&db, hub.as_ref(), OCCURRENCE).await.expect("passage");
    let job = runs(&db, &fleet, &task).await[0];
    db.set_machine_status(
        &fleet.scope,
        fleet.machines[2].id,
        MachineStatus::Offline,
        None,
    )
    .await
    .expect("déconnexion");
    hub.set_online(fleet.agent(2), false);
    db.set_machine_disabled(&fleet.scope, fleet.machines[3].id, true)
        .await
        .expect("désactivation");
    hub.set_online(fleet.agent(3), false);

    let report = tick(&db, hub.as_ref(), OCCURRENCE + time::Duration::hours(1))
        .await
        .expect("passage");
    assert_eq!(report.expired, 4);
    let mut reasons = Vec::new();
    for index in 0..4 {
        assert!(run_orders(&hub, &fleet, index).is_empty());
        reasons.push(closed_reason(&db, &fleet, job, index).await);
    }
    assert_eq!(reasons, [WINDOW_CLOSED, OFFLINE, NOT_SENT, NOT_SENT]);
}

/// #464 : planificateur arrêté jusqu'après la fin du rattrapage. La machine est connectée et rien ne
/// retenait l'envoi : le serveur ne sait pas la dire hors ligne.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_machine_connectee_n_est_jamais_dite_hors_ligne() {
    let db = database().await;
    let hub = FakeHub::new();
    let fleet = fleet(&db, &hub, 1).await;
    let script = script(&db, &fleet).await;
    let task = create(&db, &fleet, daily(&script, machines(&fleet, &[0]))).await;
    db.fire_scheduled_task(&fleet.scope, task.id, OCCURRENCE)
        .await
        .expect("passage");
    let job = runs(&db, &fleet, &task).await[0];

    tick(&db, hub.as_ref(), OCCURRENCE + time::Duration::hours(7))
        .await
        .expect("passage");
    assert!(run_orders(&hub, &fleet, 0).is_empty());
    assert_eq!(
        closed_reason(&db, &fleet, job, 0).await,
        "script non envoyé avant la fin du délai de rattrapage"
    );
}

/// Portée d'un technicien de l'organisation du parc.
fn technician(fleet: &Fleet, id: &str) -> OrgScope {
    OrgScope::from_verified_claims(
        fleet.org.clone(),
        UserId::new(id).expect("utilisateur"),
        OrgRole::Technician,
    )
}

/// #460 : deux demandes simultanées (double clic, deux techniciens) ne créent qu'un passage, au nom
/// de la personne, sans toucher au prochain ; passé l'écart, un nouveau passage se crée.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn lancer_maintenant_ne_cree_qu_un_passage_meme_demande_en_meme_temps() {
    let db = database().await;
    let hub = FakeHub::new();
    let fleet = fleet(&db, &hub, 2).await;
    hub.set_online(fleet.agent(1), false);
    let script = script(&db, &fleet).await;
    let task = create(&db, &fleet, daily(&script, machines(&fleet, &[0, 1]))).await;

    let now = OffsetDateTime::now_utc();
    let mut requests = tokio::task::JoinSet::new();
    for i in 0..8 {
        let db = db.clone();
        let scope = technician(&fleet, &format!("tech{}", i % 2));
        let id = task.id;
        requests.spawn(async move { db.run_scheduled_task_now(&scope, id, now).await });
    }
    let (mut created, mut recent) = (Vec::new(), Vec::new());
    for run in requests.join_all().await {
        match run.expect("lancement") {
            ManualRun::Created(job) => created.push(job),
            ManualRun::Recent(job) => recent.push(job),
            other => panic!("inattendu : {other:?}"),
        }
    }
    assert_eq!(created.len(), 1, "un seul passage créé");
    assert_eq!(recent, vec![created[0]; 7]);
    assert_eq!(runs(&db, &fleet, &task).await, created);

    let job = db
        .get_command_job(&fleet.scope, created[0])
        .await
        .expect("exécution");
    assert!(job.author.starts_with("tech"), "{}", job.author);
    assert_eq!(job.scheduled_task_id, Some(task.id));
    let after = db
        .get_scheduled_task(&fleet.scope, task.id)
        .await
        .expect("tâche");
    assert_eq!(after.next_run_at, task.next_run_at);
    assert!(after.enabled);
    assert!(after.last_run_at.is_some());

    // Envoyé à l'appareil en ligne, l'autre attend ; un tour du planificateur ne renvoie rien.
    let sent = db
        .dispatch_queued_commands(&fleet.scope, hub.as_ref(), Some(job.id), now)
        .await
        .expect("envoi");
    assert_eq!(sent.dispatched, 1);
    tick(&db, hub.as_ref(), now).await.expect("passage");
    assert_eq!(run_orders(&hub, &fleet, 0), vec![job.id]);
    assert_eq!(
        status(&db, &fleet, job.id, fleet.machines[1].id).await,
        ResultStatus::Queued
    );

    // Passé l'écart, c'est un nouveau passage, qui remplace l'attente du précédent.
    let pool = sqlx::PgPool::connect(&std::env::var("DATABASE_URL").expect("DATABASE_URL"))
        .await
        .expect("connexion");
    sqlx::query(
        "UPDATE rmm.command_jobs SET created_at = created_at - make_interval(secs => $2) \
         WHERE id = $1",
    )
    .bind(job.id.0)
    .bind(f64::from(MANUAL_RUN_DEDUP_SECS + 1))
    .execute(&pool)
    .await
    .expect("vieillissement");
    // La tâche aussi : sinon c'est « antérieur à la modification » qui écarterait le passage.
    sqlx::query(
        "UPDATE rmm.scheduled_tasks SET updated_at = updated_at - make_interval(secs => $2) \
         WHERE id = $1",
    )
    .bind(task.id.0)
    .bind(f64::from(MANUAL_RUN_DEDUP_SECS + 1))
    .execute(&pool)
    .await
    .expect("vieillissement");
    let next = db
        .run_scheduled_task_now(
            &technician(&fleet, "tech0"),
            task.id,
            OffsetDateTime::now_utc(),
        )
        .await
        .expect("lancement");
    assert!(matches!(next, ManualRun::Created(other) if other != job.id));
    assert_eq!(
        status(&db, &fleet, job.id, fleet.machines[1].id).await,
        ResultStatus::Offline
    );
}

/// #460 : hors de la fenêtre de maintenance, rien n'est créé et la prochaine ouverture est dite ;
/// un rattrapage nul laisse tout de même le temps d'envoyer ; une tâche suspendue se lance et le
/// reste ; sans appareil actif ou avec un script à paramètre secret, rien n'est créé.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn lancer_maintenant_suit_les_regles_d_un_passage() {
    let db = database().await;
    let hub = FakeHub::new();
    let fleet = fleet(&db, &hub, 1).await;
    let script = script(&db, &fleet).await;
    let tech = technician(&fleet, "tech0");
    let window = db
        .create_maintenance_window(
            &fleet.scope,
            NewMaintenanceWindow {
                name: "Nuit".into(),
                rule: WindowRule {
                    timezone: "UTC".into(),
                    days_mask: 0x7f,
                    start_minute: 2 * 60,
                    duration_minutes: 120,
                },
            },
        )
        .await
        .expect("fenêtre");
    let mut request = daily(&script, machines(&fleet, &[0]));
    request.maintenance_window_id = Some(window.id);
    request.catchup_minutes = 0;
    request.enabled = false;
    let task = create(&db, &fleet, request).await;

    let noon = datetime!(2026-12-09 12:00 UTC);
    assert_eq!(
        db.run_scheduled_task_now(&tech, task.id, noon)
            .await
            .expect("hors fenêtre"),
        ManualRun::WindowClosed {
            next_opening_at: Some(datetime!(2026-12-10 02:00 UTC))
        }
    );
    assert!(runs(&db, &fleet, &task).await.is_empty());

    let night = datetime!(2026-12-10 02:30 UTC);
    let ManualRun::Created(job) = db
        .run_scheduled_task_now(&tech, task.id, night)
        .await
        .expect("lancement")
    else {
        panic!("un passage attendu");
    };
    // Rattrapage nul : l'envoi qui suit, quelques secondes plus tard, a encore le droit de partir.
    let report = tick(&db, hub.as_ref(), night + time::Duration::seconds(10))
        .await
        .expect("passage");
    assert_eq!(report.expired, 0);
    assert_eq!(run_orders(&hub, &fleet, 0), vec![job]);
    let after = db
        .get_scheduled_task(&fleet.scope, task.id)
        .await
        .expect("tâche");
    assert!(!after.enabled);
    assert_eq!(after.next_run_at, None);

    // Script devenu non planifiable, puis plus aucun appareil : refus, rien de créé.
    let unschedulable = create_named(&db, &fleet, &script, "Deux").await;
    db.update_script(
        &fleet.scope,
        script.id,
        ScriptUpdate {
            parameters: Some(vec![ParameterSpec {
                name: "CLE".into(),
                description: String::new(),
                default: None,
                secret: true,
            }]),
            ..ScriptUpdate::default()
        },
    )
    .await
    .expect("paramètre secret");
    assert!(matches!(
        db.run_scheduled_task_now(&tech, unschedulable.id, noon)
            .await,
        Err(Error::Rejected {
            code: "script_not_schedulable",
            ..
        })
    ));
    db.delete_machine(&fleet.scope, fleet.machines[0].id)
        .await
        .expect("machine retirée");
    assert!(matches!(
        db.run_scheduled_task_now(&tech, unschedulable.id, noon)
            .await,
        Err(Error::Rejected {
            code: "no_active_machine",
            ..
        })
    ));
    assert!(runs(&db, &fleet, &unschedulable).await.is_empty());
}

/// Seconde tâche active sur la première machine, sous un autre nom.
async fn create_named(db: &Database, fleet: &Fleet, script: &Script, name: &str) -> ScheduledTask {
    let mut request = daily(script, machines(fleet, &[0]));
    request.name = name.into();
    create(db, fleet, request).await
}

/// Activation seule, comme les routes « suspendre » et « reprendre ».
fn activation(enabled: bool) -> ScheduledTaskUpdate {
    ScheduledTaskUpdate {
        enabled: Some(enabled),
        ..ScheduledTaskUpdate::default()
    }
}

/// #460 : « lancer maintenant » lit la fenêtre de maintenance sur sa propre connexion. Avec un pool
/// d'une seule connexion, en demander une seconde sous le verrou de la tâche n'aboutirait jamais.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn lancer_maintenant_ne_prend_qu_une_connexion() {
    let url = std::env::var("DATABASE_URL").expect("DATABASE_URL");
    let db = Database::connect(&DatabaseConfig::new(url, 1).expect("configuration"))
        .await
        .expect("connexion");
    let hub = FakeHub::new();
    let fleet = fleet(&db, &hub, 1).await;
    let script = script(&db, &fleet).await;
    let window = db
        .create_maintenance_window(
            &fleet.scope,
            NewMaintenanceWindow {
                name: "Nuit".into(),
                rule: WindowRule {
                    timezone: "UTC".into(),
                    days_mask: 0x7f,
                    start_minute: 2 * 60,
                    duration_minutes: 120,
                },
            },
        )
        .await
        .expect("fenêtre");
    let mut request = daily(&script, machines(&fleet, &[0]));
    request.maintenance_window_id = Some(window.id);
    let task = create(&db, &fleet, request).await;

    let run = db
        .run_scheduled_task_now(
            &technician(&fleet, "tech0"),
            task.id,
            datetime!(2026-12-10 02:30 UTC),
        )
        .await
        .expect("lancement");
    assert!(matches!(run, ManualRun::Created(_)));
}

/// #460 : suspendre clôt les envois en attente, par la seule activation comme par une modification ;
/// un passage lancé à la main sur une tâche déjà suspendue part, même si la suspension est redemandée.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn suspendre_clot_les_envois_en_attente() {
    let db = database().await;
    let hub = FakeHub::new();
    let fleet = fleet(&db, &hub, 1).await;
    let machine = fleet.machines[0].id;
    let script = script(&db, &fleet).await;
    let tech = technician(&fleet, "tech0");
    let renamed = ScheduledTaskUpdate {
        name: Some("Autre nom".into()),
        ..activation(false)
    };
    for (name, suspension) in [("Seule", activation(false)), ("Retouchée", renamed)] {
        hub.set_online(fleet.agent(0), false);
        let task = create_named(&db, &fleet, &script, name).await;
        tick(&db, hub.as_ref(), OCCURRENCE).await.expect("passage");
        let job = runs(&db, &fleet, &task).await[0];
        assert_eq!(
            status(&db, &fleet, job, machine).await,
            ResultStatus::Queued
        );

        db.update_scheduled_task(&fleet.scope, task.id, suspension, OCCURRENCE)
            .await
            .expect("suspendue");
        assert_eq!(
            status(&db, &fleet, job, machine).await,
            ResultStatus::Offline
        );
        assert_eq!(
            closed_reason(&db, &fleet, job, 0).await,
            TASK_SUSPENDED_REASON
        );
        let audit = db
            .list_audit(&fleet.scope, PageRequest::first(1))
            .await
            .expect("journal");
        assert_eq!(audit.items[0].action, "scheduled_task.update");
        assert_eq!(audit.items[0].details["queued_closed"], 1);
        // L'appareil revient : rien ne part.
        hub.set_online(fleet.agent(0), true);
        tick(&db, hub.as_ref(), OCCURRENCE + time::Duration::minutes(1))
            .await
            .expect("passage");
        assert!(!run_orders(&hub, &fleet, 0).contains(&job));
    }

    // Tâche déjà suspendue, lancée à la main, appareil absent : l'envoi attend et part à son retour.
    hub.set_online(fleet.agent(0), false);
    let task = create_named(&db, &fleet, &script, "Déjà suspendue").await;
    db.update_scheduled_task(&fleet.scope, task.id, activation(false), CREATED)
        .await
        .expect("suspendue");
    let now = OffsetDateTime::now_utc();
    let ManualRun::Created(job) = db
        .run_scheduled_task_now(&tech, task.id, now)
        .await
        .expect("lancement")
    else {
        panic!("un passage attendu");
    };
    db.update_scheduled_task(&fleet.scope, task.id, activation(false), now)
        .await
        .expect("suspension redemandée");
    assert_eq!(
        status(&db, &fleet, job, machine).await,
        ResultStatus::Queued
    );
    hub.set_online(fleet.agent(0), true);
    tick(&db, hub.as_ref(), now).await.expect("passage");
    assert!(run_orders(&hub, &fleet, 0).contains(&job));
}

/// #460 : un passage annulé, ou antérieur à une modification de la tâche ou de son script, n'est pas
/// rendu à la place d'un nouveau.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn lancer_maintenant_ignore_un_passage_annule_ou_perime() {
    let db = database().await;
    let hub = FakeHub::new();
    let fleet = fleet(&db, &hub, 1).await;
    hub.set_online(fleet.agent(0), false);
    let script = script(&db, &fleet).await;
    let task = create(&db, &fleet, daily(&script, machines(&fleet, &[0]))).await;
    let tech = technician(&fleet, "tech0");
    let run = || async {
        db.run_scheduled_task_now(&tech, task.id, OffsetDateTime::now_utc())
            .await
            .expect("lancement")
    };

    let ManualRun::Created(first) = run().await else {
        panic!("un passage attendu");
    };
    db.cancel_queued_commands(&fleet.scope, first)
        .await
        .expect("annulation");
    let ManualRun::Created(second) = run().await else {
        panic!("le passage annulé ne compte pas");
    };
    assert_eq!(run().await, ManualRun::Recent(second));

    db.update_scheduled_task(
        &fleet.scope,
        task.id,
        ScheduledTaskUpdate {
            timeout_secs: Some(900),
            ..ScheduledTaskUpdate::default()
        },
        OffsetDateTime::now_utc(),
    )
    .await
    .expect("modification");
    let ManualRun::Created(third) = run().await else {
        panic!("la tâche a changé");
    };
    assert_ne!(third, second);
    assert_eq!(run().await, ManualRun::Recent(third));

    // Script corrigé dans la bibliothèque : relancer envoie la correction.
    db.update_script(
        &fleet.scope,
        script.id,
        ScriptUpdate {
            body: Some("Get-Date -Format o".into()),
            ..ScriptUpdate::default()
        },
    )
    .await
    .expect("script corrigé");
    assert!(matches!(run().await, ManualRun::Created(fourth) if fourth != third));
}
