//! Interrupteurs des fonctionnalités de l'organisation (ADR 0026) : tout activé par défaut ; une
//! fonctionnalité coupée est refusée à tous les rôles, owner compris (403 `feature_disabled`,
//! refus audité), disparaît des capacités de `GET /me` et du serveur MCP, et ses sessions ouvertes
//! sont fermées. Seuls owner et admin changent les interrupteurs, chaque changement audité.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use std::time::Duration;

use axum::http::{Method, StatusCode};
use common::*;
use rmm_protocol::command::{CommandFinished, CommandStatus, ExecContext, Shell};
use rmm_protocol::ids::{JobId, SessionId};
use rmm_server_core::repo::scripts::{NewScript, ParameterSpec, ScriptUpdate};
use rmm_server_core::{OrgFeatures, OrgScope, PageRequest, ScriptId};
use serde_json::{Value, json};

fn all_on() -> Value {
    json!({
        "remote_control": true,
        "terminal": true,
        "scripts": true,
        "files": true,
        "packages": true,
        "event_logs": true,
    })
}

fn with(off: &[&str]) -> Value {
    let mut body = all_on();
    for key in off {
        body[*key] = json!(false);
    }
    body
}

async fn put_features(app: &TestApp, token: &str, body: Value) -> Resp {
    app.call(Method::PUT, "/features", token, Some(body)).await
}

async fn capabilities(app: &TestApp, token: &str) -> Vec<Value> {
    let resp = app.get("/me", token).await;
    resp.expect(StatusCode::OK);
    resp.json()["capabilities"]
        .as_array()
        .expect("capacités")
        .clone()
}

/// Entrées d'audit de l'organisation : `(action, détails)`.
async fn audit(app: &TestApp, fleet: &Fleet) -> Vec<(String, Value)> {
    app.db
        .list_audit(
            &OrgScope::system_for(fleet.org.clone(), "test"),
            PageRequest::first(200),
        )
        .await
        .expect("audit")
        .items
        .into_iter()
        .map(|e| (e.action, e.details))
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_fonctionnalite_coupee_est_refusee_a_tous_les_roles_et_rallumable() {
    let app = app().await;
    let fleet = fleet(&app, "PC-FEAT").await;
    let owner = app.token(&fleet.org, &random_user(), "owner");
    let admin = app.token(&fleet.org, &random_user(), "admin");
    let tech = app.token(&fleet.org, &random_user(), "technician");
    let viewer = app.token(&fleet.org, &random_user(), "viewer");

    // Par défaut : tout activé, lisible par tout membre.
    for token in [&owner, &tech, &viewer] {
        let resp = app.get("/features", token).await;
        resp.expect(StatusCode::OK);
        assert_eq!(resp.json(), all_on());
    }
    assert!(
        capabilities(&app, &tech)
            .await
            .contains(&json!("open_terminal"))
    );

    // Ni technicien ni observateur ne changent les interrupteurs.
    for token in [&tech, &viewer] {
        let resp = put_features(&app, token, with(&["terminal"])).await;
        resp.expect(StatusCode::FORBIDDEN);
        assert_eq!(resp.code(), "forbidden");
    }
    assert_eq!(
        app.db
            .org_features(&fleet.scope)
            .await
            .expect("interrupteurs"),
        OrgFeatures::default()
    );
    // Corps incomplet : refusé, rien ne change.
    put_features(&app, &admin, json!({ "terminal": false }))
        .await
        .expect(StatusCode::UNPROCESSABLE_ENTITY);

    // L'admin coupe terminal et scripts.
    let resp = put_features(&app, &admin, with(&["terminal", "scripts"])).await;
    resp.expect(StatusCode::OK);
    assert_eq!(resp.json(), with(&["terminal", "scripts"]));

    // Refus à tous les rôles, owner compris, avec le code propre aux interrupteurs.
    let terminal = json!({ "shell": "powershell", "context": "system", "cols": 80, "rows": 24 });
    for token in [&owner, &admin, &tech] {
        let resp = app
            .post(
                &format!("/machines/{}/terminal-sessions", fleet.machine.id),
                token,
                terminal.clone(),
            )
            .await;
        resp.expect(StatusCode::FORBIDDEN);
        assert_eq!(resp.code(), "feature_disabled");
        let resp = app.get("/scripts", token).await;
        resp.expect(StatusCode::FORBIDDEN);
        assert_eq!(resp.code(), "feature_disabled");
    }
    // Un rôle à qui le rôle refuse déjà reste sur `forbidden`.
    let resp = app.get("/scripts", &viewer).await;
    resp.expect(StatusCode::FORBIDDEN);
    assert_eq!(resp.code(), "forbidden");
    // Le reste passe.
    app.get("/machines", &tech).await.expect(StatusCode::OK);

    // `GET /me` ne donne plus les capacités coupées, ni à l'owner.
    let caps = capabilities(&app, &owner).await;
    for cut in ["open_terminal", "run_commands", "manage_scripts"] {
        assert!(!caps.contains(&json!(cut)), "{cut} encore accordée");
    }
    for kept in ["remote_control", "transfer_files", "manage_features"] {
        assert!(caps.contains(&json!(kept)), "{kept} retirée");
    }

    // Changement et refus audités, avec la fonctionnalité en cause.
    let entries = audit(&app, &fleet).await;
    let update = entries
        .iter()
        .find(|(action, _)| action == "org_features.update")
        .expect("changement audité");
    assert_eq!(update.1["features"]["terminal"], false);
    assert_eq!(update.1["previous"]["terminal"], true);
    assert!(
        entries
            .iter()
            .any(|(action, details)| action == "authz.denied" && details["feature"] == "terminal"),
        "{entries:?}"
    );

    // L'owner rallume tout : le terminal s'ouvre de nouveau.
    put_features(&app, &owner, all_on())
        .await
        .expect(StatusCode::OK);
    app.post(
        &format!("/machines/{}/terminal-sessions", fleet.machine.id),
        &tech,
        terminal,
    )
    .await
    .expect(StatusCode::CREATED);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn couper_le_terminal_ferme_les_sessions_ouvertes_de_l_organisation() {
    let app = app().await;
    let fleet = fleet(&app, "PC-FEAT-SESS").await;
    let admin = app.token(&fleet.org, &random_user(), "admin");
    let resp = app
        .post(
            &format!("/machines/{}/terminal-sessions", fleet.machine.id),
            &admin,
            json!({ "shell": "bash", "context": "system", "cols": 80, "rows": 24 }),
        )
        .await;
    resp.expect(StatusCode::CREATED);
    let session = SessionId(
        resp.json()["session_id"]
            .as_str()
            .expect("session")
            .parse()
            .expect("uuid"),
    );
    assert!(app.relay.status(&fleet.org, session).is_some());

    // Couper une autre fonctionnalité ne touche pas au terminal.
    put_features(&app, &admin, with(&["files"]))
        .await
        .expect(StatusCode::OK);
    assert!(app.relay.status(&fleet.org, session).is_some());

    put_features(&app, &admin, with(&["files", "terminal"]))
        .await
        .expect(StatusCode::OK);
    let closed = tokio::time::timeout(Duration::from_secs(5), async {
        while app.relay.status(&fleet.org, session).is_some() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await;
    assert!(closed.is_ok(), "session terminal fermée");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn le_serveur_mcp_applique_les_interrupteurs() {
    let app = app().await;
    let fleet = fleet(&app, "PC-FEAT-MCP").await;
    app.db
        .set_ai_access(&fleet.scope, true)
        .await
        .expect("accès IA");
    app.db
        .set_org_features(
            &fleet.scope,
            OrgFeatures {
                scripts: false,
                ..OrgFeatures::default()
            },
        )
        .await
        .expect("interrupteurs");
    let token = app.mcp_token(&random_user(), &[(&fleet.org, "owner")]);

    let orgs = app.mcp_tool(&token, "orgs_list", json!({})).await;
    let capabilities = orgs["structuredContent"]["items"][0]["capabilities"]
        .as_array()
        .expect("capacités")
        .clone();
    assert!(!capabilities.contains(&json!("run_commands")));
    assert!(capabilities.contains(&json!("view_machines")));

    let refused = app.mcp_tool(&token, "scripts_list", json!({})).await;
    assert_eq!(refused["isError"], json!(true));
    assert_eq!(
        refused["structuredContent"]["error"],
        json!("feature_disabled")
    );
}

/// #57 : couper une fonctionnalité empêche de lancer, jamais d'arrêter. Après la coupure de
/// `scripts` et `packages`, une exécution en cours s'annule, les demandes d'agents IA se lisent et
/// s'arrêtent, un déploiement s'annule ; lancer reste refusé, et le rôle décide toujours.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn couper_une_fonctionnalite_laisse_arreter_ce_qui_tourne() {
    let app = app().await;
    let fleet = fleet(&app, "PC-ARRET").await;
    let owner = app.token(&fleet.org, &random_user(), "owner");
    let tech = app.token(&fleet.org, &random_user(), "technician");
    let viewer = app.token(&fleet.org, &random_user(), "viewer");
    let run = json!({
        "machine_ids": [fleet.machine.id],
        "context": "system",
        "shell": "powershell",
        "script": "Start-Sleep 600",
        "timeout_secs": 900
    });
    let resp = app.post("/executions", &tech, run.clone()).await;
    resp.expect(StatusCode::CREATED);
    let job = resp.json()["execution"]["id"]
        .as_str()
        .expect("id")
        .to_owned();

    put_features(&app, &owner, with(&["scripts", "packages"]))
        .await
        .expect(StatusCode::OK);

    // Lancer : refusé.
    let resp = app.post("/executions", &tech, run).await;
    resp.expect(StatusCode::FORBIDDEN);
    assert_eq!(resp.code(), "feature_disabled");
    // `GET /me` (#311) : la capacité coupée ne figure plus dans `capabilities`, mais reste dans
    // `role_capabilities`, pour que la console garde ses boutons d'arrêt ; un lecteur ne l'a nulle part.
    let me = app.get("/me", &tech).await;
    me.expect(StatusCode::OK);
    let me = me.json();
    let listed = |field: &str, capability: &str| {
        me[field]
            .as_array()
            .expect(field)
            .iter()
            .any(|c| c == capability)
    };
    assert!(!listed("capabilities", "run_commands"), "{me}");
    assert!(listed("role_capabilities", "run_commands"), "{me}");
    assert!(!listed("capabilities", "manage_packages"), "{me}");
    assert!(listed("role_capabilities", "manage_packages"), "{me}");
    let viewer_me = app.get("/me", &viewer).await.json();
    assert!(
        !viewer_me["role_capabilities"]
            .as_array()
            .expect("role_capabilities")
            .iter()
            .any(|c| c == "run_commands"),
        "{viewer_me}"
    );
    // Arrêter : permis au rôle.
    let resp = app
        .post(&format!("/executions/{job}/cancel"), &tech, json!({}))
        .await;
    resp.expect(StatusCode::ACCEPTED);
    assert_eq!(resp.json()["notified"], json!([fleet.machine.id]));
    app.get("/ai-actions", &tech).await.expect(StatusCode::OK);
    let unknown = uuid::Uuid::new_v4();
    app.post(&format!("/ai-actions/{unknown}/stop"), &tech, json!({}))
        .await
        .expect(StatusCode::NOT_FOUND);
    app.post(&format!("/deployments/{unknown}/cancel"), &owner, json!({}))
        .await
        .expect(StatusCode::NOT_FOUND);
    // Le rôle décide toujours : l'observateur ne peut ni annuler ni arrêter.
    let resp = app
        .post(&format!("/executions/{job}/cancel"), &viewer, json!({}))
        .await;
    resp.expect(StatusCode::FORBIDDEN);
    assert_eq!(resp.code(), "forbidden");
    let resp = app
        .post(
            &format!("/deployments/{unknown}/cancel"),
            &viewer,
            json!({}),
        )
        .await;
    resp.expect(StatusCode::FORBIDDEN);
    assert_eq!(resp.code(), "forbidden");
}

/// #346 : « paquets et correctifs » coupé, le relevé manuel est refusé à tous, sans joindre l'agent
/// ni laisser de réservation.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn sans_paquets_et_correctifs_le_releve_manuel_est_refuse() {
    let app = app().await;
    let fleet = fleet(&app, "PC-SANS-CORRECTIFS").await;
    let owner = app.token(&fleet.org, &random_user(), "owner");
    let tech = app.token(&fleet.org, &random_user(), "technician");
    put_features(&app, &owner, with(&["packages"]))
        .await
        .expect(StatusCode::OK);
    let path = format!("/machines/{}/windows-updates/refresh", fleet.machine.id);
    for token in [&owner, &tech] {
        let resp = app.post(&path, token, json!({})).await;
        resp.expect(StatusCode::FORBIDDEN);
        assert_eq!(resp.code(), "feature_disabled");
    }
    assert!(app.hub.sent_to(&fleet.agent()).is_empty());
    assert!(
        app.db
            .machines_scanning_updates(&fleet.scope)
            .await
            .expect("relevés en cours")
            .is_empty()
    );
}

/// Tâche planifiée active sur la machine du parc : son script et la tâche telle que la rend l'API.
async fn scheduled_task(app: &TestApp, fleet: &Fleet, token: &str) -> (ScriptId, Value) {
    let script = app
        .db
        .create_script(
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
        .expect("script");
    let resp = app
        .post(
            "/scheduled-tasks",
            token,
            json!({
                "name": script.name,
                "script_id": script.id,
                "machine_ids": [fleet.machine.id],
                "context": "system",
                "cron": "0 3 * * *",
                "timezone": "Europe/Paris",
                "catchup_minutes": 60,
                "timeout_secs": 600
            }),
        )
        .await;
    resp.expect(StatusCode::CREATED);
    (script.id, resp.json())
}

/// `task` avec les champs de `changes` remplacés : corps d'un `PUT`.
fn changed(task: &Value, changes: Value) -> Value {
    let mut body = task.clone();
    for (field, value) in changes.as_object().expect("champs") {
        body[field] = value.clone();
    }
    body
}

/// #464, #311 : « scripts » coupé, suspendre et supprimer une tâche planifiée restent permis au rôle
/// seul. Tout le reste (modifier, suspendre en modifiant, réactiver) demande la fonctionnalité, et un
/// rôle sans le droit d'arrêter reste refusé.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn scripts_coupe_suspendre_et_supprimer_une_tache_planifiee_restent_permis_au_role() {
    let app = app().await;
    let fleet = fleet(&app, "PC-TACHE").await;
    let owner = app.token(&fleet.org, &random_user(), "owner");
    let tech = app.token(&fleet.org, &random_user(), "technician");
    let viewer = app.token(&fleet.org, &random_user(), "viewer");
    let (_, task) = scheduled_task(&app, &fleet, &tech).await;
    let path = format!("/scheduled-tasks/{}", task["id"].as_str().expect("id"));
    let suspended = changed(&task, json!({ "enabled": false }));
    let put = |token: &str, body: Value| {
        let (app, path, token) = (&app, path.clone(), token.to_owned());
        async move { app.call(Method::PUT, &path, &token, Some(body)).await }
    };
    put_features(&app, &owner, with(&["scripts"]))
        .await
        .expect(StatusCode::OK);

    // Le rôle décide toujours : l'observateur ne suspend ni ne supprime.
    let resp = put(&viewer, suspended.clone()).await;
    resp.expect(StatusCode::FORBIDDEN);
    assert_eq!(resp.code(), "forbidden");
    let resp = app.call(Method::DELETE, &path, &viewer, None).await;
    resp.expect(StatusCode::FORBIDDEN);
    assert_eq!(resp.code(), "forbidden");
    // Suspendre en changeant autre chose, ou modifier : la fonctionnalité est exigée.
    for changes in [
        json!({ "enabled": false, "name": "Autre nom" }),
        json!({ "enabled": false, "cron": "0 4 * * *" }),
        json!({ "enabled": false, "context": "logged_on_user" }),
        json!({ "enabled": false, "machine_ids": [], "group_id": fleet.group.id }),
        json!({ "name": "Autre nom" }),
    ] {
        let resp = put(&tech, changed(&task, changes.clone())).await;
        resp.expect(StatusCode::FORBIDDEN);
        assert_eq!(resp.code(), "feature_disabled", "{changes}");
    }
    assert_eq!(app.get(&path, &tech).await.json(), task, "rien n'a changé");

    // Suspendre seulement : permis.
    let resp = put(&tech, suspended.clone()).await;
    resp.expect(StatusCode::OK);
    let after = resp.json();
    assert_eq!(after["enabled"], json!(false));
    assert_eq!(after["next_run_at"], Value::Null);
    for field in ["name", "script_id", "machine_ids", "cron", "timezone"] {
        assert_eq!(after[field], task[field], "{field}");
    }
    // Réactiver : refusé.
    let resp = put(&tech, task.clone()).await;
    resp.expect(StatusCode::FORBIDDEN);
    assert_eq!(resp.code(), "feature_disabled");
    // Supprimer : permis.
    app.call(Method::DELETE, &path, &tech, None)
        .await
        .expect(StatusCode::NO_CONTENT);
    app.get(&path, &tech).await.expect(StatusCode::NOT_FOUND);
}

/// #464 : une tâche dont le script a reçu un paramètre qui ne se planifie pas, ou dont une machine a
/// quitté le parc, se suspend toujours. La modifier ou la réactiver refait tous les contrôles.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_tache_devenue_invalide_se_suspend_toujours() {
    let app = app().await;
    let fleet = fleet(&app, "PC-TACHE-INVALIDE").await;
    let tech = app.token(&fleet.org, &random_user(), "technician");
    let (script, by_script) = scheduled_task(&app, &fleet, &tech).await;
    let (_, by_machine) = scheduled_task(&app, &fleet, &tech).await;
    app.db
        .update_script(
            &fleet.scope,
            script,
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
    app.db
        .delete_machine(&fleet.scope, fleet.machine.id)
        .await
        .expect("machine retirée");

    for (task, refused) in [
        (by_script, StatusCode::BAD_REQUEST),
        (by_machine, StatusCode::NOT_FOUND),
    ] {
        let path = format!("/scheduled-tasks/{}", task["id"].as_str().expect("id"));
        let put = |body: Value| {
            let (app, path, tech) = (&app, path.clone(), tech.clone());
            async move { app.call(Method::PUT, &path, &tech, Some(body)).await }
        };
        put(changed(
            &task,
            json!({ "enabled": false, "name": "Autre nom" }),
        ))
        .await
        .expect(refused);
        let resp = put(changed(&task, json!({ "enabled": false }))).await;
        resp.expect(StatusCode::OK);
        assert_eq!(resp.json()["enabled"], json!(false));
        put(task.clone()).await.expect(refused);
    }
}

/// Script d'annulation de la console sur un poste Windows.
const REBOOT_CANCEL: &str = include_str!("../src/reboot/cancel-windows.ps1");

fn execution(fleet: &Fleet, script: &str) -> Value {
    json!({
        "machine_ids": [fleet.machine.id],
        "context": "system",
        "shell": "powershell",
        "script": script,
        "timeout_secs": 60
    })
}

/// Lance `script` et rapporte son code de retour, « scripts » activé.
async fn run_to_exit(app: &TestApp, fleet: &Fleet, token: &str, script: &str, exit_code: i32) {
    let resp = app
        .post("/executions", token, execution(fleet, script))
        .await;
    resp.expect(StatusCode::CREATED);
    let id = resp.json()["execution"]["id"]
        .as_str()
        .expect("id")
        .parse()
        .expect("uuid");
    finish(app, fleet, id, exit_code).await;
}

async fn finish(app: &TestApp, fleet: &Fleet, job: uuid::Uuid, exit_code: i32) {
    app.db
        .finish_command(
            &fleet.scope,
            fleet.machine.id,
            &CommandFinished {
                job_id: JobId(job),
                status: CommandStatus::Completed { exit_code },
                context: ExecContext::System,
                started_at: time::OffsetDateTime::now_utc(),
                duration_ms: 10,
                output_truncated: false,
            },
        )
        .await
        .expect("fin rapportée");
}

const REBOOT: &str = "# rmm:reboot delay=15\nshutdown.exe /r /t 900\n";

/// #505 : « scripts » coupé, un redémarrage déjà prévu par la console s'annule au rôle seul. Une fois
/// annulé, il n'y a plus rien à arrêter : la demande suivante est refusée.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn scripts_coupe_un_redemarrage_prevu_s_annule_au_role_seul() {
    let app = app().await;
    let fleet = fleet(&app, "PC-REDEMARRAGE").await;
    let owner = app.token(&fleet.org, &random_user(), "owner");
    let tech = app.token(&fleet.org, &random_user(), "technician");
    let viewer = app.token(&fleet.org, &random_user(), "viewer");
    run_to_exit(&app, &fleet, &tech, REBOOT, 0).await;
    put_features(&app, &owner, with(&["scripts"]))
        .await
        .expect(StatusCode::OK);

    let cancel = execution(&fleet, REBOOT_CANCEL);
    let resp = app.post("/executions", &viewer, cancel.clone()).await;
    resp.expect(StatusCode::FORBIDDEN);
    assert_eq!(resp.code(), "forbidden");
    let resp = app.post("/executions", &tech, cancel.clone()).await;
    resp.expect(StatusCode::CREATED);
    assert_eq!(resp.json()["dispatched"], json!([fleet.machine.id]));
    let id = resp.json()["execution"]["id"]
        .as_str()
        .expect("id")
        .parse()
        .expect("uuid");
    finish(&app, &fleet, id, 0).await;

    let resp = app.post("/executions", &tech, cancel).await;
    resp.expect(StatusCode::FORBIDDEN);
    assert_eq!(resp.code(), "feature_disabled");
}

/// #505, borne : « scripts » coupé, rien d'autre que cet arrêt ne part. Ni script libre, même posé sous
/// le repère de la console, ni annulation retouchée, ni annulation sans redémarrage prévu.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn scripts_coupe_seul_l_arret_d_un_redemarrage_prevu_part() {
    let app = app().await;
    let planned = fleet(&app, "PC-PREVU").await;
    let owner = app.token(&planned.org, &random_user(), "owner");
    let tech = app.token(&planned.org, &random_user(), "technician");
    // Même organisation : l'un a un redémarrage prévu, l'autre l'a refusé (code 1190).
    let refused = Fleet {
        org: planned.org.clone(),
        scope: planned.scope.clone(),
        group: planned.group.clone(),
        machine: enroll(
            &app,
            &planned.scope,
            &planned.group,
            &["PC-REFUSE".to_owned()],
        )
        .await
        .pop()
        .expect("machine"),
    };
    run_to_exit(&app, &planned, &tech, REBOOT, 0).await;
    run_to_exit(&app, &refused, &tech, REBOOT, 1190).await;
    let stored = app
        .db
        .create_script(
            &planned.scope,
            NewScript {
                name: "Annulation".into(),
                description: String::new(),
                shell: Shell::PowerShell,
                body: REBOOT_CANCEL.into(),
                parameters: Vec::new(),
            },
        )
        .await
        .expect("script");
    put_features(&app, &owner, with(&["scripts"]))
        .await
        .expect(StatusCode::OK);
    let before = app.hub.sent_to(&planned.agent()).len();

    let cancel = execution(&planned, REBOOT_CANCEL);
    let with_extra_line = format!("{REBOOT_CANCEL}Get-Date\n");
    for (what, body) in [
        ("script libre", execution(&planned, "Get-Date")),
        ("redémarrage", execution(&planned, REBOOT)),
        (
            "repère seul",
            execution(&planned, "# rmm:reboot-cancel\nGet-Date\n"),
        ),
        ("ligne ajoutée", execution(&planned, &with_extra_line)),
        ("script d'un autre système", {
            let linux = include_str!("../src/reboot/cancel-linux.sh");
            changed(&execution(&planned, linux), json!({ "shell": "sh" }))
        }),
        (
            "autre interpréteur",
            changed(&cancel, json!({ "shell": "bash" })),
        ),
        (
            "autre compte",
            changed(&cancel, json!({ "context": "logged_on_user" })),
        ),
        (
            "paramètre",
            changed(
                &cancel,
                json!({ "parameters": [{ "name": "PATH", "value": "x", "secret": false }] }),
            ),
        ),
        (
            "autre délai",
            changed(&cancel, json!({ "timeout_secs": 3600 })),
        ),
        (
            "bibliothèque",
            changed(&cancel, json!({ "script": null, "script_id": stored.id })),
        ),
        (
            "plusieurs appareils",
            changed(
                &cancel,
                json!({ "machine_ids": [planned.machine.id, refused.machine.id] }),
            ),
        ),
        (
            "redémarrage refusé",
            changed(&cancel, json!({ "machine_ids": [refused.machine.id] })),
        ),
    ] {
        let resp = app.post("/executions", &tech, body).await;
        assert_eq!(resp.status, StatusCode::FORBIDDEN, "{what}");
        assert_eq!(resp.code(), "feature_disabled", "{what}");
    }
    assert_eq!(app.hub.sent_to(&planned.agent()).len(), before);
    // Témoin : la même demande, intacte, passe.
    app.post("/executions", &tech, cancel)
        .await
        .expect(StatusCode::CREATED);
}

/// #460 : « scripts » coupé, la route de suspension reste permise au rôle seul ; reprendre et lancer
/// maintenant demandent la fonctionnalité. Un rôle sans le droit reste refusé.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn scripts_coupe_seule_la_suspension_d_une_tache_planifiee_reste_permise() {
    let app = app().await;
    let fleet = fleet(&app, "PC-SUSPEND").await;
    let owner = app.token(&fleet.org, &random_user(), "owner");
    let tech = app.token(&fleet.org, &random_user(), "technician");
    let viewer = app.token(&fleet.org, &random_user(), "viewer");
    let (_, task) = scheduled_task(&app, &fleet, &tech).await;
    let path = format!("/scheduled-tasks/{}", task["id"].as_str().expect("id"));
    let call = |token: &str, action: &str| {
        let (app, path, token) = (&app, format!("{path}/{action}"), token.to_owned());
        async move { app.call(Method::POST, &path, &token, None).await }
    };
    put_features(&app, &owner, with(&["scripts"]))
        .await
        .expect(StatusCode::OK);

    for action in ["run", "suspend", "resume"] {
        let resp = call(&viewer, action).await;
        resp.expect(StatusCode::FORBIDDEN);
        assert_eq!(resp.code(), "forbidden", "{action}");
    }
    for action in ["run", "resume"] {
        let resp = call(&tech, action).await;
        resp.expect(StatusCode::FORBIDDEN);
        assert_eq!(resp.code(), "feature_disabled", "{action}");
    }
    assert_eq!(app.get(&path, &tech).await.json(), task, "rien n'a changé");
    let resp = call(&tech, "suspend").await;
    resp.expect(StatusCode::OK);
    assert_eq!(resp.json()["enabled"], json!(false));
    assert_eq!(resp.json()["next_run_at"], Value::Null);
}
