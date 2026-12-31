//! Catalogue des logiciels du parc (#451), contre une vraie base (job `rust-db`) : regroupement par
//! nom, une machine comptée une fois, couverture d'inventaire, et mesure sur 1 000 machines
//! inventées.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use std::io::Write as _;
use std::time::Instant;

use common::*;
use rmm_server_core::repo::fleet_software::VersionFilter;
use rmm_server_core::{Database, MachineId, OrgScope, PageRequest};
use time::{Duration, OffsetDateTime};

/// `host` : l'inventaire remplace le nom d'hôte de la machine.
async fn installed(
    db: &Database,
    scope: &OrgScope,
    machine: MachineId,
    host: &str,
    software: &[(&str, &str)],
) {
    db.store_inventory(scope, machine, &inventory(host, software))
        .await
        .expect("inventaire");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_logiciel_fait_une_ligne_et_une_machine_compte_une_seule_fois() {
    let db = database().await;
    let scope = owner(&random_org());
    let g = group(&db, &scope, "Postes").await;
    let mut ids = Vec::new();
    for name in ["PC-1", "PC-2", "PC-3", "PC-COUPE", "PC-RETIRE"] {
        ids.push(enrolled_machine(&db, &scope, &g, name).await.machine.id);
    }
    // PC-1 a deux versions, et la même ligne deux fois ; la casse du nom diffère d'un poste à
    // l'autre ; PC-3 ne remonte pas la version.
    let doubled = [("Firefox", "1.0"), ("Firefox", "2.0"), ("Firefox", "2.0")];
    installed(&db, &scope, ids[0], "PC-1", &doubled).await;
    let other = [("firefox", "2.0"), ("7-Zip", "24")];
    installed(&db, &scope, ids[1], "PC-2", &other).await;
    installed(&db, &scope, ids[2], "PC-3", &[("Firefox", "")]).await;
    for (id, host) in ids[3..].iter().zip(["PC-COUPE", "PC-RETIRE"]) {
        installed(&db, &scope, *id, host, &[("Firefox", "9.9")]).await;
    }
    db.set_machine_disabled(&scope, ids[3], true)
        .await
        .expect("désactivation");
    db.delete_machine(&scope, ids[4]).await.expect("retrait");

    let page = PageRequest::first(25);
    let catalog = db
        .software_catalog(&scope, None, page)
        .await
        .expect("catalogue");
    assert_eq!(catalog.total, 2);
    let lines: Vec<(&str, i64, i64)> = catalog
        .page
        .items
        .iter()
        .map(|s| (s.name.as_str(), s.version_count, s.machine_count))
        .collect();
    assert_eq!(lines, [("Firefox", 3, 3), ("7-Zip", 1, 1)]);

    // Partie du nom, sans distinction de casse ; les jokers sont des caractères ordinaires.
    for (text, total) in [("REFO", 1), ("-zi", 1), ("%", 0), ("_", 0), ("absent", 0)] {
        let found = db
            .software_catalog(&scope, Some(text), page)
            .await
            .expect("recherche");
        assert_eq!(found.total, total, "{text}");
    }

    let versions = db
        .software_versions(&scope, "FIREFOX", page)
        .await
        .expect("versions");
    assert_eq!(versions.total, 3);
    let lines: Vec<(Option<&str>, i64)> = versions
        .page
        .items
        .iter()
        .map(|v| (v.version.as_deref(), v.machine_count))
        .collect();
    assert_eq!(lines, [(Some("2.0"), 2), (Some("1.0"), 1), (None, 1)]);

    for (version, hosts) in [
        (VersionFilter::Any, vec!["PC-1", "PC-2", "PC-3"]),
        (VersionFilter::Exact("2.0".into()), vec!["PC-1", "PC-2"]),
        (VersionFilter::Missing, vec!["PC-3"]),
    ] {
        let found = db
            .software_machines(&scope, "firefox", &version, page)
            .await
            .expect("machines");
        assert_eq!(found.total, hosts.len() as u64, "{version:?}");
        let names: Vec<&str> = found
            .page
            .items
            .iter()
            .map(|m| m.hostname.as_str())
            .collect();
        assert_eq!(names, hosts, "{version:?}");
    }
    let all = db
        .software_machines(
            &scope,
            "Firefox",
            &VersionFilter::Any,
            PageRequest::first(1),
        )
        .await
        .expect("page");
    assert_eq!((all.total, all.page.next_offset), (3, Some(1)));
    assert_eq!(
        all.page.items[0].versions,
        [Some("1.0".into()), Some("2.0".into())]
    );
    // Un nom exact ne prend pas un fragment.
    assert_eq!(
        db.software_machines(&scope, "Fire", &VersionFilter::Any, page)
            .await
            .expect("fragment")
            .total,
        0
    );

    let rows = db
        .export_fleet_software(&scope, Some("fire"), None, &VersionFilter::Any)
        .await
        .expect("export");
    // PC-1 (1.0, 2.0), PC-2 (2.0), PC-3 (sans version) : la ligne en double ne compte qu'une fois.
    assert_eq!(rows.len(), 4);
    assert!(rows.iter().all(|r| r.machine.inventory_at.is_some()));
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_inventaire_absent_ou_de_plus_de_trois_jours_se_compte_a_part() {
    let db = database().await;
    let scope = owner(&random_org());
    let g = group(&db, &scope, "Postes").await;
    let seen = enrolled_machine(&db, &scope, &g, "VU").await.machine.id;
    enrolled_machine(&db, &scope, &g, "JAMAIS").await;
    installed(&db, &scope, seen, "VU", &[("Firefox", "1.0")]).await;
    let now = OffsetDateTime::now_utc();
    for (at, stale) in [
        (now + Duration::hours(71), 0),
        (now + Duration::hours(73), 1),
    ] {
        let coverage = db.inventory_coverage(&scope, at).await.expect("couverture");
        assert_eq!(
            (coverage.machines, coverage.never, coverage.stale),
            (2, 1, stale)
        );
        let outdated = db
            .outdated_inventory_machines(&scope, PageRequest::first(25), at)
            .await
            .expect("liste");
        assert_eq!(outdated.total, 1 + stale);
        assert_eq!(outdated.page.items[0].hostname, "JAMAIS");
        assert!(outdated.page.items[0].inventory_at.is_none());
    }
}

/// Mesure sur un parc inventé de 1 000 machines et 150 logiciels chacune (150 000 lignes, 600 noms
/// distincts). Les durées sont écrites dans le journal du job ; la borne est large, pour ne pas
/// rougir sur un runner chargé.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn mesure_sur_un_parc_de_1000_machines() {
    let db = database().await;
    let scope = owner(&random_org());
    let g = group(&db, &scope, "Parc inventé").await;
    let pool = sqlx::PgPool::connect(&std::env::var("DATABASE_URL").expect("DATABASE_URL"))
        .await
        .expect("connexion");
    let org = scope.org_id().as_str();
    sqlx::query(
        "INSERT INTO rmm.machines (id, organization_id, group_id, agent_id, public_key, hostname, \
         os_family, agent_version, inventory_at) \
         SELECT gen_random_uuid(), $1, $2, sha256(convert_to($1 || i, 'UTF8')), \
         sha256(convert_to($1 || i || 'k', 'UTF8')), 'PC-' || lpad(i::text, 4, '0'), 'windows', \
         '0.1.0', now() FROM generate_series(1, 1000) i",
    )
    .bind(org)
    .bind(g.id.0)
    .execute(&pool)
    .await
    .expect("machines");
    sqlx::query(
        "INSERT INTO rmm.machine_software (organization_id, machine_id, name, version, publisher) \
         SELECT $1, m.id, 'Logiciel inventé ' || k, (1 + m.r % 4)::text || '.0', 'Éditeur ' || k % 20 \
         FROM (SELECT id, row_number() OVER (ORDER BY hostname) AS r FROM rmm.machines \
               WHERE organization_id = $1) m, \
         LATERAL (SELECT (m.r * 7 + n) % 600 AS k FROM generate_series(1, 150) n) s",
    )
    .bind(org)
    .execute(&pool)
    .await
    .expect("logiciels");
    sqlx::query("ANALYZE rmm.machines, rmm.machine_software")
        .execute(&pool)
        .await
        .expect("statistiques");

    let now = OffsetDateTime::now_utc();
    let page = PageRequest::first(25);
    let name = "Logiciel inventé 7";
    let mut report = Vec::new();

    let start = Instant::now();
    let found = db
        .software_catalog(&scope, None, page)
        .await
        .expect("catalogue");
    report.push(("catalogue (page et total)", start.elapsed()));
    assert_eq!(found.total, 600);

    let start = Instant::now();
    let found = db
        .software_catalog(&scope, Some("inventé 1"), page)
        .await
        .expect("recherche");
    report.push((
        "catalogue, recherche sur une partie du nom",
        start.elapsed(),
    ));
    assert!(found.total > 0);

    let start = Instant::now();
    db.software_summary(&scope, name).await.expect("en-tête");
    report.push(("en-tête d'un logiciel", start.elapsed()));

    let start = Instant::now();
    let versions = db
        .software_versions(&scope, name, page)
        .await
        .expect("versions");
    report.push(("versions d'un logiciel", start.elapsed()));
    assert_eq!(versions.total, 4);

    let start = Instant::now();
    let machines = db
        .software_machines(&scope, name, &VersionFilter::Any, page)
        .await
        .expect("machines");
    report.push(("appareils d'un logiciel", start.elapsed()));
    assert!(machines.total > 0);

    let start = Instant::now();
    db.inventory_coverage(&scope, now)
        .await
        .expect("couverture");
    report.push(("couverture d'inventaire", start.elapsed()));

    let start = Instant::now();
    let rows = db
        .export_fleet_software(&scope, None, Some(name), &VersionFilter::Any)
        .await
        .expect("export");
    report.push(("export d'un logiciel", start.elapsed()));
    assert!(!rows.is_empty());

    // 150 000 lignes : au-delà de la borne, refusé et non tronqué.
    let start = Instant::now();
    let refused = db
        .export_fleet_software(&scope, None, None, &VersionFilter::Any)
        .await;
    report.push(("export de tout le catalogue (refusé)", start.elapsed()));
    assert!(refused.is_err());

    // `writeln!` sur la sortie d'erreur, que `cargo test` ne retient pas.
    for (what, elapsed) in report {
        writeln!(
            std::io::stderr(),
            "MESURE #451, 1 000 machines, {what} : {} ms",
            elapsed.as_millis()
        )
        .expect("journal");
        assert!(elapsed.as_secs() < 10, "{what} : {elapsed:?}");
    }
}
