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
use rmm_server_core::audit_export::{Comparison, EXPORT_SET_ASIDE_ACTION};
use rmm_server_core::repo::ai_actions::{AiActionTargets, NewAiActionRequest};
use rmm_server_core::repo::commands::{NewCommandJob, ParameterInput};
use rmm_server_core::repo::groups::ConsentMode;
use rmm_server_core::repo::retention::{
    ORGANIZATION_DATA_PURGED_ACTION, PurgeMode, UNSENT_AUDIT_ENTRIES,
};
use rmm_server_core::{
    AuditEvent, AuditFilter, Database, InstanceAuditor, OrgId, OrgScope, Outcome, PageRequest,
    metrics,
};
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

    /// Résilie l'organisation (ce que fait la console), à effacer dans `due_in_days` jours.
    async fn end_contract(&self, due_in_days: i32) {
        sqlx::query(
            "INSERT INTO rmm.organization_contracts \
             (organization_id, ended_at, ended_by, purge_due_at) \
             VALUES ($1, now() + make_interval(days => $2 - 30), 'usr', \
             now() + make_interval(days => $2)) \
             ON CONFLICT (organization_id) DO UPDATE \
             SET ended_at = excluded.ended_at, purge_due_at = excluded.purge_due_at",
        )
        .bind(self.org.as_str())
        .bind(due_in_days)
        .execute(&self.pool)
        .await
        .expect("résiliation");
    }

    /// Détails des entrées `organization.data_purged` de l'organisation, de la plus récente à la plus ancienne,
    /// comme l'exploitant les lit.
    async fn purge_traces(&self) -> Vec<Value> {
        self.db
            .list_instance_audit(
                &InstanceAuditor::system(),
                &AuditFilter {
                    action: Some(ORGANIZATION_DATA_PURGED_ACTION.to_owned()),
                    target_id: Some(self.org.as_str().to_owned()),
                    ..AuditFilter::default()
                },
                PageRequest::first(50),
            )
            .await
            .expect("journal de l'instance")
            .items
            .into_iter()
            .map(|entry| entry.details)
            .collect()
    }

    /// Traces des entrées de l'organisation mises de côté, telles que l'exploitant les lit.
    async fn set_aside_traces(&self) -> Vec<Value> {
        self.db
            .list_instance_audit(
                &InstanceAuditor::system(),
                &AuditFilter {
                    action: Some(EXPORT_SET_ASIDE_ACTION.to_owned()),
                    ..AuditFilter::default()
                },
                PageRequest::first(50),
            )
            .await
            .expect("journal de l'instance")
            .items
            .into_iter()
            .map(|entry| entry.details)
            .filter(|details| details["organization_id"] == self.org.as_str())
            .collect()
    }

    /// Le collecteur refuse toujours `test.refused`. Passages, avec une entrée ordinaire à chaque fois, jusqu'à
    /// la mise de côté, puis un dernier qui envoie la trace.
    async fn refuse_one(&self, exporter: &AuditExporter) {
        self.collector.refuse(&["test.refused"]);
        self.record("test.refused").await;
        for pass in 1..=3 {
            assert!(self.set_aside_traces().await.is_empty(), "avant {pass}");
            self.record("test.next").await;
            exporter.pass().await.expect("les autres entrées partent");
            assert_eq!(self.received_actions().len(), pass, "sans attendre");
        }
        exporter.pass().await.expect("envoi de la trace");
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

/// Entrée que le collecteur refuse toujours (#447) : les autres partent, elle est mise de côté, signalée une
/// seule fois et gardée, redémarrage compris. Elle part dès que le collecteur l'accepte.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_entree_toujours_refusee_est_mise_de_cote_et_les_autres_partent() {
    let bench = Bench::start().await;
    let exporter = bench.exporter();
    exporter.pass().await.expect("activation");
    bench.refuse_one(&exporter).await;

    let event = bench
        .interface()
        .await
        .into_iter()
        .find(|e| e.action == "test.refused")
        .expect("gardée en base")
        .event_id
        .to_string();
    let traces = bench.set_aside_traces().await;
    assert_eq!(traces.len(), 1, "{traces:?}");
    assert_eq!(traces[0]["event_id"], event);
    assert_eq!(traces[0]["attempts"], 3);
    assert_eq!(traces[0]["stage"], "confirm");
    assert_eq!(metrics::AUDIT_EXPORT_SET_ASIDE.get(&[]), 1);
    assert_eq!(metrics::AUDIT_EXPORT_PENDING.get(&[]), 0);
    assert_eq!(metrics::AUDIT_EXPORT_OLDEST_PENDING.get(&[]), 0);
    // Le collecteur a la trace, et le numéro manquant est celui qu'elle donne.
    let messages = bench.collector.messages();
    assert!(
        messages
            .iter()
            .any(|m| m["action"] == EXPORT_SET_ASIDE_ACTION && m["details"] == traces[0])
    );
    assert!(messages.iter().all(|m| m["seq"] != traces[0]["seq"]));
    let comparison = bench.compare().await;
    assert_eq!(comparison.gaps.len(), 1, "{comparison:?}");
    assert!(comparison.not_collected.is_empty(), "{comparison:?}");
    assert_eq!(comparison.confirmed_after_file, 0);

    // Redémarrage : toujours de côté, sans seconde trace.
    let restarted = bench.exporter();
    for _ in 0..4 {
        bench.record("test.later").await;
        restarted.pass().await.expect("passage");
    }
    assert_eq!(metrics::AUDIT_EXPORT_SET_ASIDE.get(&[]), 1);
    assert_eq!(bench.set_aside_traces().await.len(), 1);

    // Collecteur corrigé, serveur redémarré : elle part avec son numéro d'origine.
    bench.collector.refuse(&[]);
    bench.exporter().pass().await.expect("reprise");
    assert_eq!(metrics::AUDIT_EXPORT_SET_ASIDE.get(&[]), 0);
    let messages = bench.collector.messages();
    assert_continuous(&messages);
    let sent = messages.last().expect("message");
    assert_eq!(sent["event_id"], event);
    assert_eq!(sent["seq"], traces[0]["seq"]);
    let comparison = bench.compare().await;
    assert!(comparison.is_clean(), "{comparison:?}");
    reset(&bench.pool).await;
}

/// Plusieurs entrées refusées à la suite ne cachent pas celles d'après.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn des_entrees_refusees_a_la_suite_n_arretent_pas_l_envoi() {
    let bench = Bench::start().await;
    let exporter = bench.exporter();
    exporter.pass().await.expect("activation");
    bench.collector.refuse(&["test.refused"]);
    for _ in 0..8 {
        bench.record("test.refused").await;
    }
    bench.record("test.next").await;
    for _ in 0..4 {
        if let Err(error) = exporter.pass().await {
            assert_eq!(error.stage(), "confirm", "{error}");
        }
    }
    assert_eq!(bench.received_actions(), ["test.next"]);
    reset(&bench.pool).await;
}

/// Le collecteur refuse aussi la trace de mise de côté : elle est mise de côté sans en créer une autre, même
/// après un redémarrage, et n'arrête pas les autres entrées.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_trace_de_mise_de_cote_refusee_n_en_cree_pas_une_autre() {
    let bench = Bench::start().await;
    let traces = || async {
        let count: i64 =
            sqlx::query_scalar("SELECT count(*) FROM rmm.instance_audit_log WHERE action = $1")
                .bind(EXPORT_SET_ASIDE_ACTION)
                .fetch_one(&bench.pool)
                .await
                .expect("compte");
        count
    };
    let before = traces().await;
    let mut exporter = bench.exporter();
    exporter.pass().await.expect("activation");
    bench
        .collector
        .refuse(&["test.refused", EXPORT_SET_ASIDE_ACTION]);
    bench.record("test.refused").await;
    for pass in 1..=24 {
        if pass == 13 {
            assert_eq!(metrics::AUDIT_EXPORT_SET_ASIDE.get(&[]), 2);
            exporter = bench.exporter();
        }
        bench.record("test.next").await;
        exporter.pass().await.expect("les autres entrées partent");
        assert_eq!(bench.received_actions().len(), pass, "sans attendre");
    }
    assert_eq!(traces().await - before, 1, "une seule trace");
    assert_eq!(metrics::AUDIT_EXPORT_SET_ASIDE.get(&[]), 2);
    assert_eq!(metrics::AUDIT_EXPORT_PENDING.get(&[]), 0);

    bench.collector.refuse(&[]);
    bench.exporter().pass().await.expect("reprise");
    assert_continuous(&bench.collector.messages());
    let comparison = bench.compare().await;
    assert!(comparison.is_clean(), "{comparison:?}");
    reset(&bench.pool).await;
}

/// Une panne ne fait jamais mettre de côté une entrée valide : collecteur muet, puis collecteur qui tombe
/// après avoir confirmé une connexion, à chaque passage.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_panne_ne_met_aucune_entree_de_cote() {
    let bench = Bench::start().await;
    let exporter = bench.exporter();
    exporter.pass().await.expect("activation");
    for confirmations in [0, 1] {
        for _ in 0..8 {
            bench.collector.confirm_only(Some(confirmations));
            bench.record("test.during").await;
            bench.record("test.during").await;
            if let Err(error) = exporter.pass().await {
                assert_eq!(error.stage(), "confirm", "{error}");
            }
            assert_eq!(metrics::AUDIT_EXPORT_SET_ASIDE.get(&[]), 0);
        }
    }
    assert!(bench.set_aside_traces().await.is_empty());
    bench.collector.confirm_only(None);
    for _ in 0..2 {
        exporter.pass().await.expect("reprise");
    }
    assert_eq!(metrics::AUDIT_EXPORT_PENDING.get(&[]), 0);
    assert_continuous(&bench.collector.messages());
    let comparison = bench.compare().await;
    assert!(comparison.is_clean(), "{comparison:?}");
    assert!(bench.set_aside_traces().await.is_empty());
    reset(&bench.pool).await;
}

/// Longue panne où le collecteur est joint mais ne confirme rien (il refuse notre certificat, par exemple) : à
/// son retour, tout part aussitôt, par lots.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn apres_une_longue_panne_sans_confirmation_la_reprise_est_immediate() {
    let bench = Bench::start().await;
    let exporter = bench.exporter();
    exporter.pass().await.expect("activation");
    bench.collector.set_silent(true);
    for _ in 0..70 {
        bench.record("test.during").await;
    }
    for _ in 0..12 {
        exporter.pass().await.expect_err("rien n'est confirmé");
    }
    bench.collector.set_silent(false);
    let connections = bench.collector.connections();
    for _ in 0..2 {
        exporter.pass().await.expect("reprise");
    }
    assert_eq!(metrics::AUDIT_EXPORT_PENDING.get(&[]), 0);
    assert!(
        bench.collector.connections() - connections < 10,
        "par lots, pas une par une"
    );
    assert!(bench.set_aside_traces().await.is_empty());
    let comparison = bench.compare().await;
    assert!(comparison.is_clean(), "{comparison:?}");
    reset(&bench.pool).await;
}

/// Une entrée mise de côté suit la fin de contrat : gardée jusqu'à l'échéance, puis effacée, comptée et
/// annoncée `missing`.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn la_fin_de_contrat_efface_et_compte_une_entree_mise_de_cote() {
    let bench = Bench::start().await;
    let exporter = bench.exporter();
    exporter.pass().await.expect("activation");
    bench.refuse_one(&exporter).await;
    let trace = bench.set_aside_traces().await.remove(0);

    bench.end_contract(1).await;
    bench.purge().await;
    assert_eq!(bench.count().await, 4, "rien avant l'échéance");
    bench.end_contract(-1).await;
    bench.purge().await;
    assert_eq!(bench.count().await, 0);
    assert_eq!(
        json!(bench.purge_traces().await),
        json!([{ "counts": { "audit_log": 4 }, UNSENT_AUDIT_ENTRIES: 1 }])
    );

    exporter.pass().await.expect("passage");
    assert_eq!(metrics::AUDIT_EXPORT_SET_ASIDE.get(&[]), 0);
    let messages = bench.collector.messages();
    assert_continuous(&messages);
    let missing = messages
        .iter()
        .find(|m| m["seq"] == trace["seq"])
        .expect("numéro annoncé");
    assert_eq!(missing["kind"], "missing");
    assert_eq!(missing["event_id"], trace["event_id"]);
    reset(&bench.pool).await;
}

/// Fin de contrat pendant une panne. Avant l'échéance, tout attend. À l'échéance, tout part, et le nombre
/// d'entrées jamais envoyées reste, une seule fois. Une organisation active n'est pas touchée.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn la_fin_de_contrat_efface_les_entrees_non_envoyees_et_garde_leur_nombre() {
    let mut bench = Bench::start().await;
    let exporter = bench.exporter();
    exporter.pass().await.expect("activation");
    bench.record("test.sent").await;
    exporter.pass().await.expect("passage");
    bench.collector.stop().await;
    bench
        .db
        .create_group(&bench.scope, "Nom confidentiel", ConsentMode::Prompt)
        .await
        .expect("groupe");
    bench.record_old().await;
    let active = OrgScope::system_for(random_org(), "test");
    bench
        .db
        .record_audit(&active, AuditEvent::new("test.active"))
        .await
        .expect("entrée d'une organisation active");

    bench.end_contract(1).await;
    bench.purge().await;
    assert_eq!(bench.count().await, 3, "rien avant l'échéance");
    assert!(bench.purge_traces().await.is_empty());

    bench.end_contract(-1).await;
    let simulated = bench
        .db
        .purge_ended_organization(&bench.org, OffsetDateTime::now_utc(), PurgeMode::DryRun)
        .await
        .expect("mode test")
        .expect("échue");
    assert_eq!(simulated.unsent_audit_entries, 2);
    assert_eq!(bench.count().await, 3, "le mode test n'efface rien");
    bench.purge().await;
    assert_eq!(bench.count().await, 0, "tout part à l'échéance");
    let expected = json!([{
        "counts": { "audit_log": 3, "machine_groups": 1 },
        UNSENT_AUDIT_ENTRIES: 2,
    }]);
    assert_eq!(json!(bench.purge_traces().await), expected);
    bench.purge().await;
    assert_eq!(
        json!(bench.purge_traces().await),
        expected,
        "tâche rejouée : ni nouvelle trace, ni double compte"
    );
    let kept: i64 =
        sqlx::query_scalar("SELECT count(*) FROM rmm.audit_log WHERE organization_id = $1")
            .bind(active.org_id().as_str())
            .fetch_one(&bench.pool)
            .await
            .expect("compte");
    assert_eq!(kept, 1, "l'organisation active garde son entrée en attente");

    // Au retour du collecteur : numéros continus, disparitions annoncées, et la trace avec son nombre.
    bench.collector.restart().await;
    exporter.pass().await.expect("reprise");
    let messages = bench.collector.messages();
    assert_continuous(&messages);
    assert!(!bench.collector.text().contains("Nom confidentiel"));
    let trace = messages
        .iter()
        .find(|m| m["action"] == ORGANIZATION_DATA_PURGED_ACTION)
        .expect("trace envoyée");
    assert_eq!(trace["details"], expected[0]);
    let comparison = bench.compare().await;
    assert_eq!(comparison.missing.len(), 2, "{comparison:?}");
    assert!(comparison.gaps.is_empty() && comparison.conflicts.is_empty());
    assert!(comparison.not_in_database.is_empty(), "{comparison:?}");
    bench.purge().await;
    assert_eq!(json!(bench.purge_traces().await), expected);
    reset(&bench.pool).await;
}

/// Collecteur revenu avant l'échéance : tout est parti, rien n'est perdu ni annoncé perdu.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn la_fin_de_contrat_n_annonce_aucune_perte_si_le_collecteur_revient_avant_l_echeance() {
    let mut bench = Bench::start().await;
    let exporter = bench.exporter();
    exporter.pass().await.expect("activation");
    bench.collector.stop().await;
    bench.record("test.during").await;
    bench.end_contract(1).await;
    bench.purge().await;
    bench.collector.restart().await;
    exporter.pass().await.expect("reprise");
    assert_eq!(bench.received_actions(), ["test.during"]);

    bench.end_contract(-1).await;
    bench.purge().await;
    assert_eq!(bench.count().await, 0);
    assert_eq!(
        json!(bench.purge_traces().await),
        json!([{ "counts": { "audit_log": 1 } }]),
        "rien à envoyer : aucun nombre d'entrées perdues"
    );
    exporter.pass().await.expect("passage");
    let comparison = bench.compare().await;
    assert!(comparison.is_clean(), "{comparison:?}");
    assert_eq!(comparison.purged, 1);
    reset(&bench.pool).await;
}

/// Envoi désactivé : la fin de contrat efface tout et n'annonce aucune perte, même s'il reste des lignes en
/// file d'une activation passée.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn la_fin_de_contrat_n_annonce_aucune_perte_quand_l_envoi_est_desactive() {
    let bench = Bench::start().await;
    bench.db.enable_audit_export().await.expect("activation");
    bench.record("test.queued").await;
    bench
        .db
        .disable_audit_export()
        .await
        .expect("désactivation");
    bench.record("test.after").await;
    bench.end_contract(-1).await;
    bench.purge().await;
    assert_eq!(bench.count().await, 0);
    assert_eq!(
        json!(bench.purge_traces().await),
        json!([{ "counts": { "audit_log": 2 } }])
    );
    reset(&bench.pool).await;
}

/// L'effacement et sa trace vont ensemble : si la trace ne peut pas s'écrire, rien n'est effacé. Ici, une entrée
/// antérieure à l'activation, pas encore versée en file, compte aussi. Puis une entrée validée pendant la
/// suppression, que celle-ci n'a pas vue, part au passage suivant avec sa propre trace.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn la_fin_de_contrat_n_efface_rien_sans_sa_trace() {
    let bench = Bench::start().await;
    bench.record("test.before_activation").await;
    bench.db.enable_audit_export().await.expect("activation");
    bench.end_contract(-1).await;

    let name = format!("refus_{}", uuid::Uuid::new_v4().simple());
    run(
        &bench.pool,
        &format!(
            "CREATE FUNCTION rmm.{name}() RETURNS trigger LANGUAGE plpgsql AS \
             $$ BEGIN RAISE EXCEPTION 'trace refusée (essai)'; END $$"
        ),
    )
    .await;
    run(
        &bench.pool,
        &format!(
            "CREATE TRIGGER {name} BEFORE INSERT ON rmm.instance_audit_log FOR EACH ROW \
             WHEN (NEW.action = 'organization.data_purged' AND NEW.target_id = '{}') \
             EXECUTE FUNCTION rmm.{name}()",
            bench.org.as_str()
        ),
    )
    .await;
    let now = OffsetDateTime::now_utc();
    let refused = bench
        .db
        .purge_ended_organization(&bench.org, now, PurgeMode::Apply)
        .await;
    run(&bench.pool, &format!("DROP FUNCTION rmm.{name}() CASCADE")).await;
    refused.expect_err("trace refusée");
    assert_eq!(bench.count().await, 1, "rien n'est effacé sans trace");

    bench.purge().await;
    assert_eq!(bench.count().await, 0);
    let first = json!({ "counts": { "audit_log": 1 }, UNSENT_AUDIT_ENTRIES: 1 });
    assert_eq!(json!(bench.purge_traces().await), json!([first]));

    bench.record_old().await;
    bench.purge().await;
    assert_eq!(bench.count().await, 0, "entrée tardive effacée");
    bench.purge().await;
    assert_eq!(
        json!(bench.purge_traces().await),
        json!([first, first]),
        "une trace par entrée tardive, sans recompter la première"
    );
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
        bench
            .db
            .audit_export_backlog(&[])
            .await
            .expect("file")
            .pending,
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
    assert!(
        bench
            .db
            .audit_export_backlog(&[])
            .await
            .expect("file")
            .pending
            > 0
    );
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
