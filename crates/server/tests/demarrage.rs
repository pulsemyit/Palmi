//! Démarrage du binaire refusé sans JWKS de la console (pas de base nécessaire : la configuration
//! est lue avant toute connexion).

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

use std::process::Command;

fn serve(vars: &[(&str, &str)]) -> std::process::Output {
    run(&["serve"], vars)
}

fn run(args: &[&str], vars: &[(&str, &str)]) -> std::process::Output {
    let mut command = Command::new(env!("CARGO_BIN_EXE_rmm-server"));
    command.args(args).env_clear();
    for (name, value) in vars {
        command.env(name, value);
    }
    command.output().expect("lancement de rmm-server")
}

#[test]
fn sans_jwks_le_serveur_refuse_de_demarrer_avec_un_message_clair() {
    let output = serve(&[("DATABASE_URL", "postgres://rmm:mdp-de-test@127.0.0.1:1/rmm")]);
    assert!(!output.status.success(), "code de sortie non nul attendu");
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("RMM_CONSOLE_JWKS_URL"), "{stderr}");
    assert!(stderr.contains("RMM_CONSOLE_API_DISABLED"), "{stderr}");
    assert!(
        !stderr.contains("mdp-de-test"),
        "aucun secret dans le message"
    );
}

#[test]
fn la_desactivation_contradictoire_est_refusee() {
    let output = serve(&[
        ("DATABASE_URL", "postgres://rmm:mdp-de-test@127.0.0.1:1/rmm"),
        ("RMM_CONSOLE_API_DISABLED", "true"),
        ("RMM_CONSOLE_JWKS_URL", "http://console:3000/api/auth/jwks"),
        ("RMM_JWT_ISSUER", "http://console:3000"),
    ]);
    assert!(!output.status.success());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("RMM_CONSOLE_API_DISABLED"), "{stderr}");
}

/// Profil d'instance (ADR 0049, essais P-a, 26-d et 27-a) : le binaire refuse de démarrer, `serve` comme
/// les sous-commandes, et nomme la variable sans citer sa valeur.
#[test]
fn le_profil_d_instance_refuse_le_demarrage_du_binaire() {
    let cases: [(&[(&str, &str)], &str); 5] = [
        (&[("RMM_PROFILE", "cspn")], "profil incomplet"),
        (&[("RMM_PROFILE", "valeur-temoin")], "RMM_PROFILE invalide"),
        (
            &[
                ("RMM_PROFILE", "cspn"),
                ("RMM_MCP_RESOURCE", "valeur-temoin"),
            ],
            "RMM_MCP_RESOURCE interdite",
        ),
        (
            &[
                ("RMM_PROFILE", "cspn"),
                ("RMM_AUDIT_EXPORT_ADDRESS", "valeur-temoin"),
            ],
            "RMM_AUDIT_EXPORT_ADDRESS interdite",
        ),
        (
            &[("RMM_PROFILE", "cspn"), ("RMM_HOSTING_MODE", "hosted")],
            "RMM_HOSTING_MODE interdite",
        ),
    ];
    let commands: [&[&str]; 3] = [
        &["serve"],
        &["cert-fingerprint"],
        &["purge-retention", "--dry-run"],
    ];
    for (vars, expected) in cases {
        for args in commands {
            let output = run(args, vars);
            assert_eq!(output.status.code(), Some(1), "{args:?} {vars:?}");
            let stderr = String::from_utf8_lossy(&output.stderr);
            assert!(stderr.contains(expected), "{args:?} : {stderr}");
            assert!(!stderr.contains("valeur-temoin"), "{args:?} : {stderr}");
        }
    }
}
