//! Tâches planifiées (issue #98, ADR 0029) : un script de la bibliothèque lancé à intervalle
//! régulier. Chaque passage est une exécution ordinaire (`GET /executions?scheduled_task_id=…`),
//! servie par le planificateur.

use axum::Json;
use axum::http::StatusCode;
use rmm_server_core::repo::scheduled_tasks::ScheduledTaskUpdate;
use rmm_server_core::{Capability, ScheduledTaskId};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::auth::{ApiJson, ApiPath, ApiQuery, Need, need};
use crate::dto::{PageQuery, page_request};
use crate::dto_scheduled_tasks::{ScheduledTaskDto, ScheduledTaskInputDto, ScheduledTaskPageDto};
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
