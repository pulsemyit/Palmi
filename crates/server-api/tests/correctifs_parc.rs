//! Correctifs du parc (#450) par l'API : le nombre d'appareils annoncé sur un correctif est celui de
//! la liste, un appareil jamais relevé n'y figure pas, et le filtre « sans relevé récent ».

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use axum::http::StatusCode;
use common::*;
use rmm_protocol::package::WindowsUpdate;
use serde_json::{Value, json};
use time::OffsetDateTime;

fn hostnames(page: &Value) -> Vec<&str> {
    page["items"]
        .as_array()
        .expect("items")
        .iter()
        .map(|m| m["hostname"].as_str().expect("hostname"))
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn le_compte_d_un_correctif_est_celui_de_sa_liste_sans_appareil_jamais_releve() {
    let app = app().await;
    let f = fleet(&app, "PC-RELEVE-1").await;
    let others = enroll(
        &app,
        &f.scope,
        &f.group,
        &["PC-RELEVE-2".to_owned(), "PC-JAMAIS".to_owned()],
    )
    .await;
    let second = others
        .iter()
        .find(|m| m.hostname == "PC-RELEVE-2")
        .expect("seconde machine");
    let update: WindowsUpdate = serde_json::from_value(json!({
        "update_id": "upd-parc", "revision": 1, "title": "Mise à jour cumulative",
        "kb_article_ids": ["5048667"], "severity": "Critical",
        "is_downloaded": false, "reboot_required": true,
    }))
    .expect("correctif");
    for machine in [f.machine.id, second.id] {
        app.db
            .store_pending_updates(
                &f.scope,
                machine,
                std::slice::from_ref(&update),
                OffsetDateTime::now_utc(),
            )
            .await
            .expect("relevé");
    }
    let token = app.token(&f.org, &random_user(), "viewer");

    let updates = app.get("/windows-updates", &token).await;
    updates.expect(StatusCode::OK);
    assert_eq!(updates.json()["items"][0]["machine_count"], 2);
    let machines = app.get("/windows-updates/upd-parc/machines", &token).await;
    machines.expect(StatusCode::OK);
    assert_eq!(machines.json()["total"], 2);
    assert_eq!(hostnames(&machines.json()), ["PC-RELEVE-1", "PC-RELEVE-2"]);

    let outdated = app
        .get("/windows-updates/machines?outdated=true", &token)
        .await;
    outdated.expect(StatusCode::OK);
    assert_eq!(outdated.json()["total"], 1);
    assert_eq!(hostnames(&outdated.json()), ["PC-JAMAIS"]);
    assert!(outdated.json()["items"][0]["pending_count"].is_null());
    let all = app.get("/windows-updates/machines", &token).await;
    assert_eq!(all.json()["total"], 3);
}
