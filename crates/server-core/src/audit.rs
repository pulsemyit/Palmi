//! Journal d'audit (S8, C5).
//!
//! Deux journaux : celui de chaque **organisation** (`rmm.audit_log`, cloisonné, lu au travers d'une
//! [`OrgScope`]) et celui de l'**instance** (`rmm.instance_audit_log`) pour les actions de compte et
//! d'instance qui n'ont pas d'organisation, lu seulement par un [`InstanceAuditor`] (ADR 0011).
//!
//! Une écriture sensible enregistre son entrée **dans la même transaction** que l'action (voir
//! `WriteTx::commit`) : pas d'action sans trace, pas de trace d'une action annulée. Les lectures
//! sensibles (journal *Security*, ouverture d'une prise en main) et les refus s'enregistrent par
//! [`Database::record_audit`]. Le journal est en ajout seul (déclencheur en base) ; seule la purge
//! de rétention supprime.

use std::net::IpAddr;
use std::str::FromStr;
use std::time::Duration;

use serde_json::Value;
use sqlx::pool::PoolConnection;
use sqlx::{Connection as _, PgConnection, PgPool, Postgres, Transaction};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::db::Database;
use crate::error::{Result, unexpected};
use crate::metrics;
use crate::page::{Page, PageRequest};
use crate::scope::{Actor, Channel, GlobalRole, OrgId, OrgScope};

/// Issue d'une action journalisée.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Success,
    Failure,
    /// Refusée par l'autorisation ou par la liste d'IP.
    Denied,
}

impl Outcome {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Success => "success",
            Self::Failure => "failure",
            Self::Denied => "denied",
        }
    }

    fn parse(value: &str) -> Result<Self> {
        match value {
            "success" => Ok(Self::Success),
            "failure" => Ok(Self::Failure),
            "denied" => Ok(Self::Denied),
            other => Err(unexpected("audit_log.outcome", other)),
        }
    }
}

/// Événement à journaliser. L'acteur, l'organisation et l'IP source viennent de la portée.
#[derive(Debug, Clone, PartialEq)]
pub struct AuditEvent {
    pub action: &'static str,
    pub target_kind: Option<&'static str>,
    pub target_id: Option<String>,
    pub outcome: Outcome,
    pub details: Value,
}

impl AuditEvent {
    /// Action réussie, sans cible ni détail. `action` est un nom stable, ex. `"machine.disable"`.
    pub fn new(action: &'static str) -> Self {
        Self {
            action,
            target_kind: None,
            target_id: None,
            outcome: Outcome::Success,
            details: Value::Object(serde_json::Map::new()),
        }
    }

    pub fn target(mut self, kind: &'static str, id: impl ToString) -> Self {
        self.target_kind = Some(kind);
        self.target_id = Some(id.to_string());
        self
    }

    pub fn outcome(mut self, outcome: Outcome) -> Self {
        self.outcome = outcome;
        self
    }

    pub fn details(mut self, details: Value) -> Self {
        self.details = details;
        self
    }
}

/// Filtres de lecture du journal. Tous facultatifs, combinés par « et ».
#[derive(Debug, Clone, Default)]
pub struct AuditFilter {
    /// Action exacte (`machine.disable`) ou famille (`machine.` : toutes les actions qui commencent
    /// ainsi).
    pub action: Option<String>,
    pub actor_id: Option<String>,
    pub target_kind: Option<String>,
    pub target_id: Option<String>,
    pub outcome: Option<Outcome>,
    pub since: Option<OffsetDateTime>,
    pub until: Option<OffsetDateTime>,
    /// Canal de la requête (`mcp` : entrées des agents IA, `details.via`). Journal des
    /// organisations seulement : le journal de l'instance n'a pas de canal.
    pub via: Option<String>,
}

/// Sélection filtrée du journal d'une organisation, commune à la liste et à l'export : les
/// paramètres `$1` à `$10`, puis l'ordre. `LIMIT` et `OFFSET` restent à l'appelant.
macro_rules! org_audit_sql {
    ($tail:literal) => {
        concat!(
            "SELECT id, event_id, organization_id, occurred_at, actor_kind, actor_id, action, \
             target_kind, target_id, outcome, host(source_ip) AS source_ip, details \
             FROM rmm.audit_log WHERE organization_id = $1 \
             AND ($2::text IS NULL OR action = $2) \
             AND ($3::text IS NULL OR action LIKE $3 ESCAPE '\\') \
             AND ($4::text IS NULL OR actor_id = $4) \
             AND ($5::text IS NULL OR target_kind = $5) \
             AND ($6::text IS NULL OR target_id = $6) \
             AND ($7::text IS NULL OR outcome = $7) \
             AND ($8::timestamptz IS NULL OR occurred_at >= $8) \
             AND ($9::timestamptz IS NULL OR occurred_at < $9) \
             AND ($10::text IS NULL OR details->>'via' = $10) \
             ORDER BY occurred_at DESC, id DESC",
            $tail
        )
    };
}

/// Lie les paramètres `$1` à `$10` de `org_audit_sql!`.
fn bind_org_filter<'q>(
    query: sqlx::query::QueryAs<'q, sqlx::Postgres, AuditRow, sqlx::postgres::PgArguments>,
    scope: &'q OrgScope,
    filter: &'q AuditFilter,
) -> sqlx::query::QueryAs<'q, sqlx::Postgres, AuditRow, sqlx::postgres::PgArguments> {
    let action_prefix = filter
        .action
        .as_deref()
        .filter(|a| a.ends_with('.'))
        .map(|a| format!("{}%", crate::repo::machines::like_escape(a)));
    let action_exact = filter.action.as_deref().filter(|a| !a.ends_with('.'));
    query
        .bind(scope.org_id().as_str())
        .bind(action_exact)
        .bind(action_prefix)
        .bind(filter.actor_id.as_deref())
        .bind(filter.target_kind.as_deref())
        .bind(filter.target_id.as_deref())
        .bind(filter.outcome.map(Outcome::as_str))
        .bind(filter.since)
        .bind(filter.until)
        .bind(filter.via.as_deref())
}

/// Résultat d'une lecture pour l'export : tout ce que le filtre retient, ou rien.
#[derive(Debug, Clone, PartialEq)]
pub enum AuditExport {
    Entries(Vec<AuditEntry>),
    /// Plus d'entrées que la limite : aucune n'est rendue, jamais une liste coupée.
    TooManyRecords,
    /// Volume des entrées au-delà de la borne d'octets.
    TooLarge,
}

/// Volume forfaitaire d'une entrée hors de ses détails (dates, identifiants, action, adresse).
const ENTRY_FIXED_BYTES: i64 = 256;

/// Entrée lue dans le journal.
#[derive(Debug, Clone, PartialEq)]
pub struct AuditEntry {
    pub id: i64,
    /// Identifiant unique et stable, le même chez le collecteur externe (ADR 0045).
    pub event_id: Uuid,
    pub organization_id: OrgId,
    pub occurred_at: OffsetDateTime,
    /// `user`, `system` ou `agent`.
    pub actor_kind: String,
    pub actor_id: String,
    pub action: String,
    pub target_kind: Option<String>,
    pub target_id: Option<String>,
    pub outcome: Outcome,
    pub source_ip: Option<IpAddr>,
    pub details: Value,
}

#[derive(sqlx::FromRow)]
struct AuditRow {
    id: i64,
    event_id: Uuid,
    organization_id: String,
    occurred_at: OffsetDateTime,
    actor_kind: String,
    actor_id: String,
    action: String,
    target_kind: Option<String>,
    target_id: Option<String>,
    outcome: String,
    source_ip: Option<String>,
    details: Value,
}

impl TryFrom<AuditRow> for AuditEntry {
    type Error = crate::Error;

    fn try_from(row: AuditRow) -> Result<Self> {
        let source_ip = row
            .source_ip
            .map(|ip| IpAddr::from_str(&ip).map_err(|_| unexpected("audit_log.source_ip", &ip)))
            .transpose()?;
        Ok(Self {
            id: row.id,
            event_id: row.event_id,
            organization_id: OrgId::new(row.organization_id)?,
            occurred_at: row.occurred_at,
            actor_kind: row.actor_kind,
            actor_id: row.actor_id,
            action: row.action,
            target_kind: row.target_kind,
            target_id: row.target_id,
            outcome: Outcome::parse(&row.outcome)?,
            source_ip,
            details: row.details,
        })
    }
}

/// Détails écrits dans le journal : ceux de l'événement, plus le canal de la portée quand ce n'est
/// pas la console (`via`, `client_id`, `client_name`). Les entrées de la console sont inchangées.
fn details_with_channel(channel: &Channel, details: &Value) -> Value {
    let Channel::Mcp {
        client_id,
        client_name,
    } = channel
    else {
        return details.clone();
    };
    let mut map = match details {
        Value::Object(map) => map.clone(),
        Value::Null => serde_json::Map::new(),
        other => {
            let mut map = serde_json::Map::new();
            map.insert("value".to_owned(), other.clone());
            map
        }
    };
    map.insert("via".to_owned(), Value::from("mcp"));
    map.insert("client_id".to_owned(), Value::from(client_id.as_str()));
    if let Some(name) = client_name {
        map.insert("client_name".to_owned(), Value::from(name.as_str()));
    }
    Value::Object(map)
}

pub(crate) async fn insert(
    conn: &mut PgConnection,
    scope: &OrgScope,
    event: &AuditEvent,
) -> Result<()> {
    let details = details_with_channel(scope.channel(), &event.details);
    let written = sqlx::query(
        "INSERT INTO rmm.audit_log \
         (organization_id, actor_kind, actor_id, action, target_kind, target_id, outcome, \
          source_ip, details) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::inet, $9)",
    )
    .bind(scope.org_id().as_str())
    .bind(scope.actor().kind())
    .bind(scope.actor().id())
    .bind(event.action)
    .bind(event.target_kind)
    .bind(event.target_id.as_deref())
    .bind(event.outcome.as_str())
    .bind(scope.source_ip().map(|ip| ip.to_string()))
    .bind(&details)
    .execute(conn)
    .await;
    observe(event, written)
}

/// Écrit plusieurs entrées en une requête, dans l'ordre donné. Chacune est celle qu'aurait écrite
/// [`insert`] : numéro, identifiant et dates viennent des valeurs par défaut de la table, calculées
/// ligne à ligne après le tri, et l'envoi au collecteur d'un déclencheur par ligne (ADR 0045).
pub(crate) async fn insert_many(
    conn: &mut PgConnection,
    scope: &OrgScope,
    events: &[AuditEvent],
) -> Result<()> {
    if events.is_empty() {
        return Ok(());
    }
    let actions: Vec<&str> = events.iter().map(|e| e.action).collect();
    let target_kinds: Vec<Option<&str>> = events.iter().map(|e| e.target_kind).collect();
    let target_ids: Vec<Option<&str>> = events.iter().map(|e| e.target_id.as_deref()).collect();
    let outcomes: Vec<&str> = events.iter().map(|e| e.outcome.as_str()).collect();
    let details: Vec<String> = events
        .iter()
        .map(|e| details_with_channel(scope.channel(), &e.details).to_string())
        .collect();
    let written = sqlx::query(
        "INSERT INTO rmm.audit_log \
         (organization_id, actor_kind, actor_id, action, target_kind, target_id, outcome, \
          source_ip, details) \
         SELECT $1, $2, $3, e.action, e.target_kind, e.target_id, e.outcome, $4::inet, \
                e.details::jsonb \
         FROM unnest($5::text[], $6::text[], $7::text[], $8::text[], $9::text[]) \
              WITH ORDINALITY AS e(action, target_kind, target_id, outcome, details, position) \
         ORDER BY e.position",
    )
    .bind(scope.org_id().as_str())
    .bind(scope.actor().kind())
    .bind(scope.actor().id())
    .bind(scope.source_ip().map(|ip| ip.to_string()))
    .bind(&actions)
    .bind(&target_kinds)
    .bind(&target_ids)
    .bind(&outcomes)
    .bind(&details)
    .execute(conn)
    .await;
    if let Err(error) = written {
        metrics::AUDIT_WRITE_FAILURES.inc(&[]);
        return Err(error.into());
    }
    for event in events {
        observe_written(event);
    }
    Ok(())
}

/// Écrit une entrée du journal de l'instance.
pub(crate) async fn insert_instance(
    conn: &mut PgConnection,
    actor: &Actor,
    source_ip: Option<IpAddr>,
    event: &AuditEvent,
) -> Result<()> {
    let written = sqlx::query(
        "INSERT INTO rmm.instance_audit_log \
         (actor_kind, actor_id, action, target_kind, target_id, outcome, source_ip, details) \
         VALUES ($1, $2, $3, $4, $5, $6, $7::inet, $8)",
    )
    .bind(actor.kind())
    .bind(actor.id())
    .bind(event.action)
    .bind(event.target_kind)
    .bind(event.target_id.as_deref())
    .bind(event.outcome.as_str())
    .bind(source_ip.map(|ip| ip.to_string()))
    .bind(&event.details)
    .execute(conn)
    .await;
    observe(event, written)
}

/// Compte ce que l'exploitant doit surveiller (ADR 0045, « Alertes ») : une écriture d'audit en échec, et
/// les entrées qui signalent elles-mêmes une dégradation.
fn observe(
    event: &AuditEvent,
    written: std::result::Result<sqlx::postgres::PgQueryResult, sqlx::Error>,
) -> Result<()> {
    if let Err(error) = written {
        metrics::AUDIT_WRITE_FAILURES.inc(&[]);
        return Err(error.into());
    }
    observe_written(event);
    Ok(())
}

/// Compte une entrée écrite qui signale elle-même une dégradation.
fn observe_written(event: &AuditEvent) {
    let notable = match event.action {
        "terminal.recording.degraded" | "audit.denials_throttled" => true,
        crate::repo::retention::RETENTION_PURGE_ACTION => event.outcome == Outcome::Failure,
        _ => false,
    };
    if notable {
        metrics::AUDIT_WARNINGS.inc(&[event.action]);
    }
}

/// Période à laquelle PostgreSQL vérifie qu'une lecture longue a encore un client : une session
/// abandonnée lui survit au plus ce temps.
pub const ABANDONED_READ_CHECK: Duration = Duration::from_secs(1);

/// Connexion d'une lecture longue. Abandonnée en route (client parti), elle est fermée au lieu d'être
/// rendue au pool : sqlx attendrait sinon la fin de la requête, et une suite d'abandons occuperait
/// toutes les connexions.
pub(crate) struct AbandonableRead {
    conn: PoolConnection<Postgres>,
    finished: bool,
}

impl AbandonableRead {
    pub(crate) async fn open(pool: &PgPool) -> Result<Self> {
        Ok(Self {
            conn: pool.acquire().await?,
            finished: false,
        })
    }

    /// Transaction en lecture seule, sur un seul instantané. PostgreSQL ne constate une connexion
    /// fermée qu'en écrivant : le réglage posé ici arrête aussi un compte ou un tri dont personne
    /// n'attend plus le résultat.
    pub(crate) async fn begin(&mut self) -> Result<Transaction<'_, Postgres>> {
        let mut tx = self.conn.begin().await?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            .execute(&mut *tx)
            .await?;
        let check = format!(
            "SET LOCAL client_connection_check_interval = {}",
            ABANDONED_READ_CHECK.as_millis()
        );
        set_if_supported(&mut tx, &check).await?;
        Ok(tx)
    }

    /// Lecture menée à son terme : la connexion revient au pool.
    pub(crate) fn finish(mut self) {
        self.finished = true;
    }
}

/// Pose un réglage dont la transaction peut se passer : refusé par PostgreSQL (version ou système sans
/// ce réglage), il est ignoré et la transaction continue. Le point de reprise évite que le refus
/// l'annule.
pub(crate) async fn set_if_supported(tx: &mut PgConnection, setting: &str) -> Result<()> {
    let mut attempt = tx.begin().await?;
    let applied = sqlx::query(setting).execute(&mut *attempt).await;
    match applied {
        Ok(_) => attempt.commit().await?,
        Err(sqlx::Error::Database(error)) => {
            attempt.rollback().await?;
            tracing::warn!(%error, setting, "réglage refusé par PostgreSQL : lecture sans lui");
        }
        Err(error) => return Err(error.into()),
    }
    Ok(())
}

impl Drop for AbandonableRead {
    fn drop(&mut self) {
        if !self.finished {
            self.conn.close_on_drop();
        }
    }
}

/// Lecture de [`Database::export_audit`], dans une transaction de `reader`.
async fn read_export(
    reader: &mut AbandonableRead,
    scope: &OrgScope,
    filter: &AuditFilter,
    max_records: u32,
    max_bytes: usize,
) -> Result<AuditExport> {
    let mut tx = reader.begin().await?;
    // Mesure avant lecture : la mémoire reste bornée quel que soit le volume des détails.
    // La ligne en trop (`max_records + 1`) signale le dépassement.
    let action_prefix = filter
        .action
        .as_deref()
        .filter(|a| a.ends_with('.'))
        .map(|a| format!("{}%", crate::repo::machines::like_escape(a)));
    let action_exact = filter.action.as_deref().filter(|a| !a.ends_with('.'));
    let (records, details_bytes): (i64, i64) = sqlx::query_as(concat!(
        "SELECT count(*), coalesce(sum(octet_length(selected.details::text)), 0)::bigint \
         FROM (",
        org_audit_sql!(" LIMIT $11"),
        ") AS selected"
    ))
    .bind(scope.org_id().as_str())
    .bind(action_exact)
    .bind(action_prefix)
    .bind(filter.actor_id.as_deref())
    .bind(filter.target_kind.as_deref())
    .bind(filter.target_id.as_deref())
    .bind(filter.outcome.map(Outcome::as_str))
    .bind(filter.since)
    .bind(filter.until)
    .bind(filter.via.as_deref())
    .bind(i64::from(max_records) + 1)
    .fetch_one(&mut *tx)
    .await?;
    if records > i64::from(max_records) {
        return Ok(AuditExport::TooManyRecords);
    }
    let bytes = details_bytes.saturating_add(records.saturating_mul(ENTRY_FIXED_BYTES));
    if usize::try_from(bytes).unwrap_or(usize::MAX) > max_bytes {
        return Ok(AuditExport::TooLarge);
    }
    let rows: Vec<AuditRow> =
        bind_org_filter(sqlx::query_as(org_audit_sql!(" LIMIT $11")), scope, filter)
            .bind(i64::from(max_records))
            .fetch_all(&mut *tx)
            .await?;
    tx.commit().await?;
    let entries = rows
        .into_iter()
        .map(AuditEntry::try_from)
        .collect::<Result<Vec<_>>>()?;
    Ok(AuditExport::Entries(entries))
}

impl Database {
    /// Enregistre un événement qui n'accompagne pas une écriture : lecture sensible, refus.
    pub async fn record_audit(&self, scope: &OrgScope, event: AuditEvent) -> Result<()> {
        let mut conn = self.pool().acquire().await?;
        insert(&mut conn, scope, &event).await
    }

    /// Journal de l'organisation de la portée, du plus récent au plus ancien.
    pub async fn list_audit(
        &self,
        scope: &OrgScope,
        page: PageRequest,
    ) -> Result<Page<AuditEntry>> {
        self.list_audit_filtered(scope, &AuditFilter::default(), page)
            .await
    }

    /// Journal de l'organisation de la portée, filtré, du plus récent au plus ancien.
    pub async fn list_audit_filtered(
        &self,
        scope: &OrgScope,
        filter: &AuditFilter,
        page: PageRequest,
    ) -> Result<Page<AuditEntry>> {
        let rows: Vec<AuditRow> = bind_org_filter(
            sqlx::query_as(org_audit_sql!(" LIMIT $11 OFFSET $12")),
            scope,
            filter,
        )
        .bind(page.sql_limit())
        .bind(page.sql_offset())
        .fetch_all(self.pool())
        .await?;
        let entries = rows
            .into_iter()
            .map(AuditEntry::try_from)
            .collect::<Result<Vec<_>>>()?;
        Ok(page.into_page(entries))
    }

    /// Toutes les entrées que le filtre retient, du plus récent au plus ancien, pour l'export :
    /// au plus `max_records` entrées et `max_bytes` octets, sinon rien. Le compte et la lecture
    /// voient le même instantané (transaction `REPEATABLE READ`) : une entrée écrite pendant
    /// l'export n'en fait ni manquer ni doubler une autre.
    pub async fn export_audit(
        &self,
        scope: &OrgScope,
        filter: &AuditFilter,
        max_records: u32,
        max_bytes: usize,
    ) -> Result<AuditExport> {
        let mut reader = AbandonableRead::open(self.pool()).await?;
        let read = read_export(&mut reader, scope, filter, max_records, max_bytes).await;
        reader.finished = true;
        read
    }

    /// Noms des machines de l'organisation parmi `ids`, retirées du parc comprises : la cible des
    /// entrées exportées.
    pub async fn audit_machine_names(
        &self,
        scope: &OrgScope,
        ids: &[Uuid],
    ) -> Result<std::collections::HashMap<Uuid, String>> {
        let rows: Vec<(Uuid, String)> = sqlx::query_as(
            "SELECT id, hostname FROM rmm.machines WHERE organization_id = $1 AND id = ANY($2)",
        )
        .bind(scope.org_id().as_str())
        .bind(ids)
        .fetch_all(self.pool())
        .await?;
        Ok(rows.into_iter().collect())
    }

    /// Supprime, toutes organisations confondues et dans le journal de l'instance, les entrées plus
    /// vieilles que la rétention (`RMM_AUDIT_RETENTION_DAYS`). Maintenance système : elle ne rend
    /// aucune donnée. Rend le nombre d'entrées supprimées.
    pub async fn purge_audit_older_than(&self, retention_days: u32) -> Result<u64> {
        use crate::repo::retention::{AUDIT_LOG, INSTANCE_AUDIT_LOG, PurgeMode};
        let organizations = self
            .history_rule(&AUDIT_LOG, retention_days, PurgeMode::Apply)
            .await?;
        let instance = self
            .history_rule(&INSTANCE_AUDIT_LOG, retention_days, PurgeMode::Apply)
            .await?;
        Ok(organizations + instance)
    }

    /// Journalise une action de compte ou d'instance, **hors de toute organisation** (connexion,
    /// mot de passe, administration des utilisateurs…). Une action dans une organisation va dans
    /// le journal de celle-ci ([`Database::record_audit`]), jamais ici.
    pub async fn record_instance_audit(
        &self,
        actor: &Actor,
        source_ip: Option<IpAddr>,
        event: AuditEvent,
    ) -> Result<()> {
        let mut conn = self.pool().acquire().await?;
        insert_instance(&mut conn, actor, source_ip, &event).await
    }

    /// Journal de l'instance, filtré, du plus récent au plus ancien. Réservé à l'[`InstanceAuditor`]
    /// : aucune [`OrgScope`] n'y mène.
    pub async fn list_instance_audit(
        &self,
        _auditor: &InstanceAuditor,
        filter: &AuditFilter,
        page: PageRequest,
    ) -> Result<Page<InstanceAuditEntry>> {
        let action_prefix = filter
            .action
            .as_deref()
            .filter(|a| a.ends_with('.'))
            .map(|a| format!("{}%", crate::repo::machines::like_escape(a)));
        let action_exact = filter.action.as_deref().filter(|a| !a.ends_with('.'));
        let rows: Vec<InstanceAuditRow> = sqlx::query_as(
            "SELECT id, event_id, occurred_at, actor_kind, actor_id, action, target_kind, target_id, \
             outcome, host(source_ip) AS source_ip, details \
             FROM rmm.instance_audit_log WHERE true \
             AND ($1::text IS NULL OR action = $1) \
             AND ($2::text IS NULL OR action LIKE $2 ESCAPE '\\') \
             AND ($3::text IS NULL OR actor_id = $3) \
             AND ($4::text IS NULL OR target_kind = $4) \
             AND ($5::text IS NULL OR target_id = $5) \
             AND ($6::text IS NULL OR outcome = $6) \
             AND ($7::timestamptz IS NULL OR occurred_at >= $7) \
             AND ($8::timestamptz IS NULL OR occurred_at < $8) \
             ORDER BY occurred_at DESC, id DESC LIMIT $9 OFFSET $10",
        )
        .bind(action_exact)
        .bind(action_prefix)
        .bind(filter.actor_id.as_deref())
        .bind(filter.target_kind.as_deref())
        .bind(filter.target_id.as_deref())
        .bind(filter.outcome.map(Outcome::as_str))
        .bind(filter.since)
        .bind(filter.until)
        .bind(page.sql_limit())
        .bind(page.sql_offset())
        .fetch_all(self.pool())
        .await?;
        let entries = rows
            .into_iter()
            .map(InstanceAuditEntry::try_from)
            .collect::<Result<Vec<_>>>()?;
        Ok(page.into_page(entries))
    }
}

/// Droit de lire le journal de l'instance : l'administrateur de l'instance (rôle global, vérifié
/// par la couche API à partir du jeton) ou le système. Ne se construit à partir d'aucune portée
/// d'organisation : un rôle d'organisation, propriétaire compris, n'y donne pas accès.
#[derive(Debug, Clone)]
pub struct InstanceAuditor(());

impl InstanceAuditor {
    /// Administrateur de l'instance, d'après le rôle global d'un jeton **déjà vérifié**.
    pub fn from_verified_global_role(role: GlobalRole) -> Option<Self> {
        (role == GlobalRole::Admin).then_some(Self(()))
    }

    /// Lecture par le système ou la CLI exécutée sur le serveur (jamais pour une requête réseau).
    pub fn system() -> Self {
        Self(())
    }
}

/// Entrée lue dans le journal de l'instance (sans organisation).
#[derive(Debug, Clone, PartialEq)]
pub struct InstanceAuditEntry {
    pub id: i64,
    /// Identifiant unique et stable, le même chez le collecteur externe (ADR 0045).
    pub event_id: Uuid,
    pub occurred_at: OffsetDateTime,
    /// `user`, `system` ou `agent`.
    pub actor_kind: String,
    pub actor_id: String,
    pub action: String,
    pub target_kind: Option<String>,
    pub target_id: Option<String>,
    pub outcome: Outcome,
    pub source_ip: Option<IpAddr>,
    pub details: Value,
}

#[derive(sqlx::FromRow)]
struct InstanceAuditRow {
    id: i64,
    event_id: Uuid,
    occurred_at: OffsetDateTime,
    actor_kind: String,
    actor_id: String,
    action: String,
    target_kind: Option<String>,
    target_id: Option<String>,
    outcome: String,
    source_ip: Option<String>,
    details: Value,
}

impl TryFrom<InstanceAuditRow> for InstanceAuditEntry {
    type Error = crate::Error;

    fn try_from(row: InstanceAuditRow) -> Result<Self> {
        let source_ip = row
            .source_ip
            .map(|ip| {
                IpAddr::from_str(&ip).map_err(|_| unexpected("instance_audit_log.source_ip", &ip))
            })
            .transpose()?;
        Ok(Self {
            id: row.id,
            event_id: row.event_id,
            occurred_at: row.occurred_at,
            actor_kind: row.actor_kind,
            actor_id: row.actor_id,
            action: row.action,
            target_kind: row.target_kind,
            target_id: row.target_id,
            outcome: Outcome::parse(&row.outcome)?,
            source_ip,
            details: row.details,
        })
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn une_entree_du_serveur_mcp_porte_son_canal_et_son_client() {
        let mcp = Channel::Mcp {
            client_id: "client-claude".to_owned(),
            client_name: None,
        };
        assert_eq!(
            details_with_channel(&mcp, &json!({ "capability": "view_audit" })),
            json!({ "capability": "view_audit", "via": "mcp", "client_id": "client-claude" })
        );
        let named = Channel::Mcp {
            client_id: "c1".to_owned(),
            client_name: Some("Claude".to_owned()),
        };
        assert_eq!(
            details_with_channel(&named, &Value::Null),
            json!({ "via": "mcp", "client_id": "c1", "client_name": "Claude" })
        );
    }

    #[test]
    fn une_entree_de_la_console_est_inchangee() {
        let details = json!({ "enabled": true });
        let written = details_with_channel(&Channel::Console, &details);
        assert_eq!(written, details);
        assert!(written.get("via").is_none());
    }
}
