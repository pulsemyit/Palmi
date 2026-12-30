//! Profil d'instance certifié côté API (ADR 0049, lot 2 ; essais 26-b, 26-c, 27-c et 27-g) : IA, page et
//! liens Android, campagnes et usage facturable répondent `404` à tous, quels que soient le rôle et
//! les données d'avant l'activation. Chaque essai refait le même appel sans profil, sur la même base :
//! le produit y est inchangé.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use axum::http::{Method, StatusCode};
use common::*;
use rmm_server_api::API_PREFIX;
use rmm_server_core::repo::ai_access::AiAccessSettings;
use rmm_server_core::{OrgScope, Profile};
use serde_json::{Value, json};
use uuid::Uuid;

/// Routes de l'API d'une liste de la définition : méthode, et chemin concret sans préfixe.
fn requests(routes: &[String]) -> Vec<(Method, String)> {
    routes
        .iter()
        .filter_map(|route| {
            let (method, path) = route.split_once(' ')?;
            let path = path.strip_prefix(API_PREFIX)?;
            let concrete: Vec<String> = path
                .split('/')
                .map(|segment| match segment.starts_with('{') {
                    true => Uuid::new_v4().to_string(),
                    false => segment.to_owned(),
                })
                .collect();
            Some((method.parse().expect("méthode"), concrete.join("/")))
        })
        .collect()
}

/// Aucune route : le `404` du routeur n'a pas de corps, ceux de l'API en ont un.
fn not_mounted(resp: &Resp) -> bool {
    resp.status == StatusCode::NOT_FOUND && resp.body.is_empty()
}

async fn anonymous(app: &TestApp, method: Method, uri: &str, body: Option<Value>) -> Resp {
    app.call_from(ip(PEER), &[], method, uri, None, body).await
}

/// Publie `content` par la route de publication ; rend l'identifiant de la version.
async fn publish(app: &TestApp, admin: &str, query: &str, content: &str) -> String {
    let version = format!("9.8.0-profil.{}", &Uuid::new_v4().simple().to_string()[..8]);
    let uri = format!("/agent-releases?version={version}&{query}");
    let resp = app
        .call_raw(Method::PUT, &uri, admin, content.as_bytes().to_vec())
        .await;
    resp.expect(StatusCode::CREATED);
    resp.json()["id"].as_str().expect("id").to_owned()
}

/// 26-b, et 27-g pour les routes de campagne.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn les_routes_exclues_repondent_404_a_chaque_role() {
    let profile = profile_app().await;
    let full = app().await;
    let org = random_org();
    let routes = Profile::cspn()
        .expect("définition")
        .definition
        .server
        .operator;
    let mut tokens: Vec<Option<String>> = ["owner", "admin", "technician", "viewer"]
        .iter()
        .map(|role| Some(profile.token(&org, &random_user(), role)))
        .collect();
    tokens.push(Some(profile.instance_admin_token(
        &org,
        &random_user(),
        "owner",
    )));
    tokens.push(None);

    let excluded = requests(&routes.excluded);
    for family in [
        "/ai-access",
        "/ai-actions",
        "/agent-update-campaigns",
        "/download-page",
        "/agent-downloads/",
    ] {
        assert!(
            excluded.iter().any(|(_, uri)| uri.starts_with(family)),
            "{family}"
        );
    }
    for (method, uri) in excluded {
        for token in &tokens {
            let resp = profile
                .call_from(
                    ip(PEER),
                    &[],
                    method.clone(),
                    &uri,
                    token.as_deref(),
                    Some(json!({})),
                )
                .await;
            assert!(
                not_mounted(&resp),
                "{method} {uri} : {} {}",
                resp.status,
                resp.text()
            );
        }
        // Produit complet : la route répond elle-même.
        let resp = anonymous(&full, method.clone(), &uri, Some(json!({}))).await;
        assert!(!not_mounted(&resp), "{method} {uri} absente sans profil");
    }
    for (method, uri) in requests(&routes.included) {
        let resp = anonymous(&profile, method.clone(), &uri, None).await;
        assert!(!not_mounted(&resp), "{method} {uri} absente du profil");
    }
}

/// 26-c : le réglage « actif » en base n'a aucun effet, et sa valeur est conservée.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn l_acces_ia_actif_en_base_est_sans_effet() {
    let profile = profile_app().await;
    let full = app().await;
    let org = random_org();
    let user = random_user();
    let scope = OrgScope::system_for(org.clone(), "test");
    let owner = profile.token(&org, &user, "owner");
    let before = profile.get("/me", &owner).await;
    before.expect(StatusCode::OK);

    let active = AiAccessSettings {
        enabled: true,
        actions_enabled: true,
        desktop_enabled: true,
    };
    profile
        .db
        .set_ai_access_settings(&scope, active)
        .await
        .expect("réglage");
    let seen = full
        .get("/ai-access", &full.token(&org, &user, "owner"))
        .await;
    seen.expect(StatusCode::OK);
    assert_eq!(seen.json()["enabled"], true, "actif sans profil");

    let after = profile.get("/me", &owner).await;
    after.expect(StatusCode::OK);
    assert_eq!(after.json(), before.json());
    assert!(not_mounted(&profile.get("/ai-access", &owner).await));
    assert!(not_mounted(&profile.get("/ai-actions", &owner).await));
    let off = json!({ "enabled": false });
    let changed = profile
        .call(Method::PUT, "/ai-access", &owner, Some(off))
        .await;
    assert!(not_mounted(&changed));
    // La console n'est pas passée en lecture seule, comme pendant une session d'agent IA.
    profile
        .post(
            "/groups",
            &owner,
            json!({ "name": "Postes", "consent_mode": "prompt" }),
        )
        .await
        .expect(StatusCode::CREATED);
    let kept = profile.db.ai_access_settings(&scope).await;
    assert_eq!(kept.expect("lecture"), active);
}

/// 27-c, partie rmm-server : page active et lien créés avant l'activation.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn la_page_et_les_liens_android_d_avant_l_activation_ne_servent_plus() {
    let profile = profile_app().await;
    let full = app().await;
    let org = random_org();
    let user = random_user();
    let scope = OrgScope::system_for(org.clone(), "test");
    let admin = full.instance_admin_token(&org, &user, "owner");
    let apk = publish(
        &full,
        &admin,
        "os_family=android&arch=aarch64&file_name=rmm-agent.apk",
        "APK du profil",
    )
    .await;
    let created = full
        .post(
            &format!("/agent-releases/{apk}/download-links"),
            &admin,
            json!({}),
        )
        .await;
    created.expect(StatusCode::CREATED);
    let link = created.json()["path"].as_str().expect("chemin").to_owned();
    let link = link.strip_prefix(API_PREFIX).expect("préfixe").to_owned();
    let on = json!({ "enabled": true });
    let page = full
        .call(Method::PUT, "/download-page", &admin, Some(on))
        .await;
    page.expect(StatusCode::OK);
    let path = page.json()["path"].as_str().expect("chemin").to_owned();
    let slug = path.strip_prefix("/d/").expect("/d/…").to_owned();

    let public = [
        (Method::GET, link, StatusCode::OK),
        (
            Method::GET,
            format!("/download-pages/{slug}"),
            StatusCode::OK,
        ),
        (
            Method::POST,
            format!("/download-pages/{slug}/link"),
            StatusCode::CREATED,
        ),
    ];
    for (method, uri, expected) in public {
        let body = (method == Method::POST).then(|| json!({}));
        let resp = anonymous(&profile, method.clone(), &uri, body.clone()).await;
        assert!(not_mounted(&resp), "{method} {uri} : {}", resp.status);
        anonymous(&full, method, &uri, body).await.expect(expected);
    }
    let kept = profile.db.download_page(&scope).await.expect("réglage");
    assert!(kept.enabled, "réglage conservé");
    full.call(
        Method::DELETE,
        &format!("/agent-releases/{apk}"),
        &admin,
        None,
    )
    .await
    .expect(StatusCode::NO_CONTENT);
}

/// Catalogue limité à Windows x86_64 (DEV-04) ; le retrait reste possible pour toute version (C5).
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn le_catalogue_ne_montre_que_windows_x86_64_et_le_retrait_reste_possible() {
    let profile = profile_app().await;
    let full = app().await;
    let org = random_org();
    let user = random_user();
    let admin = profile.instance_admin_token(&org, &user, "owner");
    let full_admin = full.instance_admin_token(&org, &user, "owner");
    let windows = publish(
        &profile,
        &admin,
        "os_family=windows&arch=x86_64&file_name=rmm-agent.exe",
        "agent Windows x86_64 du profil",
    )
    .await;
    let mut others = Vec::new();
    for (os, arch) in [
        ("windows", "aarch64"),
        ("linux", "x86_64"),
        ("macos", "aarch64"),
    ] {
        let query = format!("os_family={os}&arch={arch}&file_name=rmm-agent");
        let content = format!("agent {os} {arch} hors profil");
        others.push(publish(&full, &full_admin, &query, &content).await);
    }

    let listed = profile.get("/agent-releases", &admin).await;
    listed.expect(StatusCode::OK);
    let items = listed.json()["items"].as_array().expect("liste").clone();
    assert!(items.iter().any(|item| item["id"] == json!(windows)));
    for item in &items {
        assert_eq!(item["os_family"], "windows", "{item}");
        assert_eq!(item["arch"], "x86_64", "{item}");
    }
    let complete = full.get("/agent-releases", &full_admin).await.json();
    let complete = complete["items"].as_array().expect("liste").clone();
    for id in others.iter().chain([&windows]) {
        assert!(
            complete.iter().any(|item| item["id"] == json!(id)),
            "{id} absente sans profil"
        );
    }

    let file = |id: &str| format!("/agent-releases/{id}/file");
    profile
        .get(&file(&windows), &admin)
        .await
        .expect(StatusCode::OK);
    for id in &others {
        profile
            .get(&file(id), &admin)
            .await
            .expect(StatusCode::NOT_FOUND);
        full.get(&file(id), &full_admin)
            .await
            .expect(StatusCode::OK);
    }
    for id in others.iter().chain([&windows]) {
        profile
            .call(
                Method::DELETE,
                &format!("/agent-releases/{id}"),
                &admin,
                None,
            )
            .await
            .expect(StatusCode::NO_CONTENT);
    }
}
