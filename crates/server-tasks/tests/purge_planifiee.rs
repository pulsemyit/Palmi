//! Purge de conservation **lancée par la boucle du planificateur** (issue #30) : le défaut d'origine
//! était une purge écrite, testée, que rien n'appelait. Ces tests passent donc par
//! [`Scheduler::run`], jamais par la fonction de purge elle-même.
//!
//! [`Scheduler::run`]: rmm_server_tasks::Scheduler::run

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use std::sync::Arc;

use common::*;
use rmm_server_core::Database;
use rmm_server_core::repo::retention::{PurgeMode, RETENTION_PURGE_ACTION};
use rmm_server_tasks::ManualClock;
use sqlx::PgPool;
use time::OffsetDateTime;
use tokio_util::sync::CancellationToken;

const RETENTION_DAYS: u32 = 30;

/// Entrées de test encore présentes : `(journal, âge en jours)`, triées.
async fn left(pool: &PgPool, marker: &str) -> Vec<(String, i32)> {
    sqlx::query_as(
        "SELECT 'instance', (now()::date - occurred_at::date) FROM rmm.instance_audit_log \
         WHERE actor_id = $1 \
         UNION ALL \
         SELECT 'organisation', (now()::date - occurred_at::date) FROM rmm.audit_log \
         WHERE actor_id = $1 \
         ORDER BY 1, 2",
    )
    .bind(marker)
    .fetch_all(pool)
    .await
    .expect("journaux")
}

/// Fait tourner le planificateur jusqu'au bilan de sa première purge, puis l'arrête.
async fn first_purge_of_the_loop(db: &Database, pool: &PgPool, mode: PurgeMode) {
    let last: i64 = sqlx::query_scalar("SELECT coalesce(max(id), 0) FROM rmm.instance_audit_log")
        .fetch_one(pool)
        .await
        .expect("dernière entrée");
    let target = if mode.is_dry_run() {
        "dry_run"
    } else {
        "apply"
    };
    let clock = Arc::new(ManualClock::new(OffsetDateTime::now_utc()));
    let scheduler = Arc::new(
        scheduler(db, &FakeHub::new(), &clock, config())
            .with_retention_days(RETENTION_DAYS)
            .with_retention_mode(mode),
    );
    let shutdown = CancellationToken::new();
    let task = tokio::spawn(scheduler.run(shutdown.clone()));
    let purged = tokio::time::timeout(std::time::Duration::from_secs(10), async {
        loop {
            let done: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM rmm.instance_audit_log \
                 WHERE id > $1 AND action = $2 AND target_id = $3)",
            )
            .bind(last)
            .bind(RETENTION_PURGE_ACTION)
            .bind(target)
            .fetch_one(pool)
            .await
            .expect("bilan");
            if done {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    })
    .await;
    shutdown.cancel();
    task.await.expect("arrêt du planificateur");
    assert!(
        purged.is_ok(),
        "la boucle du planificateur n'a lancé aucune purge ({target})"
    );
}

/// De part et d'autre de la limite : 31 jours part, 29 jours reste, dans le journal d'une
/// organisation comme dans celui de l'instance. En mode test, le bilan est inscrit et rien ne part.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn la_boucle_du_planificateur_purge_ce_qui_depasse_la_retention() {
    let db = database().await;
    let url = std::env::var("DATABASE_URL").expect("DATABASE_URL");
    let pool = PgPool::connect(&url).await.expect("connexion");
    let org = random_org();
    // Acteur propre au test : ses entrées se retrouvent dans les deux journaux.
    let marker = org.as_str();
    for age in ["31 days", "29 days"] {
        for statement in [
            format!(
                "INSERT INTO rmm.audit_log (organization_id, occurred_at, actor_kind, actor_id, \
                 action, outcome) \
                 VALUES ($1, now() - interval '{age}', 'system', $1, 'test.event', 'success')"
            ),
            format!(
                "INSERT INTO rmm.instance_audit_log (occurred_at, actor_kind, actor_id, action, \
                 outcome) VALUES (now() - interval '{age}', 'system', $1, 'test.event', 'success')"
            ),
        ] {
            sqlx::query(&statement)
                .bind(marker)
                .execute(&pool)
                .await
                .expect("entrée vieillie");
        }
    }
    let entry = |journal: &str, age| (journal.to_owned(), age);
    let all = [
        entry("instance", 29),
        entry("instance", 31),
        entry("organisation", 29),
        entry("organisation", 31),
    ];
    assert_eq!(left(&pool, marker).await, all);

    first_purge_of_the_loop(&db, &pool, PurgeMode::DryRun).await;
    assert_eq!(left(&pool, marker).await, all, "mode test : rien ne part");

    first_purge_of_the_loop(&db, &pool, PurgeMode::Apply).await;
    assert_eq!(
        left(&pool, marker).await,
        [entry("instance", 29), entry("organisation", 29)]
    );
}
