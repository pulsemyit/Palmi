//! Issue #47 : une demande de dépannage visuel validée, dont la session a disparu avec l'arrêt brutal
//! du serveur, est close dès le démarrage suivant, sans attendre son échéance.
//!
//! Marqué `#[ignore]` : exécuté par `cargo test -p rmm-server -- --ignored` dans le job à services
//! PostgreSQL ; sans `DATABASE_URL`, il échoue (jamais de réussite à vide).

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use common::*;
use rmm_protocol::handshake::{AgentInfo, Arch, OsFamily};
use rmm_server_core::repo::ai_actions::{AiActionOutcome, AiActionStatus, NewAiDesktopRequest};
use rmm_server_core::{MachineId, OrgRole, UserId};
use uuid::Uuid;

async fn machine(db: &Database, scope: &OrgScope) -> MachineId {
    let group = db
        .create_group(scope, "Téléphones", ConsentMode::Prompt)
        .await
        .expect("groupe");
    let (_, secret) = db
        .create_enrollment_token(
            scope,
            NewEnrollmentToken {
                group_id: group.id,
                label: "jeton".into(),
                valid_for: time::Duration::hours(1),
                max_uses: 1,
            },
        )
        .await
        .expect("jeton");
    let mut key = [0u8; 32];
    getrandom::fill(&mut key).expect("aléa");
    let info = AgentInfo {
        agent_version: "0.17.0".into(),
        os: OsFamily::Android,
        arch: Arch::Aarch64,
        hostname: "TELEPHONE".into(),
        os_version: "16".into(),
        capabilities: Vec::new(),
        on_probation: false,
    };
    db.enroll_agent(secret.expose(), &key, &info)
        .await
        .expect("enrôlement")
        .machine
        .id
}

async fn propose(db: &Database, scope: &OrgScope, machine: MachineId) -> Uuid {
    db.create_ai_desktop_request(
        scope,
        NewAiDesktopRequest {
            client_id: "client".into(),
            reason: "voir l'écran".into(),
            machine,
            duration_minutes: 30,
        },
    )
    .await
    .expect("proposition")
    .id
}

async fn approve(db: &Database, scope: &OrgScope, id: Uuid) {
    db.reserve_ai_action_request(scope, id)
        .await
        .expect("réservée");
    let session_id = Uuid::new_v4();
    db.finish_ai_action_request(scope, id, AiActionOutcome::SessionOpened { session_id })
        .await
        .expect("validée");
}

/// Motifs des fins de session inscrites au journal pour la demande `id`.
async fn close_reasons(db: &Database, scope: &OrgScope, id: Uuid) -> Vec<String> {
    db.list_audit(scope, PageRequest::first(200))
        .await
        .expect("audit")
        .items
        .iter()
        .filter(|entry| {
            entry.action == "desktop.ai_session.close"
                && entry.details["request_id"] == id.to_string()
        })
        .map(|entry| entry.details["reason"].as_str().expect("motif").to_owned())
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn le_demarrage_clot_les_sessions_perdues_par_un_arret_brutal() {
    let db = database().await;
    // Deux organisations : chacune garde la trace de sa propre demande.
    let mut lost = Vec::new();
    for _ in 0..2 {
        let org = OrgId::new(random_id("org")).expect("org");
        let user = UserId::new(random_id("user")).expect("personne");
        let scope = OrgScope::from_verified_claims(org, user, OrgRole::Owner);
        let machine = machine(&db, &scope).await;
        let id = propose(&db, &scope, machine).await;
        approve(&db, &scope, id).await;
        lost.push((scope, machine, id));
    }
    let (scope, machine, _) = &lost[0];
    // Témoins : une session déjà close et une demande en attente ne changent pas.
    let closed = propose(&db, scope, *machine).await;
    approve(&db, scope, closed).await;
    assert!(
        db.close_ai_desktop_session(scope, closed, "échéance", 2)
            .await
            .expect("clôture")
    );
    let closed_at = db
        .get_ai_action_request(scope, closed)
        .await
        .expect("lecture")
        .session_closed_at;
    let pending = propose(&db, scope, *machine).await;

    let server = Server::start().await;

    for (scope, _, id) in &lost {
        let request = db.get_ai_action_request(scope, *id).await.expect("lecture");
        assert_eq!(request.status, AiActionStatus::Approved);
        assert!(
            request.session_closed_at.is_some(),
            "demande validée sans session ni date de fin après le redémarrage"
        );
        assert_eq!(close_reasons(&db, scope, *id).await, ["interrupted"]);
    }
    let read = db
        .get_ai_action_request(scope, closed)
        .await
        .expect("lecture");
    assert_eq!(read.session_closed_at, closed_at);
    assert_eq!(close_reasons(&db, scope, closed).await, ["échéance"]);
    let read = db
        .get_ai_action_request(scope, pending)
        .await
        .expect("lecture");
    assert_eq!(read.status, AiActionStatus::Pending);
    server.stop().await;
}
