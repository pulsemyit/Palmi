//! Écriture « en ligne » d'ouverture que la base n'enregistre pas, contre une vraie base (job
//! `rust-db`) : refaite tant que la session vit, jamais après sa fin ni après son remplacement.
//!
//! Fichier à part : ces essais durent plusieurs secondes et gardent leurs connexions ; à côté de ceux
//! de `robustesse.rs`, joués en parallèle, ils épuisaient celles de PostgreSQL.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use std::time::Duration;

use common::*;
use rmm_protocol::handshake::AgentInfo;
use rmm_server_core::repo::machines::MachineStatus;
use rmm_server_core::{AgentHub, Database, OrgScope};
use sqlx::Connection;

async fn wait_online(db: &Database, agent: &SimAgent) {
    let id = agent.agent_id();
    eventually("machine en ligne en base", move || async move {
        machine_of(db, id).await.status == MachineStatus::Online
    })
    .await;
}

/// Fait refuser par la base le passage « en ligne » des machines d'une organisation (les autres
/// tests partagent la base), pour une version d'agent donnée. Une séquence, que l'annulation de
/// l'écriture ne remet pas en arrière, compte les refus.
struct OnlineRefusal {
    raw: sqlx::PgConnection,
    name: String,
}

impl OnlineRefusal {
    async fn install(scope: &OrgScope, agent_version: &str) -> Self {
        let url = std::env::var("DATABASE_URL").expect("DATABASE_URL (job rust-db)");
        let mut raw = sqlx::PgConnection::connect(&url)
            .await
            .expect("connexion directe");
        let name = format!("essai_{}", scope.org_id().as_str());
        sqlx::raw_sql(&format!(
            "CREATE SEQUENCE rmm.{name}_refus; \
             CREATE FUNCTION rmm.{name}() RETURNS trigger LANGUAGE plpgsql AS \
             $$ BEGIN PERFORM nextval('rmm.{name}_refus'); \
             RAISE EXCEPTION 'écriture refusée pour l''essai'; END $$; \
             CREATE TRIGGER {name} BEFORE UPDATE ON rmm.machines FOR EACH ROW \
             WHEN (NEW.organization_id = '{}' AND NEW.status = 'online' \
                   AND NEW.agent_version = '{agent_version}') \
             EXECUTE FUNCTION rmm.{name}();",
            scope.org_id().as_str()
        ))
        .execute(&mut raw)
        .await
        .expect("déclencheur");
        Self { raw, name }
    }

    /// Attend que la base ait refusé au moins une écriture.
    async fn wait_refused(&mut self) {
        let query = format!("SELECT is_called FROM rmm.{}_refus", self.name);
        tokio::time::timeout(STEP, async {
            while !sqlx::query_scalar::<_, bool>(&query)
                .fetch_one(&mut self.raw)
                .await
                .expect("compte des refus")
            {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("aucune écriture « en ligne » refusée");
    }

    /// La base accepte de nouveau l'écriture.
    async fn lift(mut self) {
        sqlx::raw_sql(&format!(
            "DROP FUNCTION rmm.{0}() CASCADE; DROP SEQUENCE rmm.{0}_refus;",
            self.name
        ))
        .execute(&mut self.raw)
        .await
        .expect("retrait du déclencheur");
    }
}

/// Plus long que l'attente d'une nouvelle tentative dans ces essais : une session finie en aurait
/// refait une.
const RETRY_WINDOW: Duration = Duration::from_secs(8);

/// La base n'enregistre pas l'ouverture de la session : la machine passe quand même en ligne, avec
/// la version et les fonctions annoncées, sans attendre ni la mise à jour de présence (60 s, qui
/// n'écrit que l'état) ni une reconnexion.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_mise_en_ligne_non_enregistree_est_refaite() {
    let db = database(2).await;
    let dir = tempfile::tempdir().expect("répertoire");
    let gateway = TestGateway::start(dir.path(), None).await;
    let scope = system(&random_org());
    let group = group(&db, &scope).await;
    let secret = token(&db, &scope, &group, 1, time::Duration::hours(1)).await;
    let agent = SimAgent::new("PC-EN-LIGNE");
    let info = agent_info("PC-EN-LIGNE");
    let mut refusal = OnlineRefusal::install(&scope, &info.agent_version).await;

    let (ws, _) = agent
        .connect(&gateway.url(), gateway.fingerprint, Some(&secret))
        .await
        .expect("connexion");
    let alive = tokio::spawn(keep_alive(ws));
    refusal.wait_refused().await;
    assert_eq!(
        machine_of(&db, agent.agent_id()).await.status,
        MachineStatus::Offline
    );
    refusal.lift().await;

    wait_online(&db, &agent).await;
    let machine = machine_of(&db, agent.agent_id()).await;
    assert_eq!(machine.agent_version, info.agent_version);
    assert_eq!(machine.capabilities, Some(info.capabilities));
    assert!(!alive.is_finished(), "même session, sans reconnexion");
    gateway.stop().await;
    alive.await.expect("agent simulé");
}

/// L'agent est parti avant que la base n'accepte l'écriture : elle n'est plus refaite, la machine
/// reste hors ligne.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_machine_deconnectee_n_est_pas_remise_en_ligne() {
    let db = database(2).await;
    let dir = tempfile::tempdir().expect("répertoire");
    let gateway = TestGateway::start(dir.path(), None).await;
    let scope = system(&random_org());
    let group = group(&db, &scope).await;
    let secret = token(&db, &scope, &group, 1, time::Duration::hours(1)).await;
    let agent = SimAgent::new("PC-PARTI");
    let version = agent_info("PC-PARTI").agent_version;
    let mut refusal = OnlineRefusal::install(&scope, &version).await;

    let (ws, _) = agent
        .connect(&gateway.url(), gateway.fingerprint, Some(&secret))
        .await
        .expect("connexion");
    refusal.wait_refused().await;
    drop(ws);
    let (hub, id) = (&gateway.hub, agent.agent_id());
    eventually("session finie", move || async move { !hub.is_online(&id) }).await;
    refusal.lift().await;

    tokio::time::sleep(RETRY_WINDOW).await;
    assert_eq!(
        machine_of(&db, agent.agent_id()).await.status,
        MachineStatus::Offline
    );
    gateway.stop().await;
}

/// L'agent s'est reconnecté dans une autre version : l'ancienne session ne refait pas son écriture,
/// qui rétablirait l'ancienne version.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_session_remplacee_ne_refait_pas_sa_mise_en_ligne() {
    let db = database(2).await;
    let dir = tempfile::tempdir().expect("répertoire");
    let gateway = TestGateway::start(dir.path(), None).await;
    let scope = system(&random_org());
    let group = group(&db, &scope).await;
    let secret = token(&db, &scope, &group, 1, time::Duration::hours(1)).await;
    let agent = SimAgent::new("PC-REMPLACE");
    let old = agent_info("PC-REMPLACE");
    let mut refusal = OnlineRefusal::install(&scope, &old.agent_version).await;

    let (old_ws, _) = agent
        .connect(&gateway.url(), gateway.fingerprint, Some(&secret))
        .await
        .expect("première connexion");
    let replaced = tokio::spawn(keep_alive(old_ws));
    refusal.wait_refused().await;
    let new = AgentInfo {
        agent_version: "0.2.0-sim".into(),
        ..old
    };
    let (new_ws, _) = agent
        .connect_with(&gateway.url(), gateway.fingerprint, None, new)
        .await
        .expect("seconde connexion");
    let alive = tokio::spawn(keep_alive(new_ws));
    wait_online(&db, &agent).await;
    refusal.lift().await;

    tokio::time::sleep(RETRY_WINDOW).await;
    replaced.await.expect("ancienne session fermée");
    let machine = machine_of(&db, agent.agent_id()).await;
    assert_eq!(machine.status, MachineStatus::Online);
    assert_eq!(machine.agent_version, "0.2.0-sim");
    gateway.stop().await;
    alive.await.expect("agent simulé");
}
