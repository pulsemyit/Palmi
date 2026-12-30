//! Profil d'instance (ADR 0049 § 6, essais 27-d et 27-f) : rmm-server transmet à la passerelle le
//! profil de sa configuration. Le détail des refus est éprouvé dans `rmm-server-gateway`
//! (`tests/profil.rs`). Contre une vraie base (job `rust-db`).

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use common::*;
use rmm_agent::ConnectError;
use rmm_agent::handshake::{self, HandshakeParams};
use rmm_agent::tls::PinnedConnector;
use rmm_protocol::handshake::{AgentInfo, Arch, OsFamily, RejectReason};

/// Enrôle un agent simulé qui annonce ce système et cette architecture.
async fn enroll(
    server: &Server,
    token: &str,
    os: OsFamily,
    arch: Arch,
) -> Result<(), ConnectError> {
    let mut seed = [0u8; 32];
    getrandom::fill(&mut seed).expect("aléa");
    let key = SigningKey::from_bytes(&seed);
    let connector = PinnedConnector::new(server.pin, STEP).expect("connecteur");
    let (mut ws, seen_certificate) = connector.connect(&server.agent_url).await?;
    let params = HandshakeParams {
        seen_certificate,
        pinned_certificate: server.pin,
        agent_key: &key,
        known_server_key: None,
        enrollment_token: Some(token),
        info: AgentInfo {
            agent_version: "0.1.0-sim".into(),
            os,
            arch,
            hostname: "PC-PROFIL".into(),
            os_version: "simulé".into(),
            capabilities: Vec::new(),
            on_probation: false,
        },
        timeout: STEP,
    };
    handshake::perform(&mut ws, params).await.map(|_| ())
}

/// Jeton d'enrôlement à deux usages.
async fn enrollment_token(server: &Server, org: &Org) -> String {
    let group = server
        .db
        .create_group(&org.scope, "Postes", ConsentMode::Prompt)
        .await
        .expect("groupe");
    let request = NewEnrollmentToken {
        group_id: group.id,
        label: "jeton".into(),
        valid_for: time::Duration::hours(1),
        max_uses: 2,
    };
    let (_, secret) = server
        .db
        .create_enrollment_token(&org.scope, request)
        .await
        .expect("jeton");
    secret.expose().to_owned()
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn le_profil_de_la_configuration_borne_les_agents_admis() {
    let profile = Profile::cspn().expect("définition du profil");
    let server = Server::start_with_profile(&[], Some(profile)).await;
    let org = organisation(&server.db, None).await;
    let token = enrollment_token(&server, &org).await;
    let refused = enroll(&server, &token, OsFamily::Linux, Arch::X86_64).await;
    assert!(
        matches!(
            refused,
            Err(ConnectError::Rejected(RejectReason::AgentDisabled))
        ),
        "{refused:?}"
    );
    enroll(&server, &token, OsFamily::Windows, Arch::X86_64)
        .await
        .expect("agent du profil");
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn sans_profil_les_autres_agents_restent_admis() {
    let server = Server::start().await;
    let org = organisation(&server.db, None).await;
    let token = enrollment_token(&server, &org).await;
    enroll(&server, &token, OsFamily::Linux, Arch::X86_64)
        .await
        .expect("agent Linux");
    enroll(&server, &token, OsFamily::Windows, Arch::Aarch64)
        .await
        .expect("agent Windows aarch64");
    server.stop().await;
}
