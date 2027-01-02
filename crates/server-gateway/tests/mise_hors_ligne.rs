//! « Hors ligne » de fin de session que la base n'enregistre pas (#545), contre une vraie base (job
//! `rust-db`) : refait par la passerelle après la fin de la session, jamais contre une reconnexion.
//! L'ordonnancement des tentatives (attentes, borne, arrêt) est essayé sans base, à horloge simulée,
//! dans `catchup.rs`.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use std::time::Duration;

use common::*;
use rmm_protocol::command::{ExecContext, Shell};
use rmm_protocol::ids::JobId;
use rmm_server_core::repo::commands::{NewCommandJob, ResultStatus, SESSION_LOST_REASON};
use rmm_server_core::repo::machines::MachineStatus;
use rmm_server_core::{AgentHub, Database, MachineId, OrgScope};
use sqlx::Connection;

/// Fait refuser par la base, pour une organisation (les autres essais partagent la base), le
/// « hors ligne » des machines et la clôture de leurs exécutions. Une séquence, que l'annulation de
/// l'écriture ne remet pas en arrière, compte les refus.
struct OfflineRefusal {
    raw: sqlx::PgConnection,
    name: String,
}

impl OfflineRefusal {
    async fn install(scope: &OrgScope) -> Self {
        let url = std::env::var("DATABASE_URL").expect("DATABASE_URL (job rust-db)");
        let mut raw = sqlx::PgConnection::connect(&url)
            .await
            .expect("connexion directe");
        let org = scope.org_id().as_str();
        let name = format!("essai_hors_ligne_{org}");
        sqlx::raw_sql(&format!(
            "CREATE SEQUENCE rmm.{name}_refus; \
             CREATE FUNCTION rmm.{name}() RETURNS trigger LANGUAGE plpgsql AS \
             $$ BEGIN PERFORM nextval('rmm.{name}_refus'); \
             RAISE EXCEPTION 'écriture refusée pour l''essai'; END $$; \
             CREATE TRIGGER {name} BEFORE UPDATE ON rmm.machines FOR EACH ROW \
             WHEN (NEW.organization_id = '{org}' AND NEW.status = 'offline') \
             EXECUTE FUNCTION rmm.{name}(); \
             CREATE TRIGGER {name} BEFORE UPDATE ON rmm.command_results FOR EACH ROW \
             WHEN (NEW.organization_id = '{org}' AND NEW.status = 'failed') \
             EXECUTE FUNCTION rmm.{name}();"
        ))
        .execute(&mut raw)
        .await
        .expect("déclencheurs");
        Self { raw, name }
    }

    /// Attend que la base ait refusé au moins `count` écritures.
    async fn wait_refused(&mut self, count: i64) {
        let query = format!(
            "SELECT CASE WHEN is_called THEN last_value ELSE 0 END FROM rmm.{}_refus",
            self.name
        );
        tokio::time::timeout(STEP, async {
            while sqlx::query_scalar::<_, i64>(&query)
                .fetch_one(&mut self.raw)
                .await
                .expect("compte des refus")
                < count
            {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("écritures non refusées");
    }

    /// La base accepte de nouveau les écritures.
    async fn lift(mut self) {
        sqlx::raw_sql(&format!(
            "DROP FUNCTION rmm.{0}() CASCADE; DROP SEQUENCE rmm.{0}_refus;",
            self.name
        ))
        .execute(&mut self.raw)
        .await
        .expect("retrait des déclencheurs");
    }
}

async fn wait_online(db: &Database, agent: &SimAgent) -> MachineId {
    let id = agent.agent_id();
    eventually("machine en ligne en base", move || async move {
        machine_of(db, id).await.status == MachineStatus::Online
    })
    .await;
    machine_of(db, id).await.id
}

async fn command_in_flight(db: &Database, scope: &OrgScope, machine: MachineId) -> JobId {
    let created = db
        .create_command_job(
            scope,
            NewCommandJob {
                shell: Shell::Sh,
                context: ExecContext::System,
                script: "sleep 600".into(),
                parameters: Vec::new(),
                script_id: None,
                timeout_secs: 3600,
                max_output_bytes: 1024,
                machines: vec![machine],
            },
        )
        .await
        .expect("ordre");
    created.job.id
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_mise_hors_ligne_non_enregistree_est_refaite_et_clot_les_executions() {
    let db = database(3).await;
    let dir = tempfile::tempdir().expect("répertoire");
    let gateway = TestGateway::start(dir.path(), None).await;
    let scope = system(&random_org());
    let group = group(&db, &scope).await;
    let secret = token(&db, &scope, &group, 1, time::Duration::hours(1)).await;
    let agent = SimAgent::new("PC-HORS-LIGNE");

    let (ws, _) = agent
        .connect(&gateway.url(), gateway.fingerprint, Some(&secret))
        .await
        .expect("connexion");
    let machine = wait_online(&db, &agent).await;
    let job = command_in_flight(&db, &scope, machine).await;
    let mut refusal = OfflineRefusal::install(&scope).await;
    drop(ws);
    // Le « hors ligne » et la clôture de la fin de session, puis une reprise.
    refusal.wait_refused(3).await;
    let seen = machine_of(&db, agent.agent_id()).await;
    assert_eq!(seen.status, MachineStatus::Online);
    refusal.lift().await;

    let (db_ref, scope_ref) = (&db, &scope);
    eventually(
        "hors ligne et exécutions closes après la reprise",
        move || async move {
            let result = db_ref
                .get_command_result(scope_ref, job, machine)
                .await
                .expect("résultat");
            result.status == ResultStatus::Failed
                && result.failure_reason.as_deref() == Some(SESSION_LOST_REASON)
        },
    )
    .await;
    let after = machine_of(&db, agent.agent_id()).await;
    assert_eq!(after.status, MachineStatus::Offline);
    assert_eq!(after.last_seen_at, seen.last_seen_at, "pas revue depuis");
    gateway.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_reconnexion_avant_la_reprise_reste_en_ligne() {
    let db = database(2).await;
    let dir = tempfile::tempdir().expect("répertoire");
    let gateway = TestGateway::start(dir.path(), None).await;
    let scope = system(&random_org());
    let group = group(&db, &scope).await;
    let secret = token(&db, &scope, &group, 1, time::Duration::hours(1)).await;
    let agent = SimAgent::new("PC-REVENU");

    let (ws, _) = agent
        .connect(&gateway.url(), gateway.fingerprint, Some(&secret))
        .await
        .expect("connexion");
    wait_online(&db, &agent).await;
    let mut refusal = OfflineRefusal::install(&scope).await;
    drop(ws);
    refusal.wait_refused(1).await;
    let (hub, id) = (&gateway.hub, agent.agent_id());
    eventually("session finie", move || async move { !hub.is_online(&id) }).await;
    let (ws, _) = agent
        .connect(&gateway.url(), gateway.fingerprint, None)
        .await
        .expect("reconnexion");
    let alive = tokio::spawn(keep_alive(ws));
    refusal.lift().await;

    // Au-delà des premières attentes : une reprise qui écrirait l'aurait fait.
    tokio::time::sleep(Duration::from_secs(8)).await;
    assert_eq!(
        machine_of(&db, agent.agent_id()).await.status,
        MachineStatus::Online
    );
    gateway.stop().await;
    alive.await.expect("agent simulé");
}

/// La clôture tardive ne prend que les exécutions parties avant la perte de la session.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn la_cloture_tardive_epargne_les_executions_plus_recentes() {
    let db = database(3).await;
    let dir = tempfile::tempdir().expect("répertoire");
    let gateway = TestGateway::start(dir.path(), None).await;
    let scope = system(&random_org());
    let group = group(&db, &scope).await;
    let secret = token(&db, &scope, &group, 1, time::Duration::hours(1)).await;
    let agent = SimAgent::new("PC-RECENT");

    let (ws, _) = agent
        .connect(&gateway.url(), gateway.fingerprint, Some(&secret))
        .await
        .expect("connexion");
    let alive = tokio::spawn(keep_alive(ws));
    let machine = wait_online(&db, &agent).await;
    command_in_flight(&db, &scope, machine).await;

    let hour = Duration::from_secs(3600);
    let spared = db
        .fail_inflight_commands_older_than(&scope, machine, hour)
        .await
        .expect("clôture");
    assert_eq!(spared, 0);
    let closed = db
        .fail_inflight_commands_older_than(&scope, machine, Duration::ZERO)
        .await
        .expect("clôture");
    assert_eq!(closed, 1);
    // Retirée du parc : la reprise n'a plus rien à écrire, sans erreur.
    db.delete_machine(&scope, machine).await.expect("retrait");
    let changed = db
        .set_machine_offline_late(&scope, machine)
        .await
        .expect("rattrapage");
    assert!(!changed);
    gateway.stop().await;
    alive.await.expect("agent simulé");
}
