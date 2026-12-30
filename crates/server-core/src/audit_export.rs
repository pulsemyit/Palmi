//! Envoi continu du journal d'audit vers un collecteur externe (ADR 0045, option B, #77) : file,
//! numérotation, contenu des messages et comparaison avec ce que le collecteur a gardé. Le transport
//! (syslog sur TLS) est dans `rmm-server-tasks`.
//!
//! **Ni trou silencieux, ni doublon ambigu.**
//! - Un déclencheur met chaque entrée en file **dans sa transaction** : la console et rmm-server passent
//!   par lui, et une entrée validée tard apparaît tard dans la file au lieu d'être dépassée par un curseur.
//! - Le numéro (`seq`) est posé ensuite, sur les seules entrées validées : la suite est continue. Il est
//!   enregistré avant l'envoi : un message répété porte le même numéro et le même contenu.
//! - Une ligne de la file donne toujours un message. Si son entrée a disparu, le message le dit
//!   (`"kind": "missing"`) au lieu de laisser un numéro vide.
//! - Une ligne ne quitte la file qu'une fois l'envoi confirmé ; d'ici là, la purge épargne son entrée
//!   ([`ORGANIZATION_PENDING`], [`INSTANCE_PENDING`]). Seule exception : l'échéance d'une fin de contrat efface
//!   toutes les entrées de l'organisation et inscrit le nombre de celles qui n'étaient pas confirmées ; leurs
//!   lignes restent en file et partent en `missing`.
//! - Une entrée que le collecteur refuse toujours est **mise de côté** : elle reste en file avec son numéro, donc
//!   comptée, épargnée par la purge et effacée à la fin de contrat comme les autres, mais les suivantes partent
//!   sans elle. L'entrée [`EXPORT_SET_ASIDE_ACTION`] du journal de l'instance est à la fois la trace et
//!   ce qui fait retrouver ces entrées au démarrage.
//!
//! **Désactivé (défaut)** : les déclencheurs sont inactifs, rien n'entre en file et la purge ne regarde
//! rien d'autre que l'âge des entrées.
//!
//! Lecture transverse aux organisations, réservée au système : aucune route de l'API n'y mène.

use std::collections::{BTreeMap, HashMap, HashSet};

use serde_json::{Map, Value, json};
use sqlx::PgConnection;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use uuid::Uuid;

use crate::audit::AuditEvent;
use crate::db::Database;
use crate::error::{Error, Result};
use crate::scope::Actor;

/// Version du schéma des messages. À augmenter à tout changement de sens d'un champ.
pub const SCHEMA_VERSION: u32 = 1;

/// Acteur de l'envoi au journal de l'instance (`system:audit-export`).
pub const EXPORT_ACTOR: &str = "audit-export";
pub const EXPORT_ENABLED_ACTION: &str = "instance.audit_export.enabled";
pub const EXPORT_DISABLED_ACTION: &str = "instance.audit_export.disabled";
/// Nouvelle suite de numéros : la base vient d'une restauration.
pub const EXPORT_NEW_STREAM_ACTION: &str = "instance.audit_export.new_stream";

/// Entrée mise de côté : le collecteur la refuse toujours alors qu'il accepte les autres.
pub const EXPORT_SET_ASIDE_ACTION: &str = "instance.audit_export.entry_set_aside";

/// Messages par lot, au plus.
pub const BATCH_ENTRIES: i64 = 200;
/// Entrées antérieures à l'activation versées en file à la fois.
const BACKFILL_ENTRIES: i64 = 1000;

/// Attente des verrous de l'activation. Sous le `deadlock_timeout` de PostgreSQL (1 s) : c'est toujours
/// l'activation qui renonce, jamais une action en cours.
const LOCK_TIMEOUT: &str = "SET LOCAL lock_timeout = '500ms'";

/// Condition SQL : l'entrée `t` de ce journal attend encore son envoi.
macro_rules! pending_sql {
    ($journal:literal) => {
        concat!(
            "EXISTS (SELECT 1 FROM rmm.audit_export_state s WHERE s.enabled AND ( \
               EXISTS (SELECT 1 FROM rmm.audit_export_queue q \
                 WHERE q.journal = '",
            $journal,
            "' AND q.entry_id = t.id) \
               OR EXISTS (SELECT 1 FROM rmm.audit_export_ranges r \
                 WHERE r.journal = '",
            $journal,
            "' AND t.id BETWEEN r.next_id AND r.to_id)))"
        )
    };
}
pub(crate) use pending_sql;

/// Entrée d'organisation (alias `t`) en attente d'envoi : purgée seulement à l'échéance d'une fin de contrat.
pub const ORGANIZATION_PENDING: &str = pending_sql!("organization");
/// Entrée de l'instance (alias `t`) en attente d'envoi : jamais purgée.
pub const INSTANCE_PENDING: &str = pending_sql!("instance");

/// Les deux journaux.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Journal {
    Organization,
    Instance,
}

impl Journal {
    const ALL: [Self; 2] = [Self::Organization, Self::Instance];

    fn as_str(self) -> &'static str {
        match self {
            Self::Organization => "organization",
            Self::Instance => "instance",
        }
    }

    fn table(self) -> &'static str {
        match self {
            Self::Organization => "rmm.audit_log",
            Self::Instance => "rmm.instance_audit_log",
        }
    }

    fn trigger(self) -> &'static str {
        match self {
            Self::Organization => "audit_log_export",
            Self::Instance => "instance_audit_log_export",
        }
    }

    fn through_column(self) -> &'static str {
        match self {
            Self::Organization => "organization_through",
            Self::Instance => "instance_through",
        }
    }

    /// Colonnes d'une entrée, dans l'ordre de [`EntryRow`].
    fn columns(self) -> String {
        let organization = match self {
            Self::Organization => "organization_id",
            Self::Instance => "NULL::text AS organization_id",
        };
        format!(
            "id, event_id, {organization}, occurred_at, recorded_at, actor_kind, actor_id, action, \
             target_kind, target_id, outcome, host(source_ip) AS source_ip, details"
        )
    }
}

/// Entrée lue pour l'envoi ou la comparaison.
#[derive(Debug, Clone, sqlx::FromRow)]
struct EntryRow {
    id: i64,
    event_id: Uuid,
    organization_id: Option<String>,
    occurred_at: OffsetDateTime,
    recorded_at: Option<OffsetDateTime>,
    actor_kind: String,
    actor_id: String,
    action: String,
    target_kind: Option<String>,
    target_id: Option<String>,
    outcome: String,
    source_ip: Option<String>,
    details: Value,
}

/// Un message prêt à partir.
#[derive(Debug, Clone, PartialEq)]
pub struct ExportMessage {
    pub seq: i64,
    pub event_id: Uuid,
    pub occurred_at: OffsetDateTime,
    /// Refus, échec ou entrée disparue.
    pub notable: bool,
    /// Objet JSON sur une ligne, en ASCII (les autres caractères sont en `\uXXXX`).
    pub body: String,
}

/// Ligne numérotée de la file : numéro, journal, entrée, identifiant, mise en file.
type QueuedRow = (i64, String, i64, Uuid, OffsetDateTime);

/// Ce qui reste à envoyer.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ExportBacklog {
    /// Entrées en file ou encore dans une plage antérieure à l'activation (nombre majoré : un
    /// identifiant de la plage peut n'avoir aucune entrée).
    pub pending: i64,
    /// Date de mise en attente de la plus ancienne.
    pub oldest: Option<OffsetDateTime>,
}

fn timestamp(at: OffsetDateTime) -> Value {
    at.to_offset(time::UtcOffset::UTC)
        .format(&Rfc3339)
        .map_or(Value::Null, Value::String)
}

/// Types de cible qui désignent une opération : leur identifiant relie la demande, l'ordre et le résultat.
const OPERATION_TARGETS: [&str; 5] = [
    "command_job",
    "deployment",
    "relay_session",
    "agent_update_campaign",
    "ai_action_request",
];
/// Détails qui désignent une opération, du plus précis au plus général.
const OPERATION_DETAILS: [&str; 6] = [
    "job_id",
    "session_id",
    "deployment_id",
    "campaign_id",
    "transfer_id",
    "request_id",
];

/// Contenu d'une entrée, sans son numéro : identique à chaque envoi, et recalculé par la comparaison.
fn entry_content(journal: Journal, row: &EntryRow) -> Map<String, Value> {
    let detail = |key: &str| row.details.get(key).filter(|v| v.is_string()).cloned();
    let target_is = |kinds: &[&str]| {
        row.target_kind
            .as_deref()
            .is_some_and(|kind| kinds.contains(&kind))
    };
    let target = || row.target_id.clone().map(Value::from);
    let machine = if target_is(&["machine"]) {
        target()
    } else {
        detail("machine_id")
    };
    let correlation = if target_is(&OPERATION_TARGETS) {
        target()
    } else {
        OPERATION_DETAILS.iter().find_map(|key| detail(key))
    };
    let value = json!({
        "schema": SCHEMA_VERSION,
        "kind": "entry",
        "journal": journal.as_str(),
        "event_id": row.event_id,
        "id": row.id,
        "occurred_at": timestamp(row.occurred_at),
        "recorded_at": row.recorded_at.map(timestamp),
        "actor_kind": row.actor_kind,
        "actor_id": row.actor_id,
        "on_behalf_of": detail("impersonatedUserId"),
        "organization_id": row.organization_id,
        "machine_id": machine,
        "action": row.action,
        "target_kind": row.target_kind,
        "target_id": row.target_id,
        "outcome": row.outcome,
        "source_ip": row.source_ip,
        "correlation_id": correlation,
        "details": row.details,
    });
    match value {
        Value::Object(map) => map,
        _ => Map::new(),
    }
}

/// Entrée disparue de la base avant son envoi (purgée à l'échéance d'une fin de contrat ou
/// pendant une désactivation, ou supprimée à la main).
fn missing_content(journal: &str, entry_id: i64, event_id: Uuid) -> Map<String, Value> {
    let mut map = Map::new();
    map.insert("schema".into(), SCHEMA_VERSION.into());
    map.insert("kind".into(), "missing".into());
    map.insert("journal".into(), journal.into());
    map.insert("event_id".into(), event_id.to_string().into());
    map.insert("id".into(), entry_id.into());
    map
}

/// JSON sur une ligne, en ASCII : lisible par tout collecteur sans marque d'encodage (RFC 5424 § 6.4).
fn ascii_json(content: Map<String, Value>) -> String {
    let text = Value::Object(content).to_string();
    if text.is_ascii() {
        return text;
    }
    let mut out = String::with_capacity(text.len() + 64);
    let mut units = [0u16; 2];
    for c in text.chars() {
        if c.is_ascii() {
            out.push(c);
        } else {
            for unit in c.encode_utf16(&mut units) {
                out.push_str(&format!("\\u{unit:04x}"));
            }
        }
    }
    out
}

fn numbered(mut content: Map<String, Value>, stream: Uuid, seq: i64) -> String {
    content.insert("stream".into(), stream.to_string().into());
    content.insert("seq".into(), seq.into());
    ascii_json(content)
}

/// Écrit une entrée du journal de l'instance dans la transaction de l'envoi.
async fn audit(conn: &mut PgConnection, event: AuditEvent) -> Result<()> {
    crate::audit::insert_instance(conn, &Actor::System(EXPORT_ACTOR), None, &event).await
}

/// Les deux déclencheurs de la file sont-ils actifs ?
async fn triggers_enabled(conn: &mut PgConnection) -> Result<bool> {
    let active: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM pg_catalog.pg_trigger \
         WHERE tgrelid IN ('rmm.audit_log'::regclass, 'rmm.instance_audit_log'::regclass) \
         AND tgname IN ('audit_log_export', 'instance_audit_log_export') \
         AND tgenabled IN ('O', 'A')",
    )
    .fetch_one(conn)
    .await?;
    Ok(active == 2)
}

/// Bloque les écritures des deux journaux le temps de la transaction : aucune entrée n'est en cours
/// d'écriture, et toute entrée écrite ensuite a un `id` plus grand que ceux déjà pris.
async fn lock_journals(conn: &mut PgConnection) -> Result<()> {
    sqlx::query(LOCK_TIMEOUT).execute(&mut *conn).await?;
    for journal in Journal::ALL {
        sqlx::query(&format!(
            "LOCK TABLE {} IN SHARE ROW EXCLUSIVE MODE",
            journal.table()
        ))
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

async fn last_id(conn: &mut PgConnection, journal: Journal) -> Result<i64> {
    Ok(sqlx::query_scalar(&format!(
        "SELECT coalesce(max(id), 0) FROM {}",
        journal.table()
    ))
    .fetch_one(conn)
    .await?)
}

async fn set_trigger(conn: &mut PgConnection, journal: Journal, enabled: bool) -> Result<()> {
    let verb = if enabled { "ENABLE" } else { "DISABLE" };
    sqlx::query(&format!(
        "ALTER TABLE {} {verb} TRIGGER {}",
        journal.table(),
        journal.trigger()
    ))
    .execute(conn)
    .await?;
    Ok(())
}

impl Database {
    /// Active l'envoi s'il ne l'est pas : à partir de là, aucune entrée n'est écrite sans entrer en file,
    /// et celles que l'envoi n'a jamais prises (tout le journal à la première activation, celles d'une
    /// désactivation ensuite) y seront versées. Rend `true` si quelque chose a changé.
    ///
    /// Un déclencheur désactivé à la main pendant que l'envoi est actif est remis de la même façon : les
    /// entrées écrites depuis la dernière activation repartent, quitte à en répéter.
    ///
    /// Échoue sans attendre si une écriture longue tient un des journaux : à relancer.
    pub async fn enable_audit_export(&self) -> Result<bool> {
        let mut conn = self.pool().acquire().await?;
        let enabled: bool = sqlx::query_scalar("SELECT enabled FROM rmm.audit_export_state")
            .fetch_one(&mut *conn)
            .await?;
        if enabled && triggers_enabled(&mut conn).await? {
            return Ok(false);
        }
        drop(conn);

        let mut tx = self.pool().begin().await?;
        lock_journals(&mut tx).await?;
        let mut entries = Map::new();
        for journal in Journal::ALL {
            let to = last_id(&mut tx, journal).await?;
            let through: i64 = sqlx::query_scalar(&format!(
                "SELECT {} FROM rmm.audit_export_state FOR UPDATE",
                journal.through_column()
            ))
            .fetch_one(&mut *tx)
            .await?;
            if to > through {
                sqlx::query(
                    "INSERT INTO rmm.audit_export_ranges (journal, next_id, to_id) \
                     VALUES ($1, $2, $3)",
                )
                .bind(journal.as_str())
                .bind(through + 1)
                .bind(to)
                .execute(&mut *tx)
                .await?;
            }
            sqlx::query(&format!(
                "UPDATE rmm.audit_export_state SET {} = greatest($1, {})",
                journal.through_column(),
                journal.through_column()
            ))
            .bind(to)
            .execute(&mut *tx)
            .await?;
            set_trigger(&mut tx, journal, true).await?;
            entries.insert(
                journal.as_str().into(),
                json!({ "after_id": through, "to_id": to.max(through) }),
            );
        }
        sqlx::query("UPDATE rmm.audit_export_state SET enabled = true")
            .execute(&mut *tx)
            .await?;
        // Déclencheur actif : cette entrée part la première après les précédentes.
        audit(
            &mut tx,
            AuditEvent::new(EXPORT_ENABLED_ACTION)
                .target("audit_export", "collector")
                .details(json!({ "earlier_entries": entries, "trigger_restored": enabled })),
        )
        .await?;
        tx.commit().await?;
        if enabled {
            tracing::error!(
                "envoi du journal d'audit : déclencheur trouvé désactivé, remis en place ; les entrées \
                 écrites depuis la dernière activation sont renvoyées"
            );
        }
        Ok(true)
    }

    /// Désactive l'envoi s'il est actif. Ce qui n'est pas parti reste en file et reprendra à la prochaine
    /// activation, mais n'est plus retenu par la purge. Rend `true` si quelque chose a changé.
    pub async fn disable_audit_export(&self) -> Result<bool> {
        let enabled: bool = sqlx::query_scalar("SELECT enabled FROM rmm.audit_export_state")
            .fetch_one(self.pool())
            .await?;
        if !enabled {
            return Ok(false);
        }
        let pending = self.audit_export_backlog(&[]).await?.pending;
        let mut tx = self.pool().begin().await?;
        lock_journals(&mut tx).await?;
        // Avant de couper : la désactivation est elle-même en file et sera connue du collecteur à la reprise.
        audit(
            &mut tx,
            AuditEvent::new(EXPORT_DISABLED_ACTION)
                .target("audit_export", "collector")
                .details(json!({ "pending": pending })),
        )
        .await?;
        for journal in Journal::ALL {
            set_trigger(&mut tx, journal, false).await?;
            let to = last_id(&mut tx, journal).await?;
            sqlx::query(&format!(
                "UPDATE rmm.audit_export_state SET {} = greatest($1, {})",
                journal.through_column(),
                journal.through_column()
            ))
            .bind(to)
            .execute(&mut *tx)
            .await?;
        }
        sqlx::query("UPDATE rmm.audit_export_state SET enabled = false")
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        tracing::warn!(pending, "envoi du journal d'audit désactivé");
        Ok(true)
    }

    /// Ouvre une nouvelle suite de numéros si la base n'est plus celle où la suite courante a été ouverte
    /// (restauration, bascule sur une réplique). Les entrées en file sont renumérotées : le collecteur les
    /// reconnaît à leur `event_id`.
    ///
    /// L'origine réunit l'identifiant et la chronologie de l'instance PostgreSQL, la base et la table d'état :
    /// un vidage restauré recrée la table, une reprise à une date change de chronologie. Un disque
    /// remis dans un état antérieur sans reprise PostgreSQL ne se distingue pas : la comparaison le montre.
    pub async fn check_audit_export_stream(&self) -> Result<()> {
        let mut tx = self.pool().begin().await?;
        let (stream, origin, last_seq): (Uuid, Option<String>, i64) = sqlx::query_as(
            "SELECT stream, origin, last_seq FROM rmm.audit_export_state FOR UPDATE",
        )
        .fetch_one(&mut *tx)
        .await?;
        let current: String = sqlx::query_scalar(
            "SELECT concat_ws(':', \
               (SELECT system_identifier FROM pg_catalog.pg_control_system()), \
               (SELECT timeline_id FROM pg_catalog.pg_control_checkpoint()), \
               (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database()), \
               'rmm.audit_export_state'::regclass::oid)",
        )
        .fetch_one(&mut *tx)
        .await?;
        if origin.as_deref() == Some(current.as_str()) {
            tx.rollback().await?;
            return Ok(());
        }
        if origin.is_none() {
            sqlx::query("UPDATE rmm.audit_export_state SET origin = $1")
                .bind(&current)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            return Ok(());
        }
        let next = Uuid::new_v4();
        sqlx::query("UPDATE rmm.audit_export_queue SET seq = NULL WHERE seq IS NOT NULL")
            .execute(&mut *tx)
            .await?;
        sqlx::query("UPDATE rmm.audit_export_state SET stream = $1, origin = $2, last_seq = 0")
            .bind(next)
            .bind(&current)
            .execute(&mut *tx)
            .await?;
        audit(
            &mut tx,
            AuditEvent::new(EXPORT_NEW_STREAM_ACTION)
                .target("audit_export", "collector")
                .details(json!({
                    "previous_stream": stream,
                    "previous_last_seq": last_seq,
                    "stream": next,
                })),
        )
        .await?;
        tx.commit().await?;
        tracing::warn!(previous = %stream, stream = %next, "envoi du journal d'audit : base restaurée, nouvelle suite de numéros");
        Ok(())
    }

    /// Verse en file un lot d'entrées antérieures à l'activation. Rend `false` quand il n'en reste plus.
    pub async fn backfill_audit_export(&self) -> Result<bool> {
        let mut tx = self.pool().begin().await?;
        let range: Option<(i64, String, i64, i64)> = sqlx::query_as(
            "SELECT id, journal, next_id, to_id FROM rmm.audit_export_ranges \
             ORDER BY id LIMIT 1 FOR UPDATE",
        )
        .fetch_optional(&mut *tx)
        .await?;
        let Some((range, journal, next_id, to_id)) = range else {
            tx.rollback().await?;
            return Ok(false);
        };
        let journal = Journal::ALL
            .into_iter()
            .find(|j| j.as_str() == journal)
            .ok_or_else(|| crate::error::unexpected("audit_export_ranges : journal", &journal))?;
        let (last, picked): (Option<i64>, i64) = sqlx::query_as(&format!(
            "WITH picked AS (SELECT id, event_id FROM {} WHERE id BETWEEN $1 AND $2 ORDER BY id LIMIT $3), \
             queued AS (INSERT INTO rmm.audit_export_queue (journal, entry_id, event_id) \
               SELECT $4, id, event_id FROM picked ORDER BY id ON CONFLICT DO NOTHING) \
             SELECT max(id), count(*) FROM picked",
            journal.table()
        ))
        .bind(next_id)
        .bind(to_id)
        .bind(BACKFILL_ENTRIES)
        .bind(journal.as_str())
        .fetch_one(&mut *tx)
        .await?;
        match last {
            Some(last) if picked == BACKFILL_ENTRIES && last < to_id => {
                sqlx::query("UPDATE rmm.audit_export_ranges SET next_id = $2 WHERE id = $1")
                    .bind(range)
                    .bind(last + 1)
                    .execute(&mut *tx)
                    .await?;
            }
            _ => {
                sqlx::query("DELETE FROM rmm.audit_export_ranges WHERE id = $1")
                    .bind(range)
                    .execute(&mut *tx)
                    .await?;
            }
        }
        tx.commit().await?;
        Ok(true)
    }

    /// Prochain lot à envoyer, dans l'ordre des numéros ; vide s'il ne reste rien. Un lot non confirmé est
    /// rendu à l'identique : mêmes numéros, mêmes contenus. Les entrées `skipped` restent en file sans occuper
    /// de place dans le lot.
    pub async fn next_audit_export_batch(&self, skipped: &[Uuid]) -> Result<Vec<ExportMessage>> {
        let mut tx = self.pool().begin().await?;
        // Verrou de la ligne d'état : un seul numéroteur à la fois.
        let (stream, last_seq): (Uuid, i64) =
            sqlx::query_as("SELECT stream, last_seq FROM rmm.audit_export_state FOR UPDATE")
                .fetch_one(&mut *tx)
                .await?;
        let numbered_already: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM rmm.audit_export_queue \
             WHERE seq IS NOT NULL AND event_id <> ALL($1)",
        )
        .bind(skipped)
        .fetch_one(&mut *tx)
        .await?;
        if numbered_already < BATCH_ENTRIES {
            let added = sqlx::query(
                "UPDATE rmm.audit_export_queue q SET seq = $1 + n.rank \
                 FROM (SELECT position, row_number() OVER (ORDER BY position) AS rank \
                       FROM (SELECT position FROM rmm.audit_export_queue \
                             WHERE seq IS NULL ORDER BY position LIMIT $2) waiting) n \
                 WHERE q.position = n.position",
            )
            .bind(last_seq)
            .bind(BATCH_ENTRIES - numbered_already)
            .execute(&mut *tx)
            .await?
            .rows_affected();
            if added > 0 {
                sqlx::query("UPDATE rmm.audit_export_state SET last_seq = last_seq + $1")
                    .bind(i64::try_from(added).unwrap_or(0))
                    .execute(&mut *tx)
                    .await?;
            }
        }
        tx.commit().await?;

        let queued: Vec<QueuedRow> = sqlx::query_as(
            "SELECT seq, journal, entry_id, event_id, queued_at FROM rmm.audit_export_queue \
             WHERE seq IS NOT NULL AND event_id <> ALL($2) ORDER BY seq LIMIT $1",
        )
        .bind(BATCH_ENTRIES)
        .bind(skipped)
        .fetch_all(self.pool())
        .await?;
        self.export_messages(stream, queued).await
    }

    /// Messages de ces seules entrées, relus en base : une entrée effacée entre-temps n'est pas rendue.
    pub async fn audit_export_messages(&self, events: &[Uuid]) -> Result<Vec<ExportMessage>> {
        let events = self.audit_export_waiting(events).await?;
        let stream: Uuid = sqlx::query_scalar("SELECT stream FROM rmm.audit_export_state")
            .fetch_one(self.pool())
            .await?;
        let queued: Vec<QueuedRow> = sqlx::query_as(
            "SELECT seq, journal, entry_id, event_id, queued_at FROM rmm.audit_export_queue \
             WHERE seq IS NOT NULL AND event_id = ANY($1) ORDER BY seq",
        )
        .bind(&events)
        .fetch_all(self.pool())
        .await?;
        self.export_messages(stream, queued).await
    }

    /// Parmi `events`, les entrées encore en file dont le contenu existe encore.
    pub async fn audit_export_waiting(&self, events: &[Uuid]) -> Result<Vec<Uuid>> {
        if events.is_empty() {
            return Ok(Vec::new());
        }
        Ok(sqlx::query_scalar(
            "SELECT q.event_id FROM rmm.audit_export_queue q WHERE q.event_id = ANY($1) \
             AND (EXISTS (SELECT 1 FROM rmm.audit_log t WHERE t.event_id = q.event_id) \
               OR EXISTS (SELECT 1 FROM rmm.instance_audit_log t WHERE t.event_id = q.event_id))",
        )
        .bind(events)
        .fetch_all(self.pool())
        .await?)
    }

    /// Entrées mises de côté avant ce démarrage et toujours en file, d'après leur trace.
    pub async fn audit_export_set_aside(&self) -> Result<Vec<Uuid>> {
        Ok(sqlx::query_scalar(
            "SELECT DISTINCT q.event_id FROM rmm.instance_audit_log i \
             JOIN rmm.audit_export_queue q ON q.event_id::text = i.details->>'event_id' \
             WHERE i.action = $1",
        )
        .bind(EXPORT_SET_ASIDE_ACTION)
        .fetch_all(self.pool())
        .await?)
    }

    /// Inscrit au journal de l'instance qu'une entrée est mise de côté : des identifiants et une taille, jamais
    /// son contenu. Elle reste en file.
    ///
    /// Une trace refusée à son tour n'en crée pas d'autre : elle aussi serait refusée, sans fin. Seuls la métrique
    /// et le journal du serveur la signalent, et un redémarrage la traite d'abord comme une entrée ordinaire.
    pub async fn record_audit_export_set_aside(
        &self,
        message: &ExportMessage,
        attempts: u32,
        stage: &str,
    ) -> Result<()> {
        let mut tx = self.pool().begin().await?;
        let (stream, journal, entry_id, organization): (Uuid, String, i64, Option<String>) =
            sqlx::query_as(
                "SELECT s.stream, q.journal, q.entry_id, t.organization_id \
                 FROM rmm.audit_export_state s CROSS JOIN rmm.audit_export_queue q \
                 LEFT JOIN rmm.audit_log t ON t.event_id = q.event_id WHERE q.event_id = $1",
            )
            .bind(message.event_id)
            .fetch_one(&mut *tx)
            .await?;
        let is_trace: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM rmm.instance_audit_log WHERE event_id = $1 AND action = $2)",
        )
        .bind(message.event_id)
        .bind(EXPORT_SET_ASIDE_ACTION)
        .fetch_one(&mut *tx)
        .await?;
        if !is_trace {
            audit(
                &mut tx,
                AuditEvent::new(EXPORT_SET_ASIDE_ACTION)
                    .target("audit_export", "collector")
                    .details(json!({
                        "event_id": message.event_id,
                        "journal": journal,
                        "id": entry_id,
                        "organization_id": organization,
                        "stream": stream,
                        "seq": message.seq,
                        "size_bytes": message.body.len(),
                        "attempts": attempts,
                        "stage": stage,
                    })),
            )
            .await?;
        }
        tx.commit().await?;
        tracing::error!(
            event_id = %message.event_id, journal, entry_id, seq = message.seq,
            size_bytes = message.body.len(), attempts, stage,
            "envoi du journal d'audit : entrée toujours refusée par le collecteur, mise de côté"
        );
        Ok(())
    }

    async fn export_messages(
        &self,
        stream: Uuid,
        queued: Vec<QueuedRow>,
    ) -> Result<Vec<ExportMessage>> {
        let mut contents: HashMap<Uuid, (OffsetDateTime, bool, Map<String, Value>)> =
            HashMap::new();
        for journal in Journal::ALL {
            let ids: Vec<i64> = queued
                .iter()
                .filter(|(_, name, ..)| name == journal.as_str())
                .map(|(_, _, id, ..)| *id)
                .collect();
            if ids.is_empty() {
                continue;
            }
            let rows: Vec<EntryRow> = sqlx::query_as(&format!(
                "SELECT {} FROM {} WHERE id = ANY($1)",
                journal.columns(),
                journal.table()
            ))
            .bind(&ids)
            .fetch_all(self.pool())
            .await?;
            for row in rows {
                contents.insert(
                    row.event_id,
                    (
                        row.occurred_at,
                        row.outcome != "success",
                        entry_content(journal, &row),
                    ),
                );
            }
        }
        Ok(queued
            .into_iter()
            .map(|(seq, journal, entry_id, event_id, queued_at)| {
                let (occurred_at, notable, content) =
                    contents.remove(&event_id).unwrap_or_else(|| {
                        crate::metrics::AUDIT_EXPORT_MISSING.inc(&[]);
                        tracing::error!(
                            seq, journal, entry_id, %event_id,
                            "envoi du journal d'audit : entrée disparue avant son envoi, signalée au collecteur"
                        );
                        (
                            queued_at,
                            true,
                            missing_content(&journal, entry_id, event_id),
                        )
                    });
                ExportMessage {
                    seq,
                    event_id,
                    occurred_at,
                    notable,
                    body: numbered(content, stream, seq),
                }
            })
            .collect())
    }

    /// Retire de la file un lot que le collecteur a confirmé.
    pub async fn confirm_audit_export(&self, batch: &[ExportMessage]) -> Result<()> {
        let seqs: Vec<i64> = batch.iter().map(|message| message.seq).collect();
        let mut tx = self.pool().begin().await?;
        sqlx::query("DELETE FROM rmm.audit_export_queue WHERE seq = ANY($1)")
            .bind(&seqs)
            .execute(&mut *tx)
            .await?;
        sqlx::query("UPDATE rmm.audit_export_state SET last_confirmed_at = now()")
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Ce qui attend d'être envoyé, et depuis quand, sans les entrées `set_aside`.
    pub async fn audit_export_backlog(&self, set_aside: &[Uuid]) -> Result<ExportBacklog> {
        let (pending, oldest): (i64, Option<OffsetDateTime>) = sqlx::query_as(
            "SELECT (SELECT count(*) FROM rmm.audit_export_queue WHERE event_id <> ALL($1)) \
               + (SELECT coalesce(sum(to_id - next_id + 1), 0)::bigint FROM rmm.audit_export_ranges), \
             least((SELECT min(queued_at) FROM rmm.audit_export_queue WHERE event_id <> ALL($1)), \
                   (SELECT min(added_at) FROM rmm.audit_export_ranges))",
        )
        .bind(set_aside)
        .fetch_one(self.pool())
        .await?;
        Ok(ExportBacklog { pending, oldest })
    }

    /// Compare ce que le collecteur a gardé (`collected`) au journal de cette base.
    ///
    /// Lit les deux journaux par pages : la base n'est ni verrouillée ni modifiée.
    pub async fn compare_audit_export(
        &self,
        collected: &Collected,
        retention_days: u32,
    ) -> Result<Comparison> {
        let mut result = collected.check();
        let (stream, last_seq): (Uuid, i64) =
            sqlx::query_as("SELECT stream, last_seq FROM rmm.audit_export_state")
                .fetch_one(self.pool())
                .await?;
        let received = collected
            .streams
            .get(&stream)
            .and_then(|seqs| seqs.keys().next_back().copied())
            .unwrap_or(0);
        // Une entrée mise de côté peut attendre derrière des numéros déjà confirmés : on compte, au lieu de
        // s'arrêter au premier numéro en file.
        let waiting_after: i64 =
            sqlx::query_scalar("SELECT count(*) FROM rmm.audit_export_queue WHERE seq > $1")
                .bind(received)
                .fetch_one(self.pool())
                .await?;
        result.confirmed_after_file = (last_seq - received - waiting_after).max(0);

        let mut unseen: HashSet<Uuid> = collected.entries.keys().copied().collect();
        for journal in Journal::ALL {
            let ids: Vec<i64> = collected
                .entries
                .values()
                .filter(|content| content.get("journal") == Some(&json!(journal.as_str())))
                .filter_map(|content| content.get("id").and_then(Value::as_i64))
                .collect();
            let (Some(first), Some(last)) = (ids.iter().min(), ids.iter().max()) else {
                continue;
            };
            let pending = match journal {
                Journal::Organization => ORGANIZATION_PENDING,
                Journal::Instance => INSTANCE_PENDING,
            };
            let mut next = *first;
            loop {
                let rows: Vec<EntryRow> = sqlx::query_as(&format!(
                    "SELECT {} FROM {} t WHERE id BETWEEN $1 AND $2 ORDER BY id LIMIT 1000",
                    journal.columns(),
                    journal.table()
                ))
                .bind(next)
                .bind(last)
                .fetch_all(self.pool())
                .await?;
                let Some(end) = rows.last().map(|row| row.id) else {
                    break;
                };
                let waiting: Vec<i64> = sqlx::query_scalar(&format!(
                    "SELECT id FROM {} t WHERE id BETWEEN $1 AND $2 AND {pending}",
                    journal.table()
                ))
                .bind(next)
                .bind(end)
                .fetch_all(self.pool())
                .await?;
                let waiting: HashSet<i64> = waiting.into_iter().collect();
                for row in &rows {
                    unseen.remove(&row.event_id);
                    match collected.entries.get(&row.event_id) {
                        Some(content) if *content == entry_content(journal, row) => {
                            result.matching += 1;
                        }
                        Some(_) => result.modified.push(row.event_id),
                        None if waiting.contains(&row.id) => {}
                        None => result.not_collected.push(row.event_id),
                    }
                }
                next = end + 1;
            }
        }
        let ended: HashMap<String, OffsetDateTime> = sqlx::query_as(
            "SELECT organization_id, data_purged_at FROM rmm.organization_contracts \
             WHERE data_purged_at IS NOT NULL",
        )
        .fetch_all(self.pool())
        .await?
        .into_iter()
        .collect();
        let horizon = OffsetDateTime::now_utc() - time::Duration::days(i64::from(retention_days));
        for event in unseen {
            let content = &collected.entries[&event];
            let text = |key: &str| content.get(key).and_then(Value::as_str);
            let occurred =
                text("occurred_at").and_then(|at| OffsetDateTime::parse(at, &Rfc3339).ok());
            let contract = text("organization_id").and_then(|org| ended.get(org));
            let explained = occurred
                .is_some_and(|at| at < horizon || contract.is_some_and(|purged| at <= *purged));
            if explained {
                result.purged += 1;
            } else {
                result.not_in_database.push(event);
            }
        }
        result.not_in_database.sort();
        Ok(result)
    }
}

/// Messages relus chez le collecteur.
#[derive(Debug, Clone, Default)]
pub struct Collected {
    /// Contenus par suite puis par numéro.
    streams: BTreeMap<Uuid, BTreeMap<i64, Map<String, Value>>>,
    /// Entrées par identifiant, sans suite ni numéro.
    entries: HashMap<Uuid, Map<String, Value>>,
    missing: Vec<Uuid>,
    repeated: u64,
    conflicts: Vec<String>,
    unreadable: Vec<usize>,
}

impl Collected {
    /// Lit un fichier du collecteur : un message par ligne, avec ou sans en-tête syslog devant l'objet JSON.
    /// Une ligne qui n'est pas un message de l'envoi est comptée illisible, jamais ignorée.
    pub fn parse(text: &str) -> Self {
        let mut collected = Self::default();
        for (index, line) in text.lines().enumerate() {
            if line.trim().is_empty() {
                continue;
            }
            if collected.push(line).is_none() {
                collected.unreadable.push(index + 1);
            }
        }
        collected
    }

    fn push(&mut self, line: &str) -> Option<()> {
        let start = line.find('{')?;
        let mut content = serde_json::Deserializer::from_str(&line[start..])
            .into_iter::<Map<String, Value>>()
            .next()?
            .ok()?;
        let id = |value: Value| Uuid::parse_str(value.as_str()?).ok();
        let stream = id(content.remove("stream")?)?;
        let seq = content.remove("seq")?.as_i64()?;
        let event = id(content.get("event_id")?.clone())?;
        let missing = match content.get("kind")?.as_str()? {
            "entry" => false,
            "missing" => true,
            _ => return None,
        };
        let known = self.streams.entry(stream).or_default();
        match known.get(&seq) {
            Some(same) if *same == content => {
                self.repeated += 1;
                return Some(());
            }
            // Reçue sans être confirmée, puis effacée (fin de contrat) : le numéro est revenu en `missing`.
            // Le collecteur a l'original ; son absence de la base se contrôle comme pour toute entrée.
            Some(first)
                if missing
                    && first.get("kind") == Some(&json!("entry"))
                    && first.get("event_id") == content.get("event_id") =>
            {
                self.repeated += 1;
                return Some(());
            }
            Some(_) => {
                self.conflicts.push(format!(
                    "suite {stream}, numéro {seq} : deux contenus différents"
                ));
                return Some(());
            }
            None => {
                known.insert(seq, content.clone());
            }
        }
        if missing {
            self.missing.push(event);
            return Some(());
        }
        match self.entries.get(&event) {
            Some(same) if *same == content => self.repeated += 1,
            Some(_) => self
                .conflicts
                .push(format!("entrée {event} : deux contenus différents")),
            None => {
                self.entries.insert(event, content);
            }
        }
        Some(())
    }

    /// Contrôles qui ne demandent pas la base : le destinataire peut les refaire seul.
    pub fn check(&self) -> Comparison {
        let mut gaps = Vec::new();
        for (stream, seqs) in &self.streams {
            let mut expected = None;
            for seq in seqs.keys() {
                if let Some(expected) = expected
                    && *seq > expected
                {
                    gaps.push(format!(
                        "suite {stream} : numéros {expected} à {} absents",
                        seq - 1
                    ));
                }
                expected = Some(seq + 1);
            }
        }
        Comparison {
            first_seqs: self
                .streams
                .iter()
                .filter_map(|(stream, seqs)| Some((*stream, *seqs.keys().next()?)))
                .collect(),
            entries: self.entries.len(),
            repeated: self.repeated,
            gaps,
            conflicts: self.conflicts.clone(),
            unreadable: self.unreadable.clone(),
            missing: self.missing.clone(),
            ..Comparison::default()
        }
    }
}

/// Résultat d'une comparaison.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Comparison {
    /// Entrées distinctes lues chez le collecteur.
    pub entries: usize,
    /// Entrées identiques des deux côtés.
    pub matching: u64,
    /// Messages reçus plusieurs fois, contenu identique : attendu après une coupure.
    pub repeated: u64,
    /// Premier numéro lu de chaque suite : au-dessus de 1, le fichier ne commence pas au début.
    pub first_seqs: Vec<(Uuid, i64)>,
    pub gaps: Vec<String>,
    pub conflicts: Vec<String>,
    /// Lignes illisibles (numéros), souvent un message coupé par le collecteur.
    pub unreadable: Vec<usize>,
    /// Entrées annoncées disparues avant leur envoi, que le collecteur n'a pas.
    pub missing: Vec<Uuid>,
    /// Entrées dont le contenu en base n'est plus celui qui a été envoyé.
    pub modified: Vec<Uuid>,
    /// Entrées reçues par le collecteur, absentes de la base sans qu'une purge l'explique.
    pub not_in_database: Vec<Uuid>,
    /// Entrées absentes de la base parce que leur rétention ou le contrat de leur organisation est échu.
    pub purged: u64,
    /// Entrées de la base, dans la période du fichier, que le collecteur n'a pas.
    pub not_collected: Vec<Uuid>,
    /// Messages confirmés après le dernier du fichier : normal si le fichier a été extrait avant.
    pub confirmed_after_file: i64,
}

impl Comparison {
    /// Aucun écart à expliquer.
    pub fn is_clean(&self) -> bool {
        self.gaps.is_empty()
            && self.conflicts.is_empty()
            && self.unreadable.is_empty()
            && self.missing.is_empty()
            && self.modified.is_empty()
            && self.not_in_database.is_empty()
            && self.not_collected.is_empty()
    }
}

/// Erreur de verrou de l'activation : une écriture longue tenait un journal, à relancer.
pub fn is_lock_timeout(error: &Error) -> bool {
    matches!(error, Error::Database(source)
        if source.as_database_error().and_then(|e| e.code()).as_deref() == Some("55P03"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(target: Option<(&str, &str)>, details: Value) -> EntryRow {
        EntryRow {
            id: 7,
            event_id: Uuid::from_u128(7),
            organization_id: Some("org-1".into()),
            occurred_at: OffsetDateTime::UNIX_EPOCH,
            recorded_at: None,
            actor_kind: "user".into(),
            actor_id: "usr-1".into(),
            action: "test.event".into(),
            target_kind: target.map(|(kind, _)| kind.into()),
            target_id: target.map(|(_, id)| id.into()),
            outcome: "success".into(),
            source_ip: None,
            details,
        }
    }

    fn line(stream: Uuid, seq: i64, event: u128, action: &str) -> String {
        let mut row = row(None, json!({}));
        row.event_id = Uuid::from_u128(event);
        row.action = action.into();
        format!(
            "<110>1 - - rmm-server - audit - {}",
            numbered(entry_content(Journal::Organization, &row), stream, seq)
        )
    }

    #[test]
    fn la_machine_la_personne_representee_et_l_operation_ont_leur_champ() {
        let content = entry_content(
            Journal::Organization,
            &row(
                Some(("machine", "m-1")),
                json!({ "session_id": "s-1", "impersonatedUserId": "usr-2" }),
            ),
        );
        assert_eq!(content["machine_id"], "m-1");
        assert_eq!(content["correlation_id"], "s-1");
        assert_eq!(content["on_behalf_of"], "usr-2");
        assert_eq!(content["schema"], SCHEMA_VERSION);

        let job = entry_content(
            Journal::Organization,
            &row(Some(("command_job", "j-1")), json!({ "machine_id": "m-2" })),
        );
        assert_eq!(job["correlation_id"], "j-1");
        assert_eq!(job["machine_id"], "m-2");
        assert_eq!(job["on_behalf_of"], Value::Null);
    }

    #[test]
    fn une_entree_recue_puis_annoncee_disparue_n_est_pas_une_contradiction() {
        let stream = Uuid::from_u128(1);
        let missing = |event: u128| {
            numbered(
                missing_content("organization", 7, Uuid::from_u128(event)),
                stream,
                1,
            )
        };
        let entry = line(stream, 1, 10, "a");
        let result = Collected::parse(&format!("{entry}\n{}", missing(10))).check();
        assert!(result.is_clean(), "{result:?}");
        assert_eq!((result.entries, result.repeated), (1, 1));
        // Une autre entrée sous le même numéro reste une contradiction.
        let result = Collected::parse(&format!("{entry}\n{}", missing(11))).check();
        assert_eq!(result.conflicts.len(), 1);
    }

    #[test]
    fn un_message_tient_sur_une_ligne_ascii_et_se_relit_a_l_identique() {
        let details = json!({ "script": "echo « été »\r\n\u{1F600}\u{0}" });
        let content = entry_content(Journal::Organization, &row(None, details.clone()));
        let body = numbered(content.clone(), Uuid::from_u128(1), 1);
        assert!(body.is_ascii());
        assert!(!body.chars().any(|c| c.is_ascii_control()), "{body}");
        let collected = Collected::parse(&body);
        assert_eq!(collected.entries[&Uuid::from_u128(7)], content);
        assert_eq!(collected.entries[&Uuid::from_u128(7)]["details"], details);
    }

    #[test]
    fn les_trous_et_les_conflits_se_voient_sans_la_base() {
        let stream = Uuid::from_u128(1);
        let clean = [
            line(stream, 1, 1, "a.b"),
            line(stream, 2, 2, "a.b"),
            line(stream, 2, 2, "a.b"),
        ]
        .join("\n");
        let check = Collected::parse(&clean).check();
        assert!(check.is_clean(), "{check:?}");
        assert_eq!((check.entries, check.repeated), (2, 1));

        let gap = [line(stream, 1, 1, "a.b"), line(stream, 4, 4, "a.b")].join("\n");
        let check = Collected::parse(&gap).check();
        assert_eq!(check.gaps.len(), 1);
        assert!(check.gaps[0].contains("2 à 3"), "{:?}", check.gaps);

        let conflict = [line(stream, 1, 1, "a.b"), line(stream, 1, 2, "a.b")].join("\n");
        assert_eq!(Collected::parse(&conflict).check().conflicts.len(), 1);

        // Même entrée sous un autre numéro (base restaurée) : répétition si le contenu est le même.
        let again = Uuid::from_u128(2);
        let resent = [line(stream, 5, 1, "a.b"), line(again, 1, 1, "a.b")].join("\n");
        let check = Collected::parse(&resent).check();
        assert!(check.is_clean(), "{check:?}");
        assert_eq!(check.repeated, 1);
        let altered = [line(stream, 5, 1, "a.b"), line(again, 1, 1, "a.c")].join("\n");
        assert_eq!(Collected::parse(&altered).check().conflicts.len(), 1);
    }

    #[test]
    fn une_ligne_coupee_est_signalee() {
        let full = line(Uuid::from_u128(1), 1, 1, "a.b");
        let cut = &full[..full.len() - 10];
        let check = Collected::parse(&format!("{cut}\n\nbonjour\n")).check();
        assert_eq!(check.unreadable, [1, 3]);
        assert!(!check.is_clean());
    }
}
