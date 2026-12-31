//! Poignée de main applicative, côté serveur (CDC annexe C.2 ; [`rmm_protocol::handshake`]).
//!
//! 1. `AgentHello` : version et empreinte du certificat **vu** par l'agent ;
//! 2. `ServerChallenge` : empreinte de **notre** certificat et nonce frais du serveur ;
//! 3. `AgentAuth` : la signature de l'agent est vérifiée sur la transcription construite avec notre
//!    empreinte (un intermédiaire TLS la fait échouer) ; puis l'agent est reconnu par
//!    `lookup_agent`, ou enrôlé par son jeton ;
//! 4. `ServerAuth` : signature du serveur, ou refus. Le refus part d'ici ; l'acceptation est
//!    préparée ici mais envoyée par la session une fois inscrite au registre
//!    ([`Admitted::accepted`]) : un agent qui se sait accepté est déjà joignable par les ordres.
//!
//! Les refus ne disent que le motif grossier du protocole ([`RejectReason`]) ; le détail va au
//! journal du serveur, avec l'IP source. `AgentAuth` porte le jeton d'enrôlement : il n'est jamais
//! journalisé.
//!
//! Bornes (#3, #4) : chaque trame attendue l'est dans le délai d'une étape ; un permis de poignée
//! de main n'est pris qu'une fois `AgentAuth` reçu, pour la vérification de la signature et
//! l'admission en base ; l'annonce de l'agent est nettoyée avant tout usage
//! ([`limits::clean_agent_info`]). Une machine désactivée qui rejoue sa poignée de main n'est
//! auditée qu'une fois par fenêtre, et un jeton d'enrôlement refusé est refusé d'emblée, sans base
//! ni audit, pendant une fenêtre ([`Refusals`]).
//!
//! Profil d'instance (ADR 0049 § 6) : un agent d'un système ou d'une architecture que le profil
//! n'admet pas est refusé après la vérification de sa signature et **avant** l'admission, connu ou
//! non ; son jeton d'enrôlement n'est donc pas consommé. Système et architecture sont déclarés par
//! l'agent : ce refus borne la configuration, il n'authentifie rien.

use std::net::IpAddr;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use rmm_protocol::PROTOCOL_VERSION;
use rmm_protocol::codec::{self, CodecError};
use rmm_protocol::handshake::{
    AgentAuth, AgentHello, AgentInfo, NONCE_LEN, RejectReason, ServerAuth, ServerChallenge,
    Transcript,
};
use rmm_protocol::ids::AgentId;
use rmm_server_core::repo::enrollment::{AgentLookup, AgentSession};
use rmm_server_core::{Actor, AuditEvent, Database, Outcome, Profile};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::json;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::Semaphore;
use tokio::time::Instant;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::{self, Message};

use crate::identity::ServerIdentity;
use crate::limits::{self, RecentKeys, RefusalCounts};

/// Fenêtre pendant laquelle le refus d'une même machine désactivée n'est audité qu'une fois.
/// Vaut aussi pour un agent hors du profil d'instance, par machine ou, inconnu, par adresse.
const DISABLED_AUDIT_WINDOW: Duration = Duration::from_secs(600);
/// Fenêtre pendant laquelle un jeton d'enrôlement refusé l'est d'emblée.
const DEAD_TOKEN_WINDOW: Duration = Duration::from_secs(300);
/// Machines et jetons retenus par fenêtre ; au-delà, les plus anciens sortent.
const REFUSALS_CAPACITY: usize = 4096;

/// Refus récents, partagés par toutes les poignées de main de la passerelle.
#[derive(Debug)]
pub(crate) struct Refusals {
    /// Machines désactivées dont le refus a été audité dans la fenêtre (par identité d'agent).
    disabled_audited: RecentKeys,
    /// Machines connues hors du profil d'instance dont le refus a été audité dans la fenêtre.
    off_profile_audited: RecentKeys,
    /// Agents inconnus hors du profil d'instance, comptés par adresse source.
    off_profile_unknown: RefusalCounts,
    /// Jetons d'enrôlement refusés par la base (expirés, révoqués, épuisés, inconnus, ou d'une
    /// organisation résiliée : ceux-là peuvent resservir si la résiliation est annulée). Seule une
    /// empreinte salée du jeton est gardée en mémoire.
    dead_tokens: RecentKeys,
}

impl Refusals {
    pub(crate) fn new() -> Self {
        Self {
            disabled_audited: RecentKeys::new(DISABLED_AUDIT_WINDOW, REFUSALS_CAPACITY),
            off_profile_audited: RecentKeys::new(DISABLED_AUDIT_WINDOW, REFUSALS_CAPACITY),
            off_profile_unknown: RefusalCounts::new(DISABLED_AUDIT_WINDOW, REFUSALS_CAPACITY),
            dead_tokens: RecentKeys::new(DEAD_TOKEN_WINDOW, REFUSALS_CAPACITY),
        }
    }
}

/// Agent admis : identité vérifiée, machine et portée de son organisation.
pub(crate) struct Admitted {
    pub(crate) agent_id: AgentId,
    pub(crate) session: AgentSession,
    pub(crate) info: AgentInfo,
    /// `ServerAuth::Accepted` encodé, que la session envoie **après** son inscription au registre.
    /// Envoyé avant, il laissait une fenêtre où l'agent se croyait connecté alors que la
    /// passerelle le disait hors ligne (`machine_offline`) et ne pouvait lui remettre aucun ordre.
    pub(crate) accepted: String,
}

/// Échec d'une poignée de main.
#[derive(Debug, thiserror::Error)]
pub(crate) enum HandshakeFailure {
    #[error("agent refusé : {0:?}")]
    Rejected(RejectReason),
    #[error("connexion fermée pendant la poignée de main")]
    Closed,
    #[error("WebSocket : {0}")]
    WebSocket(Box<tungstenite::Error>),
    #[error("trame de poignée de main illisible : {0}")]
    Codec(#[from] CodecError),
    #[error("trame inattendue pendant la poignée de main")]
    UnexpectedFrame,
    #[error("aléa du système indisponible")]
    Random,
    #[error("délai d'une étape de la poignée de main dépassé")]
    TimedOut,
    #[error("permis de poignée de main indisponible")]
    Busy,
    #[error("base de données : {0}")]
    Database(rmm_server_core::Error),
    /// Proxy de confiance sans en-tête PROXY v2 valable (#33) : connexion refusée.
    #[error("en-tête PROXY v2 absent ou invalide")]
    ProxyHeader,
}

/// Ce dont la poignée de main a besoin.
pub(crate) struct HandshakeContext<'a> {
    pub(crate) identity: &'a ServerIdentity,
    pub(crate) db: &'a Database,
    pub(crate) peer: IpAddr,
    pub(crate) heartbeat_secs: u32,
    /// Délai de chaque trame attendue du pair.
    pub(crate) step_timeout: Duration,
    /// Permis de vérification et d'admission (P6).
    pub(crate) permits: &'a Semaphore,
    pub(crate) refusals: &'a Refusals,
    /// Profil de l'instance ; `None` : tous les systèmes et architectures sont admis.
    pub(crate) profile: Option<&'a Profile>,
}

/// Joue la poignée de main sur un WebSocket ouvert. Un refus est envoyé à l'agent avant de rendre
/// [`HandshakeFailure::Rejected`] ; l'acceptation est rendue, pas envoyée ([`Admitted::accepted`]).
pub(crate) async fn perform<S>(
    ws: &mut WebSocketStream<S>,
    ctx: &HandshakeContext<'_>,
) -> Result<Admitted, HandshakeFailure>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let hello: AgentHello = match receive(ws, ctx.step_timeout).await {
        Err(HandshakeFailure::Codec(CodecError::UnsupportedVersion(version))) => {
            tracing::warn!(peer = %ctx.peer, version, "version de protocole non prise en charge");
            return reject(ws, RejectReason::UnsupportedVersion).await;
        }
        other => other?,
    };
    if hello.protocol_version != PROTOCOL_VERSION {
        tracing::warn!(
            peer = %ctx.peer,
            version = hello.protocol_version,
            "version de protocole non prise en charge"
        );
        return reject(ws, RejectReason::UnsupportedVersion).await;
    }
    let certificate = ctx.identity.certificate_sha256();
    let mut server_nonce = [0u8; NONCE_LEN];
    getrandom::fill(&mut server_nonce).map_err(|_| HandshakeFailure::Random)?;
    send(
        ws,
        &ServerChallenge {
            protocol_version: PROTOCOL_VERSION,
            server_certificate_sha256: certificate,
            server_nonce,
        },
    )
    .await?;

    let auth: AgentAuth = match receive(ws, ctx.step_timeout).await {
        // Annonce illisible : le plus souvent un agent plus récent que le serveur (famille de
        // système ou architecture inconnue). Un refus explicite, plutôt qu'une coupure muette que
        // l'agent prendrait pour une panne réseau et retenterait sans fin.
        Err(HandshakeFailure::Codec(CodecError::Json(error))) => {
            tracing::warn!(peer = %ctx.peer, %error, "annonce de l'agent illisible");
            return reject(ws, RejectReason::UnsupportedVersion).await;
        }
        other => other?,
    };
    if hello.server_certificate_sha256 != certificate {
        tracing::warn!(
            peer = %ctx.peer,
            "l'agent ne voit pas notre certificat : interception TLS probable"
        );
        return reject(ws, RejectReason::CertificateMismatch).await;
    }
    // Le pair a parlé : il prend maintenant un permis pour le travail coûteux (signature, base),
    // dans la limite du délai global de la poignée de main.
    let _permit = ctx
        .permits
        .acquire()
        .await
        .map_err(|_| HandshakeFailure::Busy)?;
    let transcript = Transcript::new(
        PROTOCOL_VERSION,
        &certificate,
        &hello.agent_nonce,
        &server_nonce,
        &auth.agent_public_key,
    );
    let Ok(agent_id) = transcript.verify_agent(&auth.agent_public_key, &auth.signature) else {
        tracing::warn!(peer = %ctx.peer, "signature d'agent invalide");
        return reject(ws, RejectReason::InvalidSignature).await;
    };
    let AgentAuth {
        agent_public_key,
        mut info,
        enrollment_token,
        ..
    } = auth;
    limits::clean_agent_info(&mut info);
    if let Some(profile) = ctx.profile
        && !admits(profile, &info)
    {
        audit_off_profile(ctx, profile, agent_id, &info).await?;
        return reject(ws, RejectReason::AgentDisabled).await;
    }
    let admission = admit(
        ctx,
        agent_id,
        &agent_public_key,
        &info,
        enrollment_token.as_deref(),
    )
    .await?;
    let session = match admission {
        Ok(session) => session,
        Err(reason) => return reject(ws, reason).await,
    };
    let accepted = codec::encode(&ServerAuth::Accepted {
        agent_id,
        server_public_key: ctx.identity.server_public_key(),
        signature: transcript.sign_as_server(ctx.identity.signing_key()),
        heartbeat_secs: ctx.heartbeat_secs,
    })?;
    Ok(Admitted {
        agent_id,
        session,
        info,
        accepted,
    })
}

/// Le profil admet-il le système et l'architecture annoncés ?
fn admits(profile: &Profile, info: &AgentInfo) -> bool {
    profile
        .definition
        .agents
        .iter()
        .any(|platform| platform.os == info.os && platform.arch == info.arch)
}

/// Trace le refus d'un agent hors du profil, avec son vrai motif (l'agent, lui, ne reçoit que
/// `AgentDisabled`) : au journal de l'organisation pour une machine connue, sinon à celui de
/// l'instance, sans rien de l'organisation que viserait son jeton. Écritures bornées par fenêtre ;
/// chaque refus reste au journal du serveur.
async fn audit_off_profile(
    ctx: &HandshakeContext<'_>,
    profile: &Profile,
    agent_id: AgentId,
    info: &AgentInfo,
) -> Result<(), HandshakeFailure> {
    let lookup = ctx
        .db
        .lookup_agent(agent_id)
        .await
        .map_err(HandshakeFailure::Database)?;
    tracing::warn!(
        %agent_id,
        peer = %ctx.peer,
        os = ?info.os,
        arch = ?info.arch,
        profile = %profile.definition.profile,
        "agent hors du profil d'instance : refusé"
    );
    let mut details = json!({
        "reason": "off_profile",
        "profile": profile.definition.profile,
        "revision": profile.definition.revision,
        "os": info.os,
        "arch": info.arch,
    });
    let event = AuditEvent::new("agent.connect").outcome(Outcome::Denied);
    let recorded = match lookup {
        AgentLookup::Active(session) | AgentLookup::Disabled(session) => {
            if !ctx
                .refusals
                .off_profile_audited
                .note(agent_id.as_bytes().as_slice(), Instant::now())
            {
                return Ok(());
            }
            details["hostname"] = json!(info.hostname);
            let scope = session.scope.clone().with_source_ip(ctx.peer);
            let event = event.target("machine", session.machine.id).details(details);
            ctx.db.record_audit(&scope, event).await
        }
        AgentLookup::Unknown => {
            let Some(refusals) = ctx
                .refusals
                .off_profile_unknown
                .note(ctx.peer, Instant::now())
            else {
                return Ok(());
            };
            details["refusals"] = json!(refusals);
            ctx.db
                .record_instance_audit(
                    &Actor::Agent(agent_id),
                    Some(ctx.peer),
                    event.details(details),
                )
                .await
        }
    };
    if let Err(error) = recorded {
        tracing::warn!(%agent_id, %error, "audit du refus impossible");
    }
    Ok(())
}

/// Reconnaît l'agent, ou l'enrôle par son jeton. Un agent connu n'utilise jamais le jeton qu'il
/// présenterait encore.
async fn admit(
    ctx: &HandshakeContext<'_>,
    agent_id: AgentId,
    public_key: &[u8; 32],
    info: &AgentInfo,
    token: Option<&str>,
) -> Result<Result<AgentSession, RejectReason>, HandshakeFailure> {
    if let Some(known) = recognise(ctx, agent_id, info).await? {
        return Ok(known);
    }
    let Some(token) = token else {
        tracing::warn!(%agent_id, peer = %ctx.peer, "agent inconnu sans jeton d'enrôlement");
        return Ok(Err(RejectReason::EnrollmentRefused));
    };
    if ctx.refusals.dead_tokens.contains(token, Instant::now()) {
        tracing::debug!(%agent_id, peer = %ctx.peer, "jeton d'enrôlement refusé récemment");
        return Ok(Err(RejectReason::EnrollmentRefused));
    }
    let error = match ctx
        .db
        .enroll_agent_from(token, public_key, info, Some(ctx.peer))
        .await
    {
        Ok(session) => {
            tracing::info!(
                %agent_id,
                machine = %session.machine.id,
                org = %session.scope.org_id(),
                peer = %ctx.peer,
                hostname = %info.hostname,
                "agent enrôlé"
            );
            return Ok(Ok(session));
        }
        Err(error) if is_refusal(&error) => error,
        Err(error) => return Err(HandshakeFailure::Database(error)),
    };
    match error {
        // Jeton mort : refusé d'emblée pendant la fenêtre, sans base ni audit. Un conflit (agent
        // enrôlé entre-temps) ne dit rien du jeton.
        rmm_server_core::Error::EnrollmentRefused => {
            ctx.refusals.dead_tokens.note(token, Instant::now());
        }
        // Enrôlé pendant que cette tentative attendait en base, le plus souvent par la tentative
        // précédente du même agent : il est connu, il entre par sa clé et non par le jeton. Une
        // seule relecture ; toujours inconnu, il est refusé.
        rmm_server_core::Error::Conflict(_) => {
            if let Some(known) = recognise(ctx, agent_id, info).await? {
                tracing::info!(%agent_id, peer = %ctx.peer, "agent enrôlé entre-temps : reconnu");
                return Ok(known);
            }
        }
        _ => {}
    }
    tracing::warn!(%agent_id, peer = %ctx.peer, %error, "enrôlement refusé");
    Ok(Err(RejectReason::EnrollmentRefused))
}

/// Admission d'un agent déjà enrôlé, par sa seule identité (clé prouvée par sa signature) :
/// accepté, ou refusé si sa machine est désactivée. `None` : agent inconnu.
async fn recognise(
    ctx: &HandshakeContext<'_>,
    agent_id: AgentId,
    info: &AgentInfo,
) -> Result<Option<Result<AgentSession, RejectReason>>, HandshakeFailure> {
    let lookup = ctx
        .db
        .lookup_agent(agent_id)
        .await
        .map_err(HandshakeFailure::Database)?;
    match lookup {
        AgentLookup::Active(session) => Ok(Some(Ok(session))),
        AgentLookup::Disabled(session) => {
            tracing::warn!(
                %agent_id,
                machine = %session.machine.id,
                peer = %ctx.peer,
                "machine désactivée : agent refusé"
            );
            // Une machine désactivée qui rejoue sa poignée de main en boucle n'écrit qu'une entrée
            // par fenêtre (#4) ; chaque refus reste au journal du serveur.
            if ctx
                .refusals
                .disabled_audited
                .note(agent_id.as_bytes().as_slice(), Instant::now())
            {
                let scope = session.scope.clone().with_source_ip(ctx.peer);
                let event = AuditEvent::new("agent.connect")
                    .target("machine", session.machine.id)
                    .outcome(Outcome::Denied)
                    .details(json!({ "reason": "disabled", "hostname": info.hostname }));
                if let Err(error) = ctx.db.record_audit(&scope, event).await {
                    tracing::warn!(%agent_id, %error, "audit du refus impossible");
                }
            }
            Ok(Some(Err(RejectReason::AgentDisabled)))
        }
        AgentLookup::Unknown => Ok(None),
    }
}

/// Refus d'enrôlement : jeton refusé, agent enrôlé entre-temps, ou description refusée par la base.
fn is_refusal(error: &rmm_server_core::Error) -> bool {
    matches!(
        error,
        rmm_server_core::Error::EnrollmentRefused
            | rmm_server_core::Error::Conflict(_)
            | rmm_server_core::Error::Invalid(_)
    )
}

async fn reject<S, T>(
    ws: &mut WebSocketStream<S>,
    reason: RejectReason,
) -> Result<T, HandshakeFailure>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    send(ws, &ServerAuth::Rejected { reason }).await?;
    Err(HandshakeFailure::Rejected(reason))
}

async fn send<S, T>(ws: &mut WebSocketStream<S>, message: &T) -> Result<(), HandshakeFailure>
where
    S: AsyncRead + AsyncWrite + Unpin,
    T: Serialize,
{
    let text = codec::encode(message)?;
    ws.send(Message::text(text))
        .await
        .map_err(|error| HandshakeFailure::WebSocket(Box::new(error)))
}

/// Attend la prochaine trame texte du pair, dans le délai `step`.
async fn receive<S, T>(ws: &mut WebSocketStream<S>, step: Duration) -> Result<T, HandshakeFailure>
where
    S: AsyncRead + AsyncWrite + Unpin,
    T: DeserializeOwned,
{
    tokio::time::timeout(step, receive_untimed(ws))
        .await
        .map_err(|_| HandshakeFailure::TimedOut)?
}

async fn receive_untimed<S, T>(ws: &mut WebSocketStream<S>) -> Result<T, HandshakeFailure>
where
    S: AsyncRead + AsyncWrite + Unpin,
    T: DeserializeOwned,
{
    loop {
        match ws.next().await {
            None | Some(Ok(Message::Close(_))) => return Err(HandshakeFailure::Closed),
            Some(Err(error)) => return Err(HandshakeFailure::WebSocket(Box::new(error))),
            Some(Ok(Message::Text(text))) => return Ok(codec::decode(text.as_str())?),
            Some(Ok(Message::Ping(_) | Message::Pong(_) | Message::Frame(_))) => {}
            Some(Ok(Message::Binary(_))) => return Err(HandshakeFailure::UnexpectedFrame),
        }
    }
}
