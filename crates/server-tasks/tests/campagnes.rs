//! Campagnes de mise à jour d'agent (mécanisme 7) passées par le planificateur et le dépôt des
//! binaires, contre une vraie base, agents joués par [`common::FakeHub`] :
//! - une machine hors ligne n'est jamais servie et ne garde pas sa campagne ouverte : à
//!   l'échéance, le passage clôt ses machines non terminées et la campagne expire ;
//! - le retrait d'urgence d'une version coupe aussitôt le téléchargement déjà autorisé ;
//! - une campagne annulée ou arrêtée conclut ses machines en vol, sans rien envoyer (#463) ;
//! - profil d'instance certifié (ADR 0049) : planificateur arrêté, aucun ordre, binaire non servi.
//!
//! Exécutés l'un après l'autre (`--test-threads=1` dans le job `rust-db`) : un passage parcourt les
//! campagnes de toutes les organisations.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use common::*;
use http_body_util::BodyExt;
use rmm_protocol::messages::ServerMessage;
use rmm_protocol::update::{AgentUpdate, UpdateState, UpdateStatus};
use rmm_server_core::repo::agent_updates::{
    AgentRelease, Campaign, CampaignStatus, CampaignTargets, NewAgentRelease, NewCampaign,
    UpdateTargetStatus,
};
use rmm_server_core::repo::machines::MachineStatus;
use rmm_server_core::store::PackageStore;
use rmm_server_core::{Database, OrgScope};
use rmm_server_tasks::campaigns::{lost_after, tick};
use rmm_server_tasks::{ArtifactService, ManualClock, Throttle, artifact_router};
use time::OffsetDateTime;
use tower::ServiceExt as _;

const GRACE: Duration = Duration::from_secs(600);
const BINARY: &[u8] = b"#!/bin/sh\necho nouvel agent\n";

/// Version publiée dont le binaire est rangé dans `store`.
async fn publish(
    db: &Database,
    scope: &OrgScope,
    store: &PackageStore,
    version: &str,
) -> AgentRelease {
    publish_signed(db, scope, store, version, None).await
}

async fn publish_signed(
    db: &Database,
    scope: &OrgScope,
    store: &PackageStore,
    version: &str,
    update_signature: Option<String>,
) -> AgentRelease {
    let mut upload = store.begin_upload(1 << 20).await.expect("dépôt");
    upload.write(BINARY).await.expect("écriture");
    let stored = upload.finish().await.expect("fin");
    db.publish_agent_release(
        scope,
        NewAgentRelease {
            version: version.to_owned(),
            os_family: rmm_protocol::handshake::OsFamily::Windows,
            arch: rmm_protocol::handshake::Arch::X86_64,
            kind: rmm_server_core::repo::agent_updates::ReleaseKind::Binary,
            file_name: "rmm-agent.exe".into(),
            notes: String::new(),
            update_signature,
        },
        stored,
    )
    .await
    .expect("version publiée")
}

fn unique_version(prefix: &str) -> String {
    format!(
        "{prefix}.{}",
        &uuid::Uuid::new_v4().simple().to_string()[..8]
    )
}

/// Ordres de mise à jour reçus par l'agent de la machine `index`.
fn updates(hub: &FakeHub, fleet: &Fleet, index: usize) -> Vec<AgentUpdate> {
    hub.sent_to(&fleet.agent(index))
        .into_iter()
        .filter_map(|message| match message {
            ServerMessage::UpdateAgent(update) => Some(update),
            _ => None,
        })
        .collect()
}

fn service(db: &Database, store: &PackageStore, now: OffsetDateTime) -> ArtifactService {
    ArtifactService::new(
        db.clone(),
        store.clone(),
        Arc::new(Throttle::new(0)),
        Arc::new(ManualClock::new(now)),
    )
}

fn router(db: &Database, store: &PackageStore, now: OffsetDateTime) -> axum::Router {
    artifact_router(Arc::new(service(db, store, now)))
}

async fn fetch(router: &axum::Router, path: &str) -> (StatusCode, Vec<u8>) {
    let response = router
        .clone()
        .oneshot(
            Request::builder()
                .uri(path)
                .body(Body::empty())
                .expect("requête"),
        )
        .await
        .expect("réponse");
    let status = response.status();
    let body = response
        .into_body()
        .collect()
        .await
        .expect("corps")
        .to_bytes()
        .to_vec();
    (status, body)
}

async fn statuses(db: &Database, scope: &OrgScope, campaign: &Campaign) -> Vec<UpdateTargetStatus> {
    db.list_agent_update_targets(scope, campaign.id)
        .await
        .expect("cibles")
        .into_iter()
        .map(|t| t.status)
        .collect()
}

async fn state(db: &Database, scope: &OrgScope, campaign: &Campaign) -> Campaign {
    db.get_agent_update_campaign(scope, campaign.id)
        .await
        .expect("campagne")
}

/// Une machine en ligne reçoit l'ordre et télécharge ; l'autre, hors ligne, reste en attente sans
/// rien recevoir. À l'échéance (une heure), le passage clôt les deux (`cancelled`), la campagne
/// expire et le jeton de la machine servie ne télécharge plus rien.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_machine_hors_ligne_attend_puis_la_campagne_expire_a_son_echeance() {
    let db = database().await;
    let hub = FakeHub::new();
    let store = temp_store();
    let fleet = fleet(&db, &hub, 2).await;
    hub.set_online(fleet.agent(1), false);
    let version = unique_version("9.5.0-echeance");
    publish(&db, &fleet.scope, &store, &version).await;
    let campaign = db
        .create_agent_update_campaign(
            &fleet.scope,
            NewCampaign {
                name: "Échéance".into(),
                version: version.clone(),
                targets: CampaignTargets::Group(fleet.group.id),
                batch_size: None,
                failure_threshold_percent: None,
                // Une machine en vol n'est tenue pour perdue qu'après deux délais : au-delà de
                // l'échéance, c'est donc bien l'échéance qui la clôt.
                rollback_after_secs: Some(3600),
                deadline_hours: Some(1),
            },
        )
        .await
        .expect("campagne");
    let start = campaign.created_at;

    tick(&db, hub.as_ref(), Some(BASE_URL), GRACE, start)
        .await
        .expect("passage");
    let sent = updates(&hub, &fleet, 0);
    assert_eq!(sent.len(), 1, "la machine en ligne reçoit l'ordre");
    assert!(
        updates(&hub, &fleet, 1).is_empty(),
        "rien pour la machine hors ligne"
    );
    let path = sent[0].artifact.url.clone();
    let (status, body) = fetch(&router(&db, &store, start), &path).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, BINARY);

    // Avant l'échéance : la machine hors ligne attend, la campagne reste ouverte.
    tick(
        &db,
        hub.as_ref(),
        Some(BASE_URL),
        GRACE,
        start + time::Duration::minutes(59),
    )
    .await
    .expect("passage");
    assert_eq!(
        state(&db, &fleet.scope, &campaign).await.status,
        CampaignStatus::Running
    );
    assert!(
        statuses(&db, &fleet.scope, &campaign)
            .await
            .contains(&UpdateTargetStatus::Pending)
    );

    // À l'échéance : tout ce qui n'est pas terminé est clos, la campagne expire.
    let report = tick(
        &db,
        hub.as_ref(),
        Some(BASE_URL),
        GRACE,
        campaign.deadline_at,
    )
    .await
    .expect("passage");
    assert!(report.expired >= 1, "{report:?}");
    let expired = state(&db, &fleet.scope, &campaign).await;
    assert_eq!(expired.status, CampaignStatus::Expired);
    assert_eq!(
        statuses(&db, &fleet.scope, &campaign).await,
        [UpdateTargetStatus::Cancelled, UpdateTargetStatus::Cancelled]
    );
    let (status, _) = fetch(&router(&db, &store, start), &path).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "jeton effacé à l'échéance");

    // Revenue en ligne après l'échéance, la machine ne reçoit plus rien.
    hub.set_online(fleet.agent(1), true);
    tick(
        &db,
        hub.as_ref(),
        Some(BASE_URL),
        GRACE,
        campaign.deadline_at + time::Duration::minutes(1),
    )
    .await
    .expect("passage");
    assert!(updates(&hub, &fleet, 1).is_empty());
}

/// L'ordre porte la signature publiée, telle quelle ; une version publiée sans signature part sans.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn l_ordre_porte_la_signature_de_la_version_publiee() {
    let db = database().await;
    let hub = FakeHub::new();
    let store = temp_store();
    for signature in [Some(format!("v1:{}", "5a".repeat(64))), None] {
        let fleet = fleet(&db, &hub, 1).await;
        let version = unique_version("9.7.0-signature");
        let release = publish_signed(&db, &fleet.scope, &store, &version, signature.clone()).await;
        assert_eq!(release.update_signature, signature);
        let campaign = db
            .create_agent_update_campaign(
                &fleet.scope,
                NewCampaign {
                    name: "Signature".into(),
                    version: version.clone(),
                    targets: CampaignTargets::Group(fleet.group.id),
                    batch_size: None,
                    failure_threshold_percent: None,
                    rollback_after_secs: None,
                    deadline_hours: None,
                },
            )
            .await
            .expect("campagne");
        tick(
            &db,
            hub.as_ref(),
            Some(BASE_URL),
            GRACE,
            campaign.created_at,
        )
        .await
        .expect("passage");
        let sent = updates(&hub, &fleet, 0);
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0].version, version);
        assert_eq!(sent[0].signature, signature);
    }
}

/// Retrait d'urgence pendant une campagne : le téléchargement déjà autorisé est refusé aussitôt, les
/// machines sont closes et le planificateur n'envoie plus rien.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn le_retrait_d_une_version_coupe_le_telechargement_en_cours() {
    let db = database().await;
    let hub = FakeHub::new();
    let store = temp_store();
    let fleet = fleet(&db, &hub, 2).await;
    let version = unique_version("9.6.0-retrait");
    let release = publish(&db, &fleet.scope, &store, &version).await;
    let campaign = db
        .create_agent_update_campaign(
            &fleet.scope,
            NewCampaign {
                name: "Retrait".into(),
                version: version.clone(),
                targets: CampaignTargets::Group(fleet.group.id),
                batch_size: Some(1),
                failure_threshold_percent: None,
                rollback_after_secs: None,
                deadline_hours: None,
            },
        )
        .await
        .expect("campagne");
    let start = campaign.created_at;
    tick(&db, hub.as_ref(), Some(BASE_URL), GRACE, start)
        .await
        .expect("passage");
    let sent: Vec<AgentUpdate> = (0..2).flat_map(|i| updates(&hub, &fleet, i)).collect();
    assert_eq!(sent.len(), 1, "lot d'une machine");
    let path = sent[0].artifact.url.clone();
    assert_eq!(
        fetch(&router(&db, &store, start), &path).await.0,
        StatusCode::OK
    );

    db.retire_agent_release(&fleet.scope, release.id)
        .await
        .expect("retrait toujours possible");
    let (status, _) = fetch(&router(&db, &store, start), &path).await;
    assert_eq!(
        status,
        StatusCode::FORBIDDEN,
        "téléchargement refusé après le retrait"
    );
    assert_eq!(
        statuses(&db, &fleet.scope, &campaign).await,
        [UpdateTargetStatus::Cancelled, UpdateTargetStatus::Cancelled]
    );
    assert_eq!(
        state(&db, &fleet.scope, &campaign).await.status,
        CampaignStatus::Completed
    );
    tick(
        &db,
        hub.as_ref(),
        Some(BASE_URL),
        GRACE,
        start + time::Duration::minutes(1),
    )
    .await
    .expect("passage");
    let after: usize = (0..2).map(|i| updates(&hub, &fleet, i).len()).sum();
    assert_eq!(after, 1, "plus aucun ordre après le retrait");
}

/// Issue #463 : une campagne annulée, ou arrêtée par son seuil, finit de suivre les machines dont la
/// mise à jour était partie (succès à la reconnexion en version cible, échec sans nouvelle dans le
/// délai), sans changer d'état ni rien envoyer. Une campagne en cours d'une autre organisation vers
/// la même version n'en est pas touchée.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_campagne_annulee_ou_arretee_conclut_ses_machines_en_vol_sans_rien_envoyer() {
    let db = database().await;
    let hub = FakeHub::new();
    let store = temp_store();
    let version = unique_version("9.8.0-close");
    let publisher = fleet(&db, &hub, 1).await;
    publish(&db, &publisher.scope, &store, &version).await;
    let campaign_of = async |fleet: &Fleet, batch_size| {
        db.create_agent_update_campaign(
            &fleet.scope,
            NewCampaign {
                name: "En vol".into(),
                version: version.clone(),
                targets: CampaignTargets::Group(fleet.group.id),
                batch_size: Some(batch_size),
                failure_threshold_percent: Some(0),
                rollback_after_secs: Some(300),
                deadline_hours: None,
            },
        )
        .await
        .expect("campagne")
    };
    let status_of = async |fleet: &Fleet, campaign: &Campaign, index: usize| {
        db.list_agent_update_targets(&fleet.scope, campaign.id)
            .await
            .expect("cibles")
            .into_iter()
            .find(|t| t.machine_id == fleet.machines[index].id)
            .expect("cible")
            .status
    };

    for expected in [CampaignStatus::Cancelled, CampaignStatus::Stopped] {
        let witness = fleet(&db, &hub, 1).await;
        let running = campaign_of(&witness, 1).await;
        let fleet = fleet(&db, &hub, 4).await;
        let campaign = campaign_of(&fleet, 3).await;
        let start = campaign.created_at;
        let pass = async |at| {
            tick(&db, hub.as_ref(), Some(BASE_URL), GRACE, at)
                .await
                .expect("passage");
        };
        let orders = || {
            (0..4)
                .map(|i| updates(&hub, &fleet, i).len())
                .sum::<usize>()
        };
        pass(start).await;
        let served: Vec<usize> = (0..4)
            .filter(|i| !updates(&hub, &fleet, *i).is_empty())
            .collect();
        let [back, silent, refusing] = served[..] else {
            panic!("lot de trois machines : {served:?}");
        };
        let waiting = (0..4).find(|i| !served.contains(i)).expect("en attente");

        // Un refus : au-dessus du seuil (0 %), il arrête la campagne au passage suivant.
        if expected == CampaignStatus::Cancelled {
            db.cancel_agent_update_campaign(&fleet.scope, campaign.id)
                .await
                .expect("annulation");
        } else {
            let rejected = UpdateStatus {
                version: version.clone(),
                state: UpdateState::Rejected {
                    reason: "empreinte différente".into(),
                },
            };
            assert!(
                db.record_agent_update_status(
                    &fleet.scope,
                    fleet.machines[refusing].id,
                    &rejected,
                    start,
                )
                .await
                .expect("refus")
            );
            pass(start).await;
        }
        let closed = state(&db, &fleet.scope, &campaign).await;
        assert_eq!(closed.status, expected);
        assert_eq!(
            status_of(&fleet, &campaign, waiting).await,
            UpdateTargetStatus::Cancelled
        );

        // Reconnectée en version cible : réussie. Dans le délai, l'autre reste en vol.
        db.set_machine_status(
            &fleet.scope,
            fleet.machines[back].id,
            MachineStatus::Online,
            Some(&version),
        )
        .await
        .expect("reconnexion");
        pass(start + time::Duration::minutes(1)).await;
        assert_eq!(
            status_of(&fleet, &campaign, back).await,
            UpdateTargetStatus::Succeeded,
            "{expected:?}"
        );
        assert_eq!(
            status_of(&fleet, &campaign, silent).await,
            UpdateTargetStatus::Sent
        );
        assert_eq!(
            status_of(&witness, &running, 0).await,
            UpdateTargetStatus::Sent,
            "campagne d'une autre organisation"
        );

        // Sans nouvelle au-delà du délai (deux retours arrière et la marge) : échouée, mais jamais
        // avec la portée d'une autre organisation.
        let late = lost_after(300, GRACE) + time::Duration::seconds(1);
        db.close_campaign_targets(&witness.scope, campaign.id, start + late, start + late)
            .await
            .expect("clôture sans effet");
        assert_eq!(
            status_of(&fleet, &campaign, silent).await,
            UpdateTargetStatus::Sent
        );
        pass(start + late).await;
        assert_eq!(
            status_of(&fleet, &campaign, silent).await,
            UpdateTargetStatus::Failed
        );

        let after = state(&db, &fleet.scope, &campaign).await;
        assert_eq!(after.status, expected, "la campagne garde son état");
        assert_eq!(after.finished_at, closed.finished_at);
        assert_eq!(after.stop_reason, closed.stop_reason);
        assert_eq!(after.counts.in_flight, 0);
        assert_eq!(orders(), 3, "aucun ordre après la clôture");
    }
}

/// Essai 27-g (ADR 0049) : une campagne d'avant l'activation, puis une version plus récente que l'agent
/// connecté publiée ensuite. Planificateur de campagnes arrêté, aucun ordre ne part et la campagne ne
/// change pas ; le même passage, sans profil, envoie l'ordre.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn planificateur_arrete_aucune_mise_a_jour_ne_part() {
    let db = database().await;
    let hub = FakeHub::new();
    let store = temp_store();
    let fleet = fleet(&db, &hub, 1).await;
    let version = unique_version("9.8.0-profil");
    publish(&db, &fleet.scope, &store, &version).await;
    let campaign = db
        .create_agent_update_campaign(
            &fleet.scope,
            NewCampaign {
                name: "Avant l'activation".into(),
                version,
                targets: CampaignTargets::Group(fleet.group.id),
                batch_size: None,
                failure_threshold_percent: None,
                rollback_after_secs: None,
                deadline_hours: Some(1),
            },
        )
        .await
        .expect("campagne");
    let clock = Arc::new(ManualClock::new(campaign.created_at));
    let stopped = scheduler(&db, &hub, &clock, config()).with_campaigns(false);

    let report = stopped.tick().await.expect("passage");
    assert_eq!(report.updates_dispatched, 0);
    publish(&db, &fleet.scope, &store, &unique_version("99.8.0-profil")).await;
    // Au-delà de l'échéance : la campagne n'expire pas non plus, elle n'est plus lue.
    clock.set(campaign.deadline_at + time::Duration::minutes(1));
    let report = stopped.tick().await.expect("passage");
    assert_eq!(
        (report.updates_dispatched, report.campaigns_expired),
        (0, 0)
    );
    assert!(updates(&hub, &fleet, 0).is_empty(), "aucun ordre");
    assert_eq!(
        state(&db, &fleet.scope, &campaign).await.status,
        CampaignStatus::Running
    );
    assert_eq!(
        statuses(&db, &fleet.scope, &campaign).await,
        [UpdateTargetStatus::Pending]
    );

    // Sans profil : l'ordre part, et son binaire se télécharge.
    clock.set(campaign.created_at);
    scheduler(&db, &hub, &clock, config())
        .tick()
        .await
        .expect("passage");
    let sent = updates(&hub, &fleet, 0);
    assert_eq!(sent.len(), 1);
    let path = &sent[0].artifact.url;
    let now = campaign.created_at;
    assert_eq!(
        fetch(&router(&db, &store, now), path).await.0,
        StatusCode::OK
    );
    // Même jeton, encore valable : la route n'existe pas dans le profil ; celle des paquets, si.
    let closed = service(&db, &store, now).with_agent_releases(false);
    let closed = artifact_router(Arc::new(closed));
    assert_eq!(fetch(&closed, path).await.0, StatusCode::NOT_FOUND);
    let package = format!("/packages/{0}/{0}/jetoninconnu", uuid::Uuid::new_v4());
    assert_eq!(fetch(&closed, &package).await.0, StatusCode::FORBIDDEN);
}
