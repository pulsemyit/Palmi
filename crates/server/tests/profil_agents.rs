//! Profil d'instance (ADR 0049 § 6, essais 27-d à 27-f) : rmm-server transmet à la passerelle le
//! profil de sa configuration. Le détail des refus est éprouvé dans `rmm-server-gateway`
//! (`tests/profil.rs`). Contre une vraie base (job `rust-db`).

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use common::*;
use rmm_agent::ConnectError;
use rmm_agent::handshake::{self, HandshakeParams};
use rmm_agent::tls::{PinnedConnector, WsStream};
use rmm_protocol::handshake::{AgentInfo, Arch, OsFamily, RejectReason};

/// Enrôle un agent simulé qui annonce ce système et cette architecture.
async fn enroll(
    server: &Server,
    token: &str,
    os: OsFamily,
    arch: Arch,
) -> Result<(), ConnectError> {
    connect(server, &new_key(), Some(token), os, arch)
        .await
        .map(|_| ())
}

fn new_key() -> SigningKey {
    let mut seed = [0u8; 32];
    getrandom::fill(&mut seed).expect("aléa");
    SigningKey::from_bytes(&seed)
}

/// Connecte l'agent simulé de clé `key`, déjà enrôlé si `token` est absent, et rend son canal.
async fn connect(
    server: &Server,
    key: &SigningKey,
    token: Option<&str>,
    os: OsFamily,
    arch: Arch,
) -> Result<WsStream, ConnectError> {
    let connector = PinnedConnector::new(server.pin, STEP).expect("connecteur");
    let (mut ws, seen_certificate) = connector.connect(&server.agent_url).await?;
    let params = HandshakeParams {
        seen_certificate,
        pinned_certificate: server.pin,
        agent_key: key,
        known_server_key: None,
        enrollment_token: token,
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
    handshake::perform(&mut ws, params).await?;
    Ok(ws)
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

/// Essai 27-e : un agent hors profil est connecté quand l'exploitant arrête le serveur pour entrer dans le
/// profil. Son canal est coupé, son retour refusé ; la machine et son historique restent.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn entrer_dans_le_profil_coupe_l_agent_hors_profil_sans_le_retirer() {
    let server = Server::start().await;
    let org = organisation(&server.db, None).await;
    let token = enrollment_token(&server, &org).await;
    let key = new_key();
    let mut channel = connect(&server, &key, Some(&token), OsFamily::Linux, Arch::X86_64)
        .await
        .expect("agent Linux enrôlé hors du profil");
    server.stop().await;
    let cut = tokio::time::timeout(STEP, async {
        while let Some(Ok(message)) = channel.next().await {
            if message.is_close() {
                break;
            }
        }
    });
    cut.await.expect("canal de l'agent coupé");

    let db = database().await;
    let agent_id = AgentId::from_public_key(key.verifying_key().as_bytes());
    let machine = |lookup| match lookup {
        AgentLookup::Active(session) => session.machine,
        other => panic!("machine active attendue : {other:?}"),
    };
    let before = machine(db.lookup_agent(agent_id).await.expect("machine"));
    let history = db
        .list_audit(&org.scope, PageRequest::first(200))
        .await
        .expect("historique")
        .items;
    assert!(!history.is_empty());

    let profile = Profile::cspn().expect("définition du profil");
    let server = Server::start_with_profile(&[], Some(profile)).await;
    let refused = connect(&server, &key, None, OsFamily::Linux, Arch::X86_64).await;
    assert!(
        matches!(
            refused,
            Err(ConnectError::Rejected(RejectReason::AgentDisabled))
        ),
        "agent hors profil admis"
    );
    let after = machine(db.lookup_agent(agent_id).await.expect("machine"));
    assert_eq!((after.id, after.group_id), (before.id, before.group_id));
    assert_eq!(after.status, MachineStatus::Offline);
    let kept = db
        .list_audit(&org.scope, PageRequest::first(200))
        .await
        .expect("historique")
        .items;
    for entry in &history {
        assert!(kept.contains(entry), "entrée perdue : {}", entry.action);
    }
    server.stop().await;
}
