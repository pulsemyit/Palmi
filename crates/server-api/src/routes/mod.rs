//! Points d'entrée, par ressource. Chaque gestionnaire prend d'abord [`crate::auth::Need`] (chaîne
//! de l'annexe C.7 et capacité exigée), puis ses paramètres et son corps.

pub(crate) mod agent_certification;
pub(crate) mod agent_updates;
pub(crate) mod ai_access;
pub(crate) mod ai_actions;
pub(crate) mod annotations;
pub(crate) mod audit;
pub(crate) mod billing;
pub(crate) mod deployments;
pub(crate) mod desktop;
pub(crate) mod download_pages;
pub(crate) mod enrollment;
pub(crate) mod eventlogs;
pub(crate) mod executions;
pub(crate) mod features;
pub(crate) mod files;
pub(crate) mod fleet_software;
pub(crate) mod fleet_updates;
pub(crate) mod groups;
pub(crate) mod instance;
pub(crate) mod ip_allowlist;
pub(crate) mod machines;
pub(crate) mod maintenance;
pub(crate) mod me;
pub(crate) mod organization_export;
pub(crate) mod packages;
pub(crate) mod scheduled_tasks;
pub(crate) mod scripts;
pub(crate) mod software;
pub(crate) mod terminal;
pub(crate) mod terminal_recordings;
pub(crate) mod windows_updates;

use crate::error::ApiError;

/// Un filtre texte lu en base ne porte pas de caractère nul : PostgreSQL le refuse, et la demande
/// finirait en erreur du serveur au lieu d'une demande invalide (#542).
pub(crate) fn reject_nul(name: &str, value: Option<&str>) -> Result<(), ApiError> {
    if value.is_some_and(|value| value.contains('\0')) {
        return Err(ApiError::invalid(format!("{name} : caractère nul refusé")));
    }
    Ok(())
}
