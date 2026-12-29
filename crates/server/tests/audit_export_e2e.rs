//! Essai 4 de l'ADR 0045, partie « arrêt du serveur » (#77) : le vrai serveur envoie son journal d'audit au
//! collecteur de test pendant qu'un terminal est ouvert, puis s'arrête. Ce que l'arrêt inscrit arrive au
//! collecteur, au plus tard au démarrage suivant.
//!
//! Seul essai de ce binaire : l'envoi couvre toute la base, et un serveur voisin sans collecteur le
//! désactiverait.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]
#![cfg(target_os = "linux")]

#[path = "../../server-tasks/tests/common/collector.rs"]
mod collector;
mod common;

use collector::{Collector, Pki};
use common::*;

/// Attend que le collecteur ait reçu `action` de l'organisation `org`.
async fn received(collector: &Collector, org: &Org, action: &str) -> Value {
    tokio::time::timeout(STEP, async {
        loop {
            let found = collector
                .messages()
                .into_iter()
                .find(|m| m["action"] == action && m["organization_id"] == org.id.as_str());
            if let Some(message) = found {
                return message;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("{action} absent du collecteur"))
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn essai_4_ce_que_l_arret_du_serveur_inscrit_arrive_au_collecteur() {
    let pki = Pki::new();
    let collector = Collector::start(&pki).await;
    let file = |name: &str| pki.file(name).display().to_string();
    let settings = [
        ("RMM_AUDIT_EXPORT_ADDRESS", collector.addr.to_string()),
        ("RMM_AUDIT_EXPORT_SERVER_NAME", "localhost".to_owned()),
        ("RMM_AUDIT_EXPORT_CA_FILE", file("ca.pem")),
        ("RMM_AUDIT_EXPORT_CERT_FILE", file("client.pem")),
        ("RMM_AUDIT_EXPORT_KEY_FILE", file("client.key")),
    ];
    let server = Server::start_with(&settings).await;
    let org = organisation(&server.db, Some("203.0.113.0/24")).await;
    let owner = server.token(&org.id, &random_id("usr"), "owner");
    let agent = RunningAgent::enroll(&server, &org).await;
    let machine = agent.machine(&server.db).await;
    let (session_id, viewer_token, path) = open_terminal(&server, &owner, &machine).await;
    let ws = open_viewer(&server, &path, &owner, TECH_IP)
        .await
        .expect("jambe spectateur");
    let mut viewer = Viewer::join(ws, &session_id, &viewer_token).await;
    viewer.type_text("echo \"vivant-\"ok\n").await;
    viewer.read_until("vivant-ok").await;
    // Refus : un lecteur n'ouvre pas de terminal.
    let reader = server.token(&org.id, &random_id("usr"), "viewer");
    let (status, _) = server
        .api(
            "POST",
            &format!("/machines/{}/terminal-sessions", machine.id),
            &reader,
            TECH_IP,
            Some(json!({ "shell": "sh", "context": "system", "cols": 80, "rows": 24 })),
        )
        .await;
    assert_eq!(status, 403);

    // L'envoi se fait pendant la marche, sans attendre l'arrêt.
    let open = received(&collector, &org, "terminal.open").await;
    assert_eq!(open["outcome"], "success");
    let sender = " console.rmm.test rmm-server - audit - ";
    assert!(collector.text().contains(sender), "nom de l'instance");

    let db = server.db.clone();
    server.stop().await;
    agent.stop().await;

    let server = Server::start_with(&settings).await;
    let close = received(&collector, &org, "terminal.close").await;
    assert_eq!(close["details"]["reason"], "arrêt du serveur");
    assert_eq!(close["correlation_id"], session_id.as_str());
    received(&collector, &org, "terminal.leave").await;
    server.stop().await;

    // Des deux côtés, le même journal de l'organisation, refus compris.
    let entries = db
        .list_audit(&org.scope, PageRequest::first(200))
        .await
        .expect("journal")
        .items;
    assert!(
        entries
            .iter()
            .any(|e| e.outcome == rmm_server_core::Outcome::Denied),
        "refus au journal : {entries:?}"
    );
    let messages = collector.messages();
    for entry in &entries {
        let id = entry.event_id.to_string();
        let sent = messages
            .iter()
            .find(|m| m["event_id"] == id.as_str())
            .unwrap_or_else(|| panic!("{} absent du collecteur", entry.action));
        assert_eq!(sent["action"], entry.action);
        assert_eq!(sent["outcome"], entry.outcome.as_str());
    }
    let comparison = db
        .compare_audit_export(&collector.collected(), 365)
        .await
        .expect("comparaison");
    assert!(comparison.is_clean(), "{comparison:?}");
}
