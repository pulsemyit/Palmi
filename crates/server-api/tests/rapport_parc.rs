//! « Rapport du parc » (#553) : la console ne lit que des routes existantes. Cet essai rejoue, sur
//! 5 000 appareils de démonstration, les requêtes que fait la page (apps/console/app/utils/
//! fleet-report.ts), et écrit leur nombre et leur durée dans le journal (`--nocapture`).

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use std::time::Instant;

use axum::http::StatusCode;
use common::*;

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn mesure_du_rapport_sur_cinq_mille_appareils() {
    let app = app().await;
    let f = fleet(&app, "PC-00000").await;
    let org = f.scope.org_id().as_str().to_owned();
    let pool = sqlx::PgPool::connect(&std::env::var("DATABASE_URL").expect("DATABASE_URL"))
        .await
        .expect("connexion");
    // 4 999 appareils en plus de celui de l'enrôlement, inventaire et correctifs inventés.
    for statement in [
        "INSERT INTO rmm.machines (id, organization_id, group_id, agent_id, public_key, hostname, \
             os_family, os_name, os_version, agent_version, status, last_seen_at, inventory_at, \
             updates_scanned_at) \
         SELECT gen_random_uuid(), $1, $2, sha256(convert_to($1 || n, 'UTF8')), \
             sha256(convert_to($1 || n || 'k', 'UTF8')), 'PC-' || lpad(n::text, 5, '0'), 'windows', \
             'Windows 11 Pro', (ARRAY['23H2','24H2','25H2'])[1 + n % 3], '0.1.0', 'offline', \
             now() - make_interval(days => n % 100), now() - make_interval(days => n % 40), now() \
         FROM generate_series(1, 4999) n",
        "INSERT INTO rmm.machine_inventories (machine_id, organization_id, collected_at, snapshot) \
         SELECT m.id, $1, now(), jsonb_build_object('disks', jsonb_build_array(jsonb_build_object( \
             'mount_point', 'C:', 'file_system', 'NTFS', 'total_bytes', 500000000000, \
             'free_bytes', CASE WHEN right(m.hostname, 1) = '0' THEN 10000000000 ELSE 200000000000 END))) \
         FROM rmm.machines m WHERE m.organization_id = $1 AND m.group_id = $2",
        "INSERT INTO rmm.machine_software (machine_id, organization_id, name, version) \
         SELECT m.id, $1, 'Logiciel ' || s, s || '.0' FROM rmm.machines m, generate_series(1, 40) s \
         WHERE m.organization_id = $1 AND m.group_id = $2",
        "INSERT INTO rmm.machine_pending_updates (machine_id, organization_id, update_id, revision, \
             title, kb_article_ids, severity, is_downloaded, reboot_required, collected_at) \
         SELECT m.id, $1, 'upd-' || k, 200, 'Mise à jour ' || k, ARRAY[(5000000 + k)::text], \
             (ARRAY['Critical','Important','Moderate','Low'])[1 + k % 4], false, false, now() \
         FROM rmm.machines m, generate_series(1, 10) k \
         WHERE m.organization_id = $1 AND m.group_id = $2",
    ] {
        sqlx::query(statement)
            .bind(&org)
            .bind(f.group.id.0)
            .execute(&pool)
            .await
            .expect("parc de démonstration");
    }
    sqlx::query(
        "ANALYZE rmm.machines, rmm.machine_inventories, rmm.machine_software, \
         rmm.machine_pending_updates",
    )
    .execute(&pool)
    .await
    .expect("statistiques");

    let pages = |path: &str| {
        (0..25)
            .map(|page| format!("{path}?limit=200&offset={}", page * 200))
            .collect::<Vec<_>>()
    };
    let mut requests = pages("/machines");
    for os in ["windows", "linux", "macos", "android"] {
        requests.push(format!("/machines?limit=1&os={os}"));
    }
    requests.push("/machines?limit=200&not_seen_days=30".to_owned());
    requests.push("/machines?limit=200&disk_free_below=10".to_owned());
    requests.push("/machines?limit=1&stale_inventory=true".to_owned());
    for severity in ["critical", "important", "unspecified", "moderate", "low"] {
        requests.push(format!("/windows-updates?limit=1&severity={severity}"));
    }
    requests.extend(pages("/windows-updates/machines"));
    requests.push("/software/catalog?limit=20".to_owned());

    let token = app.token(&f.org, &random_user(), "viewer");
    let started = Instant::now();
    let mut slowest = (std::time::Duration::ZERO, String::new());
    for uri in &requests {
        let before = Instant::now();
        app.get(uri, &token).await.expect(StatusCode::OK);
        if before.elapsed() > slowest.0 {
            slowest = (before.elapsed(), uri.clone());
        }
    }
    println!(
        "#553 : 5 000 appareils, {} requêtes l'une après l'autre en {:?} (la plus lente : {} en {:?})",
        requests.len(),
        started.elapsed(),
        slowest.1,
        slowest.0
    );
    assert_eq!(requests.len(), 63);
}
