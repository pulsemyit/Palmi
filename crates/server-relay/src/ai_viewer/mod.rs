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
//! (#286) : la géométrie, le compte des images et une référence à l'image courante sont recopiés
//! après chaque image dans un état à part ([`View`]), dont le verrou n'est tenu que le temps d'une
//! copie. Une capture garde l'image qu'elle lit, sur un fil bloquant, une à la fois par session.
//!
//! La mémoire d'images de toutes les sessions tient sous un plafond commun ([`budget`]) : place
//! réservée avant chaque allocation, sans attente. Faute de place, l'agent IA reçoit
//! [`AiViewerError::MemoryFull`] ; la session et la prise en main du technicien continuent.

pub mod budget;
pub mod frame;
mod h264;
pub mod input;

use std::pin::Pin;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::task::{Context, Poll, ready};
use std::time::Duration;

use bytes::Bytes;
use futures_util::task::AtomicWaker;
use futures_util::{Sink, Stream};
use rmm_protocol::desktop::{ConsentState, DesktopControl, ScreenInfo, VideoFrame};
use rmm_protocol::ids::SessionId;
use rmm_protocol::relay::{LegRole, RELAY_PROTOCOL_VERSION, RelayFrame, RelayHello};
use rmm_server_core::OrgScope;
use tokio::sync::{Notify, mpsc};
use tokio_util::sync::{CancellationToken, PollSender};

use self::budget::{MemoryFull, OrgImages, Reservation};
use self::frame::{FrameError, FrameStore, Geometry, HeldImage, Snapshot};
use crate::{DATA_TAG, Incoming, Outgoing, Relay, RelayError, lock};

/// Trames en attente entre le relais et le spectateur interne, dans chaque sens. Au-delà, le relais
/// attend (et, si le retard dure, saute des images puis redemande une image clé).
const QUEUE: usize = 64;

/// Octets en attente vers le spectateur interne, trame en décodage comprise : même attente au-delà,
/// une trame de plus au plus. Seule la jambe de l'agent IA attend : chaque technicien a la sienne.
const QUEUE_BYTES: usize = rmm_protocol::MAX_RELAY_FRAME_BYTES;

/// Copies d'une trame vidéo pendant son décodage : la charge utile, le corps, puis les tuiles.
const FRAME_COPIES: usize = 3;

/// Jambe en mémoire : ce que le spectateur interne envoie au relais, ce que le relais lui renvoie.
pub(crate) struct InternalSocket {
    from_viewer: mpsc::Receiver<Incoming>,
    to_viewer: PollSender<Queued>,
    waiting: Arc<Waiting>,
    memory: OrgImages,
}

/// Octets en attente vers le spectateur interne.
#[derive(Default)]
struct Waiting {
    bytes: AtomicUsize,
    /// Le relais, qui attend de la place.
    relay: AtomicWaker,
}

impl Waiting {
    fn full(&self) -> bool {
        self.bytes.load(Ordering::Acquire) >= QUEUE_BYTES
    }
}

/// Part d'une trame dans [`Waiting`], rendue une fois la trame traitée ou jetée.
struct WaitingBytes {
    waiting: Arc<Waiting>,
    len: usize,
}

impl WaitingBytes {
    fn new(waiting: &Arc<Waiting>, len: usize) -> Self {
        waiting.bytes.fetch_add(len, Ordering::AcqRel);
        Self {
            waiting: Arc::clone(waiting),
            len,
        }
    }
}

impl Drop for WaitingBytes {
    fn drop(&mut self) {
        self.waiting.bytes.fetch_sub(self.len, Ordering::AcqRel);
        self.waiting.relay.wake();
    }
}

/// Ce que le relais met en file pour le fil de décodage.
enum Queued {
    Frame {
        bytes: Bytes,
        /// Place d'une image dans le plafond commun.
        held: Option<Reservation>,
        _waiting: WaitingBytes,
    },
    /// Image jetée faute de place, à son rang dans le flux.
    Refused(MemoryFull),
    Close(String),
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
        ready!(self.to_viewer.poll_reserve(cx))
            .map_err(|_| "spectateur interne parti".to_owned())?;
        if self.waiting.full() {
            self.waiting.relay.register(cx.waker());
            // Relu une fois inscrit : la place a pu se libérer entre les deux.
            if self.waiting.full() {
                return Poll::Pending;
            }
        }
        Poll::Ready(Ok(()))
    }

    fn start_send(mut self: Pin<&mut Self>, item: Outgoing) -> Result<(), String> {
        let queued = match item {
            Outgoing::Close { reason, .. } => Queued::Close(reason),
            Outgoing::Binary(bytes) => {
                let image = bytes.first() == Some(&DATA_TAG);
                match image.then(|| self.memory.reserve(bytes.len())).transpose() {
                    Ok(held) => Queued::Frame {
                        _waiting: WaitingBytes::new(&self.waiting, bytes.len()),
                        bytes,
                        held,
                    },
                    Err(full) => Queued::Refused(full),
                }
            }
        };
        self.to_viewer
            .send_item(queued)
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
    /// Le plafond de mémoire d'images commun aux sessions est atteint ([`budget`]) : réessayable.
    #[error("le serveur traite trop d'images de sessions d'agent IA pour l'instant")]
    MemoryFull,
    #[error("capture : {0}")]
    Capture(String),
}

impl From<FrameError> for AiViewerError {
    fn from(error: FrameError) -> Self {
        match error {
            FrameError::TooLarge(width, height) => Self::TooLarge(width, height),
            FrameError::MemoryFull(_) => Self::MemoryFull,
            other => Self::Capture(other.to_string()),
        }
    }
}

/// Pourquoi la dernière image du poste n'est pas rendue.
#[derive(Debug, Clone, Copy)]
enum Refusal {
    TooLarge(u32, u32),
    MemoryFull,
}

/// Ce que le code asynchrone lit de l'image courante, recopié par le fil de décodage après chaque
/// image (#286).
#[derive(Default)]
struct View {
    /// L'image appartient au seul [`FrameStore`] (et à la capture qui la lit) : la référence est
    /// vide le temps que l'image H.264 suivante la remplace.
    current: Option<(Weak<HeldImage>, Geometry)>,
    applied: u64,
    /// Refus de la dernière image (taille, mémoire) ; `None` dès qu'une image passe.
    refusal: Option<Refusal>,
    /// Images refusées depuis l'ouverture.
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
    #[cfg(test)]
    faults: Faults,
}

/// Paniques et retenues demandées par les essais.
#[cfg(test)]
#[derive(Default)]
pub(crate) struct Faults {
    pub(crate) decode: std::sync::atomic::AtomicBool,
    pub(crate) capture: std::sync::atomic::AtomicBool,
    /// Pris par l'essai, il retient les calculs de capture avant leur début.
    capture_gate: tokio::sync::Mutex<()>,
}

#[cfg(test)]
fn fail_if(asked: &std::sync::atomic::AtomicBool) {
    assert!(
        !asked.swap(false, std::sync::atomic::Ordering::AcqRel),
        "panique voulue par l'essai"
    );
}

/// Fil de décodage d'une session : à sa fin, panique comprise, la session est close et la place de
/// ses images rendue, même si l'[`AiViewer`] reste ouvert.
struct Pump(Arc<Shared>);

impl Drop for Pump {
    fn drop(&mut self) {
        self.0.close("session de bureau terminée");
        lock(&self.0.store).discard();
        lock(&self.0.view).current = None;
    }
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
    /// Plafond commun des images, vu de l'organisation de la session.
    memory: OrgImages,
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
        let memory = self.inner.images.share(scope.org_id().clone());
        let socket = InternalSocket {
            from_viewer,
            to_viewer: PollSender::new(to_viewer),
            waiting: Arc::default(),
            memory: memory.clone(),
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
            store: Mutex::new(FrameStore::new(memory.clone())),
            view: Mutex::new(View::default()),
            screens: Mutex::new(None),
            consent: Mutex::new(None),
            updated: Notify::new(),
            close_reason: Mutex::new(None),
            closed: CancellationToken::new(),
            #[cfg(test)]
            faults: Faults::default(),
        });
        let pump = Pump(Arc::clone(&shared));
        let keyframes = to_relay.clone();
        // Décodage hors des fils de l'exécuteur : chaque image H.264 doit être décodée, dans l'ordre.
        tokio::task::spawn_blocking(move || {
            while let Some(message) = from_relay.blocking_recv() {
                // Session quittée : les trames encore en file ne sont pas décodées.
                if pump.0.closed.is_cancelled() || !receive(&pump.0, &keyframes, message) {
                    break;
                }
            }
        });
        Ok(AiViewer {
            session_id,
            to_relay,
            shared,
            capture: Arc::new(tokio::sync::Mutex::new(())),
            memory,
        })
    }
}

/// Une trame du relais pour le spectateur interne ; `false` : la session est finie.
fn receive(shared: &Shared, to_relay: &mpsc::Sender<Incoming>, message: Queued) -> bool {
    let (bytes, mut held, _waiting) = match message {
        Queued::Frame {
            bytes,
            held,
            _waiting,
        } => (bytes, held, _waiting),
        Queued::Refused(full) => {
            refuse(shared, full);
            return true;
        }
        Queued::Close(reason) => {
            shared.close(reason);
            return false;
        }
    };
    if let Some(held) = &mut held
        && let Err(full) = held.grow_to(bytes.len().saturating_mul(1 + FRAME_COPIES))
    {
        refuse(shared, full);
        return true;
    }
    match RelayFrame::decode(&bytes) {
        Ok(RelayFrame::Data(payload)) => {
            let Ok(frame) = VideoFrame::decode(&payload) else {
                return true;
            };
            // Un spectateur en retard saute des images : le relais ne lui rend la suite qu'à partir
            // d'une image clé, qui repart sans référence. Rien à resynchroniser ici.
            let mut store = lock(&shared.store);
            #[cfg(test)]
            fail_if(&shared.faults.decode);
            let outcome = store.push(&frame);
            publish(shared, store, &outcome);
            match outcome {
                Ok(_) => {}
                // La session continue, pour les techniciens aussi. Pas d'image clé redemandée : elle
                // serait refusée de même ; la prochaine capture en demandera une.
                Err(error @ (FrameError::TooLarge(..) | FrameError::MemoryFull(_))) => {
                    tracing::debug!(%error, "image du bureau refusée");
                }
                Err(error) => {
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

/// Image refusée faute de place : la session rend la sienne et attend une image clé.
fn refuse(shared: &Shared, full: MemoryFull) {
    let mut store = lock(&shared.store);
    store.discard();
    publish(shared, store, &Err(full.into()));
}

/// Recopie l'état du décodage pour le code asynchrone, verrou du décodage lâché d'abord.
fn publish(shared: &Shared, store: MutexGuard<'_, FrameStore>, outcome: &Result<bool, FrameError>) {
    let current = store
        .current()
        .map(|(image, geometry)| (Arc::downgrade(&image), geometry));
    let applied = store.applied();
    drop(store);
    let refusal = match outcome {
        Err(FrameError::TooLarge(width, height)) => Some(Refusal::TooLarge(*width, *height)),
        Err(FrameError::MemoryFull(_)) => Some(Refusal::MemoryFull),
        _ => None,
    };
    let changed = refusal.is_some() || matches!(outcome, Ok(true));
    {
        let mut view = lock(&shared.view);
        view.current = current;
        view.applied = applied;
        if changed {
            view.refusal = refusal;
            view.refused += u64::from(refusal.is_some());
        }
    }
    if changed {
        shared.updated.notify_waiters();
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

    /// Pourquoi la dernière image du poste a été refusée (taille, mémoire), si elle l'a été.
    pub fn refusal(&self) -> Option<AiViewerError> {
        lock(&self.shared.view)
            .refusal
            .map(|refusal| match refusal {
                Refusal::TooLarge(width, height) => AiViewerError::TooLarge(width, height),
                Refusal::MemoryFull => AiViewerError::MemoryFull,
            })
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
    /// est arrivée, faux sans attendre davantage si l'image reçue est refusée.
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
    /// attend la première au plus `wait` (une image clé est demandée). Le PNG rendu garde sa place
    /// dans le plafond commun ([`frame::HeldPng`]).
    pub async fn screenshot(
        &self,
        max_side: u32,
        wait: Duration,
    ) -> Result<Snapshot, AiViewerError> {
        self.check_open()?;
        let turn = Arc::clone(&self.capture).lock_owned().await;
        let (image, geometry) = self.current_image(wait).await?;
        // Hors du verrou du décodage, qui continue pendant la réduction et l'encodage. Le tour de
        // capture suit le travail : un appel abandonné ne le rend qu'une fois le calcul fini. La
        // place de la capture la suit jusqu'ici.
        let memory = self.memory.clone();
        #[cfg(test)]
        let shared = Arc::clone(&self.shared);
        tokio::task::spawn_blocking(move || {
            #[cfg(test)]
            {
                drop(shared.faults.capture_gate.blocking_lock());
                fail_if(&shared.faults.capture);
            }
            let shot = frame::snapshot_of(image, geometry, max_side, &memory);
            drop(turn);
            shot
        })
        .await
        .map_err(|error| AiViewerError::Capture(error.to_string()))?
        .map_err(AiViewerError::from)
    }

    /// Image à capturer. Sans image, en demande une et l'attend ; pendant qu'une image H.264
    /// remplace la précédente, attend la suivante. Au plus `wait` en tout.
    async fn current_image(
        &self,
        wait: Duration,
    ) -> Result<(Arc<HeldImage>, Geometry), AiViewerError> {
        let deadline = tokio::time::Instant::now() + wait;
        let mut asked = false;
        loop {
            let (current, applied, refused) = {
                let view = lock(&self.shared.view);
                (view.current.clone(), view.applied, view.refused)
            };
            match current {
                Some((image, geometry)) => {
                    if let Some(image) = image.upgrade() {
                        return Ok((image, geometry));
                    }
                }
                None if !asked => {
                    self.request_keyframe();
                    asked = true;
                }
                None => {}
            }
            let left = deadline.saturating_duration_since(tokio::time::Instant::now());
            let arrived = self.wait_frame(applied, refused, left).await;
            self.check_open()?;
            if !arrived {
                return Err(self.refusal().unwrap_or(AiViewerError::NoImage));
            }
        }
    }

    /// Paniques à déclencher dans cette session.
    #[cfg(test)]
    pub(crate) fn faults(&self) -> &Faults {
        &self.shared.faults
    }

    /// Une capture est-elle en cours (tour pris) ?
    #[cfg(test)]
    pub(crate) fn capturing(&self) -> bool {
        self.capture.try_lock().is_err()
    }

    /// Retient les calculs de capture avant leur début, jusqu'à ce que la garde rendue soit lâchée.
    #[cfg(test)]
    pub(crate) async fn hold_captures(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.shared.faults.capture_gate.lock().await
    }

    /// Attend la fin du calcul de capture en cours, même si son appelant l'a abandonné.
    #[cfg(test)]
    pub(crate) async fn capture_finished(&self) {
        drop(self.capture.lock().await);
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
