//! Liste signée des versions d'agent certifiées (ADR 0049 § 7, lot 8 ; essais 27-l, 27-m et 27-s) : import par
//! la console, mention de chaque version publiée, révocation, trace au journal de l'instance, contrôle au
//! démarrage. Clés jetables, créées par chaque essai ; vraie base.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use axum::http::{Method, StatusCode};
use common::*;
use ed25519_dalek::{Signer, SigningKey};
use rmm_server_core::audit::{InstanceAuditEntry, InstanceAuditor};
use rmm_server_core::certified_agents::{CertificationKeys, DOMAIN, ListRefusal, MAX_LIST_BYTES};
use rmm_server_core::repo::certified_agents::StoredList;
use rmm_server_core::store::sha256_hex;
use rmm_server_core::{AuditFilter, OrgId, Outcome, PageRequest};
use serde_json::{Value, json};
use tokio::sync::{Mutex, MutexGuard};
use uuid::Uuid;

const SERVER_VERSION: &str = env!("CARGO_PKG_VERSION");
const IMPORT: &str = "agent_certification.import";
const VERIFY: &str = "agent_certification.verify";
const URI: &str = "/agent-certification";
const DAY: i64 = 24 * 3600;

/// La liste est unique sur l'instance : un essai à la fois.
static INSTANCE: Mutex<()> = Mutex::const_new(());

fn throwaway() -> SigningKey {
    let mut seed = [0u8; 32];
    getrandom::fill(&mut seed).expect("aléa");
    SigningKey::from_bytes(&seed)
}

fn public(key: &SigningKey) -> String {
    sha256_hex(&key.verifying_key().to_bytes())
}

/// Paires jetables de l'éditeur.
struct Editor {
    current: SigningKey,
    spare: SigningKey,
}

impl Editor {
    fn new() -> Self {
        Self {
            current: throwaway(),
            spare: throwaway(),
        }
    }

    fn keys(&self) -> CertificationKeys {
        CertificationKeys::parse(&format!(
            "courante {}\nsecours {}",
            public(&self.current),
            public(&self.spare)
        ))
        .expect("clés")
    }

    /// Fichier signé par `key`, sous le nom qui est le sien.
    fn list(&self, key: &SigningKey, number: u64, revoked: &[String], entries: &Value) -> Vec<u8> {
        self.list_issued(key, number, revoked, entries, 0)
    }

    fn list_issued(
        &self,
        key: &SigningKey,
        number: u64,
        revoked: &[String],
        entries: &Value,
        age_secs: i64,
    ) -> Vec<u8> {
        let name = if public(key) == public(&self.spare) {
            "secours"
        } else {
            "courante"
        };
        let issued_at = time::OffsetDateTime::now_utc() - time::Duration::seconds(age_secs);
        let issued_at = issued_at
            .format(&time::format_description::well_known::Rfc3339)
            .expect("date");
        let document = json!({
            "number": number,
            "issued_at": issued_at,
            "key": name,
            "revoked_keys": revoked,
            "entries": entries,
        })
        .to_string();
        signed(key, &document)
    }
}

fn signed(key: &SigningKey, document: &str) -> Vec<u8> {
    let signature = key
        .sign(format!("{DOMAIN}\n{document}").as_bytes())
        .to_bytes();
    let (r, s) = signature.split_at(32);
    let half = |part: &[u8]| sha256_hex(&part.try_into().expect("32 octets"));
    json!({ "document": document, "signature": format!("v1:{}{}", half(r), half(s)) })
        .to_string()
        .into_bytes()
}

fn entry(version: &str, sha256: &str, state: &str) -> Value {
    json!({
        "certificate": "ESSAI-JETABLE",
        "server_version": SERVER_VERSION,
        "version": version,
        "os": "windows",
        "arch": "x86_64",
        "sha256": sha256,
        "state": state,
    })
}

fn random_version() -> String {
    format!("9.7.0-{}", &Uuid::new_v4().simple().to_string()[..12])
}

struct Bench {
    app: TestApp,
    editor: Editor,
    org: OrgId,
    user: String,
    admin: String,
    pool: sqlx::PgPool,
    _alone: MutexGuard<'static, ()>,
}

/// Instance dans le profil, sans liste ni révocation.
async fn bench() -> Bench {
    let alone = INSTANCE.lock().await;
    let editor = Editor::new();
    let app = profile_app_with_keys(editor.keys()).await;
    let url = std::env::var("DATABASE_URL").expect("DATABASE_URL");
    let pool = sqlx::PgPool::connect(&url).await.expect("connexion");
    sqlx::query("TRUNCATE rmm.certified_agents_list, rmm.certified_agents_revoked_keys")
        .execute(&pool)
        .await
        .expect("remise à zéro");
    let (org, user) = (random_org(), random_user());
    let admin = app.instance_admin_token(&org, &user, "owner");
    Bench {
        app,
        editor,
        org,
        user,
        admin,
        pool,
        _alone: alone,
    }
}

impl Bench {
    async fn import(&self, body: Vec<u8>) -> Resp {
        self.app.call_raw(Method::PUT, URI, &self.admin, body).await
    }

    async fn refused(&self, body: Vec<u8>, status: StatusCode, code: &str) {
        let resp = self.import(body).await;
        resp.expect(status);
        assert_eq!(resp.code(), code);
        let last = self.audit(IMPORT, &self.user).await;
        let last = last.first().expect("refus tracé");
        assert_eq!(last.outcome, Outcome::Failure);
        assert_eq!(last.details["reason"], code);
    }

    /// Journal de l'instance, du plus récent au plus ancien.
    async fn audit(&self, action: &str, actor: &str) -> Vec<InstanceAuditEntry> {
        let filter = AuditFilter {
            action: Some(action.to_owned()),
            actor_id: Some(actor.to_owned()),
            ..AuditFilter::default()
        };
        self.app
            .db
            .list_instance_audit(&InstanceAuditor::system(), &filter, PageRequest::first(50))
            .await
            .expect("journal de l'instance")
            .items
    }

    /// Publie un binaire ; rend le SHA-256 que rmm-server en a calculé.
    async fn publish(&self, version: &str, content: &str) -> String {
        let uri = format!(
            "/agent-releases?version={version}&os_family=windows&arch=x86_64&file_name=rmm-agent.exe"
        );
        let resp = self
            .app
            .call_raw(Method::PUT, &uri, &self.admin, content.into())
            .await;
        resp.expect(StatusCode::CREATED);
        resp.json()["sha256"].as_str().expect("sha256").to_owned()
    }

    async fn catalogue(&self) -> Value {
        let resp = self.app.get("/agent-releases", &self.admin).await;
        resp.expect(StatusCode::OK);
        resp.json()
    }

    async fn certified(&self, version: &str) -> bool {
        let catalogue = self.catalogue().await;
        let items = catalogue["items"].as_array().expect("liste");
        let found = items.iter().find(|item| item["version"] == version);
        found.expect("version publiée")["certified"]
            .as_bool()
            .expect("mention")
    }

    async fn number(&self) -> Value {
        self.catalogue().await["certification"]["list"]["number"].clone()
    }
}

/// 27-l et 27-m : aucune mention sans liste ; une liste refusée laisse la précédente en place.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn seule_une_liste_valable_donne_la_mention() {
    let bench = bench().await;
    let editor = &bench.editor;
    let (good, twin) = (random_version(), random_version());
    let sha256 = bench.publish(&good, "binaire certifié").await;
    // 27-m : même numéro qu'une version certifiée, autre binaire.
    bench.publish(&twin, "autre binaire").await;
    let entries = json!([
        entry(&good, &sha256, "valid"),
        entry(&twin, &sha256, "valid"),
    ]);

    let certification = bench.catalogue().await["certification"].clone();
    assert_eq!(
        certification,
        json!({ "keys_available": true, "list": null, "list_refused": false })
    );
    assert!(!bench.certified(&good).await, "sans liste");

    let first = editor.list(&editor.current, 5, &[], &entries);
    let accepted = bench.import(first.clone()).await;
    accepted.expect(StatusCode::OK);
    assert_eq!(accepted.json()["list"]["number"], 5);
    assert_eq!(accepted.json()["list"]["stale"], false);
    assert!(bench.certified(&good).await);
    assert!(!bench.certified(&twin).await, "empreinte différente");
    let trace = bench.audit(IMPORT, &bench.user).await;
    assert_eq!(trace.len(), 1);
    assert_eq!(trace[0].outcome, Outcome::Success);
    assert_eq!(trace[0].details["number"], 5);
    assert_eq!(trace[0].details["key"], "courante");

    let withdrawn = json!([entry(&good, &sha256, "withdrawn")]);
    let mut altered: Value = serde_json::from_slice(&first).expect("JSON");
    let document = altered["document"].as_str().expect("document");
    altered["document"] = json!(document.replace("\"number\":5", "\"number\":9"));
    let bad = StatusCode::BAD_REQUEST;
    for (body, status, code) in [
        (
            altered.to_string().into_bytes(),
            bad,
            "certified_list_bad_signature",
        ),
        (
            editor.list(&throwaway(), 9, &[], &entries),
            bad,
            "certified_list_bad_signature",
        ),
        (b"pas une liste".to_vec(), bad, "certified_list_unreadable"),
        (signed(&editor.current, "{}"), bad, "certified_list_invalid"),
        (
            vec![b' '; MAX_LIST_BYTES + 1],
            StatusCode::PAYLOAD_TOO_LARGE,
            "certified_list_too_large",
        ),
        (
            editor.list(&editor.current, 4, &[], &withdrawn),
            StatusCode::CONFLICT,
            "certified_list_older",
        ),
        (
            editor.list(&editor.current, 5, &[], &withdrawn),
            StatusCode::CONFLICT,
            "certified_list_older",
        ),
    ] {
        bench.refused(body, status, code).await;
        assert_eq!(bench.number().await, 5, "{code}");
        assert!(bench.certified(&good).await, "{code}");
    }
    // La même liste, déposée deux fois, n'est pas une erreur.
    bench.import(first).await.expect(StatusCode::OK);

    // Certificat retiré.
    let retired = editor.list(&editor.current, 6, &[], &withdrawn);
    bench.import(retired).await.expect(StatusCode::OK);
    assert!(!bench.certified(&good).await, "certificat retiré");
}

/// 27-l : une ligne modifiée en base ne crée pas de mention, ni en marche, ni au démarrage suivant.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_liste_alteree_en_base_ne_certifie_rien() {
    let bench = bench().await;
    let editor = &bench.editor;
    let keys = editor.keys();
    let version = random_version();
    let sha256 = bench.publish(&version, "binaire").await;
    let system = "system:agent_certification";
    let absent = bench.app.db.check_certified_list(&keys).await;
    assert_eq!(absent.expect("contrôle"), StoredList::Absent);

    let withdrawn = json!([entry(&version, &sha256, "withdrawn")]);
    let list = editor.list(&editor.current, 1, &[], &withdrawn);
    bench.import(list).await.expect(StatusCode::OK);
    let valid = bench.app.db.check_certified_list(&keys).await;
    assert!(valid.expect("contrôle").valid().is_some());
    let before = bench.audit(VERIFY, system).await.len();

    sqlx::query(
        "UPDATE rmm.certified_agents_list SET document = replace(document, 'withdrawn', 'valid')",
    )
    .execute(&bench.pool)
    .await
    .expect("altération");
    assert!(!bench.certified(&version).await);
    let certification = bench.catalogue().await["certification"].clone();
    assert_eq!(certification["list_refused"], true);
    assert_eq!(certification["list"], Value::Null);

    let refused = bench.app.db.check_certified_list(&keys).await;
    assert_eq!(
        refused.expect("contrôle"),
        StoredList::Refused(ListRefusal::BadSignature)
    );
    let trace = bench.audit(VERIFY, system).await;
    assert_eq!(trace.len(), before + 1);
    assert_eq!(trace[0].outcome, Outcome::Failure);
    assert_eq!(trace[0].details["reason"], "certified_list_bad_signature");

    // Une liste valable la remplace, quel que soit le numéro qu'annonçait la ligne altérée.
    let entries = json!([entry(&version, &sha256, "valid")]);
    let list = editor.list(&editor.current, 1, &[], &entries);
    bench.import(list).await.expect(StatusCode::OK);
    assert!(bench.certified(&version).await);
}

/// 27-s : clé remplacée mais non révoquée, acceptée ; clé révoquée, refusée, y compris après un numéro très
/// élevé posé par qui l'aurait volée.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_cle_revoquee_ne_signe_plus() {
    let bench = bench().await;
    let editor = &bench.editor;
    let version = random_version();
    let sha256 = bench.publish(&version, "binaire").await;
    let entries = json!([entry(&version, &sha256, "valid")]);
    let revoked = [public(&editor.current)];

    let by_spare = editor.list(&editor.spare, 1, &[], &entries);
    bench.import(by_spare).await.expect(StatusCode::OK);
    let replaced = editor.list(&editor.current, 2, &[], &entries);
    bench.import(replaced).await.expect(StatusCode::OK);
    assert!(bench.certified(&version).await, "clé remplacée");

    // La clé courante ne révoque pas la clé de secours.
    let takeover = editor.list(&editor.current, 3, &[public(&editor.spare)], &entries);
    let (bad, forbidden) = (
        StatusCode::BAD_REQUEST,
        "certified_list_forbidden_revocation",
    );
    bench.refused(takeover, bad, forbidden).await;

    let high = (1 << 53) - 1;
    let blocking = editor.list(&editor.current, high, &[], &entries);
    bench.import(blocking).await.expect(StatusCode::OK);
    let revoking = editor.list(&editor.spare, 4, &revoked, &json!([]));
    bench.import(revoking).await.expect(StatusCode::OK);
    assert_eq!(bench.number().await, 4);
    assert!(!bench.certified(&version).await);

    let by_revoked = editor.list(&editor.current, high, &[], &entries);
    bench
        .refused(by_revoked, bad, "certified_list_revoked_key")
        .await;
    // La révocation tient après une liste qui ne la répète pas, et l'exception au numéro ne sert qu'une fois.
    let older = editor.list(&editor.spare, 3, &revoked, &entries);
    bench
        .refused(older, StatusCode::CONFLICT, "certified_list_older")
        .await;
    let next = editor.list(&editor.spare, 5, &[], &entries);
    bench.import(next).await.expect(StatusCode::OK);
    assert!(bench.certified(&version).await);
    let by_revoked = editor.list(&editor.current, 6, &[], &entries);
    bench
        .refused(by_revoked, bad, "certified_list_revoked_key")
        .await;
}

/// 27-s : sans le droit de publier, import refusé et tracé au journal de l'instance, dans une limite.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn sans_le_droit_de_publier_l_import_est_refuse_et_trace() {
    let bench = bench().await;
    let editor = &bench.editor;
    let list = editor.list(&editor.current, 1, &[], &json!([]));
    for role in ["owner", "admin", "technician", "viewer"] {
        let user = random_user();
        let token = bench.app.token(&bench.org, &user, role);
        for _ in 0..12 {
            bench
                .app
                .call_raw(Method::PUT, URI, &token, list.clone())
                .await
                .expect(StatusCode::FORBIDDEN);
        }
        let trace = bench.audit(IMPORT, &user).await;
        assert_eq!(trace.len(), 10, "{role} : écriture bornée");
        assert!(trace.iter().all(|entry| entry.outcome == Outcome::Denied));
    }
    assert_eq!(bench.number().await, Value::Null);
}

/// Choix C4 : au-delà de 180 jours, la date est signalée et les mentions restent.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_liste_ancienne_est_signalee_sans_perdre_ses_mentions() {
    let bench = bench().await;
    let editor = &bench.editor;
    let version = random_version();
    let sha256 = bench.publish(&version, "binaire").await;
    let entries = json!([entry(&version, &sha256, "valid")]);
    for (number, days, stale) in [(1, 179, false), (2, 181, true)] {
        let list = editor.list_issued(&editor.current, number, &[], &entries, days * DAY);
        let resp = bench.import(list).await;
        resp.expect(StatusCode::OK);
        assert_eq!(resp.json()["list"]["stale"], stale);
        assert!(bench.certified(&version).await);
    }
}

/// Sans profil, ni mention, ni import, même avec une liste en base.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn sans_profil_le_catalogue_est_inchange() {
    let bench = bench().await;
    let editor = &bench.editor;
    let version = random_version();
    let sha256 = bench.publish(&version, "binaire").await;
    let entries = json!([entry(&version, &sha256, "valid")]);
    let list = editor.list(&editor.current, 1, &[], &entries);
    bench.import(list.clone()).await.expect(StatusCode::OK);

    let full = app().await;
    let user = random_user();
    let admin = full.instance_admin_token(&bench.org, &user, "owner");
    let listed = full.get("/agent-releases", &admin).await.json();
    assert_eq!(listed.get("certification"), None);
    let items = listed["items"].as_array().expect("liste");
    assert!(items.iter().any(|item| item["version"] == version.as_str()));
    assert!(items.iter().all(|item| item.get("certified").is_none()));
    full.call_raw(Method::PUT, URI, &admin, list)
        .await
        .expect(StatusCode::NOT_FOUND);
    assert!(bench.audit(IMPORT, &user).await.is_empty());
}
