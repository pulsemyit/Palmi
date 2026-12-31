//! Instance unique du serveur (N4) : un processus, deux écouteurs distincts (CDC §7.6, annexe C.1).
//!
//! - **Écouteur agents** (`RMM_AGENT_LISTEN`) : tout le plan agent, par la passerelle
//!   `rmm-server-gateway`, TLS 1.3, ouvert à toute IP : canal de contrôle sur `/agent`, jambe agent
//!   du relais (`rmm-server-relay`) sur `/relay`, dépôt des binaires (`rmm-server-tasks`) sur
//!   `/packages/…`. Aucune route de la console.
//! - **Écouteur opérateur** (`RMM_OPERATOR_LISTEN`) : sondes de vivacité et de disponibilité (E5),
//!   et l'API de la console sous `/api/v1` ([`operator_router`]), **jambe spectateur du relais
//!   comprise** (terminal interactif). Placé derrière le proxy inverse qui applique la liste d'IP
//!   (S14) ; l'API l'applique une seconde fois. Il n'expose aucun point d'entrée agent. Le serveur
//!   MCP (`POST /mcp`, ADR 0018) y est aussi servi quand `RMM_MCP_RESOURCE` est posé, hors listes
//!   d'IP (décision du commanditaire).
//! - **Écouteur des métriques** (`RMM_METRICS_LISTEN`, désactivé par défaut) : `GET /metrics` au
//!   format Prometheus (E3), seul, sur une adresse interne ([`telemetry`]). Ni l'écouteur agents ni
//!   l'écouteur opérateur ne servent les métriques.
//! - Le **planificateur** des déploiements (`rmm-server-tasks`) tourne dans le même processus ; le
//!   dépôt des binaires qu'il fait télécharger aux agents est servi par l'écouteur agents
//!   (`/packages/…`, jeton lié à une installation).
//!
//! Démarrage : configuration (E1), connexion à la base et migrations (E2), remise hors ligne des
//! machines, matériel cryptographique, puis les deux écouteurs. Arrêt propre sur signal : la
//! disponibilité passe à faux, les sessions d'agents sont fermées proprement, les sessions du relais
//! écrivent leur trace de fin (attente bornée), puis le processus rend la main.

// Les tests peuvent `expect` (lint `expect_used` du workspace). Dispense portée par chaque crate
// (et non par un `clippy.toml`, que les chaînes de construction des binaires ne copient pas).
#![cfg_attr(test, allow(clippy::expect_used))]

pub mod admin;
pub mod config;
pub mod jwks;
pub mod logging;
pub mod operator;
pub mod probes;
pub mod telemetry;

use std::sync::Arc;

use axum::Router;
use rmm_server_api::{
    API_PREFIX, ApiConfig, ApiState, CertificateValidity, MCP_PATH, McpConfig, PackageRepository,
};
use rmm_server_core::certified_agents::CertificationKeys;
use rmm_server_core::repo::certified_agents::StoredList;
use rmm_server_core::repo::instance_profile::ProfileMark;
use rmm_server_core::repo::retention::PurgeMode;
use rmm_server_core::store::PackageStore;
use rmm_server_core::{Database, Profile};
use rmm_server_gateway::{Gateway, ServerIdentity, bind_listener};
use rmm_server_relay::{Relay, RelayConfig, SHUTDOWN_DRAIN};
use rmm_server_tasks::{
    ArtifactService, AuditExporter, RELEASE_PATH, Scheduler, SystemClock, Throttle,
};
use tokio_util::sync::CancellationToken;

use crate::config::AppConfig;
use crate::jwks::JwksCaches;
use crate::probes::Probes;

/// Temps laissé, une fois les écouteurs fermés, au passage du planificateur en cours et à l'écouteur
/// des métriques (#415), pendant que les sessions du relais écrivent leurs dernières traces, au plus
/// [`SHUTDOWN_DRAIN`] (#77).
const BACKGROUND_GRACE: std::time::Duration = std::time::Duration::from_secs(5);

/// Préfixe des chemins du dépôt des binaires (`/packages/{déploiement}/{machine}/{jeton}`), servis
/// en HTTP simple par l'écouteur agents.
pub const PACKAGES_PATH_PREFIX: &str = "/packages/";

/// Démarrage impossible ou arrêt sur erreur.
#[derive(Debug, thiserror::Error)]
pub enum RunError {
    #[error("base de données : {0}")]
    Database(#[from] rmm_server_core::Error),
    #[error(transparent)]
    Profile(#[from] rmm_server_core::ProfileError),
    #[error("matériel cryptographique : {0}")]
    Identity(#[from] rmm_server_gateway::IdentityError),
    #[error("passerelle : {0}")]
    Gateway(#[from] rmm_server_gateway::GatewayError),
    #[error("écouteur {what} ({addr}) : {source}")]
    Listen {
        what: &'static str,
        addr: std::net::SocketAddr,
        #[source]
        source: std::io::Error,
    },
    #[error("tâche de l'écouteur opérateur interrompue")]
    OperatorTask,
    #[error("JWKS de la console : {0}")]
    Jwks(#[from] rmm_server_auth::AuthError),
    #[error("serveur MCP : {0}")]
    Mcp(#[from] rmm_server_api::McpSetupError),
    #[error("relais : {0}")]
    Relay(#[from] rmm_server_relay::ConfigError),
    #[error("dépôt des paquets ({path}) : {source}")]
    PackageStore {
        path: std::path::PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("envoi du journal d'audit : {0}")]
    AuditExport(#[from] rmm_server_tasks::ExportError),
    #[error("tâche de l'envoi du journal d'audit interrompue")]
    AuditExportTask,
    #[error("tâche du planificateur interrompue")]
    TasksTask,
    #[error("tâche d'écoute de SIGHUP interrompue")]
    HangupTask,
    #[error("écouteur des métriques : {0}")]
    Metrics(std::io::Error),
    #[error("tâche de l'écouteur des métriques interrompue")]
    MetricsTask,
}

/// Routes de l'écouteur opérateur : sondes, et l'API de la console sous `/api/v1` si elle est
/// configurée. Chaque requête est mesurée par route regroupée ([`telemetry::track_requests`]) ;
/// les métriques elles-mêmes n'y sont pas servies. Une requête ordinaire est bornée par le délai de
/// requête par défaut ([`operator::OperatorLimits`], routes longues exclues).
///
/// À servir par [`operator::serve`] (ou `into_make_service_with_connect_info::<SocketAddr>()`) :
/// l'API lit l'adresse du pair pour appliquer la liste d'IP de l'organisation (S14) et refuse toute
/// requête sans elle.
///
/// `mcp` : routeur du serveur MCP ([`rmm_server_api::mcp_router`], `POST /mcp`), s'il est configuré.
pub fn operator_router(probes: &Probes, api: Option<ApiState>, mcp: Option<Router>) -> Router {
    let router = match api {
        Some(state) => probes
            .router()
            .nest(API_PREFIX, rmm_server_api::router(state)),
        None => probes.router(),
    };
    let router = match mcp {
        Some(mcp) => router.merge(mcp),
        None => router,
    };
    let request_timeout = operator::OperatorLimits::default().request_timeout;
    operator::with_request_timeout(router, request_timeout)
        .layer(axum::middleware::from_fn(telemetry::track_requests))
}

/// Écouteurs déjà ouverts, à la place des adresses de la configuration ([`run_with_listeners`]).
/// Un écouteur absent est ouvert par l'instance sur l'adresse de la configuration, comme avec
/// [`run`]. Celui des métriques n'est servi que si la configuration les active
/// (`RMM_METRICS_LISTEN`) ; sinon il est fermé.
#[derive(Debug, Default)]
pub struct Listeners {
    pub agent: Option<std::net::TcpListener>,
    pub operator: Option<std::net::TcpListener>,
    pub metrics: Option<std::net::TcpListener>,
}

/// Fait tourner l'instance jusqu'à l'annulation de `shutdown`.
pub async fn run(config: AppConfig, shutdown: CancellationToken) -> Result<(), RunError> {
    run_with_listeners(config, Listeners::default(), shutdown).await
}

/// Comme [`run`], sur des écouteurs déjà ouverts. Les tests ouvrent les leurs sur un port attribué
/// par le système et les gardent ouverts jusqu'à l'instance : un port seulement lu puis rendu
/// pouvait être pris par un autre test (ou rendu deux fois) avant que l'instance ne l'ouvre
/// (`AddrInUse`).
pub async fn run_with_listeners(
    config: AppConfig,
    listeners: Listeners,
    shutdown: CancellationToken,
) -> Result<(), RunError> {
    telemetry::mark_started();
    let hangup = jwks::hangup_signal();
    config.core.log_summary();
    if config.hosting.is_hosted() {
        tracing::info!("mode hébergé : relevé quotidien des appareils facturables actif");
    }
    // Profil d'instance (ADR 0049) : ce qu'il n'inclut pas n'est ni monté ni lancé, quels que soient
    // les autres réglages.
    let routes = config.profile.as_ref().map(|p| &p.definition.server);
    let mcp_mounted = routes.is_none_or(|r| r.operator.includes("POST", MCP_PATH));
    let agent_updates = routes.is_none_or(|r| r.agent.includes("GET", RELEASE_PATH));
    if let Some(profile) = &config.profile {
        tracing::info!(
            profile = profile.definition.profile,
            revision = profile.definition.revision,
            digest = profile.digest,
            mcp = mcp_mounted,
            agent_updates,
            "profil d'instance appliqué par rmm-server"
        );
    }
    let db = Database::connect(&config.core.database).await?;
    tracing::info!("base de données prête, migrations appliquées");
    // Avant toute écriture : une instance non préparée ne démarre pas (ADR 0049 § 4).
    let profile_mark = apply_profile_mark(&db, config.profile.as_ref()).await?;
    // Versions d'agent certifiées (ADR 0049 § 7) : la liste signée est revérifiée à chaque démarrage. Une
    // liste refusée n'empêche pas de démarrer, elle ne certifie plus rien.
    if config.profile.is_some() {
        match db
            .check_certified_list(&CertificationKeys::embedded())
            .await?
        {
            StoredList::Absent => tracing::info!("aucune liste de versions d'agent certifiées"),
            StoredList::Valid(list) => {
                tracing::info!(
                    number = list.number,
                    "liste des versions d'agent certifiées vérifiée"
                );
            }
            StoredList::Refused(refusal) => tracing::warn!(
                reason = refusal.code(),
                "liste des versions d'agent certifiées refusée : aucune version n'est dite certifiée"
            ),
        }
    }
    let reset = db.mark_all_machines_offline().await?;
    tracing::info!(
        machines = reset,
        "états de connexion d'avant le démarrage effacés"
    );

    let started_at = std::time::SystemTime::now();
    let identity = Arc::new(ServerIdentity::load_or_create(&config.identity)?);
    let fingerprint = identity.certificate_fingerprint_hex();
    let cert_validity = identity.certificate_validity();
    if cert_validity.is_none() {
        tracing::warn!("validité du certificat de l'écouteur agents illisible");
    }
    tracing::info!(
        certificate_sha256 = %fingerprint,
        "empreinte du certificat de l'écouteur agents (à donner aux installeurs)"
    );
    let gateway = Gateway::new(db.clone(), Arc::clone(&identity), config.gateway)?;
    // Mêmes proxys de confiance que le plan opérateur : devant l'écouteur agents, ils relaient le TCP
    // et annoncent l'adresse de l'agent par un en-tête PROXY v2 (#33, ADR 0030).
    gateway.trust_proxies(config.core.trusted_proxies.clone())?;
    // Profil d'instance : agents hors profil refusés (ADR 0049 § 6). Absent : rien ne change.
    if let Some(profile) = config.profile.clone() {
        gateway.apply_profile(profile)?;
    }

    // Relais : sa jambe agent arrive sur l'écouteur agents (chemin `/relay`), avec le certificat
    // que les agents épinglent déjà.
    let relay = Relay::new(
        Arc::new(db.clone()),
        Arc::new(db.clone()),
        gateway.hub(),
        RelayConfig {
            agent_leg_url: config.relay_public_url.clone(),
            max_sessions_per_org: config.relay_max_sessions_per_org,
            max_session_duration: config.relay_max_session_duration,
            idle_timeout: config.relay_idle_timeout,
            ..RelayConfig::default()
        },
    )?;
    gateway.attach_relay(relay.clone())?;
    let store =
        PackageStore::open(&config.packages.dir).map_err(|source| RunError::PackageStore {
            path: config.packages.dir.clone(),
            source,
        })?;
    // Temporaires de dépôts interrompus par un arrêt du processus (#281) : rien n'est en cours.
    match store.purge_tmp() {
        Ok(0) => {}
        Ok(removed) => tracing::info!(removed, "dépôt des paquets : temporaires supprimés"),
        Err(error) => tracing::warn!(%error, "dépôt des paquets : temporaires non supprimés"),
    }

    let mut jwks_caches = JwksCaches::default();
    let mut mcp = None;
    let api = match &config.api {
        Some(settings) => {
            let verifier =
                jwks_caches.add("api", settings, &settings.issuer, &settings.audience)?;
            let api_config = ApiConfig {
                agent_url: settings.agent_public_url.clone(),
                server_cert_fingerprint: Some(fingerprint),
                started_at: Some(started_at),
                server_cert_validity: cert_validity.map(|v| CertificateValidity {
                    not_before: v.not_before,
                    not_after: v.not_after,
                }),
                server_cert_provided: identity.certificate_provided(),
                metrics_enabled: config.metrics_listen.is_some(),
                history_retention_days: (!config.core.retention_dry_run)
                    .then_some(config.core.audit_retention_days),
                hosting: config.hosting,
                profile: config.profile.clone(),
                profile_prepared_at: profile_mark.as_ref().map(|mark| mark.prepared_at),
                ..ApiConfig::default()
            };
            tracing::info!("API de la console montée sous /api/v1");
            let state = ApiState::new(
                db.clone(),
                verifier,
                gateway.hub(),
                config.core.trusted_proxies.clone(),
                api_config,
            )
            .with_relay(relay.clone())
            .with_packages(PackageRepository {
                store: store.clone(),
                max_file_bytes: config.packages.max_file_bytes,
                quota_bytes: config.packages.quota_bytes,
                uploads: rmm_server_api::UploadLimits::default(),
            });
            if let Some(mcp_settings) = settings.mcp.as_ref().filter(|_| mcp_mounted) {
                // Second vérificateur sur le même JWKS : émetteur OAuth, audience = ressource MCP.
                let verifier = jwks_caches.add(
                    "mcp",
                    settings,
                    &mcp_settings.issuer,
                    &mcp_settings.resource,
                )?;
                mcp = Some(rmm_server_api::mcp_router(
                    state.clone(),
                    McpConfig {
                        resource: mcp_settings.resource.clone(),
                        metadata_url: mcp_settings.metadata_url.clone(),
                        verifier,
                        allowed_cidrs: mcp_settings.allowed_cidrs.clone(),
                        allowed_hosts: mcp_settings.allowed_hosts.clone(),
                    },
                )?);
                tracing::info!(
                    resource = %mcp_settings.resource,
                    restricted = !mcp_settings.allowed_cidrs.is_empty(),
                    "serveur MCP monté sous /mcp"
                );
            }
            Some(state)
        }
        None => {
            tracing::warn!("RMM_CONSOLE_API_DISABLED=true : API de la console non montée");
            None
        }
    };

    let agent_listener = listen("agents", config.agent_listen, listeners.agent)?;
    let operator_listener = listen("opérateur", config.operator_listen, listeners.operator)?;
    tracing::info!(addr = %config.operator_listen, "écouteur opérateur ouvert");
    let metrics_listener = match config.metrics_listen {
        Some(addr) => {
            let listener = listen("métriques", addr, listeners.metrics)?;
            tracing::info!(%addr, "écouteur des métriques ouvert");
            Some(listener)
        }
        None => {
            tracing::info!("RMM_METRICS_LISTEN absent : métriques non servies");
            None
        }
    };

    // Envoi continu du journal d'audit (ADR 0045), désactivé sans collecteur. Avant le planificateur, dont la
    // première purge est immédiate : une entrée en attente d'envoi lui échappe. Un échec ici ne retarde pas
    // le démarrage : la tâche reprend.
    let exporter = AuditExporter::new(db.clone(), config.audit_export.clone())?;
    match &config.audit_export {
        Some(collector) => tracing::info!(
            host = collector.host,
            port = collector.port,
            client_certificate = collector.client.is_some(),
            "envoi du journal d'audit actif"
        ),
        None => tracing::info!("RMM_AUDIT_EXPORT_ADDRESS absent : journal d'audit non envoyé"),
    }
    if let Err(error) = exporter.apply().await {
        tracing::warn!(%error, "envoi du journal d'audit : réglage repris en tâche de fond");
    }
    let export_task = tokio::spawn(exporter.run(shutdown.clone()));

    // Sessions de dépannage visuel coupées par un arrêt brutal : closes avant d'ouvrir l'API, qui en
    // ouvrira d'autres. Un échec ne retarde pas le démarrage : le planificateur les clôt après leur
    // échéance.
    match db.close_lost_ai_desktop_sessions().await {
        Ok(0) => {}
        Ok(closed) => tracing::info!(closed, "sessions d'agents IA d'avant le démarrage closes"),
        Err(error) => {
            tracing::warn!(%error, "sessions d'agents IA d'avant le démarrage non closes")
        }
    }

    // Planificateur des déploiements et dépôt des binaires (lot 5).
    let clock = Arc::new(SystemClock);
    let scheduler = Arc::new(
        Scheduler::new(
            db.clone(),
            gateway.hub(),
            clock.clone(),
            config.scheduler.clone(),
        )
        // Conservation : historique (ADR 0011, 0024, issue #92) et organisations résiliées (#234).
        .with_retention_days(config.core.audit_retention_days)
        .with_retention_mode(if config.core.retention_dry_run {
            PurgeMode::DryRun
        } else {
            PurgeMode::Apply
        })
        .with_package_store(store.clone())
        // Relevé des appareils facturables, mode hébergé seulement (ADR 0035).
        .with_hosting(config.hosting)
        .with_campaigns(agent_updates),
    );
    let scheduler_task = tokio::spawn(Arc::clone(&scheduler).run(shutdown.clone()));
    // Dépôt des binaires : servi par l'écouteur agents, même nom, même port, même certificat
    // épinglé que le canal de contrôle (préfixe des routes de `artifact_router`).
    let artifacts = ArtifactService::new(
        db.clone(),
        store,
        Arc::new(Throttle::with_max_per_org(
            config.packages.download_rate,
            config.packages.max_downloads_per_org,
        )),
        clock,
    )
    .with_agent_releases(agent_updates);
    let artifacts = rmm_server_tasks::artifact_router(Arc::new(artifacts));
    gateway.attach_http(PACKAGES_PATH_PREFIX, artifacts)?;

    let metrics = metrics_listener.map(|listener| {
        tokio::spawn(
            axum::serve(
                listener,
                telemetry::metrics_router(db.clone(), jwks_caches.clone()),
            )
            .with_graceful_shutdown(shutdown.clone().cancelled_owned())
            .into_future(),
        )
    });

    let hangup_task = tokio::spawn(jwks::invalidate_on_hangup(
        hangup,
        jwks_caches,
        shutdown.clone(),
    ));

    let probes = Probes::new(db);
    let router = operator_router(&probes, api, mcp);
    let operator = tokio::spawn(operator::serve(
        operator_listener,
        router,
        operator::OperatorLimits {
            max_connections: config.operator_max_connections,
            ..operator::OperatorLimits::default()
        },
        shutdown.clone(),
    ));

    probes.set_agents_listening(true);
    gateway.serve(agent_listener, shutdown.clone()).await;
    probes.set_agents_listening(false);

    // L'écouteur agents ne s'arrête que sur `shutdown` (les sessions du relais ont reçu une fin
    // propre) ; l'écouteur opérateur suit.
    shutdown.cancel();
    let operator = operator.await;
    // Une requête encore en cours à l'arrêt a pu ouvrir une session après la fermeture des autres.
    relay.close_all("arrêt du serveur");
    let traces = async {
        if !relay.drain(SHUTDOWN_DRAIN).await {
            tracing::error!(
                sessions = relay.session_count(),
                "arrêt : des traces (fins de session, opérations en cours) n'ont pas pu être \
                 inscrites au journal d'audit à temps"
            );
        }
    };
    // Le reste est borné aussi (#415), et attendu en même temps que les traces (#418) : le total
    // tient sous le délai d'arrêt de l'orchestrateur.
    let background = async {
        if scheduler_task.await.is_err() {
            return Err(RunError::TasksTask);
        }
        if export_task.await.is_err() {
            return Err(RunError::AuditExportTask);
        }
        if hangup_task.await.is_err() {
            return Err(RunError::HangupTask);
        }
        if let Some(metrics) = metrics {
            match metrics.await {
                Ok(Ok(())) => {}
                Ok(Err(error)) => return Err(RunError::Metrics(error)),
                Err(_) => return Err(RunError::MetricsTask),
            }
        }
        Ok(())
    };
    let ((), background) = tokio::join!(traces, tokio::time::timeout(BACKGROUND_GRACE, background));
    if operator.is_err() {
        return Err(RunError::OperatorTask);
    }
    match background {
        Ok(result) => result?,
        Err(_) => tracing::warn!("arrêt : tâches de fond interrompues"),
    }
    tracing::info!("serveur arrêté");
    Ok(())
}

/// Compare la marque d'activation au profil de la configuration (ADR 0049 § 4). Dans le profil : refus
/// sans marque de la même définition ; entrée inscrite une fois. Sans profil : une marque
/// ouverte est fermée, la sortie inscrite au journal de l'instance ; le serveur démarre comme avant.
async fn apply_profile_mark(
    db: &Database,
    profile: Option<&Profile>,
) -> Result<Option<ProfileMark>, RunError> {
    let mark = db.open_profile_mark().await?;
    let Some(profile) = profile else {
        if let Some(mark) = mark {
            db.leave_profile(&mark).await?;
            tracing::warn!(
                revision = mark.revision,
                "sortie du profil d'instance certifié : accès invalidés non rétablis"
            );
        }
        return Ok(None);
    };
    let mark = profile.check_mark(mark)?;
    db.enter_profile(&mark).await?;
    tracing::info!(
        profile = mark.profile,
        revision = mark.revision,
        digest = mark.digest,
        prepared_at = mark.prepared_at.unix_timestamp(),
        "instance préparée pour ce profil"
    );
    Ok(Some(mark))
}

/// Écouteur `what` : celui ouvert d'avance s'il y en a un, sinon un nouvel écouteur sur `addr`.
fn listen(
    what: &'static str,
    addr: std::net::SocketAddr,
    opened: Option<std::net::TcpListener>,
) -> Result<tokio::net::TcpListener, RunError> {
    let listener = match opened {
        Some(listener) => listener
            .set_nonblocking(true)
            .and_then(|()| tokio::net::TcpListener::from_std(listener)),
        None => bind_listener(addr),
    };
    listener.map_err(|source| RunError::Listen { what, addr, source })
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use rmm_server_relay::RecordingLimits;

    use super::*;

    /// Issue #418 : l'attente des traces couvre la clôture d'un enregistrement, et l'arrêt entier
    /// (écouteurs, puis traces et tâches de fond ensemble) tient en 20 secondes.
    #[test]
    fn les_delais_d_arret_sont_coherents() {
        assert!(RecordingLimits::default().close_timeout < SHUTDOWN_DRAIN);
        let listeners = operator::OperatorLimits::default().shutdown_grace;
        let total = listeners + SHUTDOWN_DRAIN.max(BACKGROUND_GRACE);
        assert!(total <= Duration::from_secs(20), "{total:?}");
    }
}
