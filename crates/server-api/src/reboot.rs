//! Arrêt d'un redémarrage prévu par la console, « scripts » coupé (#505, ADR 0026).
//!
//! La console redémarre un appareil et annule ce redémarrage par des exécutions de script ordinaires
//! (#459, `apps/console/app/utils/reboot.ts`). Couper « scripts » empêche de lancer, jamais d'arrêter :
//! `POST /executions` accepte alors **une seule** demande, l'annulation que la console écrit elle-même,
//! au caractère près, pour un appareil dont le redémarrage est encore prévu. Rien n'y est au choix de
//! l'appelant, l'appareil excepté.

use rmm_protocol::command::{ExecContext, Shell};
use rmm_protocol::handshake::OsFamily;
use rmm_server_core::repo::activity::RebootCancelScripts;
use rmm_server_core::repo::commands::{CommandJob, CommandResult, ResultStatus};
use rmm_server_core::{MachineId, OrgScope, PageRequest};
use time::{Duration, OffsetDateTime};

use crate::dto::NewExecutionDto;
use crate::error::ApiError;
use crate::state::ApiState;

/// Délai d'exécution demandé par la console (`REBOOT_TIMEOUT_SECS`).
const TIMEOUT_SECS: u32 = 60;
/// Marge après l'échéance : trajet de l'ordre et écart d'horloge.
const MARGIN: Duration = Duration::minutes(1);
/// Première ligne d'un redémarrage posé par la console, et son délai.
const PLANNED: [(&str, Duration); 3] = [
    ("# rmm:reboot delay=1\n", Duration::minutes(1)),
    ("# rmm:reboot delay=5\n", Duration::minutes(5)),
    ("# rmm:reboot delay=15\n", Duration::minutes(15)),
];

/// Annulation que la console envoie à ce système. Ces textes sont ceux de `cancelCommand` : un essai de
/// la console les compare (`apps/console/tests/unit/reboot.spec.ts`).
fn cancel_script(os: OsFamily) -> Option<(Shell, &'static str)> {
    match os {
        OsFamily::Windows => Some((Shell::PowerShell, include_str!("reboot/cancel-windows.ps1"))),
        OsFamily::Linux => Some((Shell::Sh, include_str!("reboot/cancel-linux.sh"))),
        OsFamily::Macos => Some((Shell::Sh, include_str!("reboot/cancel-macos.sh"))),
        OsFamily::Android => None,
    }
}

/// Les mêmes textes, pour nommer l'annulation dans l'activité d'un appareil (#456).
pub(crate) fn cancel_scripts() -> RebootCancelScripts {
    let text = |os| cancel_script(os).map(|(_, script)| script);
    RebootCancelScripts {
        windows: text(OsFamily::Windows),
        linux: text(OsFamily::Linux),
        macos: text(OsFamily::Macos),
    }
}

/// La demande est-elle, sans rien de plus, l'annulation d'un redémarrage que la console a prévu sur cet
/// appareil et qui peut encore avoir lieu ?
pub(crate) async fn stops_planned_reboot(
    state: &ApiState,
    scope: &OrgScope,
    request: &NewExecutionDto,
) -> Result<bool, ApiError> {
    let ([machine], Some(shell), Some(script)) = (
        request.machine_ids.as_slice(),
        request.shell,
        request.script.as_deref(),
    ) else {
        return Ok(false);
    };
    if request.script_id.is_some()
        || !request.parameters.is_empty()
        || request.max_output_bytes.is_some()
        || request.timeout_secs != TIMEOUT_SECS
        || ExecContext::from(request.context) != ExecContext::System
    {
        return Ok(false);
    }
    let machine = state.db().get_machine(scope, MachineId(*machine)).await?;
    let Some(cancel) = machine.os_family.and_then(cancel_script) else {
        return Ok(false);
    };
    if (Shell::from(shell), script) != cancel {
        return Ok(false);
    }
    is_planned(state, scope, machine.id, cancel).await
}

/// Relit les exécutions de l'appareil, de la plus récente à la plus ancienne, jusqu'au plus long délai :
/// un redémarrage peut-il encore avoir lieu, sans annulation réussie depuis ?
async fn is_planned(
    state: &ApiState,
    scope: &OrgScope,
    machine: MachineId,
    cancel: (Shell, &str),
) -> Result<bool, ApiError> {
    let now = OffsetDateTime::now_utc();
    let oldest = now - Duration::minutes(15) - MARGIN;
    let mut page = PageRequest::first(50);
    loop {
        let jobs = state
            .db()
            .list_command_jobs_filtered(scope, Some(machine), None, page)
            .await?;
        for job in &jobs.items {
            if job.created_at < oldest {
                return Ok(false);
            }
            let cancels = (job.shell, job.script.as_str()) == cancel;
            let reboots = planned_delay(job, cancel.0)
                .is_some_and(|delay| job.created_at + delay + MARGIN > now);
            if !cancels && !reboots {
                continue;
            }
            let result = state
                .db()
                .get_command_result(scope, job.id, machine)
                .await?;
            if cancels && result.exit_code == Some(0) {
                return Ok(false);
            }
            if reboots && may_have_been_accepted(&result) {
                return Ok(true);
            }
        }
        match jobs.next_offset {
            Some(offset) => page = PageRequest::new(page.limit(), offset),
            None => return Ok(false),
        }
    }
}

/// Délai d'un redémarrage demandé depuis la fiche de l'appareil ; `None` pour toute autre exécution.
fn planned_delay(job: &CommandJob, shell: Shell) -> Option<Duration> {
    if job.shell != shell
        || job.context != ExecContext::System
        || job.script_id.is_some()
        || job.scheduled_task_id.is_some()
        || job.ai_action_request_id.is_some()
    {
        return None;
    }
    PLANNED
        .iter()
        .find(|(marker, _)| job.script.starts_with(marker))
        .map(|(_, delay)| *delay)
}

/// Sans code de retour (réponse attendue ou perdue), le redémarrage est peut-être prévu : l'arrêter reste
/// permis. Refusé par l'appareil ou jamais envoyé, il n'y a rien à arrêter.
fn may_have_been_accepted(result: &CommandResult) -> bool {
    match result.status {
        ResultStatus::Completed => result.exit_code == Some(0),
        ResultStatus::Pending
        | ResultStatus::Running
        | ResultStatus::TimedOut
        | ResultStatus::Cancelled
        | ResultStatus::Failed => true,
        ResultStatus::Queued | ResultStatus::Offline => false,
    }
}
