//! Divergence de profil entre Caddy et rmm-server (ADR 0049 § 3, essai P-b, moitié rmm-server ; celle de la
//! console : `apps/console/tests/unit/proxy-profile.spec.ts`).

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use std::net::SocketAddr;

use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{Request, StatusCode};
use common::*;
use rmm_server_core::Profile;
use rmm_server_core::profile::PROXY_PROFILE_HEADER;
use serde_json::{Value, json};
use tower::ServiceExt as _;

/// Ouvre l'écran « Serveur » : `announced` est le profil posé par le proxy.
async fn status(app: &TestApp, peer: &str, announced: Option<&str>, token: &str) -> StatusCode {
    let mut request = Request::builder()
        .uri("/instance/status")
        .header("authorization", format!("Bearer {token}"))
        .header("x-forwarded-for", PEER);
    if let Some(value) = announced {
        request = request.header(PROXY_PROFILE_HEADER, value);
    }
    let mut request = request.body(Body::empty()).expect("requête");
    request
        .extensions_mut()
        .insert(ConnectInfo(SocketAddr::new(ip(peer), 40_000)));
    let response = app.router.clone().oneshot(request).await;
    response.expect("le routeur répond toujours").status()
}

/// Entrées du journal de l'instance, de la plus récente à la plus ancienne.
async fn entries(app: &TestApp, token: &str) -> Vec<Value> {
    let resp = app
        .get(
            "/instance/audit?action=instance.profile.diverged&limit=200",
            token,
        )
        .await;
    resp.expect(StatusCode::OK);
    resp.json()["items"].as_array().expect("entrées").clone()
}

/// Un seul test : le journal de l'instance est commun, et ce fichier est le seul à y écrire cette action.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn p_b_un_profil_different_de_celui_de_caddy_est_inscrit_une_fois() {
    let profile = Profile::cspn().expect("définition");
    let label = profile.label();
    let org = random_org();

    let app = profile_app_with_proxy(Some(profile)).await;
    let admin = app.instance_admin_token(&org, &random_user(), "owner");
    let mut count = entries(&app, &admin).await.len();
    // Même profil, puis en-tête d'un pair qui n'est pas le proxy, puis appel d'un simple propriétaire.
    let owner = app.token(&org, &random_user(), "owner");
    for (peer, announced, token, expected) in [
        (PROXY, Some(label.as_str()), &admin, StatusCode::OK),
        (PEER, Some("cspn/999"), &admin, StatusCode::OK),
        (PROXY, Some("cspn/999"), &owner, StatusCode::FORBIDDEN),
    ] {
        assert_eq!(status(&app, peer, announced, token).await, expected);
        assert_eq!(entries(&app, &admin).await.len(), count, "{announced:?}");
    }
    // Caddy sans profil, puis d'une autre révision : une entrée chacun, même relu.
    for (announced, proxy) in [(None, "aucun"), (Some("cspn/999"), "cspn/999")] {
        for _ in 0..3 {
            assert_eq!(status(&app, PROXY, announced, &admin).await, StatusCode::OK);
        }
        count += 1;
        let found = entries(&app, &admin).await;
        assert_eq!(found.len(), count, "{announced:?}");
        assert_eq!(found[0]["outcome"], "failure");
        assert_eq!(found[0]["actor_id"], "system:profile");
        assert_eq!(
            found[0]["details"],
            json!({ "component": "rmm-server", "profile": label, "proxy": proxy })
        );
    }

    // rmm-server sans profil : rien tant que Caddy n'en annonce pas (P-c), une entrée sinon.
    let app = profile_app_with_proxy(None).await;
    let admin = app.instance_admin_token(&org, &random_user(), "owner");
    assert_eq!(status(&app, PROXY, None, &admin).await, StatusCode::OK);
    assert_eq!(entries(&app, &admin).await.len(), count);
    assert_eq!(
        status(&app, PROXY, Some(&label), &admin).await,
        StatusCode::OK
    );
    let found = entries(&app, &admin).await;
    assert_eq!(found.len(), count + 1);
    assert_eq!(found[0]["details"]["profile"], "aucun");
    assert_eq!(found[0]["details"]["proxy"], label);
}
