//! Export des données d'une organisation (#552, ADR 0051) : contenu, secrets absents, cloisonnement,
//! propriétaire seul, un export à la fois, abandon, trace.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use std::collections::BTreeMap;
use std::io::{Cursor, Read as _};
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::http::{Method, StatusCode};
use common::*;
use http_body_util::BodyExt as _;
use rmm_server_core::repo::organization_export::{DATASETS, Fate, ORGANIZATION_DATA};
use rmm_server_core::{OrgId, Outcome};
use serde_json::{Value, json};
use sqlx::{PgPool, Row as _};
use time::OffsetDateTime;
use uuid::Uuid;

const URI: &str = "/organization/export";
const START: &str = "organization.export_start";
const DONE: &str = "organization.export";
const CUT: &str = "organization.export_interrupted";

fn request(org: &OrgId) -> Value {
    json!({
        "organization_id": org.as_str(),
        "name": "Atelier Exemple",
        "members": [{
            "user_id": "usr1",
            "name": "Camille Exemple",
            "email": "camille@exemple.fr",
            "role": "owner",
            "two_factor_enabled": true,
            "disabled": false,
            "joined_at": "2026-01-02T03:04:05.000Z",
            "last_sign_in_at": null,
        }],
    })
}

async fn open(app: &TestApp, f: &Fleet, token: &str) -> axum::response::Response {
    app.open(Method::POST, URI, token, Some(request(&f.org)))
        .await
}

async fn pool() -> PgPool {
    let url = std::env::var("DATABASE_URL").expect("DATABASE_URL");
    PgPool::connect(&url).await.expect("connexion")
}

fn unzip(bytes: Bytes) -> BTreeMap<String, String> {
    // La console reconnaît un fichier entier à cette fin, sans commentaire (`isCompleteArchive`).
    let end = bytes.len().checked_sub(22).expect("archive trop courte");
    assert_eq!(&bytes[end..end + 4], b"PK\x05\x06", "fin de l'archive");
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).expect("archive lisible");
    (0..archive.len())
        .map(|index| {
            let mut file = archive.by_index(index).expect("entrée");
            let mut content = String::new();
            file.read_to_string(&mut content).expect("UTF-8");
            (file.name().expect("nom").into_owned(), content)
        })
        .collect()
}

/// Archive d'un export mené à son terme.
async fn exported(app: &TestApp, f: &Fleet, token: &str) -> BTreeMap<String, String> {
    let response = open(app, f, token).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["content-type"], "application/zip");
    unzip(
        response
            .into_body()
            .collect()
            .await
            .expect("corps")
            .to_bytes(),
    )
}

fn rows(files: &BTreeMap<String, String>, name: &str) -> Vec<Value> {
    let text = files.get(&format!("json/{name}.json")).expect(name);
    serde_json::from_str(text).expect("tableau JSON")
}

/// Une ligne au moins dans chaque table de l'organisation, `mark` dans les textes. Chaque colonne
/// secrète y a une valeur propre, relue ensuite dans la base.
async fn populate(f: &Fleet, mark: &str) {
    let pool = pool().await;
    let release: Uuid = Uuid::new_v4();
    let (script, package, version, window, task) = (
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
    );
    let (job, deployment, campaign, recording) = (
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
    );
    let random = "sha256(gen_random_uuid()::text::bytea)";
    let (org, machine, group) = (f.org.as_str(), f.machine.id, f.group.id);
    let sql = format!(
        "INSERT INTO rmm.machine_inventories (machine_id, organization_id, collected_at, received_at, snapshot)
           VALUES ('{machine}', '{org}', now(), now(), '{{\"os\": \"{mark} système\"}}');
         INSERT INTO rmm.machine_software (organization_id, machine_id, name, version, publisher)
           VALUES ('{org}', '{machine}', '{mark} logiciel', '1.2', 'Éditeur');
         INSERT INTO rmm.machine_pending_updates (machine_id, organization_id, update_id, revision, title,
             kb_article_ids, is_downloaded, reboot_required, collected_at)
           VALUES ('{machine}', '{org}', 'maj-1', 1, '{mark} correctif', '{{5048667}}', false, true, now());
         INSERT INTO rmm.machine_tags (machine_id, organization_id, tag_key, tag)
           VALUES ('{machine}', '{org}', 'compta', '{mark} étiquette');
         INSERT INTO rmm.machine_notes (machine_id, organization_id, note, revision, updated_by)
           VALUES ('{machine}', '{org}', '{mark} note', gen_random_uuid(), 'usr1');
         INSERT INTO rmm.machine_help_requests (id, organization_id, machine_id, origin, message)
           VALUES (gen_random_uuid(), '{org}', '{machine}', 'home', '{mark} aide');
         INSERT INTO rmm.scripts (id, organization_id, name, shell, body, created_by)
           VALUES ('{script}', '{org}', '{mark} script', 'powershell', 'Write-Output ''{mark} corps''', 'usr1');
         INSERT INTO rmm.packages (id, organization_id, name, created_by)
           VALUES ('{package}', '{org}', '{mark} paquet', 'usr1');
         INSERT INTO rmm.package_versions (id, organization_id, package_id, version, kind, timeout_secs,
             file_name, sha256, size_bytes, uploaded_at, created_by)
           VALUES ('{version}', '{org}', '{package}', '1.0', 'msi', 600, 'outil.msi', {random}, 42, now(), 'usr1');
         INSERT INTO rmm.maintenance_windows (id, organization_id, name, timezone, days_mask, start_minute,
             duration_minutes, created_by)
           VALUES ('{window}', '{org}', '{mark} fenêtre', 'Europe/Paris', 17, 1350, 120, 'usr1');
         INSERT INTO rmm.scheduled_tasks (id, organization_id, name, script_id, target_group_id, context, cron,
             timezone, catchup_minutes, timeout_secs, next_run_at, created_by)
           VALUES ('{task}', '{org}', '{mark} tâche', '{script}', '{group}', 'system', '0 3 * * *',
             'Europe/Paris', 0, 60, now(), 'usr1');
         INSERT INTO rmm.command_jobs (id, organization_id, author, shell, context, script, timeout_secs,
             max_output_bytes)
           VALUES ('{job}', '{org}', 'usr1', 'powershell', 'system', '{mark} commande', 60, 1024);
         INSERT INTO rmm.command_results (job_id, machine_id, organization_id, status, exit_code, stdout)
           VALUES ('{job}', '{machine}', '{org}', 'completed', -1, '{mark} sortie');
         INSERT INTO rmm.deployments (id, organization_id, name, kind, package_version_id, package_name,
             package_version, package_kind, package_sha256, start_at, expires_at, max_concurrency,
             max_attempts, timeout_secs, status, created_by)
           VALUES ('{deployment}', '{org}', '{mark} déploiement', 'package', '{version}', 'outil', '1.0',
             'msi', {random}, now(), now() + interval '1 day', 1, 1, 60, 'running', 'usr1');
         INSERT INTO rmm.deployment_targets (deployment_id, machine_id, organization_id, status, log_tail,
             download_token_hash, download_token_expires_at)
           VALUES ('{deployment}', '{machine}', '{org}', 'running', '{mark} journal', {random}, now());
         INSERT INTO rmm.deployment_events (organization_id, deployment_id, machine_id, occurred_at, kind, message)
           VALUES ('{org}', '{deployment}', '{machine}', now(), 'created', '{mark} suivi');
         INSERT INTO rmm.agent_releases (id, version, os_family, arch, file_name, sha256, size_bytes, published_by)
           VALUES ('{release}', '0.0.1-{release}', 'android', 'aarch64', 'agent.apk', {random}, 1, 'usr1');
         INSERT INTO rmm.agent_update_campaigns (id, organization_id, name, version, batch_size,
             failure_threshold_percent, rollback_after_secs, created_by, deadline_at)
           VALUES ('{campaign}', '{org}', '{mark} campagne', '0.0.1', 1, 10, 60, 'usr1', now() + interval '1 day');
         INSERT INTO rmm.agent_update_targets (campaign_id, machine_id, organization_id, release_id, status,
             reason, download_token_hash, download_token_expires_at)
           VALUES ('{campaign}', '{machine}', '{org}', '{release}', 'sent', '{mark} raison', {random}, now());
         INSERT INTO rmm.agent_download_links (id, organization_id, release_id, token_hash, created_by, expires_at)
           VALUES (gen_random_uuid(), '{org}', '{release}', {random}, 'usr1', now() + interval '1 day');
         INSERT INTO rmm.agent_download_pages (organization_id, slug, password_hash, updated_by)
           VALUES ('{org}', md5(random()::text), md5(random()::text) || ':' || encode({random}, 'hex')
             || encode({random}, 'hex'), 'usr1');
         INSERT INTO rmm.ai_action_request (id, organization_id, requested_by, client_id, kind, reason, shell,
             context, timeout_secs, script_body, script_sha256, machine_ids, expires_at)
           VALUES (gen_random_uuid(), '{org}', 'usr1', 'client', 'execution', '{mark} motif', 'powershell',
             'system', 60, 'exit', 'empreinte-du-script', ARRAY['{machine}'::uuid], now());
         INSERT INTO rmm.terminal_recordings (id, organization_id, machine_id, opened_by, opened_at, shell,
             context, cols, rows)
           VALUES ('{recording}', '{org}', '{machine}', '{mark} personne', now(), 'powershell', 'system', 80, 24);
         INSERT INTO rmm.terminal_recording_chunks (recording_id, seq, organization_id, data)
           VALUES ('{recording}', 0, '{org}', convert_to('{mark} contenu de terminal', 'UTF8'));
         INSERT INTO rmm.org_features (organization_id, remote_control, terminal, scripts, files, packages,
             event_logs, updated_by) VALUES ('{org}', true, true, true, true, true, true, '{mark} réglage');
         INSERT INTO rmm.org_ai_access (org_id, enabled, updated_by) VALUES ('{org}', false, '{mark} ia');
         INSERT INTO rmm.org_terminal_recording (organization_id, enabled, updated_by)
           VALUES ('{org}', true, '{mark} terminal');
         INSERT INTO rmm.ip_allowlist_entries (id, organization_id, cidr, label, created_by)
           VALUES (gen_random_uuid(), '{org}', '203.0.113.0/24', '{mark} réseau', 'usr1');
         INSERT INTO rmm.organization_billing (organization_id, status, updated_by)
           VALUES ('{org}', 'active', '{mark} facturation');
         INSERT INTO rmm.device_usage_daily (organization_id, day, devices, by_os)
           VALUES ('{org}', current_date - 1, 1, '{{\"windows\": 1}}');
         INSERT INTO rmm.audit_log (organization_id, actor_kind, actor_id, action, outcome, source_ip, details)
           VALUES ('{org}', 'user', 'usr1', 'group.update', 'success', '198.51.100.7',
             '{{\"name\": \"=HYPERLINK({mark})\"}}');"
    );
    sqlx::raw_sql(&sql)
        .execute(&pool)
        .await
        .expect("données de l'organisation");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn l_archive_contient_chaque_jeu_de_donnees_et_se_decrit() {
    let app = app().await;
    let f = fleet(&app, "PC-EXPORT").await;
    populate(&f, "témoin").await;
    let token = app.token(&f.org, "usr1", "owner");
    let files = exported(&app, &f, &token).await;

    // Chaque jeu a ses lignes, et le manifeste les compte.
    let manifest: Value = serde_json::from_str(&files["manifest.json"]).expect("manifeste");
    assert_eq!(manifest["complete"], true);
    for dataset in DATASETS {
        let name = dataset.name;
        let count = rows(&files, name).len();
        assert!(count > 0, "{name} vide");
        assert_eq!(manifest["rows"][format!("json/{name}.json")], count);
        let csv = files.get(&format!("csv/{name}.csv"));
        assert_eq!(csv.is_some(), !dataset.csv.is_empty(), "{name}");
        if let Some(csv) = csv {
            let header = format!("\u{feff}{}\r\n", dataset.csv.join(","));
            assert!(
                csv.starts_with(&header) && csv.len() > header.len(),
                "{name}"
            );
            assert_eq!(manifest["rows"][format!("csv/{name}.csv")], count);
        }
    }

    // Contenu demandé par l'issue.
    let device = &rows(&files, "devices")[0];
    assert_eq!(device["hostname"], "PC-EXPORT");
    assert_eq!(device["group_name"], "Groupe PC-EXPORT");
    assert_eq!(device["tags"], json!(["témoin étiquette"]));
    assert_eq!(device["note"], "témoin note");
    assert_eq!(
        rows(&files, "inventories")[0]["snapshot"]["os"],
        "témoin système"
    );
    assert_eq!(
        rows(&files, "scripts")[0]["body"],
        "Write-Output 'témoin corps'"
    );
    assert_eq!(
        rows(&files, "execution_results")[0]["stdout"],
        "témoin sortie"
    );
    let window = &rows(&files, "maintenance_windows")[0];
    assert_eq!(window["days"], json!(["monday", "friday"]));
    assert_eq!(window["start_time"], "22:30");
    assert_eq!(
        rows(&files, "package_versions")[0]["sha256"]
            .as_str()
            .map(str::len),
        Some(64)
    );
    let member = &rows(&files, "members")[0];
    assert_eq!(member["email"], "camille@exemple.fr");
    assert_eq!(member["joined_at"], "2026-01-02T03:04:05Z");
    let organization: Value = serde_json::from_str(&files["json/organization.json"]).expect("JSON");
    assert_eq!(organization["name"], "Atelier Exemple");
    // Dates en UTC, et formules neutralisées dans le CSV seulement.
    let entry = rows(&files, "audit_log")
        .into_iter()
        .find(|e| e["action"] == "group.update")
        .expect("entrée");
    assert!(
        entry["occurred_at"]
            .as_str()
            .expect("date")
            .ends_with("+00:00")
    );
    assert_eq!(entry["details"]["name"], "=HYPERLINK(témoin)");

    // Les deux LISEZ-MOI nomment chaque fichier, et disent où sont les enregistrements de terminal.
    for readme in ["LISEZ-MOI.txt", "README.txt"] {
        for path in files.keys().filter(|p| p.contains('/')) {
            assert!(files[readme].contains(path.as_str()), "{readme} : {path}");
        }
        assert!(files[readme].contains("terminal_recordings"));
    }
    assert!(!files["json/terminal_recordings.json"].contains("contenu de terminal"));

    // Début puis fin au journal, reliés.
    let started = traces(&app, &f, START).await;
    let done = traces(&app, &f, DONE).await;
    assert_eq!((started.len(), done.len()), (1, 1));
    assert_eq!(done[0].0, Outcome::Success);
    assert_eq!(done[0].1["export_id"], started[0].1["export_id"]);
    assert_eq!(done[0].1["export_id"], manifest["export_id"]);
    assert!(traces(&app, &f, CUT).await.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn chaque_table_d_organisation_est_classee() {
    let app = app().await;
    let scoped = app.db.organization_scoped_tables().await.expect("tables");
    let mut listed: Vec<String> = ORGANIZATION_DATA.iter().map(|(t, _)| (*t).into()).collect();
    listed.sort();
    assert_eq!(
        listed, scoped,
        "une table d'organisation n'est ni exportée ni exclue avec sa raison : classez-la dans \
         ORGANIZATION_DATA (repo/organization_export.rs)"
    );
    for (table, fate) in ORGANIZATION_DATA {
        if let Fate::Excluded(reason) = fate {
            assert!(!reason.fr.is_empty() && !reason.en.is_empty(), "{table}");
        }
    }
}

/// Empreintes de fichiers et de scripts : elles identifient un contenu, elles n'ouvrent rien.
const CHECKSUMS: [&str; 3] = ["sha256", "package_sha256", "script_sha256"];

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn aucune_colonne_secrete_n_est_dans_l_archive() {
    let app = app().await;
    let f = fleet(&app, "PC-SECRETS").await;
    populate(&f, "témoin").await;
    let pool = pool().await;
    let tables: Vec<String> = ORGANIZATION_DATA.iter().map(|(t, _)| (*t).into()).collect();
    // Toute colonne binaire, ou dont le nom annonce un secret : une colonne nouvelle est donc couverte.
    let columns = sqlx::query(
        "SELECT table_name::text, column_name::text, data_type::text FROM information_schema.columns \
         WHERE table_schema = 'rmm' AND table_name = ANY($1) AND data_type IN ('bytea', 'text') \
         AND (data_type = 'bytea' OR column_name ~ '(hash|secret|password|slug|token|private)')",
    )
    .bind(&tables)
    .fetch_all(&pool)
    .await
    .expect("colonnes");
    let mut witnesses = Vec::new();
    for row in &columns {
        let (table, column, kind): (String, String, String) = (row.get(0), row.get(1), row.get(2));
        if CHECKSUMS.contains(&column.as_str()) {
            continue;
        }
        let value = if kind == "bytea" {
            format!("encode({column}, 'hex')")
        } else {
            column.clone()
        };
        let found: Vec<String> = sqlx::query_scalar(&format!(
            "SELECT {value} FROM rmm.{table} WHERE organization_id = $1 AND {column} IS NOT NULL"
        ))
        .bind(f.org.as_str())
        .fetch_all(&pool)
        .await
        .expect("témoins");
        assert!(!found.is_empty(), "{table}.{column} : aucun témoin semé");
        witnesses.extend(found.into_iter().map(|v| (format!("{table}.{column}"), v)));
    }
    assert!(witnesses.len() >= 9, "{} témoins", witnesses.len());

    let files = exported(&app, &f, &app.token(&f.org, "usr1", "owner")).await;
    for (path, content) in &files {
        for (column, value) in &witnesses {
            // Empreinte de la clé publique : le journal nomme ainsi l'agent auteur d'une action, comme dans la
            // console. Elle n'ouvre rien, et reste absente des autres fichiers.
            if column == "machines.agent_id" && path.contains("/audit_log.") {
                continue;
            }
            assert!(!content.contains(value.as_str()), "{column} dans {path}");
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn aucune_ligne_d_une_autre_organisation() {
    let app = app().await;
    let (a, b) = (fleet(&app, "PC-ALPHA").await, fleet(&app, "PC-BRAVO").await);
    populate(&a, "alpha").await;
    populate(&b, "bravo").await;
    // Historique de A sur la machine de B (passée d'une organisation à l'autre) : l'identifiant reste,
    // le nom que B lui donne n'y est pas.
    let pool = pool().await;
    sqlx::query(
        "INSERT INTO rmm.command_results (job_id, machine_id, organization_id, status) \
         SELECT id, $2::uuid, organization_id, 'completed' FROM rmm.command_jobs \
         WHERE organization_id = $1",
    )
    .bind(a.org.as_str())
    .bind(b.machine.id.to_string())
    .execute(&pool)
    .await
    .expect("résultat");

    let files = exported(&app, &a, &app.token(&a.org, "usr1", "owner")).await;
    for (path, content) in &files {
        for foreign in ["bravo", "PC-BRAVO", b.org.as_str(), &b.group.id.to_string()] {
            assert!(!content.contains(foreign), "{foreign} dans {path}");
        }
    }
    assert!(files["json/devices.json"].contains("PC-ALPHA"));
    let moved = rows(&files, "execution_results")
        .into_iter()
        .find(|r| r["machine_id"] == b.machine.id.to_string())
        .expect("résultat gardé");
    assert_eq!(moved["hostname"], Value::Null);
    // Rien n'est inscrit chez B.
    assert!(traces(&app, &b, START).await.is_empty());

    // Membres lus pour une autre organisation : refusé avant tout.
    let crossed = app
        .post(URI, &app.token(&a.org, "usr1", "owner"), request(&b.org))
        .await;
    crossed.expect(StatusCode::CONFLICT);
    assert_eq!(crossed.code(), "organization_changed");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn proprietaire_seul_et_connexion_recente() {
    let app = app().await;
    let f = fleet(&app, "PC-DROITS").await;
    let old = OffsetDateTime::now_utc().unix_timestamp() - 16 * 60;
    let payload = |role: &str| TestApp::payload(Some(&f.org), "usr1", Some(role));
    for role in ["admin", "technician", "viewer"] {
        // Le droit passe avant la connexion récente : la console ne demande pas un code pour rien.
        let mut stale = payload(role);
        stale["auth_time"] = json!(old);
        for token in [app.token(&f.org, "usr1", role), app.sign(&stale)] {
            let refused = app.post(URI, &token, request(&f.org)).await;
            refused.expect(StatusCode::FORBIDDEN);
            assert_eq!(refused.code(), "forbidden", "{role}");
        }
    }
    let mut stale = payload("owner");
    stale["auth_time"] = json!(old);
    let refused = app.post(URI, &app.sign(&stale), request(&f.org)).await;
    refused.expect(StatusCode::FORBIDDEN);
    assert_eq!(refused.code(), "reauth_required");
    assert!(traces(&app, &f, START).await.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_demande_hors_bornes_est_refusee() {
    let app = app().await;
    let f = fleet(&app, "PC-BORNES").await;
    let token = app.token(&f.org, "usr1", "owner");
    let mut many = request(&f.org);
    many["members"] = Value::Array(vec![many["members"][0].clone(); 5_001]);
    let mut long = request(&f.org);
    long["members"][0]["name"] = json!("x".repeat(257));
    let mut unknown = request(&f.org);
    unknown["members"][0]["password"] = json!("x");
    for (body, status) in [
        (many, StatusCode::BAD_REQUEST),
        (long, StatusCode::BAD_REQUEST),
        (unknown, StatusCode::UNPROCESSABLE_ENTITY),
    ] {
        app.post(URI, &token, body).await.expect(status);
    }
}

/// Assez de lignes peu compressibles pour que l'envoi ne tienne pas dans les tampons.
async fn seed_bulk(f: &Fleet, count: i32) {
    sqlx::query(
        "INSERT INTO rmm.audit_log (organization_id, actor_kind, actor_id, action, outcome, details) \
         SELECT $1, 'user', 'usr1', 'group.update', 'success', \
           jsonb_build_object('n', n, 'text', (SELECT string_agg(md5(s || '-' || n), '') \
             FROM generate_series(1, 32) AS s)) \
         FROM generate_series(1, $2) AS n",
    )
    .bind(f.org.as_str())
    .bind(count)
    .execute(&pool().await)
    .await
    .expect("entrées");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_seul_export_a_la_fois_et_l_abandon_rend_la_place() {
    let app = app().await;
    let f = fleet(&app, "PC-ABANDON").await;
    seed_bulk(&f, 5_000).await;
    let token = app.token(&f.org, "usr1", "owner");

    let first = open(&app, &f, &token).await;
    assert_eq!(first.status(), StatusCode::OK);
    let mut body = first.into_body();
    let mut received = body
        .frame()
        .await
        .expect("morceau")
        .expect("envoi")
        .into_data()
        .expect("données")
        .to_vec();
    // Le début est inscrit avant le premier octet ; rien ne dit encore que l'export est terminé.
    assert_eq!(traces_now(&app, &f, START).await.len(), 1);
    assert!(traces_now(&app, &f, DONE).await.is_empty());

    let second = app.post(URI, &token, request(&f.org)).await;
    second.expect(StatusCode::CONFLICT);
    assert_eq!(second.code(), "export_in_progress");
    // Une autre organisation n'attend pas.
    let other = fleet(&app, "PC-VOISIN").await;
    exported(&app, &other, &app.token(&other.org, "usr1", "owner")).await;

    // Page fermée : la lecture s'arrête, sa connexion est rendue, puis la place.
    let next = body.frame().await.expect("morceau").expect("envoi");
    received.extend_from_slice(&next.into_data().expect("données"));
    drop(body);
    assert!(
        zip::ZipArchive::new(Cursor::new(received)).is_err(),
        "fichier coupé lisible"
    );
    let closed = Instant::now();
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let retry = open(&app, &f, &token).await;
            if retry.status() == StatusCode::OK {
                break unzip(retry.into_body().collect().await.expect("corps").to_bytes());
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("place rendue");
    assert!(closed.elapsed() < Duration::from_secs(10));

    let cut = traces(&app, &f, CUT).await;
    assert_eq!(cut.len(), 1, "{cut:?}");
    assert_eq!(cut[0].0, Outcome::Failure);
    assert_eq!(cut[0].1["error"], "client_closed");
    // Refus « déjà en cours » en échec, puis le seul export terminé.
    let done = traces_now(&app, &f, DONE).await;
    let ok: Vec<_> = done
        .iter()
        .filter(|(o, _)| *o == Outcome::Success)
        .collect();
    assert_eq!(ok.len(), 1);
    assert_ne!(ok[0].1["export_id"], cut[0].1["export_id"]);
    assert!(
        done.iter()
            .any(|(o, d)| *o == Outcome::Failure && d["error"] == "export_in_progress")
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn sans_trace_ni_fichier_ni_fin() {
    let app = app().await;
    let f = fleet(&app, "PC-TRACE").await;
    let token = app.token(&f.org, "usr1", "owner");
    // Début non inscrit : aucun fichier.
    assert_no_file_without_trace(&f, START, || open(&app, &f, &token)).await;
    // La place de l'export ouvert par l'aide, abandonné aussitôt, revient d'elle-même.
    tokio::time::sleep(Duration::from_secs(2)).await;

    // Fin non inscrite : le corps se termine par une erreur, jamais comme un fichier complet.
    let refusal = SlowAudit::refuse_action(&f.org, DONE).await;
    let response = open(&app, &f, &token).await;
    assert_eq!(response.status(), StatusCode::OK);
    let read = response.into_body().collect().await;
    refusal.remove().await;
    assert!(read.is_err(), "export rendu pour complet sans sa trace");
}

/// Mémoire résidente maximale du processus depuis la dernière remise à zéro, en Mio.
fn peak_mib() -> u64 {
    std::fs::read_to_string("/proc/self/status")
        .expect("/proc")
        .lines()
        .find_map(|l| l.strip_prefix("VmHWM:"))
        .and_then(|l| l.trim().trim_end_matches(" kB").parse::<u64>().ok())
        .expect("VmHWM")
        / 1024
}

/// Mesure de l'ADR 0051, à la demande : `RMM_EXPORT_MEASURE=1`. Parc de démonstration de 5 000 appareils et
/// 100 000 résultats d'exécution, autant d'entrées d'audit ; le corps est lu sans être gardé.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn mesure_sur_un_grand_parc() {
    if std::env::var_os("RMM_EXPORT_MEASURE").is_none() {
        return;
    }
    let app = app().await;
    let f = fleet(&app, "PC-MESURE").await;
    let pool = pool().await;
    let org = f.org.as_str();
    let sql = format!(
        "INSERT INTO rmm.machines (id, organization_id, group_id, agent_id, public_key, hostname, os_family,
             os_name, os_version, arch, agent_version, status, enrolled_at)
           SELECT gen_random_uuid(), organization_id, group_id, decode(md5('a' || n || '{org}') || md5('b' || n || '{org}'), 'hex'),
             decode(md5('a' || n || '{org}') || md5('b' || n || '{org}'), 'hex'), 'PC-' || n, os_family, os_name, os_version, arch,
             agent_version, 'offline', now()
           FROM rmm.machines, generate_series(2, 5000) n WHERE organization_id = '{org}';
         INSERT INTO rmm.machine_inventories (machine_id, organization_id, collected_at, received_at, snapshot)
           SELECT id, organization_id, now(), now(), jsonb_build_object('hostname', hostname, 'software',
             (SELECT jsonb_agg(jsonb_build_object('name', 'Logiciel ' || md5(s || hostname), 'version', '1.' || s,
               'publisher', 'Éditeur ' || s)) FROM generate_series(1, 120) s))
           FROM rmm.machines WHERE organization_id = '{org}';
         INSERT INTO rmm.machine_software (organization_id, machine_id, name, version, publisher)
           SELECT organization_id, id, 'Logiciel ' || md5(s || hostname), '1.' || s, 'Éditeur ' || s
           FROM rmm.machines, generate_series(1, 120) s WHERE organization_id = '{org}';
         INSERT INTO rmm.command_jobs (id, organization_id, author, shell, context, script, timeout_secs, max_output_bytes)
           SELECT gen_random_uuid(), '{org}', 'usr1', 'powershell', 'system', 'Get-Process', 60, 1048576
           FROM generate_series(1, 20);
         INSERT INTO rmm.command_results (job_id, machine_id, organization_id, status, exit_code, stdout)
           SELECT j.id, m.id, m.organization_id, 'completed', 0,
             (SELECT string_agg(md5(s || m.hostname || j.id), E'\\n') FROM generate_series(1, 60) s)
           FROM rmm.command_jobs j, rmm.machines m WHERE j.organization_id = '{org}' AND m.organization_id = '{org}';
         INSERT INTO rmm.audit_log (organization_id, actor_kind, actor_id, action, outcome, details)
           SELECT '{org}', 'user', 'usr1', 'group.update', 'success', jsonb_build_object('n', n, 'name', md5(n::text))
           FROM generate_series(1, 100000) n;"
    );
    sqlx::raw_sql(&sql).execute(&pool).await.expect("parc");

    std::fs::write("/proc/self/clear_refs", "5").expect("remise à zéro du pic");
    let before = peak_mib();
    let started = Instant::now();
    let response = open(&app, &f, &app.token(&f.org, "usr1", "owner")).await;
    assert_eq!(response.status(), StatusCode::OK);
    let mut body = response.into_body();
    let mut bytes = 0;
    let mut first = None;
    while let Some(frame) = body.frame().await {
        bytes += frame.expect("envoi").into_data().expect("données").len();
        first.get_or_insert_with(|| started.elapsed());
    }
    let done = traces(&app, &f, DONE).await;
    println!(
        "MESURE : {:.1} s, premier octet {:.2} s, {:.1} Mio, {} lignes, mémoire {} -> {} Mio",
        started.elapsed().as_secs_f64(),
        first.expect("morceau").as_secs_f64(),
        bytes as f64 / 1_048_576.0,
        done[0].1["records"],
        before,
        peak_mib()
    );
    assert!(peak_mib() - before < 128, "mémoire non bornée");
}
