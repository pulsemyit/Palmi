//! Export CSV du journal d'audit (#453) : mêmes filtres et mêmes droits que `GET /audit`, borne
//! annoncée et jamais de fichier coupé, export lui-même inscrit, cloisonnement par organisation.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use std::collections::HashSet;
use std::time::{Duration, Instant};

use axum::http::{Method, StatusCode};
use common::*;
use rmm_server_core::{ABANDONED_READ_CHECK, AuditEvent, Outcome, PageRequest};
use serde_json::{Value, json};

const HEADER: &str = "occurred_at,actor,actor_id,action_label,action,target_type,target,target_id,outcome,ip_address,details";

async fn export(app: &TestApp, token: &str, query: &str, labels: Value) -> Resp {
    app.call(
        Method::POST,
        &format!("/audit/export?{query}"),
        token,
        Some(labels),
    )
    .await
}

/// Lignes d'un export réussi, en-tête compris. Les cellules de ces tests n'ont pas de saut de ligne.
fn lines(resp: &Resp) -> Vec<String> {
    resp.expect(StatusCode::OK);
    let text = resp.text();
    let text = text.strip_prefix('\u{feff}').expect("BOM");
    text.split("\r\n")
        .filter(|l| !l.is_empty())
        .map(str::to_owned)
        .collect()
}

async fn record(app: &TestApp, fleet: &Fleet, action: &'static str, details: Value) {
    app.db
        .record_audit(&fleet.scope, AuditEvent::new(action).details(details))
        .await
        .expect("audit");
}

/// L'unique export de ces essais est inscrit en échec, avec son code.
async fn assert_failure_recorded(app: &TestApp, token: &str, code: &str) {
    let trace = app.get("/audit?action=audit.export", token).await.json();
    let items = trace["items"].as_array().expect("items");
    assert_eq!(items.len(), 1, "{trace}");
    assert_eq!(items[0]["outcome"], "failure");
    assert_eq!(items[0]["details"]["error"], code);
    assert_eq!(items[0]["details"]["records"], 0);
}

/// Entrées du journal, en SQL : assez pour mesurer et pour dépasser une page.
async fn seed_sql(fleet: &Fleet, count: i32) {
    let url = std::env::var("DATABASE_URL").expect("DATABASE_URL");
    let pool = sqlx::PgPool::connect(&url).await.expect("connexion");
    sqlx::query(
        "INSERT INTO rmm.audit_log \
         (organization_id, actor_kind, actor_id, action, target_kind, target_id, outcome, \
          source_ip, details) \
         SELECT $1, 'user', 'auteur-' || (n % 7), \
                CASE WHEN n % 10 = 0 THEN 'command.run' ELSE 'group.update' END, \
                'group', gen_random_uuid()::text, 'success', '198.51.100.7'::inet, \
                CASE WHEN n % 10 = 0 \
                     THEN jsonb_build_object('script', repeat('Get-Process | Sort-Object CPU ; ', 128)) \
                     ELSE jsonb_build_object('name', 'Postes de la comptabilité ' || n, 'consent_mode', 'prompt') END \
         FROM generate_series(1, $2) AS n",
    )
    .bind(fleet.org.as_str())
    .bind(count)
    .execute(&pool)
    .await
    .expect("entrées");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn l_export_reprend_les_filtres_sur_toutes_les_pages() {
    let app = app().await;
    let f = fleet(&app, "PC-COMPTA").await;
    let token = app.token(&f.org, &random_user(), "admin");
    seed_sql(&f, 450).await;
    app.db
        .record_audit(
            &f.scope,
            AuditEvent::new("machine.disable")
                .target("machine", f.machine.id)
                .outcome(Outcome::Failure)
                .details(json!({ "name": "=HYPERLINK(\"x\")" })),
        )
        .await
        .expect("audit");

    // Plus d'une page (200) : toutes les entrées du filtre, `limit` et `offset` sans effet.
    let all = lines(&export(&app, &token, "action=group.&limit=5&offset=40", json!({})).await);
    assert_eq!(all[0], HEADER);
    let listed = app.get("/audit?action=group.&limit=200", &token).await;
    let listed = listed.json();
    assert_eq!(
        all.len() - 1,
        405 + 1,
        "405 semées et la création du groupe"
    );
    assert!(listed["next_offset"].is_u64());
    // Du plus récent au plus ancien, comme la liste.
    let first_target = listed["items"][0]["target_id"].as_str().expect("cible");
    assert!(all[1].contains(first_target), "{}", all[1]);

    // Chaque filtre de la liste.
    for (query, expected) in [
        ("action=machine.disable", 1),
        ("outcome=failure", 1),
        ("target_kind=machine&outcome=failure", 1),
        ("actor_id=auteur-1&action=command.", 6),
        ("since=2999-01-01T00:00:00Z", 0),
        ("until=2000-01-01T00:00:00Z", 0),
        ("via=mcp", 0),
    ] {
        let rows = lines(&export(&app, &token, query, json!({})).await);
        let same = app.get(&format!("/audit?{query}&limit=200"), &token).await;
        let count = same.json()["items"].as_array().expect("items").len();
        assert_eq!(rows.len() - 1, count, "{query}");
        assert_eq!(count, expected, "{query}");
    }

    // Mots de la console, nom de la machine, date en UTC, formule neutralisée.
    let labels = json!({
        "columns": ["Date", "Auteur", "Id auteur", "Action", "Code", "Type", "Cible", "Id cible",
                    "Résultat", "Adresse IP", "Détails"],
        "actions": { "machine.disable": "Appareil désactivé" },
        "actors": { "auteur-1": "Camille Exemple" },
        "actor_kinds": { "system": "Système" },
        "target_kinds": { "machine": "Appareil" },
        "outcomes": { "failure": "Échec" },
    });
    let rows = lines(&export(&app, &token, "action=machine.disable", labels).await);
    assert!(rows[0].starts_with("Date,Auteur,Id auteur,Action,Code"));
    let id = f.machine.id;
    assert!(
        rows[1].contains(&format!(
            ",Appareil désactivé,machine.disable,Appareil,PC-COMPTA,{id},Échec,"
        )),
        "{}",
        rows[1]
    );
    assert!(rows[1].split(',').next().is_some_and(|d| d.ends_with('Z')));
    let named = lines(
        &export(
            &app,
            &token,
            "actor_id=auteur-1&action=command.",
            json!({ "actors": { "auteur-1": "=cmd()" } }),
        )
        .await,
    );
    assert!(named[1].contains(",'=cmd(),auteur-1,"), "{}", named[1]);

    export(&app, &token, "", json!({ "columns": ["une"] }))
        .await
        .expect(StatusCode::BAD_REQUEST);
}

/// Les détails du fichier sont ceux que l'écran affiche : ce qui y est masqué le reste.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn l_export_s_inscrit_au_journal_et_ne_montre_que_ce_que_montre_l_ecran() {
    let app = app().await;
    let f = fleet(&app, "PC-01").await;
    let token = app.token(&f.org, &random_user(), "owner");
    record(&app, &f, "script.update", json!({ "secret": "•••" })).await;

    let rows = lines(&export(&app, &token, "action=script.", json!({})).await);
    assert!(
        rows[1].ends_with(r#""{""secret"":""•••""}""#),
        "{}",
        rows[1]
    );

    let trace = app.get("/audit?action=audit.export", &token).await.json();
    let entry = &trace["items"][0];
    assert_eq!(entry["outcome"], "success");
    assert_eq!(entry["details"]["records"], 1);
    assert_eq!(entry["details"]["format"], "csv");
    assert_eq!(entry["details"]["filters"], json!({ "action": "script." }));
    assert!(entry["details"].get("via").is_none());
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn au_dela_de_la_limite_rien_n_est_rendu_et_le_refus_est_inscrit() {
    let app = app_with_audit_export(3, Duration::from_secs(30)).await;
    let f = fleet(&app, "PC-01").await;
    let token = app.token(&f.org, &random_user(), "admin");
    for _ in 0..3 {
        record(&app, &f, "script.update", json!({})).await;
    }
    // À la limite : tout.
    assert_eq!(
        lines(&export(&app, &token, "action=script.", json!({})).await).len(),
        4
    );
    record(&app, &f, "script.update", json!({})).await;
    let refused = export(&app, &token, "action=script.", json!({})).await;
    refused.expect(StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(refused.code(), "export_too_many_records");
    assert!(!refused.text().contains("script.update"));

    let trace = app.get("/audit?action=audit.export", &token).await.json();
    let entry = &trace["items"][0];
    assert_eq!(entry["outcome"], "failure");
    assert_eq!(entry["details"]["error"], "export_too_many_records");
    assert_eq!(entry["details"]["records"], 0);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_volume_au_dela_de_la_borne_d_octets_est_refuse() {
    let app = app().await;
    let f = fleet(&app, "PC-01").await;
    let token = app.token(&f.org, &random_user(), "admin");
    let big = "x".repeat(EXPORT_MAX_BYTES / 2);
    record(&app, &f, "script.update", json!({ "script": big })).await;
    export(&app, &token, "action=script.", json!({}))
        .await
        .expect(StatusCode::OK);
    record(&app, &f, "script.update", json!({ "script": big })).await;
    let refused = export(&app, &token, "action=script.", json!({})).await;
    refused.expect(StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(refused.code(), "export_too_large");
}

/// Une entrée que la lecture accepte, mais dont l'échappement fait dépasser le fichier.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_fichier_au_dela_de_la_borne_est_refuse_et_inscrit() {
    let app = app_with_export_max_bytes(5_000).await;
    let f = fleet(&app, "PC-01").await;
    let token = app.token(&f.org, &random_user(), "admin");
    // 2 000 guillemets : 4 000 octets en JSON, 6 000 dans une cellule CSV.
    let quotes = "\"".repeat(2_000);
    record(&app, &f, "script.update", json!({ "script": quotes })).await;

    let refused = export(&app, &token, "action=script.", json!({})).await;
    refused.expect(StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(refused.code(), "export_too_large");
    assert!(!refused.text().contains("script.update"));
    assert_failure_recorded(&app, &token, "export_too_large").await;
}

/// La lecture réussit, la construction échoue : une date antérieure à l'an 0 n'a pas d'écriture
/// RFC 3339. L'erreur rendue laisse la même trace que les autres refus.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_echec_apres_la_lecture_est_inscrit() {
    let app = app().await;
    let f = fleet(&app, "PC-01").await;
    let token = app.token(&f.org, &random_user(), "admin");
    let url = std::env::var("DATABASE_URL").expect("DATABASE_URL");
    let pool = sqlx::PgPool::connect(&url).await.expect("connexion");
    sqlx::query(
        "INSERT INTO rmm.audit_log \
         (organization_id, occurred_at, actor_kind, actor_id, action, outcome, details) \
         VALUES ($1, '0002-06-01 00:00:00+00 BC', 'user', 'auteur', 'script.update', 'success', '{}')",
    )
    .bind(f.org.as_str())
    .execute(&pool)
    .await
    .expect("entrée");

    let failed = export(&app, &token, "action=script.", json!({})).await;
    failed.expect(StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(failed.code(), "internal");
    assert_failure_recorded(&app, &token, "internal").await;
}

/// Les bornes des libellés sont tenues par la route, avant toute lecture.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_libelle_hors_borne_est_refuse_par_la_route() {
    let app = app().await;
    let f = fleet(&app, "PC-01").await;
    let token = app.token(&f.org, &random_user(), "admin");
    export(
        &app,
        &token,
        "",
        json!({ "actors": { "u1": "é".repeat(256) } }),
    )
    .await
    .expect(StatusCode::OK);
    let refused = export(
        &app,
        &token,
        "",
        json!({ "actors": { "u1": "é".repeat(257) } }),
    )
    .await;
    refused.expect(StatusCode::BAD_REQUEST);
    assert_eq!(refused.code(), "invalid");
}

/// Le journal de l'organisation seulement : rien d'une autre, même en visant ses identifiants.
/// Les rôles sans le droit de lire l'audit sont refusés.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn l_export_reste_dans_l_organisation_et_exige_le_droit_de_lire_l_audit() {
    let app = app().await;
    let a = fleet(&app, "PC-ALPHA").await;
    let b = fleet(&app, "PC-BRAVO").await;
    let token = app.token(&a.org, &random_user(), "admin");
    app.db
        .record_audit(
            &b.scope,
            AuditEvent::new("machine.disable").target("machine", b.machine.id),
        )
        .await
        .expect("audit B");
    // Une entrée de A qui vise la machine de B ne donne pas son nom.
    app.db
        .record_audit(
            &a.scope,
            AuditEvent::new("machine.enable").target("machine", b.machine.id),
        )
        .await
        .expect("audit A");

    let all = export(&app, &token, "", json!({})).await;
    all.expect(StatusCode::OK);
    assert!(!all.text().contains("PC-BRAVO"), "{}", all.text());
    assert!(!all.text().contains("machine.disable"));
    let target = export(
        &app,
        &token,
        &format!("target_id={}&action=machine.disable", b.machine.id),
        json!({}),
    )
    .await;
    assert_eq!(lines(&target).len(), 1);

    for role in ["technician", "viewer"] {
        let token = app.token(&a.org, &random_user(), role);
        export(&app, &token, "", json!({}))
            .await
            .expect(StatusCode::FORBIDDEN);
    }
}

/// Des entrées arrivent pendant les exports : chaque fichier porte chaque ancienne ligne une fois.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_entree_ajoutee_pendant_l_export_ne_fait_ni_manquer_ni_doubler_une_ligne() {
    let app = app_with_audit_export(100_000, Duration::from_secs(30)).await;
    let f = fleet(&app, "PC-01").await;
    seed_sql(&f, 500).await;
    let before: Vec<i64> = {
        let mut ids = Vec::new();
        for offset in [0, 200, 400] {
            let page = app
                .db
                .list_audit(&f.scope, PageRequest::new(200, offset))
                .await
                .expect("audit");
            ids.extend(page.items.iter().map(|e| e.id));
        }
        ids
    };

    let db = app.db.clone();
    let scope = f.scope.clone();
    let writer = tokio::spawn(async move {
        loop {
            db.record_audit(&scope, AuditEvent::new("group.create"))
                .await
                .expect("audit");
        }
    });
    let filter = rmm_server_core::AuditFilter::default();
    for _ in 0..20 {
        let export = app
            .db
            .export_audit(&f.scope, &filter, 100_000, usize::MAX)
            .await
            .expect("export");
        let rmm_server_core::AuditExport::Entries(entries) = export else {
            panic!("export refusé : {export:?}");
        };
        let ids: HashSet<i64> = entries.iter().map(|e| e.id).collect();
        assert_eq!(ids.len(), entries.len(), "ligne doublée");
        assert!(before.iter().all(|id| ids.contains(id)), "ligne manquante");
    }
    writer.abort();
}

/// La mémoire du fichier et sa place vont ensemble, de la lecture à la fin de l'envoi.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn la_place_d_un_export_d_audit_suit_l_envoi_du_fichier() {
    let app = app().await;
    let f = fleet(&app, "PC-01").await;
    let token = app.token(&f.org, &random_user(), "admin");
    record(
        &app,
        &f,
        "script.update",
        json!({ "script": "x".repeat(200_000) }),
    )
    .await;
    let uri = "/audit/export?action=script.";
    assert_slot_follows_body(&app, &f, "audit.export", || {
        app.open(Method::POST, uri, &token, Some(json!({})))
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_export_d_audit_jamais_lu_rend_sa_place_au_delai_d_envoi() {
    let app = app_with_export_send_idle_timeout(Duration::from_millis(300)).await;
    let f = fleet(&app, "PC-01").await;
    let token = app.token(&f.org, &random_user(), "admin");
    let uri = "/audit/export?action=script.";
    assert_slot_freed_at_deadline(|| app.open(Method::POST, uri, &token, Some(json!({})))).await;
}

/// Un client parti pendant la lecture : elle s'arrête, sa connexion à la base est fermée, la tentative
/// est inscrite une fois et la place est rendue, une fois passé le temps où la session PostgreSQL peut
/// survivre. La requête reste retenue jusqu'à la fin de l'essai.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_export_d_audit_abandonne_est_inscrit() {
    let marker = format!("retenue.{}", uuid::Uuid::new_v4().simple());
    let (app, gate) = app_with_read_gate(&marker).await;
    let f = fleet(&app, "PC-01").await;
    let token = app.token(&f.org, &random_user(), "admin");
    let uri = format!("/audit/export?action={marker}");
    // Instant pris avant l'abandon : la durée mesurée plus bas ne peut pas être sous-estimée.
    let held = async {
        gate.held().await;
        Instant::now()
    };
    let abandoned = tokio::select! {
        _ = app.open(Method::POST, &uri, &token, Some(json!({}))) => panic!("réponse sans la base"),
        at = held => at,
    };
    // La requête du client est abandonnée ici.
    gate.closed().await;
    let traces = traces(&app, &f, "audit.export").await;
    assert_eq!(traces.len(), 1, "{traces:?}");
    let (outcome, details) = &traces[0];
    assert_eq!(*outcome, Outcome::Failure);
    assert_eq!(details["error"], "client_closed");
    assert_eq!(details["filters"]["action"], marker.as_str());
    let again = "/audit/export?action=script.";
    assert_slot_freed(|| app.open(Method::POST, again, &token, Some(json!({})))).await;
    assert!(
        abandoned.elapsed() >= ABANDONED_READ_CHECK,
        "place rendue trop tôt"
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_envoi_d_export_d_audit_coupe_n_est_pas_inscrit_comme_reussi() {
    let app = app().await;
    let f = fleet(&app, "PC-01").await;
    let token = app.token(&f.org, &random_user(), "admin");
    let script = json!({ "script": "x".repeat(200_000) });
    record(&app, &f, "script.update", script).await;
    let uri = "/audit/export?action=script.";
    let opened = app.open(Method::POST, uri, &token, Some(json!({}))).await;
    assert_cut_send_is_a_failure(&app, &f, "audit.export", opened).await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn sans_trace_aucun_export_d_audit_n_est_rendu() {
    let app = app().await;
    let f = fleet(&app, "PC-01").await;
    let token = app.token(&f.org, &random_user(), "admin");
    let open = || app.open(Method::POST, "/audit/export", &token, Some(json!({})));
    assert_no_file_without_trace(&f, "audit.export", open).await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_filtre_hors_borne_est_refuse_par_la_liste_et_par_l_export() {
    let app = app().await;
    let f = fleet(&app, "PC-01").await;
    let token = app.token(&f.org, &random_user(), "admin");
    for name in ["action", "actor_id", "target_kind", "target_id", "via"] {
        let query = |length| format!("{name}={}", "a".repeat(length));
        for (length, status) in [(256, StatusCode::OK), (257, StatusCode::BAD_REQUEST)] {
            let listed = app.get(&format!("/audit?{}", query(length)), &token).await;
            let exported = export(&app, &token, &query(length), json!({})).await;
            for resp in [listed, exported] {
                resp.expect(status);
                if status == StatusCode::BAD_REQUEST {
                    assert_eq!(resp.code(), "invalid", "{name}");
                }
            }
        }
    }
}
