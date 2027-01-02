//! Parc : machines (liste, filtres, P4), inventaire, recherche par logiciel, groupes, jetons
//! d'enrôlement, et audit de chaque action sensible (S8, lot 1 critère 3).

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use std::time::Instant;

use axum::http::{Method, StatusCode};
use common::*;
use serde_json::{Value, json};

fn ids(page: &Value) -> Vec<String> {
    page["items"]
        .as_array()
        .expect("items")
        .iter()
        .map(|m| m["id"].as_str().expect("id").to_owned())
        .collect()
}

/// P4 / lot 1 critère 5 : 100 machines listées et filtrées en moins de 2 secondes.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn p4_cent_machines_se_listent_et_se_filtrent_en_moins_de_deux_secondes() {
    let app = app().await;
    let f = fleet(&app, "PC-000").await;
    let hostnames: Vec<String> = (1..100).map(|i| format!("PC-{i:03}")).collect();
    let machines = enroll(&app, &f.scope, &f.group, &hostnames).await;
    for machine in machines.iter().filter(|m| m.hostname.ends_with('7')) {
        app.db
            .set_machine_status(
                &f.scope,
                machine.id,
                rmm_server_core::repo::machines::MachineStatus::Offline,
                None,
            )
            .await
            .expect("hors ligne");
    }
    let token = app.token(&f.org, &random_user(), "viewer");

    let started = Instant::now();
    let all = app.get("/machines?limit=100", &token).await;
    let filtered = app
        .get(
            "/machines?limit=100&status=online&os=windows&q=pc-0",
            &token,
        )
        .await;
    let elapsed = started.elapsed();
    all.expect(StatusCode::OK);
    filtered.expect(StatusCode::OK);
    assert_eq!(all.json()["total"], 100);
    assert_eq!(ids(&all.json()).len(), 100);
    assert!(all.json()["next_offset"].is_null());
    // PC-000 à PC-099, dont 10 se terminent par 7 (hors ligne).
    assert_eq!(filtered.json()["total"], 90);
    assert!(
        elapsed.as_secs_f64() < 2.0,
        "liste et filtre de 100 machines : {elapsed:?}"
    );

    // Pagination de 25 (maquette).
    let page = app.get("/machines?limit=25&offset=25", &token).await;
    assert_eq!(ids(&page.json()).len(), 25);
    assert_eq!(page.json()["next_offset"], 50);
    assert_eq!(page.json()["items"][0]["hostname"], "PC-025");

    // Autres filtres : version d'agent, groupe, système.
    let by_version = app.get("/machines?agent_version=0.1.0", &token).await;
    assert_eq!(by_version.json()["total"], 100);
    let none = app.get("/machines?agent_version=9.9.9", &token).await;
    assert_eq!(none.json()["total"], 0);
    let by_group = app
        .get(
            &format!("/machines?group_id={}&limit=1", f.group.id),
            &token,
        )
        .await;
    assert_eq!(by_group.json()["total"], 100);
    let linux = app.get("/machines?os=linux", &token).await;
    assert_eq!(linux.json()["total"], 0);
    app.get("/machines?status=ailleurs", &token)
        .await
        .expect(StatusCode::BAD_REQUEST);

    // Filtres de nettoyage (#452) : valeurs fermées, les autres sont refusées et non ignorées.
    for accepted in [
        "not_seen_days=7",
        "not_seen_days=30",
        "not_seen_days=90",
        "disk_free_below=5",
        "disk_free_below=10",
        "stale_inventory=true",
    ] {
        app.get(&format!("/machines?{accepted}"), &token)
            .await
            .expect(StatusCode::OK);
    }
    for refused in [
        "not_seen_days=0",
        "not_seen_days=8",
        "disk_free_below=0",
        "disk_free_below=50",
        "stale_inventory=peut-etre",
    ] {
        app.get(&format!("/machines?{refused}"), &token)
            .await
            .expect(StatusCode::BAD_REQUEST);
    }
    // Sans inventaire, tout le parc est « ancien ou absent », aucun appareil n'est « presque plein ».
    let stale = app.get("/machines?stale_inventory=true", &token).await;
    assert_eq!(stale.json()["total"], 100);
    assert!(stale.json()["items"][0]["inventory_summary"].is_null());
    let full = app.get("/machines?disk_free_below=10", &token).await;
    assert_eq!(full.json()["total"], 0);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn sans_ce_logiciel_ne_rend_que_les_machines_dont_on_le_sait() {
    let app = app().await;
    let f = fleet(&app, "PC-EQUIPE").await;
    let others = enroll(
        &app,
        &f.scope,
        &f.group,
        &["PC-SANS".to_owned(), "PC-JAMAIS".to_owned()],
    )
    .await;
    app.db
        .store_inventory(
            &f.scope,
            f.machine.id,
            &inventory("PC-EQUIPE", &[("Antivirus Pro", "12")]),
        )
        .await
        .expect("inventaire");
    app.db
        .store_inventory(
            &f.scope,
            others[0].id,
            &inventory("PC-SANS", &[("7-Zip", "24.08")]),
        )
        .await
        .expect("inventaire");
    let token = app.token(&f.org, &random_user(), "viewer");

    let without = app
        .get("/machines?without_software=antivirus", &token)
        .await;
    without.expect(StatusCode::OK);
    assert_eq!(ids(&without.json()), [others[0].id.to_string()]);
    assert_eq!(without.json()["total"], 1);
    assert_eq!(without.json()["software_unknown"], 1);

    // Sans le filtre, ou avec un texte vide, rien n'est classé.
    for path in ["/machines", "/machines?without_software=%20"] {
        let all = app.get(path, &token).await;
        assert_eq!(all.json()["total"], 3, "{path}");
        assert!(all.json().get("software_unknown").is_none(), "{path}");
    }

    // Une autre organisation ne voit ni les machines ni le compte.
    let stranger = app.token(&random_org(), &random_user(), "owner");
    let none = app
        .get("/machines?without_software=antivirus", &stranger)
        .await;
    assert_eq!(none.json()["total"], 0);
    assert_eq!(none.json()["software_unknown"], 0);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn detail_inventaire_logiciels_et_recherche_par_logiciel() {
    let app = app().await;
    let f = fleet(&app, "PC-COMPTA").await;
    let other = enroll(&app, &f.scope, &f.group, &["PC-ACCUEIL".to_owned()])
        .await
        .pop()
        .expect("machine");
    app.db
        .store_inventory(
            &f.scope,
            f.machine.id,
            &inventory("PC-COMPTA", &[("7-Zip", "24.08"), ("Firefox", "133.0")]),
        )
        .await
        .expect("inventaire");
    app.db
        .store_inventory(
            &f.scope,
            other.id,
            &inventory("PC-ACCUEIL", &[("7-Zip", "19.00")]),
        )
        .await
        .expect("inventaire");
    let token = app.token(&f.org, &random_user(), "viewer");
    let id = f.machine.id;

    let detail = app.get(&format!("/machines/{id}"), &token).await;
    detail.expect(StatusCode::OK);
    let detail = detail.json();
    assert_eq!(detail["hostname"], "PC-COMPTA");
    assert_eq!(detail["status"], "online");
    assert_eq!(detail["os_family"], "windows");
    assert_eq!(detail["agent_id"], f.machine.agent_id.to_string());

    let inventory = app.get(&format!("/machines/{id}/inventory"), &token).await;
    inventory.expect(StatusCode::OK);
    let inventory = inventory.json();
    assert_eq!(inventory["os"]["name"], "Windows 11 Pro");
    assert_eq!(inventory["hardware"]["cpu_cores"], 4);
    assert_eq!(inventory["network"][0]["addresses"][0], "192.168.1.20");
    assert_eq!(inventory["software_count"], 2);
    assert!(
        inventory["mobile"].is_null(),
        "pas de fiche mobile pour un poste"
    );

    let software = app.get(&format!("/machines/{id}/software"), &token).await;
    let names: Vec<&str> = software.json()["items"]
        .as_array()
        .expect("items")
        .iter()
        .filter_map(|s| s["name"].as_str())
        .map(|s| if s == "7-Zip" { "7-Zip" } else { "autre" })
        .collect();
    assert_eq!(names.len(), 2);

    let all = app.get("/software?name=7-zip", &token).await;
    assert_eq!(all.json()["items"].as_array().expect("items").len(), 2);
    let old = app.get("/software?name=7-Zip&version=19.00", &token).await;
    let old = old.json();
    assert_eq!(old["items"].as_array().expect("items").len(), 1);
    assert_eq!(old["items"][0]["hostname"], "PC-ACCUEIL");
    app.get("/software?name=%20", &token)
        .await
        .expect(StatusCode::BAD_REQUEST);

    // Machine sans inventaire : 404 ; identifiant mal formé : 400.
    app.get(&format!("/machines/{}/inventory", f.machine.id), &token)
        .await
        .expect(StatusCode::OK);
    let fresh = enroll(&app, &f.scope, &f.group, &["PC-NEUF".to_owned()])
        .await
        .pop()
        .expect("machine");
    app.get(&format!("/machines/{}/inventory", fresh.id), &token)
        .await
        .expect(StatusCode::NOT_FOUND);
    app.get("/machines/pas-un-uuid", &token)
        .await
        .expect(StatusCode::BAD_REQUEST);
}

/// Lot 1 critère 3 : chaque action sensible produit une entrée d'audit (acteur, cible, résultat, IP).
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn chaque_action_sensible_est_auditee_avec_acteur_cible_et_ip() {
    let app = app().await;
    let f = fleet(&app, "PC-01").await;
    let user = random_user();
    let token = app.token(&f.org, &user, "admin");
    let id = f.machine.id;

    // Groupes.
    let group = app
        .post(
            "/groups",
            &token,
            json!({ "name": "Serveurs", "consent_mode": "none" }),
        )
        .await;
    group.expect(StatusCode::CREATED);
    assert_eq!(group.json()["consent_mode"], "none");
    let gid = group.json()["id"].as_str().expect("id").to_owned();
    app.post(
        "/groups",
        &token,
        json!({ "name": "Serveurs", "consent_mode": "none" }),
    )
    .await
    .expect(StatusCode::CONFLICT);
    let patched = app
        .call(
            Method::PATCH,
            &format!("/groups/{gid}"),
            &token,
            Some(json!({ "consent_mode": "notify" })),
        )
        .await;
    patched.expect(StatusCode::OK);
    assert_eq!(patched.json()["consent_mode"], "notify");
    assert_eq!(patched.json()["name"], "Serveurs");

    // Machine : changement de groupe, désactivation, réactivation.
    let moved = app
        .call(
            Method::PUT,
            &format!("/machines/{id}/group"),
            &token,
            Some(json!({ "group_id": gid })),
        )
        .await;
    moved.expect(StatusCode::OK);
    assert_eq!(moved.json()["group_id"], gid.as_str());
    // Un groupe non vide ne se supprime pas.
    app.call(Method::DELETE, &format!("/groups/{gid}"), &token, None)
        .await
        .expect(StatusCode::CONFLICT);
    let disabled = app
        .post(&format!("/machines/{id}/disable"), &token, json!({}))
        .await;
    disabled.expect(StatusCode::OK);
    assert!(disabled.json()["disabled_at"].is_string());
    let hidden = app.get("/machines", &token).await;
    assert_eq!(hidden.json()["total"], 0, "désactivée : exclue par défaut");
    let shown = app.get("/machines?include_disabled=true", &token).await;
    assert_eq!(shown.json()["total"], 1);
    let enabled = app
        .post(&format!("/machines/{id}/enable"), &token, json!({}))
        .await;
    assert!(enabled.json()["disabled_at"].is_null());

    // Jeton d'enrôlement : le secret n'est rendu qu'une fois.
    let created = app
        .post(
            "/enrollment-tokens",
            &token,
            json!({ "group_id": gid, "label": "Déploiement", "valid_for_secs": 3600, "max_uses": 5 }),
        )
        .await;
    created.expect(StatusCode::CREATED);
    let created = created.json();
    let secret = created["secret"].as_str().expect("secret").to_owned();
    assert!(secret.starts_with("rmm_enr_"));
    assert_eq!(created["install"]["agent_url"], "wss://agents.rmm.test");
    assert_eq!(created["install"]["server_cert_fingerprint"], "sha256:00ff");
    assert_eq!(created["token"]["state"], "active");
    let tid = created["token"]["id"].as_str().expect("id").to_owned();
    let listed = app.get("/enrollment-tokens", &token).await;
    let detail = app.get(&format!("/enrollment-tokens/{tid}"), &token).await;
    for resp in [&listed, &detail] {
        resp.expect(StatusCode::OK);
        assert!(
            !resp.text().contains(&secret),
            "secret rendu une seconde fois"
        );
    }
    let revoked = app
        .post(
            &format!("/enrollment-tokens/{tid}/revoke"),
            &token,
            json!({}),
        )
        .await;
    revoked.expect(StatusCode::OK);
    assert_eq!(revoked.json()["state"], "revoked");
    app.post(
        "/enrollment-tokens",
        &token,
        json!({ "group_id": gid, "label": "Trop long", "valid_for_secs": 40 * 86_400, "max_uses": 5 }),
    )
    .await
    .expect(StatusCode::BAD_REQUEST);
    let install = app.get("/enrollment/install-info", &token).await;
    assert_eq!(install.json()["agent_url"], "wss://agents.rmm.test");

    // Retour au groupe d'origine, suppression du groupe vide puis de la machine.
    app.call(
        Method::PUT,
        &format!("/machines/{id}/group"),
        &token,
        Some(json!({ "group_id": f.group.id })),
    )
    .await
    .expect(StatusCode::OK);
    app.call(Method::DELETE, &format!("/groups/{gid}"), &token, None)
        .await
        .expect(StatusCode::NO_CONTENT);
    app.call(Method::DELETE, &format!("/machines/{id}"), &token, None)
        .await
        .expect(StatusCode::NO_CONTENT);
    app.get(&format!("/machines/{id}"), &token)
        .await
        .expect(StatusCode::NOT_FOUND);

    // L'audit, lu par l'API (ViewAudit), nomme l'acteur, la cible, le résultat et l'IP.
    let audit = app.get("/audit?limit=200", &token).await;
    audit.expect(StatusCode::OK);
    let entries = audit.json()["items"].clone();
    let entries = entries.as_array().expect("items");
    for (action, target_kind) in [
        ("group.create", "group"),
        ("group.update", "group"),
        ("group.delete", "group"),
        ("machine.move_group", "machine"),
        ("machine.disable", "machine"),
        ("machine.enable", "machine"),
        ("machine.delete", "machine"),
        ("enrollment_token.create", "enrollment_token"),
        ("enrollment_token.revoke", "enrollment_token"),
    ] {
        let entry = entries
            .iter()
            .find(|e| e["action"] == action)
            .unwrap_or_else(|| panic!("{action} absent de l'audit"));
        assert_eq!(entry["actor_kind"], "user", "{action}");
        assert_eq!(entry["actor_id"], user.as_str(), "{action}");
        assert_eq!(entry["target_kind"], target_kind, "{action}");
        assert!(entry["target_id"].is_string(), "{action}");
        assert_eq!(entry["outcome"], "success", "{action}");
        assert_eq!(entry["source_ip"], PEER, "{action}");
        assert!(entry["occurred_at"].is_string(), "{action}");
    }
    // Aucun secret de jeton dans l'audit.
    assert!(!audit.text().contains(&secret));

    // Filtres du journal.
    let groups_only = app.get("/audit?action=group.", &token).await;
    let actions: Vec<String> = groups_only.json()["items"]
        .as_array()
        .expect("items")
        .iter()
        .map(|e| e["action"].as_str().expect("action").to_owned())
        .collect();
    // Le groupe du parc de test (créé par la portée système) et les trois actions de l'admin.
    assert_eq!(actions.len(), 4, "{actions:?}");
    assert!(actions.iter().all(|a| a.starts_with("group.")));
    let exact = app.get("/audit?action=machine.disable", &token).await;
    assert_eq!(exact.json()["items"].as_array().expect("items").len(), 1);
    let by_actor = app
        .get(
            &format!("/audit?actor_id={user}&outcome=success&limit=200"),
            &token,
        )
        .await;
    assert!(by_actor.json()["items"].as_array().expect("items").len() >= 9);
    let future = app.get("/audit?since=2099-01-01T00:00:00Z", &token).await;
    assert_eq!(future.json()["items"], json!([]));
    app.get("/audit?since=hier", &token)
        .await
        .expect(StatusCode::BAD_REQUEST);

    // Un technicien ne lit pas l'audit (S10).
    let tech = app.token(&f.org, &random_user(), "technician");
    app.get("/audit", &tech).await.expect(StatusCode::FORBIDDEN);
}

/// Lot 13 (ADR 0020) : l'état d'un téléphone remonté par l'agent Android (batterie, réseau,
/// correctif de sécurité, nom de l'appareil) est conservé avec l'inventaire et servi à la console.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn l_inventaire_d_un_telephone_garde_son_etat_mobile() {
    let app = app().await;
    let f = fleet(&app, "PIXEL-ALICE").await;
    let mut phone = inventory("PIXEL-ALICE", &[]);
    phone.os.family = rmm_protocol::handshake::OsFamily::Android;
    phone.os.name = "Android".into();
    phone.os.version = "15".into();
    phone.hardware = None;
    phone.mobile = Some(rmm_protocol::inventory::MobileInfo {
        battery_percent: Some(42),
        charging: Some(true),
        security_patch: Some("2026-11-01".into()),
        network: Some("wifi".into()),
        device_name: Some("Pixel d'Alice".into()),
    });
    app.db
        .store_inventory(&f.scope, f.machine.id, &phone)
        .await
        .expect("inventaire");
    let token = app.token(&f.org, &random_user(), "viewer");
    let id = f.machine.id;

    let detail = app.get(&format!("/machines/{id}"), &token).await;
    assert_eq!(detail.json()["os_family"], "android");
    let inventory = app.get(&format!("/machines/{id}/inventory"), &token).await;
    inventory.expect(StatusCode::OK);
    let inventory = inventory.json();
    assert!(inventory["hardware"].is_null());
    let mobile = &inventory["mobile"];
    assert_eq!(mobile["battery_percent"], 42);
    assert_eq!(mobile["charging"], true);
    assert_eq!(mobile["security_patch"], "2026-11-01");
    assert_eq!(mobile["network"], "wifi");
    assert_eq!(mobile["device_name"], "Pixel d'Alice");
}

/// #458 : étiquettes et note par l'API, de la saisie à la liste, avec les codes que la console lit.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn etiquettes_et_note_d_une_machine() {
    let app = app().await;
    let f = fleet(&app, "PC-NOTE").await;
    let (user, id) = (random_user(), f.machine.id.to_string());
    let admin = app.token(&f.org, &user, "admin");
    let viewer = app.token(&f.org, &random_user(), "viewer");
    let tags = |add: serde_json::Value| json!({ "machine_ids": [id], "add": add });

    // Sans rien : liste vide d'étiquettes, pas de note.
    let bare = app.get(&format!("/machines/{id}"), &viewer).await.json();
    assert_eq!(bare["tags"], json!([]));
    assert!(bare.get("note").is_none(), "{bare}");

    let changed = app
        .post("/machine-tags", &admin, tags(json!(["Sauvegarde"])))
        .await;
    changed.expect(StatusCode::OK);
    assert_eq!(changed.json(), json!({ "changed": 1 }));
    let many: Vec<String> = (0..20).map(|n| format!("e{n}")).collect();
    let over = app.post("/machine-tags", &admin, tags(json!(many))).await;
    over.expect(StatusCode::CONFLICT);
    assert_eq!(over.code(), "too_many_tags");
    app.post("/machine-tags", &admin, tags(json!(["a,b"])))
        .await
        .expect(StatusCode::BAD_REQUEST);

    let path = format!("/machines/{id}/note");
    let written = app
        .call(
            Method::PUT,
            &path,
            &admin,
            Some(json!({ "text": "Ne pas redémarrer" })),
        )
        .await;
    written.expect(StatusCode::OK);
    let note = written.json()["note"].clone();
    assert_eq!(note["updated_by"], user.as_str());
    let stale = app
        .call(Method::PUT, &path, &admin, Some(json!({ "text": "autre" })))
        .await;
    stale.expect(StatusCode::CONFLICT);
    assert_eq!(stale.code(), "note_changed");

    // Lues par qui consulte le parc, sur la fiche comme dans la liste filtrée.
    let detail = app.get(&format!("/machines/{id}"), &viewer).await.json();
    let listed = app.get("/machines?tag=SAUVEGARDE", &viewer).await.json();
    assert_eq!(listed["total"], 1);
    for machine in [&detail, &listed["items"][0]] {
        assert_eq!(machine["tags"], json!(["Sauvegarde"]));
        assert_eq!(machine["note"], note);
    }
    let none = app.get("/machines?tag=autre", &viewer).await.json();
    assert_eq!((&none["total"], &none["items"]), (&json!(0), &json!([])));
    let used = app.get("/machine-tags?q=SAUV", &viewer).await.json();
    assert_eq!(
        used["items"],
        json!([{ "name": "Sauvegarde", "machine_count": 1 }])
    );

    let cleared = app
        .call(
            Method::PUT,
            &path,
            &admin,
            Some(json!({ "text": "", "base_revision": note["revision"] })),
        )
        .await;
    cleared.expect(StatusCode::OK);
    assert_eq!(cleared.json(), json!({ "note": null }));
}

/// #542 : un caractère nul dans un filtre texte est une demande invalide, pas une erreur du serveur.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_filtre_texte_avec_un_caractere_nul_est_une_demande_invalide() {
    let app = app().await;
    let f = fleet(&app, "PC-NUL").await;
    let admin = app.token(&f.org, &random_user(), "admin");
    for path in [
        "/machines?tag=a%00b",
        "/machines?q=a%00b",
        "/machines?agent_version=a%00b",
        "/machines?without_software=a%00b",
        "/machine-tags?q=a%00b",
        "/software?name=a%00b",
        "/software?name=a&version=a%00b",
        "/terminal-recordings?user_id=a%00b",
        "/audit?action=a%00b",
        "/audit?actor_id=a%00b",
        "/audit?target_kind=a%00b",
        "/audit?target_id=a%00b",
        "/audit?via=a%00b",
    ] {
        let response = app.get(path, &admin).await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST, "{path}");
        assert_eq!(response.code(), "invalid", "{path}");
    }
}

/// #524 : `without_software` n'est pas plus long qu'un nom de logiciel en base, que la passerelle
/// coupe à 512 caractères.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_nom_de_logiciel_exclu_trop_long_est_une_demande_invalide() {
    let app = app().await;
    let f = fleet(&app, "PC-LONG").await;
    let admin = app.token(&f.org, &random_user(), "admin");
    // Des caractères, pas des octets : « é » en occupe deux.
    for (length, expected) in [(512, StatusCode::OK), (513, StatusCode::BAD_REQUEST)] {
        let path = format!("/machines?without_software={}", "%C3%A9".repeat(length));
        let response = app.get(&path, &admin).await;
        assert_eq!(response.status, expected, "{length} caractères");
    }
}
