//! Essais de l'ADR 0045 pour l'envoi continu du journal d'audit (option B, #77), avec un collecteur TLS de
//! test. L'arrêt du serveur (essai 4) est dans `crates/server/tests/audit_export_e2e.rs`.
//!
//! L'envoi couvre toute la base : ces essais se suivent (`--test-threads=1`), et chacun le remet à l'arrêt.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

#[path = "common/collector.rs"]
mod collector;
mod common;

use std::collections::BTreeSet;
use std::time::Duration;

use collector::{Collector, Pki};
use common::*;
use rmm_protocol::command::{ExecContext, Shell};
use rmm_server_core::audit_export::Comparison;
use rmm_server_core::repo::ai_actions::{AiActionTargets, NewAiActionRequest};
use rmm_server_core::repo::commands::{NewCommandJob, ParameterInput};
use rmm_server_core::repo::groups::ConsentMode;
use rmm_server_core::repo::retention::PurgeMode;
use rmm_server_core::{AuditEvent, Database, OrgId, OrgScope, Outcome, PageRequest, metrics};
use rmm_server_tasks::{AuditExportConfig, AuditExporter, ClientIdentity, Conservation};
use serde_json::{Value, json};
use sqlx::PgPool;
use time::OffsetDateTime;

const RETENTION: u32 = 365;

async fn pool() -> PgPool {
    PgPool::connect(&std::env::var("DATABASE_URL").expect("DATABASE_URL"))
        .await
        .expect("connexion")
}

async fn run(pool: &PgPool, statement: &str) -> u64 {
    sqlx::query(statement)
        .execute(pool)
        .await
        .expect(statement)
        .rows_affected()
}

/// Envoi désactivé, file vide, et journal actuel tenu pour déjà pris : l'essai ne voit que ses entrées.
async fn reset(pool: &PgPool) {
    for statement in [
        "ALTER TABLE rmm.audit_log DISABLE TRIGGER audit_log_export",
        "ALTER TABLE rmm.instance_audit_log DISABLE TRIGGER instance_audit_log_export",
        "TRUNCATE rmm.audit_export_queue, rmm.audit_export_ranges",
        "UPDATE rmm.audit_export_state SET enabled = false, last_seq = 0, origin = NULL, \
         stream = gen_random_uuid(), \
         organization_through = (SELECT coalesce(max(id), 0) FROM rmm.audit_log), \
         instance_through = (SELECT coalesce(max(id), 0) FROM rmm.instance_audit_log)",
    ] {
        run(pool, statement).await;
    }
}

struct Bench {
    db: Database,
    pool: PgPool,
    collector: Collector,
    pki: Pki,
    org: OrgId,
    scope: OrgScope,
}

impl Bench {
    async fn start() -> Self {
        let db = database().await;
        let pool = pool().await;
        reset(&pool).await;
        let pki = Pki::new();
        let org = random_org();
        Self {
            collector: Collector::start(&pki).await,
            scope: OrgScope::system_for(org.clone(), "test"),
            db,
            pool,
            pki,
            org,
        }
    }

    fn config(&self) -> AuditExportConfig {
        AuditExportConfig {
            host: "127.0.0.1".into(),
            port: self.collector.addr.port(),
            server_name: "localhost".into(),
            ca_file: self.pki.file("ca.pem"),
            client: Some(ClientIdentity {
                cert_file: self.pki.file("client.pem"),
                key_file: self.pki.file("client.key"),
            }),
            sender: "console.exemple.fr".into(),
            period: Duration::from_millis(100),
        }
    }

    fn exporter(&self) -> AuditExporter {
        AuditExporter::new(self.db.clone(), Some(self.config())).expect("réglages")
    }

    async fn record(&self, action: &'static str) {
        self.db
            .record_audit(&self.scope, AuditEvent::new(action))
            .await
            .expect("entrée");
    }

    async fn compare(&self) -> Comparison {
        self.db
            .compare_audit_export(&self.collector.collected(), RETENTION)
            .await
            .expect("comparaison")
    }

    /// Ce que l'interface montre du journal de l'organisation.
    async fn interface(&self) -> Vec<rmm_server_core::AuditEntry> {
        self.db
            .list_audit(&self.scope, PageRequest::first(200))
            .await
            .expect("journal")
            .items
    }

    /// Messages reçus de l'organisation de l'essai.
    fn received(&self) -> Vec<Value> {
        self.collector
            .messages()
            .into_iter()
            .filter(|m| m["organization_id"] == self.org.as_str())
            .collect()
    }

    fn received_actions(&self) -> Vec<String> {
        self.received()
            .iter()
            .map(|m| m["action"].as_str().expect("action").to_owned())
            .collect()
    }

    /// Entrée ancienne de l'organisation, déjà au-delà de la rétention.
    async fn record_old(&self) {
        sqlx::query(
            "INSERT INTO rmm.audit_log (organization_id, occurred_at, actor_kind, actor_id, action, \
             outcome) VALUES ($1, now() - interval '400 days', 'system', 'system:test', 'test.old', \
             'success')",
        )
        .bind(self.org.as_str())
        .execute(&self.pool)
        .await
        .expect("entrée ancienne");
    }

    async fn purge(&self) {
        let report = Conservation {
            retention_days: RETENTION,
            mode: PurgeMode::Apply,
            store: None,
            hub: None,
        }
        .run(&self.db, OffsetDateTime::now_utc())
        .await
        .expect("purge");
        assert_eq!(report.errors, 0, "{report:?}");
    }

    async fn count(&self) -> i64 {
        sqlx::query_scalar("SELECT count(*) FROM rmm.audit_log WHERE organization_id = $1")
            .bind(self.org.as_str())
            .fetch_one(&self.pool)
            .await
            .expect("compte")
    }
}

/// Numéros reçus : 1, 2, 3… sans trou, répétitions écartées.
fn assert_continuous(messages: &[Value]) {
    let seqs: BTreeSet<i64> = messages
        .iter()
        .map(|m| m["seq"].as_i64().expect("numéro"))
        .collect();
    let expected: BTreeSet<i64> = (1..=i64::try_from(seqs.len()).expect("nombre")).collect();
    assert_eq!(seqs, expected);
}

/// Essai 1 : même échantillon des deux côtés, avec des transactions validées dans le désordre, une annulée,
/// et des écritures simultanées pendant l'envoi.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn essai_1_meme_echantillon_malgre_des_validations_dans_le_desordre() {
    let bench = Bench::start().await;
    let exporter = bench.exporter();
    exporter.pass().await.expect("activation");
    let insert = "INSERT INTO rmm.audit_log (organization_id, actor_kind, actor_id, action, outcome) \
                  VALUES ($1, 'system', 'system:test', $2, 'success')";

    // La plus ancienne entrée se valide en dernier ; une autre est annulée et laisse un `id` vide.
    let mut late = bench.pool.begin().await.expect("transaction");
    let mut cancelled = bench.pool.begin().await.expect("transaction");
    for (tx, action) in [(&mut late, "test.late"), (&mut cancelled, "test.cancelled")] {
        sqlx::query(insert)
            .bind(bench.org.as_str())
            .bind(action)
            .execute(&mut **tx)
            .await
            .expect("entrée");
    }
    bench.record("test.early").await;
    exporter.pass().await.expect("passage");
    assert_eq!(bench.received_actions(), ["test.early"]);
    cancelled.rollback().await.expect("annulation");
    late.commit().await.expect("validation tardive");
    exporter.pass().await.expect("passage");
    assert_eq!(bench.received_actions(), ["test.early", "test.late"]);

    // Écritures simultanées, l'envoi tournant en même temps.
    let mut writers = tokio::task::JoinSet::new();
    for i in 0..8 {
        let (db, scope) = (bench.db.clone(), bench.scope.clone());
        writers.spawn(async move {
            for j in 0..10 {
                db.create_group(&scope, &format!("Groupe {i}-{j}"), ConsentMode::Prompt)
                    .await
                    .expect("groupe");
            }
        });
    }
    while !writers.is_empty() {
        exporter.pass().await.expect("passage");
        while let Some(done) = writers.try_join_next() {
            done.expect("écritures");
        }
    }
    exporter.pass().await.expect("dernier passage");

    let interface = bench.interface().await;
    assert_eq!(interface.len(), 82);
    let shown: BTreeSet<String> = interface.iter().map(|e| e.event_id.to_string()).collect();
    let received: Vec<String> = bench
        .received()
        .iter()
        .map(|m| m["event_id"].as_str().expect("identifiant").to_owned())
        .collect();
    assert_eq!(received.len(), 82, "aucun doublon");
    assert_eq!(received.into_iter().collect::<BTreeSet<_>>(), shown);
    assert_continuous(&bench.collector.messages());
    let comparison = bench.compare().await;
    assert!(comparison.is_clean(), "{comparison:?}");
    assert_eq!(comparison.repeated, 0);
    reset(&bench.pool).await;
}

/// Essai 2 : panne du collecteur. Les actions continuent, le retard se voit, rien n'est purgé avant l'envoi,
/// et la reprise est complète.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn essai_2_une_panne_du_collecteur_ne_perd_rien_et_se_voit() {
    let mut bench = Bench::start().await;
    let exporter = bench.exporter();
    exporter.pass().await.expect("activation");
    assert_eq!(metrics::AUDIT_EXPORT_OLDEST_PENDING.get(&[]), 0);

    bench.collector.stop().await;
    let failures = metrics::AUDIT_EXPORT_FAILURES.get(&["connect"]);
    bench.record_old().await;
    bench
        .db
        .create_group(&bench.scope, "Pendant la panne", ConsentMode::Prompt)
        .await
        .expect("l'action aboutit sans le collecteur");
    let shutdown = tokio_util::sync::CancellationToken::new();
    let task = tokio::spawn(bench.exporter().run(shutdown.clone()));
    tokio::time::timeout(Duration::from_secs(20), async {
        while metrics::AUDIT_EXPORT_FAILURES.get(&["connect"]) < failures + 2 {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("échecs comptés pendant la panne");
    assert_eq!(metrics::AUDIT_EXPORT_PENDING.get(&[]), 2);
    let oldest = metrics::AUDIT_EXPORT_OLDEST_PENDING.get(&[]);
    let now = OffsetDateTime::now_utc().unix_timestamp();
    assert!(
        (now - 60..=now).contains(&oldest),
        "attente comptée depuis l'écriture, pas depuis la date de l'entrée : {oldest}"
    );
    bench.purge().await;
    assert_eq!(bench.count().await, 2, "rien n'est purgé avant son envoi");

    bench.collector.restart().await;
    tokio::time::timeout(Duration::from_secs(20), async {
        while metrics::AUDIT_EXPORT_OLDEST_PENDING.get(&[]) != 0 {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("reprise");
    shutdown.cancel();
    task.await.expect("tâche");
    assert_eq!(bench.received_actions(), ["test.old", "group.create"]);
    assert_continuous(&bench.collector.messages());
    let comparison = bench.compare().await;
    assert!(comparison.is_clean(), "{comparison:?}");

    // Envoyée, l'entrée échue suit la règle ordinaire, et la comparaison l'explique.
    bench.purge().await;
    assert_eq!(bench.count().await, 1);
    let comparison = bench.compare().await;
    assert!(comparison.is_clean(), "{comparison:?}");
    assert_eq!(comparison.purged, 1);
    reset(&bench.pool).await;
}

/// Essai 2, suite : un collecteur qui a tout lu sans confirmer (arrêt brutal, coupure). Le lot repart à
/// l'identique : mêmes numéros, même contenu.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn essai_2_un_lot_non_confirme_repart_a_l_identique() {
    let bench = Bench::start().await;
    let exporter = bench.exporter();
    bench.collector.set_silent(true);
    let error = exporter.pass().await.expect_err("non confirmé");
    assert_eq!(error.stage(), "confirm", "{error}");
    bench.record("test.next").await;
    bench.collector.set_silent(false);
    exporter.pass().await.expect("reprise");
    let messages = bench.collector.messages();
    assert_eq!(messages[0], messages[1], "répétition exacte");
    assert_continuous(&messages);
    let comparison = bench.compare().await;
    assert!(comparison.is_clean(), "{comparison:?}");
    assert_eq!(comparison.repeated, 1);
    reset(&bench.pool).await;
}

/// Fin de contrat pendant une panne : les données partent à l'échéance, sauf les entrées d'audit pas encore
/// envoyées, supprimées dès leur confirmation.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn la_fin_de_contrat_attend_l_envoi_des_seules_entrees_d_audit() {
    let mut bench = Bench::start().await;
    let exporter = bench.exporter();
    exporter.pass().await.expect("activation");
    bench.record("test.sent").await;
    exporter.pass().await.expect("passage");
    bench.collector.stop().await;
    bench
        .db
        .create_group(&bench.scope, "Dernier", ConsentMode::Prompt)
        .await
        .expect("groupe");
    sqlx::query(
        "INSERT INTO rmm.organization_contracts (organization_id, ended_at, ended_by, purge_due_at) \
         VALUES ($1, now() - interval '31 days', 'usr', now() - interval '1 day')",
    )
    .bind(bench.org.as_str())
    .execute(&bench.pool)
    .await
    .expect("résiliation");
    bench.purge().await;
    let groups: i64 =
        sqlx::query_scalar("SELECT count(*) FROM rmm.machine_groups WHERE organization_id = $1")
            .bind(bench.org.as_str())
            .fetch_one(&bench.pool)
            .await
            .expect("groupes");
    assert_eq!(groups, 0, "données supprimées à l'échéance");
    assert_eq!(bench.count().await, 1, "seule l'entrée non envoyée reste");

    bench.collector.restart().await;
    exporter.pass().await.expect("reprise");
    bench.purge().await;
    assert_eq!(bench.count().await, 0, "supprimée dès son envoi confirmé");
    let comparison = bench.compare().await;
    assert!(comparison.is_clean(), "{comparison:?}");
    assert_eq!(comparison.purged, 2);
    reset(&bench.pool).await;
}

/// Essai 3 : l'administrateur de la base modifie une entrée envoyée, en supprime une autre, et une troisième
/// avant son envoi. Chaque écart est signalé.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn essai_3_une_entree_modifiee_ou_supprimee_en_base_est_signalee() {
    let bench = Bench::start().await;
    let exporter = bench.exporter();
    for action in ["test.kept", "test.modified", "test.deleted"] {
        bench.record(action).await;
    }
    exporter.pass().await.expect("passage");
    assert!(bench.compare().await.is_clean());
    let entries = bench.interface().await;
    let event = |action: &str| {
        entries
            .iter()
            .find(|e| e.action == action)
            .map(|e| e.event_id)
            .expect("entrée")
    };

    run(
        &bench.pool,
        "ALTER TABLE rmm.audit_log DISABLE TRIGGER audit_log_no_update",
    )
    .await;
    for (statement, action) in [
        (
            "UPDATE rmm.audit_log SET actor_id = 'quelqu''un d''autre' WHERE event_id = $1",
            "test.modified",
        ),
        (
            "DELETE FROM rmm.audit_log WHERE event_id = $1",
            "test.deleted",
        ),
    ] {
        sqlx::query(statement)
            .bind(event(action))
            .execute(&bench.pool)
            .await
            .expect("altération");
    }
    run(
        &bench.pool,
        "ALTER TABLE rmm.audit_log ENABLE TRIGGER audit_log_no_update",
    )
    .await;
    let comparison = bench.compare().await;
    assert_eq!(comparison.modified, [event("test.modified")]);
    assert_eq!(comparison.not_in_database, [event("test.deleted")]);
    assert!(!comparison.is_clean());
    // L'original reste lisible chez le collecteur.
    assert!(
        bench
            .received()
            .iter()
            .any(|m| m["action"] == "test.modified" && m["actor_id"] == "system:test")
    );

    // Supprimée avant son envoi : son numéro part quand même, et le dit.
    bench.record("test.vanished").await;
    run(
        &bench.pool,
        "DELETE FROM rmm.audit_log WHERE action = 'test.vanished'",
    )
    .await;
    exporter.pass().await.expect("passage");
    let messages = bench.collector.messages();
    assert_continuous(&messages);
    assert_eq!(messages.last().expect("message")["kind"], "missing");
    assert_eq!(bench.compare().await.missing.len(), 1);

    // Déclencheur de la file coupé à la main : remis au passage suivant, sans trou.
    run(
        &bench.pool,
        "ALTER TABLE rmm.audit_log DISABLE TRIGGER audit_log_export",
    )
    .await;
    bench.record("test.unseen").await;
    exporter.pass().await.expect("passage");
    assert!(bench.received_actions().contains(&"test.unseen".to_owned()));
    reset(&bench.pool).await;
}

/// Essai 4 : action réussie, refusée, faite sous l'identité d'un membre, expirée.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn essai_4_les_traces_attendues_sont_des_deux_cotes() {
    let bench = Bench::start().await;
    let hub = FakeHub::new();
    let fleet = fleet(&bench.db, &hub, 1).await;
    let exporter = bench.exporter();
    exporter.pass().await.expect("activation");

    bench
        .db
        .create_group(&bench.scope, "Siège", ConsentMode::Prompt)
        .await
        .expect("groupe");
    bench
        .db
        .record_audit(
            &bench.scope,
            AuditEvent::new("authz.denied").outcome(Outcome::Denied),
        )
        .await
        .expect("refus");
    // Même écriture que la console (`rmm-schema.ts`), dont `occurred_at` vient de sa propre horloge.
    sqlx::query(
        "INSERT INTO rmm.audit_log (organization_id, occurred_at, actor_kind, actor_id, action, \
         target_kind, target_id, outcome, source_ip, details) \
         VALUES ($1, now(), 'user', 'admin-1', 'mcp.client.revoke', 'user', 'usr-2', 'success', \
         '203.0.113.7'::inet, $2)",
    )
    .bind(bench.org.as_str())
    .bind(sqlx::types::Json(json!({ "impersonatedUserId": "usr-2" })))
    .execute(&bench.pool)
    .await
    .expect("entrée de la console");
    let request = bench
        .db
        .create_ai_action_request(
            &fleet.scope,
            NewAiActionRequest {
                client_id: "client-de-test".into(),
                reason: "Redémarrer le service".into(),
                shell: Shell::PowerShell,
                context: ExecContext::System,
                timeout_secs: 60,
                script_id: None,
                script_body: "Restart-Service Spooler".into(),
                parameters: Vec::new(),
                targets: AiActionTargets::Machines(vec![fleet.machines[0].id]),
            },
        )
        .await
        .expect("demande");
    bench
        .db
        .expire_ai_action_requests(
            &fleet.scope,
            OffsetDateTime::now_utc() + time::Duration::hours(1),
        )
        .await
        .expect("expiration");
    exporter.pass().await.expect("passage");

    let messages = bench.collector.messages();
    let find = |action: &str| {
        messages
            .iter()
            .find(|m| m["action"] == action)
            .unwrap_or_else(|| panic!("{action} absent : {messages:?}"))
    };
    assert_eq!(find("group.create")["outcome"], "success");
    assert_eq!(find("authz.denied")["outcome"], "denied");
    let represented = find("mcp.client.revoke");
    assert_eq!(represented["actor_id"], "admin-1");
    assert_eq!(represented["on_behalf_of"], "usr-2");
    assert_eq!(represented["source_ip"], "203.0.113.7");
    assert!(represented["recorded_at"].is_string());
    for action in ["ai_action.proposed", "ai_action.expired"] {
        assert_eq!(find(action)["correlation_id"], request.id.to_string());
    }
    let comparison = bench.compare().await;
    assert!(comparison.is_clean(), "{comparison:?}");
    // Un refus se distingue dès l'en-tête syslog (gravité « avertissement »).
    let text = bench.collector.text();
    let refused = text.lines().find(|l| l.contains("authz.denied"));
    assert!(refused.is_some_and(|l| l.starts_with("<108>1 ")));
    reset(&bench.pool).await;
}

/// Essai 5 : aucun secret témoin chez le collecteur. Témoins : valeur d'un paramètre secret, jeton
/// d'enrôlement, clé privée de l'envoi, URL de la base.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn essai_5_aucun_secret_temoin_n_arrive_chez_le_collecteur() {
    const WITNESS: &str = "temoin-secret-9f3b1c";
    let bench = Bench::start().await;
    let exporter = bench.exporter();
    exporter.pass().await.expect("activation");
    let hub = FakeHub::new();
    let fleet = fleet(&bench.db, &hub, 1).await;
    let (_, token) = bench
        .db
        .create_enrollment_token(
            &fleet.scope,
            rmm_server_core::repo::enrollment::NewEnrollmentToken {
                group_id: fleet.group.id,
                label: "jeton".into(),
                valid_for: time::Duration::hours(1),
                max_uses: 1,
            },
        )
        .await
        .expect("jeton");
    bench
        .db
        .create_command_job(
            &fleet.scope,
            NewCommandJob {
                shell: Shell::PowerShell,
                context: ExecContext::System,
                script: "Set-Wifi $env:WIFI_KEY".into(),
                parameters: vec![ParameterInput {
                    name: "WIFI_KEY".into(),
                    value: rmm_protocol::command::ParameterValue::new(WITNESS),
                    secret: true,
                }],
                script_id: None,
                timeout_secs: 60,
                max_output_bytes: 1024,
                machines: vec![fleet.machines[0].id],
            },
        )
        .await
        .expect("ordre");
    exporter.pass().await.expect("passage");

    let text = bench.collector.text();
    assert!(text.contains("command.run"), "l'ordre est bien envoyé");
    assert!(text.contains("WIFI_KEY"), "avec le nom du paramètre");
    let key = std::fs::read_to_string(bench.pki.file("client.key")).expect("clé");
    let key = key.lines().nth(1).expect("corps de la clé");
    let url = std::env::var("DATABASE_URL").expect("DATABASE_URL");
    for (name, secret) in [
        ("paramètre secret", WITNESS),
        ("jeton d'enrôlement", token.expose()),
        ("clé de l'envoi", key),
        ("URL de la base", url.as_str()),
    ] {
        assert!(!text.contains(secret), "{name} chez le collecteur");
    }
    reset(&bench.pool).await;
}

/// Désactivé (défaut) : rien n'entre en file, rien ne part, et la purge ne retient rien. À la réactivation,
/// les entrées écrites entre-temps partent, une seule fois.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn desactive_rien_ne_change_et_la_reprise_couvre_l_interruption() {
    let bench = Bench::start().await;
    let off = AuditExporter::new(bench.db.clone(), None).expect("désactivé");
    assert_eq!(off.pass().await.expect("rien à faire"), 0);
    bench.record("test.before").await;
    bench.record_old().await;
    assert_eq!(
        bench.db.audit_export_backlog().await.expect("file").pending,
        0
    );
    bench.purge().await;
    assert_eq!(bench.count().await, 1, "purge ordinaire");
    assert_eq!(bench.collector.connections(), 0);

    let exporter = bench.exporter();
    exporter.pass().await.expect("activation");
    assert_eq!(
        bench.received_actions(),
        ["test.before"],
        "antérieure à l'activation"
    );
    off.pass().await.expect("désactivation");
    bench.record("test.meanwhile").await;
    let connections = bench.collector.connections();
    off.pass().await.expect("toujours désactivé");
    assert_eq!(bench.collector.connections(), connections);
    exporter.pass().await.expect("réactivation");
    assert_eq!(bench.received_actions(), ["test.before", "test.meanwhile"]);
    let messages = bench.collector.messages();
    assert_continuous(&messages);
    for action in ["enabled", "disabled"] {
        let action = format!("instance.audit_export.{action}");
        assert!(
            messages.iter().any(|m| m["action"] == action.as_str()),
            "{action}"
        );
    }
    let comparison = bench.compare().await;
    assert!(comparison.is_clean(), "{comparison:?}");
    assert_eq!(comparison.repeated, 0);
    reset(&bench.pool).await;
}

/// Base restaurée : une nouvelle suite de numéros s'ouvre, le collecteur apprend où l'ancienne s'arrête.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_base_restauree_ouvre_une_nouvelle_suite() {
    let bench = Bench::start().await;
    let exporter = bench.exporter();
    bench.record("test.before").await;
    exporter.pass().await.expect("passage");
    let before = bench.collector.messages();
    exporter.pass().await.expect("même base : même suite");
    assert_eq!(bench.collector.messages().len(), before.len());

    run(
        &bench.pool,
        "UPDATE rmm.audit_export_state SET origin = 'une autre base'",
    )
    .await;
    bench.record("test.after").await;
    exporter.pass().await.expect("passage");
    let after = &bench.collector.messages()[before.len()..];
    assert_continuous(after);
    assert_ne!(after[0]["stream"], before[0]["stream"]);
    let opened = after
        .iter()
        .find(|m| m["action"] == "instance.audit_export.new_stream")
        .expect("annonce");
    assert_eq!(opened["details"]["previous_stream"], before[0]["stream"]);
    assert_eq!(opened["details"]["previous_last_seq"], before.len());
    let comparison = bench.compare().await;
    assert!(comparison.is_clean(), "{comparison:?}");
    reset(&bench.pool).await;
}

/// Un collecteur dont le certificat n'est pas de l'autorité réglée ne reçoit rien.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_collecteur_d_une_autre_autorite_ne_recoit_rien() {
    let bench = Bench::start().await;
    let other = Pki::new();
    for config in [
        AuditExportConfig {
            ca_file: other.file("ca.pem"),
            ..bench.config()
        },
        AuditExportConfig {
            server_name: "autre.exemple.fr".into(),
            ..bench.config()
        },
    ] {
        let error = AuditExporter::new(bench.db.clone(), Some(config))
            .expect("réglages")
            .pass()
            .await
            .expect_err("refus");
        assert_eq!(error.stage(), "tls", "{error}");
    }
    // Sans certificat client, c'est le collecteur qui refuse : rien n'est tenu pour envoyé.
    let anonymous = AuditExportConfig {
        client: None,
        ..bench.config()
    };
    AuditExporter::new(bench.db.clone(), Some(anonymous))
        .expect("réglages")
        .pass()
        .await
        .expect_err("refus du collecteur");
    assert!(bench.collector.text().is_empty());
    assert!(bench.db.audit_export_backlog().await.expect("file").pending > 0);
    reset(&bench.pool).await;
}

/// rmm-server n'est pas superutilisateur en production (ADR 0031) : l'activation et la lecture de l'origine de
/// la base (`pg_control_system`) doivent aboutir sans ce droit.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn l_envoi_ne_demande_pas_un_role_superutilisateur() {
    let bench = Bench::start().await;
    let superuser: bool =
        sqlx::query_scalar("SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user")
            .fetch_one(&bench.pool)
            .await
            .expect("rôle");
    assert!(!superuser, "essai sans valeur avec un superutilisateur");
    bench.exporter().pass().await.expect("passage");
    let origin: Option<String> = sqlx::query_scalar("SELECT origin FROM rmm.audit_export_state")
        .fetch_one(&bench.pool)
        .await
        .expect("état");
    assert_eq!(origin.expect("origine").split(':').count(), 4);
    reset(&bench.pool).await;
}

/// Une écriture longue tient un journal : l'activation renonce vite et n'arrête aucune action.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn l_activation_renonce_plutot_que_de_bloquer_une_action() {
    let bench = Bench::start().await;
    let mut long = bench.pool.begin().await.expect("transaction");
    sqlx::query(
        "INSERT INTO rmm.audit_log (organization_id, actor_kind, actor_id, action, outcome) \
         VALUES ($1, 'system', 'system:test', 'test.long', 'success')",
    )
    .bind(bench.org.as_str())
    .execute(&mut *long)
    .await
    .expect("entrée");
    let exporter = bench.exporter();
    let started = std::time::Instant::now();
    let error = exporter.pass().await.expect_err("journal occupé");
    assert_eq!(error.stage(), "activation", "{error}");
    assert!(started.elapsed() < Duration::from_secs(5));
    long.commit().await.expect("l'action aboutit");
    exporter.pass().await.expect("activation");
    assert_eq!(bench.received_actions(), ["test.long"]);
    reset(&bench.pool).await;
}
