//! Purge de conservation contre PostgreSQL (issue #77) : une règle en échec n'arrête pas les autres, et
//! ce qui a été supprimé est toujours inscrit au journal de l'instance.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use common::*;
use rmm_server_core::repo::retention::{PurgeMode, RETENTION_PURGE_ACTION};
use rmm_server_core::{AuditFilter, InstanceAuditor, Outcome, PageRequest};
use rmm_server_tasks::Conservation;
use serde_json::json;
use time::OffsetDateTime;
use uuid::Uuid;

/// Un déclencheur empêche de supprimer l'enregistrement de terminal de cette seule organisation : la
/// PREMIÈRE règle de l'historique échoue. Avant le correctif, les règles suivantes étaient sautées et
/// le passage ne laissait aucune entrée, même après des suppressions.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_regle_en_echec_n_efface_ni_les_autres_ni_le_bilan_de_la_purge() {
    let db = database().await;
    let org = random_org();
    let url = std::env::var("DATABASE_URL").expect("DATABASE_URL");
    let pool = sqlx::PgPool::connect(&url).await.expect("connexion");
    sqlx::query(
        "INSERT INTO rmm.terminal_recordings (id, organization_id, machine_id, opened_by, \
         opened_at, shell, context, cols, rows) \
         VALUES ($1::uuid, $2, $3::uuid, 'usr', now() - interval '400 days', 'bash', 'system', 80, 24)",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(org.as_str())
    .bind(Uuid::new_v4().to_string())
    .execute(&pool)
    .await
    .expect("enregistrement ancien");
    for age in ["400 days", "10 days"] {
        sqlx::query(&format!(
            "INSERT INTO rmm.audit_log (organization_id, occurred_at, actor_kind, actor_id, action, \
             outcome) VALUES ($1, now() - interval '{age}', 'system', 'system:test', 'test.event', \
             'success')"
        ))
        .bind(org.as_str())
        .execute(&pool)
        .await
        .expect("entrée d'audit");
    }
    let name = format!("refus_{}", Uuid::new_v4().simple());
    for statement in [
        format!(
            "CREATE FUNCTION rmm.{name}() RETURNS trigger LANGUAGE plpgsql AS \
             $$ BEGIN RAISE EXCEPTION 'suppression refusée (essai)'; END $$"
        ),
        format!(
            "CREATE TRIGGER {name} BEFORE DELETE ON rmm.terminal_recordings FOR EACH ROW \
             WHEN (OLD.organization_id = '{}') EXECUTE FUNCTION rmm.{name}()",
            org.as_str()
        ),
    ] {
        sqlx::query(&statement)
            .execute(&pool)
            .await
            .expect("déclencheur");
    }

    let started = OffsetDateTime::now_utc();
    let result = Conservation {
        retention_days: 365,
        mode: PurgeMode::Apply,
        store: None,
        hub: None,
    }
    .run(&db, started)
    .await;
    sqlx::query(&format!("DROP FUNCTION rmm.{name}() CASCADE"))
        .execute(&pool)
        .await
        .expect("déclencheur retiré");
    let report = result.expect("passage");

    assert_eq!(report.errors, 1, "la seule règle en échec : {report:?}");
    assert!(report.history_count("audit_entries") >= 1, "{report:?}");
    let left: Vec<bool> = sqlx::query_scalar(
        "SELECT occurred_at > now() - interval '365 days' FROM rmm.audit_log \
         WHERE organization_id = $1",
    )
    .bind(org.as_str())
    .fetch_all(&pool)
    .await
    .expect("journal");
    assert_eq!(left, [true], "seule l'entrée récente reste");

    let entries = db
        .list_instance_audit(
            &InstanceAuditor::system(),
            &AuditFilter {
                action: Some(RETENTION_PURGE_ACTION.to_owned()),
                since: Some(started - time::Duration::seconds(5)),
                ..AuditFilter::default()
            },
            PageRequest::first(10),
        )
        .await
        .expect("journal de l'instance")
        .items;
    let entry = entries.first().expect("bilan de la purge inscrit");
    assert_eq!(entry.outcome, Outcome::Failure);
    assert_eq!(entry.details["errors"], json!(1));
    assert_eq!(entry.details["retention_days"], json!(365));
    assert_eq!(
        entry.details["history"]["audit_entries"],
        json!(report.history_count("audit_entries"))
    );

    // L'obstacle retiré, le passage suivant reprend ce qui restait.
    let next = Conservation {
        retention_days: 365,
        mode: PurgeMode::Apply,
        store: None,
        hub: None,
    }
    .run(&db, OffsetDateTime::now_utc())
    .await
    .expect("passage suivant");
    assert_eq!(next.errors, 0);
    assert!(next.history_count("terminal_recordings") >= 1);
}
