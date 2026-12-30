//! Gestes d'une tâche planifiée (#460) par l'API : lancer maintenant, suspendre, reprendre.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use axum::http::{Method, StatusCode};
use common::*;
use rmm_protocol::command::Shell;
use rmm_protocol::messages::ServerMessage;
use rmm_server_core::repo::scripts::NewScript;
use serde_json::{Value, json};
use time::OffsetDateTime;

/// Tâche planifiée active sur la machine du parc, telle que la rend l'API.
async fn task(app: &TestApp, fleet: &Fleet, token: &str, window: Option<&str>) -> Value {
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
                "timeout_secs": 600,
                "maintenance_window_id": window
            }),
        )
        .await;
    resp.expect(StatusCode::CREATED);
    resp.json()
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn lancer_maintenant_envoie_le_passage_au_nom_de_la_personne() {
    let app = app().await;
    let fleet = fleet(&app, "PC-LANCER").await;
    let user = random_user();
    let tech = app.token(&fleet.org, &user, "technician");
    let other = app.token(&fleet.org, &random_user(), "admin");
    let task = task(&app, &fleet, &tech, None).await;
    let path = format!("/scheduled-tasks/{}", task["id"].as_str().expect("id"));

    let first = app
        .call(Method::POST, &format!("{path}/run"), &tech, None)
        .await;
    first.expect(StatusCode::CREATED);
    assert_eq!(first.json()["created"], json!(true));
    let execution = first.json()["execution_id"].clone();
    // Parti tout de suite, une fois.
    let orders = app
        .hub
        .sent_to(&fleet.agent())
        .into_iter()
        .filter(|m| matches!(m, ServerMessage::RunCommand(_)))
        .count();
    assert_eq!(orders, 1);

    let second = app
        .call(Method::POST, &format!("{path}/run"), &other, None)
        .await;
    second.expect(StatusCode::OK);
    assert_eq!(
        second.json(),
        json!({ "execution_id": execution, "created": false })
    );

    let detail = app
        .get(
            &format!("/executions/{}", execution.as_str().expect("id")),
            &tech,
        )
        .await
        .json();
    assert_eq!(detail["author"], json!(user));
    assert_eq!(detail["scheduled_task_id"], task["id"]);
    let after = app.get(&path, &tech).await.json();
    assert_eq!(after["next_run_at"], task["next_run_at"]);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn suspendre_et_reprendre_gardent_la_modification_d_un_autre_membre() {
    let app = app().await;
    let fleet = fleet(&app, "PC-REPRENDRE").await;
    let tech = app.token(&fleet.org, &random_user(), "technician");
    let task = task(&app, &fleet, &tech, None).await;
    let path = format!("/scheduled-tasks/{}", task["id"].as_str().expect("id"));
    let mut renamed = task.clone();
    renamed["name"] = json!("Renommée par un collègue");
    renamed["timeout_secs"] = json!(900);

    // La personne a l'ancienne version sous les yeux ; son collègue modifie, puis elle suspend.
    for (action, enabled) in [("suspend", false), ("resume", true)] {
        app.call(Method::PUT, &path, &tech, Some(renamed.clone()))
            .await
            .expect(StatusCode::OK);
        let resp = app
            .call(Method::POST, &format!("{path}/{action}"), &tech, None)
            .await;
        resp.expect(StatusCode::OK);
        let after = resp.json();
        assert_eq!(after["enabled"], json!(enabled), "{action}");
        assert_eq!(after["name"], json!("Renommée par un collègue"));
        assert_eq!(after["timeout_secs"], json!(900));
        assert_eq!(after["next_run_at"].is_null(), !enabled);
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn hors_fenetre_le_lancement_dit_la_prochaine_ouverture() {
    let app = app().await;
    let fleet = fleet(&app, "PC-FENETRE").await;
    let tech = app.token(&fleet.org, &random_user(), "technician");
    // Fenêtre d'une heure qui commence dans six heures (UTC) : fermée maintenant.
    let start = (u32::from(OffsetDateTime::now_utc().hour()) + 6) % 24;
    let window = app
        .db
        .create_maintenance_window(
            &fleet.scope,
            rmm_server_core::repo::maintenance::NewMaintenanceWindow {
                name: "Plus tard".into(),
                rule: rmm_server_core::repo::maintenance::WindowRule {
                    timezone: "UTC".into(),
                    days_mask: 0x7f,
                    start_minute: start * 60,
                    duration_minutes: 60,
                },
            },
        )
        .await
        .expect("fenêtre");
    let task = task(&app, &fleet, &tech, Some(&window.id.0.to_string())).await;
    let path = format!("/scheduled-tasks/{}", task["id"].as_str().expect("id"));

    let resp = app
        .call(Method::POST, &format!("{path}/run"), &tech, None)
        .await;
    resp.expect(StatusCode::CONFLICT);
    assert_eq!(resp.code(), "window_closed");
    assert!(
        resp.json()["next_opening_at"].is_string(),
        "{}",
        resp.text()
    );
    assert_eq!(app.hub.sent_count(), 0);
}
