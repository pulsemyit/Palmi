//! Liste signée des versions d'agent certifiées dans le vrai serveur (ADR 0049 § 7, lot 8). L'import et les
//! mentions sont éprouvés par `crates/server-api/tests/versions_certifiees.rs`.
//!
//! `#[ignore]` : exécuté dans le job `rust-db` ; sans `DATABASE_URL`, il échoue.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use common::*;
use ed25519_dalek::SigningKey;
use rmm_server_core::certified_agents::{CertificationKeys, DOMAIN};
use rmm_server_core::{Actor, InstanceAuditor};

/// 27-l : rmm-server revérifie au démarrage la liste des versions certifiées, avec les clés de son image.
/// Refusée, elle n'empêche pas de démarrer, et le refus entre au journal de l'instance. Sans profil, rien
/// n'est contrôlé.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn la_liste_des_versions_certifiees_est_reverifiee_au_demarrage() {
    let db = database().await;
    // Clés jetables, inconnues de l'image.
    let mut seeds = [[0u8; 32]; 2];
    for seed in &mut seeds {
        getrandom::fill(seed).expect("aléa");
    }
    let [current, spare] = seeds.map(|seed| SigningKey::from_bytes(&seed));
    let public = |key: &SigningKey| hex::encode(key.verifying_key().to_bytes());
    let keys = CertificationKeys::parse(&format!(
        "courante {}\nsecours {}",
        public(&current),
        public(&spare)
    ))
    .expect("clés");
    let document = json!({
        "number": 1,
        "issued_at": "2026-12-30T10:00:00Z",
        "key": "courante",
        "revoked_keys": [],
        "entries": [],
    })
    .to_string();
    let signature = current.sign(format!("{DOMAIN}\n{document}").as_bytes());
    let signature = format!("v1:{}", hex::encode(signature.to_bytes()));
    let body = json!({ "document": document, "signature": signature }).to_string();
    db.import_certified_list(&Actor::System("test"), None, &keys, body.as_bytes())
        .await
        .expect("import")
        .expect("liste acceptée");
    let refusals = || async {
        let filter = AuditFilter {
            action: Some("agent_certification.verify".into()),
            ..AuditFilter::default()
        };
        let page = db
            .list_instance_audit(&InstanceAuditor::system(), &filter, PageRequest::first(100))
            .await;
        page.expect("journal de l'instance").items.len()
    };

    let before = refusals().await;
    let server = Server::start().await;
    server.stop().await;
    assert_eq!(refusals().await, before, "sans profil");

    let profile = Profile::cspn().expect("définition");
    let server = Server::start_with_profile(&[], Some(profile)).await;
    server.stop().await;
    assert!(refusals().await > before, "refus tracé");
}
