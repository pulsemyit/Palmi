//! Service HTTP de l'écouteur opérateur, avec ses bornes.
//!
//! - **Connexions ouvertes** : au plus [`OperatorLimits::max_connections`]. Une connexion garde sa
//!   place jusqu'à sa fermeture, WebSocket et flux SSE compris. Au-delà, une nouvelle connexion
//!   reçoit `503 server_busy` puis est fermée ; les connexions en place ne sont pas touchées, et une
//!   place rendue sert aussitôt. Les sondes répondent encore, pour qu'un orchestrateur ne redémarre pas
//!   une instance qui n'est qu'occupée ; au-delà de [`MAX_REFUSALS`] refus simultanés, toute nouvelle
//!   connexion est fermée sans réponse, sondes comprises. Refus comptés (`rmm_operator_connections_refused_total`) et
//!   journalisés, une ligne par [`REFUSAL_LOG_INTERVAL`] au plus.
//! - **Lecture des en-têtes** : une connexion qui n'a pas transmis l'en-tête complet de sa requête
//!   dans [`OperatorLimits::header_read_timeout`] est fermée (connexions lentes qui retiendraient
//!   des ressources), comme sur l'écouteur agents.
//! - **Durée d'une requête** : une requête ordinaire (lecture du corps et traitement compris) qui
//!   dépasse [`OperatorLimits::request_timeout`] reçoit `408 request_timeout`. Les routes longues
//!   par nature en sont exclues ([`LONG_ROUTES`]) : WebSockets du relais (terminal, bureau,
//!   fichiers), flux SSE des exécutions, téléversements (paquets, versions d'agent), exports des
//!   journaux Windows, du journal d'audit et des données d'une organisation, et la recherche Windows Update, qui attend l'agent jusqu'à 5 minutes avec son propre
//!   délai. Le téléchargement des paquets par les agents passe par l'écouteur agents.
//!
//! HTTP/1.1 seulement, comme avant (le proxy inverse parle HTTP/1.1 à l'amont) ; les mises à niveau
//! WebSocket sont prises en charge.

use std::io::{self, IoSlice};
use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use axum::Router;
use axum::extract::{ConnectInfo, MatchedPath, Request, State};
use axum::http::header::{CONNECTION, CONTENT_TYPE, RETRY_AFTER};
use axum::http::{Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use hyper::body::Incoming;
use hyper_util::rt::{TokioIo, TokioTimer};
use rmm_server_core::metrics;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;
use tower::ServiceExt as _;

use crate::probes::PROBE_PATHS;

/// Connexions ouvertes en même temps sur l'écouteur opérateur, par défaut
/// (`RMM_OPERATOR_MAX_CONNECTIONS`).
pub const DEFAULT_MAX_CONNECTIONS: usize = 1024;
/// Connexions refusées à qui le serveur répond en même temps, en plus de
/// [`OperatorLimits::max_connections`] ; au-delà, elles sont fermées sans réponse.
const MAX_REFUSALS: usize = 64;
/// Délai laissé à une connexion refusée pour envoyer l'en-tête de sa requête.
const REFUSAL_HEADER_TIMEOUT: Duration = Duration::from_secs(2);
/// Durée totale d'une connexion refusée, sonde de disponibilité comprise.
const REFUSAL_TIMEOUT: Duration = Duration::from_secs(5);
/// Intervalle minimal entre deux lignes de journal de refus.
const REFUSAL_LOG_INTERVAL: Duration = Duration::from_secs(10);

/// Temps laissé aux requêtes en cours à l'arrêt ([`OperatorLimits::shutdown_grace`]).
const SHUTDOWN_GRACE: Duration = Duration::from_secs(10);

/// Bornes de l'écouteur opérateur.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OperatorLimits {
    /// Délai pour recevoir l'en-tête complet d'une requête, appliqué par [`serve`]. Il court aussi
    /// entre deux requêtes d'une connexion persistante : une connexion inactive est fermée après
    /// ce délai.
    pub header_read_timeout: Duration,
    /// Durée maximale d'une requête hors routes longues. Appliquée par le routeur
    /// ([`with_request_timeout`], que pose `operator_router`), non par [`serve`].
    pub request_timeout: Duration,
    /// Connexions ouvertes en même temps, WebSockets et flux SSE compris ; appliqué par [`serve`].
    pub max_connections: usize,
    /// À l'arrêt, temps laissé aux requêtes en cours avant de fermer leurs connexions (#415) ;
    /// appliqué par [`serve`].
    pub shutdown_grace: Duration,
}

impl Default for OperatorLimits {
    /// En-têtes en 30 s (comme l'écouteur agents) ; requête en 60 s, au-delà des 30 s accordées à
    /// un agent pour répondre à une requête de l'API.
    fn default() -> Self {
        Self {
            header_read_timeout: Duration::from_secs(30),
            request_timeout: Duration::from_secs(60),
            max_connections: DEFAULT_MAX_CONNECTIONS,
            shutdown_grace: SHUTDOWN_GRACE,
        }
    }
}

/// Routes exclues du délai de requête : méthode (`None` : toutes) et gabarit complet de la route.
/// Le test `les_routes_longues_existent_dans_le_contrat` les compare au contrat de l'API.
pub const LONG_ROUTES: &[(Option<Method>, &str)] = &[
    // WebSockets du relais (jambe spectateur).
    (None, "/api/v1/terminal-sessions/{id}/viewer"),
    (None, "/api/v1/desktop-sessions/{id}/viewer"),
    (None, "/api/v1/file-transfers/{id}/viewer"),
    // Flux SSE.
    (None, "/api/v1/executions/{id}/events"),
    // Export (lecture complète d'un journal par l'agent, puis envoi) : borné par son propre délai
    // et son volume maximal (#114, `ApiConfig::export_timeout` et `export_max_bytes`).
    (None, "/api/v1/machines/{id}/event-logs/export"),
    // Export du journal d'audit (#453) : mêmes délai et volume maximal.
    (Some(Method::POST), "/api/v1/audit/export"),
    // Archive des données d'une organisation (ADR 0051), bornée par `organization_export_timeout`.
    (Some(Method::POST), "/api/v1/organization/export"),
    // Téléversements en flux.
    (Some(Method::PUT), "/api/v1/package-versions/{id}/file"),
    (Some(Method::PUT), "/api/v1/agent-releases"),
    // Téléchargement de l'APK par un téléphone (lot 13), sur un réseau mobile parfois lent.
    (Some(Method::GET), "/api/v1/agent-downloads/{token}"),
    // Recherche Windows Update : jusqu'à 5 minutes, bornée par son propre délai.
    (None, "/api/v1/machines/{id}/windows-updates/refresh"),
];

/// Corps de la réponse `408`, au format des erreurs de l'API (`ErrorBody`).
const TIMEOUT_BODY: &str =
    r#"{"code":"request_timeout","message":"requête trop longue : abandonnée"}"#;

/// Corps de la réponse `503` d'une connexion refusée, au même format.
const BUSY_BODY: &str =
    r#"{"code":"server_busy","message":"trop de connexions ouvertes : réessayez dans un instant"}"#;

/// La requête suit-elle une route longue ?
fn is_long_route(method: &Method, route: &str) -> bool {
    LONG_ROUTES.iter().any(|(only, template)| {
        *template == route && only.as_ref().is_none_or(|only| only == method)
    })
}

/// Applique le délai de requête au routeur (sur les routes déjà déclarées : à appeler après
/// `nest`, pour que la route reconnue soit connue de l'intergiciel).
pub fn with_request_timeout(router: Router, timeout: Duration) -> Router {
    router.layer(axum::middleware::from_fn_with_state(
        timeout,
        limit_duration,
    ))
}

async fn limit_duration(State(timeout): State<Duration>, request: Request, next: Next) -> Response {
    let long = request
        .extensions()
        .get::<MatchedPath>()
        .is_some_and(|route| is_long_route(request.method(), route.as_str()));
    if long {
        return next.run(request).await;
    }
    match tokio::time::timeout(timeout, next.run(request)).await {
        Ok(response) => response,
        Err(_) => (
            StatusCode::REQUEST_TIMEOUT,
            [(CONTENT_TYPE, "application/json")],
            TIMEOUT_BODY,
        )
            .into_response(),
    }
}

/// Connexion et la place qu'elle occupe. La place suit le flux, non la tâche qui le sert : un
/// WebSocket, que hyper remet à sa route après l'ouverture, reste compté jusqu'à sa fermeture.
struct Placed {
    stream: TcpStream,
    _place: OwnedSemaphorePermit,
}

impl AsyncRead for Placed {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().stream).poll_read(cx, buf)
    }
}

impl AsyncWrite for Placed {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.get_mut().stream).poll_write(cx, buf)
    }

    fn poll_write_vectored(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bufs: &[IoSlice<'_>],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.get_mut().stream).poll_write_vectored(cx, bufs)
    }

    fn is_write_vectored(&self) -> bool {
        self.stream.is_write_vectored()
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().stream).poll_flush(cx)
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().stream).poll_shutdown(cx)
    }
}

/// Journal des refus : le premier tout de suite, puis une ligne par [`REFUSAL_LOG_INTERVAL`] au plus,
/// avec le nombre de refus depuis la précédente.
#[derive(Default)]
struct RefusalLog {
    logged_at: Option<Instant>,
    pending: u64,
}

impl RefusalLog {
    /// Compte un refus ; rend le nombre à journaliser maintenant, s'il y a lieu.
    fn note(&mut self, now: Instant) -> Option<u64> {
        self.pending += 1;
        if self
            .logged_at
            .is_some_and(|at| now.duration_since(at) < REFUSAL_LOG_INTERVAL)
        {
            return None;
        }
        self.logged_at = Some(now);
        Some(std::mem::take(&mut self.pending))
    }
}

/// Réponse à une connexion refusée : les sondes sont servies, tout le reste reçoit `503`.
async fn refuse_when_full(request: Request, next: Next) -> Response {
    if PROBE_PATHS.contains(&request.uri().path()) {
        return next.run(request).await;
    }
    (
        StatusCode::SERVICE_UNAVAILABLE,
        [
            (CONTENT_TYPE, "application/json"),
            (RETRY_AFTER, "5"),
            (CONNECTION, "close"),
        ],
        BUSY_BODY,
    )
        .into_response()
}

/// Sert `router` sur `listener` jusqu'à l'annulation de `shutdown`, puis attend la fin des
/// connexions en cours (fermeture propre : les requêtes commencées se terminent), au plus
/// [`OperatorLimits::shutdown_grace`] : celles qui restent sont alors fermées. L'adresse du pair
/// est fournie aux routes comme [`ConnectInfo<SocketAddr>`].
pub async fn serve(
    listener: TcpListener,
    router: Router,
    limits: OperatorLimits,
    shutdown: CancellationToken,
) {
    let connections = TaskTracker::new();
    let cut = CancellationToken::new();
    let places = Arc::new(Semaphore::new(limits.max_connections));
    let refusal_places = Arc::new(Semaphore::new(MAX_REFUSALS));
    let refusal_router = router
        .clone()
        .layer(axum::middleware::from_fn(refuse_when_full));
    let mut refusals = RefusalLog::default();
    loop {
        let accepted = tokio::select! {
            accepted = listener.accept() => accepted,
            () = shutdown.cancelled() => break,
        };
        match accepted {
            Ok((stream, peer)) => {
                if let Ok(place) = Arc::clone(&places).try_acquire_owned() {
                    let served = connection(
                        Placed {
                            stream,
                            _place: place,
                        },
                        peer,
                        router.clone(),
                        limits.header_read_timeout,
                        shutdown.clone(),
                    );
                    connections.spawn(cut.clone().run_until_cancelled_owned(served));
                    continue;
                }
                metrics::OPERATOR_CONNECTIONS_REFUSED.inc(&[]);
                if let Some(refused) = refusals.note(Instant::now()) {
                    tracing::warn!(
                        %peer,
                        refused,
                        max_connections = limits.max_connections,
                        "trop de connexions sur l'écouteur opérateur : nouvelles connexions refusées"
                    );
                }
                // Sans place pour répondre, la connexion est fermée aussitôt.
                if let Ok(place) = Arc::clone(&refusal_places).try_acquire_owned() {
                    let refusal = connection(
                        Placed {
                            stream,
                            _place: place,
                        },
                        peer,
                        refusal_router.clone(),
                        REFUSAL_HEADER_TIMEOUT.min(limits.header_read_timeout),
                        shutdown.clone(),
                    );
                    connections.spawn(cut.clone().run_until_cancelled_owned(async move {
                        if tokio::time::timeout(REFUSAL_TIMEOUT, refusal).await.is_err() {
                            tracing::debug!(%peer, "connexion refusée fermée sans attendre le client");
                        }
                    }));
                }
            }
            Err(error) => {
                // Erreur passagère (descripteurs épuisés…) : on réessaie après une pause, comme
                // `axum::serve`.
                tracing::warn!(%error, "acceptation impossible sur l'écouteur opérateur");
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        }
    }
    connections.close();
    if tokio::time::timeout(limits.shutdown_grace, connections.wait())
        .await
        .is_err()
    {
        tracing::warn!(
            connections = connections.len(),
            "arrêt : requêtes encore en cours sur l'écouteur opérateur, connexions fermées"
        );
        cut.cancel();
        connections.wait().await;
    }
}

/// Une connexion HTTP/1.1 jusqu'à sa fin ; à l'arrêt, fin propre après la requête en cours.
async fn connection(
    stream: Placed,
    peer: SocketAddr,
    router: Router,
    header_read_timeout: Duration,
    shutdown: CancellationToken,
) {
    if let Err(error) = stream.stream.set_nodelay(true) {
        tracing::debug!(%peer, %error, "TCP_NODELAY non appliqué");
    }
    let service = hyper::service::service_fn(move |mut request: hyper::Request<Incoming>| {
        request.extensions_mut().insert(ConnectInfo(peer));
        router.clone().oneshot(request)
    });
    let mut builder = hyper::server::conn::http1::Builder::new();
    builder
        .timer(TokioTimer::new())
        .header_read_timeout(header_read_timeout);
    let connection = builder
        .serve_connection(TokioIo::new(stream), service)
        .with_upgrades();
    let mut connection = std::pin::pin!(connection);
    let finished = tokio::select! {
        result = connection.as_mut() => Some(result),
        () = shutdown.cancelled() => None,
    };
    let result = match finished {
        Some(result) => result,
        None => {
            connection.as_mut().graceful_shutdown();
            connection.await
        }
    };
    if let Err(error) = result {
        tracing::debug!(%peer, %error, "connexion de l'écouteur opérateur interrompue");
    }
}

#[cfg(test)]
mod tests {
    use std::convert::Infallible;

    use axum::body::{Body, Bytes};
    use axum::routing::{any, get, post};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    use super::*;

    const SHORT: OperatorLimits = OperatorLimits {
        header_read_timeout: Duration::from_millis(500),
        request_timeout: Duration::from_millis(500),
        max_connections: 64,
        shutdown_grace: Duration::from_secs(10),
    };

    /// Jambe spectateur bouchon : passe la connexion hors de HTTP, comme un WebSocket, puis renvoie ce
    /// qu'elle reçoit.
    async fn echo_viewer(request: Request) -> Response {
        tokio::spawn(async move {
            let upgraded = hyper::upgrade::on(request).await.expect("mise à niveau");
            let mut stream = TokioIo::new(upgraded);
            let mut buffer = [0u8; 64];
            while let Ok(n) = stream.read(&mut buffer).await {
                if n == 0 || stream.write_all(&buffer[..n]).await.is_err() {
                    break;
                }
            }
        });
        (
            StatusCode::SWITCHING_PROTOCOLS,
            [("connection", "upgrade"), ("upgrade", "essai")],
        )
            .into_response()
    }

    /// Routeur bouchon aux gabarits réels : un flux SSE infini (une trame toutes les 100 ms), une
    /// route ordinaire lente, une route rapide qui rend l'adresse du pair, une jambe spectateur, et la
    /// sonde de vivacité.
    fn router() -> Router {
        let events = get(|| async {
            let ticks = futures_util::stream::unfold(0u32, |n| async move {
                tokio::time::sleep(Duration::from_millis(100)).await;
                let frame = Bytes::from(format!("data: {n}\n\n"));
                Some((Ok::<_, Infallible>(frame), n + 1))
            });
            (
                [("content-type", "text/event-stream")],
                Body::from_stream(ticks),
            )
        });
        let api = Router::new()
            .route("/executions/{id}/events", events)
            .route(
                "/executions/{id}/cancel",
                post(|| async {
                    tokio::time::sleep(Duration::from_secs(5)).await;
                    "trop tard"
                }),
            )
            .route(
                "/audit/export",
                post(|| async {
                    tokio::time::sleep(SHORT.request_timeout * 3).await;
                    "fichier"
                }),
            )
            .route(
                "/me",
                any(|ConnectInfo(peer): ConnectInfo<SocketAddr>| async move { peer.to_string() }),
            )
            .route("/terminal-sessions/{id}/viewer", any(echo_viewer));
        let router = Router::new()
            .route("/healthz", get(|| async { "ok" }))
            .nest("/api/v1", api);
        with_request_timeout(router, SHORT.request_timeout)
    }

    async fn start() -> (SocketAddr, CancellationToken, tokio::task::JoinHandle<()>) {
        start_with(SHORT).await
    }

    async fn start_with(
        limits: OperatorLimits,
    ) -> (SocketAddr, CancellationToken, tokio::task::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("écouteur");
        let addr = listener.local_addr().expect("adresse");
        let shutdown = CancellationToken::new();
        let server = tokio::spawn(serve(listener, router(), limits, shutdown.clone()));
        (addr, shutdown, server)
    }

    /// Lit jusqu'à la fermeture par le serveur ; `None` si elle n'arrive pas dans `within`.
    async fn read_until_closed(stream: &mut TcpStream, within: Duration) -> Option<Vec<u8>> {
        let mut received = Vec::new();
        tokio::time::timeout(within, async {
            let mut buffer = [0u8; 1024];
            loop {
                match stream.read(&mut buffer).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => received.extend_from_slice(&buffer[..n]),
                }
            }
        })
        .await
        .ok()?;
        Some(received)
    }

    #[tokio::test]
    async fn une_connexion_lente_sur_les_en_tetes_est_coupee() {
        let (addr, shutdown, server) = start().await;
        let mut slow = TcpStream::connect(addr).await.expect("connexion");
        // En-tête commencé, jamais terminé.
        slow.write_all(b"GET /api/v1/me HTTP/1.1\r\nHost: console\r\n")
            .await
            .expect("envoi");
        let started = tokio::time::Instant::now();
        let received = read_until_closed(&mut slow, Duration::from_secs(5))
            .await
            .expect("connexion fermée par le serveur");
        let elapsed = started.elapsed();
        assert!(
            elapsed >= Duration::from_millis(400) && elapsed < Duration::from_secs(3),
            "fermée après {elapsed:?}"
        );
        // Aucune réponse 200 : la requête n'a jamais atteint une route.
        assert!(!String::from_utf8_lossy(&received).contains(" 200 "));

        // Une requête complète passe, avec l'adresse du pair.
        let mut ok = TcpStream::connect(addr).await.expect("connexion");
        ok.write_all(b"GET /api/v1/me HTTP/1.1\r\nHost: console\r\nConnection: close\r\n\r\n")
            .await
            .expect("envoi");
        let response = read_until_closed(&mut ok, Duration::from_secs(5))
            .await
            .expect("réponse");
        let response = String::from_utf8_lossy(&response);
        assert!(response.starts_with("HTTP/1.1 200"), "{response}");
        assert!(
            response.contains(&ok.local_addr().expect("adresse").to_string()),
            "{response}"
        );
        shutdown.cancel();
        tokio::time::timeout(Duration::from_secs(5), server)
            .await
            .expect("arrêt")
            .expect("tâche");
    }

    /// Lit une réponse complète (en-tête et corps de `Content-Length` octets) sans attendre la
    /// fermeture.
    async fn read_response(stream: &mut TcpStream) -> String {
        let mut received = Vec::new();
        let mut buffer = [0u8; 1024];
        loop {
            let text = String::from_utf8_lossy(&received).into_owned();
            if let Some((head, body)) = text.split_once("\r\n\r\n") {
                let length = head
                    .lines()
                    .find_map(|line| line.strip_prefix("content-length: "))
                    .and_then(|value| value.trim().parse::<usize>().ok())
                    .expect("content-length");
                if body.len() >= length {
                    return text;
                }
            }
            let n = tokio::time::timeout(Duration::from_secs(3), stream.read(&mut buffer))
                .await
                .expect("réponse")
                .expect("lecture");
            assert_ne!(n, 0, "connexion fermée avant la fin de la réponse");
            received.extend_from_slice(&buffer[..n]);
        }
    }

    /// Comportement de hyper, figé ici pour qu'une montée de version qui le change se voie : le
    /// délai des en-têtes court aussi entre deux requêtes d'une connexion persistante, qui est donc
    /// fermée après ce délai d'inactivité. Le proxy inverse doit fermer ses connexions inactives
    /// vers l'amont avant (docs/exploitation/serveur.md, section Réseau).
    #[tokio::test]
    async fn une_connexion_persistante_inactive_est_fermee_apres_le_delai_des_en_tetes() {
        let (addr, shutdown, _server) = start().await;
        let mut stream = TcpStream::connect(addr).await.expect("connexion");
        let request = b"GET /api/v1/me HTTP/1.1\r\nHost: console\r\n\r\n";
        stream.write_all(request).await.expect("envoi");
        assert!(read_response(&mut stream).await.starts_with("HTTP/1.1 200"));
        tokio::time::sleep(SHORT.header_read_timeout * 3).await;
        let mut buffer = [0u8; 64];
        let read = tokio::time::timeout(Duration::from_secs(1), stream.read(&mut buffer))
            .await
            .expect("fermeture déjà constatée");
        assert!(
            matches!(read, Ok(0) | Err(_)),
            "connexion inactive encore ouverte : {read:?}"
        );
        shutdown.cancel();
    }

    #[tokio::test]
    async fn une_requete_ordinaire_trop_longue_recoit_408() {
        let (addr, shutdown, _server) = start().await;
        let mut stream = TcpStream::connect(addr).await.expect("connexion");
        stream
            .write_all(
                b"POST /api/v1/executions/42/cancel HTTP/1.1\r\nHost: console\r\n\
                  Content-Length: 0\r\nConnection: close\r\n\r\n",
            )
            .await
            .expect("envoi");
        let response = read_until_closed(&mut stream, Duration::from_secs(3))
            .await
            .expect("réponse avant la fin du traitement");
        let response = String::from_utf8_lossy(&response);
        assert!(response.starts_with("HTTP/1.1 408"), "{response}");
        assert!(response.contains("request_timeout"), "{response}");
        shutdown.cancel();
    }

    /// L'export du journal d'audit suit son propre délai (`ApiConfig::export_timeout`).
    #[tokio::test]
    async fn l_export_d_audit_n_est_pas_coupe_par_le_delai_de_requete() {
        let (addr, shutdown, _server) = start().await;
        let mut stream = TcpStream::connect(addr).await.expect("connexion");
        stream
            .write_all(
                b"POST /api/v1/audit/export HTTP/1.1\r\nHost: console\r\n\
                  Content-Length: 0\r\nConnection: close\r\n\r\n",
            )
            .await
            .expect("envoi");
        let response = read_until_closed(&mut stream, Duration::from_secs(5))
            .await
            .expect("réponse");
        let response = String::from_utf8_lossy(&response);
        assert!(response.starts_with("HTTP/1.1 200"), "{response}");
        assert!(response.ends_with("fichier"), "{response}");
        shutdown.cancel();
    }

    #[tokio::test]
    async fn le_flux_sse_n_est_pas_coupe_par_le_delai_de_requete() {
        let (addr, shutdown, _server) = start().await;
        let mut stream = TcpStream::connect(addr).await.expect("connexion");
        stream
            .write_all(b"GET /api/v1/executions/42/events HTTP/1.1\r\nHost: console\r\n\r\n")
            .await
            .expect("envoi");
        // Quatre fois le délai de requête et le délai des en-têtes : le flux continue.
        let mut received = Vec::new();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        let mut buffer = [0u8; 1024];
        while tokio::time::Instant::now() < deadline {
            let n = tokio::time::timeout(Duration::from_secs(1), stream.read(&mut buffer))
                .await
                .expect("le flux émet encore")
                .expect("lecture");
            assert_ne!(n, 0, "flux SSE fermé par le serveur");
            received.extend_from_slice(&buffer[..n]);
        }
        let text = String::from_utf8_lossy(&received);
        assert!(text.starts_with("HTTP/1.1 200"), "{text}");
        assert!(
            text.contains("data: 10"),
            "trames au-delà du délai : {text}"
        );
        shutdown.cancel();
    }

    /// Requête sur sa propre connexion, fermée après la réponse.
    async fn get_once(addr: SocketAddr, path: &str) -> String {
        let mut stream = TcpStream::connect(addr).await.expect("connexion");
        let request = format!("GET {path} HTTP/1.1\r\nHost: console\r\nConnection: close\r\n\r\n");
        stream.write_all(request.as_bytes()).await.expect("envoi");
        let response = read_until_closed(&mut stream, Duration::from_secs(5))
            .await
            .expect("connexion fermée après la réponse");
        String::from_utf8_lossy(&response).into_owned()
    }

    /// Rejoue `GET /me` jusqu'à ce qu'une place rendue le serve.
    async fn served_again(addr: SocketAddr) {
        tokio::time::timeout(Duration::from_secs(5), async {
            while !get_once(addr, "/api/v1/me")
                .await
                .starts_with("HTTP/1.1 200")
            {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("place non rendue");
    }

    /// Lit la prochaine partie d'un flux ouvert.
    async fn next_part(stream: &mut TcpStream) -> String {
        let mut buffer = [0u8; 1024];
        let n = tokio::time::timeout(Duration::from_secs(3), stream.read(&mut buffer))
            .await
            .expect("flux muet")
            .expect("lecture");
        assert_ne!(n, 0, "connexion en place fermée par le serveur");
        String::from_utf8_lossy(&buffer[..n]).into_owned()
    }

    async fn open_events(addr: SocketAddr) -> TcpStream {
        let mut stream = TcpStream::connect(addr).await.expect("connexion");
        stream
            .write_all(b"GET /api/v1/executions/42/events HTTP/1.1\r\nHost: console\r\n\r\n")
            .await
            .expect("envoi");
        assert!(next_part(&mut stream).await.starts_with("HTTP/1.1 200"));
        stream
    }

    #[tokio::test]
    async fn toutes_les_places_prises_une_connexion_recoit_503_et_les_autres_continuent() {
        let (addr, shutdown, server) = start_with(OperatorLimits {
            max_connections: 2,
            ..SHORT
        })
        .await;
        let mut first = open_events(addr).await;
        let second = open_events(addr).await;

        let refused_before = metrics::OPERATOR_CONNECTIONS_REFUSED.get(&[]);
        for _ in 0..3 {
            let refused = get_once(addr, "/api/v1/me").await;
            assert!(refused.starts_with("HTTP/1.1 503"), "{refused}");
            assert!(refused.contains("retry-after: 5"), "{refused}");
            assert!(refused.contains("connection: close"), "{refused}");
            assert!(refused.contains(r#""code":"server_busy""#), "{refused}");
        }
        assert!(metrics::OPERATOR_CONNECTIONS_REFUSED.get(&[]) >= refused_before + 3);
        // Les sondes répondent encore.
        let probe = get_once(addr, "/healthz").await;
        assert!(probe.starts_with("HTTP/1.1 200"), "{probe}");

        // Le premier flux n'a pas été coupé.
        for _ in 0..3 {
            assert!(next_part(&mut first).await.contains("data: "));
        }
        // Une place rendue sert la connexion suivante.
        drop(second);
        served_again(addr).await;
        assert!(next_part(&mut first).await.contains("data: "));

        drop(first);
        shutdown.cancel();
        tokio::time::timeout(Duration::from_secs(5), server)
            .await
            .expect("arrêt")
            .expect("tâche");
    }

    #[tokio::test]
    async fn un_websocket_garde_sa_place_jusqu_a_sa_fermeture() {
        let (addr, shutdown, _server) = start_with(OperatorLimits {
            max_connections: 1,
            ..SHORT
        })
        .await;
        let mut viewer = TcpStream::connect(addr).await.expect("connexion");
        viewer
            .write_all(
                b"GET /api/v1/terminal-sessions/42/viewer HTTP/1.1\r\nHost: console\r\n\
                  Connection: upgrade\r\nUpgrade: essai\r\n\r\n",
            )
            .await
            .expect("envoi");
        assert!(next_part(&mut viewer).await.starts_with("HTTP/1.1 101"));
        // Au-delà des délais de l'écouteur : toujours comptée, toujours servie.
        tokio::time::sleep(SHORT.header_read_timeout * 2).await;
        let refused = get_once(addr, "/api/v1/me").await;
        assert!(refused.starts_with("HTTP/1.1 503"), "{refused}");
        viewer.write_all(b"frappe").await.expect("envoi");
        assert_eq!(next_part(&mut viewer).await, "frappe");
        drop(viewer);
        served_again(addr).await;
        shutdown.cancel();
    }

    #[tokio::test]
    async fn les_refus_sont_eux_memes_bornes() {
        let (addr, shutdown, _server) = start_with(OperatorLimits {
            max_connections: 1,
            ..SHORT
        })
        .await;
        let mut held = open_events(addr).await;
        // Connexions muettes au-delà du plafond : elles prennent toutes les places de refus.
        let mut silent = Vec::new();
        for _ in 0..MAX_REFUSALS {
            silent.push(TcpStream::connect(addr).await.expect("connexion"));
        }
        let mut extra = TcpStream::connect(addr).await.expect("connexion");
        let received = read_until_closed(&mut extra, Duration::from_millis(300))
            .await
            .expect("fermée aussitôt");
        assert!(received.is_empty(), "réponse au-delà des places de refus");
        // Elles les rendent au bout du délai des en-têtes ; le refus répond de nouveau.
        for stream in &mut silent {
            assert!(
                read_until_closed(stream, Duration::from_secs(5))
                    .await
                    .is_some(),
                "connexion muette encore ouverte"
            );
        }
        let refused = get_once(addr, "/api/v1/me").await;
        assert!(refused.starts_with("HTTP/1.1 503"), "{refused}");
        assert!(next_part(&mut held).await.contains("data: "));
        shutdown.cancel();
    }

    /// Issue #415 : une requête qui ne se termine pas ne retient pas l'arrêt au-delà de la borne.
    #[tokio::test]
    async fn l_arret_ferme_les_requetes_encore_en_cours_apres_la_borne() {
        let (addr, shutdown, server) = start_with(OperatorLimits {
            shutdown_grace: Duration::from_millis(300),
            ..SHORT
        })
        .await;
        let mut stream = open_events(addr).await;
        shutdown.cancel();
        tokio::time::timeout(Duration::from_secs(5), server)
            .await
            .expect("arrêt borné")
            .expect("tâche");
        assert!(
            read_until_closed(&mut stream, Duration::from_secs(5))
                .await
                .is_some(),
            "connexion encore ouverte"
        );
    }

    #[test]
    fn les_refus_sont_journalises_sans_inonder_le_journal() {
        let mut log = RefusalLog::default();
        let start = Instant::now();
        assert_eq!(log.note(start), Some(1), "premier refus journalisé");
        for _ in 0..500 {
            assert_eq!(log.note(start + REFUSAL_LOG_INTERVAL / 2), None);
        }
        assert_eq!(log.note(start + REFUSAL_LOG_INTERVAL), Some(501));
        assert_eq!(log.note(start + REFUSAL_LOG_INTERVAL), None);
    }

    #[test]
    fn les_routes_longues_sont_reconnues_par_methode_et_gabarit() {
        assert!(is_long_route(
            &Method::GET,
            "/api/v1/executions/{id}/events"
        ));
        assert!(is_long_route(&Method::PUT, "/api/v1/agent-releases"));
        assert!(!is_long_route(&Method::GET, "/api/v1/agent-releases"));
        assert!(!is_long_route(&Method::GET, "/api/v1/machines/{id}"));
    }

    /// Un export ajouté au contrat est une route longue, ou figure ici : ceux des correctifs et des
    /// logiciels du parc n'ont pas de délai propre (lecture en base, 50 000 lignes au plus), le délai
    /// commun les borne.
    #[test]
    fn chaque_export_a_un_delai_choisi() {
        const COMMON_TIMEOUT: [&str; 3] = [
            "/software/export",
            "/windows-updates/export",
            "/windows-updates/machines/export",
        ];
        let contract = rmm_server_api::openapi();
        let exports: Vec<_> = contract
            .paths
            .paths
            .iter()
            .filter(|(path, _)| path.ends_with("/export"))
            .collect();
        assert!(exports.len() >= 4, "{} exports", exports.len());
        for (path, item) in exports {
            let method = if item.post.is_some() {
                Method::POST
            } else {
                Method::GET
            };
            assert_ne!(
                is_long_route(&method, &format!("/api/v1{path}")),
                COMMON_TIMEOUT.contains(&path.as_str()),
                "{method} {path}"
            );
        }
    }

    #[test]
    fn les_routes_longues_existent_dans_le_contrat() {
        let contract = rmm_server_api::openapi();
        for (method, template) in LONG_ROUTES {
            let path = template.strip_prefix("/api/v1").expect("préfixe /api/v1");
            let item = contract
                .paths
                .paths
                .get(path)
                .unwrap_or_else(|| panic!("{template} absent du contrat de l'API"));
            if let Some(method) = method {
                let declared = match *method {
                    Method::PUT => item.put.is_some(),
                    Method::POST => item.post.is_some(),
                    Method::GET => item.get.is_some(),
                    _ => false,
                };
                assert!(declared, "{method} {template} absent du contrat");
            }
        }
    }
}
