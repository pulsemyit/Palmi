//! Migrations réversibles (E2) et rattrapage de données de 0013. Seul test de ce binaire : les binaires de test s'exécutent l'un
//! après l'autre, aucun autre test n'utilise la base pendant l'aller-retour.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use common::{database, enrolled_machine, group, owner, random_org};
use rmm_server_core::repo::packages::{NewPackage, NewPackageVersion, PackageKind};
use rmm_server_core::{Database, OrgScope, PackageVersionId};

const TABLES: [&str; 42] = [
    "agent_download_links",
    "agent_download_pages",
    "agent_releases",
    "agent_update_campaigns",
    "agent_update_targets",
    "ai_action_request",
    "audit_export_queue",
    "audit_export_ranges",
    "audit_export_state",
    "audit_log",
    "certified_agents_list",
    "certified_agents_revoked_keys",
    "command_jobs",
    "command_results",
    "deployment_events",
    "deployment_targets",
    "deployments",
    "device_usage_daily",
    "enrollment_tokens",
    "instance_audit_log",
    "instance_profile_marks",
    "ip_allowlist_entries",
    "machine_groups",
    "machine_help_requests",
    "machine_inventories",
    "machine_notes",
    "machine_pending_updates",
    "machine_software",
    "machine_tags",
    "machines",
    "maintenance_windows",
    "org_ai_access",
    "org_features",
    "org_terminal_recording",
    "organization_billing",
    "organization_contracts",
    "package_versions",
    "packages",
    "scheduled_tasks",
    "scripts",
    "terminal_recording_chunks",
    "terminal_recordings",
];

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn les_migrations_s_annulent_et_se_rejouent() {
    let db = database().await;
    assert_eq!(
        Database::embedded_migration_versions(),
        vec![
            1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 25, 26,
            27, 28, 29, 30, 31, 32, 33, 34, 36, 37, 38, 39, 40
        ]
    );
    assert_eq!(db.schema_tables().await.expect("tables"), TABLES);

    // Idempotent : rejouer au démarrage ne change rien.
    db.migrate().await.expect("migrations rejouées");

    // En premier : elle rend possibles les retours arrière qui suivent.
    reused_version_numbers_block_the_revert_of_0040(&db).await;
    store_versions_are_backfilled(&db).await;
    existing_releases_have_no_signature(&db).await;
    tags_and_notes_come_and_go_without_touching_machines(&db).await;
    a_database_in_0038_with_machines_gains_then_loses_only_0039(&db).await;

    // Retour arrière partiel, puis total.
    db.revert_migrations_to(2)
        .await
        .expect("annulation jusqu'à 2");
    let after_partial = db.schema_tables().await.expect("tables");
    assert_eq!(
        after_partial,
        [
            "enrollment_tokens",
            "machine_groups",
            "machine_inventories",
            "machine_software",
            "machines"
        ]
    );
    db.revert_migrations_to(0).await.expect("annulation totale");
    assert!(db.schema_tables().await.expect("tables").is_empty());

    // Et retour à l'état courant.
    db.migrate().await.expect("migrations réappliquées");
    assert_eq!(db.schema_tables().await.expect("tables"), TABLES);
}

/// Version winget créée sans source, comme avant le correctif X1.
async fn winget_version(
    db: &Database,
    scope: &OrgScope,
    winget_id: &str,
    install_args: &[&str],
) -> PackageVersionId {
    let package = db
        .create_package(
            scope,
            NewPackage {
                name: format!("Paquet {winget_id} {}", install_args.len()),
                description: String::new(),
            },
        )
        .await
        .expect("paquet");
    db.create_package_version(
        scope,
        package.id,
        NewPackageVersion {
            version: "1.0".into(),
            kind: PackageKind::Winget,
            install_args: install_args.iter().map(|a| (*a).to_owned()).collect(),
            success_exit_codes: Vec::new(),
            timeout_secs: None,
            winget_id: Some(winget_id.to_owned()),
            winget_version: None,
            winget_source: None,
        },
    )
    .await
    .expect("version")
    .id
}

/// 0040 : une version d'avant se retire, son numéro se réutilise ; le retour arrière s'arrête alors sans rien
/// changer, puis passe avec la requête écrite dans son fichier.
async fn reused_version_numbers_block_the_revert_of_0040(db: &Database) {
    const DOWN: &str = include_str!("../migrations/0040_numero_de_version_libere.down.sql");
    let pool = sqlx::PgPool::connect(&std::env::var("DATABASE_URL").expect("DATABASE_URL"))
        .await
        .expect("connexion");
    // La requête du mode d'emploi, telle qu'un exploitant la copie.
    let remedy: String = DOWN
        .lines()
        .filter_map(|line| line.strip_prefix("--   "))
        .collect::<Vec<_>>()
        .join("\n");
    assert!(
        remedy.starts_with("UPDATE rmm.package_versions"),
        "{remedy}"
    );
    // Les autres binaires partagent la base et ont pu réutiliser un numéro.
    sqlx::query(&remedy).execute(&pool).await.expect("ménage");
    db.revert_migrations_to(39)
        .await
        .expect("annulation de 0040 sans doublon");

    let scope = owner(&random_org());
    let old = winget_version(db, &scope, "Test.Numero", &[]).await;
    let package = db
        .get_package_version(&scope, old)
        .await
        .expect("version")
        .package_id;
    let same = || NewPackageVersion {
        version: "1.0".into(),
        kind: PackageKind::Winget,
        install_args: Vec::new(),
        success_exit_codes: Vec::new(),
        timeout_secs: None,
        winget_id: Some("Test.Numero".into()),
        winget_version: None,
        winget_source: None,
    };
    db.retire_package_version(&scope, old)
        .await
        .expect("retrait");
    db.create_package_version(&scope, package, same())
        .await
        .expect_err("avant 0040, le numéro reste pris");

    db.migrate().await.expect("0040 appliquée");
    let new = db
        .create_package_version(&scope, package, same())
        .await
        .expect("numéro libéré")
        .id;
    db.create_package_version(&scope, package, same())
        .await
        .expect_err("un numéro au dépôt reste unique");

    // Accès à part, fermé aussitôt : après un échec, sqlx garde son verrou de migration jusqu'à la fin de la
    // connexion.
    let operator = database().await;
    let refused = operator
        .revert_migrations_to(39)
        .await
        .expect_err("doublon : retour arrière refusé");
    drop(operator);
    assert!(format!("{refused:?}").contains("en double"), "{refused:?}");
    // Rien n'a changé : l'unicité de 0040 est toujours là.
    db.create_package_version(&scope, package, same())
        .await
        .expect_err("index de 0040 gardé");

    sqlx::query(&remedy).execute(&pool).await.expect("remède");
    db.revert_migrations_to(39)
        .await
        .expect("annulation de 0040 après le remède");
    for (id, expected) in [(new, "1.0".to_owned()), (old, format!("1.0 ({})", old.0))] {
        let version = db
            .get_package_version(&scope, id)
            .await
            .expect("version relue");
        assert_eq!(version.version, expected);
    }
    db.migrate().await.expect("0040 réappliquée");
}

/// 0013 : une version du Store créée sans source (avant 0013) passe en `msstore` ; un identifiant
/// `Éditeur.Produit` et une version qui précise déjà sa source dans ses arguments restent NULL.
async fn store_versions_are_backfilled(db: &Database) {
    db.revert_migrations_to(12)
        .await
        .expect("annulation de 0013");
    let scope = owner(&random_org());
    let store = winget_version(db, &scope, "9NBLGGH4NNS1", &[]).await;
    let community = winget_version(db, &scope, "7zip.7zip", &[]).await;
    let explicit = winget_version(db, &scope, "9WZDNCRFJ3TJ", &["--source", "winget"]).await;
    let short = winget_version(db, &scope, "9WZDNCRFJ3PZ", &["-s", "msstore"]).await;
    db.migrate().await.expect("0013 appliquée");

    for (id, expected) in [
        (store, Some("msstore")),
        (community, None),
        (explicit, None),
        (short, None),
    ] {
        let version = db
            .get_package_version(&scope, id)
            .await
            .expect("version relue");
        assert_eq!(
            version.winget_source.as_deref(),
            expected,
            "{:?}",
            version.winget_id
        );
    }
}

/// 0034 : une version publiée avant la colonne reste lisible, sans signature.
async fn existing_releases_have_no_signature(db: &Database) {
    db.revert_migrations_to(33)
        .await
        .expect("annulation de 0034");
    let pool = sqlx::PgPool::connect(&std::env::var("DATABASE_URL").expect("DATABASE_URL"))
        .await
        .expect("connexion");
    let id = uuid::Uuid::new_v4();
    sqlx::query(
        "INSERT INTO rmm.agent_releases (id, version, os_family, arch, file_name, sha256, \
         size_bytes, published_by) VALUES ($1, $2, 'linux', 'x86_64', 'rmm-agent', $3, 10, 'test')",
    )
    .bind(id)
    .bind(format!("0.17.0-{}", &id.simple().to_string()[..8]))
    .bind([0x34_u8; 32].as_slice())
    .execute(&pool)
    .await
    .expect("version d'avant 0034");
    db.migrate().await.expect("0034 appliquée");

    let release = db
        .get_active_agent_release(rmm_server_core::AgentReleaseId(id))
        .await
        .expect("version relue");
    assert_eq!(release.update_signature, None);
    sqlx::query("DELETE FROM rmm.agent_releases WHERE id = $1")
        .bind(id)
        .execute(&pool)
        .await
        .expect("ménage");
}

/// 0039 : annulée avec des étiquettes et une note en base, elle n'emporte qu'elles ; réappliquée, la
/// machine est là, sans étiquette ni note.
async fn tags_and_notes_come_and_go_without_touching_machines(db: &Database) {
    let scope = owner(&random_org());
    let postes = group(db, &scope, "Postes").await;
    let id = enrolled_machine(db, &scope, &postes, "PC-0039")
        .await
        .machine
        .id;
    db.change_machine_tags(&scope, &[id], &["Paie".into()], &[])
        .await
        .expect("étiquette");
    db.set_machine_note(&scope, id, "Remplacé en mars", None)
        .await
        .expect("note");
    let before = db.get_machine(&scope, id).await.expect("machine");

    db.revert_migrations_to(38)
        .await
        .expect("annulation de 0039");
    let tables = db.schema_tables().await.expect("tables");
    assert!(
        !tables
            .iter()
            .any(|t| t == "machine_tags" || t == "machine_notes")
    );
    assert_eq!(db.get_machine(&scope, id).await.expect("machine"), before);

    db.migrate().await.expect("0039 réappliquée");
    assert_eq!(db.get_machine(&scope, id).await.expect("machine"), before);
    assert!(
        db.machine_annotations(&scope, &[id])
            .await
            .expect("lecture")
            .is_empty()
    );
}

/// Base en 0038 avec un appareil et des lignes dans les tables de 0037 et 0038 : 0039 s'applique sans y
/// toucher, sert, puis s'annule seule.
async fn a_database_in_0038_with_machines_gains_then_loses_only_0039(db: &Database) {
    db.revert_migrations_to(38).await.expect("retour en 0038");
    let tables_0038 = db.schema_tables().await.expect("tables");
    let added = ["machine_notes", "machine_tags"];
    let expected: Vec<&str> = TABLES
        .into_iter()
        .filter(|table| !added.contains(table))
        .collect();
    assert_eq!(tables_0038, expected);

    let pool = sqlx::PgPool::connect(&std::env::var("DATABASE_URL").expect("DATABASE_URL"))
        .await
        .expect("connexion");
    let scope = owner(&random_org());
    let postes = group(db, &scope, "Postes").await;
    let id = enrolled_machine(db, &scope, &postes, "PC-0038")
        .await
        .machine
        .id;
    let mark = uuid::Uuid::new_v4();
    sqlx::query(
        "INSERT INTO rmm.instance_profile_marks (id, profile, revision, digest, prepared_by, closed_at) \
         VALUES ($1, 'test', 1, repeat('0', 64), 'test', now())",
    )
    .bind(mark)
    .execute(&pool)
    .await
    .expect("marque de 0037");
    let key = [0x38_u8; 32];
    sqlx::query("INSERT INTO rmm.certified_agents_revoked_keys (public_key) VALUES ($1)")
        .bind(key.as_slice())
        .execute(&pool)
        .await
        .expect("clé de 0038");
    // La ligne entière de l'appareil, et le compte des lignes de 0037 et 0038.
    let state = || async {
        let row: (serde_json::Value, i64, i64) = sqlx::query_as(
            "SELECT (SELECT to_jsonb(m) FROM rmm.machines m WHERE m.id = $1), \
             (SELECT count(*) FROM rmm.instance_profile_marks WHERE id = $2), \
             (SELECT count(*) FROM rmm.certified_agents_revoked_keys WHERE public_key = $3)",
        )
        .bind(id.0)
        .bind(mark)
        .bind(key.as_slice())
        .fetch_one(&pool)
        .await
        .expect("état");
        row
    };
    let before = state().await;
    assert_eq!((before.1, before.2), (1, 1));

    db.migrate().await.expect("0039 sur une base en 0038");
    assert_eq!(db.schema_tables().await.expect("tables"), TABLES);
    assert_eq!(state().await, before);
    db.change_machine_tags(&scope, &[id], &["Paie".into()], &[])
        .await
        .expect("étiquette");
    db.set_machine_note(&scope, id, "note", None)
        .await
        .expect("note");

    db.revert_migrations_to(38)
        .await
        .expect("annulation de 0039 seule");
    assert_eq!(db.schema_tables().await.expect("tables"), tables_0038);
    assert_eq!(state().await, before);
    let versions: Vec<i64> = sqlx::query_scalar(
        "SELECT version FROM rmm._sqlx_migrations ORDER BY version DESC LIMIT 2",
    )
    .fetch_all(&pool)
    .await
    .expect("versions");
    assert_eq!(versions, [38, 37]);

    db.migrate().await.expect("0039 réappliquée");
    sqlx::query("DELETE FROM rmm.instance_profile_marks WHERE id = $1")
        .bind(mark)
        .execute(&pool)
        .await
        .expect("ménage");
    sqlx::query("DELETE FROM rmm.certified_agents_revoked_keys WHERE public_key = $1")
        .bind(key.as_slice())
        .execute(&pool)
        .await
        .expect("ménage");
}
