//! Collecteur de test (RFC 5425) : serveur TLS, certificats engendrés pour l'essai, messages gardés comme
//! un collecteur les écrirait, un par ligne. Partagé avec les essais de `rmm-server`.
#![allow(dead_code)]

use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rcgen::{BasicConstraints, CertificateParams, DnType, IsCa, KeyPair};
use rmm_server_core::audit_export::Collected;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::task::JoinHandle;
use tokio_rustls::TlsAcceptor;
use tokio_rustls::rustls::pki_types::pem::PemObject;
use tokio_rustls::rustls::pki_types::{CertificateDer, PrivateKeyDer};
use tokio_rustls::rustls::server::WebPkiClientVerifier;
use tokio_rustls::rustls::{RootCertStore, ServerConfig, crypto::ring};

/// Fichiers PEM de l'essai, dans un répertoire à part.
pub struct Pki {
    pub dir: PathBuf,
}

impl Pki {
    pub fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("rmm-collecteur-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).expect("répertoire");
        let write = |name: &str, content: String| {
            std::fs::write(dir.join(name), content).expect("fichier PEM");
        };
        let ca_key = KeyPair::generate().expect("clé");
        let mut ca = CertificateParams::new(Vec::<String>::new()).expect("autorité");
        ca.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        // Nom distinct de ceux qu'elle signe : OpenSSL (rsyslog, syslog-ng) les prendrait pour auto-signés.
        ca.distinguished_name
            .push(DnType::CommonName, "Autorité de l'essai");
        let ca = ca.self_signed(&ca_key).expect("autorité");
        write("ca.pem", ca.pem());
        for name in ["server", "client"] {
            let key = KeyPair::generate().expect("clé");
            let certificate = CertificateParams::new(vec!["localhost".to_owned()])
                .expect("certificat")
                .signed_by(&key, &ca, &ca_key)
                .expect("signature");
            write(&format!("{name}.pem"), certificate.pem());
            write(&format!("{name}.key"), key.serialize_pem());
        }
        Self { dir }
    }

    pub fn file(&self, name: &str) -> PathBuf {
        self.dir.join(name)
    }
}

impl Drop for Pki {
    fn drop(&mut self) {
        if let Err(error) = std::fs::remove_dir_all(&self.dir) {
            eprintln!("certificats de l'essai : {error}");
        }
    }
}

fn certificates(path: &Path) -> Vec<CertificateDer<'static>> {
    CertificateDer::pem_file_iter(path)
        .and_then(Iterator::collect)
        .expect("certificats")
}

#[derive(Default)]
struct Shared {
    lines: Mutex<Vec<String>>,
    /// Connexions encore confirmées ; ensuite, tout est lu et rien n'est confirmé (pas de réponse au
    /// `close_notify`). `None` : toutes.
    confirmations: Mutex<Option<usize>>,
    /// Coupe, sans rien garder ni confirmer, toute connexion qui contient l'un de ces textes.
    refused: Mutex<Vec<String>>,
    connections: AtomicUsize,
}

pub struct Collector {
    pub addr: SocketAddr,
    tls: Arc<ServerConfig>,
    shared: Arc<Shared>,
    task: Option<JoinHandle<()>>,
}

impl Collector {
    /// Collecteur qui exige le certificat client de l'essai.
    pub async fn start(pki: &Pki) -> Self {
        let provider = Arc::new(ring::default_provider());
        let mut roots = RootCertStore::empty();
        for certificate in certificates(&pki.file("ca.pem")) {
            roots.add(certificate).expect("autorité");
        }
        let verifier =
            WebPkiClientVerifier::builder_with_provider(Arc::new(roots), Arc::clone(&provider))
                .build()
                .expect("vérification des clients");
        let tls = ServerConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .expect("TLS")
            .with_client_cert_verifier(verifier)
            .with_single_cert(
                certificates(&pki.file("server.pem")),
                PrivateKeyDer::from_pem_file(pki.file("server.key")).expect("clé"),
            )
            .expect("certificat du collecteur");
        let mut collector = Self {
            addr: SocketAddr::from(([127, 0, 0, 1], 0)),
            tls: Arc::new(tls),
            shared: Arc::default(),
            task: None,
        };
        collector.restart().await;
        collector
    }

    /// Ferme le port et les connexions : plus rien ne répond.
    pub async fn stop(&mut self) {
        if let Some(task) = self.task.take() {
            task.abort();
            assert!(task.await.is_err(), "collecteur arrêté");
        }
    }

    /// Écoute de nouveau, sur le même port après le premier démarrage. Ce qui était gardé le reste.
    pub async fn restart(&mut self) {
        let mut listener = TcpListener::bind(self.addr).await;
        for _ in 0..50 {
            if listener.is_ok() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
            listener = TcpListener::bind(self.addr).await;
        }
        let listener = listener.expect("port du collecteur");
        self.addr = listener.local_addr().expect("adresse");
        let acceptor = TlsAcceptor::from(Arc::clone(&self.tls));
        let shared = Arc::clone(&self.shared);
        self.task = Some(tokio::spawn(async move {
            // Une connexion à la fois, dans la tâche : l'arrêter coupe aussi la connexion en cours.
            loop {
                let (tcp, _) = listener.accept().await.expect("connexion");
                shared.connections.fetch_add(1, Ordering::SeqCst);
                let mut stream = match acceptor.accept(tcp).await {
                    Ok(stream) => stream,
                    Err(error) => {
                        eprintln!("collecteur : négociation refusée : {error}");
                        continue;
                    }
                };
                let mut bytes = Vec::new();
                if let Err(error) = stream.read_to_end(&mut bytes).await {
                    eprintln!("collecteur : connexion rompue : {error}");
                }
                if shared.refuses(&bytes) {
                    continue;
                }
                shared.keep(&bytes);
                if !shared.confirms() {
                    continue;
                }
                if let Err(error) = stream.shutdown().await {
                    eprintln!("collecteur : fermeture : {error}");
                }
            }
        }));
    }

    pub fn set_silent(&self, silent: bool) {
        self.confirm_only(silent.then_some(0));
    }

    /// Ne confirme que les `count` prochaines connexions (`None` : toutes).
    pub fn confirm_only(&self, count: Option<usize>) {
        *self.shared.confirmations.lock().expect("verrou") = count;
    }

    /// Refuse toujours les messages qui contiennent l'un de ces textes.
    pub fn refuse(&self, texts: &[&str]) {
        *self.shared.refused.lock().expect("verrou") =
            texts.iter().map(|text| (*text).to_owned()).collect();
    }

    pub fn connections(&self) -> usize {
        self.shared.connections.load(Ordering::SeqCst)
    }

    /// Fichier du collecteur : tout ce qu'il a reçu, en-têtes syslog compris.
    pub fn text(&self) -> String {
        self.shared.lines.lock().expect("verrou").join("\n")
    }

    pub fn collected(&self) -> Collected {
        Collected::parse(&self.text())
    }

    /// Contenus reçus, dans l'ordre d'arrivée, répétitions comprises.
    pub fn messages(&self) -> Vec<serde_json::Value> {
        self.text()
            .lines()
            .map(|line| {
                let start = line.find('{').expect("objet JSON");
                serde_json::from_str(&line[start..]).expect("JSON")
            })
            .collect()
    }
}

impl Shared {
    fn refuses(&self, bytes: &[u8]) -> bool {
        let refused = self.refused.lock().expect("verrou");
        let text = String::from_utf8_lossy(bytes);
        refused.iter().any(|refused| text.contains(refused))
    }

    fn confirms(&self) -> bool {
        match &mut *self.confirmations.lock().expect("verrou") {
            None => true,
            Some(0) => false,
            Some(left) => {
                *left -= 1;
                true
            }
        }
    }

    /// Découpe les messages entiers par leur longueur (RFC 5425 § 4.3) ; une fin coupée est jetée.
    fn keep(&self, mut bytes: &[u8]) {
        let mut lines = self.lines.lock().expect("verrou");
        while let Some(space) = bytes.iter().position(|b| *b == b' ') {
            let length: usize = std::str::from_utf8(&bytes[..space])
                .expect("longueur")
                .parse()
                .expect("longueur");
            let Some(message) = bytes.get(space + 1..space + 1 + length) else {
                return;
            };
            lines.push(String::from_utf8(message.to_vec()).expect("message en ASCII"));
            bytes = &bytes[space + 1 + length..];
        }
    }
}
