//! Divergence entre le profil d'instance de rmm-server et celui de Caddy (ADR 0049 § 3).
//!
//! Caddy pose son profil et sa révision dans [`PROXY_PROFILE_HEADER`] ; la console fait la même
//! comparaison (`server/lib/proxy-profile.ts`). Si la console et rmm-server divergent, l'un des deux au
//! moins diverge de Caddy : la divergence est donc vue. Comparaison faite quand l'administrateur de
//! l'instance ouvre l'écran « Serveur » ; elle ne coupe rien et ne change pas la réponse.

use std::net::IpAddr;
use std::sync::{Mutex, PoisonError};

use axum::http::HeaderMap;
use rmm_server_core::audit::{AuditEvent, Outcome};
use rmm_server_core::profile::{PROXY_PROFILE_HEADER, Profile};
use rmm_server_core::scope::Actor;
use serde_json::json;

use crate::state::ApiState;

/// Instance sans profil, comme `profils/aucun.caddy`.
const NONE: &str = "aucun";

/// Divergence déjà inscrite, en mémoire du processus : une entrée par divergence, une de plus après un
/// redémarrage ou un retour à la normale.
#[derive(Debug, Default)]
pub(crate) struct NotedDivergence(Mutex<Option<String>>);

impl NotedDivergence {
    /// Retient l'état constaté ; vrai si c'est une divergence nouvelle.
    fn note(&self, divergence: Option<&str>) -> bool {
        let mut noted = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let new = divergence.is_some() && noted.as_deref() != divergence;
        *noted = divergence.map(str::to_owned);
        new
    }
}

/// Profil annoncé par le proxy ; borné, il va au journal.
fn announced(headers: &HeaderMap) -> String {
    headers.get(PROXY_PROFILE_HEADER).map_or_else(
        || NONE.to_owned(),
        |value| {
            String::from_utf8_lossy(value.as_bytes())
                .chars()
                .take(64)
                .collect()
        },
    )
}

/// Compare le profil de Caddy à celui de rmm-server et inscrit une divergence nouvelle au journal de
/// l'instance. `peer` : adresse de la socket ; hors proxy de confiance, l'en-tête n'est pas lu.
pub(crate) async fn check(state: &ApiState, peer: IpAddr, headers: &HeaderMap) {
    if !state.trusted_proxies().contains(peer) {
        return;
    }
    let own = state
        .config()
        .profile
        .as_ref()
        .map_or_else(|| NONE.to_owned(), Profile::label);
    let proxy = announced(headers);
    let diverges = own != proxy;
    if !state
        .noted_divergence()
        .note(diverges.then_some(proxy.as_str()))
    {
        return;
    }
    tracing::warn!(profile = %own, proxy = %proxy, "profil d'instance différent de celui de Caddy");
    let event = AuditEvent::new("instance.profile.diverged")
        .outcome(Outcome::Failure)
        .target("instance", "rmm-server")
        .details(json!({ "component": "rmm-server", "profile": own, "proxy": proxy }));
    if let Err(error) = state
        .db()
        .record_instance_audit(&Actor::System("profile"), None, event)
        .await
    {
        // Non inscrite : la prochaine lecture réessaie.
        state.noted_divergence().note(None);
        tracing::warn!(%error, "audit de la divergence de profil impossible");
    }
}
