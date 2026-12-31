//! Contrat du catalogue des logiciels du parc (#451).

use rmm_server_core::repo::fleet_software::{
    CatalogSoftware, InventoryCoverage, SoftwareExportRow, SoftwareMachine, SoftwareVersion,
};
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

fn count(n: i64) -> u64 {
    u64::try_from(n).unwrap_or(0)
}

/// Page du catalogue.
#[derive(Debug, Clone, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct SoftwareCatalogQuery {
    /// Fragment du nom du logiciel, sans distinction de casse (300 caractères au plus).
    pub q: Option<String>,
    pub limit: Option<u32>,
    pub offset: Option<u64>,
}

/// Versions d'un logiciel.
#[derive(Debug, Clone, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct SoftwareVersionsQuery {
    /// Nom exact du logiciel, sans distinction de casse.
    pub name: String,
    pub limit: Option<u32>,
    pub offset: Option<u64>,
}

/// Machines d'un logiciel.
#[derive(Debug, Clone, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct SoftwareMachinesQuery {
    /// Nom exact du logiciel, sans distinction de casse.
    pub name: String,
    /// Version exacte (facultative).
    pub version: Option<String>,
    /// `true` : seulement les machines où la version n'est pas renseignée.
    pub no_version: Option<bool>,
    pub limit: Option<u32>,
    pub offset: Option<u64>,
}

/// Machines sans inventaire récent.
#[derive(Debug, Clone, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct OutdatedInventoryQuery {
    pub limit: Option<u32>,
    pub offset: Option<u64>,
}

/// Vue à exporter.
#[derive(Debug, Clone, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct SoftwareExportQuery {
    /// Fragment du nom (catalogue filtré).
    pub q: Option<String>,
    /// Nom exact (un logiciel).
    pub name: Option<String>,
    pub version: Option<String>,
    pub no_version: Option<bool>,
    /// `true` : les machines sans inventaire récent ; les autres filtres sont ignorés.
    pub outdated: Option<bool>,
}

/// Fraîcheur des inventaires des machines actives.
#[derive(Debug, Clone, Copy, Serialize, ToSchema)]
pub struct InventoryCoverageDto {
    pub machines: u64,
    /// Jamais d'inventaire reçu.
    pub never: u64,
    /// Dernier inventaire de plus de 3 jours.
    pub stale: u64,
}

impl From<InventoryCoverage> for InventoryCoverageDto {
    fn from(c: InventoryCoverage) -> Self {
        Self {
            machines: c.machines,
            never: c.never,
            stale: c.stale,
        }
    }
}

/// Un logiciel du parc.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct CatalogSoftwareDto {
    pub name: String,
    /// Le plus fréquent.
    pub publisher: Option<String>,
    pub version_count: u64,
    pub machine_count: u64,
}

impl From<CatalogSoftware> for CatalogSoftwareDto {
    fn from(s: CatalogSoftware) -> Self {
        Self {
            name: s.name,
            publisher: s.publisher,
            version_count: count(s.version_count),
            machine_count: count(s.machine_count),
        }
    }
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct SoftwareCatalogPageDto {
    pub items: Vec<CatalogSoftwareDto>,
    pub next_offset: Option<u64>,
    /// Logiciels qui répondent à la recherche.
    pub total: u64,
    pub coverage: InventoryCoverageDto,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct SoftwareVersionDto {
    /// Absente : version non renseignée.
    pub version: Option<String>,
    pub machine_count: u64,
}

impl From<SoftwareVersion> for SoftwareVersionDto {
    fn from(v: SoftwareVersion) -> Self {
        Self {
            version: v.version,
            machine_count: count(v.machine_count),
        }
    }
}

/// Un logiciel et une page de ses versions.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct SoftwareVersionPageDto {
    /// Absent si aucune machine du parc n'a ce logiciel.
    pub software: Option<CatalogSoftwareDto>,
    pub items: Vec<SoftwareVersionDto>,
    pub next_offset: Option<u64>,
    /// Nombre de versions.
    pub total: u64,
    pub coverage: InventoryCoverageDto,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct SoftwareMachineDto {
    pub machine_id: Uuid,
    pub hostname: String,
    pub group_id: Uuid,
    /// Date de réception du dernier inventaire ; absente s'il n'y en a jamais eu.
    #[serde(with = "time::serde::rfc3339::option")]
    pub inventory_at: Option<OffsetDateTime>,
    /// Versions retenues (`null` : non renseignée) ; vide sans logiciel visé.
    pub versions: Vec<Option<String>>,
}

impl From<SoftwareMachine> for SoftwareMachineDto {
    fn from(m: SoftwareMachine) -> Self {
        Self {
            machine_id: m.machine_id.0,
            hostname: m.hostname,
            group_id: m.group_id.0,
            inventory_at: m.inventory_at,
            versions: m.versions,
        }
    }
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct SoftwareMachinePageDto {
    pub items: Vec<SoftwareMachineDto>,
    pub next_offset: Option<u64>,
    pub total: u64,
}

/// Une version d'un logiciel sur une machine ; sans logiciel pour les machines sans inventaire
/// récent.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct SoftwareExportRowDto {
    pub name: Option<String>,
    pub publisher: Option<String>,
    pub version: Option<String>,
    pub machine: SoftwareMachineDto,
}

impl From<SoftwareExportRow> for SoftwareExportRowDto {
    fn from(row: SoftwareExportRow) -> Self {
        Self {
            name: Some(row.name),
            publisher: row.publisher,
            version: row.version,
            machine: row.machine.into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct SoftwareExportDto {
    pub rows: Vec<SoftwareExportRowDto>,
}
