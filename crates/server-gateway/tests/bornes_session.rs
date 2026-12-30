//! Bornes d'un agent authentifié (#4, #5, #94, #284), contre une vraie base (job
//! `rust-db`) : textes reçus bornés, inventaire espacé, audit d'origine agent borné, débit ralenti,
//! trames illisibles sanctionnées, gros messages analysés à tour de rôle.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use std::time::{Duration, Instant};

use common::*;
use futures_util::SinkExt;
use rmm_agent::tls::WsStream;
use rmm_protocol::codec;
use rmm_protocol::eventlog::{EventLevel, EventLogPage, EventRecord};
use rmm_protocol::handshake::{AgentCapability, AgentInfo, Arch, OsFamily};
use rmm_protocol::ids::{RequestId, SessionId};
use rmm_protocol::inventory::{InstalledSoftware, Inventory, OsInfo};
use rmm_protocol::messages::{
    AgentError, AgentErrorCode, AgentMessage, ChannelRefusal, Correlation, ServerMessage,
};
use rmm_protocol::update::{UpdateState, UpdateStatus};
use rmm_server_core::repo::agent_updates::{
    CampaignTargets, NewAgentRelease, NewCampaign, ReleaseKind,
};
use rmm_server_core::repo::groups::ConsentMode;
use rmm_server_core::repo::machines::MachineStatus;
use rmm_server_core::store::StoredFile;
use rmm_server_core::{
    AgentEvent, AgentHub, Database, MachineId, OrgRole, OrgScope, PageRequest, UpdateCampaignId,
    UserId,
};
use rmm_server_gateway::GatewayConfig;
use time::OffsetDateTime;
use tokio::sync::broadcast;
use tokio_tungstenite::tungstenite::Message;

/// Battement long : l'agent simulé ne répond pas aux `Ping` pendant ces tests.
fn quiet_config() -> GatewayConfig {
    GatewayConfig {
        heartbeat: Duration::from_secs(60),
        ..GatewayConfig::default()
    }
}

/// Passerelle, organisation, agent enrôlé et connecté.
struct Setup {
    db: Database,
    scope: OrgScope,
    gateway: TestGateway,
    agent: SimAgent,
    ws: WsStream,
    _dir: tempfile::TempDir,
}

async fn setup(hostname: &str) -> Setup {
    setup_with(hostname, quiet_config()).await
}

async fn setup_with(hostname: &str, config: GatewayConfig) -> Setup {
    let db = database(5).await;
    let dir = tempfile::tempdir().expect("répertoire");
    let gateway = TestGateway::start_with(dir.path(), None, config).await;
    let scope = system(&random_org());
    let group = group(&db, &scope).await;
    let secret = token(&db, &scope, &group, 1, time::Duration::hours(1)).await;
    let agent = SimAgent::new(hostname);
    // Auto-mise à jour annoncée : sans elle, une campagne écarte la machine.
    let info = AgentInfo {
        capabilities: vec![AgentCapability::Inventory, AgentCapability::SelfUpdate],
        ..agent_info(hostname)
    };
    let (ws, _) = agent
        .connect_with(&gateway.url(), gateway.fingerprint, Some(&secret), info)
        .await
        .expect("enrôlement");
    // L'annonce est enregistrée avec l'état « en ligne », première écriture de la session.
    let (db_ref, id) = (&db, agent.agent_id());
    eventually("machine en ligne", move || async move {
        machine_of(db_ref, id).await.status == MachineStatus::Online
    })
    .await;
    Setup {
        db,
        scope,
        gateway,
        agent,
        ws,
        _dir: dir,
    }
}

async fn send(ws: &mut WsStream, message: &AgentMessage) {
    ws.send(Message::text(codec::encode(message).expect("encodage")))
        .await
        .expect("envoi");
}

/// Attend `count` messages de l'agent diffusés par le registre ; rend le dernier.
///
/// Le délai porte sur chaque message, pas sur le lot : un message n'est diffusé qu'après ses écritures
/// en base, et un état de mise à jour en valide une ou deux. Sur un disque lent (0,4 s par validation),
/// 100 états demandent plus de 40 s alors que la passerelle avance normalement. Une passerelle
/// arrêtée, elle, ne diffuse plus rien et l'attente échoue.
async fn received(events: &mut broadcast::Receiver<AgentEvent>, count: usize) -> AgentEvent {
    let mut last = None;
    for seen in 0..count {
        let event = tokio::time::timeout(STEP * 2, events.recv())
            .await
            .unwrap_or_else(|_| panic!("plus rien de diffusé après {seen} messages sur {count}"));
        last = Some(event.expect("événement"));
    }
    last.expect("au moins un événement")
}

/// Entrées d'audit qu'un agent peut faire écrire en `elapsed` : la rafale de 30, puis une toutes les
/// 10 s (`AUDIT_BURST`, `AUDIT_RATE`), plus une pour l'arrondi.
fn audit_allowance(elapsed: Duration) -> usize {
    31 + usize::try_from(elapsed.as_secs() / 10).expect("usize")
}

fn inventory(hostname: String) -> Inventory {
    Inventory {
        collected_at: OffsetDateTime::now_utc(),
        hostname,
        domain: None,
        os: OsInfo {
            family: OsFamily::Linux,
            name: "Debian".into(),
            version: "12".into(),
            build: "6.1".into(),
            arch: Arch::X86_64,
        },
        hardware: None,
        disks: Vec::new(),
        network: Vec::new(),
        logged_on_users: Vec::new(),
        boot_time: None,
        software: vec![InstalledSoftware {
            name: "N".repeat(100_000),
            version: Some("1.0".into()),
            publisher: None,
            install_date: None,
        }],
        mobile: None,
    }
}

fn update_status(version: &str) -> AgentMessage {
    AgentMessage::UpdateStatus(UpdateStatus {
        version: version.into(),
        state: UpdateState::Downloading,
    })
}

fn owner(scope: &OrgScope) -> OrgScope {
    let user = UserId::new(format!("user_{}", uuid::Uuid::new_v4().simple())).expect("user");
    OrgScope::from_verified_claims(scope.org_id().clone(), user, OrgRole::Owner)
}

/// Campagne dont l'ordre de mise à jour est parti vers `machine` ; rend la version ordonnée.
async fn ordered_update(
    db: &Database,
    scope: &OrgScope,
    machine: MachineId,
) -> (UpdateCampaignId, String) {
    let owner = owner(scope);
    let id = uuid::Uuid::new_v4().simple().to_string();
    let version = format!("9.9.0-bornes.{}", &id[..8]);
    db.publish_agent_release(
        &owner,
        NewAgentRelease {
            version: version.clone(),
            os_family: OsFamily::Linux,
            arch: Arch::X86_64,
            kind: ReleaseKind::Binary,
            file_name: "rmm-agent".into(),
            notes: String::new(),
            update_signature: None,
        },
        StoredFile {
            sha256: [0xa8; 32],
            size: 10,
        },
    )
    .await
    .expect("version publiée");
    let campaign = db
        .create_agent_update_campaign(
            &owner,
            NewCampaign {
                name: format!("Agent {version}"),
                version: version.clone(),
                targets: CampaignTargets::Machines(vec![machine]),
                batch_size: None,
                failure_threshold_percent: None,
                rollback_after_secs: None,
                deadline_hours: None,
            },
        )
        .await
        .expect("campagne");
    let now = OffsetDateTime::now_utc();
    let token_hash = random_signing_key().verifying_key().to_bytes();
    let claimed = db
        .claim_update_targets(
            scope,
            campaign.id,
            &[(machine, token_hash)],
            now,
            now + time::Duration::hours(1),
        )
        .await
        .expect("réservation");
    assert_eq!(claimed.len(), 1, "ordre parti");
    (campaign.id, version)
}

async fn audit_count(db: &Database, scope: &OrgScope, action: &str) -> usize {
    db.list_audit(scope, PageRequest::first(200))
        .await
        .expect("journal d'audit")
        .items
        .iter()
        .filter(|entry| entry.action == action)
        .count()
}

/// #94 : un inventaire au nom d'hôte de 3 Mio est enregistré borné ; un second inventaire non
/// demandé, juste après, est écarté. Avant : la valeur entière était stockée, puis réécrite à
/// chaque message.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn l_inventaire_est_borne_et_espace() {
    let Setup {
        db,
        scope,
        gateway,
        agent,
        mut ws,
        _dir,
    } = setup("PC-INVENTAIRE").await;
    let machine = machine_of(&db, agent.agent_id()).await;
    let mut events = gateway.hub.subscribe();

    let first = AgentMessage::Inventory {
        request_id: None,
        inventory: Box::new(inventory("A".repeat(3 << 20))),
    };
    send(&mut ws, &first).await;
    let second = AgentMessage::Inventory {
        request_id: None,
        inventory: Box::new(inventory("PC-SECOND".into())),
    };
    send(&mut ws, &second).await;
    // Les messages sont traités dans l'ordre : une fois l'état de mise à jour diffusé, les deux
    // inventaires l'ont été aussi. L'inventaire, lui, n'est pas diffusé.
    send(&mut ws, &update_status("9.9.9")).await;
    let event = received(&mut events, 1).await;
    assert!(
        matches!(event.message, AgentMessage::UpdateStatus(_)),
        "inventaire diffusé : {:?}",
        std::mem::discriminant(&event.message)
    );

    let stored = db.get_machine(&scope, machine.id).await.expect("machine");
    assert_eq!(
        stored.hostname,
        "A".repeat(255),
        "premier inventaire, borné"
    );
    let snapshot = db
        .get_inventory(&scope, machine.id)
        .await
        .expect("inventaire");
    assert_eq!(snapshot.inventory.software[0].name.len(), 512);
    gateway.stop().await;
}

/// #488 : par la session aussi, un inventaire de plus de 5 000 logiciels est enregistré borné.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_inventaire_au_dela_de_la_borne_de_logiciels_est_enregistre() {
    let Setup {
        db,
        scope,
        gateway,
        agent,
        mut ws,
        _dir,
    } = setup("PC-LOGICIELS").await;
    let machine = machine_of(&db, agent.agent_id()).await;

    let mut inventory = inventory("PC-CHARGE".into());
    inventory.software = (0..6_000)
        .map(|i| InstalledSoftware {
            name: format!("logiciel-{i:05}"),
            version: Some("1.0".into()),
            publisher: Some("Editeur".into()),
            install_date: None,
        })
        .collect();
    let message = AgentMessage::Inventory {
        request_id: None,
        inventory: Box::new(inventory),
    };
    send(&mut ws, &message).await;

    let (db, scope) = (&db, &scope);
    eventually("inventaire enregistré", move || async move {
        db.get_inventory(scope, machine.id)
            .await
            .is_ok_and(|s| s.inventory.software.len() == 5_000)
    })
    .await;
    gateway.stop().await;
}

/// #4 : l'audit d'origine agent est borné, et un refus de canal pour une session du
/// relais inconnue n'est pas audité. Avant : une entrée par message.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn l_audit_d_origine_agent_est_borne() {
    let Setup {
        db,
        scope,
        gateway,
        agent,
        mut ws,
        _dir,
    } = setup("PC-AUDIT").await;
    let machine = machine_of(&db, agent.agent_id()).await;
    let (_, version) = ordered_update(&db, &scope, machine.id).await;
    let mut events = gateway.hub.subscribe();
    let started = Instant::now();
    for _ in 0..20 {
        let refusal = AgentMessage::ChannelRefused {
            session_id: SessionId::new_random(),
            reason: ChannelRefusal::Failed {
                detail: "d".repeat(100_000),
            },
        };
        send(&mut ws, &refusal).await;
    }
    for _ in 0..100 {
        send(&mut ws, &update_status(&version)).await;
    }
    received(&mut events, 120).await;
    let allowed = audit_allowance(started.elapsed());

    assert_eq!(audit_count(&db, &scope, "channel.refused").await, 0);
    let audited = audit_count(&db, &scope, "agent.update_status").await;
    assert!(
        (30..=allowed).contains(&audited),
        "audit d'origine agent non borné : {audited} entrées pour 100 messages, {allowed} permises"
    );
    gateway.stop().await;
}

/// #284 : les bornes d'audit et d'inventaire sont celles de l'agent, pas de la session. Cinq
/// connexions successives du même agent, chacune avec un inventaire non demandé et 40 états de
/// mise à jour (plus que la rafale de 30), ne font écrire qu'un inventaire et une seule rafale
/// d'entrées `agent.update_status`. Avant : 30 entrées et un inventaire de plus à chaque reconnexion.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_reconnexion_ne_remet_pas_les_bornes_a_neuf() {
    let Setup {
        db,
        scope,
        gateway,
        agent,
        ws,
        _dir,
    } = setup("PC-RECONNEXIONS").await;
    let machine = machine_of(&db, agent.agent_id()).await;
    let (_, version) = ordered_update(&db, &scope, machine.id).await;
    let mut events = gateway.hub.subscribe();
    let mut ws = Some(ws);
    let started = Instant::now();
    for round in 0..5 {
        let mut current = match ws.take() {
            Some(current) => current,
            None => {
                agent
                    .connect(&gateway.url(), gateway.fingerprint, None)
                    .await
                    .expect("reconnexion")
                    .0
            }
        };
        let unsolicited = AgentMessage::Inventory {
            request_id: None,
            inventory: Box::new(inventory(format!("PC-TOUR-{round}"))),
        };
        send(&mut current, &unsolicited).await;
        for _ in 0..40 {
            send(&mut current, &update_status(&version)).await;
        }
        // Traités dans l'ordre : les 40 états diffusés, l'inventaire est passé avant eux.
        received(&mut events, 40).await;
        drop(current);
    }
    let allowed = audit_allowance(started.elapsed());

    let audited = audit_count(&db, &scope, "agent.update_status").await;
    assert!(
        (30..=allowed).contains(&audited),
        "audit remis à neuf par les reconnexions : {audited} entrées pour 200 messages, {allowed} permises"
    );
    let stored = db.get_machine(&scope, machine.id).await.expect("machine");
    assert_eq!(
        stored.hostname, "PC-TOUR-0",
        "seul le premier inventaire est écrit"
    );
    gateway.stop().await;
}

fn unsolicited(hostname: &str) -> AgentMessage {
    AgentMessage::Inventory {
        request_id: None,
        inventory: Box::new(inventory(hostname.into())),
    }
}

/// Un poste renommé qui redémarre peu après son inventaire : l'envoi de la reconnexion est écarté, mais la
/// passerelle redemande l'inventaire à la fin du délai et le nouveau nom est enregistré sans autre
/// connexion. Horloge avancée, sans attente réelle.
#[tokio::test]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_inventaire_ecarte_est_redemande_a_la_fin_du_delai() {
    // Silence toléré (3 battements) plus long que le saut d'horloge : la session reste en vie.
    let config = GatewayConfig {
        heartbeat: Duration::from_secs(200),
        ..GatewayConfig::default()
    };
    let Setup {
        db,
        scope,
        gateway,
        agent,
        mut ws,
        _dir,
    } = setup_with("PC-RENOMME", config).await;
    let machine = machine_of(&db, agent.agent_id()).await;
    let mut events = gateway.hub.subscribe();
    send(&mut ws, &unsolicited("PC-ANCIEN")).await;
    send(&mut ws, &update_status("9.9.1")).await;
    received(&mut events, 1).await;
    drop(ws);

    let (mut ws, _) = agent
        .connect(&gateway.url(), gateway.fingerprint, None)
        .await
        .expect("reconnexion");
    send(&mut ws, &unsolicited("PC-NOUVEAU")).await;
    send(&mut ws, &unsolicited("PC-NOUVEAU")).await;
    send(&mut ws, &update_status("9.9.2")).await;
    received(&mut events, 1).await;
    let stored = db.get_machine(&scope, machine.id).await.expect("machine");
    assert_eq!(stored.hostname, "PC-ANCIEN", "envoi trop rapproché écarté");

    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(301)).await;
    tokio::time::resume();
    let ServerMessage::InventoryRequest { request_id } = next_order(&mut ws).await else {
        panic!("inventaire non redemandé");
    };
    let reply = AgentMessage::Inventory {
        request_id: Some(request_id),
        inventory: Box::new(inventory("PC-NOUVEAU".into())),
    };
    send(&mut ws, &reply).await;
    let (db_ref, scope_ref) = (&db, &scope);
    eventually("nouveau nom enregistré", move || async move {
        let stored = db_ref.get_machine(scope_ref, machine.id).await;
        stored.expect("machine").hostname == "PC-NOUVEAU"
    })
    .await;
    gateway.stop().await;
}

/// Machine retirée puis réenrôlée aussitôt avec la même clé : la nouvelle fiche reçoit son premier
/// inventaire, et lui seul.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_machine_reenrolee_enregistre_son_premier_inventaire() {
    let Setup {
        db,
        scope,
        gateway,
        agent,
        mut ws,
        _dir,
    } = setup("PC-REENROLE").await;
    let first = machine_of(&db, agent.agent_id()).await;
    let mut events = gateway.hub.subscribe();
    send(&mut ws, &unsolicited("PC-AVANT")).await;
    send(&mut ws, &update_status("9.9.1")).await;
    received(&mut events, 1).await;
    db.delete_machine(&scope, first.id).await.expect("retrait");
    gateway.hub.disconnect(&agent.agent_id());

    let group = db
        .create_group(&scope, "Réenrôlement", ConsentMode::Prompt)
        .await
        .expect("groupe");
    let secret = token(&db, &scope, &group, 1, time::Duration::hours(1)).await;
    let (mut ws, _) = agent
        .connect(&gateway.url(), gateway.fingerprint, Some(&secret))
        .await
        .expect("réenrôlement");
    let second = machine_of(&db, agent.agent_id()).await;
    assert_ne!(second.id, first.id);
    send(&mut ws, &unsolicited("PC-APRES")).await;
    send(&mut ws, &unsolicited("PC-TROP-TOT")).await;
    send(&mut ws, &update_status("9.9.2")).await;
    received(&mut events, 1).await;
    let stored = db.get_machine(&scope, second.id).await.expect("machine");
    assert_eq!(stored.hostname, "PC-APRES");
    gateway.stop().await;
}

/// #284 : 50 reconnexions rapprochées. Au-delà de la rafale tolérée, l'agent est refusé avant
/// l'inscription au registre : sa session ouverte reste en place. Une fois l'intervalle passé, il est
/// admis de nouveau, sans rien d'autre à faire.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn des_reconnexions_en_boucle_sont_refusees_puis_readmises() {
    let Setup {
        gateway,
        agent,
        ws,
        _dir,
        ..
    } = setup("PC-BOUCLE").await;
    let started = Instant::now();
    let mut current = ws;
    let mut admitted = 1;
    let mut refused = 0;
    for _ in 0..50 {
        match agent
            .connect(&gateway.url(), gateway.fingerprint, None)
            .await
        {
            Ok((ws, _)) => {
                admitted += 1;
                current = ws;
            }
            Err(_) => refused += 1,
        }
    }
    // 10 admissions, plus une par tranche de 30 s si le runner est lent.
    let elapsed = started.elapsed();
    let allowed = 10 + elapsed.as_secs() / 30 + 1;
    assert!(
        (10..=allowed).contains(&admitted),
        "{admitted} admissions et {refused} refus en {elapsed:?}"
    );
    assert_eq!(admitted + refused, 51);
    let mut events = gateway.hub.subscribe();
    send(&mut current, &update_status("9.9.9")).await;
    received(&mut events, 1).await;
    assert!(
        gateway.hub.is_online(&agent.agent_id()),
        "un refus ne coupe pas la session en place"
    );

    // Un essai par seconde : les refus ne repoussent pas la réadmission.
    let waiting = Instant::now();
    let mut back = loop {
        if let Ok((ws, _)) = agent
            .connect(&gateway.url(), gateway.fingerprint, None)
            .await
        {
            break ws;
        }
        assert!(
            waiting.elapsed() < Duration::from_secs(45),
            "agent resté dehors"
        );
        tokio::time::sleep(Duration::from_secs(1)).await;
    };
    println!(
        "{admitted} admissions, {refused} refus en {elapsed:?} ; réadmis après {:?}",
        waiting.elapsed()
    );
    send(&mut back, &update_status("9.9.10")).await;
    received(&mut events, 1).await;
    gateway.stop().await;
}

/// #284 : seul l'état d'une mise à jour ordonnée par le serveur est audité. Le retour arrière rapporté
/// après l'annulation de la campagne l'est encore : l'ordre était parti.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn seul_l_etat_d_une_mise_a_jour_ordonnee_est_audite() {
    let Setup {
        db,
        scope,
        gateway,
        agent,
        mut ws,
        _dir,
    } = setup("PC-ORDRE").await;
    let machine = machine_of(&db, agent.agent_id()).await;
    let mut events = gateway.hub.subscribe();
    for i in 0..5 {
        send(&mut ws, &update_status(&format!("9.9.{i}"))).await;
    }
    received(&mut events, 5).await;
    assert_eq!(audit_count(&db, &scope, "agent.update_status").await, 0);

    let (campaign, version) = ordered_update(&db, &scope, machine.id).await;
    send(&mut ws, &update_status(&version)).await;
    received(&mut events, 1).await;
    assert_eq!(audit_count(&db, &scope, "agent.update_status").await, 1);

    db.cancel_agent_update_campaign(&owner(&scope), campaign)
        .await
        .expect("annulation");
    let rolled_back = AgentMessage::UpdateStatus(UpdateStatus {
        version: version.clone(),
        state: UpdateState::RolledBack {
            failed_version: version,
            reason: None,
        },
    });
    send(&mut ws, &rolled_back).await;
    received(&mut events, 1).await;
    assert_eq!(audit_count(&db, &scope, "agent.update_status").await, 2);
    gateway.stop().await;
}

/// #5 : au-delà de sa rafale, un agent est lu au débit de son seau ; les textes diffusés sont
/// bornés. Avant : tout était lu, enregistré et diffusé au rythme de l'agent.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_agent_trop_bavard_est_ralenti() {
    let Setup {
        gateway,
        mut ws,
        _dir,
        ..
    } = setup("PC-BAVARD").await;
    let mut events = gateway.hub.subscribe();
    let error = AgentMessage::Error {
        correlation: Correlation::None,
        error: AgentError {
            code: AgentErrorCode::Internal,
            message: "e".repeat(10_000),
        },
    };
    let started = Instant::now();
    for _ in 0..450 {
        send(&mut ws, &error).await;
    }
    let last = received(&mut events, 450).await;
    let elapsed = started.elapsed();
    println!("450 messages diffusés en {elapsed:?}");
    // Rafale de 256, puis 64 par seconde : les 194 suivants demandent environ 3 s.
    assert!(
        elapsed >= Duration::from_secs(2),
        "débit de l'agent non borné : {elapsed:?}"
    );
    let AgentMessage::Error { error, .. } = last.message else {
        panic!("erreur attendue");
    };
    assert_eq!(error.message.len(), 1024);
    gateway.stop().await;
}

/// #4 : une session qui n'envoie que des trames illisibles est coupée. Avant : chacune était
/// ignorée (et journalisée), sans fin.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn des_trames_illisibles_en_rafale_coupent_la_session() {
    let Setup {
        gateway,
        agent,
        mut ws,
        _dir,
        ..
    } = setup("PC-ILLISIBLE").await;
    for _ in 0..40 {
        // La connexion peut être coupée avant la fin de l'envoi.
        if ws.send(Message::text("pas du JSON")).await.is_err() {
            break;
        }
    }
    let (hub, id) = (&gateway.hub, agent.agent_id());
    eventually("session coupée", move || async move { !hub.is_online(&id) }).await;
    gateway.stop().await;
}

/// Page de journal de plus de 3 Mio, comme en rend un poste très bavard.
fn event_page() -> AgentMessage {
    let record = EventRecord {
        record_id: 1,
        log: "System".into(),
        provider: "Service Control Manager".into(),
        event_id: 7036,
        level: EventLevel::Information,
        time_created: OffsetDateTime::UNIX_EPOCH,
        computer: "PC-COMPTA-01".into(),
        user_sid: None,
        task: None,
        keywords: None,
        message: Some("Le service est entré dans l'état en cours d'exécution.".into()),
        raw_xml: "<Event><System><EventID>7036</EventID></System></Event>".into(),
        reduced: false,
        time_unknown: false,
    };
    AgentMessage::EventLogPage {
        request_id: RequestId::new_random(),
        page: EventLogPage {
            records: vec![record; 11_500],
            next_cursor: None,
            page_size: 1000,
        },
    }
}

/// Une seule place d'analyse, quatre agents qui envoient chacun une grosse page : toutes sont traitées,
/// et les messages ordinaires d'un autre agent, envoyés après elles, passent sans attendre leur tour.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn les_messages_ordinaires_passent_pendant_l_analyse_des_gros() {
    const BUSY: usize = 4;
    const ORDINARY: usize = 10;

    let db = database(5).await;
    let dir = tempfile::tempdir().expect("répertoire");
    let config = GatewayConfig {
        max_concurrent_large_messages: 1,
        ..quiet_config()
    };
    let gateway = TestGateway::start_with(dir.path(), None, config).await;
    let scope = system(&random_org());
    let group = group(&db, &scope).await;
    let uses = u32::try_from(BUSY + 1).expect("u32");
    let secret = token(&db, &scope, &group, uses, time::Duration::hours(1)).await;
    let mut connected = Vec::new();
    for n in 0..=BUSY {
        let agent = SimAgent::new(&format!("PC-{n}"));
        let (ws, _) = agent
            .connect(&gateway.url(), gateway.fingerprint, Some(&secret))
            .await
            .expect("enrôlement");
        connected.push((agent.agent_id(), ws));
    }
    let (ordinary, mut ordinary_ws) = connected.pop().expect("agent ordinaire");
    let mut events = gateway.hub.subscribe();

    let page = codec::encode(&event_page()).expect("encodage");
    assert!(page.len() > 3 << 20, "{} octets", page.len());
    for (_, ws) in &mut connected {
        ws.send(Message::text(page.clone())).await.expect("envoi");
    }
    for n in 0..ORDINARY {
        send(&mut ordinary_ws, &update_status(&format!("9.9.{n}"))).await;
    }
    let mut order = Vec::new();
    for _ in 0..BUSY + ORDINARY {
        order.push(received(&mut events, 1).await.agent == ordinary);
    }
    let last_ordinary = order.iter().rposition(|ordinary| *ordinary);
    let last_page = order.iter().rposition(|ordinary| !*ordinary);
    assert_eq!(order.iter().filter(|ordinary| !**ordinary).count(), BUSY);
    assert!(
        last_ordinary < last_page,
        "messages ordinaires retenus derrière les gros : {order:?}"
    );
    gateway.stop().await;
}
