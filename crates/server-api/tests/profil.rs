//! Définition du profil d'instance (ADR 0049 § 1) : refus par défaut. Chaque route de l'API est déclarée
//! incluse ou exclue ; une route ajoutée sans décision fait échouer ce test. Sans base de données.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

use std::collections::BTreeSet;

use rmm_server_api::{API_PREFIX, mounted_routes};
use rmm_server_core::Profile;

/// Routes de l'API parmi celles de la définition (les sondes et `/mcp` ont leur propre test, dans
/// `rmm-server`).
fn api_routes(routes: &[String]) -> BTreeSet<String> {
    routes
        .iter()
        .filter(|route| route.contains(API_PREFIX))
        .cloned()
        .collect()
}

#[test]
fn chaque_route_de_l_api_est_declaree_incluse_ou_exclue() {
    let mounted: BTreeSet<String> = mounted_routes(None).into_iter().collect();
    assert!(mounted.len() >= 30, "{} routes seulement", mounted.len());
    let routes = Profile::cspn()
        .expect("définition")
        .definition
        .server
        .operator;
    let declared = &api_routes(&routes.included) | &api_routes(&routes.excluded);
    let undecided: Vec<_> = mounted.difference(&declared).collect();
    let stale: Vec<_> = declared.difference(&mounted).collect();
    assert!(
        undecided.is_empty() && stale.is_empty(),
        "crates/server-core/profiles/cspn.json : à décider {undecided:?}, disparues {stale:?}"
    );
}

#[test]
fn le_profil_monte_exactement_les_routes_incluses() {
    let mut profile = Profile::cspn().expect("définition");
    let mounted: BTreeSet<String> = mounted_routes(Some(&profile)).into_iter().collect();
    let included = api_routes(&profile.definition.server.operator.included);
    assert_eq!(mounted, included);

    // Refus par défaut : une route oubliée par la définition n'est pas montée.
    let operator = &mut profile.definition.server.operator;
    operator.included.retain(|route| route != "GET /api/v1/me");
    let mounted = mounted_routes(Some(&profile));
    assert!(!mounted.contains(&"GET /api/v1/me".to_owned()));
    assert_eq!(mounted.len(), included.len() - 1);
}
