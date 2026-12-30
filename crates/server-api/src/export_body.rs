//! Envoi d'un fichier exporté (journal d'audit, journaux Windows). Le fichier est en mémoire : tant
//! qu'il l'est, il garde sa place d'export. Les deux partent ensemble, au plus tôt de la fin de
//! l'envoi, de l'abandon du client et du délai d'envoi
//! ([`ApiConfig::export_send_timeout`](crate::ApiConfig)).

use std::io;
use std::pin::Pin;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::{Context, Poll};
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::http::HeaderValue;
use axum::http::header::{CONTENT_DISPOSITION, CONTENT_LENGTH, CONTENT_TYPE};
use axum::response::{IntoResponse, Response};
use futures_util::Stream;
use tokio::task::AbortHandle;

use crate::routes::eventlogs::ExportSlot;

/// Taille d'un morceau. Chaque morceau est une copie : une tranche de `Bytes` retiendrait tout le
/// fichier dans le tampon d'écriture de la connexion.
const CHUNK_BYTES: usize = 64 * 1024;

/// Fichier pas encore entièrement remis à la connexion, et la place qu'il occupe.
struct Held {
    rest: Bytes,
    _slot: ExportSlot,
}

/// Corps de la réponse. Le délai court dans une tâche à part : quand le client ne lit plus, la
/// connexion ne demande plus rien au corps, qui ne pourrait pas constater lui-même l'échéance.
struct ExportBody {
    held: Arc<Mutex<Option<Held>>>,
    finished: bool,
    timer: AbortHandle,
}

fn lock(held: &Mutex<Option<Held>>) -> MutexGuard<'_, Option<Held>> {
    held.lock().unwrap_or_else(PoisonError::into_inner)
}

impl ExportBody {
    fn new(content: String, slot: ExportSlot, limit: Duration) -> Self {
        let held = Arc::new(Mutex::new(Some(Held {
            rest: Bytes::from(content),
            _slot: slot,
        })));
        // Référence faible : un corps abandonné libère tout sans attendre la tâche.
        let watched = Arc::downgrade(&held);
        let timer = tokio::spawn(async move {
            tokio::time::sleep(limit).await;
            if let Some(held) = watched.upgrade()
                && lock(&held).take().is_some()
            {
                tracing::warn!(
                    ?limit,
                    "envoi d'un export interrompu : durée maximale dépassée"
                );
            }
        })
        .abort_handle();
        Self {
            held,
            finished: false,
            timer,
        }
    }
}

impl Drop for ExportBody {
    fn drop(&mut self) {
        self.timer.abort();
    }
}

impl Stream for ExportBody {
    type Item = io::Result<Bytes>;

    fn poll_next(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let this = self.get_mut();
        if this.finished {
            return Poll::Ready(None);
        }
        let mut held = lock(&this.held);
        let Some(file) = held.as_mut() else {
            // Échéance passée : le client voit un fichier interrompu, non un fichier court.
            this.finished = true;
            return Poll::Ready(Some(Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "durée maximale d'envoi de l'export dépassée",
            ))));
        };
        let size = file.rest.len().min(CHUNK_BYTES);
        let chunk = Bytes::copy_from_slice(&file.rest.split_to(size));
        if file.rest.is_empty() {
            *held = None;
            this.finished = true;
        }
        Poll::Ready((!chunk.is_empty()).then_some(Ok(chunk)))
    }
}

/// Réponse portant le fichier `content` et la place `slot`, envoyée en `limit` au plus.
pub(crate) fn export_response(
    content_type: &'static str,
    disposition: HeaderValue,
    content: String,
    slot: ExportSlot,
    limit: Duration,
) -> Response {
    let length = HeaderValue::from(content.len());
    (
        [
            (CONTENT_TYPE, HeaderValue::from_static(content_type)),
            (CONTENT_DISPOSITION, disposition),
            (CONTENT_LENGTH, length),
        ],
        Body::from_stream(ExportBody::new(content, slot, limit)),
    )
        .into_response()
}
