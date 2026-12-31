//! Un agent réessaie son enrôlement pendant que sa première tentative se termine en base (coupure
//! réseau, redémarrage du poste, base ralentie) : il est reconnu par sa clé, pas refusé pour un jeton
//! que sa propre tentative vient de consommer. Les règles d'admission ne bougent pas : jeton à usage
//! compté, aucun autre poste n'en profite, une seule machine.
//!
//! L'ordre est imposé par les verrous de PostgreSQL, observés par `pg_blocking_pids` : aucun délai
//! n'est simulé.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use std::time::Duration;

use common::*;
use rmm_agent::ConnectError;
use rmm_agent::handshake::Accepted;
use rmm_protocol::handshake::RejectReason;
use rmm_server_core::repo::machines::MachineFilter;
use rmm_server_core::{Database, EnrollmentTokenId, OrgId, OrgScope, Outcome, PageRequest};
use sqlx::{PgConnection, PgPool};
use tokio::task::JoinHandle;

type Attempt = JoinHandle<Result<Accepted, ConnectError>>;

/// Passerelle, organisation et jeton d'un essai.
struct Bench {
    db: Database,
    pool: PgPool,
    gateway: TestGateway,
    org: OrgId,
    scope: OrgScope,
    token_id: EnrollmentTokenId,
    secret: String,
    _dir: tempfile::TempDir,
}

impl Bench {
    async fn new(max_uses: u32) -> Self {
        let db = database(5).await;
        let url = std::env::var("DATABASE_URL").expect("DATABASE_URL (job rust-db)");
        let pool = PgPool::connect(&url).await.expect("connexion");
        let dir = tempfile::tempdir().expect("répertoire");
        let gateway = TestGateway::start(dir.path(), None).await;
        let org = random_org();
        let scope = system(&org);
        let group = group(&db, &scope).await;
        let (token_id, secret) =
            token_and_id(&db, &scope, &group, max_uses, time::Duration::hours(1)).await;
        Self {
            db,
            pool,
            gateway,
            org,
            scope,
            token_id,
            secret,
            _dir: dir,
        }
    }

    /// Lance une tentative d'enrôlement de l'agent de clé `agent`, avec le jeton de l'essai.
    fn attempt(&self, agent: &SimAgent) -> Attempt {
        let agent = SimAgent {
            key: agent.key.clone(),
            hostname: agent.hostname.clone(),
        };
        let (url, pin) = (self.gateway.url(), self.gateway.fingerprint);
        let secret = self.secret.clone();
        tokio::spawn(async move {
            let (_ws, accepted) = agent.connect(&url, pin, Some(&secret)).await?;
            Ok(accepted)
        })
    }

    /// Connexion de la base qui attend un verrou tenu par `holder`.
    async fn waiting_for(&self, holder: i32) -> i32 {
        let waited = tokio::time::timeout(STEP, async {
            loop {
                let pid: Option<i32> = sqlx::query_scalar(
                    "SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid)) LIMIT 1",
                )
                .bind(holder)
                .fetch_optional(&self.pool)
                .await
                .expect("verrous");
                if let Some(pid) = pid {
                    return pid;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await;
        waited.expect("aucune connexion n'attend le verrou")
    }

    /// Première tentative de `first` arrêtée en base, jeton consommé et machine pas encore créée,
    /// puis perdue par le poste ; `second` tente à son tour et attend la première ; la base reprend.
    /// Rend l'issue de la seconde tentative.
    async fn overlapping(
        &self,
        first: &SimAgent,
        second: &SimAgent,
    ) -> Result<Accepted, ConnectError> {
        // La création de la machine attend le verrou du groupe (clé étrangère).
        let mut hold = self.pool.begin().await.expect("transaction");
        let holder = backend_pid(&mut hold).await;
        sqlx::query("SELECT 1 FROM rmm.machine_groups WHERE organization_id = $1 FOR UPDATE")
            .bind(self.org.as_str())
            .execute(&mut *hold)
            .await
            .expect("verrou du groupe");
        let lost = self.attempt(first);
        let enrolling = self.waiting_for(holder).await;
        lost.abort();
        let retry = self.attempt(second);
        self.waiting_for(enrolling).await;
        hold.rollback().await.expect("verrou rendu");
        retry.await.expect("tâche")
    }

    /// Tentative de `agent` pendant qu'une autre transaction consomme le jeton et crée sa machine,
    /// avec `column` (`disabled_at` ou `deleted_at`) déjà posée quand elle est validée.
    async fn attempt_while_enrolled_as(
        &self,
        agent: &SimAgent,
        column: &str,
    ) -> Result<Accepted, ConnectError> {
        let mut enrolling = self.pool.begin().await.expect("transaction");
        let holder = backend_pid(&mut enrolling).await;
        sqlx::query("UPDATE rmm.enrollment_tokens SET use_count = use_count + 1 WHERE id = $1")
            .bind(self.token_id.0)
            .execute(&mut *enrolling)
            .await
            .expect("usage du jeton");
        sqlx::query(&format!(
            "INSERT INTO rmm.machines (id, organization_id, group_id, agent_id, public_key, \
             hostname, agent_version, {column}) \
             SELECT gen_random_uuid(), organization_id, id, $2, $3, $4, '0.1.0-sim', now() \
             FROM rmm.machine_groups WHERE organization_id = $1"
        ))
        .bind(self.org.as_str())
        .bind(agent.agent_id().as_bytes().as_slice())
        .bind(agent.key.verifying_key().to_bytes().as_slice())
        .bind(&agent.hostname)
        .execute(&mut *enrolling)
        .await
        .expect("machine");
        let retry = self.attempt(agent);
        self.waiting_for(holder).await;
        enrolling.commit().await.expect("enrôlement");
        retry.await.expect("tâche")
    }

    async fn uses(&self) -> u32 {
        self.db
            .get_enrollment_token(&self.scope, self.token_id)
            .await
            .expect("jeton")
            .use_count
    }

    async fn hostnames(&self) -> Vec<String> {
        let filter = MachineFilter::default();
        self.db
            .list_machines(&self.scope, &filter, PageRequest::first(50))
            .await
            .expect("machines")
            .items
            .into_iter()
            .map(|machine| machine.hostname)
            .collect()
    }

    /// Issues des enrôlements au journal d'audit : (réussis, refusés).
    async fn audited(&self) -> (usize, usize) {
        let entries = self
            .db
            .list_audit(&self.scope, PageRequest::first(200))
            .await
            .expect("journal d'audit")
            .items;
        let count = |outcome: Outcome| {
            entries
                .iter()
                .filter(|e| e.action == "machine.enroll" && e.outcome == outcome)
                .count()
        };
        (count(Outcome::Success), count(Outcome::Denied))
    }
}

async fn backend_pid(conn: &mut PgConnection) -> i32 {
    sqlx::query_scalar("SELECT pg_backend_pid()")
        .fetch_one(conn)
        .await
        .expect("pid")
}

fn rejected(result: Result<Accepted, ConnectError>) -> RejectReason {
    match result {
        Err(ConnectError::Rejected(reason)) => reason,
        other => panic!("refus attendu, obtenu : {other:?}"),
    }
}

async fn retry_is_recognised(max_uses: u32) {
    let bench = Bench::new(max_uses).await;
    let agent = SimAgent::new("PC-REPRISE");
    let retry = bench.overlapping(&agent, &agent).await;
    let accepted = retry.expect("reprise acceptée");
    assert_eq!(accepted.agent_id, agent.agent_id());
    assert_eq!(bench.hostnames().await, ["PC-REPRISE"], "une seule machine");
    assert_eq!(bench.uses().await, 1, "un seul usage consommé");
    assert_eq!(bench.audited().await, (1, 0), "aucun refus au journal");
    bench.gateway.stop().await;
}

/// La première tentative a consommé le seul usage du jeton.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_reprise_pendant_l_enrolement_est_reconnue_avec_un_jeton_a_usage_unique() {
    retry_is_recognised(1).await;
}

/// Il reste des usages au jeton : la reprise bute sur la machine que la première vient de créer.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_reprise_pendant_l_enrolement_est_reconnue_avec_un_jeton_de_groupe() {
    retry_is_recognised(5).await;
}

/// Même jeton, même instant, autre clé : l'usage unique est pris, l'autre poste est refusé, même
/// sous le nom du premier.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_autre_poste_ne_profite_pas_de_la_reprise() {
    let bench = Bench::new(1).await;
    let agent = SimAgent::new("PC-REPRISE");
    let other = SimAgent::new("PC-REPRISE");
    let result = bench.overlapping(&agent, &other).await;
    assert_eq!(rejected(result), RejectReason::EnrollmentRefused);
    let again = bench.attempt(&other).await.expect("tâche");
    assert_eq!(rejected(again), RejectReason::EnrollmentRefused);
    assert_eq!(bench.hostnames().await, ["PC-REPRISE"], "une seule machine");
    assert_eq!(
        machine_of(&bench.db, agent.agent_id()).await.hostname,
        "PC-REPRISE"
    );
    assert_eq!(bench.uses().await, 1);
    assert_eq!(
        bench.audited().await,
        (1, 1),
        "refus de l'autre poste audité"
    );
    bench.gateway.stop().await;
}

/// Une machine désactivée ou retirée entre-temps ne revient pas par la reprise.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn la_reprise_respecte_une_machine_desactivee_ou_retiree() {
    for (column, expected) in [
        ("disabled_at", RejectReason::AgentDisabled),
        ("deleted_at", RejectReason::EnrollmentRefused),
    ] {
        let bench = Bench::new(1).await;
        let agent = SimAgent::new("PC-REPRISE");
        let result = bench.attempt_while_enrolled_as(&agent, column).await;
        assert_eq!(rejected(result), expected, "{column}");
        assert_eq!(bench.uses().await, 1, "{column}");
        bench.gateway.stop().await;
    }
}
