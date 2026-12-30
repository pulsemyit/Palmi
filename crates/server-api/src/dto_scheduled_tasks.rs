//! Formes échangées pour les tâches planifiées (issue #98, ADR 0029).

use rmm_server_core::repo::scheduled_tasks::{NewScheduledTask, ScheduledTargets, ScheduledTask};
use rmm_server_core::{GroupId, MachineId, MaintenanceWindowId, ScriptId};
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::dto::ExecContextDto;
use crate::error::ApiError;

/// Tâche planifiée : un script de la bibliothèque lancé à intervalle régulier.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct ScheduledTaskDto {
    pub id: Uuid,
    pub name: String,
    pub script_id: Uuid,
    /// Nom actuel du script de la bibliothèque.
    pub script_name: String,
    /// Groupe visé (ses machines **au moment de chaque passage**) ; absent si `machine_ids`.
    pub group_id: Option<Uuid>,
    /// Sélection de machines ; vide si `group_id`.
    pub machine_ids: Vec<Uuid>,
    pub context: ExecContextDto,
    /// Récurrence cron à cinq champs (`minute heure jour-du-mois mois jour-de-la-semaine`).
    pub cron: String,
    /// Fuseau horaire IANA (`Europe/Paris`) dans lequel s'entend la récurrence.
    pub timezone: String,
    /// Une machine hors ligne au passage est servie si elle revient dans ce délai (0 à 10 080).
    pub catchup_minutes: u32,
    /// Délai d'exécution sur chaque machine, compté depuis l'envoi.
    pub timeout_secs: u32,
    /// Fenêtre de maintenance hors de laquelle rien n'est envoyé.
    pub maintenance_window_id: Option<Uuid>,
    pub enabled: bool,
    /// Prochain passage ; absent quand la tâche est suspendue.
    #[serde(with = "time::serde::rfc3339::option")]
    pub next_run_at: Option<OffsetDateTime>,
    #[serde(with = "time::serde::rfc3339::option")]
    pub last_run_at: Option<OffsetDateTime>,
    pub created_by: String,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub updated_at: OffsetDateTime,
}

impl From<ScheduledTask> for ScheduledTaskDto {
    fn from(task: ScheduledTask) -> Self {
        let (group_id, machine_ids) = match task.targets {
            ScheduledTargets::Group(group) => (Some(group.0), Vec::new()),
            ScheduledTargets::Machines(machines) => {
                (None, machines.into_iter().map(|m| m.0).collect())
            }
        };
        Self {
            id: task.id.0,
            name: task.name,
            script_id: task.script_id.0,
            script_name: task.script_name,
            group_id,
            machine_ids,
            context: task.context.into(),
            cron: task.cron,
            timezone: task.timezone,
            catchup_minutes: task.catchup_minutes,
            timeout_secs: task.timeout_secs,
            maintenance_window_id: task.maintenance_window_id.map(|w| w.0),
            enabled: task.enabled,
            next_run_at: task.next_run_at,
            last_run_at: task.last_run_at,
            created_by: task.created_by,
            created_at: task.created_at,
            updated_at: task.updated_at,
        }
    }
}

/// Page de tâches planifiées.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct ScheduledTaskPageDto {
    pub items: Vec<ScheduledTaskDto>,
    /// Décalage de la page suivante, absent sur la dernière page.
    pub next_offset: Option<u64>,
}

impl ScheduledTaskPageDto {
    pub(crate) fn from_page(page: rmm_server_core::Page<ScheduledTask>) -> Self {
        Self {
            items: page.items.into_iter().map(ScheduledTaskDto::from).collect(),
            next_offset: page.next_offset,
        }
    }
}

/// Passage lancé à la main.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct ScheduledRunDto {
    /// Exécution du passage (`GET /executions/{id}`).
    pub execution_id: Uuid,
    /// Faux : un passage venait d'être lancé à la main, c'est lui qui est désigné.
    pub created: bool,
}

/// Refus d'un lancement à la main (`409`) : `ErrorBody`, plus la prochaine ouverture quand la fenêtre
/// de maintenance est fermée.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct WindowClosedDto {
    /// `window_closed`, ou un autre code de refus (`no_active_machine`, `script_not_schedulable`…).
    pub code: String,
    pub message: String,
    #[serde(with = "time::serde::rfc3339::option")]
    pub next_opening_at: Option<OffsetDateTime>,
}

/// Tâche planifiée à créer, ou à remplacer (`PUT`) : tous les champs.
#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct ScheduledTaskInputDto {
    pub name: String,
    pub script_id: Uuid,
    /// Un groupe, **ou** `machine_ids` (exclusifs).
    pub group_id: Option<Uuid>,
    #[serde(default)]
    pub machine_ids: Vec<Uuid>,
    /// Obligatoire : jamais de contexte implicite.
    pub context: ExecContextDto,
    /// Récurrence cron à cinq champs, au plus un passage toutes les 5 minutes.
    pub cron: String,
    pub timezone: String,
    pub catchup_minutes: u32,
    /// Délai en secondes (1 à 86 400).
    pub timeout_secs: u32,
    pub maintenance_window_id: Option<Uuid>,
    /// Vrai par défaut ; faux : la tâche est suspendue (aucun passage).
    #[serde(default = "enabled_by_default")]
    pub enabled: bool,
}

fn enabled_by_default() -> bool {
    true
}

impl ScheduledTaskInputDto {
    pub(crate) fn into_task(self) -> Result<NewScheduledTask, ApiError> {
        let targets = match (self.group_id, self.machine_ids.is_empty()) {
            (Some(group), true) => ScheduledTargets::Group(GroupId(group)),
            (None, false) => {
                ScheduledTargets::Machines(self.machine_ids.into_iter().map(MachineId).collect())
            }
            (Some(_), false) => {
                return Err(ApiError::invalid("group_id et machine_ids sont exclusifs"));
            }
            (None, true) => return Err(ApiError::invalid("group_id ou machine_ids attendu")),
        };
        Ok(NewScheduledTask {
            name: self.name,
            script_id: ScriptId(self.script_id),
            targets,
            context: self.context.into(),
            cron: self.cron,
            timezone: self.timezone.trim().to_owned(),
            catchup_minutes: self.catchup_minutes,
            timeout_secs: self.timeout_secs,
            maintenance_window_id: self.maintenance_window_id.map(MaintenanceWindowId),
            enabled: self.enabled,
        })
    }
}
