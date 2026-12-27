//! `RMM_AUDIT_RETENTION_DAYS` est **appliquée** par le binaire démarré, pas seulement lue et
//! affichée (issue #30) : `rmm-server serve` lance la purge de l'historique avec la durée réglée. Ce
//! que la purge supprime est vérifié dans `crates/server-tasks/tests/purge_planifiee.rs`.
//!
//! Marqué `#[ignore]` : exécuté par `cargo test -p rmm-server -- --ignored` dans le job à services
//! PostgreSQL ; sans `DATABASE_URL`, il échoue (jamais de réussite à vide).

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

use serde_json::Value;

/// Autre que le défaut (365) : c'est bien le réglage qui est appliqué.
const RETENTION_DAYS: u64 = 37;

/// Serveur arrêté à la fin du test, réussi ou non.
struct Serve(Child);

impl Drop for Serve {
    fn drop(&mut self) {
        if let Err(error) = self.0.kill().and_then(|()| self.0.wait()) {
            eprintln!("arrêt de rmm-server : {error}");
        }
    }
}

#[test]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
fn le_serveur_demarre_applique_la_retention_reglee() {
    let url = std::env::var("DATABASE_URL")
        .expect("DATABASE_URL absent : ce test tourne dans le job rust-db (services: [postgres])");
    let data = tempfile::tempdir().expect("répertoire");
    let mut child = Command::new(env!("CARGO_BIN_EXE_rmm-server"))
        .arg("serve")
        .env_clear()
        .env("DATABASE_URL", url)
        .env("RMM_CONSOLE_API_DISABLED", "true")
        .env("RMM_AGENT_LISTEN", "127.0.0.1:0")
        .env("RMM_OPERATOR_LISTEN", "127.0.0.1:0")
        .env("RMM_AGENT_TLS_HOSTNAMES", "127.0.0.1")
        .env("RMM_DATA_DIR", data.path())
        .env("RMM_AUDIT_RETENTION_DAYS", RETENTION_DAYS.to_string())
        .stdout(Stdio::piped())
        .spawn()
        .expect("lancement de rmm-server");
    let stdout = child.stdout.take().expect("journal du serveur");
    let _serve = Serve(child);

    // Journal lu à part : l'attente reste bornée même si le serveur se tait.
    let (sender, purges) = mpsc::channel();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            let event: Value = serde_json::from_str(&line).unwrap_or_default();
            if event["fields"]["message"] == "purge de l'historique"
                && sender
                    .send(event["fields"]["retention_days"].clone())
                    .is_err()
            {
                return;
            }
        }
    });
    let applied = purges
        .recv_timeout(Duration::from_secs(30))
        .expect("aucune purge lancée par le serveur démarré");
    assert_eq!(applied, RETENTION_DAYS);
}
