//! Spectateur **interne** d'une session de bureau, pour un agent IA (ADR 0022, dépannage visuel ;
//! spec MCP v2 §10).
//!
//! Le spectateur interne est une jambe `viewer` ordinaire du relais, servie par
//! [`Relay::serve_viewer_leg`] comme celle d'un navigateur, mais reliée par des canaux en mémoire au
//! lieu d'un WebSocket : même jeton à usage unique, même image clé à l'arrivée, même numérotation
//! des entrées, mêmes bornes de trames et de débit, même audit (`desktop.join`). Rien ne change pour
//! l'agent du poste, ni pour les techniciens qui regardent la même session dans la console.
//!
//! [`AiViewer`] tient l'image courante ([`frame::FrameStore`] : H.264 décodé par OpenH264, ou
//! tuiles JPEG), rend des captures PNG réduites, et envoie les entrées traduites par [`input`]. Le
//! décodage tourne sur un fil bloquant (`spawn_blocking`), hors des fils de l'exécuteur.
//!
//! Aucun fil de l'exécuteur n'attend le verrou que le décodage tient pendant tout son travail
//! (#286) : la géométrie, le compte des images et l'image courante (`Arc`) sont recopiés après
//! chaque image dans un état à part ([`View`]), dont le verrou n'est tenu que le temps d'une copie.
//! Une capture travaille sur sa copie de l'image, sur un fil bloquant, une à la fois par session.

pub mod frame;
pub mod input;

use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;

use bytes::Bytes;
use futures_util::{Sink, Stream};
use image::RgbImage;
use rmm_protocol::desktop::{ConsentState, DesktopControl, ScreenInfo, VideoFrame};
use rmm_protocol::ids::SessionId;
use rmm_protocol::relay::{LegRole, RELAY_PROTOCOL_VERSION, RelayFrame, RelayHello};
use rmm_server_core::OrgScope;
use tokio::sync::{Notify, mpsc};
use tokio_util::sync::{CancellationToken, PollSender};

use self::frame::{FrameError, FrameStore, Geometry, Snapshot};
use crate::{Incoming, Outgoing, Relay, RelayError, lock};

/// Trames en attente entre le relais et le spectateur interne, dans chaque sens. Au-delà, le relais
/// attend (et, si le retard dure, saute des images puis redemande une image clé).
const QUEUE: usize = 64;

/// Jambe en mémoire : ce que le spectateur interne envoie au relais, ce que le relais lui renvoie.
pub(crate) struct InternalSocket {
    from_viewer: mpsc::Receiver<Incoming>,
    to_viewer: PollSender<Outgoing>,
}

impl Stream for InternalSocket {
    type Item = Result<Incoming, String>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        self.from_viewer
            .poll_recv(cx)
            .map(|message| message.map(Ok))
    }
}

impl Sink<Outgoing> for InternalSocket {
    type Error = String;

    fn poll_ready(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Result<(), String>> {
        self.to_viewer
            .poll_reserve(cx)
            .map_err(|_| "spectateur interne parti".to_owned())
    }

    fn start_send(mut self: Pin<&mut Self>, item: Outgoing) -> Result<(), String> {
        self.to_viewer
            .send_item(item)
            .map_err(|_| "spectateur interne parti".to_owned())
    }

    fn poll_flush(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<Result<(), String>> {
        Poll::Ready(Ok(()))
    }

    fn poll_close(mut self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<Result<(), String>> {
        self.to_viewer.close();
        Poll::Ready(Ok(()))
    }
}

/// Spectateur interne refusé ou session finie.
#[derive(Debug, thiserror::Error)]
pub enum AiViewerError {
    #[error(transparent)]
    Relay(#[from] RelayError),
    /// La session de bureau est finie (motif lisible : refus de consentement, fin par un
    /// technicien, déconnexion du poste…).
    #[error("session de bureau terminée : {0}")]
    Closed(String),
    /// Aucune image reçue dans le délai (consentement en attente, poste qui n'envoie rien).
    #[error("aucune image du poste pour l'instant")]
    NoImage,
    /// L'écran du poste dépasse la taille d'image admise ([`frame::MAX_PIXELS`]).
    #[error("image du poste trop grande : {0}×{1} pixels")]
    TooLarge(u32, u32),
    #[error("capture : {0}")]
    Capture(String),
}

/// Ce que le code asynchrone lit de l'image courante, recopié par le fil de décodage après chaque
/// image (#286).
#[derive(Default)]
struct View {
    current: Option<(Arc<RgbImage>, Geometry)>,
    applied: u64,
    /// Dimensions de la dernière image, refusée pour sa taille ; `None` dès qu'une image passe.
    too_large: Option<(u32, u32)>,
    /// Images refusées pour leur taille depuis l'ouverture.
    refused: u64,
}

/// État partagé entre le spectateur interne et son fil de décodage.
struct Shared {
    /// Tenu par le fil de décodage pendant tout son travail : jamais pris par le code asynchrone.
    store: Mutex<FrameStore>,
    /// Recopie de l'image courante ; verrou tenu le temps d'une copie.
    view: Mutex<View>,
    /// Écrans du poste et écran affiché (`screens` de l'agent).
    screens: Mutex<Option<(Vec<ScreenInfo>, Option<u8>)>>,
    /// Consentement redemandé en cours de session.
    consent: Mutex<Option<ConsentState>>,
    /// Une image a été appliquée.
    updated: Notify,
    close_reason: Mutex<Option<String>>,
    closed: CancellationToken,
}

impl Shared {
    fn close(&self, reason: impl Into<String>) {
        {
            let mut current = lock(&self.close_reason);
            if current.is_none() {
                *current = Some(reason.into());
            }
        }
        self.closed.cancel();
        self.updated.notify_waiters();
    }
}

/// Écrans du poste, tels que l'agent les annonce.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Screens {
    pub screens: Vec<ScreenInfo>,
    /// Écran affiché, `None` : tous les écrans assemblés.
    pub selected: Option<u8>,
}

/// Spectateur interne d'une session de bureau, pour un agent IA.
pub struct AiViewer {
    session_id: SessionId,
    to_relay: mpsc::Sender<Incoming>,
    shared: Arc<Shared>,
    /// Une capture à la fois par session (#286) : attendue sans tenir de fil.
    capture: Arc<tokio::sync::Mutex<()>>,
}

impl std::fmt::Debug for AiViewer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AiViewer")
            .field("session_id", &self.session_id)
            .field("closed", &self.shared.closed.is_cancelled())
            .finish_non_exhaustive()
    }
}

impl Relay {
    /// Attache un spectateur interne à la session de bureau `session_id` de l'organisation de
    /// `scope` (au nom de qui la jambe est journalisée, `desktop.join`). La jambe passe par
    /// [`Relay::serve_viewer_leg`], comme celle d'un navigateur.
    pub fn attach_ai_viewer(
        &self,
        scope: OrgScope,
        session_id: SessionId,
    ) -> Result<AiViewer, AiViewerError> {
        let grant = self.grant_viewer(&scope, session_id)?;
        let (to_relay, from_viewer) = mpsc::channel(QUEUE);
        let (to_viewer, mut from_relay) = mpsc::channel(QUEUE);
        let socket = InternalSocket {
            from_viewer,
            to_viewer: PollSender::new(to_viewer),
        };
        let hello = RelayHello {
            relay_protocol_version: RELAY_PROTOCOL_VERSION,
            session_id,
            role: LegRole::Viewer,
            token: grant.token.into_string(),
        };
        let hello = serde_json::to_string(&hello)
            .map_err(|error| AiViewerError::Capture(error.to_string()))?;
        // File vide et neuve : la place est libre.
        to_relay
            .try_send(Incoming::Text(hello))
            .map_err(|_| AiViewerError::Closed("jambe interne fermée".into()))?;
        let relay = self.clone();
        tokio::spawn(async move { relay.serve_viewer_leg(scope, session_id, socket).await });

        let shared = Arc::new(Shared {
            store: Mutex::new(FrameStore::new()),
            view: Mutex::new(View::default()),
            screens: Mutex::new(None),
            consent: Mutex::new(None),
            updated: Notify::new(),
            close_reason: Mutex::new(None),
            closed: CancellationToken::new(),
        });
        let pump = Arc::clone(&shared);
        let keyframes = to_relay.clone();
        // Décodage hors des fils de l'exécuteur : chaque image H.264 doit être décodée, dans l'ordre.
        tokio::task::spawn_blocking(move || {
            while let Some(message) = from_relay.blocking_recv() {
                if !receive(&pump, &keyframes, message) {
                    break;
                }
            }
            pump.close("session de bureau terminée");
        });
        Ok(AiViewer {
            session_id,
            to_relay,
            shared,
            capture: Arc::new(tokio::sync::Mutex::new(())),
        })
    }
}

/// Une trame du relais pour le spectateur interne ; `false` : la session est finie.
fn receive(shared: &Shared, to_relay: &mpsc::Sender<Incoming>, message: Outgoing) -> bool {
    let bytes = match message {
        Outgoing::Binary(bytes) => bytes,
        Outgoing::Close { reason, .. } => {
            shared.close(reason);
            return false;
        }
    };
    match RelayFrame::decode(&bytes) {
        Ok(RelayFrame::Data(payload)) => {
            let Ok(frame) = VideoFrame::decode(&payload) else {
                return true;
            };
            // Un spectateur en retard saute des images : le relais ne lui rend la suite qu'à partir
            // d'une image clé, qui repart sans référence. Rien à resynchroniser ici.
            let mut store = lock(&shared.store);
            match store.push(&frame) {
                Ok(true) => {
                    let (mut current, applied) = (store.current(), store.applied());
                    drop(store);
                    {
                        let mut view = lock(&shared.view);
                        std::mem::swap(&mut view.current, &mut current);
                        view.applied = applied;
                        view.too_large = None;
                    }
                    shared.updated.notify_waiters();
                    // L'image remplacée est libérée hors du verrou.
                    drop(current);
                }
                Ok(false) => {}
                Err(FrameError::TooLarge(width, height)) => {
                    // La session continue, pour les techniciens aussi. Pas d'image clé redemandée :
                    // elle aurait la même taille ; la prochaine capture en demandera une.
                    drop(store);
                    let replaced = {
                        let mut view = lock(&shared.view);
                        view.too_large = Some((width, height));
                        view.refused += 1;
                        view.current.take()
                    };
                    shared.updated.notify_waiters();
                    drop(replaced);
                    tracing::debug!(width, height, "image du bureau au-delà de la taille admise");
                }
                Err(error) => {
                    drop(store);
                    tracing::debug!(%error, "image du bureau non décodée : image clé redemandée");
                    request_keyframe(to_relay);
                }
            }
            true
        }
        Ok(RelayFrame::Control(json)) => {
            match DesktopControl::parse_from(&json, LegRole::Agent) {
                Ok(DesktopControl::Screens { screens, selected }) => {
                    *lock(&shared.screens) = Some((screens, selected));
                }
                Ok(DesktopControl::Consent { state }) => {
                    *lock(&shared.consent) = Some(state);
                }
                _ => {}
            }
            true
        }
        Ok(RelayFrame::Close(reason)) => {
            shared.close(reason);
            false
        }
        Err(_) => true,
    }
}

fn request_keyframe(to_relay: &mpsc::Sender<Incoming>) {
    if let Ok(json) = DesktopControl::RequestKeyframe.to_json() {
        let frame = Bytes::from(RelayFrame::Control(json).encode());
        if to_relay.try_send(Incoming::Binary(frame)).is_err() {
            tracing::debug!("demande d'image clé non remise au relais");
        }
    }
}

impl AiViewer {
    /// Session du relais.
    pub fn session_id(&self) -> SessionId {
        self.session_id
    }

    /// Motif de fin, si la session est finie.
    pub fn closed(&self) -> Option<String> {
        if !self.shared.closed.is_cancelled() {
            return None;
        }
        Some(
            lock(&self.shared.close_reason)
                .clone()
                .unwrap_or_else(|| "session de bureau terminée".to_owned()),
        )
    }

    /// Attend la fin de la session.
    pub async fn wait_closed(&self) -> String {
        self.shared.closed.cancelled().await;
        self.closed()
            .unwrap_or_else(|| "session de bureau terminée".to_owned())
    }

    fn check_open(&self) -> Result<(), AiViewerError> {
        match self.closed() {
            Some(reason) => Err(AiViewerError::Closed(reason)),
            None => Ok(()),
        }
    }

    /// Écrans annoncés par l'agent du poste.
    pub fn screens(&self) -> Option<Screens> {
        lock(&self.shared.screens)
            .clone()
            .map(|(screens, selected)| Screens { screens, selected })
    }

    /// Dernier état de consentement redemandé en cours de session.
    pub fn consent(&self) -> Option<ConsentState> {
        *lock(&self.shared.consent)
    }

    /// Géométrie de l'image courante (dimensions, écran affiché), s'il y en a une.
    pub fn geometry(&self) -> Option<frame::Geometry> {
        lock(&self.shared.view)
            .current
            .as_ref()
            .map(|(_, geometry)| *geometry)
    }

    /// Images appliquées depuis l'ouverture.
    pub fn frames_applied(&self) -> u64 {
        lock(&self.shared.view).applied
    }

    /// Dimensions de la dernière image du poste, si elle a été refusée pour sa taille.
    pub fn too_large(&self) -> Option<(u32, u32)> {
        lock(&self.shared.view).too_large
    }

    /// Envoie des entrées (déjà traduites et numérotées) au poste, dans l'ordre. `sent` compte les
    /// entrées remises au relais : en cas d'erreur en cours de séquence, les précédentes sont
    /// parties (issue #91, l'appelant l'écrit au journal).
    pub async fn send(
        &self,
        controls: &[DesktopControl],
        sent: &mut usize,
    ) -> Result<(), AiViewerError> {
        self.check_open()?;
        for control in controls {
            // Défense en profondeur : jamais de Ctrl+Alt+Suppr ni de presse-papiers pour un agent IA.
            if matches!(
                control,
                DesktopControl::SecureAttention | DesktopControl::Clipboard { .. }
            ) {
                return Err(AiViewerError::Capture(
                    "entrée interdite à un agent IA".into(),
                ));
            }
            let json = control
                .to_json()
                .map_err(|error| AiViewerError::Capture(error.to_string()))?;
            let frame = Bytes::from(RelayFrame::Control(json).encode());
            tokio::select! {
                delivered = self.to_relay.send(Incoming::Binary(frame)) => {
                    if delivered.is_err() {
                        return Err(AiViewerError::Closed("jambe interne fermée".into()));
                    }
                    *sent += 1;
                }
                () = self.shared.closed.cancelled() => {
                    self.check_open()?;
                }
            }
        }
        Ok(())
    }

    /// Demande une image clé à l'agent du poste (image complète au plus vite).
    pub fn request_keyframe(&self) {
        request_keyframe(&self.to_relay);
    }

    /// Attend une image appliquée **après** `after` images (au plus `timeout`) ; rend vrai si elle
    /// est arrivée, faux sans attendre davantage si l'image reçue est refusée pour sa taille.
    pub async fn wait_frame_after(&self, after: u64, timeout: Duration) -> bool {
        let refused = lock(&self.shared.view).refused;
        self.wait_frame(after, refused, timeout).await
    }

    async fn wait_frame(&self, after: u64, refused: u64, timeout: Duration) -> bool {
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            let notified = self.shared.updated.notified();
            if self.frames_applied() > after {
                return true;
            }
            if self.shared.closed.is_cancelled() || lock(&self.shared.view).refused > refused {
                return false;
            }
            if tokio::time::timeout_at(deadline, notified).await.is_err() {
                return self.frames_applied() > after;
            }
        }
    }

    /// Capture de l'image courante, réduite à `max_side` pixels de grand côté. Sans image encore,
    /// attend la première au plus `wait` (une image clé est demandée).
    pub async fn screenshot(
        &self,
        max_side: u32,
        wait: Duration,
    ) -> Result<Snapshot, AiViewerError> {
        self.check_open()?;
        let turn = Arc::clone(&self.capture).lock_owned().await;
        let (missing, applied, refused) = {
            let view = lock(&self.shared.view);
            (view.current.is_none(), view.applied, view.refused)
        };
        if missing {
            self.request_keyframe();
            self.wait_frame(applied, refused, wait).await;
            self.check_open()?;
        }
        let (current, too_large) = {
            let view = lock(&self.shared.view);
            (view.current.clone(), view.too_large)
        };
        let Some((image, geometry)) = current else {
            return Err(match too_large {
                Some((width, height)) => AiViewerError::TooLarge(width, height),
                None => AiViewerError::NoImage,
            });
        };
        // Hors du verrou du décodage, qui continue pendant la réduction et l'encodage. Le tour de
        // capture suit le travail : un appel abandonné ne le rend qu'une fois le calcul fini.
        tokio::task::spawn_blocking(move || {
            let shot = frame::snapshot_of(&image, geometry, max_side);
            drop(turn);
            shot
        })
        .await
        .map_err(|error| AiViewerError::Capture(error.to_string()))?
        .map_err(|error| AiViewerError::Capture(error.to_string()))
    }

    /// Une capture est-elle en cours (tour pris) ?
    #[cfg(test)]
    pub(crate) fn capturing(&self) -> bool {
        self.capture.try_lock().is_err()
    }

    /// Tient le verrou du décodage pendant `held`, depuis un fil à part, comme un décodage lent
    /// (#286) ; rend une fois le verrou pris.
    #[cfg(test)]
    pub(crate) fn hold_decode_lock(&self, held: Duration) -> std::thread::JoinHandle<()> {
        let shared = Arc::clone(&self.shared);
        let (taken_tx, taken_rx) = std::sync::mpsc::channel();
        let handle = std::thread::spawn(move || {
            let _store = lock(&shared.store);
            taken_tx.send(()).expect("verrou pris");
            std::thread::sleep(held);
        });
        taken_rx.recv().expect("verrou pris");
        handle
    }

    /// Quitte la session. `end_session` : la termine pour tous (trame de fin du relais) ; sinon,
    /// seule cette jambe part et les techniciens qui regardent restent.
    pub async fn leave(&self, end_session: bool, reason: &str) {
        if end_session && !self.shared.closed.is_cancelled() {
            let frame = Bytes::from(RelayFrame::Close(reason.to_owned()).encode());
            if self.to_relay.send(Incoming::Binary(frame)).await.is_err() {
                tracing::debug!("fin de session non remise au relais");
            }
        }
        if self.to_relay.send(Incoming::Close).await.is_err() {
            tracing::debug!("jambe interne déjà fermée");
        }
        self.shared.close(reason.to_owned());
    }
}
