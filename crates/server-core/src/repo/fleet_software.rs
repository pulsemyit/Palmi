//! Catalogue des logiciels du parc (#451) : lecture des inventaires déjà en base, sans interroger
//! les agents et sans rien écrire.
//!
//! **Clé de regroupement : le nom, sans distinction de casse** (comme la recherche par logiciel). Pas
//! l'éditeur : il manque sur certains postes et ferait deux lignes pour un même logiciel ; la ligne
//! montre le plus fréquent. Une version absente ou vide est « sans version », comptée comme une
//! version.
//!
//! Parc pris en compte : machines de l'organisation, ni retirées ni désactivées. Une machine compte
//! une seule fois, quel que soit le nombre de lignes de son inventaire. Une machine sans inventaire
//! récent ([`INVENTORY_STALE_AFTER`]) n'est jamais dite « n'ayant pas » un logiciel : on ne le sait pas.
//!
//! Cloisonnement (C3) : toutes les requêtes filtrent les machines **et** les logiciels par
//! l'organisation de la portée.

use time::OffsetDateTime;
use uuid::Uuid;

use crate::db::Database;
use crate::error::{Error, Result};
use crate::ids::{GroupId, MachineId};
use crate::page::PageRequest;
use crate::repo::fleet_updates::{Counted, MAX_FLEET_EXPORT_ROWS};
use crate::repo::machines::{like_escape, like_pattern};
use crate::scope::OrgScope;

/// Âge au-delà duquel un inventaire est dit ancien. L'agent l'envoie à chaque connexion et après un
/// déploiement.
pub const INVENTORY_STALE_AFTER: time::Duration = time::Duration::days(3);

/// Ce qu'on regarde d'un logiciel : toutes ses versions, une version exacte, ou les postes où la
/// version n'est pas renseignée.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum VersionFilter {
    #[default]
    Any,
    Exact(String),
    Missing,
}

impl VersionFilter {
    fn exact(&self) -> Option<&str> {
        match self {
            Self::Exact(v) => Some(v),
            _ => None,
        }
    }

    fn missing(&self) -> bool {
        matches!(self, Self::Missing)
    }
}

/// Une ligne du catalogue.
#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
pub struct CatalogSoftware {
    pub name: String,
    pub publisher: Option<String>,
    pub version_count: i64,
    pub machine_count: i64,
}

/// Une version d'un logiciel et le nombre de machines qui l'ont.
#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
pub struct SoftwareVersion {
    /// `None` : version non renseignée.
    pub version: Option<String>,
    pub machine_count: i64,
}

/// Fraîcheur des inventaires du parc.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct InventoryCoverage {
    pub machines: u64,
    /// Jamais d'inventaire reçu.
    pub never: u64,
    /// Dernier inventaire plus vieux que [`INVENTORY_STALE_AFTER`].
    pub stale: u64,
}

/// Une machine du parc, avec les versions du logiciel regardé qu'elle porte.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SoftwareMachine {
    pub machine_id: MachineId,
    pub hostname: String,
    pub group_id: GroupId,
    pub inventory_at: Option<OffsetDateTime>,
    /// Vide dans la liste des machines sans inventaire récent.
    pub versions: Vec<Option<String>>,
}

/// Ligne d'export : un logiciel, une version, une machine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SoftwareExportRow {
    pub name: String,
    pub publisher: Option<String>,
    pub version: Option<String>,
    pub machine: SoftwareMachine,
}

#[derive(sqlx::FromRow)]
struct MachineRow {
    machine_id: Uuid,
    hostname: String,
    group_id: Uuid,
    inventory_at: Option<OffsetDateTime>,
    versions: Vec<Option<String>>,
}

impl From<MachineRow> for SoftwareMachine {
    fn from(row: MachineRow) -> Self {
        Self {
            machine_id: MachineId(row.machine_id),
            hostname: row.hostname,
            group_id: GroupId(row.group_id),
            inventory_at: row.inventory_at,
            versions: row.versions,
        }
    }
}

/// Parc visé : `$1` organisation.
const FLEET_CTE: &str = "fleet AS ( \
     SELECT id, hostname, group_id, inventory_at FROM rmm.machines \
     WHERE organization_id = $1 AND deleted_at IS NULL AND disabled_at IS NULL)";

/// Lignes d'inventaire du parc, version et éditeur vides ramenés à `NULL`.
const INSTALLED_CTE: &str = "installed AS ( \
     SELECT s.machine_id, s.name, lower(s.name) AS key, nullif(s.version, '') AS version, \
       nullif(btrim(s.publisher), '') AS publisher \
     FROM rmm.machine_software s JOIN fleet f ON f.id = s.machine_id \
     WHERE s.organization_id = $1)";

/// Nom et éditeur les plus fréquents, et comptes distincts, d'un groupe de lignes.
const SUMMARY_COLUMNS: &str = "mode() WITHIN GROUP (ORDER BY name) AS name, \
     mode() WITHIN GROUP (ORDER BY publisher) AS publisher, \
     count(DISTINCT coalesce(version, '')) AS version_count, \
     count(DISTINCT machine_id) AS machine_count";

/// Le logiciel `$2` (motif exact), en version `$3`, ou sans version si `$4`.
const SELECTED: &str = "lower(s.name) LIKE lower($2) ESCAPE '\\' \
     AND ($3::text IS NULL OR s.version = $3) \
     AND (NOT $4 OR coalesce(s.version, '') = '')";

impl Database {
    /// Logiciels du parc, les plus répandus d'abord ; `search` : fragment du nom.
    pub async fn software_catalog(
        &self,
        scope: &OrgScope,
        search: Option<&str>,
        page: PageRequest,
    ) -> Result<Counted<CatalogSoftware>> {
        let pattern = search.map(like_pattern);
        // `$2` : fragment du nom, déjà en minuscules.
        let matched = "installed WHERE ($2::text IS NULL OR key LIKE $2 ESCAPE '\\')";
        let rows: Vec<CatalogSoftware> = sqlx::query_as(&format!(
            "WITH {FLEET_CTE}, {INSTALLED_CTE} SELECT {SUMMARY_COLUMNS} FROM {matched} \
             GROUP BY key ORDER BY machine_count DESC, key LIMIT $3 OFFSET $4"
        ))
        .bind(scope.org_id().as_str())
        .bind(&pattern)
        .bind(page.sql_limit())
        .bind(page.sql_offset())
        .fetch_all(self.pool())
        .await?;
        let total: i64 = sqlx::query_scalar(&format!(
            "WITH {FLEET_CTE}, {INSTALLED_CTE} SELECT count(DISTINCT key) FROM {matched}"
        ))
        .bind(scope.org_id().as_str())
        .bind(&pattern)
        .fetch_one(self.pool())
        .await?;
        Ok(Counted {
            page: page.into_page(rows),
            total: u64::try_from(total).unwrap_or(0),
        })
    }

    /// Nom, éditeur et comptes du logiciel `name` (nom exact, sans distinction de casse).
    pub async fn software_summary(
        &self,
        scope: &OrgScope,
        name: &str,
    ) -> Result<Option<CatalogSoftware>> {
        Ok(sqlx::query_as(&format!(
            "WITH {FLEET_CTE}, {INSTALLED_CTE} SELECT {SUMMARY_COLUMNS} FROM installed \
             WHERE key LIKE lower($2) ESCAPE '\\' GROUP BY key"
        ))
        .bind(scope.org_id().as_str())
        .bind(like_escape(name))
        .fetch_optional(self.pool())
        .await?)
    }

    /// Versions du logiciel `name`, les plus répandues d'abord.
    pub async fn software_versions(
        &self,
        scope: &OrgScope,
        name: &str,
        page: PageRequest,
    ) -> Result<Counted<SoftwareVersion>> {
        let from = "installed WHERE key LIKE lower($2) ESCAPE '\\'";
        let rows: Vec<SoftwareVersion> = sqlx::query_as(&format!(
            "WITH {FLEET_CTE}, {INSTALLED_CTE} \
             SELECT version, count(DISTINCT machine_id) AS machine_count FROM {from} \
             GROUP BY version ORDER BY machine_count DESC, version NULLS LAST LIMIT $3 OFFSET $4"
        ))
        .bind(scope.org_id().as_str())
        .bind(like_escape(name))
        .bind(page.sql_limit())
        .bind(page.sql_offset())
        .fetch_all(self.pool())
        .await?;
        let total: i64 = sqlx::query_scalar(&format!(
            "WITH {FLEET_CTE}, {INSTALLED_CTE} \
             SELECT count(DISTINCT coalesce(version, '')) FROM {from}"
        ))
        .bind(scope.org_id().as_str())
        .bind(like_escape(name))
        .fetch_one(self.pool())
        .await?;
        Ok(Counted {
            page: page.into_page(rows),
            total: u64::try_from(total).unwrap_or(0),
        })
    }

    /// Machines qui ont le logiciel `name` (dans la version demandée), une ligne par machine, avec
    /// les versions retenues.
    pub async fn software_machines(
        &self,
        scope: &OrgScope,
        name: &str,
        version: &VersionFilter,
        page: PageRequest,
    ) -> Result<Counted<SoftwareMachine>> {
        let from = format!(
            "FROM fleet f JOIN rmm.machine_software s ON s.machine_id = f.id \
             AND s.organization_id = $1 AND {SELECTED}"
        );
        let rows: Vec<MachineRow> = sqlx::query_as(&format!(
            "WITH {FLEET_CTE} SELECT f.id AS machine_id, f.hostname, f.group_id, f.inventory_at, \
             array_agg(DISTINCT nullif(s.version, '')) AS versions {from} \
             GROUP BY f.id, f.hostname, f.group_id, f.inventory_at \
             ORDER BY lower(f.hostname), f.id LIMIT $5 OFFSET $6"
        ))
        .bind(scope.org_id().as_str())
        .bind(like_escape(name))
        .bind(version.exact())
        .bind(version.missing())
        .bind(page.sql_limit())
        .bind(page.sql_offset())
        .fetch_all(self.pool())
        .await?;
        let total: i64 = sqlx::query_scalar(&format!(
            "WITH {FLEET_CTE} SELECT count(DISTINCT f.id) {from}"
        ))
        .bind(scope.org_id().as_str())
        .bind(like_escape(name))
        .bind(version.exact())
        .bind(version.missing())
        .fetch_one(self.pool())
        .await?;
        Ok(Counted {
            page: page.into_page(rows.into_iter().map(SoftwareMachine::from).collect()),
            total: u64::try_from(total).unwrap_or(0),
        })
    }

    /// Fraîcheur des inventaires du parc.
    pub async fn inventory_coverage(
        &self,
        scope: &OrgScope,
        now: OffsetDateTime,
    ) -> Result<InventoryCoverage> {
        let (machines, never, stale): (i64, i64, i64) = sqlx::query_as(&format!(
            "WITH {FLEET_CTE} SELECT count(*), \
             count(*) FILTER (WHERE inventory_at IS NULL), \
             count(*) FILTER (WHERE inventory_at < $2) FROM fleet"
        ))
        .bind(scope.org_id().as_str())
        .bind(now - INVENTORY_STALE_AFTER)
        .fetch_one(self.pool())
        .await?;
        let count = |n: i64| u64::try_from(n).unwrap_or(0);
        Ok(InventoryCoverage {
            machines: count(machines),
            never: count(never),
            stale: count(stale),
        })
    }

    /// Machines sans inventaire récent : jamais inventoriées d'abord, puis les plus anciennes.
    pub async fn outdated_inventory_machines(
        &self,
        scope: &OrgScope,
        page: PageRequest,
        now: OffsetDateTime,
    ) -> Result<Counted<SoftwareMachine>> {
        let rows = self
            .outdated_rows(scope, page.sql_limit(), page.sql_offset(), now)
            .await?;
        let coverage = self.inventory_coverage(scope, now).await?;
        Ok(Counted {
            page: page.into_page(rows),
            total: coverage.never + coverage.stale,
        })
    }

    async fn outdated_rows(
        &self,
        scope: &OrgScope,
        limit: i64,
        offset: i64,
        now: OffsetDateTime,
    ) -> Result<Vec<SoftwareMachine>> {
        let rows: Vec<MachineRow> = sqlx::query_as(&format!(
            "WITH {FLEET_CTE} SELECT id AS machine_id, hostname, group_id, inventory_at, \
             ARRAY[]::text[] AS versions FROM fleet \
             WHERE inventory_at IS NULL OR inventory_at < $2 \
             ORDER BY inventory_at NULLS FIRST, lower(hostname), id LIMIT $3 OFFSET $4"
        ))
        .bind(scope.org_id().as_str())
        .bind(now - INVENTORY_STALE_AFTER)
        .bind(limit)
        .bind(offset)
        .fetch_all(self.pool())
        .await?;
        Ok(rows.into_iter().map(SoftwareMachine::from).collect())
    }

    /// Export des machines sans inventaire récent, borné à [`MAX_FLEET_EXPORT_ROWS`].
    pub async fn export_outdated_inventory_machines(
        &self,
        scope: &OrgScope,
        now: OffsetDateTime,
    ) -> Result<Vec<SoftwareMachine>> {
        bounded(self.outdated_rows(scope, export_limit(), 0, now).await?)
    }

    /// Export de la vue filtrée (un logiciel et une version, ou le catalogue filtré par `search`) :
    /// une ligne par logiciel, version et machine, bornée à [`MAX_FLEET_EXPORT_ROWS`].
    pub async fn export_fleet_software(
        &self,
        scope: &OrgScope,
        search: Option<&str>,
        name: Option<&str>,
        version: &VersionFilter,
    ) -> Result<Vec<SoftwareExportRow>> {
        #[derive(sqlx::FromRow)]
        struct ExportRow {
            name: String,
            publisher: Option<String>,
            machine_id: Uuid,
            hostname: String,
            group_id: Uuid,
            inventory_at: Option<OffsetDateTime>,
            version: Option<String>,
        }
        let rows: Vec<ExportRow> = sqlx::query_as(&format!(
            "WITH {FLEET_CTE} SELECT min(s.name) AS name, \
             max(nullif(btrim(s.publisher), '')) AS publisher, nullif(s.version, '') AS version, \
             f.id AS machine_id, f.hostname, f.group_id, f.inventory_at \
             FROM fleet f JOIN rmm.machine_software s ON s.machine_id = f.id \
             AND s.organization_id = $1 \
             WHERE ($2::text IS NULL OR lower(s.name) LIKE lower($2) ESCAPE '\\') \
             AND ($3::text IS NULL OR s.version = $3) \
             AND (NOT $4 OR coalesce(s.version, '') = '') \
             AND ($5::text IS NULL OR lower(s.name) LIKE $5 ESCAPE '\\') \
             GROUP BY lower(s.name), nullif(s.version, ''), f.id, f.hostname, f.group_id, \
               f.inventory_at \
             ORDER BY lower(s.name), nullif(s.version, '') NULLS LAST, lower(f.hostname), f.id \
             LIMIT $6"
        ))
        .bind(scope.org_id().as_str())
        .bind(name.map(like_escape))
        .bind(version.exact())
        .bind(version.missing())
        .bind(search.map(like_pattern))
        .bind(export_limit())
        .fetch_all(self.pool())
        .await?;
        bounded(
            rows.into_iter()
                .map(|r| SoftwareExportRow {
                    name: r.name,
                    publisher: r.publisher,
                    version: r.version.clone(),
                    machine: SoftwareMachine {
                        machine_id: MachineId(r.machine_id),
                        hostname: r.hostname,
                        group_id: GroupId(r.group_id),
                        inventory_at: r.inventory_at,
                        versions: vec![r.version],
                    },
                })
                .collect(),
        )
    }
}

/// Une ligne de plus que la borne : elle signale le dépassement.
fn export_limit() -> i64 {
    i64::try_from(MAX_FLEET_EXPORT_ROWS + 1).unwrap_or(i64::MAX)
}

fn bounded<T>(rows: Vec<T>) -> Result<Vec<T>> {
    if rows.len() > MAX_FLEET_EXPORT_ROWS {
        return Err(Error::Invalid(format!(
            "export limité à {MAX_FLEET_EXPORT_ROWS} lignes : affinez la recherche"
        )));
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn un_export_au_dela_de_la_borne_est_refuse_et_non_tronque() {
        assert!(bounded(vec![(); MAX_FLEET_EXPORT_ROWS]).is_ok());
        assert!(matches!(
            bounded(vec![(); MAX_FLEET_EXPORT_ROWS + 1]),
            Err(Error::Invalid(_))
        ));
    }
}
