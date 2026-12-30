//! Filtres « pas vu depuis », « disque presque plein » et « inventaire ancien ou absent » de la liste
//! des machines (#452), contre une vraie base (job `rust-db`).

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use std::time::Instant;

use common::*;
use rmm_server_core::repo::groups::MachineGroup;
use rmm_server_core::repo::machines::MachineFilter;
use rmm_server_core::{Database, MachineId, OrgScope, PageRequest};
use serde_json::{Value, json};
use sqlx::PgPool;

/// Connexion directe : les instantanés incohérents et les dates anciennes ne s'écrivent pas par les
/// dépôts.
async fn raw() -> PgPool {
    let url = std::env::var("DATABASE_URL").expect("DATABASE_URL (job rust-db)");
    PgPool::connect(&url).await.expect("connexion directe")
}

/// Machine hors ligne, vue il y a `seen_days` jours (`None` : jamais), avec l'instantané
/// `snapshot` reçu il y a `inventory_days` jours (`None` : aucun inventaire).
async fn device(
    db: &Database,
    pool: &PgPool,
    scope: &OrgScope,
    group: &MachineGroup,
    hostname: &str,
    seen_days: Option<i32>,
    inventory: Option<(i32, Value)>,
) -> MachineId {
    let id = enrolled_machine(db, scope, group, hostname)
        .await
        .machine
        .id;
    sqlx::query(
        "UPDATE rmm.machines SET status = 'offline', \
         last_seen_at = now() - make_interval(days => $2), \
         inventory_at = now() - make_interval(days => $3) WHERE id = $1",
    )
    .bind(id.0)
    .bind(seen_days)
    .bind(inventory.as_ref().map(|(days, _)| *days))
    .execute(pool)
    .await
    .expect("dates");
    if let Some((_, snapshot)) = inventory {
        sqlx::query(
            "INSERT INTO rmm.machine_inventories \
             (machine_id, organization_id, collected_at, snapshot) VALUES ($1, $2, now(), $3)",
        )
        .bind(id.0)
        .bind(scope.org_id().as_str())
        .bind(snapshot)
        .execute(pool)
        .await
        .expect("instantané");
    }
    id
}

fn disks(volumes: &[(&str, &str, i64, i64)]) -> Value {
    let disks: Vec<Value> = volumes
        .iter()
        .map(|(mount, fs, total, free)| {
            json!({ "mount_point": mount, "file_system": fs, "total_bytes": total, "free_bytes": free })
        })
        .collect();
    json!({ "disks": disks })
}

async fn names(db: &Database, scope: &OrgScope, filter: &MachineFilter) -> Vec<String> {
    let page = db
        .list_machines(scope, filter, PageRequest::first(200))
        .await
        .expect("la liste n'échoue jamais sur une donnée incohérente");
    let count = db.count_machines(scope, filter).await.expect("compte");
    assert_eq!(count, u64::try_from(page.items.len()).expect("taille"));
    page.items.into_iter().map(|m| m.hostname).collect()
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn filtres_de_nettoyage_du_parc() {
    let db = database().await;
    let pool = raw().await;
    let scope = owner(&random_org());
    let g = group(&db, &scope, "Postes").await;
    let add = async |name: &str, seen, inventory| {
        device(&db, &pool, &scope, &g, name, seen, inventory).await
    };

    add(
        "a-vu-hier",
        Some(1),
        Some((1, disks(&[("C:", "NTFS", 1000, 500)]))),
    )
    .await;
    add(
        "b-absent-40j",
        Some(40),
        Some((40, disks(&[("C:", "NTFS", 1000, 80)]))),
    )
    .await;
    add("c-jamais-vu", None, None).await;
    let online = add(
        "d-en-ligne",
        Some(100),
        Some((29, disks(&[("/", "ext4", 1000, 49)]))),
    )
    .await;
    sqlx::query("UPDATE rmm.machines SET status = 'online' WHERE id = $1")
        .bind(online.0)
        .execute(&pool)
        .await
        .expect("en ligne");
    // Exactement 10 % : pas « sous 10 % ». Un second volume plein suffit.
    add(
        "e-limite",
        Some(1),
        Some((1, disks(&[("C:", "NTFS", 1000, 100)]))),
    )
    .await;
    add(
        "f-second-volume",
        Some(1),
        Some((
            1,
            disks(&[("C:", "NTFS", 1000, 900), ("D:", "NTFS", 1000, 10)]),
        )),
    )
    .await;
    // Volumes écartés : amovible, image montée, réseau, lecture seule par nature.
    add(
        "g-ecartes",
        Some(1),
        Some((
            1,
            disks(&[
                ("/Volumes/Installeur", "hfs", 1000, 0),
                ("/media/u/cle", "vfat", 1000, 0),
                ("/run/media/u/cle", "exfat", 1000, 0),
                ("/mnt/partage", "nfs4", 1000, 0),
                ("/mnt/iso", "iso9660", 1000, 0),
            ]),
        )),
    )
    .await;
    // Données absentes ou incohérentes.
    for (name, snapshot) in [
        ("h-sans-disques", json!({})),
        ("h-disques-objet", json!({ "disks": { "total_bytes": 1 } })),
        ("h-instantane-scalaire", json!(12)),
        ("h-volume-scalaire", json!({ "disks": [1, "x", null, []] })),
        (
            "h-texte",
            json!({ "disks": [{ "mount_point": "C:", "total_bytes": "1000", "free_bytes": "0" }] }),
        ),
        ("h-taille-nulle", disks(&[("C:", "NTFS", 0, 0)])),
        ("h-libre-trop-grand", disks(&[("C:", "NTFS", 10, 11)])),
        ("h-negatif", disks(&[("C:", "NTFS", 1000, -1)])),
    ] {
        add(name, Some(1), Some((1, snapshot))).await;
    }
    // u64 maximal : au-delà de `bigint`, sans erreur.
    add(
        "i-enorme",
        Some(1),
        Some((
            1,
            json!({ "disks": [{ "mount_point": "C:", "total_bytes": u64::MAX, "free_bytes": 1 }],
                        "hardware": { "model": 12 } }),
        )),
    )
    .await;

    let all = MachineFilter::default();
    for (days, expected) in [
        (7, vec!["b-absent-40j", "c-jamais-vu"]),
        (30, vec!["b-absent-40j", "c-jamais-vu"]),
        (90, vec!["c-jamais-vu"]),
    ] {
        let filter = MachineFilter {
            not_seen_days: Some(days),
            ..all.clone()
        };
        assert_eq!(names(&db, &scope, &filter).await, expected, "{days} jours");
    }
    for (percent, expected) in [
        (
            10,
            vec!["b-absent-40j", "d-en-ligne", "f-second-volume", "i-enorme"],
        ),
        (5, vec!["d-en-ligne", "f-second-volume", "i-enorme"]),
    ] {
        let filter = MachineFilter {
            disk_free_below: Some(percent),
            ..all.clone()
        };
        assert_eq!(names(&db, &scope, &filter).await, expected, "{percent} %");
    }
    let stale = MachineFilter {
        stale_inventory: true,
        ..all.clone()
    };
    assert_eq!(
        names(&db, &scope, &stale).await,
        ["b-absent-40j", "c-jamais-vu"]
    );
    // Combinés entre eux et avec un filtre existant.
    let combined = MachineFilter {
        stale_inventory: true,
        disk_free_below: Some(10),
        hostname_contains: Some("absent".into()),
        ..all.clone()
    };
    assert_eq!(names(&db, &scope, &combined).await, ["b-absent-40j"]);

    // Résumé : le volume retenu le plus plein, sans volume pour les données inexploitables.
    let page = db
        .list_machines(&scope, &all, PageRequest::first(200))
        .await
        .expect("liste");
    let ids: Vec<MachineId> = page.items.iter().map(|m| m.id).collect();
    let summaries = db.inventory_summaries(&scope, &ids).await.expect("résumés");
    let volume = |name: &str| {
        let id = page
            .items
            .iter()
            .find(|m| m.hostname == name)
            .expect("machine")
            .id;
        summaries.get(&id).and_then(|s| s.mount_point.clone())
    };
    assert_eq!(volume("f-second-volume").as_deref(), Some("D:"));
    for name in [
        "c-jamais-vu",
        "g-ecartes",
        "h-disques-objet",
        "h-texte",
        "h-taille-nulle",
    ] {
        assert_eq!(volume(name), None, "{name}");
    }

    // Une autre organisation ne voit rien de tout cela.
    let other = owner(&random_org());
    for filter in [
        MachineFilter {
            not_seen_days: Some(7),
            ..all.clone()
        },
        MachineFilter {
            disk_free_below: Some(10),
            ..all.clone()
        },
        stale,
    ] {
        assert!(names(&db, &other, &filter).await.is_empty(), "{filter:?}");
    }
    assert!(
        db.inventory_summaries(&other, &ids)
            .await
            .expect("résumés")
            .is_empty()
    );
}

/// Mesure demandée par #452 : parc inventé de 1 000 appareils, instantanés de taille réaliste
/// (200 logiciels, 3 volumes). Les durées s'affichent avec `--nocapture`.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn mesure_des_filtres_sur_mille_appareils() {
    let db = database().await;
    let pool = raw().await;
    let scope = owner(&random_org());
    let org = scope.org_id().as_str().to_owned();
    let g = group(&db, &scope, "Parc").await;
    sqlx::query(
        "INSERT INTO rmm.machines (id, organization_id, group_id, agent_id, public_key, hostname, \
             os_family, agent_version, status, last_seen_at, inventory_at) \
         SELECT gen_random_uuid(), $1, $2, \
             decode(md5($1 || n) || md5('a' || $1 || n), 'hex'), \
             decode(md5('k' || $1 || n) || md5('l' || $1 || n), 'hex'), \
             'PC-' || lpad(n::text, 4, '0'), 'windows', '0.1.0', 'offline', \
             now() - make_interval(days => n % 100), now() - make_interval(days => n % 60) \
         FROM generate_series(1, 1000) n",
    )
    .bind(&org)
    .bind(g.id.0)
    .execute(&pool)
    .await
    .expect("parc");
    // Un appareil sur dix a un volume à 2 %.
    sqlx::query(
        "INSERT INTO rmm.machine_inventories (machine_id, organization_id, collected_at, snapshot) \
         SELECT m.id, $1, now(), jsonb_build_object( \
             'hardware', jsonb_build_object('model', 'Modèle fictif', 'serial_number', md5(m.hostname)), \
             'disks', jsonb_build_array( \
                 jsonb_build_object('mount_point', 'C:', 'file_system', 'NTFS', 'total_bytes', 500000000000, \
                     'free_bytes', CASE WHEN right(m.hostname, 1) = '0' THEN 10000000000 ELSE 200000000000 END), \
                 jsonb_build_object('mount_point', 'D:', 'total_bytes', 1000000000000, 'free_bytes', 600000000000), \
                 jsonb_build_object('mount_point', 'E:', 'total_bytes', 1000000000000, 'free_bytes', 700000000000)), \
             'software', (SELECT jsonb_agg(jsonb_build_object( \
                 'name', 'Logiciel ' || md5(m.hostname || s), 'version', s || '.0', \
                 'publisher', 'Éditeur ' || md5(s || m.hostname))) FROM generate_series(1, 200) s)) \
         FROM rmm.machines m WHERE m.organization_id = $1",
    )
    .bind(&org)
    .execute(&pool)
    .await
    .expect("inventaires");
    sqlx::query("ANALYZE rmm.machines, rmm.machine_inventories")
        .execute(&pool)
        .await
        .expect("statistiques");

    let all = MachineFilter::default();
    for (label, filter, expected) in [
        ("sans filtre", all.clone(), 1000),
        (
            "pas vu depuis 30 j",
            MachineFilter {
                not_seen_days: Some(30),
                ..all.clone()
            },
            700,
        ),
        (
            "disque sous 10 %",
            MachineFilter {
                disk_free_below: Some(10),
                ..all.clone()
            },
            100,
        ),
        (
            "inventaire ancien",
            MachineFilter {
                stale_inventory: true,
                ..all.clone()
            },
            491,
        ),
    ] {
        // Ce que fait une requête de la liste : la page, le compte et les résumés.
        let started = Instant::now();
        let page = db
            .list_machines(&scope, &filter, PageRequest::first(25))
            .await
            .expect("liste");
        let count = db.count_machines(&scope, &filter).await.expect("compte");
        let ids: Vec<MachineId> = page.items.iter().map(|m| m.id).collect();
        db.inventory_summaries(&scope, &ids).await.expect("résumés");
        let elapsed = started.elapsed();
        println!("#452 : 1 000 appareils, {label} : {count} en {elapsed:?}");
        assert_eq!(count, expected, "{label}");
        assert!(elapsed.as_secs_f64() < 2.0, "{label} : {elapsed:?}");
    }
}
