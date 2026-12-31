//! Catalogue des logiciels du parc (#451) : lecture des inventaires déjà en base. Mêmes droits que
//! la recherche par logiciel (`view_machines`).

use axum::Json;
use rmm_server_core::repo::fleet_software::VersionFilter;
use time::OffsetDateTime;

use crate::auth::{ApiQuery, Need, need};
use crate::dto::page_request;
use crate::dto_fleet_software::{
    OutdatedInventoryQuery, SoftwareCatalogPageDto, SoftwareCatalogQuery, SoftwareExportDto,
    SoftwareExportQuery, SoftwareExportRowDto, SoftwareMachinePageDto, SoftwareMachinesQuery,
    SoftwareVersionPageDto, SoftwareVersionsQuery,
};
use crate::error::{ApiError, ErrorBody};
use crate::state::ApiState;

type State = axum::extract::State<ApiState>;

/// Longueur maximale d'un nom, d'une version ou d'une recherche : celle que la passerelle garde
/// d'un champ d'inventaire.
const MAX_FIELD_CHARS: usize = 512;

fn bounded(field: &str, value: &str) -> Result<(), ApiError> {
    if value.chars().count() > MAX_FIELD_CHARS || value.contains('\0') {
        return Err(ApiError::invalid(format!(
            "{field} : {MAX_FIELD_CHARS} caractères au plus"
        )));
    }
    Ok(())
}

/// Nom exact demandé : non vide et borné.
fn exact_name(name: &str) -> Result<&str, ApiError> {
    if name.trim().is_empty() {
        return Err(ApiError::invalid("name : nom du logiciel attendu"));
    }
    bounded("name", name)?;
    Ok(name)
}

/// Fragment de recherche ; vide : pas de filtre.
fn search(q: Option<&str>) -> Result<Option<&str>, ApiError> {
    let q = q.map(str::trim).filter(|q| !q.is_empty());
    if let Some(q) = q {
        bounded("q", q)?;
    }
    Ok(q)
}

fn version_filter(
    version: Option<String>,
    no_version: Option<bool>,
) -> Result<VersionFilter, ApiError> {
    if no_version.unwrap_or(false) {
        return Ok(VersionFilter::Missing);
    }
    match version.filter(|v| !v.is_empty()) {
        Some(v) => {
            bounded("version", &v)?;
            Ok(VersionFilter::Exact(v))
        }
        None => Ok(VersionFilter::Any),
    }
}

/// Logiciels du parc, les plus répandus d'abord.
#[utoipa::path(
    get,
    path = "/software/catalog",
    tag = "machines",
    params(SoftwareCatalogQuery),
    responses((status = 200, body = SoftwareCatalogPageDto), (status = 400, body = ErrorBody))
)]
pub(crate) async fn list_software_catalog(
    Need(ctx, _): Need<need::ViewMachines>,
    state: State,
    ApiQuery(query): ApiQuery<SoftwareCatalogQuery>,
) -> Result<Json<SoftwareCatalogPageDto>, ApiError> {
    let found = state
        .db()
        .software_catalog(
            &ctx.scope,
            search(query.q.as_deref())?,
            page_request(query.limit, query.offset),
        )
        .await?;
    let coverage = state
        .db()
        .inventory_coverage(&ctx.scope, OffsetDateTime::now_utc())
        .await?;
    Ok(Json(SoftwareCatalogPageDto {
        items: found.page.items.into_iter().map(Into::into).collect(),
        next_offset: found.page.next_offset,
        total: found.total,
        coverage: coverage.into(),
    }))
}

/// Un logiciel et ses versions, les plus répandues d'abord.
#[utoipa::path(
    get,
    path = "/software/versions",
    tag = "machines",
    params(SoftwareVersionsQuery),
    responses((status = 200, body = SoftwareVersionPageDto), (status = 400, body = ErrorBody))
)]
pub(crate) async fn list_software_versions(
    Need(ctx, _): Need<need::ViewMachines>,
    state: State,
    ApiQuery(query): ApiQuery<SoftwareVersionsQuery>,
) -> Result<Json<SoftwareVersionPageDto>, ApiError> {
    let name = exact_name(&query.name)?;
    let software = state.db().software_summary(&ctx.scope, name).await?;
    let found = state
        .db()
        .software_versions(&ctx.scope, name, page_request(query.limit, query.offset))
        .await?;
    let coverage = state
        .db()
        .inventory_coverage(&ctx.scope, OffsetDateTime::now_utc())
        .await?;
    Ok(Json(SoftwareVersionPageDto {
        software: software.map(Into::into),
        items: found.page.items.into_iter().map(Into::into).collect(),
        next_offset: found.page.next_offset,
        total: found.total,
        coverage: coverage.into(),
    }))
}

/// Machines qui ont un logiciel, chacune une fois.
#[utoipa::path(
    get,
    path = "/software/machines",
    tag = "machines",
    params(SoftwareMachinesQuery),
    responses((status = 200, body = SoftwareMachinePageDto), (status = 400, body = ErrorBody))
)]
pub(crate) async fn list_software_machines(
    Need(ctx, _): Need<need::ViewMachines>,
    state: State,
    ApiQuery(query): ApiQuery<SoftwareMachinesQuery>,
) -> Result<Json<SoftwareMachinePageDto>, ApiError> {
    let name = exact_name(&query.name)?;
    let version = version_filter(query.version, query.no_version)?;
    let found = state
        .db()
        .software_machines(
            &ctx.scope,
            name,
            &version,
            page_request(query.limit, query.offset),
        )
        .await?;
    Ok(Json(SoftwareMachinePageDto {
        items: found.page.items.into_iter().map(Into::into).collect(),
        next_offset: found.page.next_offset,
        total: found.total,
    }))
}

/// Machines sans inventaire récent (jamais reçu, ou de plus de 3 jours).
#[utoipa::path(
    get,
    path = "/software/outdated-machines",
    tag = "machines",
    params(OutdatedInventoryQuery),
    responses((status = 200, body = SoftwareMachinePageDto), (status = 400, body = ErrorBody))
)]
pub(crate) async fn list_outdated_inventory_machines(
    Need(ctx, _): Need<need::ViewMachines>,
    state: State,
    ApiQuery(query): ApiQuery<OutdatedInventoryQuery>,
) -> Result<Json<SoftwareMachinePageDto>, ApiError> {
    let found = state
        .db()
        .outdated_inventory_machines(
            &ctx.scope,
            page_request(query.limit, query.offset),
            OffsetDateTime::now_utc(),
        )
        .await?;
    Ok(Json(SoftwareMachinePageDto {
        items: found.page.items.into_iter().map(Into::into).collect(),
        next_offset: found.page.next_offset,
        total: found.total,
    }))
}

/// Export de la vue filtrée : une ligne par logiciel, version et machine. Au-delà de 50 000 lignes,
/// refusé (`400`) plutôt que tronqué.
#[utoipa::path(
    get,
    path = "/software/export",
    tag = "machines",
    params(SoftwareExportQuery),
    responses((status = 200, body = SoftwareExportDto), (status = 400, body = ErrorBody))
)]
pub(crate) async fn export_fleet_software(
    Need(ctx, _): Need<need::ViewMachines>,
    state: State,
    ApiQuery(query): ApiQuery<SoftwareExportQuery>,
) -> Result<Json<SoftwareExportDto>, ApiError> {
    let rows = if query.outdated.unwrap_or(false) {
        state
            .db()
            .export_outdated_inventory_machines(&ctx.scope, OffsetDateTime::now_utc())
            .await?
            .into_iter()
            .map(|machine| SoftwareExportRowDto {
                name: None,
                publisher: None,
                version: None,
                machine: machine.into(),
            })
            .collect()
    } else {
        let name = query.name.as_deref().map(exact_name).transpose()?;
        let version = version_filter(query.version, query.no_version)?;
        state
            .db()
            .export_fleet_software(&ctx.scope, search(query.q.as_deref())?, name, &version)
            .await?
            .into_iter()
            .map(Into::into)
            .collect()
    };
    Ok(Json(SoftwareExportDto { rows }))
}
