//! Filtre « sans ce logiciel » de la liste des machines (#524), contre une vraie base (job
//! `rust-db`).

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use std::time::Instant;

use common::*;
use rmm_server_core::repo::groups::MachineGroup;
use rmm_server_core::repo::machines::MachineFilter;
use rmm_server_core::{Database, MachineId, OrgScope, PageRequest};
use sqlx::PgPool;

/// Connexion directe : les dates anciennes ne s'écrivent pas par les dépôts.
async fn raw() -> PgPool {
    let url = std::env::var("DATABASE_URL").expect("DATABASE_URL (job rust-db)");
    PgPool::connect(&url).await.expect("connexion directe")
}

/// Machine dont l'inventaire, avec ces logiciels, a `age_days` jours.
async fn device(
    db: &Database,
    pool: &PgPool,
    scope: &OrgScope,
    group: &MachineGroup,
    hostname: &str,
    software: &[(&str, &str)],
    age_days: i32,
) -> MachineId {
    let id = enrolled_machine(db, scope, group, hostname)
        .await
        .machine
        .id;
    db.store_inventory(scope, id, &inventory(hostname, software))
        .await
        .expect("inventaire");
    sqlx::query(
        "UPDATE rmm.machines SET inventory_at = now() - make_interval(days => $2) WHERE id = $1",
    )
    .bind(id.0)
    .bind(age_days)
    .execute(pool)
    .await
    .expect("âge de l'inventaire");
    id
}

/// La classe « sans » (`unknown` faux) ou « inconnu » du logiciel `name`, comme filtre de liste.
async fn class(db: &Database, scope: &OrgScope, name: &str, unknown: bool) -> MachineFilter {
    let classes = db
        .machines_without_software(scope, name)
        .await
        .expect("classes");
    MachineFilter {
        only: Some(if unknown {
            classes.unknown
        } else {
            classes.without
        }),
        ..MachineFilter::default()
    }
}

async fn names(db: &Database, scope: &OrgScope, filter: &MachineFilter) -> Vec<String> {
    let page = db
        .list_machines(scope, filter, PageRequest::first(200))
        .await
        .expect("liste");
    let count = db.count_machines(scope, filter).await.expect("compte");
    assert_eq!(count, u64::try_from(page.items.len()).expect("taille"));
    page.items.into_iter().map(|m| m.hostname).collect()
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn sans_ce_logiciel_et_inconnus() {
    let db = database().await;
    let pool = raw().await;
    let scope = owner(&random_org());
    let g = group(&db, &scope, "Postes").await;
    let other_group = group(&db, &scope, "Serveurs").await;
    let add = async |name: &str, software: &[(&str, &str)], age| {
        device(&db, &pool, &scope, &g, name, software, age).await
    };
    let zip = ("7-Zip", "24.08");

    add("equipe", &[("Antivirus Pro 12", "12.1"), zip], 0).await;
    add("equipe-casse", &[("ANTIVIRUS PRO", "11")], 2).await;
    // Ancien, mais il le listait : ni « sans », ni « inconnu ».
    add("equipe-ancien", &[("Antivirus Pro", "10")], 40).await;
    add("sans", &[zip], 0).await;
    add("sans-2-jours", &[zip], 2).await;
    add("ancien", &[zip], 4).await;
    add("vide", &[], 0).await;
    let names_5001: Vec<String> = (0..5001).map(|n| format!("Paquet {n:04}")).collect();
    let many: Vec<(&str, &str)> = names_5001.iter().map(|n| (n.as_str(), "1")).collect();
    // Au-delà de la borne, la liste enregistrée est tronquée ; juste en dessous, elle est entière.
    add("tronque", &many, 0).await;
    add("entier", &many[..4999], 0).await;
    enrolled_machine(&db, &scope, &g, "jamais").await;

    let sans = class(&db, &scope, "antivirus pro", false).await;
    let inconnus = class(&db, &scope, "antivirus pro", true).await;
    assert_eq!(
        names(&db, &scope, &sans).await,
        ["entier", "sans", "sans-2-jours"]
    );
    assert_eq!(
        names(&db, &scope, &inconnus).await,
        ["ancien", "jamais", "tronque", "vide"]
    );
    // Les caractères de motif sont pris à la lettre.
    for joker in ["%", "_", "Antivirus_Pro"] {
        assert_eq!(
            names(&db, &scope, &class(&db, &scope, joker, false).await).await,
            ["entier", "equipe", "equipe-casse", "sans", "sans-2-jours"],
            "{joker}"
        );
    }

    // Combiné avec les autres filtres, dans les deux classes.
    for filter in [&sans, &inconnus] {
        let other = MachineFilter {
            group_id: Some(other_group.id),
            ..filter.clone()
        };
        assert!(names(&db, &scope, &other).await.is_empty());
    }
    let by_name = MachineFilter {
        hostname_contains: Some("an".into()),
        ..inconnus.clone()
    };
    assert_eq!(names(&db, &scope, &by_name).await, ["ancien"]);

    // Cloisonnement : chaque organisation ne classe et ne lit que ses machines.
    let other = owner(&random_org());
    for unknown in [false, true] {
        let theirs = class(&db, &other, "antivirus pro", unknown).await;
        assert_eq!(theirs.only, Some(Vec::new()));
    }
    // Les identifiants classés chez A ne donnent rien à B.
    for filter in [&sans, &inconnus] {
        assert!(names(&db, &other, filter).await.is_empty());
    }
    let theirs = group(&db, &other, "Postes").await;
    device(&db, &pool, &other, &theirs, "b-sans", &[zip], 0).await;
    enrolled_machine(&db, &other, &theirs, "b-jamais").await;
    for (unknown, expected) in [(false, "b-sans"), (true, "b-jamais")] {
        let filter = class(&db, &other, "antivirus pro", unknown).await;
        assert_eq!(names(&db, &other, &filter).await, [expected]);
    }
    let again = class(&db, &scope, "antivirus pro", false).await;
    assert_eq!(
        names(&db, &scope, &again).await,
        ["entier", "sans", "sans-2-jours"]
    );
}

/// Mesure demandée par #524 : 5 000 appareils, 200 logiciels chacun (un million de lignes). Les
/// durées et le plan s'affichent avec `--nocapture`.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn mesure_sans_logiciel_sur_un_grand_parc() {
    let db = database().await;
    let pool = raw().await;
    let scope = owner(&random_org());
    let org = scope.org_id().as_str().to_owned();
    let g = group(&db, &scope, "Parc").await;
    // Un inventaire sur dix a plus de 3 jours, un appareil sur cent n'en a pas.
    sqlx::query(
        "INSERT INTO rmm.machines (id, organization_id, group_id, agent_id, public_key, hostname, \
             os_family, agent_version, status, inventory_at) \
         SELECT gen_random_uuid(), $1, $2, \
             decode(md5($1 || n) || md5('a' || $1 || n), 'hex'), \
             decode(md5('k' || $1 || n) || md5('l' || $1 || n), 'hex'), \
             'PC-' || lpad(n::text, 4, '0'), 'windows', '0.1.0', 'offline', \
             CASE WHEN n % 100 = 1 THEN NULL \
                  ELSE now() - make_interval(days => CASE WHEN n % 10 = 0 THEN 10 ELSE 0 END) END \
         FROM generate_series(1, 5000) n",
    )
    .bind(&org)
    .bind(g.id.0)
    .execute(&pool)
    .await
    .expect("parc");
    // La moitié du parc a l'antivirus, parmi 200 logiciels.
    sqlx::query(
        "INSERT INTO rmm.machine_software (organization_id, machine_id, name, version) \
         SELECT m.organization_id, m.id, \
             CASE WHEN s = 1 AND right(m.hostname, 1) IN ('0', '2', '4', '6', '8') \
                  THEN 'Antivirus Pro' ELSE 'Logiciel ' || md5(m.hostname || s) END, s || '.0' \
         FROM rmm.machines m, generate_series(1, 200) s \
         WHERE m.organization_id = $1 AND m.inventory_at IS NOT NULL",
    )
    .bind(&org)
    .execute(&pool)
    .await
    .expect("logiciels");
    sqlx::query("ANALYZE rmm.machines, rmm.machine_software")
        .execute(&pool)
        .await
        .expect("statistiques");

    // Sans : impairs, moins les 50 sans inventaire. Inconnus : ces 50 (les inventaires anciens,
    // multiples de 10, listent l'antivirus).
    let mut elapsed = Vec::new();
    for _ in 0..7 {
        // Ce que fait une requête de la liste : le classement, la page et les deux comptes.
        let started = Instant::now();
        let classes = db
            .machines_without_software(&scope, "antivirus pro")
            .await
            .expect("classes");
        let filter = MachineFilter {
            only: Some(classes.without),
            ..MachineFilter::default()
        };
        db.list_machines(&scope, &filter, PageRequest::first(25))
            .await
            .expect("liste");
        let count = db.count_machines(&scope, &filter).await.expect("compte");
        let filter = MachineFilter {
            only: Some(classes.unknown),
            ..MachineFilter::default()
        };
        let unknown = db.count_machines(&scope, &filter).await.expect("inconnus");
        elapsed.push(started.elapsed());
        assert_eq!((count, unknown), (2450, 50));
    }
    let first = elapsed[0];
    elapsed.sort();

    // Plan du classement, mêmes conditions que la requête du dépôt ; affiché avant le seuil.
    let plan: Vec<String> = sqlx::query_scalar(
        "EXPLAIN (ANALYZE, BUFFERS) SELECT m.id, coalesce(m.inventory_at >= now() - \
                make_interval(days => 3) AND s.total <= 4999, false) \
         FROM rmm.machines m \
         LEFT JOIN (SELECT machine_id, count(*) AS total, \
                bool_or(lower(name) LIKE lower($2) ESCAPE '\\') AS listed \
              FROM rmm.machine_software WHERE organization_id = $1 GROUP BY machine_id) s \
           ON s.machine_id = m.id \
         WHERE m.organization_id = $1 AND m.deleted_at IS NULL AND s.listed IS NOT TRUE",
    )
    .bind(&org)
    .bind("%antivirus pro%")
    .fetch_all(&pool)
    .await
    .expect("plan");
    println!("#524 : plan du classement\n{}", plan.join("\n"));
    println!(
        "#524 : 5 000 appareils, 1 000 000 de logiciels : première {first:?}, médiane {:?}, pire {:?}",
        elapsed[3], elapsed[6]
    );
    // Un million de lignes en moins pour les essais suivants, qui partagent la base.
    sqlx::query("DELETE FROM rmm.machines WHERE organization_id = $1")
        .bind(&org)
        .execute(&pool)
        .await
        .expect("nettoyage");
    assert!(elapsed[3].as_secs_f64() < 3.0, "{elapsed:?}");
}
