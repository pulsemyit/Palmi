//! Marque d'activation du profil d'instance (ADR 0049 § 4, essai P-d et choix C3) dans le vrai serveur :
//! démarrage refusé sans préparation, entrée et sortie inscrites au journal de l'instance, et produit
//! inchangé sans la variable.
//!
//! Un seul test : la marque vaut pour toute la base. `#[ignore]` : exécuté dans le job `rust-db` ; sans
//! `DATABASE_URL`, il échoue.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use common::*;

/// Démarre avec ce profil et rend le refus. La configuration ne porte que la base : le contrôle passe
/// avant tout le reste.
async fn refusal(profile: Profile) -> String {
    let data = tempfile::tempdir().expect("répertoire");
    let url = std::env::var("DATABASE_URL").expect("DATABASE_URL");
    let vars = [
        ("DATABASE_URL", url),
        ("RMM_DATA_DIR", data.path().display().to_string()),
        ("RMM_CONSOLE_API_DISABLED", "true".to_owned()),
        ("RMM_AGENT_LISTEN", "127.0.0.1:0".to_owned()),
        ("RMM_OPERATOR_LISTEN", "127.0.0.1:0".to_owned()),
    ];
    let mut config = AppConfig::from_lookup(|name| {
        vars.iter()
            .find(|(key, _)| *key == name)
            .map(|(_, value)| value.clone())
    })
    .expect("configuration");
    config.profile = Some(profile);
    let listeners = rmm_server::Listeners {
        agent: None,
        operator: None,
        metrics: None,
    };
    let run = rmm_server::run_with_listeners(config, listeners, CancellationToken::new());
    tokio::time::timeout(STEP, run)
        .await
        .expect("refus immédiat")
        .expect_err("démarrage refusé")
        .to_string()
}

/// Entrées du journal de l'instance qui citent cette marque, de la plus ancienne à la plus récente.
async fn trace(pool: &sqlx::PgPool, mark: uuid::Uuid) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT action FROM rmm.instance_audit_log WHERE action LIKE 'instance.profile.%' \
         AND details->>'mark_id' = $1 ORDER BY id",
    )
    .bind(mark.to_string())
    .fetch_all(pool)
    .await
    .expect("journal de l'instance")
}

async fn count(pool: &sqlx::PgPool, sql: &str) -> i64 {
    sqlx::query_scalar(sql)
        .fetch_one(pool)
        .await
        .expect("compte")
}

/// Statut de `GET /me` avec ce jeton.
async fn me(server: &Server, token: &str) -> u16 {
    server.api("GET", "/me", token, TECH_IP, None).await.0
}

const PROFILE_EVENTS: &str =
    "SELECT count(*) FROM rmm.instance_audit_log WHERE action LIKE 'instance.profile.%'";
const MARKS: &str = "SELECT count(*) FROM rmm.instance_profile_marks";
const OPEN_MARKS: &str = "SELECT count(*) FROM rmm.instance_profile_marks WHERE closed_at IS NULL";

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn la_marque_ouvre_le_profil_et_sa_sortie_est_tracee() {
    let db = database().await;
    let pool = raw_pool().await;
    let org = organisation(&db, None).await;
    let cspn = || Profile::cspn().expect("définition");

    // Une marque laissée par un autre binaire de test serait fermée ici.
    Server::start().await.stop().await;
    let events = count(&pool, PROFILE_EVENTS).await;
    let marks = count(&pool, MARKS).await;

    // Sans la variable et sans marque : rien n'est écrit, un jeton ancien reste admis.
    let server = Server::start().await;
    let earlier = time::OffsetDateTime::now_utc() - time::Duration::minutes(2);
    let old = server.token_issued_at(&org.id, "u-marque", "owner", earlier);
    assert_eq!(me(&server, &old).await, 200);
    server.stop().await;
    assert_eq!(count(&pool, PROFILE_EVENTS).await, events);
    assert_eq!(count(&pool, MARKS).await, marks);

    // Profil sans préparation, puis préparé pour une autre révision ou une autre empreinte : refus (C3).
    let message = refusal(cspn()).await;
    assert!(message.contains("instance non préparée"), "{message}");
    assert!(message.contains("console-admin profile"), "{message}");
    let mut other_revision = cspn();
    other_revision.definition.revision += 1;
    let mut other_digest = cspn();
    other_digest.digest = "0".repeat(64);
    for other in [other_revision, other_digest] {
        let mark = prepare(&pool, &other).await;
        let message = refusal(cspn()).await;
        assert!(message.contains("autre définition"), "{message}");
        assert!(trace(&pool, mark).await.is_empty(), "aucune entrée tracée");
    }

    // Préparée : entrée inscrite une seule fois, même après un redémarrage.
    let mark = prepare(&pool, &cspn()).await;
    for _ in 0..2 {
        let db = database().await;
        let server = Server::start_as_is(db, &[], Some(cspn())).await;
        // Jeton d'une session d'avant la préparation : refusé ; jeton neuf : admis.
        let old = server.token_issued_at(&org.id, "u-marque", "owner", earlier);
        assert_eq!(me(&server, &old).await, 401);
        let fresh = server.token(&org.id, "u-marque", "owner");
        assert_eq!(me(&server, &fresh).await, 200);
        server.stop().await;
        assert_eq!(trace(&pool, mark).await, ["instance.profile.entered"]);
    }

    // Sortie : variable retirée, une seule trace, puis retour refusé sans nouvelle préparation (P-d).
    for _ in 0..2 {
        Server::start().await.stop().await;
        assert_eq!(
            trace(&pool, mark).await,
            ["instance.profile.entered", "instance.profile.exited"]
        );
        assert_eq!(count(&pool, OPEN_MARKS).await, 0);
    }
    let message = refusal(cspn()).await;
    assert!(message.contains("instance non préparée"), "{message}");
}
