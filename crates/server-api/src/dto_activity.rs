//! Formes échangées pour l'activité d'un appareil (issue #456).

use rmm_server_core::repo::activity::{
    ActivityAction, ActivityActor, ActivityEntry, ActivityKind, ActivityOutcome,
};
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

/// Nature d'une activité. `remote_control`, `terminal`, `file` et `group` viennent du journal d'audit et
/// demandent le droit de le lire.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ActivityKindDto {
    Script,
    RemoteControl,
    Terminal,
    File,
    Package,
    Patch,
    Group,
    HelpRequest,
}

impl From<ActivityKind> for ActivityKindDto {
    fn from(kind: ActivityKind) -> Self {
        match kind {
            ActivityKind::Script => Self::Script,
            ActivityKind::RemoteControl => Self::RemoteControl,
            ActivityKind::Terminal => Self::Terminal,
            ActivityKind::File => Self::File,
            ActivityKind::Package => Self::Package,
            ActivityKind::Patch => Self::Patch,
            ActivityKind::Group => Self::Group,
            ActivityKind::HelpRequest => Self::HelpRequest,
        }
    }
}

impl From<ActivityKindDto> for ActivityKind {
    fn from(kind: ActivityKindDto) -> Self {
        match kind {
            ActivityKindDto::Script => Self::Script,
            ActivityKindDto::RemoteControl => Self::RemoteControl,
            ActivityKindDto::Terminal => Self::Terminal,
            ActivityKindDto::File => Self::File,
            ActivityKindDto::Package => Self::Package,
            ActivityKindDto::Patch => Self::Patch,
            ActivityKindDto::Group => Self::Group,
            ActivityKindDto::HelpRequest => Self::HelpRequest,
        }
    }
}

/// Auteur : un membre, le système (tâche planifiée), ou l'utilisateur du poste.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ActivityActorKindDto {
    User,
    System,
    Device,
}

/// Geste précis : opération sur un fichier, arrivée dans une session ouverte par quelqu'un d'autre
/// (`join`), redémarrage demandé ou annulé par le script de la console.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ActivityActionDto {
    Upload,
    Download,
    Delete,
    CreateDirectory,
    Join,
    Reboot,
    CancelReboot,
}

/// Issue sur cette machine. `unfinished` : session ouverte dont la fin n'est pas au journal (en cours, ou
/// coupée par un arrêt brutal du serveur). `open` et `closed` : demande d'aide.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ActivityOutcomeDto {
    Pending,
    Running,
    Succeeded,
    SucceededRebootRequired,
    Failed,
    Offline,
    Cancelled,
    NotApplicable,
    Unfinished,
    Open,
    Closed,
}

impl From<ActivityOutcome> for ActivityOutcomeDto {
    fn from(outcome: ActivityOutcome) -> Self {
        match outcome {
            ActivityOutcome::Pending => Self::Pending,
            ActivityOutcome::Running => Self::Running,
            ActivityOutcome::Succeeded => Self::Succeeded,
            ActivityOutcome::SucceededRebootRequired => Self::SucceededRebootRequired,
            ActivityOutcome::Failed => Self::Failed,
            ActivityOutcome::Offline => Self::Offline,
            ActivityOutcome::Cancelled => Self::Cancelled,
            ActivityOutcome::NotApplicable => Self::NotApplicable,
            ActivityOutcome::Unfinished => Self::Unfinished,
            ActivityOutcome::Open => Self::Open,
            ActivityOutcome::Closed => Self::Closed,
        }
    }
}

/// Une activité de la machine.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct ActivityEntryDto {
    pub kind: ActivityKindDto,
    /// Unique avec `kind` pour une machine.
    pub id: String,
    /// Envoi à la machine, à défaut création de l'ordre ; ouverture d'une session.
    #[serde(with = "time::serde::rfc3339")]
    pub occurred_at: OffsetDateTime,
    pub actor_kind: ActivityActorKindDto,
    /// Identifiant du membre ou du service ; absent pour l'utilisateur du poste.
    pub actor_id: Option<String>,
    /// Faite par un agent IA, au nom de l'auteur.
    pub via_ai: bool,
    /// Absent quand la nature suffit, et pour un transfert dont le journal ne dit pas le sens.
    pub action: Option<ActivityActionDto>,
    /// Première ligne du script, paquet et version, nom du déploiement, chemin du fichier ou groupe.
    pub label: Option<String>,
    pub outcome: ActivityOutcomeDto,
    /// Code de retour du script ou de l'installation.
    pub exit_code: Option<i32>,
    pub duration_ms: Option<u64>,
    /// `GET /executions/{id}`.
    pub execution_id: Option<Uuid>,
    /// `GET /deployments/{id}`.
    pub deployment_id: Option<Uuid>,
    /// `GET /terminal-recordings/{id}`, si l'enregistrement existe encore.
    pub recording_id: Option<Uuid>,
    /// Tâche planifiée dont le script est un passage ; l'auteur est un membre s'il l'a lancé à la main.
    pub scheduled_task_id: Option<Uuid>,
}

impl From<ActivityEntry> for ActivityEntryDto {
    fn from(e: ActivityEntry) -> Self {
        let (actor_kind, actor_id) = match e.actor {
            ActivityActor::User(id) => (ActivityActorKindDto::User, Some(id)),
            ActivityActor::System(id) => (ActivityActorKindDto::System, Some(id)),
            ActivityActor::Device => (ActivityActorKindDto::Device, None),
        };
        Self {
            kind: e.kind.into(),
            id: e.id,
            occurred_at: e.occurred_at,
            actor_kind,
            actor_id,
            via_ai: e.via_ai,
            action: e.action.map(|action| match action {
                ActivityAction::Upload => ActivityActionDto::Upload,
                ActivityAction::Download => ActivityActionDto::Download,
                ActivityAction::Delete => ActivityActionDto::Delete,
                ActivityAction::CreateDirectory => ActivityActionDto::CreateDirectory,
                ActivityAction::Join => ActivityActionDto::Join,
                ActivityAction::Reboot => ActivityActionDto::Reboot,
                ActivityAction::CancelReboot => ActivityActionDto::CancelReboot,
            }),
            label: e.label,
            outcome: e.outcome.into(),
            exit_code: e.exit_code,
            duration_ms: e.duration_ms,
            execution_id: e.execution_id,
            deployment_id: e.deployment_id,
            recording_id: e.recording_id,
            scheduled_task_id: e.scheduled_task_id,
        }
    }
}

/// Une page d'activité.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct ActivityPageDto {
    pub items: Vec<ActivityEntryDto>,
    /// Décalage de la page suivante, absent sur la dernière page.
    pub next_offset: Option<u64>,
    /// Le journal d'audit est compris. Faux : le rôle ne permet pas de le lire, et la liste n'a ni prise
    /// en main, ni terminal, ni fichier, ni changement de groupe, ni demande d'aide close.
    pub journal_included: bool,
    /// Conservation de l'historique, en jours : rien de plus ancien n'est garanti. Absente si
    /// l'instance ne supprime rien.
    pub history_days: Option<u32>,
}

/// Filtres de l'activité d'une machine.
#[derive(Debug, Clone, Default, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct ActivityQuery {
    pub kind: Option<ActivityKindDto>,
    /// Début (RFC 3339, inclus).
    pub since: Option<String>,
    /// Fin (RFC 3339, exclue).
    pub until: Option<String>,
    pub limit: Option<u32>,
    pub offset: Option<u64>,
}
