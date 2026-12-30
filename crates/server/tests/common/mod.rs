//! Banc des essais de bout en bout : le vrai serveur sur son propre moteur, le vrai agent Linux et un
//! « navigateur » qui passe par le proxy de confiance. Sans `DATABASE_URL`, ils échouent.
#![allow(dead_code, unused_imports)]

pub use std::net::SocketAddr;
pub use std::sync::Arc;
pub use std::time::Duration;

pub use base64::Engine as _;
pub use base64::engine::general_purpose::URL_SAFE_NO_PAD;
pub use ed25519_dalek::{Signer, SigningKey};
pub use futures_util::{SinkExt, StreamExt};
pub use rmm_agent::linux::LinuxPlatform;
pub use rmm_agent::relay::RelayStats;
pub use rmm_agent::{Agent, AgentConfig, AgentEvent, FileKeyStore};
pub use rmm_protocol::ids::AgentId;
pub use rmm_protocol::relay::{
    LegRole, RELAY_PROTOCOL_VERSION, RelayFrame, RelayHello, TerminalControl,
};
pub use rmm_server::config::AppConfig;
pub use rmm_server_core::repo::enrollment::{AgentLookup, NewEnrollmentToken};
pub use rmm_server_core::repo::groups::ConsentMode;
pub use rmm_server_core::repo::ip_allowlist::NewIpEntry;
pub use rmm_server_core::repo::machines::{Machine, MachineStatus};
pub use rmm_server_core::{
    AuditFilter, Database, DatabaseConfig, OrgId, OrgScope, PageRequest, Profile,
};
pub use rmm_server_gateway::{IdentityFiles, ServerIdentity};
pub use rustls::pki_types::ServerName;
pub use serde_json::{Value, json};
pub use tokio::io::{AsyncReadExt, AsyncWriteExt};
pub use tokio::net::{TcpListener, TcpStream};
pub use tokio::task::JoinHandle;
pub use tokio_tungstenite::WebSocketStream;
pub use tokio_tungstenite::tungstenite::client::IntoClientRequest;
pub use tokio_tungstenite::tungstenite::http::HeaderValue;
pub use tokio_tungstenite::tungstenite::{Error as WsError, Message};
pub use tokio_util::sync::CancellationToken;

/// Délai maximal de toute attente : au-delà, le test échoue au lieu de pendre.
pub const STEP: Duration = Duration::from_secs(20);
/// Silence qui vaut « le shell attend » (aucune trame pendant ce délai).
pub const QUIET: Duration = Duration::from_millis(800);
pub const ISSUER: &str = "https://console.rmm.test";
pub const AUDIENCE: &str = "rmm-server";
/// IP du technicien, listée pour son organisation ; le proxy de confiance (127.0.0.1) la met dans
/// `X-Forwarded-For`.
pub const TECH_IP: &str = "203.0.113.10";

pub async fn database() -> Database {
    let url = std::env::var("DATABASE_URL")
        .expect("DATABASE_URL absent : ce test tourne dans le job rust-db (services: [postgres])");
    let config = DatabaseConfig::new(url, 5).expect("DATABASE_URL valide");
    Database::connect(&config)
        .await
        .expect("connexion et migrations")
}

/// Connexion directe, pour les tables qu'aucune fonction du dépôt n'écrit ou ne lit.
pub async fn raw_pool() -> sqlx::PgPool {
    let url = std::env::var("DATABASE_URL").expect("DATABASE_URL");
    sqlx::postgres::PgPoolOptions::new()
        .max_connections(1)
        .connect(&url)
        .await
        .expect("connexion directe")
}

pub fn random_id(prefix: &str) -> String {
    format!("{prefix}{}", uuid::Uuid::new_v4().simple())
}

/// Écouteur sur un port de la boucle locale attribué par le système, gardé ouvert jusqu'au serveur
/// (`rmm_server::run_with_listeners`) : un port seulement lu puis rendu pouvait être pris par un
/// autre test, ou rendu deux fois, avant que le serveur ne l'ouvre (`AddrInUse`).
pub fn loopback_listener() -> (std::net::TcpListener, u16) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("écouteur");
    let port = listener.local_addr().expect("adresse").port();
    (listener, port)
}

// ---------------------------------------------------------------- serveur

/// Un démarrage à la fois dans un même binaire de test : la marque d'activation du profil vaut pour toute
/// la base, et un démarrage sans profil ferme celle qu'un test voisin vient de poser.
static STARTING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Pose la marque d'activation du profil (ADR 0049 § 4), comme le fait `console-admin profile prepare` :
/// la précédente est fermée. Datée de deux secondes plus tôt : [`Server::token`] émet à la seconde.
pub async fn prepare(db: &sqlx::PgPool, profile: &Profile) -> uuid::Uuid {
    let id = uuid::Uuid::new_v4();
    let mut tx = db.begin().await.expect("transaction");
    sqlx::query("UPDATE rmm.instance_profile_marks SET closed_at = now() WHERE closed_at IS NULL")
        .execute(&mut *tx)
        .await
        .expect("marque précédente");
    sqlx::query(
        "INSERT INTO rmm.instance_profile_marks \
         (id, profile, revision, digest, prepared_at, prepared_by) \
         VALUES ($1, $2, $3, $4, now() - interval '2 seconds', 'system:cli')",
    )
    .bind(id)
    .bind(&profile.definition.profile)
    .bind(i32::try_from(profile.definition.revision).expect("révision"))
    .bind(&profile.digest)
    .execute(&mut *tx)
    .await
    .expect("marque");
    tx.commit().await.expect("validation");
    id
}

pub struct Server {
    pub operator: SocketAddr,
    pub agent_url: String,
    /// URL de la jambe agent du relais : l'écouteur agents, chemin `/relay` (le serveur donne aux
    /// agents le chemin seul, qu'ils résolvent contre l'adresse de leur canal de contrôle).
    pub relay_url: String,
    /// `wss://hôte:port` de l'écouteur agents.
    pub agents_origin: String,
    pub pin: [u8; 32],
    pub key: SigningKey,
    pub db: Database,
    pub shutdown: CancellationToken,
    /// Le serveur tourne sur son propre moteur, comme le binaire (`block_on`).
    pub handle: std::thread::JoinHandle<()>,
    pub _jwks: JoinHandle<()>,
    pub _data: tempfile::TempDir,
}

impl Server {
    pub async fn start() -> Self {
        Self::start_with(&[]).await
    }

    /// Serveur avec des réglages de plus que ceux du banc.
    pub async fn start_with(extra: &[(&'static str, String)]) -> Self {
        Self::start_with_profile(extra, None).await
    }

    /// Serveur dans un profil d'instance (ADR 0049), posé dans la configuration : `RMM_PROFILE`
    /// refuse le démarrage tant que le profil est incomplet. L'instance est préparée d'abord.
    pub async fn start_with_profile(
        extra: &[(&'static str, String)],
        profile: Option<Profile>,
    ) -> Self {
        let starting = STARTING.lock().await;
        let db = database().await;
        if let Some(profile) = &profile {
            prepare(&raw_pool().await, profile).await;
        }
        let server = Self::start_as_is(db, extra, profile).await;
        drop(starting);
        server
    }

    /// Serveur sur la base telle qu'elle est : la marque d'activation est l'affaire du test.
    pub async fn start_as_is(
        db: Database,
        extra: &[(&'static str, String)],
        profile: Option<Profile>,
    ) -> Self {
        let data = tempfile::tempdir().expect("répertoire");
        // Matériel cryptographique créé d'avance : le test connaît l'empreinte à épingler.
        let identity = ServerIdentity::load_or_create(&IdentityFiles {
            data_dir: data.path().to_owned(),
            provided_tls: None,
            hostnames: vec!["127.0.0.1".into()],
        })
        .expect("identité");
        let pin = identity.certificate_sha256();

        // JWKS de la « console », servi en HTTP local.
        let mut seed = [0u8; 32];
        getrandom::fill(&mut seed).expect("aléa");
        let key = SigningKey::from_bytes(&seed);
        let jwks = json!({
            "keys": [{
                "kty": "OKP",
                "crv": "Ed25519",
                "alg": "EdDSA",
                "kid": "test",
                "x": URL_SAFE_NO_PAD.encode(key.verifying_key().as_bytes()),
            }]
        })
        .to_string();
        let jwks_listener = TcpListener::bind("127.0.0.1:0").await.expect("JWKS");
        let jwks_addr = jwks_listener.local_addr().expect("adresse");
        let jwks_router = axum::Router::new().route(
            "/jwks",
            axum::routing::get(move || {
                let jwks = jwks.clone();
                async move { jwks }
            }),
        );
        let jwks_task = tokio::spawn(async move {
            if let Err(error) = axum::serve(jwks_listener, jwks_router).await {
                eprintln!("JWKS de test arrêté : {error}");
            }
        });

        let (agent_listener, agent_port) = loopback_listener();
        let (operator_listener, operator_port) = loopback_listener();
        let listeners = rmm_server::Listeners {
            agent: Some(agent_listener),
            operator: Some(operator_listener),
            metrics: None,
        };
        let url = std::env::var("DATABASE_URL").expect("DATABASE_URL");
        let mut vars: Vec<(&str, String)> = vec![
            ("DATABASE_URL", url),
            ("RMM_DB_MAX_CONNECTIONS", "5".into()),
            ("RMM_TRUSTED_PROXIES", "127.0.0.2".into()),
            ("RMM_AGENT_LISTEN", format!("127.0.0.1:{agent_port}")),
            ("RMM_OPERATOR_LISTEN", format!("127.0.0.1:{operator_port}")),
            ("RMM_DATA_DIR", data.path().display().to_string()),
            ("RMM_AGENT_TLS_HOSTNAMES", "127.0.0.1".into()),
            ("RMM_AGENT_HEARTBEAT_SECS", "1".into()),
            ("RMM_CONSOLE_JWKS_URL", format!("http://{jwks_addr}/jwks")),
            ("RMM_JWT_ISSUER", ISSUER.into()),
            ("RMM_JWT_AUDIENCE", AUDIENCE.into()),
        ];
        vars.extend(extra.iter().cloned());
        let mut config = AppConfig::from_lookup(|name| {
            vars.iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| value.clone())
        })
        .expect("configuration");
        if profile.is_some() {
            config.profile = profile;
        }
        let shutdown = CancellationToken::new();
        let token = shutdown.clone();
        let handle = std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_multi_thread()
                .enable_all()
                .build()
                .expect("moteur du serveur");
            runtime
                .block_on(rmm_server::run_with_listeners(config, listeners, token))
                .expect("serveur");
        });
        let operator: SocketAddr = format!("127.0.0.1:{operator_port}")
            .parse()
            .expect("adresse");
        let server = Self {
            operator,
            agent_url: format!("wss://127.0.0.1:{agent_port}/agent"),
            relay_url: format!("wss://127.0.0.1:{agent_port}/relay"),
            agents_origin: format!("wss://127.0.0.1:{agent_port}"),
            pin,
            key,
            db,
            shutdown,
            handle,
            _jwks: jwks_task,
            _data: data,
        };
        let ready = tokio::time::timeout(STEP, async {
            loop {
                if http_raw(operator, "GET", "/readyz", None, &[], None)
                    .await
                    .is_ok_and(|(status, _)| status == 200)
                    && TcpStream::connect(("127.0.0.1", agent_port)).await.is_ok()
                {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await;
        assert!(ready.is_ok(), "serveur prêt");
        server
    }

    /// Jeton Better Auth d'un membre de `org`.
    pub fn token(&self, org: &OrgId, user: &str, role: &str) -> String {
        self.token_issued_at(org, user, role, time::OffsetDateTime::now_utc())
    }

    /// Même jeton, émis à `issued_at`, valable cinq minutes.
    pub fn token_issued_at(
        &self,
        org: &OrgId,
        user: &str,
        role: &str,
        issued_at: time::OffsetDateTime,
    ) -> String {
        let now = issued_at.unix_timestamp();
        let payload = json!({
            "sub": user,
            "email": format!("{user}@rmm.test"),
            "role": "user",
            "org_id": org.as_str(),
            "org_role": role,
            "iss": ISSUER,
            "aud": AUDIENCE,
            "iat": now,
            "exp": now + 300,
        });
        let header = json!({ "alg": "EdDSA", "kid": "test" });
        let input = format!(
            "{}.{}",
            URL_SAFE_NO_PAD.encode(header.to_string()),
            URL_SAFE_NO_PAD.encode(payload.to_string())
        );
        let signature = self.key.sign(input.as_bytes());
        format!("{input}.{}", URL_SAFE_NO_PAD.encode(signature.to_bytes()))
    }

    /// Requête de l'API, passée par le proxy de confiance pour le compte de `client_ip`.
    pub async fn api(
        &self,
        method: &str,
        path: &str,
        token: &str,
        client_ip: &str,
        body: Option<Value>,
    ) -> (u16, Value) {
        let (status, body) = http_raw(
            self.operator,
            method,
            &format!("/api/v1{path}"),
            Some(token),
            &[client_ip],
            body,
        )
        .await
        .expect("requête HTTP");
        let json = serde_json::from_slice(&body).unwrap_or(Value::Null);
        (status, json)
    }

    pub async fn stop(self) {
        self.shutdown.cancel();
        let handle = self.handle;
        tokio::time::timeout(STEP, tokio::task::spawn_blocking(move || handle.join()))
            .await
            .expect("arrêt du serveur trop long")
            .expect("attente du serveur")
            .expect("le serveur s'arrête sans erreur");
    }
}

/// Adresse du proxy de confiance simulé (`RMM_TRUSTED_PROXIES`). Ce n'est pas 127.0.0.1, d'où se
/// connectent les agents : un pair de confiance doit ouvrir chaque connexion de l'écouteur agents
/// par un en-tête PROXY v2 (#33), ce que l'agent ne fait pas.
pub const TRUSTED_PROXY_IP: [u8; 4] = [127, 0, 0, 2];

/// Connexion à l'écouteur opérateur depuis l'adresse du proxy de confiance simulé.
pub async fn connect_from_proxy(addr: SocketAddr) -> std::io::Result<TcpStream> {
    let socket = tokio::net::TcpSocket::new_v4()?;
    socket.bind(SocketAddr::from((TRUSTED_PROXY_IP, 0)))?;
    socket.connect(addr).await
}
/// Requête HTTP/1.1 brute (pas de client HTTP en dépendance pour si peu).
pub async fn http_raw(
    addr: SocketAddr,
    method: &str,
    path: &str,
    token: Option<&str>,
    forwarded_for: &[&str],
    body: Option<Value>,
) -> std::io::Result<(u16, Vec<u8>)> {
    let mut stream = connect_from_proxy(addr).await?;
    let body = body.map(|b| b.to_string()).unwrap_or_default();
    let mut request = format!(
        "{method} {path} HTTP/1.1\r\nHost: console\r\nConnection: close\r\n\
         Content-Type: application/json\r\nContent-Length: {}\r\n",
        body.len()
    );
    if let Some(token) = token {
        request.push_str(&format!("Authorization: Bearer {token}\r\n"));
    }
    for ip in forwarded_for {
        request.push_str(&format!("X-Forwarded-For: {ip}\r\n"));
    }
    request.push_str("\r\n");
    request.push_str(&body);
    stream.write_all(request.as_bytes()).await?;
    let mut response = Vec::new();
    tokio::time::timeout(STEP, stream.read_to_end(&mut response))
        .await
        .map_err(|_| std::io::Error::other("délai de réponse"))??;
    let split = response
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or_else(|| std::io::Error::other("réponse sans en-têtes"))?;
    let head = String::from_utf8_lossy(&response[..split]).into_owned();
    let status = head
        .split_whitespace()
        .nth(1)
        .and_then(|code| code.parse().ok())
        .ok_or_else(|| std::io::Error::other("statut illisible"))?;
    Ok((status, response[split + 4..].to_vec()))
}

// ---------------------------------------------------------------- organisation et agent

pub struct Org {
    pub id: OrgId,
    pub scope: OrgScope,
}

pub async fn organisation(db: &Database, allow: Option<&str>) -> Org {
    let id = OrgId::new(random_id("org")).expect("org");
    let scope = OrgScope::system_for(id.clone(), "test");
    if let Some(cidr) = allow {
        db.add_ip_entry(
            &scope,
            NewIpEntry {
                cidr: cidr.into(),
                label: "Bureau".into(),
                expires_at: None,
            },
        )
        .await
        .expect("liste d'IP");
    }
    Org { id, scope }
}

pub struct RunningAgent {
    pub agent_id: AgentId,
    pub stats: Arc<RelayStats>,
    pub shutdown: CancellationToken,
    pub handle: JoinHandle<()>,
    pub _dir: tempfile::TempDir,
}

impl RunningAgent {
    pub async fn enroll(server: &Server, org: &Org) -> Self {
        let stats = Arc::new(RelayStats::default());
        let platform = LinuxPlatform::new()
            .expect("plateforme")
            .with_relay_stats(Arc::clone(&stats));
        Self::enroll_with(server, org, ConsentMode::None, Arc::new(platform), stats).await
    }

    /// Enrôle un agent réel avec la plateforme `platform`, dans un groupe de consentement `consent`.
    pub async fn enroll_with(
        server: &Server,
        org: &Org,
        consent: ConsentMode,
        platform: Arc<dyn rmm_agent::Platform>,
        stats: Arc<RelayStats>,
    ) -> Self {
        let group = server
            .db
            .create_group(&org.scope, "Postes", consent)
            .await
            .expect("groupe");
        let (_, secret) = server
            .db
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
        let dir = tempfile::tempdir().expect("répertoire");
        let path = dir.path().join("agent.toml");
        let text = format!(
            "server_url = \"{}\"\nserver_certificate_sha256 = \"{}\"\nstate_dir = \"{}\"\n\
             enrollment_token = \"{}\"\n\n[connection]\nreconnect_initial_ms = 50\n\
             reconnect_max_ms = 200\nconnect_timeout_secs = 5\nhandshake_timeout_secs = 5\n\
             missed_heartbeats = 3\n",
            server.agent_url,
            hex::encode(server.pin),
            dir.path().join("etat").display(),
            secret.expose()
        );
        std::fs::write(&path, text).expect("configuration de l'agent");
        let config = AgentConfig::load(&path).expect("configuration");
        let mut agent = Agent::new(
            path.clone(),
            config,
            Arc::new(FileKeyStore::new(dir.path().join("etat"))),
            platform,
        )
        .expect("agent");
        let mut events = agent.subscribe();
        let agent_id = agent.agent_id();
        let shutdown = CancellationToken::new();
        let handle = tokio::spawn(agent.run(shutdown.clone()));
        let connected = tokio::time::timeout(STEP, async {
            while let Some(event) = events.recv().await {
                if let AgentEvent::ConnectFailed(error) = &event {
                    eprintln!("tentative de l'agent en échec : {error}");
                }
                if matches!(event, AgentEvent::Connected { .. }) {
                    return true;
                }
            }
            false
        })
        .await;
        assert!(matches!(connected, Ok(true)), "agent connecté");
        Self {
            agent_id,
            stats,
            shutdown,
            handle,
            _dir: dir,
        }
    }

    pub async fn machine(&self, db: &Database) -> Machine {
        match db.lookup_agent(self.agent_id).await.expect("lecture") {
            AgentLookup::Active(session) | AgentLookup::Disabled(session) => session.machine,
            AgentLookup::Unknown => panic!("agent inconnu en base"),
        }
    }

    pub async fn stop(self) {
        self.shutdown.cancel();
        tokio::time::timeout(STEP, self.handle)
            .await
            .expect("arrêt de l'agent")
            .expect("tâche de l'agent");
    }
}

// ---------------------------------------------------------------- navigateur

pub type Ws = WebSocketStream<TcpStream>;

/// Ouvre la jambe spectateur comme un navigateur : sous-protocoles `rmm.relay.v1` et
/// `rmm.bearer.<jeton>`, derrière le proxy de confiance (`X-Forwarded-For`).
pub async fn open_viewer(
    server: &Server,
    path: &str,
    token: &str,
    forwarded_for: &str,
) -> Result<Ws, WsError> {
    let mut request = format!("ws://{}{path}", server.operator)
        .into_client_request()
        .expect("requête");
    let headers = request.headers_mut();
    headers.insert(
        "sec-websocket-protocol",
        HeaderValue::from_str(&format!("rmm.relay.v1, rmm.bearer.{token}")).expect("en-tête"),
    );
    headers.insert(
        "x-forwarded-for",
        HeaderValue::from_str(forwarded_for).expect("en-tête"),
    );
    let tcp = connect_from_proxy(server.operator)
        .await
        .map_err(WsError::Io)?;
    let (ws, response) = tokio_tungstenite::client_async(request, tcp).await?;
    assert_eq!(
        response
            .headers()
            .get("sec-websocket-protocol")
            .and_then(|v| v.to_str().ok()),
        Some("rmm.relay.v1"),
        "le serveur choisit le sous-protocole du relais, jamais celui du jeton"
    );
    Ok(ws)
}

/// Statut HTTP d'une ouverture de WebSocket refusée.
pub fn refused_with(result: Result<Ws, WsError>, what: &str) -> u16 {
    match result {
        Ok(_) => panic!("{what} : ouverture refusée attendue"),
        Err(WsError::Http(response)) => response.status().as_u16(),
        Err(other) => panic!("{what} : refus HTTP attendu, obtenu {other}"),
    }
}

/// Ce que voit un spectateur.
#[derive(Debug)]
pub enum Seen {
    /// Données (cumulées dans `Viewer::text`).
    Data,
    Control(TerminalControl),
    Close(String),
    /// Fermeture WebSocket, avec son code.
    Closed(u16),
}

pub struct Viewer {
    pub ws: Ws,
    pub text: String,
    pub data_frames: u64,
}

impl Viewer {
    pub async fn join(ws: Ws, session_id: &str, token: &str) -> Self {
        let mut viewer = Self {
            ws,
            text: String::new(),
            data_frames: 0,
        };
        viewer.hello(session_id, token).await;
        viewer
    }

    pub async fn hello(&mut self, session_id: &str, token: &str) {
        let hello = RelayHello {
            relay_protocol_version: RELAY_PROTOCOL_VERSION,
            session_id: session_id.parse().expect("identifiant de session"),
            role: LegRole::Viewer,
            token: token.to_owned(),
        };
        self.ws
            .send(Message::text(serde_json::to_string(&hello).expect("json")))
            .await
            .expect("hello");
    }

    pub async fn type_text(&mut self, text: &str) {
        let frame = RelayFrame::Data(text.as_bytes().to_vec()).encode();
        self.ws.send(Message::binary(frame)).await.expect("saisie");
    }

    pub async fn resize(&mut self, cols: u16, rows: u16) {
        let control = serde_json::to_vec(&TerminalControl::Resize { cols, rows }).expect("json");
        let frame = RelayFrame::Control(control).encode();
        self.ws.send(Message::binary(frame)).await.expect("taille");
    }

    /// Prochain événement, ou `None` après `wait` sans rien.
    pub async fn next(&mut self, wait: Duration) -> Option<Seen> {
        loop {
            let message = tokio::time::timeout(wait, self.ws.next()).await.ok()?;
            let seen = match message {
                Some(Ok(Message::Binary(bytes))) => {
                    match RelayFrame::decode(&bytes).expect("trame") {
                        RelayFrame::Data(data) => {
                            self.data_frames += 1;
                            self.text.push_str(&String::from_utf8_lossy(&data));
                            Seen::Data
                        }
                        RelayFrame::Control(json) => {
                            Seen::Control(serde_json::from_slice(&json).expect("contrôle"))
                        }
                        RelayFrame::Close(reason) => Seen::Close(reason),
                    }
                }
                Some(Ok(Message::Close(frame))) => {
                    Seen::Closed(frame.map_or(1005, |f| u16::from(f.code)))
                }
                Some(Ok(_)) => continue,
                None | Some(Err(_)) => Seen::Closed(1006),
            };
            return Some(seen);
        }
    }

    /// Lit jusqu'à voir `needle` dans la sortie cumulée.
    pub async fn read_until(&mut self, needle: &str) {
        let deadline = tokio::time::Instant::now() + STEP;
        while !self.text.contains(needle) {
            let left = deadline.saturating_duration_since(tokio::time::Instant::now());
            match self.next(left).await {
                Some(Seen::Data | Seen::Control(_)) => {}
                other => panic!(
                    "{needle:?} attendu, reçu {other:?} ; sortie : {:?}",
                    self.text
                ),
            }
        }
    }

    /// Lit tout ce qui arrive jusqu'à un silence de [`QUIET`].
    pub async fn drain(&mut self) {
        while let Some(seen) = self.next(QUIET).await {
            assert!(matches!(seen, Seen::Data), "sortie attendue, reçu {seen:?}");
        }
    }

    /// Attend la fin : contrôles et fin du relais, jusqu'à la fermeture WebSocket.
    pub async fn until_closed(&mut self) -> Vec<Seen> {
        let mut seen = Vec::new();
        loop {
            match self.next(STEP).await {
                Some(Seen::Closed(code)) => {
                    seen.push(Seen::Closed(code));
                    return seen;
                }
                Some(other) => seen.push(other),
                None => panic!("fermeture attendue ; vu : {seen:?}"),
            }
        }
    }
}

/// Ouvre un terminal `sh` en `SYSTEM` et rend `(session_id, jeton, chemin)`.
pub async fn open_terminal(
    server: &Server,
    token: &str,
    machine: &Machine,
) -> (String, String, String) {
    let (status, body) = server
        .api(
            "POST",
            &format!("/machines/{}/terminal-sessions", machine.id),
            token,
            TECH_IP,
            Some(json!({ "shell": "sh", "context": "system", "cols": 80, "rows": 24 })),
        )
        .await;
    assert_eq!(status, 201, "ouverture du terminal : {body}");
    assert_eq!(body["context"], "system");
    let viewer = &body["viewer"];
    assert_eq!(viewer["subprotocol"], "rmm.relay.v1");
    (
        body["session_id"].as_str().expect("session").to_owned(),
        viewer["token"].as_str().expect("jeton").to_owned(),
        viewer["path"].as_str().expect("chemin").to_owned(),
    )
}

pub async fn audit(db: &Database, org: &Org, prefix: &str) -> Vec<rmm_server_core::AuditEntry> {
    db.list_audit_filtered(
        &org.scope,
        &AuditFilter {
            action: Some(prefix.to_owned()),
            ..AuditFilter::default()
        },
        PageRequest::first(100),
    )
    .await
    .expect("audit")
    .items
}
