//! Activité d'un appareil (issue #456) : ce qui a été fait sur une machine, du plus récent au plus
//! ancien, en une seule liste.
//!
//! # Deux sources, parce qu'aucune ne suffit
//!
//! - **Tables métier** pour les scripts, les paquets, les correctifs et les demandes d'aide. Le journal
//!   d'audit n'écrit qu'**une** entrée pour une action groupée, qui vise l'ordre
//!   (`command.run` → `command_job`) et non ses machines : filtré par machine, il oublierait un script
//!   lancé sur 40 appareils. Ces tables ont une ligne par machine.
//! - **Journal d'audit** pour les prises en main, les terminaux, les fichiers et les changements de
//!   groupe : il en est la seule trace, et chaque entrée y vise la machine.
//!
//! # Droits
//!
//! Le journal a son propre droit de lecture (`ViewAudit`). Il n'est lu que si
//! [`ActivityFilter::journal`] est vrai, ce que décide la couche API. Sans lui, la requête ne touche
//! pas `rmm.audit_log`, et une demande d'aide close (lisible par le seul journal) n'est pas rendue non
//! plus : seule l'est la demande ouverte, que la fiche montre déjà. Le texte écrit par l'utilisateur
//! n'est jamais rendu ici.
//!
//! # Session rejointe
//!
//! Le relais journalise l'arrivée de **chaque** spectateur (`*.join`), y compris celle de la personne qui
//! vient d'ouvrir la session. Une arrivée n'est donc rendue que si elle n'est pas celle de l'ouvreur, une
//! fois par personne et par session. Une personne qui rejoint la session de son propre agent IA compte :
//! elle porte le même identifiant, mais c'est elle qui regarde, et non l'agent.

use time::OffsetDateTime;
use uuid::Uuid;

use crate::db::Database;
use crate::error::{Result, unexpected};
use crate::ids::MachineId;
use crate::page::{Page, PageRequest};
use crate::repo::commands::{ResultOutcome, ResultStatus};
use crate::repo::deployments::TargetStatus;
use crate::scope::OrgScope;

/// Longueur maximale d'un libellé (première ligne d'un script, chemin d'un fichier).
const MAX_LABEL_CHARS: usize = 200;

/// Nature d'une activité.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ActivityKind {
    Script,
    RemoteControl,
    Terminal,
    File,
    Package,
    Patch,
    Group,
    HelpRequest,
}

impl ActivityKind {
    pub const ALL: [ActivityKind; 8] = [
        Self::Script,
        Self::RemoteControl,
        Self::Terminal,
        Self::File,
        Self::Package,
        Self::Patch,
        Self::Group,
        Self::HelpRequest,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Script => "script",
            Self::RemoteControl => "remote_control",
            Self::Terminal => "terminal",
            Self::File => "file",
            Self::Package => "package",
            Self::Patch => "patch",
            Self::Group => "group",
            Self::HelpRequest => "help_request",
        }
    }

    fn parse(value: &str) -> Result<Self> {
        Self::ALL
            .into_iter()
            .find(|kind| kind.as_str() == value)
            .ok_or_else(|| unexpected("activity.kind", value))
    }

    /// Nature lue **seulement** dans le journal d'audit : illisible sans le droit de le lire.
    pub fn needs_journal(self) -> bool {
        match self {
            Self::RemoteControl | Self::Terminal | Self::File | Self::Group => true,
            Self::Script | Self::Package | Self::Patch | Self::HelpRequest => false,
        }
    }
}

/// Qui est à l'origine de l'activité.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ActivityActor {
    User(String),
    /// Le planificateur (tâche planifiée) ou un autre service.
    System(String),
    /// L'utilisateur du poste, ou son agent.
    Device,
}

/// Geste précis, quand la nature ne suffit pas à le dire.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActivityAction {
    Upload,
    Download,
    Delete,
    CreateDirectory,
    /// Arrivée dans une prise en main ou un terminal ouvert par quelqu'un d'autre.
    Join,
    /// Redémarrage demandé depuis la fiche (#459).
    Reboot,
    /// Annulation, depuis la fiche, d'un redémarrage prévu.
    CancelReboot,
}

impl ActivityAction {
    fn parse(value: &str) -> Result<Self> {
        match value {
            "upload" => Ok(Self::Upload),
            "download" => Ok(Self::Download),
            "delete" => Ok(Self::Delete),
            "create_directory" => Ok(Self::CreateDirectory),
            "join" => Ok(Self::Join),
            "reboot" => Ok(Self::Reboot),
            "cancel_reboot" => Ok(Self::CancelReboot),
            other => Err(unexpected("activity.action", other)),
        }
    }
}

/// Issue de l'activité sur cette machine.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActivityOutcome {
    /// En file ou envoyée, pas encore commencée.
    Pending,
    Running,
    Succeeded,
    SucceededRebootRequired,
    Failed,
    /// Machine hors ligne : rien n'a été exécuté.
    Offline,
    Cancelled,
    NotApplicable,
    /// Session ouverte dont la fin n'est pas au journal : encore en cours, ou coupée par un arrêt
    /// brutal du serveur. Le journal ne permet pas de trancher.
    Unfinished,
    /// Demande d'aide encore ouverte.
    Open,
    /// Demande d'aide close.
    Closed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActivityEntry {
    pub kind: ActivityKind,
    /// Identifiant de l'activité, unique avec `kind` pour une machine.
    pub id: String,
    pub occurred_at: OffsetDateTime,
    pub actor: ActivityActor,
    /// Faite par un agent IA au nom de `actor`.
    pub via_ai: bool,
    pub action: Option<ActivityAction>,
    /// Première ligne du script, paquet et version, nom du déploiement, chemin, ou groupe.
    pub label: Option<String>,
    pub outcome: ActivityOutcome,
    /// Code de retour du script ou de l'installation.
    pub exit_code: Option<i32>,
    pub duration_ms: Option<u64>,
    pub execution_id: Option<Uuid>,
    pub deployment_id: Option<Uuid>,
    /// Enregistrement de la session terminal, s'il existe encore.
    pub recording_id: Option<Uuid>,
    /// Tâche planifiée dont le script est un passage, lancé par le planificateur ou à la main (#460).
    pub scheduled_task_id: Option<Uuid>,
}

/// Annulation d'un redémarrage que la console envoie à chaque système, au caractère près. Ces textes sont
/// tenus par l'API (`crates/server-api/src/reboot.rs`) ; absents, aucune annulation n'est reconnue.
#[derive(Debug, Clone, Copy, Default)]
pub struct RebootCancelScripts {
    pub windows: Option<&'static str>,
    pub linux: Option<&'static str>,
    pub macos: Option<&'static str>,
}

#[derive(Debug, Clone, Default)]
pub struct ActivityFilter {
    /// Lire aussi le journal d'audit : seulement pour qui a le droit de le lire (`ViewAudit`).
    pub journal: bool,
    pub kind: Option<ActivityKind>,
    /// Inclus.
    pub since: Option<OffsetDateTime>,
    /// Exclu.
    pub until: Option<OffsetDateTime>,
    pub reboot_cancel: RebootCancelScripts,
}

#[derive(sqlx::FromRow)]
struct ActivityRow {
    kind: String,
    id: String,
    occurred_at: OffsetDateTime,
    actor_kind: String,
    actor_id: String,
    via_ai: bool,
    action: Option<String>,
    label: Option<String>,
    status: String,
    exit_code: Option<i32>,
    duration_ms: Option<i64>,
    execution_id: Option<Uuid>,
    deployment_id: Option<Uuid>,
    recording_id: Option<Uuid>,
    scheduled_task_id: Option<Uuid>,
}

impl TryFrom<ActivityRow> for ActivityEntry {
    type Error = crate::Error;

    fn try_from(row: ActivityRow) -> Result<Self> {
        let kind = ActivityKind::parse(&row.kind)?;
        Ok(Self {
            kind,
            id: row.id,
            occurred_at: row.occurred_at,
            actor: match row.actor_kind.as_str() {
                "user" => ActivityActor::User(row.actor_id),
                "system" => ActivityActor::System(row.actor_id),
                "agent" => ActivityActor::Device,
                other => return Err(unexpected("activity.actor_kind", other)),
            },
            via_ai: row.via_ai,
            action: row
                .action
                .as_deref()
                .map(ActivityAction::parse)
                .transpose()?,
            label: row.label.as_deref().and_then(first_line),
            outcome: outcome(kind, &row.status, row.exit_code)?,
            exit_code: row.exit_code,
            duration_ms: row.duration_ms.and_then(|d| u64::try_from(d).ok()),
            execution_id: row.execution_id,
            deployment_id: row.deployment_id,
            recording_id: row.recording_id,
            scheduled_task_id: row.scheduled_task_id,
        })
    }
}

/// Première ligne non vide, bornée.
fn first_line(text: &str) -> Option<String> {
    let line = text.lines().map(str::trim).find(|line| !line.is_empty())?;
    Some(line.chars().take(MAX_LABEL_CHARS).collect())
}

/// Issue d'une ligne. Un script et un déploiement suivent la règle de leur propre écran
/// ([`ResultStatus::outcome`], [`TargetStatus`]).
fn outcome(kind: ActivityKind, status: &str, exit_code: Option<i32>) -> Result<ActivityOutcome> {
    match kind {
        ActivityKind::Script => {
            let status = ResultStatus::parse(status)?;
            Ok(match status.outcome(exit_code) {
                ResultOutcome::Succeeded => ActivityOutcome::Succeeded,
                ResultOutcome::Failed => ActivityOutcome::Failed,
                ResultOutcome::Active if status == ResultStatus::Running => {
                    ActivityOutcome::Running
                }
                ResultOutcome::Active => ActivityOutcome::Pending,
                ResultOutcome::Offline => ActivityOutcome::Offline,
                ResultOutcome::Cancelled => ActivityOutcome::Cancelled,
            })
        }
        ActivityKind::Package | ActivityKind::Patch => Ok(match TargetStatus::parse(status)? {
            TargetStatus::Pending => ActivityOutcome::Pending,
            TargetStatus::Running => ActivityOutcome::Running,
            TargetStatus::Succeeded => ActivityOutcome::Succeeded,
            TargetStatus::SucceededRebootRequired => ActivityOutcome::SucceededRebootRequired,
            TargetStatus::Failed => ActivityOutcome::Failed,
            TargetStatus::Offline => ActivityOutcome::Offline,
            TargetStatus::Cancelled => ActivityOutcome::Cancelled,
            TargetStatus::NotApplicable => ActivityOutcome::NotApplicable,
        }),
        ActivityKind::RemoteControl
        | ActivityKind::Terminal
        | ActivityKind::File
        | ActivityKind::Group
        | ActivityKind::HelpRequest => match status {
            "success" => Ok(ActivityOutcome::Succeeded),
            "failure" | "denied" => Ok(ActivityOutcome::Failed),
            "unfinished" => Ok(ActivityOutcome::Unfinished),
            "open" => Ok(ActivityOutcome::Open),
            "closed" => Ok(ActivityOutcome::Closed),
            other => Err(unexpected("activity.status", other)),
        },
    }
}

/// `$1` organisation, `$2` machine, `$3` début, `$4` fin, `$5` nature, `$6` journal lisible,
/// `$7` et `$8` page, `$9` à `$11` annulation d'un redémarrage sous Windows, Linux et macOS.
///
/// - Un script ou un déploiement est daté de son envoi à la machine, à défaut de sa création : un
///   passage rattrapé apparaît le jour où il a eu lieu.
/// - `journal` : entrées de la machine, lues une fois. Une session s'y lit par son ouverture, jointe à
///   sa fin par `session_id` ; une session que l'agent n'a jamais rejointe (refus, délai) a échoué.
///   Sans borne haute de date : la fin d'une session peut suivre la période demandée.
/// - `joins` : arrivées dans une session ouverte par quelqu'un d'autre (ou par un agent IA : `via`), une
///   ligne par personne et par session. Le journal est relu depuis 7 jours avant le début demandé, pour
///   connaître l'ouvreur d'une session à cheval sur cette date : c'est la plus longue durée réglable
///   (`RMM_RELAY_MAX_SESSION_MINUTES`, 10 080 au plus). Sans son ouverture au journal, une arrivée est
///   rendue. Durée : de la première arrivée au dernier départ, deux onglets ouverts ensemble ne
///   s'additionnent pas ; inconnue tant qu'un départ manque.
/// - Redémarrage : même contrôle que `planned_delay` et l'arrêt d'un redémarrage
///   (`crates/server-api/src/reboot.rs`) : contexte `system`, shell que la console emploie pour ce
///   système, première ligne du redémarrage ou texte exact de l'annulation ; jamais un script de
///   bibliothèque, une tâche planifiée ou une action d'agent IA. Sinon, la première ligne du script reste
///   le libellé.
/// - `page` : tri et pagination d'abord ; le texte d'un script (son libellé, son geste) n'est lu que pour les
///   lignes de la page. Une tâche fréquente laisse plus de 100 000 exécutions par an sur un appareil.
/// - Un transfert dont le sens n'est pas au journal (ouverture refusée) n'a pas d'action.
/// - `$6` faux : la condition est constante, PostgreSQL ne parcourt pas `audit_log`.
const ACTIVITY_SQL: &str = "\
WITH journal AS MATERIALIZED ( \
  SELECT a.id, a.occurred_at, a.actor_kind, a.actor_id, a.action, a.outcome, a.details, \
         a.details->>'session_id' AS session_id \
  FROM rmm.audit_log a \
  WHERE $6 AND ($5::text IS NULL OR $5 IN ('remote_control', 'terminal', 'file', 'group')) \
  AND a.organization_id = $1 AND a.target_kind = 'machine' AND a.target_id = $2::uuid::text \
  AND a.occurred_at >= coalesce($3::timestamptz - interval '7 days', '-infinity') \
  AND a.action IN ('desktop.open', 'desktop.join', 'desktop.leave', 'desktop.close', \
                   'terminal.open', 'terminal.join', 'terminal.leave', 'terminal.close', \
                   'files.open', 'file.upload', 'file.download', 'file.delete', 'file.mkdir', \
                   'machine.move_group') \
), \
ends AS ( \
  SELECT DISTINCT ON (session_id) session_id, outcome, details FROM journal \
  WHERE action IN ('desktop.close', 'terminal.close', 'file.upload', 'file.download') \
  AND session_id IS NOT NULL ORDER BY session_id, id \
), \
arrivals AS ( \
  SELECT session_id, actor_kind, actor_id, coalesce(details->>'via' = 'mcp', false) AS via_ai, \
         split_part(action, '.', 1) AS channel, \
         min(id) FILTER (WHERE action LIKE '%.join') AS id, \
         min(occurred_at) FILTER (WHERE action LIKE '%.join') AS occurred_at, \
         count(*) FILTER (WHERE action LIKE '%.join') AS joined, \
         count(*) FILTER (WHERE action LIKE '%.leave') AS gone, \
         (extract(epoch FROM max(occurred_at) FILTER (WHERE action LIKE '%.leave') \
                  - min(occurred_at) FILTER (WHERE action LIKE '%.join')) * 1000)::bigint \
           AS duration_ms \
  FROM journal \
  WHERE action IN ('desktop.join', 'desktop.leave', 'terminal.join', 'terminal.leave') \
  AND session_id IS NOT NULL GROUP BY 1, 2, 3, 4, 5 \
), \
joins AS ( \
  SELECT v.* FROM arrivals v \
  WHERE v.joined > 0 AND NOT EXISTS ( \
    SELECT 1 FROM journal o \
    WHERE o.action IN ('desktop.open', 'terminal.open') AND o.session_id = v.session_id \
    AND o.actor_kind = v.actor_kind AND o.actor_id = v.actor_id \
    AND coalesce(o.details->>'via' = 'mcp', false) = v.via_ai) \
), \
entries AS ( \
  SELECT 'script' AS kind, r.job_id::text AS id, \
         coalesce(r.dispatched_at, j.created_at) AS occurred_at, \
         CASE WHEN j.author LIKE 'system:%' THEN 'system' ELSE 'user' END AS actor_kind, \
         j.author AS actor_id, j.ai_action_request_id IS NOT NULL AS via_ai, \
         NULL::text AS action, NULL::text AS label, r.status, r.exit_code, \
         r.duration_ms, r.job_id AS execution_id, NULL::uuid AS deployment_id, \
         NULL::uuid AS recording_id, j.scheduled_task_id \
  FROM rmm.command_results r \
  JOIN rmm.command_jobs j ON j.organization_id = r.organization_id AND j.id = r.job_id \
  WHERE r.organization_id = $1 AND r.machine_id = $2 \
  UNION ALL \
  SELECT CASE d.kind WHEN 'package' THEN 'package' ELSE 'patch' END, d.id::text, \
         coalesce(t.dispatched_at, d.created_at), \
         CASE WHEN d.created_by LIKE 'system:%' THEN 'system' ELSE 'user' END, d.created_by, \
         false, NULL, \
         CASE d.kind WHEN 'package' THEN concat_ws(' ', d.package_name, d.package_version) \
              ELSE d.name END, \
         t.status, t.exit_code, NULL, NULL, d.id, NULL, NULL \
  FROM rmm.deployment_targets t \
  JOIN rmm.deployments d ON d.organization_id = t.organization_id AND d.id = t.deployment_id \
  WHERE t.organization_id = $1 AND t.machine_id = $2 \
  UNION ALL \
  SELECT 'help_request', h.id::text, h.requested_at, 'agent', '', false, NULL, NULL, \
         CASE WHEN h.closed_at IS NULL THEN 'open' ELSE 'closed' END, NULL, NULL, NULL, NULL, NULL, \
         NULL \
  FROM rmm.machine_help_requests h \
  WHERE h.organization_id = $1 AND h.machine_id = $2 AND (h.closed_at IS NULL OR $6) \
  UNION ALL \
  SELECT CASE o.action WHEN 'desktop.open' THEN 'remote_control' \
                       WHEN 'terminal.open' THEN 'terminal' ELSE 'file' END, \
         o.id::text, o.occurred_at, o.actor_kind, o.actor_id, \
         coalesce(o.details->>'via' = 'mcp', false), \
         CASE WHEN o.action = 'files.open' THEN \
              CASE o.details->'transfer'->>'direction' WHEN 'to_agent' THEN 'upload' \
                   WHEN 'from_agent' THEN 'download' END END, \
         o.details->'transfer'->>'path', \
         CASE WHEN o.outcome <> 'success' THEN o.outcome \
              WHEN e.session_id IS NULL THEN 'unfinished' \
              WHEN e.details->>'agent_attached' = 'false' THEN 'failure' \
              ELSE e.outcome END, \
         NULL, (e.details->>'duration_ms')::bigint, NULL, NULL, rec.id, NULL \
  FROM journal o \
  LEFT JOIN ends e ON e.session_id = o.session_id \
  LEFT JOIN rmm.terminal_recordings rec ON o.action = 'terminal.open' \
       AND rec.organization_id = $1 AND rec.machine_id = $2 AND rec.id::text = o.session_id \
  WHERE o.action IN ('desktop.open', 'terminal.open', 'files.open') \
  UNION ALL \
  SELECT CASE v.channel WHEN 'desktop' THEN 'remote_control' ELSE 'terminal' END, \
         v.id::text, v.occurred_at, v.actor_kind, v.actor_id, v.via_ai, 'join', NULL, \
         CASE WHEN e.details->>'agent_attached' = 'false' THEN 'failure' \
              WHEN e.session_id IS NOT NULL OR v.gone >= v.joined THEN 'success' \
              ELSE 'unfinished' END, \
         NULL, CASE WHEN v.gone >= v.joined THEN v.duration_ms END, NULL, NULL, rec.id, NULL \
  FROM joins v \
  LEFT JOIN ends e ON e.session_id = v.session_id \
  LEFT JOIN rmm.terminal_recordings rec ON v.channel = 'terminal' \
       AND rec.organization_id = $1 AND rec.machine_id = $2 AND rec.id::text = v.session_id \
  UNION ALL \
  SELECT 'file', o.id::text, o.occurred_at, o.actor_kind, o.actor_id, \
         coalesce(o.details->>'via' = 'mcp', false), \
         CASE o.action WHEN 'file.delete' THEN 'delete' ELSE 'create_directory' END, \
         o.details->>'path', o.outcome, NULL, NULL, NULL, NULL, NULL, NULL \
  FROM journal o WHERE o.action IN ('file.delete', 'file.mkdir') \
  UNION ALL \
  SELECT 'group', o.id::text, o.occurred_at, o.actor_kind, o.actor_id, \
         coalesce(o.details->>'via' = 'mcp', false), NULL, g.name, o.outcome, \
         NULL, NULL, NULL, NULL, NULL, NULL \
  FROM journal o \
  LEFT JOIN rmm.machine_groups g ON g.organization_id = $1 AND g.id::text = o.details->>'group_id' \
  WHERE o.action = 'machine.move_group' \
), \
page AS MATERIALIZED ( \
  SELECT * FROM entries \
  WHERE ($5::text IS NULL OR kind = $5) \
  AND occurred_at >= coalesce($3::timestamptz, '-infinity') \
  AND occurred_at < coalesce($4::timestamptz, 'infinity') \
  ORDER BY occurred_at DESC, kind, id DESC LIMIT $7 OFFSET $8 \
) \
SELECT p.kind, p.id, p.occurred_at, p.actor_kind, p.actor_id, p.via_ai, \
       CASE WHEN p.execution_id IS NULL THEN p.action \
            WHEN os.family IS NULL OR j.context <> 'system' OR j.script_id IS NOT NULL \
                 OR j.scheduled_task_id IS NOT NULL OR j.ai_action_request_id IS NOT NULL THEN NULL \
            WHEN j.script ~ '^# rmm:reboot delay=(1|5|15)\\n' THEN 'reboot' \
            WHEN j.script = os.cancel THEN 'cancel_reboot' END AS action, \
       coalesce(p.label, left(j.script, 4000)) AS label, p.status, p.exit_code, p.duration_ms, \
       p.execution_id, p.deployment_id, p.recording_id, p.scheduled_task_id \
FROM page p \
LEFT JOIN rmm.command_jobs j ON j.organization_id = $1 AND j.id = p.execution_id \
LEFT JOIN rmm.machines m ON m.organization_id = $1 AND m.id = $2 \
LEFT JOIN (VALUES ('windows', 'powershell', $9::text), ('linux', 'sh', $10::text), \
                  ('macos', 'sh', $11::text)) AS os (family, shell, cancel) \
     ON os.family = m.os_family AND os.shell = j.shell \
ORDER BY p.occurred_at DESC, p.kind, p.id DESC";

impl Database {
    /// Activité de la machine dans l'organisation de la portée, de la plus récente à la plus ancienne.
    /// Une machine d'une autre organisation n'a aucune activité ici ; celle d'une machine transférée
    /// reste à l'organisation où elle a eu lieu.
    pub async fn list_machine_activity(
        &self,
        scope: &OrgScope,
        machine: MachineId,
        filter: &ActivityFilter,
        page: PageRequest,
    ) -> Result<Page<ActivityEntry>> {
        let rows: Vec<ActivityRow> = sqlx::query_as(ACTIVITY_SQL)
            .bind(scope.org_id().as_str())
            .bind(machine.0)
            .bind(filter.since)
            .bind(filter.until)
            .bind(filter.kind.map(ActivityKind::as_str))
            .bind(filter.journal)
            .bind(page.sql_limit())
            .bind(page.sql_offset())
            .bind(filter.reboot_cancel.windows)
            .bind(filter.reboot_cancel.linux)
            .bind(filter.reboot_cancel.macos)
            .fetch_all(self.pool())
            .await?;
        let entries = rows
            .into_iter()
            .map(ActivityEntry::try_from)
            .collect::<Result<Vec<_>>>()?;
        Ok(page.into_page(entries))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chaque_nature_fait_l_aller_retour() {
        for kind in ActivityKind::ALL {
            assert_eq!(ActivityKind::parse(kind.as_str()).expect("nature"), kind);
        }
        assert!(ActivityKind::parse("inconnue").is_err());
    }

    #[test]
    fn le_libelle_est_la_premiere_ligne_non_vide_et_bornee() {
        assert_eq!(first_line("\n  \n  Get-Date \nx"), Some("Get-Date".into()));
        assert_eq!(first_line(" \n"), None);
        let long = "é".repeat(MAX_LABEL_CHARS + 50);
        let label = first_line(&long).expect("libellé");
        assert_eq!(label.chars().count(), MAX_LABEL_CHARS);
    }

    #[test]
    fn un_script_reussit_avec_le_code_zero_seulement() {
        let script = |status, code| outcome(ActivityKind::Script, status, code).expect("issue");
        assert_eq!(script("completed", Some(0)), ActivityOutcome::Succeeded);
        assert_eq!(script("completed", Some(1)), ActivityOutcome::Failed);
        assert_eq!(script("timed_out", None), ActivityOutcome::Failed);
        assert_eq!(script("queued", None), ActivityOutcome::Pending);
        assert_eq!(script("running", None), ActivityOutcome::Running);
        assert_eq!(script("offline", None), ActivityOutcome::Offline);
        assert_eq!(script("cancelled", None), ActivityOutcome::Cancelled);
    }

    #[test]
    fn un_etat_inconnu_est_une_erreur() {
        for kind in ActivityKind::ALL {
            assert!(outcome(kind, "inconnu", None).is_err(), "{kind:?}");
        }
    }
}
