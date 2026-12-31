//! Onglet « Activité » d'un appareil (issue #456) par l'API : ce que chaque rôle y lit. Le journal
//! d'audit a son propre droit de lecture ; l'activité ne doit pas être un chemin détourné vers lui.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use axum::http::StatusCode;
use common::*;
use rmm_protocol::command::{ExecContext, Shell};
use rmm_protocol::help::HelpOrigin;
use rmm_server_core::repo::commands::NewCommandJob;
use serde_json::{Value, json};

/// Natures tirées du seul journal d'audit.
const FROM_JOURNAL: [&str; 4] = ["remote_control", "terminal", "file", "group"];

fn kinds(page: &Value) -> Vec<&str> {
    page["items"]
        .as_array()
        .expect("items")
        .iter()
        .map(|e| e["kind"].as_str().expect("kind"))
        .collect()
}

async fn denials(app: &TestApp, fleet: &Fleet, user: &str) -> usize {
    audit_actions(app, &fleet.scope)
        .await
        .into_iter()
        .filter(|(action, actor, _)| action == "authz.denied" && actor == user)
        .count()
}

/// Un script, une demande d'aide ouverte, un vrai terminal (écrit au journal par le relais) et un
/// changement de groupe.
async fn seed(app: &TestApp, fleet: &Fleet) {
    app.db
        .create_command_job(
            &fleet.scope,
            NewCommandJob {
                shell: Shell::PowerShell,
                context: ExecContext::System,
                script: "Get-Date".into(),
                parameters: Vec::new(),
                script_id: None,
                timeout_secs: 60,
                max_output_bytes: 1024,
                machines: vec![fleet.machine.id],
            },
        )
        .await
        .expect("exécution");
    app.db
        .record_help_request(
            &fleet.scope,
            fleet.machine.id,
            HelpOrigin::Home,
            Some("Écran noir"),
        )
        .await
        .expect("demande")
        .expect("ouverte");
    let owner = app.token(&fleet.org, &random_user(), "owner");
    app.post(
        &format!("/machines/{}/terminal-sessions", fleet.machine.id),
        &owner,
        json!({ "shell": "powershell", "context": "system", "cols": 120, "rows": 30 }),
    )
    .await
    .expect(StatusCode::CREATED);
    app.db
        .move_machine_to_group(&fleet.scope, fleet.machine.id, fleet.group.id)
        .await
        .expect("groupe");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn sans_le_droit_de_lire_le_journal_l_activite_n_en_montre_rien() {
    let app = app().await;
    let fleet = fleet(&app, "PC-ACTIVITE").await;
    seed(&app, &fleet).await;
    let url = format!("/machines/{}/activity", fleet.machine.id);

    for role in ["technician", "viewer"] {
        let user = random_user();
        let token = app.token(&fleet.org, &user, role);
        // Témoin : ce rôle ne lit pas le journal lui-même.
        app.get("/audit", &token)
            .await
            .expect(StatusCode::FORBIDDEN);
        let before = denials(&app, &fleet, &user).await;

        let resp = app.get(&url, &token).await;
        resp.expect(StatusCode::OK);
        let page = resp.json();
        assert_eq!(page["journal_included"], false, "{role}");
        assert_eq!(page["history_days"], HISTORY_DAYS);
        assert_eq!(kinds(&page), ["help_request", "script"], "{role}");

        for kind in FROM_JOURNAL {
            app.get(&format!("{url}?kind={kind}"), &token)
                .await
                .expect(StatusCode::FORBIDDEN);
        }
        assert_eq!(
            denials(&app, &fleet, &user).await,
            before + FROM_JOURNAL.len(),
            "{role} : chaque refus est audité"
        );
    }

    for role in ["owner", "admin"] {
        let token = app.token(&fleet.org, &random_user(), role);
        let resp = app.get(&url, &token).await;
        resp.expect(StatusCode::OK);
        let page = resp.json();
        assert_eq!(page["journal_included"], true, "{role}");
        assert_eq!(
            kinds(&page),
            ["group", "terminal", "help_request", "script"],
            "{role}"
        );
        let terminal = &page["items"][1];
        assert_eq!(terminal["outcome"], "unfinished", "{terminal}");
        assert!(terminal["recording_id"].is_string(), "{terminal}");
        assert_eq!(page["items"][3]["label"], "Get-Date");
        assert!(
            !resp.text().contains("Écran noir"),
            "texte de l'utilisateur"
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn l_activite_est_bornee_filtree_et_refuse_un_parametre_invalide() {
    let app = app().await;
    let fleet = fleet(&app, "PC-FILTRES").await;
    seed(&app, &fleet).await;
    let token = app.token(&fleet.org, &random_user(), "admin");
    let url = format!("/machines/{}/activity", fleet.machine.id);

    let resp = app.get(&format!("{url}?limit=1&offset=1"), &token).await;
    resp.expect(StatusCode::OK);
    assert_eq!(kinds(&resp.json()), ["terminal"]);
    assert_eq!(resp.json()["next_offset"], 2);

    let resp = app.get(&format!("{url}?kind=script"), &token).await;
    assert_eq!(kinds(&resp.json()), ["script"]);
    let resp = app
        .get(&format!("{url}?until=2020-01-01T00:00:00Z"), &token)
        .await;
    assert!(kinds(&resp.json()).is_empty());

    for query in ["kind=inconnue", "since=hier"] {
        app.get(&format!("{url}?{query}"), &token)
            .await
            .expect(StatusCode::BAD_REQUEST);
    }
}

/// Le texte exact de la console est une annulation ; la même première ligne suivie d'autre chose, un script.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn l_annulation_d_un_redemarrage_est_reconnue_a_son_texte_exact() {
    let app = app().await;
    let fleet = fleet(&app, "PC-ANNULATION").await;
    let token = app.token(&fleet.org, &random_user(), "technician");
    let cancel = include_str!("../src/reboot/cancel-windows.ps1");
    for script in [cancel.to_owned(), format!("{cancel}Get-Date\n")] {
        app.post(
            "/executions",
            &token,
            json!({
                "machine_ids": [fleet.machine.id],
                "context": "system",
                "shell": "powershell",
                "script": script,
                "timeout_secs": 60
            }),
        )
        .await
        .expect(StatusCode::CREATED);
    }
    let url = format!("/machines/{}/activity?kind=script", fleet.machine.id);
    let resp = app.get(&url, &token).await;
    resp.expect(StatusCode::OK);
    let page = resp.json();
    assert_eq!(kinds(&page), ["script", "script"]);
    assert!(page["items"][0]["action"].is_null(), "{page}");
    assert_eq!(page["items"][1]["action"], "cancel_reboot");
}
