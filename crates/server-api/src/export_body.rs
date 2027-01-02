//! Préparation et envoi d'un fichier exporté (journal d'audit, journaux Windows).
//!
//! - **Préparation** ([`run_detached`]) : arrêtée au départ du client ou à l'arrêt du serveur.
//! - **Envoi** ([`export_response`]) : une tâche tient le fichier et sa place d'export, et remet un
//!   morceau chaque fois que la connexion en demande un. Le fichier et la place partent ensemble, au
//!   plus tôt de la fin de l'envoi, du départ du client et des bornes [`SendLimits`].
//! - **Trace** : l'entrée de l'export est écrite avant le premier octet ; sans elle, aucun fichier n'est
//!   rendu. Elle dit que le fichier est prêt et que son envoi commence, pas qu'il est arrivé. Le journal
//!   est en ajout seul : un envoi coupé ajoute une seconde entrée, en échec, reliée à la première par
//!   `details.export_id`.

use std::io;
use std::pin::Pin;
use std::task::{Context, Poll};
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::http::header::{CONTENT_DISPOSITION, CONTENT_LENGTH, CONTENT_TYPE};
use axum::http::{HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use futures_util::Stream;
use rmm_server_core::{AuditEvent, OrgScope, Outcome};
use serde_json::json;
use tokio::sync::mpsc;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::error::ApiError;
use crate::routes::eventlogs::ExportSlot;
use crate::state::ApiState;

/// Taille d'un morceau. Chaque morceau est une copie : une tranche de `Bytes` retiendrait tout le
/// fichier dans le tampon d'écriture de la connexion.
const CHUNK_BYTES: usize = 64 * 1024;

/// Temps laissé à un envoi en cours quand le serveur s'arrête : moins que l'attente de l'écouteur
/// opérateur (10 s), pour que la trace d'un envoi coupé soit encore écrite.
pub(crate) const STOP_GRACE: Duration = Duration::from_secs(5);

/// Lance `export` dans une tâche détachée, attendue à l'arrêt du serveur (#415) : la tentative est
/// inscrite même si le client est parti. Le jeton reçu par `export` est annulé quand le gestionnaire
/// est abandonné (client parti) et à l'arrêt du serveur.
pub(crate) async fn run_detached<F>(
    state: &ApiState,
    export: impl FnOnce(CancellationToken) -> F,
) -> Result<Response, ApiError>
where
    F: Future<Output = Result<Response, ApiError>> + Send + 'static,
{
    let cancelled = state.relay().stopping().child_token();
    let _client_gone = cancelled.clone().drop_guard();
    let task = state.relay().spawn_traced(export(cancelled));
    task.await.map_err(|error| {
        tracing::error!(%error, "export interrompu");
        ApiError::internal()
    })?
}

/// Raison d'une préparation annulée par le jeton de [`run_detached`].
pub(crate) fn cancellation(state: &ApiState) -> ApiError {
    if state.relay().stopping().is_cancelled() {
        ApiError::server_stopping()
    } else {
        client_closed()
    }
}

/// Code inscrit au journal ; la réponse n'a plus de destinataire.
pub(crate) fn client_closed() -> ApiError {
    ApiError::new(
        StatusCode::BAD_REQUEST,
        "client_closed",
        "le client a fermé la connexion avant la fin de l'export",
    )
}

/// `event`, inscrit en échec avec le code de `error`.
pub(crate) fn failed(mut event: AuditEvent, error: &ApiError) -> AuditEvent {
    event.details["error"] = json!(error.code());
    event.outcome(Outcome::Failure)
}

/// Bornes de l'envoi.
#[derive(Debug, Clone, Copy)]
struct SendLimits {
    /// Attente maximale entre deux demandes de la connexion.
    idle: Duration,
    /// Durée totale, même si l'envoi progresse.
    total: Duration,
}

/// Fichier prêt à partir, et la place d'export qu'il occupe.
pub(crate) struct ExportFile {
    pub content_type: &'static str,
    pub disposition: HeaderValue,
    pub content: String,
    pub slot: ExportSlot,
}

/// Inscrit `event`, puis rend la réponse portant `file`. Si l'écriture échoue, l'erreur remplace le
/// fichier. Un envoi coupé est inscrit à son tour, sous l'action `interrupted`.
pub(crate) async fn export_response(
    state: &ApiState,
    file: ExportFile,
    scope: OrgScope,
    mut event: AuditEvent,
    interrupted: &'static str,
) -> Result<Response, ApiError> {
    let export_id = Uuid::new_v4();
    event.details["export_id"] = json!(export_id);
    state.db().record_audit(&scope, event.clone()).await?;
    let ExportFile {
        content_type,
        disposition,
        content,
        slot,
    } = file;
    let config = state.config();
    let limits = SendLimits {
        idle: config.export_send_idle_timeout,
        total: config.export_send_timeout,
    };
    let length = content.len();
    let (body, sender) = channel(length);
    let state = state.clone();
    // Tâche tracée : l'arrêt du serveur attend l'écriture de la trace.
    state.relay().clone().spawn_traced(async move {
        let Sender { mut demand, chunks } = sender;
        let stopping = state.relay().stopping();
        let sent = transmit(content.into(), limits, &stopping, &mut demand, &chunks).await;
        // Le fichier n'est plus en mémoire : sa place part avec lui, avant le dernier morceau. Un client
        // qui a tout reçu peut relancer un export aussitôt.
        drop(slot);
        let Cut { error, sent_bytes } = match sent {
            Ok(last) => {
                let sent_bytes = length - last.len();
                if chunks.send(last).await.is_ok() {
                    return;
                }
                Cut {
                    error: client_closed(),
                    sent_bytes,
                }
            }
            Err(cut) => cut,
        };
        drop(chunks);
        tracing::warn!(
            code = error.code(),
            sent_bytes,
            length,
            "envoi d'un export coupé"
        );
        event.action = interrupted;
        event.details = json!({ "export_id": export_id, "sent_bytes": sent_bytes });
        if let Err(error) = state.db().record_audit(&scope, failed(event, &error)).await {
            tracing::error!(%error, %export_id, "trace d'un export coupé non écrite");
        }
    });
    Ok((
        [
            (CONTENT_TYPE, HeaderValue::from_static(content_type)),
            (CONTENT_DISPOSITION, disposition),
            (CONTENT_LENGTH, HeaderValue::from(length)),
        ],
        Body::from_stream(body),
    )
        .into_response())
}

/// Envoi coupé : la raison, et les octets déjà remis à la connexion.
#[derive(Debug)]
struct Cut {
    error: ApiError,
    sent_bytes: usize,
}

/// Remet `rest` morceau par morceau, un par demande, et rend le dernier sans l'envoyer. La connexion
/// ne demande un morceau que lorsqu'elle a écoulé les précédents : une demande est un progrès.
async fn transmit(
    mut rest: Bytes,
    limits: SendLimits,
    stopping: &CancellationToken,
    demand: &mut mpsc::Receiver<()>,
    chunks: &mpsc::Sender<Bytes>,
) -> Result<Bytes, Cut> {
    let length = rest.len();
    let mut deadline = Instant::now() + limits.total;
    let mut stopped = false;
    loop {
        let sent_bytes = length - rest.len();
        let cut = |error| Cut { error, sent_bytes };
        let late = || {
            cut(if stopped {
                ApiError::server_stopping()
            } else {
                ApiError::new(
                    StatusCode::GATEWAY_TIMEOUT,
                    "export_send_timeout",
                    "l'envoi de l'export a dépassé sa durée maximale",
                )
            })
        };
        // Contrôle explicite : une demande déjà prête passerait devant un délai écoulé.
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(late());
        }
        let asked = async {
            if stopped {
                Some(demand.recv().await)
            } else {
                stopping.run_until_cancelled(demand.recv()).await
            }
        };
        match tokio::time::timeout(limits.idle.min(remaining), asked).await {
            Ok(Some(Some(()))) => {}
            Ok(Some(None)) => return Err(cut(client_closed())),
            Ok(None) => {
                stopped = true;
                deadline = deadline.min(Instant::now() + STOP_GRACE);
                continue;
            }
            Err(_) => return Err(late()),
        }
        let chunk = Bytes::copy_from_slice(&rest.split_to(rest.len().min(CHUNK_BYTES)));
        if rest.is_empty() {
            return Ok(chunk);
        }
        if chunks.send(chunk).await.is_err() {
            return Err(cut(client_closed()));
        }
    }
}

/// Côté envoi : les demandes reçues du corps, les morceaux qu'on lui remet.
struct Sender {
    demand: mpsc::Receiver<()>,
    chunks: mpsc::Sender<Bytes>,
}

/// Corps de la réponse : demande un morceau quand la connexion le lit, jamais d'avance. Il ne tient ni
/// le fichier ni sa place : quand le client ne lit plus, la connexion ne demande plus rien au corps,
/// qui ne pourrait pas constater lui-même l'échéance.
struct ExportBody {
    demand: mpsc::Sender<()>,
    chunks: mpsc::Receiver<Bytes>,
    remaining: usize,
    asked: bool,
}

fn channel(length: usize) -> (ExportBody, Sender) {
    let (ask, demand) = mpsc::channel(1);
    let (chunks, receive) = mpsc::channel(1);
    let body = ExportBody {
        demand: ask,
        chunks: receive,
        remaining: length,
        asked: false,
    };
    (body, Sender { demand, chunks })
}

impl Stream for ExportBody {
    type Item = io::Result<Bytes>;

    fn poll_next(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let this = self.get_mut();
        if this.remaining == 0 {
            return Poll::Ready(None);
        }
        if !this.asked {
            this.asked = true;
            if this.demand.try_send(()).is_err() {
                // Envoi déjà coupé : le canal des morceaux, fermé lui aussi, le dit ci-dessous.
                tracing::debug!("demande à un envoi d'export terminé");
            }
        }
        match this.chunks.poll_recv(cx) {
            Poll::Pending => Poll::Pending,
            Poll::Ready(Some(chunk)) => {
                this.asked = false;
                this.remaining = this.remaining.saturating_sub(chunk.len());
                Poll::Ready(Some(Ok(chunk)))
            }
            Poll::Ready(None) => {
                // Le client voit un fichier interrompu, non un fichier court.
                this.remaining = 0;
                Poll::Ready(Some(Err(io::Error::other("envoi de l'export interrompu"))))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use futures_util::StreamExt as _;
    use tokio::task::JoinHandle;

    use super::*;

    const LIMITS: SendLimits = SendLimits {
        idle: Duration::from_secs(60),
        total: Duration::from_secs(900),
    };
    /// Dix morceaux.
    const LENGTH: usize = 10 * CHUNK_BYTES;

    /// Envoi de [`LENGTH`] octets sans base : le dernier morceau part aussitôt.
    fn start(stopping: &CancellationToken) -> (ExportBody, JoinHandle<Result<(), Cut>>) {
        let (body, Sender { mut demand, chunks }) = channel(LENGTH);
        let stopping = stopping.clone();
        let sent = tokio::spawn(async move {
            let content = Bytes::from(vec![b'x'; LENGTH]);
            let last = transmit(content, LIMITS, &stopping, &mut demand, &chunks).await?;
            chunks.send(last).await.expect("corps ouvert");
            Ok(())
        });
        (body, sent)
    }

    /// Lit un morceau toutes les `pause`, jusqu'à la fin ou à l'erreur. Rend les octets reçus.
    async fn read(body: &mut ExportBody, pause: Duration) -> (usize, bool) {
        let mut received = 0;
        while let Some(chunk) = body.next().await {
            match chunk {
                Ok(chunk) => received += chunk.len(),
                Err(_) => return (received, false),
            }
            tokio::time::sleep(pause).await;
        }
        (received, true)
    }

    async fn cut(sent: JoinHandle<Result<(), Cut>>) -> (&'static str, usize) {
        let cut = sent.await.expect("tâche").expect_err("envoi entier");
        (cut.error.code(), cut.sent_bytes)
    }

    #[tokio::test(start_paused = true)]
    async fn un_envoi_lent_qui_progresse_va_a_son_terme() {
        // 50 s par morceau : plus de huit minutes, sans jamais dépasser le délai sans progression.
        let (mut body, sent) = start(&CancellationToken::new());
        let started = Instant::now();
        let read = read(&mut body, Duration::from_secs(50)).await;
        assert_eq!(read, (LENGTH, true));
        assert!(started.elapsed() > Duration::from_secs(5 * 60));
        sent.await.expect("tâche").expect("envoi entier");
    }

    #[tokio::test(start_paused = true)]
    async fn un_envoi_qui_ne_progresse_plus_est_coupe() {
        let (mut body, sent) = start(&CancellationToken::new());
        let started = Instant::now();
        body.next().await.expect("morceau").expect("envoi");
        assert_eq!(cut(sent).await, ("export_send_timeout", CHUNK_BYTES));
        assert_eq!(started.elapsed().as_secs(), LIMITS.idle.as_secs());
        assert_eq!(read(&mut body, Duration::ZERO).await, (0, false));
    }

    #[tokio::test(start_paused = true)]
    async fn un_envoi_qui_progresse_reste_borne() {
        let (body, Sender { mut demand, chunks }) = channel(LENGTH);
        let limits = SendLimits {
            total: Duration::from_secs(120),
            ..LIMITS
        };
        let sent = tokio::spawn(async move {
            let content = Bytes::from(vec![b'x'; LENGTH]);
            let stopping = CancellationToken::new();
            transmit(content, limits, &stopping, &mut demand, &chunks)
                .await
                .map(drop)
        });
        let mut body = body;
        // Morceaux à 0, 50 et 100 s ; l'échéance tombe avant la demande suivante.
        let read = read(&mut body, Duration::from_secs(50)).await;
        assert_eq!(read, (3 * CHUNK_BYTES, false));
        assert_eq!(cut(sent).await, ("export_send_timeout", 3 * CHUNK_BYTES));
    }

    #[tokio::test(start_paused = true)]
    async fn un_client_parti_coupe_l_envoi_aussitot() {
        let (mut body, sent) = start(&CancellationToken::new());
        let started = Instant::now();
        body.next().await.expect("morceau").expect("envoi");
        drop(body);
        assert_eq!(cut(sent).await, ("client_closed", CHUNK_BYTES));
        assert_eq!(started.elapsed(), Duration::ZERO);
    }

    #[tokio::test(start_paused = true)]
    async fn l_arret_du_serveur_laisse_un_court_delai_a_l_envoi() {
        // Un client qui lit : le fichier part en entier malgré l'arrêt.
        let stopping = CancellationToken::new();
        let (mut body, sent) = start(&stopping);
        stopping.cancel();
        assert_eq!(read(&mut body, Duration::ZERO).await, (LENGTH, true));
        sent.await.expect("tâche").expect("envoi entier");

        // Un client qui ne lit pas : coupé au délai d'arrêt, bien avant celui d'un envoi.
        let (body, sent) = start(&stopping);
        let started = Instant::now();
        assert_eq!(cut(sent).await, ("server_stopping", 0));
        assert_eq!(started.elapsed().as_secs(), STOP_GRACE.as_secs());
        drop(body);
    }
}
