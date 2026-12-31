use ed25519_dalek::{Signer as _, SigningKey};
use serde_json::{Value, json};

use super::*;

/// Paire jetable, créée à chaque test.
fn throwaway() -> SigningKey {
    let mut seed = [0u8; 32];
    getrandom::fill(&mut seed).expect("aléa");
    SigningKey::from_bytes(&seed)
}

fn public(key: &SigningKey) -> String {
    hex::encode(key.verifying_key().to_bytes())
}

fn keys(current: &SigningKey, spare: &SigningKey) -> CertificationKeys {
    let text = format!("courante {}\nsecours {}\n", public(current), public(spare));
    CertificationKeys::parse(&text).expect("clés")
}

fn sign(key: &SigningKey, document: &str) -> SignedList {
    let signature = key.sign(format!("{DOMAIN}\n{document}").as_bytes());
    SignedList {
        document: document.to_owned(),
        signature: format!("v1:{}", hex::encode(signature.to_bytes())),
    }
}

fn entry() -> Value {
    json!({
        "certificate": "ESSAI-JETABLE",
        "server_version": "1.0.0",
        "version": "1.0.1",
        "os": "windows",
        "arch": "x86_64",
        "sha256": "ab".repeat(32),
        "state": "valid",
    })
}

fn document(key: &str) -> Value {
    json!({
        "number": 3,
        "issued_at": "2026-12-30T10:00:00Z",
        "key": key,
        "revoked_keys": [],
        "entries": [entry()],
    })
}

fn release() -> AgentRelease {
    AgentRelease {
        id: crate::AgentReleaseId(uuid::Uuid::new_v4()),
        version: "1.0.1".into(),
        os_family: OsFamily::Windows,
        arch: Arch::X86_64,
        kind: crate::repo::agent_updates::ReleaseKind::Binary,
        file_name: "rmm-agent.exe".into(),
        sha256: [0xab; 32],
        size: 1,
        notes: String::new(),
        update_signature: None,
        published_by: "test".into(),
        published_at: OffsetDateTime::UNIX_EPOCH,
        retired_at: None,
    }
}

#[test]
fn chaque_cle_signe_sous_son_nom() {
    let (current, spare) = (throwaway(), throwaway());
    let keys = keys(&current, &spare);
    for (key, signer) in [(&current, Signer::Current), (&spare, Signer::Spare)] {
        let signed = sign(key, &document(signer.name()).to_string());
        let list = keys.verify(&signed, &BTreeSet::new()).expect("liste");
        assert_eq!((list.signer, list.number), (signer, 3));
        assert!(list.certifies("1.0.0", &release()));
    }
    let borrowed = sign(&current, &document("secours").to_string());
    assert!(matches!(
        keys.verify(&borrowed, &BTreeSet::new()),
        Err(ListRefusal::InvalidDocument(_))
    ));
}

/// Liste écrite par `tools/release/sign-certified-agents.mjs`, avec des clés jetables dont la partie
/// privée n'a pas été gardée. `sign-certified-agents.test.mjs` vérifie le même fichier.
#[test]
fn la_liste_de_l_outil_est_acceptee() {
    let keys = CertificationKeys::parse(include_str!(
        "../../tests/fixtures/certified-agents/keys.txt"
    ))
    .expect("clés");
    let body = include_bytes!("../../tests/fixtures/certified-agents/list.json");
    let signed = SignedList::parse(body).expect("fichier");
    let list = keys.verify(&signed, &BTreeSet::new()).expect("liste");
    assert_eq!((list.signer, list.number), (Signer::Spare, 7));
    assert_eq!(list.revoked_keys, keys.current().into_iter().collect());
    assert!(list.certifies("1.0.0", &release()));
    // Les octets exacts sont signés : même un espace de plus est refusé.
    let mut altered = signed;
    altered.document.push(' ');
    assert_eq!(
        keys.verify(&altered, &BTreeSet::new()),
        Err(ListRefusal::BadSignature)
    );
}

#[test]
fn signature_fausse_illisible_ou_d_un_autre_usage_refusee() {
    let (current, spare) = (throwaway(), throwaway());
    let keys = keys(&current, &spare);
    let text = document("courante").to_string();
    let good = sign(&current, &text);
    let with = |signature: String| SignedList {
        document: text.clone(),
        signature,
    };
    let raw = |message: String| {
        format!(
            "v1:{}",
            hex::encode(current.sign(message.as_bytes()).to_bytes())
        )
    };
    for bad in [
        sign(&throwaway(), &text),
        with(String::new()),
        with(good.signature.replacen("v1:", "", 1)),
        with(good.signature.replacen("v1:", "v2:", 1)),
        with(format!("{}00", good.signature)),
        // Sans la ligne de domaine, ou avec celle des mises à jour (ADR 0044).
        with(raw(text.clone())),
        with(raw(format!("palmi-agent-update-v1\n{text}"))),
        SignedList {
            document: text.replace("1.0.1", "1.0.2"),
            signature: good.signature.clone(),
        },
    ] {
        assert_eq!(
            keys.verify(&bad, &BTreeSet::new()),
            Err(ListRefusal::BadSignature),
            "{bad:?}"
        );
    }
}

#[test]
fn seule_la_cle_de_secours_revoque_et_jamais_elle_meme() {
    let (current, spare) = (throwaway(), throwaway());
    let keys = keys(&current, &spare);
    let revoking = |key: &str, revoked: &SigningKey| {
        let mut document = document(key);
        document["revoked_keys"] = json!([public(revoked)]);
        document.to_string()
    };
    for (key, name, revoked) in [
        (&current, "courante", &spare),
        (&current, "courante", &current),
        (&spare, "secours", &spare),
    ] {
        assert_eq!(
            keys.verify(&sign(key, &revoking(name, revoked)), &BTreeSet::new()),
            Err(ListRefusal::ForbiddenRevocation)
        );
    }
    let list = keys
        .verify(
            &sign(&spare, &revoking("secours", &current)),
            &BTreeSet::new(),
        )
        .expect("révocation");
    // La clé révoquée ne signe plus rien ; la clé de secours continue.
    let by_current = sign(&current, &document("courante").to_string());
    assert_eq!(
        keys.verify(&by_current, &list.revoked_keys),
        Err(ListRefusal::RevokedKey)
    );
    let by_spare = sign(&spare, &document("secours").to_string());
    assert!(keys.verify(&by_spare, &list.revoked_keys).is_ok());
}

#[test]
fn un_document_signe_mais_mal_forme_est_refuse() {
    let (current, spare) = (throwaway(), throwaway());
    let keys = keys(&current, &spare);
    let changed = |change: &dyn Fn(&mut Value)| {
        let mut document = document("courante");
        change(&mut document);
        document.to_string()
    };
    let field = |name: &'static str, value: Value| {
        changed(&move |document| document["entries"][0][name] = value.clone())
    };
    for bad in [
        "{}".to_owned(),
        changed(&|d| d["number"] = json!(0)),
        changed(&|d| d["number"] = json!(MAX_NUMBER + 1)),
        changed(&|d| d["number"] = json!(-1)),
        changed(&|d| d["issued_at"] = json!("30/12/2026")),
        changed(&|d| d["inconnue"] = json!(true)),
        changed(&|d| d["entries"] = json!([entry(), entry()])),
        field("sha256", json!("AB".repeat(32))),
        field("sha256", json!("ab")),
        field("state", json!("inconnu")),
        field("os", json!("beos")),
        field("version", json!(" 1.0.1")),
        field("server_version", json!("")),
        field("certificate", json!(" ")),
        field("certificate", json!("A\nB")),
        field("inconnue", json!(1)),
    ] {
        assert!(
            matches!(
                keys.verify(&sign(&current, &bad), &BTreeSet::new()),
                Err(ListRefusal::InvalidDocument(_))
            ),
            "{bad}"
        );
    }
}

#[test]
fn la_mention_exige_le_couple_exact_et_un_certificat_valide() {
    let (current, spare) = (throwaway(), throwaway());
    let keys = keys(&current, &spare);
    let list = |state: &str| {
        let mut document = document("courante");
        document["entries"][0]["state"] = json!(state);
        keys.verify(&sign(&current, &document.to_string()), &BTreeSet::new())
            .expect("liste")
    };
    let valid = list("valid");
    assert!(valid.certifies("1.0.0", &release()));
    assert!(!valid.certifies("1.0.2", &release()), "autre serveur");
    for other in [
        AgentRelease {
            sha256: [0xac; 32],
            ..release()
        },
        AgentRelease {
            version: "1.0.2".into(),
            ..release()
        },
        AgentRelease {
            os_family: OsFamily::Linux,
            ..release()
        },
        AgentRelease {
            arch: Arch::Aarch64,
            ..release()
        },
    ] {
        assert!(!valid.certifies("1.0.0", &other), "{other:?}");
    }
    assert!(!list("withdrawn").certifies("1.0.0", &release()));
}

#[test]
fn la_liste_est_ancienne_au_dela_de_180_jours() {
    let (current, spare) = (throwaway(), throwaway());
    let list = keys(&current, &spare)
        .verify(
            &sign(&current, &document("courante").to_string()),
            &BTreeSet::new(),
        )
        .expect("liste");
    let limit = list.issued_at + STALE_AFTER;
    assert!(!list.is_stale(limit));
    assert!(list.is_stale(limit + Duration::seconds(1)));
    assert!(list.certifies("1.0.0", &release()), "la mention reste");
}

#[test]
fn le_fichier_importe_est_borne_et_strict() {
    let too_large = vec![b' '; MAX_LIST_BYTES + 1];
    assert_eq!(SignedList::parse(&too_large), Err(ListRefusal::TooLarge));
    for bad in [
        "",
        "{}",
        "[]",
        r#"{"document":"x"}"#,
        r#"{"document":"x","signature":"y","autre":1}"#,
    ] {
        assert_eq!(
            SignedList::parse(bad.as_bytes()),
            Err(ListRefusal::Unreadable),
            "{bad}"
        );
    }
}

#[test]
fn deux_cles_distinctes_ou_aucune() {
    let (current, spare) = (public(&throwaway()), public(&throwaway()));
    assert!(
        CertificationKeys::parse("# note\n\n")
            .expect("vide")
            .is_empty()
    );
    assert!(CertificationKeys::parse(&format!("courante {current}\nsecours {spare}")).is_ok());
    for bad in [
        format!("courante {current}"),
        format!("secours {spare}"),
        format!("courante {current}\nsecours {current}"),
        format!("courante {current}\ncourante {spare}"),
        format!("courante {current}\nautre {spare}"),
        format!("courante {current} reste\nsecours {spare}"),
        format!("courante abcd\nsecours {spare}"),
        format!("courante 01{}\nsecours {spare}", "00".repeat(31)),
    ] {
        assert!(CertificationKeys::parse(&bad).is_err(), "{bad}");
    }
}

/// Tant que l'éditeur n'a pas posé ses clés, aucune liste n'est acceptée. Le jour où il les pose, ce test
/// vérifie seulement que le fichier se lit.
#[test]
fn sans_cle_dans_l_image_toute_liste_est_refusee() {
    let embedded = CertificationKeys::parse(EMBEDDED_KEYS).expect("fichier du dépôt");
    let signed = sign(&throwaway(), &document("courante").to_string());
    let expected = if embedded.is_empty() {
        ListRefusal::NoKeys
    } else {
        ListRefusal::BadSignature
    };
    assert_eq!(embedded.verify(&signed, &BTreeSet::new()), Err(expected));
}
