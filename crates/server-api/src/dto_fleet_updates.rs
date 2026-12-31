//! Contrat des correctifs manquants de tout le parc (#450).

use rmm_server_core::repo::fleet_updates::{
    Counted, FleetScanSummary, FleetUpdate, FleetUpdateExportRow, FleetUpdateMachine, ScanStatus,
    UpdateSeverity,
};
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

/// Gravité MSRC ; `unspecified` : absente ou inconnue.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum UpdateSeverityDto {
    Critical,
    Important,
    Moderate,
    Low,
    Unspecified,
}

impl From<UpdateSeverity> for UpdateSeverityDto {
    fn from(severity: UpdateSeverity) -> Self {
        match severity {
            UpdateSeverity::Critical => Self::Critical,
            UpdateSeverity::Important => Self::Important,
            UpdateSeverity::Moderate => Self::Moderate,
            UpdateSeverity::Low => Self::Low,
            UpdateSeverity::Unspecified => Self::Unspecified,
        }
    }
}

impl From<UpdateSeverityDto> for UpdateSeverity {
    fn from(severity: UpdateSeverityDto) -> Self {
        match severity {
            UpdateSeverityDto::Critical => Self::Critical,
            UpdateSeverityDto::Important => Self::Important,
            UpdateSeverityDto::Moderate => Self::Moderate,
            UpdateSeverityDto::Low => Self::Low,
            UpdateSeverityDto::Unspecified => Self::Unspecified,
        }
    }
}

/// État du relevé : `never` (jamais relevé), `failed` (dernier essai en échec), `stale` (plus de
/// 3 jours), `current`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ScanStatusDto {
    Never,
    Failed,
    Stale,
    Current,
}

impl From<ScanStatus> for ScanStatusDto {
    fn from(status: ScanStatus) -> Self {
        match status {
            ScanStatus::Never => Self::Never,
            ScanStatus::Failed => Self::Failed,
            ScanStatus::Stale => Self::Stale,
            ScanStatus::Current => Self::Current,
        }
    }
}

/// Filtres des correctifs du parc, avec la pagination commune.
#[derive(Debug, Clone, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct FleetUpdatesQuery {
    pub group_id: Option<Uuid>,
    pub severity: Option<UpdateSeverityDto>,
    /// Fragment du titre ou du numéro KB (200 caractères au plus).
    pub q: Option<String>,
    pub limit: Option<u32>,
    pub offset: Option<u64>,
    /// Vue « par appareil » seulement : les appareils sans relevé récent.
    pub outdated: Option<bool>,
}

/// Filtres d'un export.
#[derive(Debug, Clone, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct FleetExportQuery {
    pub group_id: Option<Uuid>,
    pub severity: Option<UpdateSeverityDto>,
    pub q: Option<String>,
    /// Vue « par appareil » seulement : les appareils sans relevé récent.
    pub outdated: Option<bool>,
}

/// Machines d'un correctif.
#[derive(Debug, Clone, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct FleetUpdateMachinesQuery {
    pub group_id: Option<Uuid>,
    pub limit: Option<u32>,
    pub offset: Option<u64>,
}

/// Un correctif, regroupé par `update_id` (identifiant Windows Update), sur tout le parc.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct FleetUpdateDto {
    pub update_id: String,
    pub title: String,
    /// Numéros KB, sans le préfixe.
    pub kb_article_ids: Vec<String>,
    pub severity: UpdateSeverityDto,
    pub reboot_required: bool,
    /// Révisions relevées : différentes si les machines n'ont pas vu la même publication.
    pub min_revision: u32,
    pub max_revision: u32,
    pub machine_count: u64,
}

impl From<FleetUpdate> for FleetUpdateDto {
    fn from(u: FleetUpdate) -> Self {
        Self {
            update_id: u.update_id,
            title: u.title,
            kb_article_ids: u.kb_article_ids,
            severity: u.severity.into(),
            reboot_required: u.reboot_required,
            min_revision: u.min_revision,
            max_revision: u.max_revision,
            machine_count: u.machine_count,
        }
    }
}

/// Une machine du parc et l'état de son relevé.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct FleetUpdateMachineDto {
    pub machine_id: Uuid,
    pub hostname: String,
    pub group_id: Uuid,
    pub scan_status: ScanStatusDto,
    /// Dernier relevé abouti ; absent si la machine n'a jamais été relevée.
    #[serde(with = "time::serde::rfc3339::option")]
    pub collected_at: Option<OffsetDateTime>,
    #[serde(with = "time::serde::rfc3339::option")]
    pub last_failure_at: Option<OffsetDateTime>,
    /// `timeout`, `agent`, ou un code Windows (`0x8024402C`).
    pub last_failure_code: Option<String>,
    /// Correctifs en attente (qui répondent aux filtres) ; absent si jamais relevée.
    pub pending_count: Option<u64>,
}

impl From<FleetUpdateMachine> for FleetUpdateMachineDto {
    fn from(m: FleetUpdateMachine) -> Self {
        let (last_failure_at, last_failure_code) = m.last_failure.unzip();
        Self {
            machine_id: m.machine_id.0,
            hostname: m.hostname,
            group_id: m.group_id.0,
            scan_status: m.scan_status.into(),
            collected_at: m.scanned_at,
            last_failure_at,
            last_failure_code,
            pending_count: m.pending_count,
        }
    }
}

/// Fraîcheur des relevés du parc (ou du groupe filtré), hors filtres de correctif.
#[derive(Debug, Clone, Copy, Serialize, ToSchema)]
pub struct FleetScanSummaryDto {
    /// Machines Windows actives.
    pub machines: u64,
    pub never: u64,
    pub failed: u64,
    pub stale: u64,
}

impl From<FleetScanSummary> for FleetScanSummaryDto {
    fn from(s: FleetScanSummary) -> Self {
        Self {
            machines: s.machines,
            never: s.never,
            failed: s.failed,
            stale: s.stale,
        }
    }
}

/// Page des correctifs du parc.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct FleetUpdatePageDto {
    pub items: Vec<FleetUpdateDto>,
    pub next_offset: Option<u64>,
    /// Correctifs qui répondent aux filtres.
    pub total: u64,
    pub summary: FleetScanSummaryDto,
}

/// Page de la vue « par appareil ».
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct FleetMachinePageDto {
    pub items: Vec<FleetUpdateMachineDto>,
    pub next_offset: Option<u64>,
    pub total: u64,
    pub summary: FleetScanSummaryDto,
}

/// Page des machines où manque un correctif.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct FleetUpdateMachinePageDto {
    /// Le correctif ; absent si aucune machine visée ne l'attend.
    pub update: Option<FleetUpdateDto>,
    pub items: Vec<FleetUpdateMachineDto>,
    pub next_offset: Option<u64>,
    pub total: u64,
}

impl From<Counted<FleetUpdateMachine>> for FleetUpdateMachinePageDto {
    fn from(c: Counted<FleetUpdateMachine>) -> Self {
        Self {
            update: None,
            items: c.page.items.into_iter().map(Into::into).collect(),
            next_offset: c.page.next_offset,
            total: c.total,
        }
    }
}

/// Un correctif sur une machine.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct FleetUpdateExportRowDto {
    pub update: FleetUpdateDto,
    pub machine: FleetUpdateMachineDto,
}

impl From<FleetUpdateExportRow> for FleetUpdateExportRowDto {
    fn from(row: FleetUpdateExportRow) -> Self {
        Self {
            update: row.update.into(),
            machine: row.machine.into(),
        }
    }
}

/// Export de la vue « par correctif ».
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct FleetUpdateExportDto {
    pub rows: Vec<FleetUpdateExportRowDto>,
}

/// Export de la vue « par appareil ».
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct FleetMachineExportDto {
    pub rows: Vec<FleetUpdateMachineDto>,
}
