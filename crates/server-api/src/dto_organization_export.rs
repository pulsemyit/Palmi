//! Demande d'export des données d'une organisation (ADR 0051) : ce que la console connaît seule (nom et
//! membres vivent dans le schéma `auth`, que rmm-server ne lit pas, ADR 0031).

use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use utoipa::ToSchema;

/// Demande d'export. Au plus 5 000 membres et 256 caractères par texte ; au-delà, `400 invalid`.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct OrganizationExportRequestDto {
    /// Organisation dont la console a lu les membres. Différente de celle du jeton (organisation
    /// changée dans un autre onglet) : `409 organization_changed`.
    pub organization_id: String,
    /// Nom affiché de l'organisation.
    pub name: String,
    pub members: Vec<ExportedMemberDto>,
}

/// Membre de l'organisation, repris tel quel dans l'archive.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ExportedMemberDto {
    pub user_id: String,
    pub name: String,
    pub email: String,
    pub role: String,
    pub two_factor_enabled: bool,
    /// Compte ou adhésion désactivés.
    pub disabled: bool,
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub joined_at: Option<OffsetDateTime>,
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub last_sign_in_at: Option<OffsetDateTime>,
}
