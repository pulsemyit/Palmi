//! Vie d'une session d'agent établie : ordres sortants, `Ping` à chaque battement, détection de
//! connexion morte, enregistrement en base des messages qui doivent survivre (inventaire, sorties
//! et fins de commandes, résultats de déploiement…), diffusion aux abonnés.
//!
//! Fin de session sans session de remplacement : la machine passe hors ligne et ses exécutions de
//! commandes encore en vol sont closes en échec (aucune fin ne viendra plus par cette session). Une
//! session coupée parce que la machine a été désactivée ou retirée ([`AgentHub::disconnect`]) se
//! termine de la même façon.
//!
//! Tout se passe dans la tâche de la session : les écritures en base d'un agent ne bloquent que
//! lui, jamais le registre ni les autres agents.
//!
//! Dans la session, la boucle de la connexion (battements, ordres, lecture des trames) ne
//! s'arrête jamais sur la base : les écritures passent par une file vers l'enregistreur de la
//! session, qui les applique dans l'ordre d'arrivée (état, messages, puis remise de la réponse
//! attendue et diffusion). Une base lente retarde les réponses, elle ne coupe pas la session :
//! sans cela, plus aucun `Ping` ne partait pendant l'écriture et l'agent tenait la connexion pour
//! morte. File pleine : la boucle cesse de lire les trames de l'agent (contre-pression TCP) mais
//! continue d'envoyer ses `Ping`, et ce temps ne compte pas comme un silence de l'agent.
//!
//! La première écriture (en ligne, version, fonctions) est la seule à porter ce que l'agent annonce :
//! si la base ne l'enregistre pas, l'enregistreur la refait ([`ONLINE_RETRY_DELAYS`]) tant que la
//! session est la session courante de l'agent, jamais après sa fin.
//!
//! Le « hors ligne » de la fin que la base n'enregistre pas est confié au rattrapage de la
//! passerelle ([`Catchup`]), qui survit à la session.
//!
//! Bornes d'un agent (#4, #5, #94). Admissions, débit, audit et inventaire sont tenus **par agent**
//! et non par session ([`AgentBudget`], partagé par toutes ses sessions) : une reconnexion ne les
//! remet pas à neuf (#284) :
//! - admissions : quelques reconnexions rapprochées tolérées, puis une toutes les 30 s ; au-delà,
//!   la connexion est fermée avant l'inscription au registre, sans rien écrire en base ;
//! - gros messages : analysés à tour de rôle entre toutes les sessions ([`decoding`]) ; pendant ce
//!   temps, la boucle ne lit pas la trame suivante mais continue d'envoyer `Ping` et ordres, et
//!   l'attente ne compte pas comme un silence de l'agent ;
//! - débit : seau à jetons des messages et des octets reçus ; au-delà, la boucle cesse de lire
//!   le temps de rembourser la dette (contre-pression TCP), sans compter ce temps comme un
//!   silence de l'agent ;
//! - trames illisibles : au-delà de [`MAX_INVALID_FRAMES`], la session est coupée ;
//! - textes de l'agent nettoyés avant enregistrement, audit et diffusion
//!   ([`limits::clean_message`]) ;
//! - audit d'origine agent (`channel.refused`, `agent.update_status`) : seau de l'agent. Un refus de
//!   canal n'est audité que s'il vise une session du relais ouverte pour cette machine, un état de
//!   mise à jour que si le serveur a ordonné cette version à cette machine ;
//! - inventaire : une réponse à une demande du serveur est toujours enregistrée, un envoi spontané
//!   au plus une fois par [`limits::MIN_INVENTORY_INTERVAL`]. Un envoi écarté n'est pas perdu : la
//!   session redemande l'inventaire au premier battement après ce délai, une seule fois par agent. Une
//!   demande restée sans réponse à la coupure est soldée par l'envoi de la connexion suivante. Une
//!   autre machine du même agent (réenrôlement) a droit à son premier inventaire. L'inventaire n'est
//!   pas diffusé (aucun abonné n'en a besoin, la réponse attendue est remise directement).
//!
//! Admission confirmée après l'inscription au registre (#17) : l'état de la machine est relu une
//! fois la session inscrite, avant l'envoi de l'acceptation. Une désactivation ou un retrait
//! survenu pendant la poignée de main est donc vu ici, ou bien coupe la session déjà inscrite.

use std::collections::{HashMap, HashSet};
use std::net::IpAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use rmm_protocol::codec;
use rmm_protocol::handshake::{AgentCapability, AgentInfo, OsFamily, RejectReason, ServerAuth};
use rmm_protocol::help::clean_help_message;
use rmm_protocol::ids::{AgentId, DeploymentId, JobId, RequestId};
use rmm_protocol::messages::{AgentMessage, Correlation, ServerMessage};
use rmm_protocol::package::{InstallUpdatesResult, WindowsUpdate};
use rmm_protocol::update::UpdateState;
use rmm_server_core::metrics;
use rmm_server_core::repo::enrollment::AgentLookup;
use rmm_server_core::repo::machines::MachineStatus;
use rmm_server_core::{AgentEvent, AgentHub, AuditEvent, Database, MachineId, OrgScope, Outcome};
use rmm_server_relay::Relay;
use serde_json::json;
use time::OffsetDateTime;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::{mpsc, oneshot};
use tokio::time::{Instant, MissedTickBehavior};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_util::sync::CancellationToken;

use crate::catchup::{self, Catchup, Lost};
use crate::config::GatewayConfig;
use crate::decoding::{self, Decoded, LargeDecoder};
use crate::handshake::Admitted;
use crate::hub::{self, Hub, Registration};
use crate::limits::{self, AgentBudget};

/// Délai maximal d'écriture d'une trame : au-delà, la connexion est tenue pour morte.
const SEND_TIMEOUT: Duration = Duration::from_secs(30);
/// Délai accordé à la trame de fermeture.
const CLOSE_TIMEOUT: Duration = Duration::from_secs(2);
/// Intervalle minimal entre deux mises à jour de `last_seen_at` pendant une session.
const LAST_SEEN_REFRESH: Duration = Duration::from_secs(60);
/// Attentes avant chaque nouvelle tentative de l'écriture « en ligne » d'ouverture que la base n'a pas
/// enregistrée. Environ trois minutes en tout, plus la durée des tentatives (10 s chacune au plus
/// quand le pool n'a pas de connexion à donner) ; ensuite, la session ne la refait plus.
const ONLINE_RETRY_DELAYS: [Duration; 10] = [
    Duration::from_secs(1),
    Duration::from_secs(2),
    Duration::from_secs(4),
    Duration::from_secs(8),
    Duration::from_secs(15),
    Duration::from_secs(30),
    Duration::from_secs(30),
    Duration::from_secs(30),
    Duration::from_secs(30),
    Duration::from_secs(30),
];
/// Écritures en attente de l'enregistreur, par session.
const WRITE_QUEUE: usize = 64;
/// Trames illisibles (JSON invalide, binaire) tolérées par session ; au-delà, la session est
/// coupée. Un agent plus récent envoie des messages inconnus, pas des trames illisibles.
const MAX_INVALID_FRAMES: u32 = 32;
/// Trames illisibles journalisées une à une ; les suivantes ne le sont plus.
const LOGGED_INVALID_FRAMES: u32 = 4;
/// Durée pendant laquelle la réponse à une recherche de correctifs est encore acceptée (l'agent
/// abandonne la sienne au bout de 15 minutes).
const SCAN_MEMORY: time::Duration = time::Duration::hours(1);

/// Écriture confiée à l'enregistreur de la session.
#[derive(Debug)]
enum Write {
    /// Ouverture : en ligne, avec la version et les fonctions annoncées par l'agent.
    Connected {
        agent_version: String,
        capabilities: Vec<AgentCapability>,
    },
    /// État de la machine.
    Status(MachineStatus, Option<String>),
    /// Message de l'agent, avec la taille de sa trame : enregistré, remis à la requête qui
    /// l'attend, puis diffusé.
    Message(AgentMessage, usize),
}

/// Issue d'une écriture de l'état de la machine.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Saved {
    Done,
    /// La machine n'existe plus pour cet agent (supprimée, ou purgée à la fin de contrat de son
    /// organisation).
    Gone,
    /// La base n'a pas enregistré l'écriture.
    Failed,
}

impl Saved {
    fn from_error(error: &rmm_server_core::Error) -> Self {
        match error {
            rmm_server_core::Error::NotFound => Self::Gone,
            _ => Self::Failed,
        }
    }
}

/// Écriture « en ligne » d'ouverture à refaire.
struct OnlineRetry {
    /// Version et fonctions annoncées ; `None` pour un candidat en période d'essai, qui
    /// n'enregistre que l'état ([`online_write`]).
    announced: Option<(String, Vec<AgentCapability>)>,
    /// Tentatives déjà refaites.
    attempts: usize,
    at: Instant,
}

impl OnlineRetry {
    /// Prochaine tentative, ou `None` une fois toutes les attentes consommées. L'attente est
    /// décalée d'un appareil à l'autre.
    fn after(
        machine: MachineId,
        announced: Option<(String, Vec<AgentCapability>)>,
        attempts: usize,
        now: Instant,
    ) -> Option<Self> {
        let delay = ONLINE_RETRY_DELAYS.get(attempts)?;
        Some(Self {
            announced,
            attempts,
            at: now + catchup::spread(*delay, machine, attempts),
        })
    }
}

/// Pourquoi une session s'est terminée.
#[derive(Debug, Clone, PartialEq, Eq)]
enum SessionEnd {
    /// Arrêt du serveur.
    Shutdown,
    /// Une nouvelle connexion du même agent a pris la place.
    Replaced,
    /// Machine désactivée ou retirée du parc : la session est coupée.
    Revoked,
    /// L'agent a fermé proprement.
    ClosedByAgent,
    /// Fin de flux ou erreur de transport.
    ConnectionLost(String),
    /// Aucune trame de l'agent depuis plusieurs battements.
    HeartbeatTimeout,
    /// Trop de trames illisibles.
    ProtocolViolation,
}

/// Ce qu'est devenue la machine après le « hors ligne » d'une session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Left {
    /// Une session l'a reprise : elle reste en ligne.
    Reconnected,
    /// Hors ligne, ou disparue.
    Offline,
    /// La base n'a pas enregistré l'écriture.
    Unsaved,
}

/// Ce que la session partage avec la passerelle.
pub(crate) struct SessionContext {
    pub(crate) db: Database,
    pub(crate) hub: Arc<Hub>,
    pub(crate) config: GatewayConfig,
    pub(crate) peer: IpAddr,
    pub(crate) shutdown: CancellationToken,
    /// Relais rattaché : un refus de canal n'est audité que pour une de ses sessions.
    pub(crate) relay: Option<Relay>,
    /// Analyse des gros messages, commune à toutes les sessions.
    pub(crate) large_messages: LargeDecoder,
    /// Mises hors ligne à refaire, commune à toutes les sessions.
    pub(crate) catchup: Arc<Catchup>,
}

/// Trames illisibles d'une session : journalisées pour les premières, comptées toutes.
#[derive(Default)]
struct InvalidFrames(u32);

impl InvalidFrames {
    /// Compte une trame illisible ; la fin de la session si elle en a trop envoyé.
    fn note(&mut self, agent: &AgentId, what: &str) -> Option<SessionEnd> {
        self.0 += 1;
        if self.0 <= LOGGED_INVALID_FRAMES {
            tracing::warn!(agent_id = %agent, what, "trame d'agent ignorée");
        }
        if self.0 <= MAX_INVALID_FRAMES {
            return None;
        }
        tracing::warn!(agent_id = %agent, "trop de trames illisibles : session coupée");
        Some(SessionEnd::ProtocolViolation)
    }
}

/// Retire la session du registre quand la tâche se termine, même interrompue.
struct RegistrationGuard {
    hub: Arc<Hub>,
    registration: Registration,
    released: bool,
}

impl RegistrationGuard {
    /// Retire la session ; rend `true` si c'était encore la session courante de l'agent.
    fn release(&mut self) -> bool {
        if self.released {
            return false;
        }
        self.released = true;
        hub::close_pending(&self.registration.pending);
        self.hub
            .unregister(&self.registration.agent, self.registration.generation)
    }
}

impl Drop for RegistrationGuard {
    fn drop(&mut self) {
        self.release();
    }
}

/// Version du serveur : celle des agents construits avec lui (même espace de travail Cargo).
const SERVER_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Étiquette `version` d'un agent dont la version n'est pas reconnue.
const UNKNOWN_VERSION: &str = "unknown";

/// Version au format court `X.Y.Z`, chaque nombre de 1 à 3 chiffres.
fn is_short_semver(version: &str) -> bool {
    let mut parts = version.split('.');
    let numbers = (0..3).all(|_| {
        parts.next().is_some_and(|part| {
            (1..=3).contains(&part.len()) && part.bytes().all(|b| b.is_ascii_digit())
        })
    });
    numbers && parts.next().is_none()
}

/// Étiquette `version` de `rmm_agents_connected`. La version vient de l'agent (donnée non sûre) :
/// 64 versions inventées épuiseraient le plafond de séries de la famille ([`metrics::MAX_SERIES`])
/// et masqueraient la répartition réelle du parc. N'est donc retenue telle quelle qu'une version au
/// format court `X.Y.Z` ET connue de l'instance : celle du serveur, ou une version publiée dans
/// `rmm.agent_releases` (catalogue tenu par l'administrateur de l'instance, retirées comprises).
/// Toute autre vaut `unknown` : la cardinalité est bornée par le catalogue, pas par les agents.
fn version_label(reported: &str, published: impl FnOnce() -> bool) -> &str {
    if !is_short_semver(reported) {
        return UNKNOWN_VERSION;
    }
    if reported == SERVER_VERSION || published() {
        reported
    } else {
        UNKNOWN_VERSION
    }
}

/// [`version_label`] avec le catalogue des versions publiées, lu seulement si la version annoncée
/// est au bon format et n'est pas celle du serveur. Base indisponible : `unknown`.
async fn agent_version_label(db: &Database, reported: &str) -> String {
    let releases = if is_short_semver(reported) && reported != SERVER_VERSION {
        match db.list_agent_releases(true).await {
            Ok(releases) => releases,
            Err(error) => {
                tracing::debug!(%error, "catalogue des versions d'agent illisible");
                Vec::new()
            }
        }
    } else {
        Vec::new()
    };
    version_label(reported, || releases.iter().any(|r| r.version == reported)).to_owned()
}

/// Compte l'agent dans `rmm_agents_connected` le temps de la session, même interrompue.
struct ConnectedGauge {
    os: &'static str,
    version: String,
}

impl ConnectedGauge {
    fn new(os: OsFamily, version: &str) -> Self {
        let os = match os {
            OsFamily::Windows => "windows",
            OsFamily::Linux => "linux",
            OsFamily::Macos => "macos",
            OsFamily::Android => "android",
        };
        metrics::AGENTS_CONNECTED.inc(&[os, version]);
        Self {
            os,
            version: version.to_owned(),
        }
    }
}

impl Drop for ConnectedGauge {
    fn drop(&mut self) {
        metrics::AGENTS_CONNECTED.dec(&[self.os, &self.version]);
    }
}

impl SessionEnd {
    /// Motif pour `rmm_agent_sessions_closed_total`.
    fn label(&self) -> &'static str {
        match self {
            Self::Shutdown => "shutdown",
            Self::Replaced => "replaced",
            Self::Revoked => "revoked",
            Self::ClosedByAgent => "closed_by_agent",
            Self::ConnectionLost(_) => "connection_lost",
            Self::HeartbeatTimeout => "heartbeat_timeout",
            Self::ProtocolViolation => "protocol_violation",
        }
    }
}

/// Première écriture d'une session : la machine passe en ligne. Un agent ordinaire enregistre sa
/// version et ses fonctions ; un **candidat en période d'essai** (ADR 0007, étape 4) n'enregistre
/// rien d'autre que l'état : la version installée reste celle de l'ancien agent. C'est elle que le
/// planificateur compare à la version de la campagne
/// (`Database::close_campaign_targets`) : le succès d'une mise à jour n'est acquis qu'à la
/// connexion de l'agent relancé par le gestionnaire de services après la bascule.
fn online_write(info: &AgentInfo) -> Write {
    if info.on_probation {
        Write::Status(MachineStatus::Online, None)
    } else {
        Write::Connected {
            agent_version: info.agent_version.clone(),
            capabilities: info.capabilities.clone(),
        }
    }
}

/// Une session, de l'inscription au registre jusqu'à sa fin.
struct Session<'a> {
    ctx: &'a SessionContext,
    agent: AgentId,
    machine: MachineId,
    scope: OrgScope,
    /// L'agent attend un accusé de réception des résultats de paquet (`deployment_cancel`).
    acknowledges: AtomicBool,
    /// Bornes de l'agent (débit, audit, inventaire), partagées par toutes ses sessions (#284).
    budget: Arc<AgentBudget>,
    /// Inventaire redemandé (#338, ou envoi écarté) et encore attendu à l'ouverture de la
    /// session : le premier que l'agent envoie à cette connexion en tient lieu.
    owed_inventory: Mutex<Option<RequestId>>,
    /// Recherches de correctifs envoyées à l'agent et sans réponse, avec l'instant de leur envoi. Vidé
    /// à chaque fin d'installation de correctifs : leur résultat ne la verrait pas. Celle que la
    /// session n'a pas envoyée se lit en base ([`Session::recorded_scan`]).
    scans: Mutex<HashMap<RequestId, OffsetDateTime>>,
    /// Exécutions dont un morceau de sortie est perdu et que la base n'a pas pu marquer (#313) : la
    /// marque repart avec leur fin, si cette session la reçoit.
    unmarked_outputs: Mutex<HashSet<JobId>>,
}

/// Relit l'état de la machine une fois la session inscrite (#17) : rend le refus à envoyer si
/// elle a été désactivée ou retirée entre-temps, `Err(None)` si la base ne répond pas.
async fn confirm_admission(
    db: &Database,
    agent: AgentId,
    machine: MachineId,
) -> Result<(), Option<RejectReason>> {
    match db.lookup_agent(agent).await {
        Ok(AgentLookup::Active(session)) if session.machine.id == machine => Ok(()),
        Ok(AgentLookup::Disabled(_)) => Err(Some(RejectReason::AgentDisabled)),
        // Retirée du parc (et peut-être réenrôlée ailleurs) : refusée comme un inconnu.
        Ok(AgentLookup::Active(_) | AgentLookup::Unknown) => {
            Err(Some(RejectReason::EnrollmentRefused))
        }
        Err(error) => {
            tracing::warn!(%agent, %error, "état de la machine non relu : session abandonnée");
            Err(None)
        }
    }
}

/// Fait vivre la session d'un agent admis jusqu'à sa fin.
pub(crate) async fn run<S>(mut ws: WebSocketStream<S>, admitted: Admitted, ctx: &SessionContext)
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let Admitted {
        agent_id,
        session,
        info,
        accepted,
    } = admitted;
    let budget = ctx.hub.budget(agent_id, Instant::now());
    // Avant l'inscription au registre et sans rien écrire : un agent qui se reconnecte en boucle
    // ne remplace pas sa session à chaque tentative (#284). L'agent réessaie selon son délai.
    if !budget.admit(Instant::now()) {
        tracing::warn!(
            agent_id = %agent_id,
            peer = %ctx.peer,
            "reconnexions trop rapprochées de l'agent : connexion fermée"
        );
        metrics::AGENT_SESSIONS_CLOSED.inc(&["throttled"]);
        let close = CloseFrame {
            code: CloseCode::Again,
            reason: "reconnexions trop rapprochées".into(),
        };
        match tokio::time::timeout(CLOSE_TIMEOUT, ws.close(Some(close))).await {
            Ok(Ok(())) | Err(_) => {}
            Ok(Err(error)) => tracing::debug!(%error, "fermeture WebSocket incomplète"),
        }
        return;
    }
    let session = Session {
        ctx,
        agent: agent_id,
        machine: session.machine.id,
        scope: session.scope.with_source_ip(ctx.peer),
        acknowledges: AtomicBool::new(false),
        owed_inventory: Mutex::new(budget.expected_inventory()),
        budget,
        scans: Mutex::new(HashMap::new()),
        unmarked_outputs: Mutex::new(HashSet::new()),
    };
    let registration = ctx
        .hub
        .register(agent_id, session.scope.org_id().clone(), session.machine);
    // Une reprise « hors ligne » d'une session précédente n'a plus lieu d'être.
    ctx.catchup.forget(session.machine);
    let mut guard = RegistrationGuard {
        hub: Arc::clone(&ctx.hub),
        registration,
        released: false,
    };
    // La session est inscrite : une désactivation qui la suit la coupera. Celle qui l'a précédée,
    // pendant la poignée de main, se voit ici.
    if let Err(refusal) = confirm_admission(&ctx.db, agent_id, session.machine).await {
        if let Some(reason) = refusal {
            tracing::warn!(
                agent_id = %agent_id,
                machine = %session.machine,
                ?reason,
                "machine désactivée ou retirée pendant la poignée de main : agent refusé"
            );
            match codec::encode(&ServerAuth::Rejected { reason }) {
                Ok(text) => {
                    if let Err(end) = send_text(&mut ws, text).await {
                        tracing::debug!(agent_id = %agent_id, ?end, "refus non remis");
                    }
                }
                Err(error) => tracing::warn!(%error, "refus non encodable"),
            }
        }
        match tokio::time::timeout(CLOSE_TIMEOUT, ws.close(None)).await {
            Ok(Ok(())) | Err(_) => {}
            Ok(Err(error)) => tracing::debug!(%error, "fermeture WebSocket incomplète"),
        }
        metrics::AGENT_SESSIONS_CLOSED.inc(&[SessionEnd::Revoked.label()]);
        session.finish(&mut guard, &SessionEnd::Revoked).await;
        return;
    }
    session.budget.enter_machine(session.machine);
    // L'acceptation part seulement maintenant : un agent qui se sait accepté est déjà inscrit au
    // registre, donc en ligne pour l'API et joignable par les ordres.
    if let Err(end) = send_text(&mut ws, accepted).await {
        tracing::info!(agent_id = %agent_id, ?end, "acceptation non remise : session abandonnée");
        session.finish(&mut guard, &end).await;
        return;
    }
    let version = agent_version_label(&ctx.db, &info.agent_version).await;
    let connected = ConnectedGauge::new(info.os, &version);
    tracing::info!(
        agent_id = %agent_id,
        machine = %session.machine,
        org = %session.scope.org_id(),
        peer = %ctx.peer,
        agent_version = %info.agent_version,
        on_probation = info.on_probation,
        "session d'agent établie"
    );
    let (writes, queued) = mpsc::channel(WRITE_QUEUE);
    // File neuve : la place est libre, l'état « en ligne » est la première écriture.
    let online = online_write(&info);
    if let Err(error) = writes.try_send(online) {
        tracing::warn!(agent_id = %agent_id, %error, "état « en ligne » non mis en file");
    }
    let pending = Arc::clone(&guard.registration.pending);
    let generation = guard.registration.generation;
    let connection = async {
        // `writes` est rendu avec la fin de la boucle : l'enregistreur vide alors sa file et
        // s'arrête.
        let end = session
            .serve(&mut ws, &mut guard.registration, writes)
            .await;
        if matches!(
            end,
            SessionEnd::Shutdown | SessionEnd::Replaced | SessionEnd::Revoked
        ) {
            match tokio::time::timeout(CLOSE_TIMEOUT, ws.close(None)).await {
                Ok(Ok(())) => {}
                Ok(Err(error)) => tracing::debug!(%error, "fermeture WebSocket incomplète"),
                Err(_) => tracing::debug!("fermeture WebSocket sans réponse"),
            }
        }
        end
    };
    // Les réponses lues avant la fin sont remises avant la fermeture de la table des requêtes.
    let (end, ()) = tokio::join!(connection, session.record(queued, &pending, generation));
    tracing::info!(
        agent_id = %agent_id,
        machine = %session.machine,
        reason = end.label(),
        ?end,
        "session d'agent terminée"
    );
    metrics::AGENT_SESSIONS_CLOSED.inc(&[end.label()]);
    drop(connected);

    session.finish(&mut guard, &end).await;
}

impl Session<'_> {
    /// Fin de session : retire la session du registre et, s'il n'y a pas de session de
    /// remplacement, passe la machine hors ligne et clôt ses exécutions en vol.
    async fn finish(&self, guard: &mut RegistrationGuard, end: &SessionEnd) {
        if !guard.release() {
            return;
        }
        let ended = Instant::now();
        let left = self.set_offline().await;
        if left == Left::Reconnected {
            return;
        }
        // Arrêt du serveur : l'agent poursuit ses exécutions et peut en rapporter la fin à sa
        // reconnexion ; à défaut, l'échéance du planificateur les clôt.
        let unclosed = *end != SessionEnd::Shutdown && !self.fail_inflight_commands().await;
        if left == Left::Unsaved || unclosed {
            self.catch_up(ended, unclosed);
        }
    }

    /// Confie au rattrapage ce que la base n'a pas enregistré à la fin de la session.
    fn catch_up(&self, ended: Instant, close_commands: bool) {
        // Liste pleine : journalisé par elle, une seule fois.
        self.ctx.catchup.add(Lost {
            agent: self.agent,
            machine: self.machine,
            scope: self.scope.clone(),
            close_commands,
            at: ended,
        });
    }

    /// Boucle de la connexion. Ne lit une trame de l'agent qu'avec une place réservée dans la file
    /// de l'enregistreur : elle n'attend donc jamais la base.
    async fn serve<S>(
        &self,
        ws: &mut WebSocketStream<S>,
        registration: &mut Registration,
        writes: mpsc::Sender<Write>,
    ) -> SessionEnd
    where
        S: AsyncRead + AsyncWrite + Unpin,
    {
        let config = self.ctx.config;
        let mut ping =
            tokio::time::interval_at(Instant::now() + config.heartbeat, config.heartbeat);
        ping.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let mut seq: u64 = 0;
        let mut last_frame = Instant::now();
        let mut last_refresh = Instant::now();
        let mut slot = None;
        // Lecture suspendue jusqu'à cet instant : l'agent a dépassé son débit.
        let mut resume_at: Option<Instant> = None;
        let mut throttled: u64 = 0;
        let mut invalid = InvalidFrames::default();
        // Gros message en cours d'analyse ; la trame suivante n'est lue qu'après lui.
        let mut decoding: Option<oneshot::Receiver<Decoded>> = None;
        loop {
            let dead_at = last_frame + config.dead_after();
            tokio::select! {
                () = self.ctx.shutdown.cancelled() => return SessionEnd::Shutdown,
                () = registration.replaced.cancelled() => return SessionEnd::Replaced,
                () = registration.revoked.cancelled() => return SessionEnd::Revoked,
                reserved = writes.reserve(), if slot.is_none() => {
                    // L'enregistreur vit aussi longtemps que cette boucle : la file reste ouverte.
                    let Ok(reserved) = reserved else {
                        return SessionEnd::ConnectionLost("enregistreur arrêté".into());
                    };
                    slot = Some(reserved);
                    // Le compte du silence repart : le temps passé sans lire (file pleine) n'est
                    // pas un silence de l'agent. Sans attente, c'est l'instant de la trame lue.
                    last_frame = Instant::now();
                }
                () = tokio::time::sleep_until(resume_at.unwrap_or(dead_at)), if resume_at.is_some() => {
                    resume_at = None;
                    // Le temps passé sans lire n'est pas un silence de l'agent.
                    last_frame = Instant::now();
                }
                () = tokio::time::sleep_until(dead_at),
                    if slot.is_some() && resume_at.is_none() && decoding.is_none() => {
                    tracing::warn!(
                        agent_id = %self.agent,
                        silence_secs = config.dead_after().as_secs(),
                        "aucune trame de l'agent : connexion tenue pour morte"
                    );
                    return SessionEnd::HeartbeatTimeout;
                }
                _ = ping.tick() => {
                    seq += 1;
                    if let Err(end) = send(ws, &ServerMessage::Ping { seq }).await {
                        return end;
                    }
                    // Inventaire écarté, délai passé : redemandé au battement qui suit.
                    let request_id = RequestId::new_random();
                    if self
                        .budget
                        .claim_deferred_inventory(self.machine, request_id, Instant::now())
                        && let Err(end) =
                            send(ws, &ServerMessage::InventoryRequest { request_id }).await
                    {
                        return end;
                    }
                }
                outgoing = registration.outgoing.recv() => {
                    // Le registre ne garde l'émetteur que tant que la session est inscrite.
                    let Some(outgoing) = outgoing else {
                        return SessionEnd::Replaced;
                    };
                    self.note_scan(&outgoing);
                    if let Err(end) = send(ws, &outgoing).await {
                        return end;
                    }
                }
                decoded = async {
                    match decoding.as_mut() {
                        Some(decoding) => decoding.await,
                        None => std::future::pending().await,
                    }
                }, if decoding.is_some() => {
                    decoding = None;
                    // Le temps passé sans lire n'est pas un silence de l'agent.
                    last_frame = Instant::now();
                    let end = match decoded {
                        Ok(decoded) => {
                            self.accept(decoded, &mut slot, &mut last_refresh, &mut invalid)
                        }
                        Err(_) => Some(SessionEnd::ConnectionLost("analyse interrompue".into())),
                    };
                    if let Some(end) = end {
                        return end;
                    }
                }
                frame = ws.next(),
                    if slot.is_some() && resume_at.is_none() && decoding.is_none() => {
                    let frame = match frame {
                        None => return SessionEnd::ConnectionLost("fin du flux".into()),
                        Some(Err(error)) => return SessionEnd::ConnectionLost(error.to_string()),
                        Some(Ok(frame)) => frame,
                    };
                    last_frame = Instant::now();
                    // Débit de l'agent : au-delà, la lecture attend le remboursement de la dette.
                    let size = frame.len() as f64;
                    let wait = self.budget.take_frame(size, last_frame);
                    if !wait.is_zero() {
                        resume_at = Some(last_frame + wait);
                        throttled += 1;
                        if throttled == 1 {
                            tracing::warn!(
                                agent_id = %self.agent,
                                "débit de l'agent dépassé : lecture ralentie"
                            );
                        }
                    }
                    let end = match frame {
                        Message::Text(text) if decoding::is_large(text.len()) => {
                            decoding = Some(self.ctx.large_messages.decode(text));
                            None
                        }
                        Message::Text(text) => self.accept(
                            decoding::decode(&text),
                            &mut slot,
                            &mut last_refresh,
                            &mut invalid,
                        ),
                        Message::Close(_) => return SessionEnd::ClosedByAgent,
                        Message::Binary(_) => invalid.note(&self.agent, "trame binaire inattendue"),
                        Message::Ping(_) | Message::Pong(_) | Message::Frame(_) => None,
                    };
                    if let Some(end) = end {
                        return end;
                    }
                }
            }
        }
    }

    /// Met un message analysé dans la file de l'enregistreur, à la place réservée ; rend la fin de la
    /// session si l'agent a envoyé trop de trames illisibles.
    fn accept(
        &self,
        (decoded, size): Decoded,
        slot: &mut Option<mpsc::Permit<'_, Write>>,
        last_refresh: &mut Instant,
        invalid: &mut InvalidFrames,
    ) -> Option<SessionEnd> {
        match decoded {
            Ok(AgentMessage::Pong { .. }) => {
                if last_refresh.elapsed() >= LAST_SEEN_REFRESH
                    && let Some(reserved) = slot.take()
                {
                    *last_refresh = Instant::now();
                    reserved.send(Write::Status(MachineStatus::Online, None));
                }
                None
            }
            Ok(message) => {
                if let Some(reserved) = slot.take() {
                    reserved.send(Write::Message(message, size));
                }
                None
            }
            Err(error) => {
                tracing::debug!(agent_id = %self.agent, %error, "trame d'agent illisible");
                invalid.note(&self.agent, "trame illisible")
            }
        }
    }

    /// En ligne, avec ce que l'agent annonce de lui (version, fonctions) : la console sait ainsi,
    /// par exemple, si le bureau distant est pris en charge.
    async fn set_connected(&self, agent_version: &str, capabilities: &[AgentCapability]) -> Saved {
        match self
            .ctx
            .db
            .set_machine_connected(&self.scope, self.machine, agent_version, capabilities)
            .await
        {
            Ok(()) => Saved::Done,
            Err(error) => {
                tracing::warn!(agent_id = %self.agent, %error, "connexion de la machine non enregistrée");
                Saved::from_error(&error)
            }
        }
    }

    /// Refait l'écriture « en ligne » d'ouverture ; rend la tentative suivante si la base ne
    /// l'enregistre toujours pas.
    ///
    /// Rien n'est écrit pour une session finie, remplacée ou coupée : l'état de la machine appartient
    /// alors à la session suivante, ou au « hors ligne » de la fin. Une session qui se termine
    /// **pendant** la tentative n'écrit « hors ligne » qu'après elle ([`run`] attend l'enregistreur) ;
    /// si elle a été remplacée entre-temps par une session elle aussi finie, l'état est corrigé ici.
    async fn retry_online(&self, retry: OnlineRetry, generation: u64) -> Option<OnlineRetry> {
        if !self.ctx.hub.is_current(&self.agent, generation) {
            return None;
        }
        let saved = match &retry.announced {
            Some((version, capabilities)) => self.set_connected(version, capabilities).await,
            None => self.set_status(MachineStatus::Online, None).await,
        };
        let attempts = retry.attempts + 1;
        match saved {
            Saved::Done => {
                tracing::info!(agent_id = %self.agent, attempts, "machine en ligne enregistrée après nouvelle tentative");
                if !self.ctx.hub.is_online(&self.agent) && self.set_offline().await == Left::Unsaved
                {
                    self.catch_up(Instant::now(), false);
                }
                None
            }
            Saved::Gone => None,
            Saved::Failed => {
                let next =
                    OnlineRetry::after(self.machine, retry.announced, attempts, Instant::now());
                if next.is_none() {
                    tracing::warn!(agent_id = %self.agent, attempts, "connexion de la machine non enregistrée : tentatives épuisées");
                }
                next
            }
        }
    }

    /// Passe la machine hors ligne.
    async fn set_offline(&self) -> Left {
        let saved = self.set_status(MachineStatus::Offline, None).await;
        // Une nouvelle session a pu s'inscrire et écrire « en ligne » avant notre « hors ligne » :
        // on rétablit l'état qu'elle a écrit.
        if self.ctx.hub.is_online(&self.agent) {
            self.set_status(MachineStatus::Online, None).await;
            return Left::Reconnected;
        }
        match saved {
            Saved::Failed => Left::Unsaved,
            Saved::Done | Saved::Gone => Left::Offline,
        }
    }

    async fn set_status(&self, status: MachineStatus, agent_version: Option<&str>) -> Saved {
        match self
            .ctx
            .db
            .set_machine_status(&self.scope, self.machine, status, agent_version)
            .await
        {
            Ok(()) => Saved::Done,
            Err(error) => {
                tracing::warn!(
                    agent_id = %self.agent,
                    status = status.as_str(),
                    %error,
                    "état de la machine non enregistré"
                );
                Saved::from_error(&error)
            }
        }
    }

    /// Clôt en échec les exécutions de commandes encore en vol de la machine.
    /// Rend `false` si la base n'a pas enregistré la clôture.
    async fn fail_inflight_commands(&self) -> bool {
        match self
            .ctx
            .db
            .fail_inflight_commands(&self.scope, self.machine)
            .await
        {
            Ok(0) => true,
            Ok(closed) => {
                tracing::info!(
                    agent_id = %self.agent,
                    closed,
                    "exécutions en vol closes en échec à la fin de la session"
                );
                true
            }
            Err(error) => {
                tracing::warn!(
                    agent_id = %self.agent,
                    %error,
                    "exécutions en vol non closes à la fin de la session"
                );
                false
            }
        }
    }

    /// Enregistreur de la session : applique les écritures dans l'ordre jusqu'à la fermeture de
    /// la file, puis rend la main une fois la file vidée. Entre deux écritures, refait celle
    /// d'ouverture si la base ne l'a pas enregistrée.
    async fn record(
        &self,
        mut queued: mpsc::Receiver<Write>,
        pending: &hub::PendingMap,
        generation: u64,
    ) {
        // L'état « en ligne » d'ouverture est la première écriture de la file ([`run`]).
        let mut opening = true;
        let mut retry: Option<OnlineRetry> = None;
        loop {
            // File fermée : la session est finie, il ne reste qu'à vider la file.
            if queued.is_closed() {
                retry = None;
            }
            let due = retry.as_ref().map(|retry| retry.at);
            let write = tokio::select! {
                // L'échéance d'abord : une file toujours pleine ne repousse pas la tentative.
                biased;
                () = tokio::time::sleep_until(due.unwrap_or_else(Instant::now)), if due.is_some() => {
                    if let Some(due) = retry.take()
                        && !queued.is_closed()
                    {
                        retry = self.retry_online(due, generation).await;
                    }
                    continue;
                }
                write = queued.recv() => write,
            };
            let Some(write) = write else {
                return;
            };
            let opening = std::mem::take(&mut opening);
            match write {
                Write::Connected {
                    agent_version,
                    capabilities,
                } => {
                    self.acknowledges.store(
                        capabilities.contains(&AgentCapability::DeploymentCancel),
                        Ordering::Relaxed,
                    );
                    if self.set_connected(&agent_version, &capabilities).await == Saved::Failed {
                        let announced = Some((agent_version, capabilities));
                        retry = OnlineRetry::after(self.machine, announced, 0, Instant::now());
                    }
                }
                Write::Status(status, version) => {
                    let saved = self.set_status(status, version.as_deref()).await;
                    // Machine disparue pendant la session (fin de contrat purgée par une autre
                    // instance, issue #308) : la session se coupe au plus tard à la mise à jour de
                    // présence suivante, et n'écrit plus rien pour l'organisation.
                    if saved == Saved::Gone
                        && status == MachineStatus::Online
                        && self.ctx.hub.disconnect(&self.agent)
                    {
                        tracing::warn!(
                            agent_id = %self.agent,
                            "machine absente de la base : session coupée"
                        );
                    }
                    // Candidat en période d'essai : son ouverture n'écrit que l'état.
                    if opening && saved == Saved::Failed {
                        retry = OnlineRetry::after(self.machine, None, 0, Instant::now());
                    }
                }
                Write::Message(message, size) => self.on_message(message, size, pending).await,
            }
        }
    }

    /// Enregistre ce qui doit survivre, remet une réponse attendue, puis diffuse.
    async fn on_message(&self, mut message: AgentMessage, size: usize, pending: &hub::PendingMap) {
        limits::clean_message(&mut message);
        if let AgentMessage::Inventory { request_id, .. } = message {
            // Ni diffusé ni, s'il n'est pas attendu, enregistré plus d'une fois par intervalle.
            // Écarté, il sera redemandé à la fin du délai.
            let awaited = hub::is_awaited(pending, &message);
            let requests = [request_id, self.take_owed_inventory()];
            if self
                .budget
                .take_inventory(self.machine, awaited, requests, Instant::now())
            {
                self.persist(&message).await;
            } else {
                tracing::debug!(agent_id = %self.agent, "inventaire non demandé trop rapproché : écarté");
            }
            hub::deliver_reply(pending, &message);
            return;
        }
        self.persist(&message).await;
        let delivered = hub::deliver_reply(pending, &message);
        match &message {
            AgentMessage::WindowsUpdates {
                request_id,
                updates,
            } => {
                let sent_at = self.scans().remove(request_id);
                if !delivered {
                    let requested_at = match sent_at {
                        Some(at) => Some(at),
                        None => self.recorded_scan(*request_id).await,
                    };
                    self.store_late_scan(updates, requested_at).await;
                }
            }
            // Des correctifs ont pu être installés, même en cas d'échec : une recherche commencée
            // avant les rendrait encore « en attente ».
            AgentMessage::WindowsUpdatesInstalled(InstallUpdatesResult {
                deployment_id, ..
            })
            | AgentMessage::Error {
                correlation: Correlation::Deployment(deployment_id),
                ..
            } => self.drop_outdated_scans(*deployment_id).await,
            _ => {}
        }
        // Taille de la trame reçue : borne la mémoire que retient la diffusion (#112).
        let published = self.ctx.hub.publish(
            AgentEvent {
                org: self.scope.org_id().clone(),
                machine: self.machine,
                agent: self.agent,
                message,
            },
            size,
        );
        if !published {
            tracing::trace!(agent_id = %self.agent, size, "message de l'agent non diffusé");
        }
    }

    fn take_owed_inventory(&self) -> Option<RequestId> {
        self.owed_inventory
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take()
    }

    /// Redemande l'inventaire après l'installation d'un paquet (issue #338) : l'agent ne l'envoie de
    /// lui-même qu'à la connexion, le logiciel installé n'apparaîtrait qu'à la suivante.
    fn request_inventory(&self) {
        let request_id = RequestId::new_random();
        self.budget.expect_inventory(request_id);
        if let Err(error) = self
            .ctx
            .hub
            .send(&self.agent, ServerMessage::InventoryRequest { request_id })
        {
            tracing::warn!(agent_id = %self.agent, %error, "inventaire non redemandé après l'installation");
        }
    }

    fn scans(&self) -> MutexGuard<'_, HashMap<RequestId, OffsetDateTime>> {
        self.scans.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Retient l'instant d'envoi d'une recherche de correctifs ; oublie celles restées sans réponse.
    fn note_scan(&self, order: &ServerMessage) {
        if let ServerMessage::ListWindowsUpdates { request_id } = order {
            let now = OffsetDateTime::now_utc();
            let mut scans = self.scans();
            scans.retain(|_, sent_at| now - *sent_at < SCAN_MEMORY);
            scans.insert(*request_id, now);
        }
    }

    /// Date de la demande de relevé gardée en base (issue #346) : l'agent renvoie à la reconnexion la
    /// réponse qu'une coupure a retenue, et cette session n'a pas vu partir la demande.
    async fn recorded_scan(&self, request: RequestId) -> Option<OffsetDateTime> {
        match self
            .ctx
            .db
            .update_scan_requested_at(&self.scope, self.machine, request)
            .await
        {
            Ok(requested_at) => requested_at,
            Err(error) => {
                tracing::warn!(agent_id = %self.agent, %error, "demande de relevé des correctifs non relue");
                None
            }
        }
    }

    /// Oublie les recherches de correctifs commencées avant la fin d'une installation de correctifs,
    /// dans la session et en base. Le refus d'un paquet n'y change rien ; dans le doute (base
    /// injoignable), celles de la session sont écartées.
    async fn drop_outdated_scans(&self, deployment: DeploymentId) {
        let outdated = self
            .ctx
            .db
            .drop_outdated_update_scan(&self.scope, self.machine, deployment)
            .await
            .unwrap_or_else(|error| {
                tracing::warn!(agent_id = %self.agent, %error, "recherches de correctifs antérieures non oubliées en base");
                true
            });
        if outdated {
            self.scans().clear();
        }
    }

    /// Relevé de correctifs que plus personne n'attend : la recherche Windows Update a duré plus
    /// longtemps que la requête de l'API (5 minutes, contre 15 pour l'agent). Il est enregistré au
    /// lieu d'être perdu (issue #337), dans la limite du débit d'audit de l'agent, sauf s'il est
    /// périmé : relevé plus récent que `requested_at`, ou installation terminée depuis (`None`, comme
    /// pour une recherche que le serveur n'a pas demandée).
    async fn store_late_scan(
        &self,
        updates: &[WindowsUpdate],
        requested_at: Option<OffsetDateTime>,
    ) {
        let Some(requested_at) = requested_at else {
            tracing::info!(agent_id = %self.agent, "relevé tardif des correctifs périmé : écarté");
            return;
        };
        if !self.audit_allowed("windows_updates.scan") {
            return;
        }
        match self
            .ctx
            .db
            .store_late_pending_updates(&self.scope, self.machine, updates, requested_at)
            .await
        {
            Ok(true) => tracing::info!(
                agent_id = %self.agent,
                count = updates.len(),
                "relevé tardif des correctifs enregistré"
            ),
            Ok(false) => tracing::info!(
                agent_id = %self.agent,
                "relevé tardif des correctifs écarté : un relevé plus récent existe"
            ),
            Err(error) => {
                tracing::warn!(agent_id = %self.agent, %error, "relevé tardif des correctifs non enregistré");
            }
        }
    }

    /// L'agent peut-il encore faire écrire une entrée d'audit ? Au-delà de son seau, l'entrée est
    /// écartée (le journal du serveur garde le message).
    fn audit_allowed(&self, action: &str) -> bool {
        let allowed = self.budget.audit_allowed(Instant::now());
        if !allowed {
            tracing::debug!(agent_id = %self.agent, action, "débit d'audit de l'agent dépassé : entrée écartée");
        }
        allowed
    }

    /// Le serveur a-t-il ordonné cette mise à jour à la machine ? Un état d'une version jamais ordonnée
    /// reste au journal du serveur. Base en erreur : dans le doute, l'état est audité.
    async fn update_was_ordered(&self, version: &str) -> bool {
        self.ctx
            .db
            .agent_update_was_ordered(&self.scope, self.machine, version)
            .await
            .unwrap_or_else(|error| {
                tracing::warn!(agent_id = %self.agent, %error, "ordre de mise à jour non relu");
                true
            })
    }

    async fn persist(&self, message: &AgentMessage) {
        let db = &self.ctx.db;
        let (what, result) = match message {
            AgentMessage::Inventory { inventory, .. } => (
                "inventaire",
                db.store_inventory(&self.scope, self.machine, inventory)
                    .await,
            ),
            AgentMessage::CommandOutput(output) => {
                let result = db
                    .append_command_output(
                        &self.scope,
                        output.job_id,
                        self.machine,
                        output.stream,
                        &output.data,
                    )
                    .await;
                match &result {
                    Ok(true) => {
                        tracing::debug!(job_id = %output.job_id, "sortie de commande tronquée au plafond");
                    }
                    // Exécution inconnue ou d'une autre machine : rien à marquer.
                    Ok(false) | Err(rmm_server_core::Error::NotFound) => {}
                    Err(_) => self.mark_output_lost(output.job_id).await,
                }
                ("sortie de commande", result.map(|_| ()))
            }
            AgentMessage::CommandFinished(finished) => {
                let mut finished = finished.clone();
                finished.output_truncated |= self.unmarked_outputs().remove(&finished.job_id);
                (
                    "fin de commande",
                    db.finish_command(&self.scope, self.machine, &finished)
                        .await,
                )
            }
            AgentMessage::ChannelRefused { session_id, reason } => {
                tracing::info!(agent_id = %self.agent, %session_id, ?reason, "canal refusé par l'agent");
                // Audité seulement pour une session du relais ouverte pour cette machine.
                let known = self.ctx.relay.as_ref().is_some_and(|relay| {
                    relay.has_session(*session_id, self.scope.org_id(), self.machine)
                });
                if !known {
                    tracing::debug!(agent_id = %self.agent, %session_id, "refus d'une session inconnue : non audité");
                    return;
                }
                if !self.audit_allowed("channel.refused") {
                    return;
                }
                let event = AuditEvent::new("channel.refused")
                    .target("relay_session", session_id)
                    .outcome(Outcome::Failure)
                    .details(json!({ "machine_id": self.machine, "reason": reason }));
                ("refus de canal", db.record_audit(&self.scope, event).await)
            }
            AgentMessage::UpdateStatus(status) => {
                tracing::info!(agent_id = %self.agent, ?status, "état de mise à jour de l'agent");
                let outcome = match status.state {
                    UpdateState::Rejected { .. } | UpdateState::RolledBack { .. } => {
                        Outcome::Failure
                    }
                    // `awaiting_user` : paquet vérifié, l'utilisateur du téléphone doit confirmer
                    // l'installation ; une étape franchie, pas encore l'issue.
                    UpdateState::Downloading
                    | UpdateState::Verified
                    | UpdateState::AwaitingUser => Outcome::Success,
                };
                // Tout ordre envoyé compte, campagne close comprise : un refus ou un retour arrière
                // peut arriver après l'annulation ou l'échéance, et doit laisser une trace.
                if self.update_was_ordered(&status.version).await
                    && self.audit_allowed("agent.update_status")
                {
                    let event = AuditEvent::new("agent.update_status")
                        .target("machine", self.machine)
                        .outcome(outcome)
                        .details(serde_json::to_value(status).unwrap_or_default());
                    if let Err(error) = db.record_audit(&self.scope, event).await {
                        tracing::warn!(agent_id = %self.agent, %error, "état de mise à jour non audité");
                    }
                }
                // Campagne de mise à jour (mécanisme 7) : avant la diffusion, comme les
                // résultats de déploiement.
                (
                    "état de mise à jour",
                    db.record_agent_update_status(
                        &self.scope,
                        self.machine,
                        status,
                        OffsetDateTime::now_utc(),
                    )
                    .await
                    .map(|_| ()),
                )
            }
            // Résultats de déploiement : enregistrés ici, avant la diffusion, pour qu'un abonné en
            // retard (planificateur) n'en perde aucun.
            AgentMessage::PackageProgress { .. }
            | AgentMessage::PackageResult(_)
            | AgentMessage::WindowsUpdatesInstalled(_) => (
                "résultat de déploiement",
                self.record_deployment(message).await,
            ),
            AgentMessage::Error { correlation, error } => {
                tracing::warn!(
                    agent_id = %self.agent,
                    ?correlation,
                    code = ?error.code,
                    message = %error.message,
                    "erreur rapportée par l'agent"
                );
                match correlation {
                    Correlation::Deployment(_) => (
                        "refus de déploiement",
                        self.record_deployment(message).await,
                    ),
                    Correlation::Update(version) => (
                        "refus de mise à jour",
                        db.record_agent_update_error(
                            &self.scope,
                            self.machine,
                            version,
                            error,
                            OffsetDateTime::now_utc(),
                        )
                        .await
                        .map(|_| ()),
                    ),
                    _ => return,
                }
            }
            AgentMessage::HelpRequest(request) => {
                // Le texte de l'utilisateur n'est jamais journalisé. Un texte hors borne (agent
                // défaillant) est écarté ; la demande reste enregistrée.
                let message = match clean_help_message(request.message.as_deref()) {
                    Ok(message) => message,
                    Err(error) => {
                        tracing::warn!(agent_id = %self.agent, %error, "texte de demande d'aide écarté");
                        None
                    }
                };
                let result = db
                    .record_help_request(
                        &self.scope,
                        self.machine,
                        request.origin,
                        message.as_deref(),
                    )
                    .await;
                match &result {
                    Ok(Some(record)) => tracing::info!(
                        agent_id = %self.agent,
                        help_request_id = %record.id,
                        "demande d'aide enregistrée"
                    ),
                    Ok(None) => tracing::debug!(
                        agent_id = %self.agent,
                        "demande d'aide déjà ouverte : répétition ignorée"
                    ),
                    Err(_) => {}
                }
                ("demande d'aide", result.map(|_| ()))
            }
            AgentMessage::Unknown => {
                tracing::debug!(agent_id = %self.agent, "message d'agent inconnu ignoré");
                return;
            }
            _ => return,
        };
        if let Err(error) = result {
            tracing::warn!(agent_id = %self.agent, what, %error, "message d'agent non enregistré");
        }
    }

    /// Un morceau de sortie n'a pas été écrit (#313) : l'exécution est marquée tronquée, ou le
    /// sera à sa fin si la marque échoue aussi. La session continue.
    async fn mark_output_lost(&self, job: JobId) {
        if let Err(error) = self
            .ctx
            .db
            .mark_command_output_truncated(&self.scope, job, self.machine)
            .await
        {
            tracing::warn!(agent_id = %self.agent, job_id = %job, %error, "sortie incomplète non marquée");
            self.unmarked_outputs().insert(job);
        }
    }

    fn unmarked_outputs(&self) -> MutexGuard<'_, HashSet<JobId>> {
        self.unmarked_outputs
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// Enregistre un message de déploiement (étape, résultat, refus) avec la garde de l'agent.
    async fn record_deployment(&self, message: &AgentMessage) -> rmm_server_core::Result<()> {
        let recorded = self
            .ctx
            .db
            .record_agent_deployment_message(
                &self.scope,
                self.machine,
                self.agent,
                message,
                OffsetDateTime::now_utc(),
            )
            .await?;
        if let Some(status) = recorded {
            tracing::debug!(agent_id = %self.agent, status = status.as_str(), "résultat de déploiement enregistré");
            if status.is_success() && matches!(message, AgentMessage::PackageResult(_)) {
                self.request_inventory();
            }
        }
        // Enregistré, ou sans objet (doublon, déjà close) : l'agent n'a plus à le renvoyer. Une erreur
        // de base est rendue plus haut, sans accusé : il le renverra à sa prochaine connexion.
        if let AgentMessage::PackageResult(result) = message
            && self.acknowledges.load(Ordering::Relaxed)
        {
            let ack = ServerMessage::PackageResultRecorded {
                deployment_id: result.deployment_id,
                attempt: result.attempt,
            };
            if let Err(error) = self.ctx.hub.send(&self.agent, ack) {
                tracing::info!(agent_id = %self.agent, %error, "accusé de réception non remis");
            }
        }
        Ok(())
    }
}

async fn send<S>(ws: &mut WebSocketStream<S>, message: &ServerMessage) -> Result<(), SessionEnd>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let text = match codec::encode(message) {
        Ok(text) => text,
        Err(error) => {
            // Ordre trop gros ou non sérialisable : il est perdu, la session continue.
            tracing::error!(%error, "ordre non encodable abandonné");
            return Ok(());
        }
    };
    send_text(ws, text).await
}

/// Écrit une trame texte déjà encodée, dans le délai [`SEND_TIMEOUT`].
async fn send_text<S>(ws: &mut WebSocketStream<S>, text: String) -> Result<(), SessionEnd>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    match tokio::time::timeout(SEND_TIMEOUT, ws.send(Message::text(text))).await {
        Ok(Ok(())) => Ok(()),
        Ok(Err(error)) => Err(SessionEnd::ConnectionLost(error.to_string())),
        Err(_) => Err(SessionEnd::ConnectionLost("écriture bloquée".into())),
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use super::*;

    /// #17 : la machine est désactivée **après** son admission par la poignée de main et **avant**
    /// l'inscription de la session au registre (la fenêtre de la course, rejouée sans crochet :
    /// l'admission est faite à la main, puis la désactivation). Avant : la session était inscrite,
    /// l'acceptation envoyée, et la machine restait en ligne avec un canal de contrôle.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
    async fn une_desactivation_pendant_la_poignee_de_main_refuse_la_session() {
        use rmm_protocol::handshake::{Arch, ServerAuth};
        use rmm_server_core::repo::enrollment::NewEnrollmentToken;
        use rmm_server_core::repo::groups::ConsentMode;
        use rmm_server_core::{DatabaseConfig, OrgId};
        use tokio_tungstenite::tungstenite::protocol::Role;

        let url = std::env::var("DATABASE_URL").expect("DATABASE_URL (job rust-db)");
        let config = DatabaseConfig::new(url, 4).expect("DATABASE_URL valide");
        let db = Database::connect(&config).await.expect("base");
        let org = OrgId::new(format!("org_{}", uuid::Uuid::new_v4().simple())).expect("org");
        let scope = OrgScope::system_for(org, "test");
        let group = db
            .create_group(&scope, "Postes", ConsentMode::Prompt)
            .await
            .expect("groupe");
        let (_, secret) = db
            .create_enrollment_token(
                &scope,
                NewEnrollmentToken {
                    group_id: group.id,
                    label: "jeton de test".into(),
                    valid_for: time::Duration::hours(1),
                    max_uses: 1,
                },
            )
            .await
            .expect("jeton");
        let mut seed = [0u8; 32];
        getrandom::fill(&mut seed).expect("aléa");
        let public = ed25519_dalek::SigningKey::from_bytes(&seed)
            .verifying_key()
            .to_bytes();
        let agent_id = AgentId::from_public_key(&public);
        let info = AgentInfo {
            agent_version: "0.1.0".into(),
            os: OsFamily::Linux,
            arch: Arch::X86_64,
            hostname: "PC-COURSE".into(),
            os_version: "12".into(),
            capabilities: Vec::new(),
            on_probation: false,
        };
        // Admission par la poignée de main…
        let admitted_session = db
            .enroll_agent_from(secret.expose(), &public, &info, None)
            .await
            .expect("enrôlement");
        let machine = admitted_session.machine.id;
        // … puis désactivation par l'API avant l'inscription au registre : `disconnect` ne trouve
        // encore aucune session à couper.
        db.set_machine_disabled(&scope, machine, true)
            .await
            .expect("désactivation");
        let hub = Arc::new(Hub::new(16));
        assert!(!hub.disconnect(&agent_id));

        let (client, server) = tokio::io::duplex(64 * 1024);
        let server = WebSocketStream::from_raw_socket(server, Role::Server, None).await;
        let mut client = WebSocketStream::from_raw_socket(client, Role::Client, None).await;
        let ctx = SessionContext {
            db: db.clone(),
            hub: Arc::clone(&hub),
            config: GatewayConfig::default(),
            peer: IpAddr::from([127, 0, 0, 1]),
            shutdown: CancellationToken::new(),
            relay: None,
            large_messages: LargeDecoder::start(1).expect("fil d'analyse"),
            catchup: Arc::new(Catchup::default()),
        };
        let admitted = Admitted {
            agent_id,
            session: admitted_session,
            info,
            accepted: codec::encode(&ServerMessage::Ping { seq: 0 }).expect("encodage"),
        };
        let first = async {
            loop {
                match client.next().await {
                    Some(Ok(Message::Text(text))) => return Some(text.to_string()),
                    Some(Ok(Message::Close(_)) | Err(_)) | None => return None,
                    Some(Ok(_)) => {}
                }
            }
        };
        let ((), first) = tokio::time::timeout(Duration::from_secs(20), async {
            tokio::join!(run(server, admitted, &ctx), first)
        })
        .await
        .expect("session restée ouverte pour une machine désactivée");
        let first = first.expect("refus envoyé à l'agent");
        let answer: ServerAuth = codec::decode(&first).expect("refus attendu, pas l'acceptation");
        assert!(matches!(
            answer,
            ServerAuth::Rejected {
                reason: RejectReason::AgentDisabled
            }
        ));
        assert!(!hub.is_online(&agent_id));
        let stored = db.get_machine(&scope, machine).await.expect("machine");
        assert_eq!(stored.status, MachineStatus::Offline);
    }

    /// Enrôle un agent et fait vivre sa session sur un tuyau en mémoire ; rend le côté de l'agent.
    async fn connected(
        ctx: &Arc<SessionContext>,
        scope: &OrgScope,
        group: rmm_server_core::GroupId,
        hostname: &str,
    ) -> (AgentId, WebSocketStream<tokio::io::DuplexStream>) {
        use rmm_server_core::repo::enrollment::NewEnrollmentToken;
        use tokio_tungstenite::tungstenite::protocol::Role;

        let (_, secret) = ctx
            .db
            .create_enrollment_token(
                scope,
                NewEnrollmentToken {
                    group_id: group,
                    label: "jeton de test".into(),
                    valid_for: time::Duration::hours(1),
                    max_uses: 1,
                },
            )
            .await
            .expect("jeton");
        let mut seed = [0u8; 32];
        getrandom::fill(&mut seed).expect("aléa");
        let public = ed25519_dalek::SigningKey::from_bytes(&seed)
            .verifying_key()
            .to_bytes();
        let agent_id = AgentId::from_public_key(&public);
        let info = AgentInfo {
            agent_version: "0.1.0".into(),
            os: OsFamily::Linux,
            arch: rmm_protocol::handshake::Arch::X86_64,
            hostname: hostname.into(),
            os_version: "12".into(),
            capabilities: Vec::new(),
            on_probation: false,
        };
        let admitted = Admitted {
            agent_id,
            session: ctx
                .db
                .enroll_agent_from(secret.expose(), &public, &info, None)
                .await
                .expect("enrôlement"),
            info,
            accepted: codec::encode(&ServerMessage::Ping { seq: 0 }).expect("encodage"),
        };
        let (client, server) = tokio::io::duplex(64 * 1024);
        let server = WebSocketStream::from_raw_socket(server, Role::Server, None).await;
        let client = WebSocketStream::from_raw_socket(client, Role::Client, None).await;
        let ctx = Arc::clone(ctx);
        tokio::spawn(async move { run(server, admitted, &ctx).await });
        (agent_id, client)
    }

    fn agent_error(text: String) -> Message {
        use rmm_protocol::messages::{AgentError, AgentErrorCode};

        let message = AgentMessage::Error {
            correlation: Correlation::None,
            error: AgentError {
                code: AgentErrorCode::Internal,
                message: text,
            },
        };
        Message::text(codec::encode(&message).expect("encodage"))
    }

    /// Un gros message qui attend son tour ne retient ni les autres sessions, ni les battements de la
    /// sienne, et cette attente n'est pas un silence de l'agent. Son tour venu, il est
    /// traité avant ceux que l'agent a envoyés après lui.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
    async fn un_gros_message_en_attente_ne_retient_que_sa_session() {
        use rmm_server_core::repo::groups::ConsentMode;
        use rmm_server_core::{DatabaseConfig, OrgId};

        const LIMIT: Duration = Duration::from_secs(20);

        let url = std::env::var("DATABASE_URL").expect("DATABASE_URL (job rust-db)");
        let config = DatabaseConfig::new(url, 4).expect("DATABASE_URL valide");
        let db = Database::connect(&config).await.expect("base");
        let org = OrgId::new(format!("org_{}", uuid::Uuid::new_v4().simple())).expect("org");
        let scope = OrgScope::system_for(org, "test");
        let group = db
            .create_group(&scope, "Postes", ConsentMode::Prompt)
            .await
            .expect("groupe");
        // File sans fil d'analyse pour l'instant : le gros message attend.
        let (decoder, worker) = LargeDecoder::channel();
        let ctx = Arc::new(SessionContext {
            db,
            hub: Arc::new(Hub::new(16)),
            config: GatewayConfig {
                heartbeat: Duration::from_secs(1),
                missed_heartbeats: 2,
                ..GatewayConfig::default()
            },
            peer: IpAddr::from([127, 0, 0, 1]),
            shutdown: CancellationToken::new(),
            relay: None,
            large_messages: decoder,
            catchup: Arc::new(Catchup::default()),
        });
        let mut events = ctx.hub.subscribe();
        let mut next_event = async || {
            let event = tokio::time::timeout(LIMIT, events.recv())
                .await
                .expect("message non traité")
                .expect("événement");
            let AgentMessage::Error { error, .. } = event.message else {
                panic!("erreur attendue");
            };
            (event.agent, error.message)
        };
        let (waiting, mut waiting_ws) = connected(&ctx, &scope, group.id, "PC-GROS").await;
        let (other, mut other_ws) = connected(&ctx, &scope, group.id, "PC-ORDINAIRE").await;
        let large = agent_error("g".repeat(decoding::LARGE_MESSAGE_BYTES));
        waiting_ws.send(large).await.expect("envoi");
        waiting_ws
            .send(agent_error("suite".into()))
            .await
            .expect("envoi");

        // Trois battements, au-delà des deux qui font tenir un agent muet pour mort.
        for n in 0..6 {
            other_ws
                .send(agent_error(n.to_string()))
                .await
                .expect("envoi");
            assert_eq!(next_event().await, (other, n.to_string()));
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        assert!(ctx.hub.is_online(&waiting), "session en attente coupée");
        let last_ping = tokio::time::timeout(LIMIT, async {
            loop {
                if let Some(Ok(Message::Text(text))) = waiting_ws.next().await
                    && let Ok(ServerMessage::Ping { seq }) = codec::decode(text.as_str())
                    && seq >= 2
                {
                    return seq;
                }
            }
        })
        .await
        .expect("battements arrêtés pendant l'attente");
        assert!(last_ping >= 2);

        std::thread::spawn(move || worker.run());
        let (agent, text) = next_event().await;
        assert_eq!((agent, text.len()), (waiting, 1024), "gros message d'abord");
        assert_eq!(next_event().await, (waiting, "suite".to_owned()));
        ctx.shutdown.cancel();
    }

    #[test]
    fn les_nouvelles_tentatives_en_ligne_sont_bornees() {
        let now = Instant::now();
        let mut attempts = 0;
        let machine = "6f0e2c4a-0d8b-4a63-9c2e-1d3f5b7a9c11"
            .parse()
            .expect("identifiant");
        while let Some(retry) = OnlineRetry::after(machine, None, attempts, now) {
            assert!(retry.at > now, "attente avant chaque tentative");
            attempts = retry.attempts + 1;
        }
        assert_eq!(attempts, ONLINE_RETRY_DELAYS.len());
    }

    #[test]
    fn un_candidat_en_essai_n_enregistre_pas_sa_version() {
        let info = AgentInfo {
            agent_version: "0.2.0".into(),
            os: OsFamily::Windows,
            arch: rmm_protocol::handshake::Arch::X86_64,
            hostname: "PC-1".into(),
            os_version: "11".into(),
            capabilities: vec![AgentCapability::SelfUpdate],
            on_probation: false,
        };
        assert!(matches!(
            online_write(&info),
            Write::Connected { ref agent_version, .. } if agent_version == "0.2.0"
        ));
        let candidate = AgentInfo {
            on_probation: true,
            ..info
        };
        assert!(matches!(
            online_write(&candidate),
            Write::Status(MachineStatus::Online, None)
        ));
    }

    #[test]
    fn format_court_strict() {
        for valid in ["0.1.0", "1.2.3", "999.999.999", "10.0.42"] {
            assert!(is_short_semver(valid), "{valid}");
        }
        let invalid = [
            "",
            "1.2",
            "1.2.3.4",
            "1.2.3-beta",
            "v1.2.3",
            "1.2.x",
            "1000.0.0",
            "1..3",
            " 1.2.3",
            "1.2.3 ",
            "\u{661}.\u{662}.\u{663}",
        ];
        for version in invalid {
            assert!(!is_short_semver(version), "{version:?}");
        }
    }

    #[test]
    fn version_du_serveur_ou_publiee_seulement() {
        assert_eq!(version_label(SERVER_VERSION, || false), SERVER_VERSION);
        assert_eq!(version_label("7.8.9", || true), "7.8.9");
        assert_eq!(version_label("7.8.9", || false), UNKNOWN_VERSION);
        // Format refusé : le catalogue n'est même pas consulté.
        let label = version_label("7.8.9-hostile", || panic!("catalogue consulté"));
        assert_eq!(label, UNKNOWN_VERSION);
    }

    #[test]
    fn mille_versions_inventees_ne_creent_pas_de_series() {
        // Avant : chaque version annoncée devenait une série ; 64 suffisaient à saturer la famille.
        let published = ["1.4.2".to_owned(), "1.5.0".to_owned()];
        let known = [SERVER_VERSION, UNKNOWN_VERSION, "1.4.2", "1.5.0"];
        let invented = (0..1000).map(|i| format!("{}.{}.{i}", i % 7, i / 7));
        let mut reported: Vec<String> = invented.collect();
        reported.extend((0..1000).map(|i| format!("hostile-{i}")));
        reported.extend(published.iter().cloned());
        reported.push(SERVER_VERSION.to_owned());
        let mut labels = HashSet::new();
        for version in &reported {
            let label = version_label(version, || published.contains(version));
            assert!(known.contains(&label), "étiquette inattendue : {label}");
            labels.insert(label.to_owned());
        }
        assert_eq!(labels.len(), 4, "{labels:?}");
        assert!(labels.len() < metrics::MAX_SERIES);
    }
}
