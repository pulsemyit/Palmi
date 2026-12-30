//! Profil d'instance `cspn` (ADR 0049 § 6, essais 27-d et 27-f) : la passerelle refuse les agents
//! d'un système ou d'une architecture hors du profil, connus ou non, sans consommer leur jeton, et
//! trace le vrai motif ; les agents Windows x86_64 passent. Sans profil, rien ne change. Contre une
//! vraie base (job `rust-db`).
//!
//! Toutes les passerelles de test partagent la base et l'adresse 127.0.0.1 : les entrées du journal
//! de l'instance se retrouvent par l'identité de l'agent.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use std::net::{IpAddr, Ipv4Addr};

use common::*;
use rmm_agent::ConnectError;
use rmm_protocol::handshake::{AgentInfo, Arch, OsFamily, RejectReason};
use rmm_protocol::ids::{AgentId, RequestId};
use rmm_protocol::messages::ServerMessage;
use rmm_server_core::{
    AgentHub, AuditEntry, AuditFilter, Database, GlobalRole, InstanceAuditEntry, InstanceAuditor,
    OrgScope, Outcome, PageRequest, Profile,
};
use rmm_server_gateway::{AGENT_PATH, RELAY_PATH};

const LOCALHOST: IpAddr = IpAddr::V4(Ipv4Addr::LOCALHOST);

const WINDOWS: (OsFamily, Arch) = (OsFamily::Windows, Arch::X86_64);
/// Agents pris en charge par le produit, hors du profil.
const EXCLUDED: [(OsFamily, Arch); 6] = [
    (OsFamily::Linux, Arch::X86_64),
    (OsFamily::Linux, Arch::Aarch64),
    (OsFamily::Macos, Arch::X86_64),
    (OsFamily::Macos, Arch::Aarch64),
    (OsFamily::Android, Arch::Aarch64),
    (OsFamily::Windows, Arch::Aarch64),
];

fn info(hostname: &str, (os, arch): (OsFamily, Arch)) -> AgentInfo {
    AgentInfo {
        os,
        arch,
        ..agent_info(hostname)
    }
}

fn refused(result: Result<impl Sized, ConnectError>) -> RejectReason {
    match result {
        Err(ConnectError::Rejected(reason)) => reason,
        Err(other) => panic!("refus attendu, obtenu l'erreur : {other}"),
        Ok(_) => panic!("refus attendu, connexion acceptée"),
    }
}

/// Refus de connexion au journal de l'organisation.
async fn org_refusals(db: &Database, scope: &OrgScope) -> Vec<AuditEntry> {
    db.list_audit(scope, PageRequest::first(200))
        .await
        .expect("journal de l'organisation")
        .items
        .into_iter()
        .filter(|e| e.action == "agent.connect" && e.outcome == Outcome::Denied)
        .collect()
}

/// Entrées du journal de l'instance écrites au nom de cet agent.
async fn instance_entries(db: &Database, agent: AgentId) -> Vec<InstanceAuditEntry> {
    let auditor =
        InstanceAuditor::from_verified_global_role(GlobalRole::Admin).expect("administrateur");
    let filter = AuditFilter {
        actor_id: Some(agent.to_string()),
        ..AuditFilter::default()
    };
    db.list_instance_audit(&auditor, &filter, PageRequest::first(200))
        .await
        .expect("journal de l'instance")
        .items
}

/// Les chemins que la passerelle sert elle-même sont déclarés inclus dans le profil.
#[test]
fn les_chemins_de_la_passerelle_sont_inclus_dans_le_profil() {
    let routes = Profile::cspn().expect("définition").definition.server.agent;
    for path in [AGENT_PATH, RELAY_PATH] {
        assert!(routes.included.contains(&format!("GET {path}")), "{path}");
    }
}

/// 27-d, enrôlement : refus audité au journal de l'instance, jeton intact.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_agent_inconnu_hors_profil_est_refuse_sans_consommer_son_jeton() {
    let db = database(5).await;
    let scope = system(&random_org());
    let group = group(&db, &scope).await;
    let (token_id, secret) = token_and_id(&db, &scope, &group, 1, time::Duration::hours(1)).await;

    for platform in EXCLUDED {
        // Une passerelle par système : la limite d'écriture est par adresse, commune à ces agents.
        let dir = tempfile::tempdir().expect("répertoire");
        let gateway = TestGateway::start_in_profile(dir.path()).await;
        let agent = SimAgent::new("PC-HORS-PROFIL");
        // Avec un jeton valable, puis sans jeton : même refus.
        for token in [Some(secret.as_str()), None] {
            let result = agent
                .connect_with(
                    &gateway.url(),
                    gateway.fingerprint,
                    token,
                    info("PC-HORS-PROFIL", platform),
                )
                .await;
            assert_eq!(refused(result), RejectReason::AgentDisabled, "{platform:?}");
        }
        assert!(!gateway.hub.is_online(&agent.agent_id()));
        assert!(matches!(
            db.lookup_agent(agent.agent_id()).await.expect("lecture"),
            rmm_server_core::repo::enrollment::AgentLookup::Unknown
        ));

        let entries = instance_entries(&db, agent.agent_id()).await;
        assert_eq!(entries.len(), 1, "{platform:?} : {entries:?}");
        let entry = &entries[0];
        assert_eq!(entry.action, "agent.connect");
        assert_eq!(entry.outcome, Outcome::Denied);
        assert_eq!(entry.source_ip, Some(LOCALHOST));
        assert_eq!(entry.details["reason"], "off_profile");
        assert_eq!(entry.details["profile"], "cspn");
        assert_eq!(entry.details["os"], serde_json::json!(platform.0));
        assert_eq!(entry.details["arch"], serde_json::json!(platform.1));
        assert_eq!(entry.details["refusals"], 1);
        gateway.stop().await;
    }

    let unused = db
        .get_enrollment_token(&scope, token_id)
        .await
        .expect("jeton");
    assert_eq!(unused.use_count, 0, "jeton d'enrôlement non consommé");
    // Rien au journal de l'organisation que visait le jeton : aucun de ces agents n'en fait partie.
    assert!(org_refusals(&db, &scope).await.is_empty());

    // Le même jeton, à usage unique, enrôle ensuite un agent du profil.
    let dir = tempfile::tempdir().expect("répertoire");
    let gateway = TestGateway::start_in_profile(dir.path()).await;
    SimAgent::new("PC-WINDOWS")
        .connect_with(
            &gateway.url(),
            gateway.fingerprint,
            Some(&secret),
            info("PC-WINDOWS", WINDOWS),
        )
        .await
        .expect("enrôlement avec le jeton intact");
    gateway.stop().await;
}

/// Un inconnu change de clé à chaque essai : une seule entrée, car la limite est par adresse.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn des_inconnus_hors_profil_d_une_meme_adresse_n_ecrivent_qu_une_entree() {
    let db = database(5).await;
    let dir = tempfile::tempdir().expect("répertoire");
    let gateway = TestGateway::start_in_profile(dir.path()).await;
    let mut entries = 0;
    for _ in 0..10 {
        let agent = SimAgent::new("PC-BOUCLE");
        let result = agent
            .connect(&gateway.url(), gateway.fingerprint, None)
            .await;
        assert_eq!(refused(result), RejectReason::AgentDisabled);
        entries += instance_entries(&db, agent.agent_id()).await.len();
    }
    assert_eq!(entries, 1);
    gateway.stop().await;
}

/// 27-d, reconnexion : agents enrôlés avant l'activation du profil. Refus au journal de leur
/// organisation, une fois par fenêtre ; machine conservée.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_agent_connu_hors_profil_est_refuse_et_audite_dans_son_organisation() {
    let db = database(5).await;
    let dir = tempfile::tempdir().expect("répertoire");
    let scope = system(&random_org());
    let group = group(&db, &scope).await;
    let uses = u32::try_from(EXCLUDED.len()).expect("nombre d'agents");
    let secret = token(&db, &scope, &group, uses, time::Duration::hours(1)).await;

    // Sans profil : tous les systèmes et architectures s'enrôlent, comme avant.
    let gateway = TestGateway::start(dir.path(), None).await;
    let mut agents = Vec::new();
    for platform in EXCLUDED {
        let agent = SimAgent::new("PC-CONNU");
        let (ws, _) = agent
            .connect_with(
                &gateway.url(),
                gateway.fingerprint,
                Some(&secret),
                info("PC-CONNU", platform),
            )
            .await
            .expect("enrôlement sans profil");
        drop(ws);
        agents.push((agent, platform));
    }
    gateway.stop().await;
    assert!(org_refusals(&db, &scope).await.is_empty());

    let gateway = TestGateway::start_in_profile(dir.path()).await;
    for (agent, platform) in &agents {
        for _ in 0..3 {
            let result = agent
                .connect_with(
                    &gateway.url(),
                    gateway.fingerprint,
                    None,
                    info("PC-CONNU", *platform),
                )
                .await;
            assert_eq!(refused(result), RejectReason::AgentDisabled, "{platform:?}");
        }
        assert!(!gateway.hub.is_online(&agent.agent_id()));
        let machine = machine_of(&db, agent.agent_id()).await;
        assert!(
            machine.disabled_at.is_none(),
            "machine laissée telle quelle"
        );

        let refusals = org_refusals(&db, &scope).await;
        let of_machine: Vec<_> = refusals
            .iter()
            .filter(|e| e.target_id == Some(machine.id.to_string()))
            .collect();
        assert_eq!(of_machine.len(), 1, "{platform:?} : une entrée par fenêtre");
        let entry = of_machine[0];
        assert_eq!(entry.source_ip, Some(LOCALHOST));
        assert_eq!(entry.details["reason"], "off_profile");
        assert_eq!(entry.details["os"], serde_json::json!(platform.0));
        assert_eq!(entry.details["arch"], serde_json::json!(platform.1));
        assert!(
            instance_entries(&db, agent.agent_id()).await.is_empty(),
            "le refus d'une machine connue reste dans son organisation"
        );
    }
    gateway.stop().await;
}

/// 27-f : un agent Windows x86_64 s'enrôle, reçoit un ordre et se reconnecte.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_agent_windows_x86_64_s_enrole_et_s_exploite_dans_le_profil() {
    let db = database(5).await;
    let dir = tempfile::tempdir().expect("répertoire");
    let gateway = TestGateway::start_in_profile(dir.path()).await;
    let scope = system(&random_org());
    let group = group(&db, &scope).await;
    let secret = token(&db, &scope, &group, 1, time::Duration::hours(1)).await;
    let agent = SimAgent::new("PC-WINDOWS");
    let id = agent.agent_id();

    for token in [Some(secret.as_str()), None] {
        let (mut ws, _) = agent
            .connect_with(
                &gateway.url(),
                gateway.fingerprint,
                token,
                info("PC-WINDOWS", WINDOWS),
            )
            .await
            .expect("agent du profil admis");
        assert!(gateway.hub.is_online(&id));
        let order = ServerMessage::InventoryRequest {
            request_id: RequestId::new_random(),
        };
        gateway.hub.send(&id, order.clone()).expect("ordre");
        assert_eq!(next_order(&mut ws).await, order);
        drop(ws);
        let hub = &gateway.hub;
        eventually("session fermée", move || async move { !hub.is_online(&id) }).await;
    }
    assert!(org_refusals(&db, &scope).await.is_empty());
    assert!(instance_entries(&db, id).await.is_empty());
    gateway.stop().await;
}
