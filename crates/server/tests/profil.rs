//! Profil d'instance certifié dans le vrai serveur (ADR 0049, lot 2 ; essais 26-b, 26-c, 27-c et 27-g) :
//! ce que la définition exclut n'est ni monté ni lancé sur aucun des deux écouteurs, même demandé par un
//! autre réglage. Le même serveur sans profil, sur la même base, sert de témoin.
//!
//! `#[ignore]` : exécuté dans le job `rust-db` ; sans `DATABASE_URL`, il échoue. Le contrôle des routes
//! écrites hors du contrat OpenAPI tourne sans base.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use std::collections::BTreeSet;
use std::path::Path;

use common::*;
use rmm_protocol::handshake::{AgentInfo, Arch, OsFamily};
use rmm_server_core::metrics::SCHEDULER_TICKS;
use rmm_server_core::repo::agent_updates::{
    CampaignTargets, NewAgentRelease, NewCampaign, ReleaseKind, UpdateTargetStatus,
};
use rmm_server_core::repo::deployments::new_download_token;
use rmm_server_core::store::PackageStore;

/// Remplace chaque paramètre du chemin par un identifiant inconnu.
fn concrete(path: &str) -> String {
    let segments: Vec<String> = path
        .split('/')
        .map(|segment| match segment.starts_with('{') {
            true => uuid::Uuid::new_v4().to_string(),
            false => segment.to_owned(),
        })
        .collect();
    segments.join("/")
}

/// Requête HTTPS sur l'écouteur agents, certificat épinglé. Rend le code de statut.
async fn agents_get(server: &Server, path: &str) -> u16 {
    let config = rmm_agent::tls::client_config(server.pin).expect("configuration TLS");
    let addr = server
        .agents_origin
        .strip_prefix("wss://")
        .expect("origine");
    let tcp = TcpStream::connect(addr).await.expect("connexion");
    let name = ServerName::try_from("127.0.0.1").expect("nom");
    let mut tls = tokio_rustls::TlsConnector::from(config)
        .connect(name, tcp)
        .await
        .expect("TLS épinglé");
    let request = format!("GET {path} HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n");
    tls.write_all(request.as_bytes()).await.expect("requête");
    let mut response = Vec::new();
    tokio::time::timeout(STEP, tls.read_to_end(&mut response))
        .await
        .expect("réponse dans les temps")
        .expect("réponse");
    let text = String::from_utf8_lossy(&response).into_owned();
    let status = text.split(' ').nth(1).and_then(|code| code.parse().ok());
    status.unwrap_or_else(|| panic!("réponse HTTP illisible : {text}"))
}

async fn operator_status(server: &Server, method: &str, path: &str, token: Option<&str>) -> u16 {
    http_raw(
        server.operator,
        method,
        path,
        token,
        &[TECH_IP],
        Some(json!({})),
    )
    .await
    .expect("requête HTTP")
    .0
}

/// Attend deux passages complets du planificateur du serveur en marche.
async fn scheduler_ran() {
    let ticks = || SCHEDULER_TICKS.get(&["ok"]) + SCHEDULER_TICKS.get(&["error"]);
    let start = ticks();
    tokio::time::timeout(STEP, async {
        while ticks() < start + 2 {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("planificateur en marche");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn le_profil_ne_monte_ni_ne_lance_les_fonctions_exclues() {
    let db = database().await;
    let org = organisation(&db, None).await;
    db.set_ai_access(&org.scope, true).await.expect("IA active");

    // Campagne d'avant l'activation : un ordre parti il y a deux jours, sans nouvelle de l'agent. Un
    // planificateur en marche le clôt au premier passage.
    let group = db
        .create_group(&org.scope, "Postes", ConsentMode::None)
        .await
        .expect("groupe");
    let (_, secret) = db
        .create_enrollment_token(
            &org.scope,
            NewEnrollmentToken {
                group_id: group.id,
                label: "jeton".into(),
                valid_for: time::Duration::hours(1),
                max_uses: 1,
            },
        )
        .await
        .expect("jeton");
    let mut key = [0u8; 32];
    getrandom::fill(&mut key).expect("aléa");
    let info = AgentInfo {
        agent_version: "0.1.0".into(),
        os: OsFamily::Windows,
        arch: Arch::X86_64,
        hostname: "PC-PROFIL".into(),
        os_version: "24H2".into(),
        capabilities: Vec::new(),
        on_probation: false,
    };
    let machine = db
        .enroll_agent(secret.expose(), &key, &info)
        .await
        .expect("enrôlement")
        .machine
        .id;
    let files = tempfile::tempdir().expect("répertoire");
    let store = PackageStore::open(files.path()).expect("dépôt");
    let mut upload = store.begin_upload(1024).await.expect("envoi");
    upload.write(b"nouvel agent").await.expect("écriture");
    let version = random_id("9.8.0-");
    db.publish_agent_release(
        &org.scope,
        NewAgentRelease {
            version: version.clone(),
            os_family: OsFamily::Windows,
            arch: Arch::X86_64,
            kind: ReleaseKind::Binary,
            file_name: "rmm-agent.exe".into(),
            notes: String::new(),
            update_signature: None,
        },
        upload.finish().await.expect("fichier"),
    )
    .await
    .expect("version");
    let campaign = db
        .create_agent_update_campaign(
            &org.scope,
            NewCampaign {
                name: "Avant l'activation".into(),
                version,
                targets: CampaignTargets::Group(group.id),
                batch_size: None,
                failure_threshold_percent: None,
                rollback_after_secs: None,
                deadline_hours: None,
            },
        )
        .await
        .expect("campagne")
        .id;
    let (token, hash) = new_download_token().expect("jeton");
    let now = time::OffsetDateTime::now_utc();
    let claimed = db
        .claim_update_targets(
            &org.scope,
            campaign,
            &[(machine, hash)],
            now - time::Duration::days(2),
            now + time::Duration::days(1),
        )
        .await
        .expect("réservation");
    assert_eq!(claimed.len(), 1);
    let binary = format!("/packages/agent/{campaign}/{machine}/{token}");
    let target = || async {
        let targets = db.list_agent_update_targets(&org.scope, campaign).await;
        targets.expect("cibles")[0].status
    };

    let settings = [
        ("RMM_MCP_RESOURCE", format!("{ISSUER}/mcp")),
        ("RMM_SCHEDULER_TICK_SECS", "1".to_owned()),
    ];
    let profile = Profile::cspn().expect("définition");
    let routes = profile.definition.server.clone();
    let server = Server::start_with_profile(&settings, Some(profile)).await;
    let owner = server.token(&org.id, "u-profil", "owner");
    for route in &routes.operator.excluded {
        let (method, path) = route.split_once(' ').expect("route");
        for token in [Some(owner.as_str()), None] {
            let status = operator_status(&server, method, &concrete(path), token).await;
            assert_eq!(status, 404, "{route}");
        }
    }
    for path in [
        "/healthz",
        "/readyz",
        "/api/v1/me",
        "/api/v1/agent-releases",
    ] {
        let status = operator_status(&server, "GET", path, Some(&owner)).await;
        assert_eq!(status, 200, "{path}");
    }
    assert_eq!(agents_get(&server, &binary).await, 404, "jeton valable");
    let package = concrete("/packages/{deployment}/{machine}/{token}");
    assert_eq!(agents_get(&server, &package).await, 403);
    scheduler_ran().await;
    assert_eq!(target().await, UpdateTargetStatus::Sent, "campagne intacte");
    server.stop().await;

    // Témoin : même base, mêmes réglages, sans profil.
    let server = Server::start_with(&settings).await;
    let owner = server.token(&org.id, "u-profil", "owner");
    assert_eq!(operator_status(&server, "POST", "/mcp", None).await, 401);
    for path in [
        "ai-access",
        "ai-actions",
        "agent-update-campaigns",
        "download-page",
    ] {
        let path = format!("/api/v1/{path}");
        let status = operator_status(&server, "GET", &path, Some(&owner)).await;
        assert_eq!(status, 200, "{path}");
    }
    let unknown = concrete("/packages/agent/{campaign}/{machine}/{token}");
    assert_eq!(agents_get(&server, &unknown).await, 403);
    scheduler_ran().await;
    assert_eq!(target().await, UpdateTargetStatus::Failed);
    server.stop().await;
}

/// Routes écrites à la main, hors du contrat OpenAPI : premier argument de `.route(…)` et de
/// `.route_service(…)` dans le code (tests exclus), et la route de la définition qu'il désigne.
const MANUAL_ROUTES: [(&str, &str); 5] = [
    ("LIVENESS_PATH", "GET /healthz"),
    ("READINESS_PATH", "GET /readyz"),
    ("MCP_PATH", "POST /mcp"),
    (
        "\"/packages/{deployment}/{machine}/{token}\"",
        "GET /packages/{deployment}/{machine}/{token}",
    ),
    (
        "RELEASE_PATH",
        "GET /packages/agent/{campaign}/{machine}/{token}",
    ),
];
/// Écouteur des métriques, sur une adresse interne : ni le plan opérateur, ni le plan agent.
const METRICS_ROUTE: &str = "METRICS_PATH";

fn manual_routes(dir: &Path, found: &mut BTreeSet<String>) {
    for entry in std::fs::read_dir(dir).expect("répertoire") {
        let path = entry.expect("entrée").path();
        if path.is_dir() {
            manual_routes(&path, found);
        } else if path.extension().is_some_and(|ext| ext == "rs") {
            let text = std::fs::read_to_string(&path).expect("source");
            let code = text.split("#[cfg(test)]\nmod ").next().unwrap_or_default();
            for call in [".route(", ".route_service("] {
                for rest in code.split(call).skip(1) {
                    let argument = rest.split(',').next().unwrap_or_default();
                    found.insert(argument.trim().to_owned());
                }
            }
        }
    }
}

/// Refus par défaut hors du contrat OpenAPI aussi : une route ajoutée à la main doit être classée.
/// `/agent` et `/relay` sont servis par la passerelle, sans routeur (lot 3).
#[test]
fn chaque_route_hors_du_contrat_est_classee() {
    let crates = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let mut found = BTreeSet::new();
    for name in ["server", "server-api", "server-tasks"] {
        manual_routes(&crates.join(name).join("src"), &mut found);
    }
    let mut known: BTreeSet<String> = MANUAL_ROUTES.map(|(code, _)| code.to_owned()).into();
    known.insert(METRICS_ROUTE.to_owned());
    assert_eq!(found, known, "route à classer dans profiles/cspn.json");

    let server = Profile::cspn().expect("définition").definition.server;
    let declared: BTreeSet<&str> = [&server.operator, &server.agent]
        .into_iter()
        .flat_map(|lists| lists.included.iter().chain(&lists.excluded))
        .map(String::as_str)
        .filter(|route| !route.contains(rmm_server_api::API_PREFIX))
        .filter(|route| !["GET /agent", "GET /relay"].contains(route))
        .collect();
    assert_eq!(declared, MANUAL_ROUTES.map(|(_, route)| route).into());
}
