//! Correctifs Windows manquants de tout le parc (#450) : lecture des relevés déjà en base
//! ([`crate::repo::updates`]), sans interroger les agents et sans rien écrire.
//!
//! **Clé de regroupement : `update_id`**, l'identifiant Windows Update (`IUpdateIdentity::UpdateID`).
//! - Pas le **KB** : un même article couvre des correctifs distincts (x64 et ARM64, Windows 10 et 11),
//!   qui ont chacun leur `update_id`.
//! - Pas le **titre** : Windows le traduit dans la langue du poste, un même correctif aurait deux
//!   lignes sur un parc bilingue.
//! - Pas la **révision** : `UpdateID` désigne le correctif, `RevisionNumber` une republication de sa
//!   fiche. L'installation vise elle aussi l'`update_id` seul (`/windows-update-deployments`). Des
//!   révisions différentes font donc une seule ligne, qui les annonce.
//!
//! Parc pris en compte : machines Windows de l'organisation, ni retirées ni désactivées. Une machine
//! sans relevé à jour ([`ScanStatus`]) n'est jamais comptée comme « à jour ».
//!
//! Cloisonnement (C3) : toutes les requêtes filtrent les machines **et** les correctifs par
//! l'organisation de la portée.

use time::OffsetDateTime;
use uuid::Uuid;

use crate::db::Database;
use crate::error::{Error, Result, unexpected};
use crate::ids::{GroupId, MachineId};
use crate::page::{Page, PageRequest};
use crate::repo::machines::like_pattern;
use crate::scope::OrgScope;

/// Âge au-delà duquel un relevé abouti est dit ancien.
pub const UPDATE_SCAN_STALE_AFTER: time::Duration = time::Duration::days(3);

/// Lignes au plus d'un export : au-delà, il est refusé (jamais tronqué).
pub const MAX_FLEET_EXPORT_ROWS: usize = 50_000;

/// Gravité MSRC ramenée à une clé stable, de la moins à la plus grave.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum UpdateSeverity {
    Unspecified,
    Low,
    Moderate,
    Important,
    Critical,
}

impl UpdateSeverity {
    fn rank(self) -> i32 {
        match self {
            Self::Unspecified => 0,
            Self::Low => 1,
            Self::Moderate => 2,
            Self::Important => 3,
            Self::Critical => 4,
        }
    }

    fn from_rank(rank: i32) -> Self {
        match rank {
            4 => Self::Critical,
            3 => Self::Important,
            2 => Self::Moderate,
            1 => Self::Low,
            _ => Self::Unspecified,
        }
    }
}

/// État du relevé d'une machine.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScanStatus {
    /// Jamais relevée, sans échec connu.
    Never,
    /// Le dernier essai a échoué (le relevé précédent, s'il existe, reste affiché).
    Failed,
    /// Dernier relevé abouti plus vieux que [`UPDATE_SCAN_STALE_AFTER`].
    Stale,
    /// Relevé à jour.
    Current,
}

impl ScanStatus {
    fn parse(value: &str) -> Result<Self> {
        match value {
            "never" => Ok(Self::Never),
            "failed" => Ok(Self::Failed),
            "stale" => Ok(Self::Stale),
            "current" => Ok(Self::Current),
            _ => Err(unexpected("scan_status", value)),
        }
    }
}

/// Filtres, combinés par « et ».
#[derive(Debug, Clone, Default)]
pub struct FleetUpdateFilter {
    pub group_id: Option<GroupId>,
    /// Gravité du correctif.
    pub severity: Option<UpdateSeverity>,
    /// Fragment du titre ou du numéro KB (avec ou sans « KB »), sans distinction de casse.
    pub search: Option<String>,
    /// Vue « par appareil » seulement : les machines sans relevé récent.
    pub outdated: bool,
}

/// Un correctif et le nombre de machines où il manque.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FleetUpdate {
    pub update_id: String,
    /// Titre, KB : ceux de la révision la plus haute, au relevé le plus récent.
    pub title: String,
    pub kb_article_ids: Vec<String>,
    /// La plus haute annoncée par les machines.
    pub severity: UpdateSeverity,
    /// Vrai si au moins une machine annonce un redémarrage.
    pub reboot_required: bool,
    pub min_revision: u32,
    pub max_revision: u32,
    pub machine_count: u64,
}

/// Une machine du parc et ses correctifs en attente (qui répondent aux filtres).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FleetUpdateMachine {
    pub machine_id: MachineId,
    pub hostname: String,
    pub group_id: GroupId,
    pub scan_status: ScanStatus,
    pub scanned_at: Option<OffsetDateTime>,
    /// Dernier échec depuis ce relevé : date et code court.
    pub last_failure: Option<(OffsetDateTime, String)>,
    /// `None` si la machine n'a jamais été relevée : ce n'est pas « zéro ».
    pub pending_count: Option<u64>,
}

/// Fraîcheur des relevés des machines visées (filtre de groupe seul).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct FleetScanSummary {
    pub machines: u64,
    pub never: u64,
    pub failed: u64,
    pub stale: u64,
}

/// Page et nombre total de lignes qui répondent aux filtres.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Counted<T> {
    pub page: Page<T>,
    pub total: u64,
}

/// Ligne d'export « par correctif » : un correctif sur une machine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FleetUpdateExportRow {
    pub update: FleetUpdate,
    pub machine: FleetUpdateMachine,
}

/// Parc visé : `$1` organisation, `$2` groupe, `$3` seuil d'ancienneté d'un relevé.
const FLEET_CTE: &str = "fleet AS ( \
     SELECT id, hostname, group_id, updates_scanned_at, updates_scan_failed_at, updates_scan_error, \
       CASE WHEN updates_scan_failed_at IS NOT NULL THEN 'failed' \
            WHEN updates_scanned_at IS NULL THEN 'never' \
            WHEN updates_scanned_at < $3 THEN 'stale' \
            ELSE 'current' END AS scan_status \
     FROM rmm.machines \
     WHERE organization_id = $1 AND deleted_at IS NULL AND disabled_at IS NULL \
       AND os_family = 'windows' AND ($2::uuid IS NULL OR group_id = $2))";

/// Un correctif par `update_id`, avec `severity_rank` et `matched` (recherche `$4`, gravité `$5`).
const UPDATES_CTE: &str = "pending AS ( \
     SELECT p.machine_id, p.update_id, p.revision, p.title, p.kb_article_ids, p.reboot_required, \
       p.collected_at, \
       CASE lower(btrim(p.severity)) \
         WHEN 'critical' THEN 4 WHEN 'critique' THEN 4 \
         WHEN 'important' THEN 3 WHEN 'importante' THEN 3 \
         WHEN 'moderate' THEN 2 WHEN 'modéré' THEN 2 WHEN 'modérée' THEN 2 \
         WHEN 'low' THEN 1 WHEN 'faible' THEN 1 \
         ELSE 0 END AS severity_rank, \
       ($4::text IS NULL OR lower(p.title) LIKE $4 ESCAPE '\\' \
         OR EXISTS (SELECT 1 FROM unnest(p.kb_article_ids) kb \
                    WHERE 'kb' || lower(kb) LIKE $4 ESCAPE '\\')) AS found \
     FROM rmm.machine_pending_updates p JOIN fleet f ON f.id = p.machine_id \
     WHERE p.organization_id = $1), \
   grouped AS ( \
     SELECT update_id, count(*) AS machine_count, max(severity_rank) AS severity_rank, \
       bool_or(reboot_required) AS reboot_required, bool_or(found) AS found, \
       min(revision) AS min_revision, max(revision) AS max_revision, \
       (array_agg(title ORDER BY revision DESC, collected_at DESC, title))[1] AS title, \
       (array_agg(array_to_string(kb_article_ids, ',') \
          ORDER BY revision DESC, collected_at DESC, title))[1] AS kbs \
     FROM pending GROUP BY update_id), \
   updates AS ( \
     SELECT * FROM grouped WHERE found AND ($5::int IS NULL OR severity_rank = $5))";

/// Tri des correctifs : par gravité, puis les plus répandus. Une gravité non précisée vient juste
/// après « important » : ce n'est pas « faible ».
const UPDATES_ORDER: &str = "CASE u.severity_rank WHEN 4 THEN 0 WHEN 3 THEN 1 WHEN 0 THEN 2 \
     WHEN 2 THEN 3 ELSE 4 END, u.machine_count DESC, u.title, u.update_id";

#[derive(sqlx::FromRow)]
struct UpdateRow {
    update_id: String,
    title: String,
    kbs: String,
    severity_rank: i32,
    reboot_required: bool,
    min_revision: i32,
    max_revision: i32,
    machine_count: i64,
}

impl From<UpdateRow> for FleetUpdate {
    fn from(row: UpdateRow) -> Self {
        Self {
            update_id: row.update_id,
            title: row.title,
            kb_article_ids: row
                .kbs
                .split(',')
                .filter(|kb| !kb.is_empty())
                .map(str::to_owned)
                .collect(),
            severity: UpdateSeverity::from_rank(row.severity_rank),
            reboot_required: row.reboot_required,
            min_revision: u32::try_from(row.min_revision).unwrap_or(0),
            max_revision: u32::try_from(row.max_revision).unwrap_or(0),
            machine_count: u64::try_from(row.machine_count).unwrap_or(0),
        }
    }
}

#[derive(sqlx::FromRow)]
struct MachineRow {
    machine_id: Uuid,
    hostname: String,
    group_id: Uuid,
    scan_status: String,
    updates_scanned_at: Option<OffsetDateTime>,
    updates_scan_failed_at: Option<OffsetDateTime>,
    updates_scan_error: Option<String>,
    pending_count: i64,
}

impl TryFrom<MachineRow> for FleetUpdateMachine {
    type Error = Error;

    fn try_from(row: MachineRow) -> Result<Self> {
        Ok(Self {
            machine_id: MachineId(row.machine_id),
            hostname: row.hostname,
            group_id: GroupId(row.group_id),
            scan_status: ScanStatus::parse(&row.scan_status)?,
            scanned_at: row.updates_scanned_at,
            last_failure: row.updates_scan_failed_at.zip(row.updates_scan_error),
            pending_count: row
                .updates_scanned_at
                .map(|_| u64::try_from(row.pending_count).unwrap_or(0)),
        })
    }
}

const MACHINE_COLUMNS: &str = "f.id AS machine_id, f.hostname, f.group_id, f.scan_status, \
     f.updates_scanned_at, f.updates_scan_failed_at, f.updates_scan_error";

impl Database {
    /// Correctifs manquants dans le parc, les plus graves puis les plus répandus d'abord.
    pub async fn fleet_updates(
        &self,
        scope: &OrgScope,
        filter: &FleetUpdateFilter,
        page: PageRequest,
        now: OffsetDateTime,
    ) -> Result<Counted<FleetUpdate>> {
        let sql = format!(
            "WITH {FLEET_CTE}, {UPDATES_CTE} SELECT u.update_id, u.title, u.kbs, u.severity_rank, \
             u.reboot_required, u.min_revision, u.max_revision, u.machine_count \
             FROM updates u ORDER BY {UPDATES_ORDER} LIMIT $6 OFFSET $7"
        );
        let rows: Vec<UpdateRow> = sqlx::query_as(&sql)
            .bind(scope.org_id().as_str())
            .bind(filter.group_id.map(|g| g.0))
            .bind(now - UPDATE_SCAN_STALE_AFTER)
            .bind(filter.search.as_deref().map(like_pattern))
            .bind(filter.severity.map(UpdateSeverity::rank))
            .bind(page.sql_limit())
            .bind(page.sql_offset())
            .fetch_all(self.pool())
            .await?;
        let total: i64 = sqlx::query_scalar(&format!(
            "WITH {FLEET_CTE}, {UPDATES_CTE} SELECT count(*) FROM updates"
        ))
        .bind(scope.org_id().as_str())
        .bind(filter.group_id.map(|g| g.0))
        .bind(now - UPDATE_SCAN_STALE_AFTER)
        .bind(filter.search.as_deref().map(like_pattern))
        .bind(filter.severity.map(UpdateSeverity::rank))
        .fetch_one(self.pool())
        .await?;
        Ok(Counted {
            page: page.into_page(rows.into_iter().map(FleetUpdate::from).collect()),
            total: u64::try_from(total).unwrap_or(0),
        })
    }

    /// Le correctif `update_id` tel que la liste le montre ; `None` si aucune machine du parc (ou du
    /// groupe) ne l'attend.
    pub async fn fleet_update(
        &self,
        scope: &OrgScope,
        update_id: &str,
        group_id: Option<GroupId>,
        now: OffsetDateTime,
    ) -> Result<Option<FleetUpdate>> {
        let sql = format!(
            "WITH {FLEET_CTE}, {UPDATES_CTE} SELECT u.update_id, u.title, u.kbs, u.severity_rank, \
             u.reboot_required, u.min_revision, u.max_revision, u.machine_count \
             FROM updates u WHERE u.update_id = $6"
        );
        let row: Option<UpdateRow> = sqlx::query_as(&sql)
            .bind(scope.org_id().as_str())
            .bind(group_id.map(|g| g.0))
            .bind(now - UPDATE_SCAN_STALE_AFTER)
            .bind(None::<String>)
            .bind(None::<i32>)
            .bind(update_id)
            .fetch_optional(self.pool())
            .await?;
        Ok(row.map(FleetUpdate::from))
    }

    /// Machines du parc (ou du groupe) où manque le correctif `update_id`, par nom d'hôte.
    pub async fn fleet_update_machines(
        &self,
        scope: &OrgScope,
        update_id: &str,
        group_id: Option<GroupId>,
        page: PageRequest,
        now: OffsetDateTime,
    ) -> Result<Counted<FleetUpdateMachine>> {
        let from = "FROM fleet f JOIN rmm.machine_pending_updates p ON p.machine_id = f.id \
             AND p.organization_id = $1 AND p.update_id = $4";
        let sql = format!(
            "WITH {FLEET_CTE} SELECT {MACHINE_COLUMNS}, \
             (SELECT count(*) FROM rmm.machine_pending_updates c \
               WHERE c.organization_id = $1 AND c.machine_id = f.id) AS pending_count \
             {from} ORDER BY lower(f.hostname), f.id LIMIT $5 OFFSET $6"
        );
        let rows: Vec<MachineRow> = sqlx::query_as(&sql)
            .bind(scope.org_id().as_str())
            .bind(group_id.map(|g| g.0))
            .bind(now - UPDATE_SCAN_STALE_AFTER)
            .bind(update_id)
            .bind(page.sql_limit())
            .bind(page.sql_offset())
            .fetch_all(self.pool())
            .await?;
        let total: i64 = sqlx::query_scalar(&format!("WITH {FLEET_CTE} SELECT count(*) {from}"))
            .bind(scope.org_id().as_str())
            .bind(group_id.map(|g| g.0))
            .bind(now - UPDATE_SCAN_STALE_AFTER)
            .bind(update_id)
            .fetch_one(self.pool())
            .await?;
        let machines = rows
            .into_iter()
            .map(FleetUpdateMachine::try_from)
            .collect::<Result<Vec<_>>>()?;
        Ok(Counted {
            page: page.into_page(machines),
            total: u64::try_from(total).unwrap_or(0),
        })
    }

    /// Vue « par appareil » : relevé à refaire d'abord, puis les plus chargées. Avec un filtre de
    /// gravité ou de recherche, le nombre ne compte que les correctifs retenus, et seules restent les
    /// machines qui en ont **ou dont le relevé n'est pas à jour** (on ne sait pas ce qui leur manque).
    pub async fn fleet_machines(
        &self,
        scope: &OrgScope,
        filter: &FleetUpdateFilter,
        page: PageRequest,
        now: OffsetDateTime,
    ) -> Result<Counted<FleetUpdateMachine>> {
        let rows = self
            .fleet_machine_rows(scope, filter, page.sql_limit(), page.sql_offset(), now)
            .await?;
        let total: i64 = sqlx::query_scalar(&format!(
            "WITH {FLEET_CTE}, {UPDATES_CTE}, {COUNTS_CTE} SELECT count(*) {}",
            machines_from(filter.outdated)
        ))
        .bind(scope.org_id().as_str())
        .bind(filter.group_id.map(|g| g.0))
        .bind(now - UPDATE_SCAN_STALE_AFTER)
        .bind(filter.search.as_deref().map(like_pattern))
        .bind(filter.severity.map(UpdateSeverity::rank))
        .fetch_one(self.pool())
        .await?;
        Ok(Counted {
            page: page.into_page(rows),
            total: u64::try_from(total).unwrap_or(0),
        })
    }

    async fn fleet_machine_rows(
        &self,
        scope: &OrgScope,
        filter: &FleetUpdateFilter,
        limit: i64,
        offset: i64,
        now: OffsetDateTime,
    ) -> Result<Vec<FleetUpdateMachine>> {
        let sql = format!(
            "WITH {FLEET_CTE}, {UPDATES_CTE}, {COUNTS_CTE} SELECT {MACHINE_COLUMNS}, \
             coalesce(n.pending_count, 0) AS pending_count {} \
             ORDER BY (f.scan_status = 'current'), coalesce(n.pending_count, 0) DESC, \
             lower(f.hostname), f.id LIMIT $6 OFFSET $7",
            machines_from(filter.outdated)
        );
        let rows: Vec<MachineRow> = sqlx::query_as(&sql)
            .bind(scope.org_id().as_str())
            .bind(filter.group_id.map(|g| g.0))
            .bind(now - UPDATE_SCAN_STALE_AFTER)
            .bind(filter.search.as_deref().map(like_pattern))
            .bind(filter.severity.map(UpdateSeverity::rank))
            .bind(limit)
            .bind(offset)
            .fetch_all(self.pool())
            .await?;
        rows.into_iter().map(FleetUpdateMachine::try_from).collect()
    }

    /// Fraîcheur des relevés du parc (ou du groupe).
    pub async fn fleet_scan_summary(
        &self,
        scope: &OrgScope,
        group_id: Option<GroupId>,
        now: OffsetDateTime,
    ) -> Result<FleetScanSummary> {
        let (machines, never, failed, stale): (i64, i64, i64, i64) = sqlx::query_as(&format!(
            "WITH {FLEET_CTE} SELECT count(*), \
             count(*) FILTER (WHERE scan_status = 'never'), \
             count(*) FILTER (WHERE scan_status = 'failed'), \
             count(*) FILTER (WHERE scan_status = 'stale') FROM fleet"
        ))
        .bind(scope.org_id().as_str())
        .bind(group_id.map(|g| g.0))
        .bind(now - UPDATE_SCAN_STALE_AFTER)
        .fetch_one(self.pool())
        .await?;
        let count = |n: i64| u64::try_from(n).unwrap_or(0);
        Ok(FleetScanSummary {
            machines: count(machines),
            never: count(never),
            failed: count(failed),
            stale: count(stale),
        })
    }

    /// Export de la vue « par appareil » filtrée, borné à [`MAX_FLEET_EXPORT_ROWS`].
    pub async fn export_fleet_machines(
        &self,
        scope: &OrgScope,
        filter: &FleetUpdateFilter,
        now: OffsetDateTime,
    ) -> Result<Vec<FleetUpdateMachine>> {
        let rows = self
            .fleet_machine_rows(scope, filter, export_limit(), 0, now)
            .await?;
        bounded_export(rows)
    }

    /// Export de la vue « par correctif » filtrée : une ligne par correctif **et** par machine,
    /// bornée à [`MAX_FLEET_EXPORT_ROWS`].
    pub async fn export_fleet_updates(
        &self,
        scope: &OrgScope,
        filter: &FleetUpdateFilter,
        now: OffsetDateTime,
    ) -> Result<Vec<FleetUpdateExportRow>> {
        #[derive(sqlx::FromRow)]
        struct ExportRow {
            #[sqlx(flatten)]
            update: UpdateRow,
            #[sqlx(flatten)]
            machine: MachineRow,
        }
        let sql = format!(
            "WITH {FLEET_CTE}, {UPDATES_CTE}, {COUNTS_CTE} SELECT u.update_id, u.title, u.kbs, \
             u.severity_rank, u.reboot_required, u.min_revision, u.max_revision, u.machine_count, \
             {MACHINE_COLUMNS}, coalesce(n.pending_count, 0) AS pending_count \
             FROM updates u \
             JOIN pending p ON p.update_id = u.update_id \
             JOIN fleet f ON f.id = p.machine_id \
             LEFT JOIN counts n ON n.machine_id = f.id \
             ORDER BY {UPDATES_ORDER}, lower(f.hostname), f.id LIMIT $6"
        );
        let rows: Vec<ExportRow> = sqlx::query_as(&sql)
            .bind(scope.org_id().as_str())
            .bind(filter.group_id.map(|g| g.0))
            .bind(now - UPDATE_SCAN_STALE_AFTER)
            .bind(filter.search.as_deref().map(like_pattern))
            .bind(filter.severity.map(UpdateSeverity::rank))
            .bind(export_limit())
            .fetch_all(self.pool())
            .await?;
        bounded_export(
            rows.into_iter()
                .map(|row| {
                    Ok(FleetUpdateExportRow {
                        update: row.update.into(),
                        machine: row.machine.try_into()?,
                    })
                })
                .collect::<Result<Vec<_>>>()?,
        )
    }
}

/// Correctifs retenus par machine (gravité : celle du correctif regroupé).
const COUNTS_CTE: &str = "counts AS ( \
     SELECT p.machine_id, count(*) AS pending_count \
     FROM pending p JOIN updates u ON u.update_id = p.update_id \
     GROUP BY p.machine_id)";

/// `$4` recherche, `$5` gravité : sans eux, toutes les machines.
const MACHINES_FROM: &str = "FROM fleet f LEFT JOIN counts n ON n.machine_id = f.id \
     WHERE (($4::text IS NULL AND $5::int IS NULL) OR n.pending_count > 0 \
       OR f.scan_status <> 'current')";

fn machines_from(outdated: bool) -> String {
    let only = if outdated {
        " AND f.scan_status <> 'current'"
    } else {
        ""
    };
    format!("{MACHINES_FROM}{only}")
}

/// Une ligne de plus que la borne : elle signale le dépassement.
fn export_limit() -> i64 {
    i64::try_from(MAX_FLEET_EXPORT_ROWS + 1).unwrap_or(i64::MAX)
}

fn bounded_export<T>(rows: Vec<T>) -> Result<Vec<T>> {
    if rows.len() > MAX_FLEET_EXPORT_ROWS {
        return Err(Error::Invalid(format!(
            "export limité à {MAX_FLEET_EXPORT_ROWS} lignes : affinez les filtres"
        )));
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn un_export_au_dela_de_la_borne_est_refuse_et_non_tronque() {
        assert!(bounded_export(vec![(); MAX_FLEET_EXPORT_ROWS]).is_ok());
        assert!(matches!(
            bounded_export(vec![(); MAX_FLEET_EXPORT_ROWS + 1]),
            Err(Error::Invalid(_))
        ));
    }
}
