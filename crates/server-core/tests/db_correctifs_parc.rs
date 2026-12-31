//! Correctifs manquants de tout le parc (#450), contre une vraie base (job `rust-db`) :
//! regroupement, état des relevés, filtres, cloisonnement, et mesure sur 1 000 machines inventées.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use std::io::Write as _;
use std::time::Instant;

use common::*;
use rmm_protocol::ids::RequestId;
use rmm_protocol::package::WindowsUpdate;
use rmm_server_core::repo::fleet_updates::{FleetUpdateFilter, ScanStatus, UpdateSeverity};
use rmm_server_core::{Database, MachineId, OrgScope, PageRequest};
use time::{Duration, OffsetDateTime};

fn patch(id: &str, revision: u32, title: &str, kb: &str, severity: Option<&str>) -> WindowsUpdate {
    WindowsUpdate {
        update_id: id.into(),
        revision,
        title: title.into(),
        kb_article_ids: vec![kb.into()],
        classification: Some("Security Updates".into()),
        severity: severity.map(str::to_owned),
        size_bytes: Some(1_000),
        is_downloaded: false,
        reboot_required: false,
    }
}

async fn scanned(
    db: &Database,
    scope: &OrgScope,
    machine: MachineId,
    updates: &[WindowsUpdate],
    at: OffsetDateTime,
) {
    db.store_pending_updates(scope, machine, updates, at)
        .await
        .expect("relevé");
}

fn everything() -> FleetUpdateFilter {
    FleetUpdateFilter::default()
}

fn searching(text: &str) -> FleetUpdateFilter {
    FleetUpdateFilter {
        search: Some(text.into()),
        ..FleetUpdateFilter::default()
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_gravite_non_precisee_est_triee_apres_important() {
    let db = database().await;
    let scope = owner(&random_org());
    let g = group(&db, &scope, "Postes").await;
    let machine = enrolled_machine(&db, &scope, &g, "PC-1").await.machine.id;
    let now = OffsetDateTime::now_utc();
    let updates = [
        patch("a-modere", 1, "Modéré", "1", Some("Moderate")),
        patch("b-sans", 1, "Sans gravité", "2", None),
        patch("c-important", 1, "Important", "3", Some("Important")),
    ];
    scanned(&db, &scope, machine, &updates, now).await;
    let found = db
        .fleet_updates(&scope, &everything(), PageRequest::first(50), now)
        .await
        .expect("parc");
    let ids: Vec<&str> = found
        .page
        .items
        .iter()
        .map(|u| u.update_id.as_str())
        .collect();
    assert_eq!(ids, ["c-important", "b-sans", "a-modere"]);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_correctif_est_regroupe_par_son_identifiant_ni_par_son_kb_ni_par_son_titre() {
    let db = database().await;
    let scope = owner(&random_org());
    let g = group(&db, &scope, "Postes").await;
    let first = enrolled_machine(&db, &scope, &g, "PC-1").await.machine.id;
    let second = enrolled_machine(&db, &scope, &g, "PC-2").await.machine.id;
    let now = OffsetDateTime::now_utc();

    // Même identifiant : titre traduit et révision plus récente sur PC-2. Même KB, autre
    // identifiant (ARM64) : un autre correctif.
    let mut french = patch(
        "cumul-x64",
        201,
        "Mise à jour cumulative (x64)",
        "5048667",
        Some("Critical"),
    );
    french.reboot_required = true;
    scanned(
        &db,
        &scope,
        first,
        &[patch(
            "cumul-x64",
            200,
            "Cumulative update (x64)",
            "5048667",
            Some("Important"),
        )],
        now,
    )
    .await;
    scanned(
        &db,
        &scope,
        second,
        &[
            french,
            patch(
                "cumul-arm64",
                200,
                "Cumulative update (ARM64)",
                "5048667",
                None,
            ),
        ],
        now,
    )
    .await;

    let found = db
        .fleet_updates(&scope, &everything(), PageRequest::first(50), now)
        .await
        .expect("parc");
    assert_eq!(found.total, 2);
    let [x64, arm64] = found.page.items.as_slice() else {
        panic!("deux correctifs attendus : {:?}", found.page.items);
    };
    assert_eq!(x64.update_id, "cumul-x64");
    assert_eq!(x64.machine_count, 2);
    assert_eq!((x64.min_revision, x64.max_revision), (200, 201));
    assert_eq!(x64.title, "Mise à jour cumulative (x64)");
    assert_eq!(x64.kb_article_ids, vec!["5048667".to_owned()]);
    assert_eq!(x64.severity, UpdateSeverity::Critical);
    assert!(x64.reboot_required);
    assert_eq!(arm64.update_id, "cumul-arm64");
    assert_eq!(arm64.machine_count, 1);
    assert_eq!(arm64.severity, UpdateSeverity::Unspecified);
    assert!(!arm64.reboot_required);

    // Recherche : par KB (avec ou sans « KB »), et par le titre de n'importe quel poste.
    for (text, total) in [
        ("KB5048667", 2),
        ("5048667", 2),
        ("kb504", 2),
        ("cumulative update (x64)", 1),
        ("arm64", 1),
        ("%", 0),
        ("absent", 0),
    ] {
        let found = db
            .fleet_updates(&scope, &searching(text), PageRequest::first(50), now)
            .await
            .expect("recherche");
        assert_eq!(found.total, total, "{text}");
    }
    // La recherche retient le correctif entier : ses deux machines restent comptées.
    let found = db
        .fleet_updates(
            &scope,
            &searching("cumulative update (x64)"),
            PageRequest::first(50),
            now,
        )
        .await
        .expect("recherche");
    assert_eq!(found.page.items[0].machine_count, 2);

    // Gravité : celle du correctif regroupé (la plus haute), pas d'une machine prise à part.
    for (severity, expected) in [
        (UpdateSeverity::Critical, vec!["cumul-x64"]),
        (UpdateSeverity::Important, vec![]),
        (UpdateSeverity::Unspecified, vec!["cumul-arm64"]),
    ] {
        let filter = FleetUpdateFilter {
            severity: Some(severity),
            ..FleetUpdateFilter::default()
        };
        let found = db
            .fleet_updates(&scope, &filter, PageRequest::first(50), now)
            .await
            .expect("gravité");
        let ids: Vec<&str> = found
            .page
            .items
            .iter()
            .map(|u| u.update_id.as_str())
            .collect();
        assert_eq!(ids, expected, "{severity:?}");
    }

    let machines = db
        .fleet_update_machines(&scope, "cumul-x64", None, PageRequest::first(1), now)
        .await
        .expect("machines");
    assert_eq!(machines.total, 2);
    assert_eq!(machines.page.next_offset, Some(1));
    assert_eq!(machines.page.items[0].hostname, "PC-1");
    assert_eq!(machines.page.items[0].pending_count, Some(1));

    let rows = db
        .export_fleet_updates(&scope, &everything(), now)
        .await
        .expect("export");
    let lines: Vec<(&str, &str)> = rows
        .iter()
        .map(|r| (r.update.update_id.as_str(), r.machine.hostname.as_str()))
        .collect();
    assert_eq!(
        lines,
        vec![
            ("cumul-x64", "PC-1"),
            ("cumul-x64", "PC-2"),
            ("cumul-arm64", "PC-2")
        ]
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_releve_absent_ancien_ou_en_echec_ne_passe_jamais_pour_a_jour() {
    let db = database().await;
    let scope = owner(&random_org());
    let g = group(&db, &scope, "Postes").await;
    let other = group(&db, &scope, "Serveurs").await;
    let now = OffsetDateTime::now_utc();
    let current = enrolled_machine(&db, &scope, &g, "A-JOUR").await.machine.id;
    let stale = enrolled_machine(&db, &scope, &g, "ANCIEN").await.machine.id;
    let failed = enrolled_machine(&db, &scope, &g, "ECHEC").await.machine.id;
    enrolled_machine(&db, &scope, &other, "JAMAIS").await;
    let disabled = enrolled_machine(&db, &scope, &g, "COUPE").await.machine.id;
    let deleted = enrolled_machine(&db, &scope, &g, "RETIRE").await.machine.id;
    let one = [patch("u1", 1, "Correctif", "1", Some("Low"))];
    scanned(&db, &scope, current, &[], now).await;
    scanned(&db, &scope, stale, &[], now - Duration::hours(73)).await;
    scanned(&db, &scope, failed, &one, now - Duration::hours(1)).await;
    scanned(&db, &scope, disabled, &one, now).await;
    scanned(&db, &scope, deleted, &one, now).await;
    let request = RequestId::new_random();
    db.reserve_manual_update_scan(&scope, failed, request, now)
        .await
        .expect("demande");
    assert!(
        db.fail_update_scan(&scope, failed, request, "timeout", now)
            .await
            .expect("échec")
    );
    db.set_machine_disabled(&scope, disabled, true)
        .await
        .expect("désactivation");
    db.delete_machine(&scope, deleted).await.expect("retrait");

    let summary = db
        .fleet_scan_summary(&scope, None, now)
        .await
        .expect("fraîcheur");
    assert_eq!(
        (
            summary.machines,
            summary.never,
            summary.failed,
            summary.stale
        ),
        (4, 1, 1, 1)
    );

    // « Sans relevé récent » : les mêmes que le bandeau, sans l'appareil relevé récemment.
    let filter = FleetUpdateFilter {
        outdated: true,
        ..FleetUpdateFilter::default()
    };
    let outdated = db
        .fleet_machines(&scope, &filter, PageRequest::first(50), now)
        .await
        .expect("sans relevé récent");
    assert_eq!(outdated.total, 3);
    assert!(
        outdated
            .page
            .items
            .iter()
            .all(|m| m.scan_status != ScanStatus::Current)
    );

    let list = db
        .fleet_machines(&scope, &everything(), PageRequest::first(50), now)
        .await
        .expect("appareils");
    let seen: Vec<(&str, ScanStatus, Option<u64>)> = list
        .page
        .items
        .iter()
        .map(|m| (m.hostname.as_str(), m.scan_status, m.pending_count))
        .collect();
    // Relevés à refaire d'abord ; « jamais relevé » n'a pas de nombre, pas « zéro ».
    assert_eq!(
        seen,
        vec![
            ("ECHEC", ScanStatus::Failed, Some(1)),
            ("ANCIEN", ScanStatus::Stale, Some(0)),
            ("JAMAIS", ScanStatus::Never, None),
            ("A-JOUR", ScanStatus::Current, Some(0)),
        ]
    );
    assert_eq!(
        list.page.items[0]
            .last_failure
            .as_ref()
            .map(|f| f.1.as_str()),
        Some("timeout")
    );

    // Avec un filtre de correctif : une machine à jour sans correspondance sort, une machine dont
    // on ne sait rien reste.
    let filtered = db
        .fleet_machines(&scope, &searching("absent"), PageRequest::first(50), now)
        .await
        .expect("filtrée");
    assert_eq!(filtered.total, 3);
    assert!(
        filtered
            .page
            .items
            .iter()
            .all(|m| m.scan_status != ScanStatus::Current)
    );

    // Filtre de groupe, sur les trois lectures.
    let in_other = FleetUpdateFilter {
        group_id: Some(other.id),
        ..FleetUpdateFilter::default()
    };
    let list = db
        .fleet_machines(&scope, &in_other, PageRequest::first(50), now)
        .await
        .expect("groupe");
    assert_eq!(list.total, 1);
    assert_eq!(
        db.fleet_updates(&scope, &in_other, PageRequest::first(50), now)
            .await
            .expect("correctifs du groupe")
            .total,
        0
    );
    assert_eq!(
        db.fleet_update_machines(&scope, "u1", Some(other.id), PageRequest::first(50), now)
            .await
            .expect("machines du groupe")
            .total,
        0
    );
    // Ni la machine désactivée ni la machine retirée ne comptent.
    let found = db
        .fleet_updates(&scope, &everything(), PageRequest::first(50), now)
        .await
        .expect("correctifs");
    assert_eq!(found.page.items[0].machine_count, 1);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn c3_les_correctifs_du_parc_de_b_echappent_a_a() {
    let db = database().await;
    let (a, b) = (owner(&random_org()), owner(&random_org()));
    let group_a = group(&db, &a, "Postes").await;
    let group_b = group(&db, &b, "Postes").await;
    let now = OffsetDateTime::now_utc();
    let machine_a = enrolled_machine(&db, &a, &group_a, "PC-A").await.machine.id;
    let machine_b = enrolled_machine(&db, &b, &group_b, "PC-B").await.machine.id;
    // Le même correctif chez les deux : A ne compte que la sienne.
    let shared = patch("partage", 1, "Correctif partagé", "1", Some("Low"));
    scanned(&db, &a, machine_a, std::slice::from_ref(&shared), now).await;
    scanned(
        &db,
        &b,
        machine_b,
        &[shared, patch("secret-b", 1, "Secret de B", "2", None)],
        now,
    )
    .await;

    let page = PageRequest::first(50);
    let found = db
        .fleet_updates(&a, &everything(), page, now)
        .await
        .expect("correctifs");
    assert_eq!(found.total, 1);
    assert_eq!(found.page.items[0].machine_count, 1);
    for id in ["partage", "secret-b"] {
        let machines = db
            .fleet_update_machines(&a, id, None, page, now)
            .await
            .expect("machines");
        assert!(
            machines
                .page
                .items
                .iter()
                .all(|m| m.machine_id == machine_a),
            "{id}"
        );
    }
    let in_b = FleetUpdateFilter {
        group_id: Some(group_b.id),
        ..FleetUpdateFilter::default()
    };
    assert_eq!(
        db.fleet_updates(&a, &in_b, page, now)
            .await
            .expect("groupe de B")
            .total,
        0
    );
    assert_eq!(
        db.fleet_scan_summary(&a, None, now)
            .await
            .expect("fraîcheur")
            .machines,
        1
    );
    let machines = db
        .fleet_machines(&a, &everything(), page, now)
        .await
        .expect("appareils");
    assert_eq!(machines.total, 1);
    assert_eq!(machines.page.items[0].pending_count, Some(1));
    assert_eq!(
        db.export_fleet_updates(&a, &everything(), now)
            .await
            .expect("export")
            .len(),
        1
    );
    assert_eq!(
        db.export_fleet_machines(&a, &everything(), now)
            .await
            .expect("export")
            .len(),
        1
    );
}

/// Mesure sur un parc inventé de 1 000 machines et 30 correctifs en attente chacune (30 000 lignes,
/// 150 correctifs distincts). Les durées sont écrites dans le journal du job ; la borne est large,
/// pour ne pas rougir sur un runner chargé.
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
         os_family, agent_version, updates_scanned_at) \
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
        "INSERT INTO rmm.machine_pending_updates (machine_id, organization_id, update_id, \
         revision, title, kb_article_ids, severity, is_downloaded, reboot_required, collected_at) \
         SELECT m.id, $1, 'upd-' || k, 200, 'Mise à jour inventée ' || k, \
         ARRAY[(5000000 + k)::text], (ARRAY['Critical','Important','Moderate','Low'])[1 + k % 4], \
         false, k % 3 = 0, now() \
         FROM (SELECT id, row_number() OVER (ORDER BY hostname) AS r FROM rmm.machines \
               WHERE organization_id = $1) m, \
         LATERAL (SELECT (m.r * 7 + n) % 150 AS k FROM generate_series(1, 30) n) u",
    )
    .bind(org)
    .execute(&pool)
    .await
    .expect("correctifs");
    sqlx::query("ANALYZE rmm.machines, rmm.machine_pending_updates")
        .execute(&pool)
        .await
        .expect("statistiques");

    let now = OffsetDateTime::now_utc();
    let page = PageRequest::first(25);
    let mut report = Vec::new();

    let start = Instant::now();
    let found = db
        .fleet_updates(&scope, &everything(), page, now)
        .await
        .expect("par correctif");
    report.push(("par correctif (page et total)", start.elapsed()));
    assert_eq!(found.total, 150);

    let start = Instant::now();
    let found = db
        .fleet_updates(&scope, &searching("KB500001"), page, now)
        .await
        .expect("recherche");
    report.push(("par correctif, recherche KB", start.elapsed()));
    assert!(found.total > 0);

    let start = Instant::now();
    let machines = db
        .fleet_update_machines(&scope, "upd-7", None, page, now)
        .await
        .expect("machines d'un correctif");
    report.push(("machines d'un correctif", start.elapsed()));
    // Le correctif 7 est attendu par les machines r telles que 1 <= (7 - 7r) mod 150 <= 30.
    assert_eq!(machines.total, 197);

    let start = Instant::now();
    let machines = db
        .fleet_machines(&scope, &everything(), page, now)
        .await
        .expect("par appareil");
    report.push(("par appareil (page et total)", start.elapsed()));
    assert_eq!(machines.total, 1000);

    let start = Instant::now();
    db.fleet_scan_summary(&scope, None, now)
        .await
        .expect("fraîcheur");
    report.push(("fraîcheur des relevés", start.elapsed()));

    let start = Instant::now();
    let rows = db
        .export_fleet_updates(&scope, &everything(), now)
        .await
        .expect("export");
    report.push(("export par correctif (30 000 lignes)", start.elapsed()));
    assert_eq!(rows.len(), 30_000);

    // `writeln!` sur la sortie d'erreur, que `cargo test` ne retient pas.
    for (what, elapsed) in report {
        writeln!(
            std::io::stderr(),
            "MESURE #450, 1 000 machines, {what} : {} ms",
            elapsed.as_millis()
        )
        .expect("journal");
        assert!(elapsed.as_secs() < 5, "{what} : {elapsed:?}");
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_releve_devient_ancien_apres_trois_jours_et_un_correctif_se_lit_seul() {
    let db = database().await;
    let scope = owner(&random_org());
    let g = group(&db, &scope, "Postes").await;
    let recent = enrolled_machine(&db, &scope, &g, "PC-71H").await.machine.id;
    let old = enrolled_machine(&db, &scope, &g, "PC-73H").await.machine.id;
    let now = OffsetDateTime::now_utc();
    let one = [patch("u1", 1, "Correctif", "1", Some("Low"))];
    scanned(&db, &scope, recent, &one, now - Duration::hours(71)).await;
    scanned(&db, &scope, old, &one, now - Duration::hours(73)).await;
    let summary = db
        .fleet_scan_summary(&scope, None, now)
        .await
        .expect("fraîcheur");
    assert_eq!(summary.stale, 1);
    let update = db
        .fleet_update(&scope, "u1", None, now)
        .await
        .expect("correctif")
        .expect("présent");
    assert_eq!(
        (update.title.as_str(), update.machine_count),
        ("Correctif", 2)
    );
    assert!(
        db.fleet_update(&scope, "absent", None, now)
            .await
            .expect("correctif")
            .is_none()
    );
}
