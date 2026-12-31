//! Correctifs Windows manquants de tout le parc (#450) : lecture des relevés déjà en base, sans
//! interroger les agents. Mêmes droits que la fiche d'une machine (`view_machines`).

use axum::Json;
use rmm_server_core::GroupId;
use rmm_server_core::repo::fleet_updates::FleetUpdateFilter;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::auth::{ApiPath, ApiQuery, Need, need};
use crate::dto::page_request;
use crate::dto_fleet_updates::{
    FleetExportQuery, FleetMachineExportDto, FleetMachinePageDto, FleetUpdateExportDto,
    FleetUpdateMachinePageDto, FleetUpdateMachinesQuery, FleetUpdatePageDto, FleetUpdatesQuery,
    UpdateSeverityDto,
};
use crate::error::{ApiError, ErrorBody};
use crate::state::ApiState;

type State = axum::extract::State<ApiState>;

/// Longueur maximale de la recherche, et d'un `update_id` (bornes de la base).
const MAX_SEARCH_CHARS: usize = 200;

fn bounded(name: &str, value: &str) -> Result<(), ApiError> {
    if value.chars().count() > MAX_SEARCH_CHARS || value.contains('\0') {
        return Err(ApiError::invalid(format!(
            "{name} : {MAX_SEARCH_CHARS} caractères au plus"
        )));
    }
    Ok(())
}

fn filter(
    group_id: Option<Uuid>,
    severity: Option<UpdateSeverityDto>,
    q: Option<&str>,
    outdated: Option<bool>,
) -> Result<FleetUpdateFilter, ApiError> {
    let search = q.map(str::trim).filter(|q| !q.is_empty());
    if let Some(search) = search {
        bounded("q", search)?;
    }
    Ok(FleetUpdateFilter {
        group_id: group_id.map(GroupId),
        severity: severity.map(Into::into),
        search: search.map(str::to_owned),
        outdated: outdated.unwrap_or(false),
    })
}

/// Correctifs manquants dans le parc, les plus graves puis les plus répandus d'abord.
#[utoipa::path(
    get,
    path = "/windows-updates",
    tag = "windows-updates",
    params(FleetUpdatesQuery),
    responses((status = 200, body = FleetUpdatePageDto), (status = 400, body = ErrorBody))
)]
pub(crate) async fn list_fleet_updates(
    Need(ctx, _): Need<need::ViewMachines>,
    state: State,
    ApiQuery(query): ApiQuery<FleetUpdatesQuery>,
) -> Result<Json<FleetUpdatePageDto>, ApiError> {
    let filter = filter(
        query.group_id,
        query.severity,
        query.q.as_deref(),
        query.outdated,
    )?;
    let now = OffsetDateTime::now_utc();
    let found = state
        .db()
        .fleet_updates(
            &ctx.scope,
            &filter,
            page_request(query.limit, query.offset),
            now,
        )
        .await?;
    let summary = state
        .db()
        .fleet_scan_summary(&ctx.scope, filter.group_id, now)
        .await?;
    Ok(Json(FleetUpdatePageDto {
        items: found.page.items.into_iter().map(Into::into).collect(),
        next_offset: found.page.next_offset,
        total: found.total,
        summary: summary.into(),
    }))
}

/// Machines où manque un correctif. Liste vide si aucune machine de l'organisation ne l'attend.
#[utoipa::path(
    get,
    path = "/windows-updates/{update_id}/machines",
    tag = "windows-updates",
    params(("update_id" = String, Path), FleetUpdateMachinesQuery),
    responses((status = 200, body = FleetUpdateMachinePageDto), (status = 400, body = ErrorBody))
)]
pub(crate) async fn list_fleet_update_machines(
    Need(ctx, _): Need<need::ViewMachines>,
    state: State,
    ApiPath(update_id): ApiPath<String>,
    ApiQuery(query): ApiQuery<FleetUpdateMachinesQuery>,
) -> Result<Json<FleetUpdateMachinePageDto>, ApiError> {
    bounded("update_id", &update_id)?;
    let now = OffsetDateTime::now_utc();
    let group_id = query.group_id.map(GroupId);
    let update = state
        .db()
        .fleet_update(&ctx.scope, &update_id, group_id, now)
        .await?;
    let found = state
        .db()
        .fleet_update_machines(
            &ctx.scope,
            &update_id,
            group_id,
            page_request(query.limit, query.offset),
            now,
        )
        .await?;
    let mut body = FleetUpdateMachinePageDto::from(found);
    body.update = update.map(Into::into);
    Ok(Json(body))
}

/// Export de la vue « par correctif » filtrée : une ligne par correctif et par machine. Au-delà de
/// 50 000 lignes, refusé (`400`) plutôt que tronqué.
#[utoipa::path(
    get,
    path = "/windows-updates/export",
    tag = "windows-updates",
    params(FleetExportQuery),
    responses((status = 200, body = FleetUpdateExportDto), (status = 400, body = ErrorBody))
)]
pub(crate) async fn export_fleet_updates(
    Need(ctx, _): Need<need::ViewMachines>,
    state: State,
    ApiQuery(query): ApiQuery<FleetExportQuery>,
) -> Result<Json<FleetUpdateExportDto>, ApiError> {
    let filter = filter(
        query.group_id,
        query.severity,
        query.q.as_deref(),
        query.outdated,
    )?;
    let rows = state
        .db()
        .export_fleet_updates(&ctx.scope, &filter, OffsetDateTime::now_utc())
        .await?;
    Ok(Json(FleetUpdateExportDto {
        rows: rows.into_iter().map(Into::into).collect(),
    }))
}

/// Vue « par appareil » : relevé à refaire d'abord, puis les plus chargées.
#[utoipa::path(
    get,
    path = "/windows-updates/machines",
    tag = "windows-updates",
    params(FleetUpdatesQuery),
    responses((status = 200, body = FleetMachinePageDto), (status = 400, body = ErrorBody))
)]
pub(crate) async fn list_fleet_machines(
    Need(ctx, _): Need<need::ViewMachines>,
    state: State,
    ApiQuery(query): ApiQuery<FleetUpdatesQuery>,
) -> Result<Json<FleetMachinePageDto>, ApiError> {
    let filter = filter(
        query.group_id,
        query.severity,
        query.q.as_deref(),
        query.outdated,
    )?;
    let now = OffsetDateTime::now_utc();
    let found = state
        .db()
        .fleet_machines(
            &ctx.scope,
            &filter,
            page_request(query.limit, query.offset),
            now,
        )
        .await?;
    let summary = state
        .db()
        .fleet_scan_summary(&ctx.scope, filter.group_id, now)
        .await?;
    Ok(Json(FleetMachinePageDto {
        items: found.page.items.into_iter().map(Into::into).collect(),
        next_offset: found.page.next_offset,
        total: found.total,
        summary: summary.into(),
    }))
}

/// Export de la vue « par appareil » filtrée.
#[utoipa::path(
    get,
    path = "/windows-updates/machines/export",
    tag = "windows-updates",
    params(FleetExportQuery),
    responses((status = 200, body = FleetMachineExportDto), (status = 400, body = ErrorBody))
)]
pub(crate) async fn export_fleet_machines(
    Need(ctx, _): Need<need::ViewMachines>,
    state: State,
    ApiQuery(query): ApiQuery<FleetExportQuery>,
) -> Result<Json<FleetMachineExportDto>, ApiError> {
    let filter = filter(
        query.group_id,
        query.severity,
        query.q.as_deref(),
        query.outdated,
    )?;
    let rows = state
        .db()
        .export_fleet_machines(&ctx.scope, &filter, OffsetDateTime::now_utc())
        .await?;
    Ok(Json(FleetMachineExportDto {
        rows: rows.into_iter().map(Into::into).collect(),
    }))
}
