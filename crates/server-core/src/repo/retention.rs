//! Conservation des données (issue #92, S8 ; issue #234).
//!
//! **Historique : `RMM_AUDIT_RETENTION_DAYS` (365 jours par défaut).** Journaux d'audit (organisations
//! et instance), enregistrements des sessions terminal, exécutions et déploiements **terminés**,
//! demandes d'action des agents IA closes, liens de téléchargement expirés. Toute table alimentée par
//! une action répétable a ainsi une borne dans le temps (décision du commanditaire du 2026-12-07).
//! Les exécutions et déploiements encore en cours ne sont jamais supprimés.
//!
//! **Fin de contrat : `purge_due_at` de `rmm.organization_contracts`.** Une organisation résiliée par
//! l'opérateur de l'instance (console) perd **toutes** ses données du parc à l'échéance (fin de
//! contrat + 30 jours par défaut) : [`Database::purge_ended_organization`]. Les entrées d'audit que le
//! collecteur externe n'a pas confirmées partent aussi ; leur nombre, seul, reste au journal de l'instance
//! ([`UNSENT_AUDIT_ENTRIES`], ADR 0045). La ligne de fin de contrat
//! reste (identifiants et client Stripe détaché seulement). Le schéma `auth` (organisation, membres,
//! comptes, facturation) n'est pas lisible par rmm-server (ADR 0031) : la console le traite ensuite.
//!
//! Chaque règle est écrite **une fois**, comme un prédicat SQL : la purge supprime les lignes qui le
//! vérifient, le mode test ([`PurgeMode::DryRun`]) les compte. Les deux ne peuvent pas diverger.
//!
//! Maintenance système, toutes organisations : appelée par le planificateur et par la commande
//! `rmm-server purge-retention`, jamais par une route de l'API.

use std::collections::BTreeMap;

use rmm_protocol::ids::AgentId;
use serde_json::{Value, json};
use sqlx::PgConnection;
use time::OffsetDateTime;

use crate::audit::{AuditEvent, insert_instance};
use crate::audit_export::{ORGANIZATION_PENDING, pending_sql};
use crate::db::Database;
use crate::error::Result;
use crate::scope::{Actor, OrgId};

/// Lignes supprimées par lot : une purge de rattrapage ne tient pas de verrous longtemps.
const BATCH: i64 = 1000;

/// Acteur des purges au journal de l'instance (`system:retention`).
pub const RETENTION_ACTOR: &str = "retention";

/// Bilan d'une purge de l'historique au journal de l'instance.
pub const RETENTION_PURGE_ACTION: &str = "instance.retention.purge";

/// Données du parc d'une organisation supprimées à l'échéance de sa fin de contrat.
pub const ORGANIZATION_DATA_PURGED_ACTION: &str = "organization.data_purged";

/// Détail de [`ORGANIZATION_DATA_PURGED_ACTION`] : entrées d'audit effacées sans que le collecteur externe en
/// ait confirmé la réception (ADR 0045). Absent s'il n'y en a aucune, ou si l'envoi est désactivé.
pub const UNSENT_AUDIT_ENTRIES: &str = "audit_entries_not_exported";

/// Compteur des entrées d'une organisation déjà supprimée, validées pendant cette suppression
/// ([`Database::purge_history`]).
pub const ENDED_ORGANIZATION_AUDIT_ENTRIES: &str = "ended_organization_audit_entries";

/// Purge réelle, ou mode test : ce qui serait supprimé est compté et journalisé, rien n'est supprimé.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum PurgeMode {
    #[default]
    Apply,
    DryRun,
}

impl PurgeMode {
    pub fn is_dry_run(self) -> bool {
        self == Self::DryRun
    }
}

/// Une règle de l'historique : les lignes de `table` (alias `t`) qui vérifient `predicate` (`$1` :
/// rétention en jours) sont supprimées.
#[derive(Debug, Clone, Copy)]
pub struct HistoryRule {
    /// Nom du compteur dans les bilans.
    pub kind: &'static str,
    pub table: &'static str,
    predicate: &'static str,
}

/// Étiquette ou note dont la machine n'est plus dans le parc de l'organisation qui l'a écrite.
macro_rules! orphan_annotation_sql {
    () => {
        "$1::int IS NOT NULL AND NOT EXISTS (SELECT 1 FROM rmm.machines m \
           WHERE m.id = t.machine_id AND m.organization_id = t.organization_id \
           AND m.deleted_at IS NULL)"
    };
}

/// Enregistrements des sessions terminal ouverts avant la rétention ; leurs lots suivent par
/// cascade (ADR 0024).
pub const TERMINAL_RECORDINGS: HistoryRule = HistoryRule {
    kind: "terminal_recordings",
    table: "rmm.terminal_recordings",
    predicate: "t.opened_at < now() - make_interval(days => $1)",
};

/// Exécutions créées avant la rétention dont aucune machine n'est encore en attente ni en cours ;
/// leurs résultats suivent par cascade (issue #92).
pub const COMMAND_JOBS: HistoryRule = HistoryRule {
    kind: "command_jobs",
    table: "rmm.command_jobs",
    predicate: "t.created_at < now() - make_interval(days => $1) \
        AND NOT EXISTS (SELECT 1 FROM rmm.command_results r \
          WHERE r.organization_id = t.organization_id AND r.job_id = t.id \
          AND r.status IN ('queued', 'pending', 'running'))",
};

/// Déploiements achevés ou annulés avant la rétention sans installation encore en cours ; cibles et
/// journal suivent par cascade (issue #92).
pub const DEPLOYMENTS: HistoryRule = HistoryRule {
    kind: "deployments",
    table: "rmm.deployments",
    predicate: "t.status IN ('completed', 'cancelled') \
        AND coalesce(t.finished_at, t.created_at) < now() - make_interval(days => $1) \
        AND NOT EXISTS (SELECT 1 FROM rmm.deployment_targets d \
          WHERE d.organization_id = t.organization_id AND d.deployment_id = t.id \
          AND d.status = 'running')",
};

/// Journaux d'audit des organisations. Une entrée qui attend son envoi au collecteur externe est gardée
/// jusqu'à sa confirmation (ADR 0045), au plus tard jusqu'à l'échéance d'une fin de contrat ; envoi désactivé,
/// seul l'âge compte.
pub const AUDIT_LOG: HistoryRule = HistoryRule {
    kind: "audit_entries",
    table: "rmm.audit_log",
    predicate: concat!(
        "t.occurred_at < now() - make_interval(days => $1) AND NOT ",
        pending_sql!("organization")
    ),
};

/// Journal de l'instance (ADR 0011).
pub const INSTANCE_AUDIT_LOG: HistoryRule = HistoryRule {
    kind: "instance_audit_entries",
    table: "rmm.instance_audit_log",
    predicate: concat!(
        "t.occurred_at < now() - make_interval(days => $1) AND NOT ",
        pending_sql!("instance")
    ),
};

/// Demandes d'action des agents IA **closes** proposées avant la rétention (issue #89) ; une demande
/// en attente ou en cours de validation n'est jamais supprimée.
pub const AI_ACTION_REQUESTS: HistoryRule = HistoryRule {
    kind: "ai_action_requests",
    table: "rmm.ai_action_request",
    predicate: "t.status IN ('approved', 'refused', 'expired', 'cancelled') \
        AND t.created_at < now() - make_interval(days => $1)",
};

/// Liens de téléchargement de l'APK expirés depuis plus que la rétention (#59) ; leur création et
/// leurs téléchargements restent dans l'audit.
pub const DOWNLOAD_LINKS: HistoryRule = HistoryRule {
    kind: "download_links",
    table: "rmm.agent_download_links",
    predicate: "t.expires_at < now() - make_interval(days => $1)",
};

/// Étiquettes d'une machine retirée, ou passée à une autre organisation (#458). Le retrait et le
/// transfert les effacent ; celles-ci viennent d'une version d'avant 0039, remise en service un temps,
/// qui ne connaît pas la table. Sans délai : `$1` n'est cité que pour garder les mêmes paramètres.
pub const ORPHAN_MACHINE_TAGS: HistoryRule = HistoryRule {
    kind: "orphan_machine_tags",
    table: "rmm.machine_tags",
    predicate: orphan_annotation_sql!(),
};

/// Notes, même règle que [`ORPHAN_MACHINE_TAGS`].
pub const ORPHAN_MACHINE_NOTES: HistoryRule = HistoryRule {
    kind: "orphan_machine_notes",
    table: "rmm.machine_notes",
    predicate: orphan_annotation_sql!(),
};

/// Toutes les règles de l'historique, dans l'ordre d'un passage.
pub const HISTORY_RULES: [HistoryRule; 9] = [
    TERMINAL_RECORDINGS,
    COMMAND_JOBS,
    DEPLOYMENTS,
    AUDIT_LOG,
    INSTANCE_AUDIT_LOG,
    AI_ACTION_REQUESTS,
    DOWNLOAD_LINKS,
    ORPHAN_MACHINE_TAGS,
    ORPHAN_MACHINE_NOTES,
];

/// Tables du schéma `rmm` qui portent des données d'une organisation, dans l'ordre de suppression à
/// l'échéance de sa fin de contrat. `true` : supprimée par cette étape ; `false` : vidée par la
/// cascade d'une table précédente (comptée seulement). Les parents passent avant leurs cibles
/// (ordre des verrous, `repo/mod.rs`). Le test `db_fin_de_contrat` exige qu'elle couvre exactement
/// les tables qui portent `organization_id` ou `org_id`, sauf [`KEPT_ORGANIZATION_TABLES`].
pub const ORGANIZATION_TABLES: [(&str, &str, bool); 33] = [
    ("terminal_recordings", "organization_id", true),
    ("terminal_recording_chunks", "organization_id", false),
    // Avant les exécutions (#542) : la purge tourne à côté du planificateur. Un passage en cours
    // tient sa tâche, la suppression l'attend puis voit son exécution ; un passage suivant ne trouve
    // plus la tâche.
    ("scheduled_tasks", "organization_id", true),
    ("command_jobs", "organization_id", true),
    ("command_results", "organization_id", false),
    ("deployments", "organization_id", true),
    ("deployment_targets", "organization_id", false),
    ("deployment_events", "organization_id", false),
    ("agent_update_campaigns", "organization_id", true),
    ("agent_update_targets", "organization_id", false),
    ("ai_action_request", "organization_id", true),
    ("machine_help_requests", "organization_id", true),
    ("enrollment_tokens", "organization_id", true),
    // Avant les machines : une ligne peut rester à l'organisation d'origine d'une machine transférée
    // par la version d'avant 0039, hors de portée de la cascade.
    ("machine_tags", "organization_id", true),
    ("machine_notes", "organization_id", true),
    ("machines", "organization_id", true),
    ("machine_inventories", "organization_id", false),
    ("machine_software", "organization_id", false),
    ("machine_pending_updates", "organization_id", false),
    ("machine_groups", "organization_id", true),
    ("package_versions", "organization_id", true),
    ("packages", "organization_id", true),
    ("maintenance_windows", "organization_id", true),
    ("scripts", "organization_id", true),
    ("agent_download_links", "organization_id", true),
    ("agent_download_pages", "organization_id", true),
    ("ip_allowlist_entries", "organization_id", true),
    ("org_ai_access", "org_id", true),
    ("org_features", "organization_id", true),
    ("org_terminal_recording", "organization_id", true),
    // Usage relevé avant la ligne de facturation qu'il référence (clé sans cascade).
    ("device_usage_daily", "organization_id", true),
    ("organization_billing", "organization_id", true),
    ("audit_log", "organization_id", true),
];

/// Tables d'organisation que la fin de contrat **garde** : la fin de contrat elle-même (identifiants,
/// dates, client Stripe détaché), trace de la résiliation et de la suppression.
pub const KEPT_ORGANIZATION_TABLES: [&str; 1] = ["organization_contracts"];

/// Bilan de [`Database::purge_history_older_than`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct HistoryPurge {
    /// Exécutions supprimées, avec leurs résultats (sorties comprises).
    pub command_jobs: u64,
    /// Déploiements supprimés, avec leurs cibles et leur journal.
    pub deployments: u64,
}

/// Bilan d'un passage de l'historique : lignes supprimées (ou à supprimer en mode test) par règle.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HistoryReport {
    pub counts: BTreeMap<&'static str, u64>,
    /// Règles interrompues par une erreur, reprises au passage suivant. Leurs lots déjà supprimés sont
    /// dans `counts`.
    pub errors: u64,
}

impl HistoryReport {
    pub fn get(&self, kind: &str) -> u64 {
        self.counts.get(kind).copied().unwrap_or(0)
    }

    pub fn total(&self) -> u64 {
        self.counts.values().sum()
    }
}

/// Fin de contrat d'une organisation (`rmm.organization_contracts`).
#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
pub struct OrganizationContract {
    pub organization_id: String,
    pub ended_at: OffsetDateTime,
    pub ended_by: String,
    pub purge_due_at: OffsetDateTime,
    pub data_purged_at: Option<OffsetDateTime>,
    pub accounts_purged_at: Option<OffsetDateTime>,
    pub stripe_customer_id: Option<String>,
}

/// Bilan de la suppression des données du parc d'une organisation.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct OrganizationPurge {
    pub organization_id: String,
    /// Lignes par table (avant suppression ; cascades comprises).
    pub counts: BTreeMap<&'static str, u64>,
    /// Entrées d'audit, comprises dans `counts`, dont le collecteur externe n'a pas confirmé la réception.
    pub unsent_audit_entries: u64,
    /// Fichiers de paquets cités par l'organisation : supprimés du dépôt par l'appelant s'ils ne
    /// sont plus cités ailleurs (`Database::remove_package_file_if_unused`).
    pub package_files: Vec<[u8; 32]>,
    /// Agents des machines encore actives que la purge supprime : l'appelant coupe leurs sessions encore ouvertes
    /// (`AgentHub::disconnect`, issue #308). Vide en mode test.
    pub agents: Vec<AgentId>,
}

impl OrganizationPurge {
    pub fn total(&self) -> u64 {
        self.counts.values().sum()
    }
}

/// Compteurs pour une entrée d'audit (`{"table": lignes}`), sans les zéros.
pub fn counts_json(counts: &BTreeMap<&'static str, u64>) -> Value {
    Value::Object(
        counts
            .iter()
            .filter(|(_, n)| **n > 0)
            .map(|(k, n)| ((*k).to_owned(), json!(n)))
            .collect(),
    )
}

/// Efface les entrées d'audit de `org`, toutes ou jusqu'à `until`. Rend le nombre d'entrées effacées et, parmi
/// elles, celles qui attendaient encore leur envoi. Une seule requête : les deux nombres portent exactement
/// sur les lignes effacées, même si l'envoi confirme un lot au même moment.
async fn erase_audit_entries(
    conn: &mut PgConnection,
    org: &OrgId,
    until: Option<OffsetDateTime>,
) -> Result<(u64, u64)> {
    let (erased, unsent): (i64, i64) = sqlx::query_as(&format!(
        "WITH erased AS (DELETE FROM rmm.audit_log t WHERE t.organization_id = $1 \
           AND ($2::timestamptz IS NULL OR t.occurred_at <= $2) \
           RETURNING {ORGANIZATION_PENDING} AS unsent) \
         SELECT count(*), count(*) FILTER (WHERE unsent) FROM erased"
    ))
    .bind(org.as_str())
    .bind(until)
    .fetch_one(conn)
    .await?;
    Ok((
        u64::try_from(erased).unwrap_or(0),
        u64::try_from(unsent).unwrap_or(0),
    ))
}

/// Inscrit au journal de l'instance, dans la transaction de la suppression, ce qui a été supprimé : des
/// compteurs et l'identifiant de l'organisation, jamais de contenu.
async fn record_data_purged(
    conn: &mut PgConnection,
    org: &OrgId,
    counts: &BTreeMap<&'static str, u64>,
    unsent: u64,
) -> Result<()> {
    let mut details = json!({ "counts": counts_json(counts) });
    if unsent > 0 {
        details[UNSENT_AUDIT_ENTRIES] = json!(unsent);
        tracing::warn!(
            organization = org.as_str(),
            unsent,
            "fin de contrat : entrées d'audit effacées sans envoi confirmé au collecteur"
        );
    }
    let event = AuditEvent::new(ORGANIZATION_DATA_PURGED_ACTION)
        .target("organization", org.as_str())
        .details(details);
    insert_instance(conn, &Actor::System(RETENTION_ACTOR), None, &event).await
}

impl Database {
    /// Applique (ou compte, en mode test) une règle de l'historique. Rend le nombre de lignes.
    pub async fn history_rule(
        &self,
        rule: &HistoryRule,
        retention_days: u32,
        mode: PurgeMode,
    ) -> Result<u64> {
        let mut rows = 0;
        self.apply_history_rule(rule, retention_days, mode, &mut rows)
            .await?;
        Ok(rows)
    }

    /// Une règle ; `rows` reçoit les lignes au fil des lots : chaque lot est validé à part, ceux
    /// d'avant une erreur sont supprimés et restent comptés (#77).
    async fn apply_history_rule(
        &self,
        rule: &HistoryRule,
        retention_days: u32,
        mode: PurgeMode,
        rows: &mut u64,
    ) -> Result<()> {
        let days = i32::try_from(retention_days).unwrap_or(i32::MAX);
        if mode.is_dry_run() {
            let count: i64 = sqlx::query_scalar(&format!(
                "SELECT count(*) FROM {} t WHERE {}",
                rule.table, rule.predicate
            ))
            .bind(days)
            .fetch_one(self.pool())
            .await?;
            *rows = u64::try_from(count).unwrap_or(0);
            return Ok(());
        }
        // Par lots : `ctid` désigne la ligne dans la table, sans dépendre de sa clé.
        let statement = format!(
            "DELETE FROM {table} WHERE ctid = ANY(ARRAY( \
               SELECT t.ctid FROM {table} t WHERE {predicate} LIMIT $2))",
            table = rule.table,
            predicate = rule.predicate
        );
        loop {
            let done = sqlx::query(&statement)
                .bind(days)
                .bind(BATCH)
                .execute(self.pool())
                .await?
                .rows_affected();
            *rows += done;
            if done < u64::try_from(BATCH).unwrap_or(u64::MAX) {
                return Ok(());
            }
        }
    }

    /// Un passage de toutes les règles de l'historique ([`HISTORY_RULES`]). Une règle en échec
    /// n'arrête pas les autres : elle est comptée dans [`HistoryReport::errors`], et ce qu'elle a déjà
    /// supprimé reste au bilan (#77).
    pub async fn purge_history(&self, retention_days: u32, mode: PurgeMode) -> HistoryReport {
        let mut report = HistoryReport::default();
        for rule in &HISTORY_RULES {
            let mut rows = 0;
            if let Err(error) = self
                .apply_history_rule(rule, retention_days, mode, &mut rows)
                .await
            {
                report.errors += 1;
                tracing::warn!(%error, rule = rule.kind, rows, "purge de l'historique : règle en échec");
            }
            report.counts.insert(rule.kind, rows);
        }
        let mut rows = 0;
        if let Err(error) = self.purge_late_audit_entries(mode, &mut rows).await {
            report.errors += 1;
            tracing::warn!(%error, rows, "entrées d'audit tardives d'organisations supprimées : purge en échec");
        }
        report.counts.insert(ENDED_ORGANIZATION_AUDIT_ENTRIES, rows);
        tracing::info!(
            retention_days,
            dry_run = mode.is_dry_run(),
            total = report.total(),
            errors = report.errors,
            counts = %counts_json(&report.counts),
            "purge de l'historique"
        );
        report
    }

    /// Entrées d'audit datées d'avant la suppression de leur organisation, mais validées pendant celle-ci :
    /// elle ne les a pas vues. Effacées au passage suivant, envoyées ou non ; celles qui ne l'étaient pas
    /// ont leur propre trace, dans la même transaction. `rows` reçoit les lignes au fil des organisations.
    async fn purge_late_audit_entries(&self, mode: PurgeMode, rows: &mut u64) -> Result<()> {
        if mode.is_dry_run() {
            let count: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM rmm.organization_contracts c \
                 JOIN rmm.audit_log t ON t.organization_id = c.organization_id \
                   AND t.occurred_at <= c.data_purged_at",
            )
            .fetch_one(self.pool())
            .await?;
            *rows = u64::try_from(count).unwrap_or(0);
            return Ok(());
        }
        let late: Vec<(String, OffsetDateTime)> = sqlx::query_as(
            "SELECT c.organization_id, c.data_purged_at FROM rmm.organization_contracts c \
             WHERE c.data_purged_at IS NOT NULL AND EXISTS (SELECT 1 FROM rmm.audit_log t \
               WHERE t.organization_id = c.organization_id AND t.occurred_at <= c.data_purged_at)",
        )
        .fetch_all(self.pool())
        .await?;
        for (org, purged_at) in late {
            let org = OrgId::new(org)?;
            let mut tx = self.pool().begin().await?;
            let (erased, unsent) = erase_audit_entries(&mut tx, &org, Some(purged_at)).await?;
            if unsent > 0 {
                let counts = BTreeMap::from([("audit_log", erased)]);
                record_data_purged(&mut tx, &org, &counts, unsent).await?;
            }
            tx.commit().await?;
            *rows += erased;
        }
        Ok(())
    }

    /// Supprime les exécutions et les déploiements terminés plus vieux que la rétention
    /// ([`COMMAND_JOBS`], [`DEPLOYMENTS`]).
    pub async fn purge_history_older_than(&self, retention_days: u32) -> Result<HistoryPurge> {
        let command_jobs = self
            .history_rule(&COMMAND_JOBS, retention_days, PurgeMode::Apply)
            .await?;
        let deployments = self
            .history_rule(&DEPLOYMENTS, retention_days, PurgeMode::Apply)
            .await?;
        Ok(HistoryPurge {
            command_jobs,
            deployments,
        })
    }

    /// Organisations dont la fin de contrat est échue à `now` et dont les données du parc ne sont
    /// pas encore supprimées, de la plus ancienne échéance à la plus récente.
    pub async fn ended_organizations_due(&self, now: OffsetDateTime) -> Result<Vec<OrgId>> {
        let ids: Vec<String> = sqlx::query_scalar(
            "SELECT organization_id FROM rmm.organization_contracts \
             WHERE data_purged_at IS NULL AND purge_due_at <= $1 \
             ORDER BY purge_due_at, organization_id",
        )
        .bind(now)
        .fetch_all(self.pool())
        .await?;
        ids.into_iter().map(OrgId::new).collect()
    }

    /// Fin de contrat d'une organisation (maintenance système et tests ; la console lit la table
    /// elle-même).
    pub async fn organization_contract(&self, org: &OrgId) -> Result<Option<OrganizationContract>> {
        let row = sqlx::query_as(
            "SELECT organization_id, ended_at, ended_by, purge_due_at, data_purged_at, \
                    accounts_purged_at, stripe_customer_id \
             FROM rmm.organization_contracts WHERE organization_id = $1",
        )
        .bind(org.as_str())
        .fetch_optional(self.pool())
        .await?;
        Ok(row)
    }

    /// L'organisation est-elle résiliée (fermée à ses membres) ? Une ligne de fin de contrat existe
    /// tant que la résiliation n'est pas annulée, et reste après la suppression.
    pub async fn organization_closed(&self, org: &OrgId) -> Result<bool> {
        let closed: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM rmm.organization_contracts WHERE organization_id = $1)",
        )
        .bind(org.as_str())
        .fetch_one(self.pool())
        .await?;
        Ok(closed)
    }

    /// Supprime (ou compte, en mode test) toutes les données du parc de `org`, dont la fin de
    /// contrat est échue. Une seule transaction : tout ou rien, et la marque `data_purged_at` avec
    /// l'entrée `organization.data_purged` du journal de l'instance (identifiants et compteurs
    /// seulement, dont [`UNSENT_AUDIT_ENTRIES`]). Idempotente : une organisation déjà traitée, non
    /// résiliée ou pas encore échue n'est pas touchée (`None`). Les fichiers de paquets sont rendus à l'appelant, qui les retire
    /// du dépôt après validation.
    pub async fn purge_ended_organization(
        &self,
        org: &OrgId,
        now: OffsetDateTime,
        mode: PurgeMode,
    ) -> Result<Option<OrganizationPurge>> {
        let mut tx = self.pool().begin().await?;
        // Mode test : simulation pure, transaction en lecture seule (PostgreSQL refuse toute écriture) et
        // aucun verrou de ligne ; seulement des `count(*)`.
        if mode.is_dry_run() {
            sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
                .execute(&mut *tx)
                .await?;
        }
        // Suppression : verrou de la ligne, deux passages simultanés (deux instances, ou la commande et
        // le planificateur) ne suppriment pas deux fois.
        let due_sql = if mode.is_dry_run() {
            "SELECT organization_id FROM rmm.organization_contracts \
             WHERE organization_id = $1 AND data_purged_at IS NULL AND purge_due_at <= $2"
        } else {
            "SELECT organization_id FROM rmm.organization_contracts \
             WHERE organization_id = $1 AND data_purged_at IS NULL AND purge_due_at <= $2 \
             FOR UPDATE"
        };
        let due: Option<String> = sqlx::query_scalar(due_sql)
            .bind(org.as_str())
            .bind(now)
            .fetch_optional(&mut *tx)
            .await?;
        if due.is_none() {
            tx.rollback().await?;
            return Ok(None);
        }

        let mut purge = OrganizationPurge {
            organization_id: org.as_str().to_owned(),
            ..OrganizationPurge::default()
        };
        purge.package_files = sqlx::query_scalar::<_, Vec<u8>>(
            "SELECT DISTINCT sha256 FROM rmm.package_versions \
             WHERE organization_id = $1 AND sha256 IS NOT NULL",
        )
        .bind(org.as_str())
        .fetch_all(&mut *tx)
        .await?
        .into_iter()
        .filter_map(|bytes| <[u8; 32]>::try_from(bytes.as_slice()).ok())
        .collect();

        for (table, column, _) in &ORGANIZATION_TABLES {
            let count: i64 = sqlx::query_scalar(&format!(
                "SELECT count(*) FROM rmm.{table} WHERE {column} = $1"
            ))
            .bind(org.as_str())
            .fetch_one(&mut *tx)
            .await?;
            purge
                .counts
                .insert(table, u64::try_from(count).unwrap_or(0));
        }

        if mode.is_dry_run() {
            let unsent: i64 = sqlx::query_scalar(&format!(
                "SELECT count(*) FROM rmm.audit_log t \
                 WHERE t.organization_id = $1 AND {ORGANIZATION_PENDING}"
            ))
            .bind(org.as_str())
            .fetch_one(&mut *tx)
            .await?;
            purge.unsent_audit_entries = u64::try_from(unsent).unwrap_or(0);
            tx.rollback().await?;
            tracing::info!(
                organization = org.as_str(),
                total = purge.total(),
                unsent_audit_entries = purge.unsent_audit_entries,
                counts = %counts_json(&purge.counts),
                "fin de contrat : données du parc à supprimer (mode test)"
            );
            return Ok(Some(purge));
        }

        // Les machines supprimées sont écartées : leur identité peut être réenrôlée depuis dans une
        // autre organisation, dont la session ne doit pas être coupée (issue #320).
        purge.agents = sqlx::query_scalar::<_, Vec<u8>>(
            "SELECT public_key FROM rmm.machines \
             WHERE organization_id = $1 AND deleted_at IS NULL",
        )
        .bind(org.as_str())
        .fetch_all(&mut *tx)
        .await?
        .into_iter()
        .filter_map(|bytes| <[u8; 32]>::try_from(bytes.as_slice()).ok())
        .map(|key| AgentId::from_public_key(&key))
        .collect();
        for (table, column, direct) in &ORGANIZATION_TABLES {
            if *table == "audit_log" {
                let (erased, unsent) = erase_audit_entries(&mut tx, org, None).await?;
                purge.counts.insert(table, erased);
                purge.unsent_audit_entries = unsent;
            } else if *direct {
                sqlx::query(&format!("DELETE FROM rmm.{table} WHERE {column} = $1"))
                    .bind(org.as_str())
                    .execute(&mut *tx)
                    .await?;
            }
        }
        sqlx::query(
            "UPDATE rmm.organization_contracts SET data_purged_at = now() \
             WHERE organization_id = $1",
        )
        .bind(org.as_str())
        .execute(&mut *tx)
        .await?;
        record_data_purged(&mut tx, org, &purge.counts, purge.unsent_audit_entries).await?;
        tx.commit().await?;
        tracing::info!(
            organization = org.as_str(),
            total = purge.total(),
            "fin de contrat : données du parc supprimées"
        );
        Ok(Some(purge))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chaque_regle_de_l_historique_vise_une_table_du_schema_rmm_et_porte_la_retention() {
        for rule in &HISTORY_RULES {
            assert!(rule.table.starts_with("rmm."), "{}", rule.table);
            assert!(rule.predicate.contains("$1"), "{}", rule.kind);
        }
        let kinds: std::collections::BTreeSet<_> = HISTORY_RULES.iter().map(|r| r.kind).collect();
        assert_eq!(kinds.len(), HISTORY_RULES.len(), "compteurs en double");
    }

    #[test]
    fn la_fin_de_contrat_ne_supprime_pas_sa_propre_trace() {
        for kept in KEPT_ORGANIZATION_TABLES {
            assert!(
                ORGANIZATION_TABLES.iter().all(|(t, _, _)| *t != kept),
                "{kept} ne doit pas être purgée"
            );
        }
    }

    #[test]
    fn les_parents_passent_avant_leurs_cibles() {
        let at = |name: &str| {
            ORGANIZATION_TABLES
                .iter()
                .position(|(t, _, _)| *t == name)
                .expect(name)
        };
        assert!(at("deployments") < at("deployment_targets"));
        assert!(at("agent_update_campaigns") < at("agent_update_targets"));
        assert!(at("machines") < at("machine_groups"));
        assert!(at("deployments") < at("package_versions"));
        assert!(at("package_versions") < at("packages"));
        assert!(at("scheduled_tasks") < at("command_jobs"));
        assert!(at("scheduled_tasks") < at("scripts"));
        assert!(at("scheduled_tasks") < at("maintenance_windows"));
        assert!(at("enrollment_tokens") < at("machine_groups"));
        assert!(at("device_usage_daily") < at("organization_billing"));
    }

    #[test]
    fn les_compteurs_d_audit_omettent_les_zeros() {
        let mut counts = BTreeMap::new();
        counts.insert("machines", 2);
        counts.insert("scripts", 0);
        assert_eq!(counts_json(&counts), json!({ "machines": 2 }));
    }
}
