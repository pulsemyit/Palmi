//! Étiquettes et note d'un appareil (#458) : lues avec la machine (`routes/machines.rs`), écrites
//! ici. Aucun outil MCP n'appelle ces routes.

use axum::Json;
use rmm_server_core::MachineId;
use uuid::Uuid;

use crate::auth::{ApiJson, ApiPath, ApiQuery, Need, need};
use crate::dto::page_request;
use crate::dto_annotations::{
    ChangeMachineTagsDto, MachineNoteStateDto, MachineTagPageDto, MachineTagQuery,
    MachineTagsChangedDto, SetMachineNoteDto,
};
use crate::error::{ApiError, ErrorBody};
use crate::routes::reject_nul;
use crate::state::ApiState;

type State = axum::extract::State<ApiState>;

/// Écrit ou efface la note de la machine (audité, sans le texte). `409 note_changed` : elle a changé
/// depuis la révision citée, rien n'est écrit.
#[utoipa::path(
    put,
    path = "/machines/{id}/note",
    tag = "machines",
    params(("id" = Uuid, Path)),
    request_body = SetMachineNoteDto,
    responses(
        (status = 200, body = MachineNoteStateDto),
        (status = 400, body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 409, body = ErrorBody)
    )
)]
pub(crate) async fn set_machine_note(
    Need(ctx, _): Need<need::ManageMachines>,
    state: State,
    ApiPath(id): ApiPath<Uuid>,
    ApiJson(body): ApiJson<SetMachineNoteDto>,
) -> Result<Json<MachineNoteStateDto>, ApiError> {
    let note = state
        .db()
        .set_machine_note(&ctx.scope, MachineId(id), &body.text, body.base_revision)
        .await?;
    Ok(Json(MachineNoteStateDto {
        note: note.map(Into::into),
    }))
}

/// Étiquettes déjà utilisées dans l'organisation, triées : suggestions de la saisie et du filtre.
#[utoipa::path(
    get,
    path = "/machine-tags",
    tag = "machines",
    params(MachineTagQuery),
    responses((status = 200, body = MachineTagPageDto), (status = 403, body = ErrorBody))
)]
pub(crate) async fn list_machine_tags(
    Need(ctx, _): Need<need::ViewMachines>,
    state: State,
    ApiQuery(query): ApiQuery<MachineTagQuery>,
) -> Result<Json<MachineTagPageDto>, ApiError> {
    reject_nul("q", query.q.as_deref())?;
    let contains = query.q.as_deref().map(str::trim).filter(|q| !q.is_empty());
    let page = state
        .db()
        .list_machine_tags(
            &ctx.scope,
            contains,
            page_request(query.limit, query.offset),
        )
        .await?;
    Ok(Json(MachineTagPageDto {
        items: page.items.into_iter().map(Into::into).collect(),
        next_offset: page.next_offset,
    }))
}

/// Ajoute et retire des étiquettes sur une ou plusieurs machines, tout ou rien (audité par machine,
/// sans le texte). `409 too_many_tags` : une machine en porterait plus de 20.
#[utoipa::path(
    post,
    path = "/machine-tags",
    tag = "machines",
    request_body = ChangeMachineTagsDto,
    responses(
        (status = 200, body = MachineTagsChangedDto),
        (status = 400, body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 409, body = ErrorBody)
    )
)]
pub(crate) async fn change_machine_tags(
    Need(ctx, _): Need<need::ManageMachines>,
    state: State,
    ApiJson(body): ApiJson<ChangeMachineTagsDto>,
) -> Result<Json<MachineTagsChangedDto>, ApiError> {
    let machines: Vec<MachineId> = body.machine_ids.into_iter().map(MachineId).collect();
    let changed = state
        .db()
        .change_machine_tags(&ctx.scope, &machines, &body.add, &body.remove)
        .await?;
    Ok(Json(MachineTagsChangedDto { changed }))
}
