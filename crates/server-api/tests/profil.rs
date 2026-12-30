//! Définition du profil d'instance (ADR 0049 § 1) : refus par défaut. Chaque route de l'API est déclarée
//! incluse ou exclue ; une route ajoutée sans décision fait échouer ce test. Sans base de données.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

use std::collections::BTreeSet;

use rmm_server_core::Profile;

const API_PREFIX: &str = "/api/v1";

#[test]
fn chaque_route_de_l_api_est_declaree_incluse_ou_exclue() {
    let spec: serde_json::Value =
        serde_json::from_str(&rmm_server_api::openapi_json()).expect("contrat JSON");
    let mut mounted = BTreeSet::new();
    for (path, item) in spec["paths"].as_object().expect("chemins") {
        for method in item.as_object().expect("opérations").keys() {
            if ["get", "post", "put", "patch", "delete"].contains(&method.as_str()) {
                mounted.insert(format!("{} {API_PREFIX}{path}", method.to_uppercase()));
            }
        }
    }
    assert!(mounted.len() >= 30, "{} routes seulement", mounted.len());

    let routes = Profile::cspn()
        .expect("définition")
        .definition
        .server
        .operator;
    let declared: BTreeSet<String> = routes
        .included
        .into_iter()
        .chain(routes.excluded)
        .filter(|route| route.contains(API_PREFIX))
        .collect();
    let undecided: Vec<_> = mounted.difference(&declared).collect();
    let stale: Vec<_> = declared.difference(&mounted).collect();
    assert!(
        undecided.is_empty() && stale.is_empty(),
        "crates/server-core/profiles/cspn.json : à décider {undecided:?}, disparues {stale:?}"
    );
}
