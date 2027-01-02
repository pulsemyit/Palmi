//! Inventaire : dernier instantané complet (`jsonb`) **et** colonnes interrogeables (§4.3
//! mécanisme 12) — système sur la machine, logiciels installés dans `machine_software`.

use std::borrow::Cow;
use std::collections::HashMap;

use rmm_protocol::inventory::Inventory;
use serde_json::Value;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::db::Database;
use crate::error::{Error, Result};
use crate::ids::MachineId;
use crate::page::{Page, PageRequest};
use crate::repo::fleet_software::INVENTORY_STALE_AFTER;
use crate::repo::machines::{USABLE_VOLUMES_SQL, like_escape};
use crate::repo::{agent_key, arch_str, os_family_str};
use crate::scope::OrgScope;

/// Nombre maximal de logiciels retenus par inventaire (garde-fou contre un agent défaillant) ; au-delà,
/// les premiers par nom sont gardés ([`bounded_software`]).
pub const MAX_SOFTWARE_PER_INVENTORY: usize = 5_000;
/// Utilisateurs connectés et adresses retenus sur la machine (résumé affiché par la console).
const MAX_SUMMARY_ITEMS: usize = 32;
/// Longueur maximale d'un nom d'utilisateur retenu, en caractères.
const MAX_USER_CHARS: usize = 256;

/// Utilisateurs connectés du résumé : sans doublon, bornés en nombre et en longueur.
fn logged_on_summary(inventory: &Inventory) -> Vec<String> {
    let mut users: Vec<String> = Vec::new();
    for user in &inventory.logged_on_users {
        let user: String = user.trim().chars().take(MAX_USER_CHARS).collect();
        if !user.is_empty() && !users.contains(&user) && users.len() < MAX_SUMMARY_ITEMS {
            users.push(user);
        }
    }
    users
}

/// Adresses du résumé : hors boucle locale et adresses non spécifiées, sans doublon, bornées.
fn address_summary(inventory: &Inventory) -> Vec<String> {
    let mut addresses: Vec<String> = Vec::new();
    for address in inventory.network.iter().flat_map(|nic| &nic.addresses) {
        if address.is_loopback() || address.is_unspecified() {
            continue;
        }
        let text = address.to_string();
        if !addresses.contains(&text) && addresses.len() < MAX_SUMMARY_ITEMS {
            addresses.push(text);
        }
    }
    addresses
}

/// L'inventaire à enregistrer, et le nombre de logiciels laissés de côté. Au-delà de la borne, les
/// logiciels sont triés avant la coupe : les mêmes sont gardés quel que soit l'ordre du relevé.
fn bounded_software(inventory: &Inventory) -> (Cow<'_, Inventory>, usize) {
    let ignored = inventory
        .software
        .len()
        .saturating_sub(MAX_SOFTWARE_PER_INVENTORY);
    if ignored == 0 {
        return (Cow::Borrowed(inventory), 0);
    }
    let mut kept = inventory.clone();
    kept.software.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| a.name.cmp(&b.name))
            .then_with(|| a.version.cmp(&b.version))
            .then_with(|| a.publisher.cmp(&b.publisher))
            .then_with(|| a.install_date.cmp(&b.install_date))
    });
    kept.software.truncate(MAX_SOFTWARE_PER_INVENTORY);
    (Cow::Owned(kept), ignored)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InventorySnapshot {
    pub machine_id: MachineId,
    pub received_at: OffsetDateTime,
    pub inventory: Inventory,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SoftwareEntry {
    pub machine_id: MachineId,
    pub name: String,
    pub version: Option<String>,
    pub publisher: Option<String>,
    pub install_date: Option<String>,
}

/// Comparaison du nom dans la recherche par logiciel.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SoftwareNameMatch {
    /// Nom égal, sans distinction de casse.
    Exact,
    /// Nom qui contient le fragment, sans distinction de casse.
    Contains,
}

/// Réponse à « quels postes ont tel logiciel (en telle version) ».
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SoftwareMatch {
    pub machine_id: MachineId,
    pub hostname: String,
    pub name: String,
    pub version: Option<String>,
}

/// Les machines de l'organisation qui ne listent pas un logiciel, en deux classes (#524). Une
/// machine qui le liste n'est dans aucune, quel que soit l'âge de son inventaire.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WithoutSoftware {
    /// Sans ce logiciel : inventaire de moins de [`INVENTORY_STALE_AFTER`], avec une liste de
    /// logiciels non vide et non tronquée ([`MAX_SOFTWARE_PER_INVENTORY`]).
    pub without: Vec<MachineId>,
    /// « Inconnues » : leur inventaire ne permet pas de conclure.
    pub unknown: Vec<MachineId>,
}

/// Ce que la liste des machines et son export tirent du dernier inventaire (#452).
#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
pub struct InventorySummary {
    pub machine_id: Uuid,
    pub model: Option<String>,
    pub serial_number: Option<String>,
    /// Volume retenu le plus plein (part de place libre la plus faible) ; absent sans volume
    /// exploitable.
    pub mount_point: Option<String>,
    pub total_bytes: Option<i64>,
    pub free_bytes: Option<i64>,
}

#[derive(sqlx::FromRow)]
struct SoftwareRow {
    machine_id: Uuid,
    name: String,
    version: Option<String>,
    publisher: Option<String>,
    install_date: Option<String>,
}

#[derive(sqlx::FromRow)]
struct MatchRow {
    machine_id: Uuid,
    hostname: String,
    name: String,
    version: Option<String>,
}

impl Database {
    /// Enregistre l'inventaire remonté par l'agent : remplace l'instantané, met à jour les colonnes
    /// de la machine et la liste des logiciels, dans une transaction. Non audité (donnée remontée,
    /// pas action d'un opérateur). Un agent n'écrit que l'inventaire de sa propre machine.
    pub async fn store_inventory(
        &self,
        scope: &OrgScope,
        machine: MachineId,
        inventory: &Inventory,
    ) -> Result<()> {
        let (inventory, ignored) = bounded_software(inventory);
        let inventory = inventory.as_ref();
        let snapshot = serde_json::to_value(inventory)
            .map_err(|e| Error::Invalid(format!("inventaire non sérialisable : {e}")))?;
        let org = scope.org_id().as_str();
        let mut tx = self.pool().begin().await?;
        let done = sqlx::query(
            "UPDATE rmm.machines SET hostname = $3, domain = $4, os_family = $5, os_name = $6, \
             os_version = $7, os_build = $8, arch = $9, inventory_at = now(), \
             logged_on_users = $11, ip_addresses = $12 \
             WHERE organization_id = $1 AND id = $2 AND deleted_at IS NULL \
             AND ($10::bytea IS NULL OR agent_id = $10)",
        )
        .bind(org)
        .bind(machine.0)
        .bind(&inventory.hostname)
        .bind(inventory.domain.as_deref())
        .bind(os_family_str(inventory.os.family))
        .bind(&inventory.os.name)
        .bind(&inventory.os.version)
        .bind(&inventory.os.build)
        .bind(arch_str(inventory.os.arch))
        .bind(agent_key(scope))
        .bind(logged_on_summary(inventory))
        .bind(address_summary(inventory))
        .execute(&mut *tx)
        .await?;
        if done.rows_affected() == 0 {
            return Err(Error::NotFound);
        }
        sqlx::query(
            "INSERT INTO rmm.machine_inventories (machine_id, organization_id, collected_at, snapshot) \
             VALUES ($1, $2, $3, $4) ON CONFLICT (machine_id) DO UPDATE \
             SET collected_at = EXCLUDED.collected_at, snapshot = EXCLUDED.snapshot, \
                 received_at = now()",
        )
        .bind(machine.0)
        .bind(org)
        .bind(inventory.collected_at)
        .bind(&snapshot)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "DELETE FROM rmm.machine_software WHERE organization_id = $1 AND machine_id = $2",
        )
        .bind(org)
        .bind(machine.0)
        .execute(&mut *tx)
        .await?;
        if !inventory.software.is_empty() {
            let names: Vec<&str> = inventory.software.iter().map(|s| s.name.as_str()).collect();
            let versions: Vec<Option<&str>> = inventory
                .software
                .iter()
                .map(|s| s.version.as_deref())
                .collect();
            let publishers: Vec<Option<&str>> = inventory
                .software
                .iter()
                .map(|s| s.publisher.as_deref())
                .collect();
            let dates: Vec<Option<&str>> = inventory
                .software
                .iter()
                .map(|s| s.install_date.as_deref())
                .collect();
            sqlx::query(
                "INSERT INTO rmm.machine_software \
                 (organization_id, machine_id, name, version, publisher, install_date) \
                 SELECT $1, $2, * FROM unnest($3::text[], $4::text[], $5::text[], $6::text[])",
            )
            .bind(org)
            .bind(machine.0)
            .bind(&names)
            .bind(&versions)
            .bind(&publishers)
            .bind(&dates)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        if ignored > 0 {
            tracing::warn!(
                machine_id = %machine.0,
                ignored,
                "inventaire : logiciels au-delà de {MAX_SOFTWARE_PER_INVENTORY} non enregistrés"
            );
        }
        Ok(())
    }

    /// Classe les machines de l'organisation dont aucun logiciel n'a un nom qui contient `name`,
    /// sans distinction de casse (#524).
    ///
    /// Un seul parcours des logiciels de l'organisation : une sous-requête par machine, répétée par
    /// la page et les comptes, prenait plusieurs secondes sur un million de lignes.
    pub async fn machines_without_software(
        &self,
        scope: &OrgScope,
        name: &str,
    ) -> Result<WithoutSoftware> {
        let rows: Vec<(Uuid, bool)> = sqlx::query_as(&format!(
            "SELECT m.id, coalesce(m.inventory_at >= now() - make_interval(days => {days}) \
                    AND s.total <= {complete}, false) \
             FROM rmm.machines m \
             LEFT JOIN (SELECT machine_id, count(*) AS total, \
                    bool_or(lower(name) LIKE lower($2) ESCAPE '\\') AS listed \
                  FROM rmm.machine_software WHERE organization_id = $1 GROUP BY machine_id) s \
               ON s.machine_id = m.id \
             WHERE m.organization_id = $1 AND m.deleted_at IS NULL AND s.listed IS NOT TRUE",
            days = INVENTORY_STALE_AFTER.whole_days(),
            complete = MAX_SOFTWARE_PER_INVENTORY - 1,
        ))
        .bind(scope.org_id().as_str())
        .bind(format!("%{}%", like_escape(name)))
        .fetch_all(self.pool())
        .await?;
        let mut classes = WithoutSoftware::default();
        for (id, conclusive) in rows {
            if conclusive {
                classes.without.push(MachineId(id));
            } else {
                classes.unknown.push(MachineId(id));
            }
        }
        Ok(classes)
    }

    /// Résumé du dernier inventaire de ces machines de l'organisation. Lu champ par champ dans
    /// l'instantané : un inventaire illisible donne des champs absents, jamais une erreur.
    pub async fn inventory_summaries(
        &self,
        scope: &OrgScope,
        machines: &[MachineId],
    ) -> Result<HashMap<MachineId, InventorySummary>> {
        if machines.is_empty() {
            return Ok(HashMap::new());
        }
        let ids: Vec<Uuid> = machines.iter().map(|m| m.0).collect();
        let rows: Vec<InventorySummary> = sqlx::query_as(&format!(
            "SELECT i.machine_id, \
                    left(i.snapshot->'hardware'->>'model', 200) AS model, \
                    left(i.snapshot->'hardware'->>'serial_number', 200) AS serial_number, \
                    left(w.mount_point, 200) AS mount_point, \
                    least(w.total, 9223372036854775807)::bigint AS total_bytes, \
                    least(w.free, 9223372036854775807)::bigint AS free_bytes \
             FROM rmm.machine_inventories i \
             LEFT JOIN LATERAL (SELECT u.mount_point, u.total, u.free FROM ({volumes}) u \
                  ORDER BY u.free / u.total, u.mount_point LIMIT 1) w ON true \
             WHERE i.organization_id = $1 AND i.machine_id = ANY($2)",
            volumes = USABLE_VOLUMES_SQL
        ))
        .bind(scope.org_id().as_str())
        .bind(&ids)
        .fetch_all(self.pool())
        .await?;
        Ok(rows
            .into_iter()
            .map(|row| (MachineId(row.machine_id), row))
            .collect())
    }

    /// Dernier inventaire complet de la machine.
    pub async fn get_inventory(
        &self,
        scope: &OrgScope,
        machine: MachineId,
    ) -> Result<InventorySnapshot> {
        let (received_at, snapshot): (OffsetDateTime, Value) = sqlx::query_as(
            "SELECT received_at, snapshot FROM rmm.machine_inventories \
             WHERE organization_id = $1 AND machine_id = $2",
        )
        .bind(scope.org_id().as_str())
        .bind(machine.0)
        .fetch_optional(self.pool())
        .await?
        .ok_or(Error::NotFound)?;
        let inventory = serde_json::from_value(snapshot)
            .map_err(|e| Error::Invalid(format!("inventaire illisible en base : {e}")))?;
        Ok(InventorySnapshot {
            machine_id: machine,
            received_at,
            inventory,
        })
    }

    /// Logiciels installés sur une machine, par nom.
    pub async fn list_machine_software(
        &self,
        scope: &OrgScope,
        machine: MachineId,
        page: PageRequest,
    ) -> Result<Page<SoftwareEntry>> {
        let rows: Vec<SoftwareRow> = sqlx::query_as(
            "SELECT machine_id, name, version, publisher, install_date FROM rmm.machine_software \
             WHERE organization_id = $1 AND machine_id = $2 \
             ORDER BY lower(name), version NULLS FIRST, id LIMIT $3 OFFSET $4",
        )
        .bind(scope.org_id().as_str())
        .bind(machine.0)
        .bind(page.sql_limit())
        .bind(page.sql_offset())
        .fetch_all(self.pool())
        .await?;
        Ok(page.into_page(
            rows.into_iter()
                .map(|r| SoftwareEntry {
                    machine_id: MachineId(r.machine_id),
                    name: r.name,
                    version: r.version,
                    publisher: r.publisher,
                    install_date: r.install_date,
                })
                .collect(),
        ))
    }

    /// Postes de l'organisation qui ont le logiciel `name` (nom exact, sans distinction de casse),
    /// en version `version` si elle est donnée.
    pub async fn find_machines_with_software(
        &self,
        scope: &OrgScope,
        name: &str,
        version: Option<&str>,
        page: PageRequest,
    ) -> Result<Page<SoftwareMatch>> {
        self.search_software(scope, name, SoftwareNameMatch::Exact, version, page)
            .await
    }

    /// Machines de l'organisation qui ont un logiciel dont le nom est `name` (sans distinction de
    /// casse) ou le contient ([`SoftwareNameMatch::Contains`]), en version `version` si donnée.
    pub async fn search_software(
        &self,
        scope: &OrgScope,
        name: &str,
        name_match: SoftwareNameMatch,
        version: Option<&str>,
        page: PageRequest,
    ) -> Result<Page<SoftwareMatch>> {
        // Casse abaissée par PostgreSQL (`lower`) des deux côtés, comme avant la recherche partielle.
        let pattern = match name_match {
            SoftwareNameMatch::Exact => like_escape(name),
            SoftwareNameMatch::Contains => format!("%{}%", like_escape(name)),
        };
        let rows: Vec<MatchRow> = sqlx::query_as(
            "SELECT s.machine_id, m.hostname, s.name, s.version \
             FROM rmm.machine_software s \
             JOIN rmm.machines m ON m.organization_id = s.organization_id AND m.id = s.machine_id \
             AND m.deleted_at IS NULL \
             WHERE s.organization_id = $1 AND lower(s.name) LIKE lower($2) ESCAPE '\\' \
             AND ($3::text IS NULL OR s.version = $3) \
             ORDER BY lower(m.hostname), s.machine_id, s.id LIMIT $4 OFFSET $5",
        )
        .bind(scope.org_id().as_str())
        .bind(pattern)
        .bind(version)
        .bind(page.sql_limit())
        .bind(page.sql_offset())
        .fetch_all(self.pool())
        .await?;
        Ok(page.into_page(
            rows.into_iter()
                .map(|r| SoftwareMatch {
                    machine_id: MachineId(r.machine_id),
                    hostname: r.hostname,
                    name: r.name,
                    version: r.version,
                })
                .collect(),
        ))
    }
}
