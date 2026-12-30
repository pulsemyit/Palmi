//! Tâches planifiées (issue #98, ADR 0029) : un script de la bibliothèque lancé à intervalle
//! régulier. Chaque passage est une exécution ordinaire (`GET /executions?scheduled_task_id=…`),
//! servie par le planificateur.

use axum::Json;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use rmm_server_core::repo::scheduled_tasks::{ManualRun, ScheduledTaskUpdate};
use rmm_server_core::{Capability, OrgScope, ScheduledTaskId};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::auth::{ApiJson, ApiPath, ApiQuery, Ctx, Need, need};
use crate::dto::{PageQuery, page_request};
use crate::dto_scheduled_tasks::{
    ScheduledRunDto, ScheduledTaskDto, ScheduledTaskInputDto, ScheduledTaskPageDto, WindowClosedDto,
};
use crate::error::{ApiError, ErrorBody};
use crate::state::ApiState;

type State = axum::extract::State<ApiState>;

/// Tâches planifiées de l'organisation, par nom.
#[utoipa::path(
    get,
    path = "/scheduled-tasks",
    tag = "exécutions",
    params(PageQuery),
    responses((status = 200, body = ScheduledTaskPageDto), (status = 403, body = ErrorBody))
)]
pub(crate) async fn list_scheduled_tasks(
    Need(ctx, _): Need<need::ViewMachines>,
    state: State,
    ApiQuery(query): ApiQuery<PageQuery>,
) -> Result<Json<ScheduledTaskPageDto>, ApiError> {
    let page = state
        .db()
        .list_scheduled_tasks(&ctx.scope, page_request(query.limit, query.offset))
        .await?;
    Ok(Json(ScheduledTaskPageDto::from_page(page)))
}

/// Crée une tâche planifiée (audité). Même droit que le lancement d'un script.
#[utoipa::path(
    post,
    path = "/scheduled-tasks",
    tag = "exécutions",
    request_body = ScheduledTaskInputDto,
    responses(
        (status = 201, body = ScheduledTaskDto),
        (status = 400, body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 409, body = ErrorBody)
    )
)]
pub(crate) async fn create_scheduled_task(
    Need(ctx, _): Need<need::RunCommands>,
    state: State,
    ApiJson(body): ApiJson<ScheduledTaskInputDto>,
) -> Result<(StatusCode, Json<ScheduledTaskDto>), ApiError> {
    // Issue #49 : pas de tâche planifiée créée depuis la console pendant qu'un agent IA tient un
    // poste pour la personne.
    crate::ai_desktop::refuse_while_ai_session(&state, &ctx, None).await?;
    let task = body.into_task()?;
    let created = state
        .db()
        .create_scheduled_task(&ctx.scope, task, OffsetDateTime::now_utc())
        .await?;
    Ok((StatusCode::CREATED, Json(created.into())))
}

/// Détail d'une tâche planifiée, avec son prochain passage.
#[utoipa::path(
    get,
    path = "/scheduled-tasks/{id}",
    tag = "exécutions",
    params(("id" = Uuid, Path)),
    responses((status = 200, body = ScheduledTaskDto), (status = 404, body = ErrorBody))
)]
pub(crate) async fn get_scheduled_task(
    Need(ctx, _): Need<need::ViewMachines>,
    state: State,
    ApiPath(id): ApiPath<Uuid>,
) -> Result<Json<ScheduledTaskDto>, ApiError> {
    let task = state
        .db()
        .get_scheduled_task(&ctx.scope, ScheduledTaskId(id))
        .await?;
    Ok(Json(task.into()))
}

/// Remplace une tâche planifiée (audité) ; son prochain passage est recalculé.
#[utoipa::path(
    put,
    path = "/scheduled-tasks/{id}",
    tag = "exécutions",
    params(("id" = Uuid, Path)),
    request_body = ScheduledTaskInputDto,
    responses(
        (status = 200, body = ScheduledTaskDto),
        (status = 400, body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 409, body = ErrorBody)
    )
)]
pub(crate) async fn update_scheduled_task(
    // Au rôle seul : suspendre reste permis « Scripts » coupé (ADR 0026). Toute autre modification
    // exige la fonctionnalité, plus bas.
    Need(ctx, _): Need<need::StopCommands>,
    state: State,
    ApiPath(id): ApiPath<Uuid>,
    ApiJson(body): ApiJson<ScheduledTaskInputDto>,
) -> Result<Json<ScheduledTaskDto>, ApiError> {
    // Issue #49 : pas de tâche planifiée créée depuis la console pendant qu'un agent IA tient un
    // poste pour la personne.
    crate::ai_desktop::refuse_while_ai_session(&state, &ctx, None).await?;
    let task = body.into_task()?;
    let suspends = !task.enabled
        && state
            .db()
            .get_scheduled_task(&ctx.scope, ScheduledTaskId(id))
            .await?
            .is_only_suspended_by(&task);
    let update = if suspends {
        // Seule l'activation part : une modification faite entre-temps par un autre est gardée.
        ScheduledTaskUpdate {
            enabled: Some(false),
            ..ScheduledTaskUpdate::default()
        }
    } else {
        ctx.require(&state, Capability::RunCommands).await?;
        ScheduledTaskUpdate {
            name: Some(task.name),
            script_id: Some(task.script_id),
            targets: Some(task.targets),
            context: Some(task.context),
            cron: Some(task.cron),
            timezone: Some(task.timezone),
            catchup_minutes: Some(task.catchup_minutes),
            timeout_secs: Some(task.timeout_secs),
            maintenance_window_id: Some(task.maintenance_window_id),
            enabled: Some(task.enabled),
        }
    };
    let updated = state
        .db()
        .update_scheduled_task(
            &ctx.scope,
            ScheduledTaskId(id),
            update,
            OffsetDateTime::now_utc(),
        )
        .await?;
    Ok(Json(updated.into()))
}

/// Supprime une tâche planifiée (audité). Ses exécutions passées restent dans l'historique.
#[utoipa::path(
    delete,
    path = "/scheduled-tasks/{id}",
    tag = "exécutions",
    params(("id" = Uuid, Path)),
    responses((status = 204), (status = 404, body = ErrorBody))
)]
pub(crate) async fn delete_scheduled_task(
    Need(ctx, _): Need<need::StopCommands>,
    state: State,
    ApiPath(id): ApiPath<Uuid>,
) -> Result<StatusCode, ApiError> {
    state
        .db()
        .delete_scheduled_task(&ctx.scope, ScheduledTaskId(id))
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Lance maintenant un passage de la tâche (audité `scheduled_task.run`, `manual`), au nom de la
/// personne : mêmes appareils et mêmes règles qu'un passage planifié, prochain passage inchangé.
/// Deux demandes rapprochées ne créent qu'un passage (`200`, `created: false`). Hors de la fenêtre de
/// maintenance de la tâche : `409 window_closed`, avec la prochaine ouverture.
#[utoipa::path(
    post,
    path = "/scheduled-tasks/{id}/run",
    tag = "exécutions",
    params(("id" = Uuid, Path)),
    responses(
        (status = 200, body = ScheduledRunDto),
        (status = 201, body = ScheduledRunDto),
        (status = 403, body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 409, body = WindowClosedDto)
    )
)]
pub(crate) async fn run_scheduled_task(
    Need(ctx, _): Need<need::RunCommands>,
    state: State,
    ApiPath(id): ApiPath<Uuid>,
) -> Result<Response, ApiError> {
    // Issue #49 : pas d'action depuis la console pendant qu'un agent IA tient un poste.
    crate::ai_desktop::refuse_while_ai_session(&state, &ctx, None).await?;
    let run = state
        .db()
        .run_scheduled_task_now(&ctx.scope, ScheduledTaskId(id), OffsetDateTime::now_utc())
        .await?;
    let (status, job, created) = match run {
        ManualRun::Created(job) => {
            send_now(&state, ctx.scope, job).await;
            (StatusCode::CREATED, job, true)
        }
        ManualRun::Recent(job) => (StatusCode::OK, job, false),
        ManualRun::WindowClosed { next_opening_at } => {
            let refused = WindowClosedDto {
                code: "window_closed".into(),
                message: "fenêtre de maintenance de la tâche fermée : rien n'a été lancé".into(),
                next_opening_at,
            };
            return Ok((StatusCode::CONFLICT, Json(refused)).into_response());
        }
    };
    let dto = ScheduledRunDto {
        execution_id: job.0,
        created,
    };
    Ok((status, Json(dto)).into_response())
}

/// Envoie tout de suite le passage créé aux appareils en ligne. Un échec n'annule rien : le
/// planificateur reprend les attentes à son tour suivant.
async fn send_now(state: &ApiState, scope: OrgScope, job: rmm_protocol::ids::JobId) {
    // Dans une tâche détachée : un client parti ne laisse pas un ordre réservé et jamais envoyé.
    let inner = state.clone();
    let sent = state.relay().clone().spawn_traced(async move {
        inner
            .db()
            .dispatch_queued_commands(
                &scope,
                inner.hub().as_ref(),
                Some(job),
                OffsetDateTime::now_utc(),
            )
            .await
    });
    match sent.await {
        Ok(Ok(_)) => {}
        Ok(Err(error)) => tracing::warn!(%error, "passage lancé à la main : envoi différé"),
        Err(error) => tracing::warn!(%error, "passage lancé à la main : envoi interrompu"),
    }
}

/// Suspend la tâche (audité) : plus de passage, aucun autre champ ne change, rien n'est revérifié.
/// Permis au rôle seul, « scripts » coupé ou non (ADR 0026).
#[utoipa::path(
    post,
    path = "/scheduled-tasks/{id}/suspend",
    tag = "exécutions",
    params(("id" = Uuid, Path)),
    responses(
        (status = 200, body = ScheduledTaskDto),
        (status = 403, body = ErrorBody),
        (status = 404, body = ErrorBody)
    )
)]
pub(crate) async fn suspend_scheduled_task(
    Need(ctx, _): Need<need::StopCommands>,
    state: State,
    ApiPath(id): ApiPath<Uuid>,
) -> Result<Json<ScheduledTaskDto>, ApiError> {
    set_enabled(&state, &ctx, ScheduledTaskId(id), false).await
}

/// Reprend la tâche (audité) : tout est revérifié (script, cibles, fenêtre), le prochain passage
/// calculé depuis maintenant. Aucun autre champ ne change.
#[utoipa::path(
    post,
    path = "/scheduled-tasks/{id}/resume",
    tag = "exécutions",
    params(("id" = Uuid, Path)),
    responses(
        (status = 200, body = ScheduledTaskDto),
        (status = 400, body = ErrorBody),
        (status = 403, body = ErrorBody),
        (status = 404, body = ErrorBody)
    )
)]
pub(crate) async fn resume_scheduled_task(
    Need(ctx, _): Need<need::RunCommands>,
    state: State,
    ApiPath(id): ApiPath<Uuid>,
) -> Result<Json<ScheduledTaskDto>, ApiError> {
    set_enabled(&state, &ctx, ScheduledTaskId(id), true).await
}

/// N'écrit que l'activation : la modification faite entre-temps par un autre membre est gardée.
async fn set_enabled(
    state: &ApiState,
    ctx: &Ctx,
    id: ScheduledTaskId,
    enabled: bool,
) -> Result<Json<ScheduledTaskDto>, ApiError> {
    crate::ai_desktop::refuse_while_ai_session(state, ctx, None).await?;
    let updated = state
        .db()
        .update_scheduled_task(
            &ctx.scope,
            id,
            ScheduledTaskUpdate {
                enabled: Some(enabled),
                ..ScheduledTaskUpdate::default()
            },
            OffsetDateTime::now_utc(),
        )
        .await?;
    Ok(Json(updated.into()))
}
