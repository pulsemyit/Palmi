//! Machines du parc. Une machine appartient à une et une seule organisation (C4) ; en changer est
//! une opération explicite et auditée ([`Database::transfer_machine`]).

use rmm_protocol::handshake::{AgentCapability, Arch, OsFamily};
use rmm_protocol::ids::AgentId;
use serde_json::json;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::audit::AuditEvent;
use crate::db::Database;
use crate::error::{Error, Result, unexpected};
use crate::ids::{GroupId, MachineId};
use crate::page::{Page, PageRequest};
use crate::repo::{
    agent_key, agent_updates, annotations, deployments, help_requests, os_family_str, parse_arch,
    parse_os_family,
};
use crate::scope::{OrgId, OrgScope};

/// État de connexion de l'agent, tel que le voit la passerelle.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MachineStatus {
    Online,
    Offline,
}

impl MachineStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Online => "online",
            Self::Offline => "offline",
        }
    }

    fn parse(value: &str) -> Result<Self> {
        match value {
            "online" => Ok(Self::Online),
            "offline" => Ok(Self::Offline),
            other => Err(unexpected("machines.status", other)),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Machine {
    pub id: MachineId,
    pub agent_id: AgentId,
    pub public_key: [u8; 32],
    pub group_id: GroupId,
    pub hostname: String,
    pub domain: Option<String>,
    pub os_family: Option<OsFamily>,
    pub os_name: Option<String>,
    pub os_version: Option<String>,
    pub os_build: Option<String>,
    pub arch: Option<Arch>,
    pub agent_version: String,
    pub status: MachineStatus,
    pub last_seen_at: Option<OffsetDateTime>,
    pub enrolled_at: OffsetDateTime,
    pub disabled_at: Option<OffsetDateTime>,
    pub inventory_at: Option<OffsetDateTime>,
    /// Fonctions annoncées par l'agent à sa dernière connexion ; `None` : inconnues (pas de
    /// connexion depuis que le serveur les retient).
    pub capabilities: Option<Vec<AgentCapability>>,
    /// Utilisateurs connectés au poste, d'après le dernier inventaire.
    pub logged_on_users: Vec<String>,
    /// Adresses des interfaces du poste, d'après le dernier inventaire.
    pub ip_addresses: Vec<String>,
}

#[derive(sqlx::FromRow)]
pub(crate) struct MachineRow {
    id: Uuid,
    public_key: Vec<u8>,
    /// NULL seulement pour une machine retirée du parc, que [`Machine`] ne représente jamais.
    group_id: Option<Uuid>,
    hostname: String,
    domain: Option<String>,
    os_family: Option<String>,
    os_name: Option<String>,
    os_version: Option<String>,
    os_build: Option<String>,
    arch: Option<String>,
    agent_version: String,
    status: String,
    last_seen_at: Option<OffsetDateTime>,
    enrolled_at: OffsetDateTime,
    disabled_at: Option<OffsetDateTime>,
    inventory_at: Option<OffsetDateTime>,
    capabilities: Option<Vec<String>>,
    logged_on_users: Vec<String>,
    ip_addresses: Vec<String>,
}

impl TryFrom<MachineRow> for Machine {
    type Error = Error;

    fn try_from(row: MachineRow) -> Result<Self> {
        let public_key: [u8; 32] = row
            .public_key
            .as_slice()
            .try_into()
            .map_err(|_| unexpected("machines.public_key", "longueur ≠ 32"))?;
        let group_id = row
            .group_id
            .ok_or_else(|| unexpected("machines.group_id", "NULL"))?;
        Ok(Self {
            id: MachineId(row.id),
            agent_id: AgentId::from_public_key(&public_key),
            public_key,
            group_id: GroupId(group_id),
            hostname: row.hostname,
            domain: row.domain,
            os_family: row.os_family.as_deref().map(parse_os_family).transpose()?,
            os_name: row.os_name,
            os_version: row.os_version,
            os_build: row.os_build,
            arch: row.arch.as_deref().map(parse_arch).transpose()?,
            agent_version: row.agent_version,
            status: MachineStatus::parse(&row.status)?,
            last_seen_at: row.last_seen_at,
            enrolled_at: row.enrolled_at,
            disabled_at: row.disabled_at,
            inventory_at: row.inventory_at,
            // Un nom inconnu (agent plus récent que le serveur) est ignoré, pas une erreur.
            capabilities: row.capabilities.map(|names| {
                names
                    .into_iter()
                    .filter_map(|name| serde_json::from_value(serde_json::Value::String(name)).ok())
                    .collect()
            }),
            logged_on_users: row.logged_on_users,
            ip_addresses: row.ip_addresses,
        })
    }
}

/// Nom stable d'une fonction de l'agent, tel que l'agent l'annonce (`desktop`, `files`…).
pub(crate) fn capability_name(capability: AgentCapability) -> Option<String> {
    match serde_json::to_value(capability) {
        Ok(serde_json::Value::String(name)) => Some(name),
        _ => None,
    }
}

pub(crate) const MACHINE_COLUMNS: &str = "id, public_key, group_id, hostname, domain, os_family, \
     os_name, os_version, os_build, arch, agent_version, status, last_seen_at, enrolled_at, \
     disabled_at, inventory_at, capabilities, logged_on_users, ip_addresses";

/// Filtres de la liste des machines (P4). Tous facultatifs, combinés par « et ».
#[derive(Debug, Clone, Default)]
pub struct MachineFilter {
    /// Fragment du nom d'hôte, sans distinction de casse.
    pub hostname_contains: Option<String>,
    pub group_id: Option<GroupId>,
    pub status: Option<MachineStatus>,
    pub os_family: Option<OsFamily>,
    /// Version exacte de l'agent.
    pub agent_version: Option<String>,
    /// Inclure les machines désactivées (exclues par défaut).
    pub include_disabled: bool,
    /// Seulement les machines dont l'utilisateur a une demande d'aide ouverte (lot 13).
    pub help_requested: bool,
    /// Seulement les machines hors ligne pas vues depuis ce nombre de jours, ou jamais vues (#452).
    pub not_seen_days: Option<u16>,
    /// Seulement les machines dont un volume retenu ([`USABLE_VOLUMES_SQL`]) a strictement moins que
    /// ce pourcentage de place libre (#452).
    pub disk_free_below: Option<u8>,
    /// Seulement les machines sans inventaire, ou dont le dernier a plus de
    /// [`STALE_INVENTORY_DAYS`] jours (#452).
    pub stale_inventory: bool,
    /// Seulement les machines qui portent cette étiquette, sans distinction de casse (#458).
    pub tag: Option<String>,
    /// Seulement ces machines : une classe de [`Database::machines_without_software`] (#524).
    pub only: Option<Vec<MachineId>>,
}

/// Âge au-delà duquel un inventaire est « ancien » (#452). L'agent l'envoie à chaque connexion et
/// après chaque installation, sans période : un mois sans nouvel inventaire mérite une vérification.
pub const STALE_INVENTORY_DAYS: i32 = 30;

/// Volumes exploitables de l'instantané de `machine_inventories i` (#452), une ligne `(mount_point, total, free)` par
/// volume. Une donnée absente ou incohérente (liste qui n'en est pas une, taille nulle ou non
/// numérique, plus de place libre que de place) écarte le volume, jamais la requête. Sont écartés
/// aussi ceux qui ne sont pas le disque du poste : partages réseau, systèmes de fichiers en lecture
/// seule par nature, volumes amovibles ou externes reconnus à leur point de montage (`/Volumes/`,
/// `/media/`, `/run/media/`). Windows et Android ne remontent que leur stockage fixe. L'agent ne dit
/// pas si un volume est monté en lecture seule.
pub(crate) const USABLE_VOLUMES_SQL: &str = "SELECT v.mount_point, v.total, v.free FROM (SELECT d->>'mount_point' AS mount_point, \
           lower(coalesce(d->>'file_system', '')) AS file_system, \
           CASE WHEN jsonb_typeof(d->'total_bytes') = 'number' \
                THEN (d->>'total_bytes')::numeric END AS total, \
           CASE WHEN jsonb_typeof(d->'free_bytes') = 'number' \
                THEN (d->>'free_bytes')::numeric END AS free \
         FROM jsonb_array_elements(CASE WHEN jsonb_typeof(i.snapshot->'disks') = 'array' \
              THEN i.snapshot->'disks' ELSE '[]'::jsonb END) AS d) v \
         WHERE v.mount_point IS NOT NULL AND v.total > 0 AND v.free >= 0 AND v.free <= v.total \
           AND v.file_system NOT IN ('nfs', 'nfs4', 'cifs', 'smb3', 'ceph', 'glusterfs', \
               'iso9660', 'udf', 'squashfs', 'cdfs') \
           AND v.mount_point !~ '^/(Volumes|media|run/media)/'";

/// Conditions SQL de [`MachineFilter`], paramètres `$2` à `$13` (`$1` : l'organisation), liés par
/// `bind_filter!`. Les machines retirées du parc n'y figurent jamais.
fn machine_filter_sql() -> String {
    format!(
        "deleted_at IS NULL \
         AND ($2::uuid IS NULL OR group_id = $2) \
         AND ($3::text IS NULL OR status = $3) \
         AND ($4::text IS NULL OR os_family = $4) \
         AND ($5::text IS NULL OR lower(hostname) LIKE $5 ESCAPE '\\') \
         AND ($6 OR disabled_at IS NULL) \
         AND ($7::text IS NULL OR agent_version = $7) \
         AND (NOT $8 OR EXISTS (SELECT 1 FROM rmm.machine_help_requests h \
              WHERE h.organization_id = $1 AND h.machine_id = machines.id AND h.closed_at IS NULL)) \
         AND ($9::int IS NULL OR (status = 'offline' \
              AND (last_seen_at IS NULL OR last_seen_at < now() - make_interval(days => $9)))) \
         AND ($10::int IS NULL OR EXISTS (SELECT 1 FROM rmm.machine_inventories i \
              WHERE i.organization_id = $1 AND i.machine_id = machines.id \
                AND EXISTS (SELECT 1 FROM ({volumes}) u WHERE u.free * 100 < u.total * $10))) \
         AND (NOT $11 OR inventory_at IS NULL \
              OR inventory_at < now() - make_interval(days => {STALE_INVENTORY_DAYS})) \
         AND ($12::text IS NULL OR EXISTS (SELECT 1 FROM rmm.machine_tags g \
              WHERE g.organization_id = $1 AND g.machine_id = machines.id AND g.tag_key = $12)) \
         AND ($13::uuid[] IS NULL OR id = ANY($13))",
        volumes = USABLE_VOLUMES_SQL
    )
}

/// Lie `$1` à `$13` de [`machine_filter_sql`], pour la liste comme pour le compte.
macro_rules! bind_filter {
    ($query:expr, $scope:expr, $filter:expr) => {
        $query
            .bind($scope.org_id().as_str())
            .bind($filter.group_id.map(|g| g.0))
            .bind($filter.status.map(MachineStatus::as_str))
            .bind($filter.os_family.map(os_family_str))
            .bind($filter.hostname_contains.as_deref().map(like_pattern))
            .bind($filter.include_disabled)
            .bind($filter.agent_version.as_deref())
            .bind($filter.help_requested)
            .bind($filter.not_seen_days.map(i32::from))
            .bind($filter.disk_free_below.map(i32::from))
            .bind($filter.stale_inventory)
            .bind($filter.tag.as_deref().map(annotations::tag_key))
            .bind(
                $filter
                    .only
                    .as_ref()
                    .map(|ids| ids.iter().map(|id| id.0).collect::<Vec<Uuid>>()),
            )
    };
}

/// Échappe `%`, `_` et `\` pour un motif `LIKE … ESCAPE '\'`.
pub(crate) fn like_escape(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len());
    for c in text.chars() {
        if matches!(c, '%' | '_' | '\\') {
            escaped.push('\\');
        }
        escaped.push(c);
    }
    escaped
}

/// Motif « contient », sans distinction de casse, pour `lower(col) LIKE … ESCAPE '\'`.
pub(crate) fn like_pattern(fragment: &str) -> String {
    format!("%{}%", like_escape(&fragment.to_lowercase()))
}

impl Database {
    pub async fn get_machine(&self, scope: &OrgScope, id: MachineId) -> Result<Machine> {
        let row: MachineRow = sqlx::query_as(&format!(
            "SELECT {MACHINE_COLUMNS} FROM rmm.machines WHERE organization_id = $1 AND id = $2 \
             AND deleted_at IS NULL"
        ))
        .bind(scope.org_id().as_str())
        .bind(id.0)
        .fetch_optional(self.pool())
        .await?
        .ok_or(Error::NotFound)?;
        row.try_into()
    }

    /// Liste filtrée et paginée, triée par nom d'hôte.
    pub async fn list_machines(
        &self,
        scope: &OrgScope,
        filter: &MachineFilter,
        page: PageRequest,
    ) -> Result<Page<Machine>> {
        let sql = format!(
            "SELECT {MACHINE_COLUMNS} FROM rmm.machines WHERE organization_id = $1 \
             AND {} ORDER BY lower(hostname), id LIMIT $14 OFFSET $15",
            machine_filter_sql()
        );
        let rows: Vec<MachineRow> = bind_filter!(sqlx::query_as(&sql), scope, filter)
            .bind(page.sql_limit())
            .bind(page.sql_offset())
            .fetch_all(self.pool())
            .await?;
        let machines = rows
            .into_iter()
            .map(Machine::try_from)
            .collect::<Result<Vec<_>>>()?;
        Ok(page.into_page(machines))
    }

    /// Nombre de machines qui répondent au filtre (pagination de la console).
    pub async fn count_machines(&self, scope: &OrgScope, filter: &MachineFilter) -> Result<u64> {
        let sql = format!(
            "SELECT count(*) FROM rmm.machines WHERE organization_id = $1 AND {}",
            machine_filter_sql()
        );
        let count: i64 = bind_filter!(sqlx::query_scalar(&sql), scope, filter)
            .fetch_one(self.pool())
            .await?;
        Ok(u64::try_from(count).unwrap_or(0))
    }

    /// État de connexion vu par la passerelle (fréquent, non audité). Un agent ne met à jour que sa
    /// propre machine.
    pub async fn set_machine_status(
        &self,
        scope: &OrgScope,
        id: MachineId,
        status: MachineStatus,
        agent_version: Option<&str>,
    ) -> Result<()> {
        let done = sqlx::query(
            "UPDATE rmm.machines SET status = $3, last_seen_at = now(), \
             agent_version = coalesce($4, agent_version) \
             WHERE organization_id = $1 AND id = $2 AND deleted_at IS NULL \
             AND ($5::bytea IS NULL OR agent_id = $5)",
        )
        .bind(scope.org_id().as_str())
        .bind(id.0)
        .bind(status.as_str())
        .bind(agent_version)
        .bind(agent_key(scope))
        .execute(self.pool())
        .await?;
        if done.rows_affected() == 0 {
            return Err(Error::NotFound);
        }
        Ok(())
    }

    /// « Hors ligne » que la passerelle n'a pas pu enregistrer à la fin de la session, refait plus
    /// tard : `last_seen_at` n'est pas touché, l'appareil n'a pas été vu depuis. Rend `false` s'il
    /// n'y avait rien à changer (déjà hors ligne, retirée du parc, réenrôlée, autre organisation).
    /// Un agent ne met à jour que sa propre machine.
    pub async fn set_machine_offline_late(&self, scope: &OrgScope, id: MachineId) -> Result<bool> {
        let done = sqlx::query(
            "UPDATE rmm.machines SET status = 'offline' \
             WHERE organization_id = $1 AND id = $2 AND deleted_at IS NULL AND status = 'online' \
             AND ($3::bytea IS NULL OR agent_id = $3)",
        )
        .bind(scope.org_id().as_str())
        .bind(id.0)
        .bind(agent_key(scope))
        .execute(self.pool())
        .await?;
        Ok(done.rows_affected() > 0)
    }

    /// Connexion de l'agent établie (passerelle) : en ligne, version et fonctions annoncées. Un
    /// agent ne met à jour que sa propre machine.
    pub async fn set_machine_connected(
        &self,
        scope: &OrgScope,
        id: MachineId,
        agent_version: &str,
        capabilities: &[AgentCapability],
    ) -> Result<()> {
        let names: Vec<String> = capabilities
            .iter()
            .filter_map(|capability| capability_name(*capability))
            .collect();
        let done = sqlx::query(
            "UPDATE rmm.machines SET status = 'online', last_seen_at = now(), agent_version = $3, \
             capabilities = $4 \
             WHERE organization_id = $1 AND id = $2 AND deleted_at IS NULL \
             AND ($5::bytea IS NULL OR agent_id = $5)",
        )
        .bind(scope.org_id().as_str())
        .bind(id.0)
        .bind(agent_version)
        .bind(&names)
        .bind(agent_key(scope))
        .execute(self.pool())
        .await?;
        if done.rows_affected() == 0 {
            return Err(Error::NotFound);
        }
        Ok(())
    }

    /// Marque hors ligne, toutes organisations confondues, les machines encore marquées en ligne.
    /// Maintenance système de la passerelle **à son démarrage** : après un arrêt brutal, la base
    /// garde l'état d'avant ; les agents repassent en ligne en se reconnectant. Ne rend aucune
    /// donnée. Rend le nombre de machines corrigées.
    pub async fn mark_all_machines_offline(&self) -> Result<u64> {
        let done =
            sqlx::query("UPDATE rmm.machines SET status = 'offline' WHERE status = 'online'")
                .execute(self.pool())
                .await?;
        Ok(done.rows_affected())
    }

    /// Range la machine dans un autre groupe de la même organisation.
    pub async fn move_machine_to_group(
        &self,
        scope: &OrgScope,
        id: MachineId,
        group: GroupId,
    ) -> Result<()> {
        let mut tx = self.begin_write(scope).await?;
        let done = sqlx::query(
            "UPDATE rmm.machines SET group_id = $3 WHERE organization_id = $1 AND id = $2 \
             AND deleted_at IS NULL AND EXISTS (SELECT 1 FROM rmm.machine_groups g \
                         WHERE g.organization_id = $1 AND g.id = $3)",
        )
        .bind(scope.org_id().as_str())
        .bind(id.0)
        .bind(group.0)
        .execute(tx.conn())
        .await?;
        if done.rows_affected() == 0 {
            return Err(Error::NotFound);
        }
        tx.commit(
            AuditEvent::new("machine.move_group")
                .target("machine", id)
                .details(json!({ "group_id": group })),
        )
        .await
    }

    /// Désactive (l'agent est refusé à sa prochaine connexion) ou réactive une machine.
    pub async fn set_machine_disabled(
        &self,
        scope: &OrgScope,
        id: MachineId,
        disabled: bool,
    ) -> Result<()> {
        let mut tx = self.begin_write(scope).await?;
        let done = sqlx::query(
            "UPDATE rmm.machines SET disabled_at = CASE WHEN $3 THEN coalesce(disabled_at, now()) \
             ELSE NULL END WHERE organization_id = $1 AND id = $2 AND deleted_at IS NULL",
        )
        .bind(scope.org_id().as_str())
        .bind(id.0)
        .bind(disabled)
        .execute(tx.conn())
        .await?;
        if done.rows_affected() == 0 {
            return Err(Error::NotFound);
        }
        let action = if disabled {
            "machine.disable"
        } else {
            "machine.enable"
        };
        tx.commit(AuditEvent::new(action).target("machine", id))
            .await
    }

    /// Retire la machine du parc (suppression logique, ADR 0012). Dans la même transaction :
    /// - la machine est marquée `deleted_at` : elle quitte listes, recherches, compteurs et cibles,
    ///   et la passerelle traite son agent comme inconnu ;
    /// - son inventaire détaillé (instantané, logiciels, correctifs en attente, utilisateurs
    ///   connectés, adresses) est purgé : c'est un état courant, pas un historique ;
    /// - ses étiquettes et sa note sont effacées (#458) ;
    /// - ce qui était encore en cours pour elle est clos `cancelled` (résultats d'exécution,
    ///   cibles de déploiement et de campagne), pour que ces ordres arrivent à leur terme.
    ///
    /// Restent consultables : résultats d'exécution, états dans les déploiements et campagnes
    /// passés, journal d'audit, avec le nom d'hôte de la machine.
    pub async fn delete_machine(&self, scope: &OrgScope, id: MachineId) -> Result<()> {
        let org = scope.org_id().as_str();
        let mut tx = self.begin_write(scope).await?;
        let done = sqlx::query(
            "UPDATE rmm.machines SET deleted_at = now(), status = 'offline', capabilities = NULL, \
             logged_on_users = '{}', ip_addresses = '{}', inventory_at = NULL, \
             updates_scanned_at = NULL, updates_scan_requested_at = NULL, \
             updates_scan_request_id = NULL, updates_scan_failed_at = NULL, \
             updates_scan_error = NULL \
             WHERE organization_id = $1 AND id = $2 AND deleted_at IS NULL",
        )
        .bind(org)
        .bind(id.0)
        .execute(tx.conn())
        .await?;
        if done.rows_affected() == 0 {
            return Err(Error::NotFound);
        }
        for table in [
            "machine_inventories",
            "machine_software",
            "machine_pending_updates",
        ] {
            // `table` : liste fixe ci-dessus, jamais une donnée reçue.
            sqlx::query(&format!(
                "DELETE FROM rmm.{table} WHERE organization_id = $1 AND machine_id = $2"
            ))
            .bind(org)
            .bind(id.0)
            .execute(tx.conn())
            .await?;
        }
        annotations::forget_annotations(tx.conn(), scope.org_id(), id).await?;
        help_requests::close_open_for_removed_machine(tx.conn(), org, id).await?;
        let closed = close_work_of_departing_machine(
            tx.conn(),
            scope.org_id(),
            id,
            deployments::MACHINE_DELETED_REASON,
        )
        .await?;
        tx.commit(
            AuditEvent::new("machine.delete")
                .target("machine", id)
                .details(closed.to_json()),
        )
        .await
    }

    /// Change la machine d'organisation (C4) : opération explicite, qui exige une portée dans
    /// **chacune** des deux organisations, et qui est auditée dans les deux, dans la même transaction.
    ///
    /// L'inventaire suit la machine ; les résultats d'exécutions passées restent à l'organisation
    /// d'origine (c'est son historique, ADR 0004). Le travail encore attendu de la machine dans
    /// l'organisation d'origine (exécutions, cibles de déploiement et de campagne en attente ou en
    /// cours) est clos `cancelled` dans la même transaction : aucune cible non terminale ne désigne
    /// une machine d'une autre organisation. Étiquettes et note ne suivent pas : elles sont effacées
    /// (#458). La couche API vérifie le droit de gérer les machines
    /// dans les deux organisations avant d'appeler.
    pub async fn transfer_machine(
        &self,
        from: &OrgScope,
        to: &OrgScope,
        id: MachineId,
        target_group: GroupId,
    ) -> Result<()> {
        if from.org_id() == to.org_id() {
            return Err(Error::Invalid(
                "changement d'organisation vers la même organisation".into(),
            ));
        }
        let mut tx = self.begin_write(from).await?;
        // Une organisation résiliée ne reçoit plus de machine : ses données du parc vont être
        // supprimées à l'échéance (issue #302).
        let closed: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM rmm.organization_contracts WHERE organization_id = $1)",
        )
        .bind(to.org_id().as_str())
        .fetch_one(tx.conn())
        .await?;
        if closed {
            return Err(Error::Conflict(
                "l'organisation cible est résiliée : elle ne reçoit plus de machine",
            ));
        }
        let done = sqlx::query(
            "UPDATE rmm.machines SET organization_id = $3, group_id = $4 \
             WHERE organization_id = $1 AND id = $2 AND deleted_at IS NULL \
             AND EXISTS (SELECT 1 FROM rmm.machine_groups g \
                         WHERE g.organization_id = $3 AND g.id = $4)",
        )
        .bind(from.org_id().as_str())
        .bind(id.0)
        .bind(to.org_id().as_str())
        .bind(target_group.0)
        .execute(tx.conn())
        .await?;
        if done.rows_affected() == 0 {
            return Err(Error::NotFound);
        }
        // Écrites par l'ancienne organisation, pour elle seule. Dans la nouvelle, il peut en rester
        // d'un passage précédent si la version d'avant 0039 a fait le transfert.
        for org in [from.org_id(), to.org_id()] {
            annotations::forget_annotations(tx.conn(), org, id).await?;
        }
        // La demande d'aide ouverte reste à l'organisation d'origine, close : la nouvelle ne voit
        // pas ce que l'utilisateur avait écrit à l'ancienne.
        help_requests::close_open_for_removed_machine(tx.conn(), from.org_id().as_str(), id)
            .await?;
        let closed = close_work_of_departing_machine(
            tx.conn(),
            from.org_id(),
            id,
            deployments::MACHINE_TRANSFERRED_REASON,
        )
        .await?;
        let details = json!({
            "from_organization": from.org_id().as_str(),
            "to_organization": to.org_id().as_str(),
            "target_group": target_group,
        });
        tx.audit_also(
            to,
            &AuditEvent::new("machine.transfer_in")
                .target("machine", id)
                .details(details),
        )
        .await?;
        // Ce que l'organisation d'origine a clos n'est écrit que dans son propre journal.
        tx.commit(
            AuditEvent::new("machine.transfer_out")
                .target("machine", id)
                .details(json!({
                    "from_organization": from.org_id().as_str(),
                    "to_organization": to.org_id().as_str(),
                    "target_group": target_group,
                    "cancelled_command_results": closed.commands,
                    "cancelled_deployment_targets": closed.deployments,
                    "cancelled_agent_update_targets": closed.campaigns,
                })),
        )
        .await
    }
}

/// Travail clos quand une machine quitte une organisation (retrait ou transfert).
struct ClosedWork {
    commands: u64,
    deployments: u64,
    campaigns: u64,
}

impl ClosedWork {
    fn to_json(&self) -> serde_json::Value {
        json!({
            "cancelled_command_results": self.commands,
            "cancelled_deployment_targets": self.deployments,
            "cancelled_agent_update_targets": self.campaigns,
        })
    }
}

/// Clôt `cancelled`, dans la transaction de l'appelant, tout ce que l'organisation `org` attend
/// encore de la machine qui la quitte : résultats d'exécution, cibles de déploiement et de campagne
/// en attente ou en cours. Elles restent à `org` (son historique), avec le motif `reason`.
async fn close_work_of_departing_machine(
    conn: &mut PgConnection,
    org: &OrgId,
    id: MachineId,
    reason: &str,
) -> Result<ClosedWork> {
    let now = OffsetDateTime::now_utc();
    let commands = sqlx::query(
        "UPDATE rmm.command_results SET status = 'cancelled', failure_reason = $3, \
         finished_at = $4 \
         WHERE organization_id = $1 AND machine_id = $2 \
         AND status IN ('queued', 'pending', 'running')",
    )
    .bind(org.as_str())
    .bind(id.0)
    .bind(reason)
    .bind(now)
    .execute(&mut *conn)
    .await?
    .rows_affected();
    // Ordre des verrous du module [`crate::repo`] : tous les parents (déploiements, puis
    // campagnes, par `id` croissant) avant la première cible, comme le planificateur et les
    // rapports d'agents. Un tour de plus ne sert que si une cible est apparue entre-temps (un
    // déploiement ou une campagne créé pendant le retrait) : son parent est verrouillé à son
    // tour, jamais une cible écrite sans le sien.
    let (mut deployments, mut campaigns) = (0, 0);
    loop {
        let locked_deployments = deployments::lock_deployments_of_machine(conn, org, id).await?;
        let locked_campaigns = agent_updates::lock_campaigns_of_machine(conn, org, id).await?;
        if locked_deployments.is_empty() && locked_campaigns.is_empty() {
            break;
        }
        deployments += deployments::cancel_targets_of_removed_machine(
            conn,
            org,
            id,
            &locked_deployments,
            now,
            reason,
        )
        .await?;
        campaigns += agent_updates::cancel_targets_of_removed_machine(
            conn,
            org,
            id,
            &locked_campaigns,
            now,
            reason,
        )
        .await?;
    }
    Ok(ClosedWork {
        commands,
        deployments,
        campaigns,
    })
}

#[cfg(test)]
mod tests {
    use super::like_pattern;

    #[test]
    fn le_motif_like_echappe_les_jokers() {
        assert_eq!(like_pattern("PC-Compta"), "%pc-compta%");
        assert_eq!(like_pattern("50%_\\"), "%50\\%\\_\\\\%");
    }
}
