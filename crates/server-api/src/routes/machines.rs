//! Machines : liste filtrée (P4), détail, inventaire, logiciels, désactivation, groupe, demande
//! d'aide de l'utilisateur du poste (lot 13).

use axum::Json;
use axum::http::StatusCode;
use rmm_server_core::repo::activity::{ActivityFilter, ActivityKind};
use rmm_server_core::repo::help_requests::{HelpCloseReason, HelpRequestRecord};
use rmm_server_core::repo::machines::{Machine, MachineFilter};
use rmm_server_core::{Capability, GroupId, MachineId};
use uuid::Uuid;

use crate::auth::{ApiJson, ApiPath, ApiQuery, Need, need};
use crate::dto::{
    HelpRequestDto, InventoryDto, MachineDto, MachinePageDto, MachineQuery, MoveMachineDto,
    PageQuery, SoftwarePageDto, page_request, parse_time,
};
use crate::dto_activity::{ActivityPageDto, ActivityQuery};
use crate::error::{ApiError, ErrorBody};
use crate::routes::reject_nul;
use crate::state::ApiState;

/// Longueur maximale d'un nom de logiciel en base : celle que la passerelle garde d'un champ
/// d'inventaire.
const MAX_SOFTWARE_NAME_CHARS: usize = 512;

type State = axum::extract::State<ApiState>;

/// Valeurs admises par les filtres « pas vu depuis » et « disque libre sous » (#452).
const NOT_SEEN_DAYS: [u16; 3] = [7, 30, 90];
const DISK_FREE_BELOW: [u8; 2] = [5, 10];

/// Refuse (`409 machine_disabled`) un ordre vers une machine désactivée : terminal, bureau
/// distant, journaux d'événements, Windows Update. Une exécution de commande la marque `offline`
/// à la création de l'ordre (lot 2 critère 5).
pub(crate) fn require_enabled(machine: &Machine) -> Result<(), ApiError> {
    if machine.disabled_at.is_some() {
        return Err(ApiError::machine_disabled());
    }
    Ok(())
}

/// Machines de l'organisation, filtrées et paginées, triées par nom d'hôte.
#[utoipa::path(
    get,
    path = "/machines",
    tag = "machines",
    params(MachineQuery),
    responses((status = 200, body = MachinePageDto), (status = 403, body = ErrorBody))
)]
pub(crate) async fn list_machines(
    Need(ctx, _): Need<need::ViewMachines>,
    state: State,
    ApiQuery(query): ApiQuery<MachineQuery>,
) -> Result<Json<MachinePageDto>, ApiError> {
    let mut page = machine_page(&ctx.scope, &state, query).await?;
    annotate(&ctx.scope, &state, &mut page.items).await?;
    Ok(Json(page))
}

/// La même liste pour un agent IA (outil MCP `machines_list`) : ni étiquettes ni note, et pas de
/// filtre par étiquette, qui dirait lesquelles existent (#458).
pub(crate) async fn list_machines_for_agents(
    Need(ctx, _): Need<need::ViewMachines>,
    state: State,
    ApiQuery(query): ApiQuery<MachineQuery>,
) -> Result<Json<MachinePageDto>, ApiError> {
    if query.tag.is_some() {
        return Err(ApiError::invalid("tag : filtre réservé à la console"));
    }
    Ok(Json(machine_page(&ctx.scope, &state, query).await?))
}

/// Ajoute aux fiches leurs étiquettes et leur note.
async fn annotate(
    scope: &rmm_server_core::OrgScope,
    state: &ApiState,
    machines: &mut [MachineDto],
) -> Result<(), ApiError> {
    let ids: Vec<MachineId> = machines.iter().map(|m| MachineId(m.id)).collect();
    let mut found = state.db().machine_annotations(scope, &ids).await?;
    for machine in machines {
        let annotations = found.remove(&MachineId(machine.id)).unwrap_or_default();
        machine.tags = Some(annotations.tags);
        machine.note = annotations.note.map(Into::into);
    }
    Ok(())
}

/// Page de la liste, sans étiquettes ni note.
async fn machine_page(
    scope: &rmm_server_core::OrgScope,
    state: &ApiState,
    query: MachineQuery,
) -> Result<MachinePageDto, ApiError> {
    // Valeurs fermées (#452) : un seuil arbitraire est refusé, pas ignoré.
    if query
        .not_seen_days
        .is_some_and(|days| !NOT_SEEN_DAYS.contains(&days))
    {
        return Err(ApiError::invalid("not_seen_days : 7, 30 ou 90"));
    }
    if query
        .disk_free_below
        .is_some_and(|percent| !DISK_FREE_BELOW.contains(&percent))
    {
        return Err(ApiError::invalid("disk_free_below : 5 ou 10"));
    }
    for (name, value) in [
        ("q", &query.q),
        ("tag", &query.tag),
        ("agent_version", &query.agent_version),
        ("without_software", &query.without_software),
    ] {
        reject_nul(name, value.as_deref())?;
    }
    let mut filter = MachineFilter {
        hostname_contains: query.q.filter(|q| !q.trim().is_empty()),
        group_id: query.group_id.map(GroupId),
        status: query.status.map(Into::into),
        os_family: query.os.map(Into::into),
        agent_version: query.agent_version,
        include_disabled: query.include_disabled.unwrap_or(false),
        help_requested: query.help_requested.unwrap_or(false),
        not_seen_days: query.not_seen_days,
        disk_free_below: query.disk_free_below,
        stale_inventory: query.stale_inventory.unwrap_or(false),
        tag: query.tag.filter(|tag| !tag.trim().is_empty()),
        only: None,
    };
    // « Sans ce logiciel » (#524) : classé une fois, pour la page et les deux comptes.
    let mut unknown = None;
    let name = query.without_software.as_deref().map(str::trim);
    if let Some(name) = name.filter(|name| !name.is_empty()) {
        if name.chars().count() > MAX_SOFTWARE_NAME_CHARS {
            return Err(ApiError::invalid(format!(
                "without_software : {MAX_SOFTWARE_NAME_CHARS} caractères au plus"
            )));
        }
        let classes = state.db().machines_without_software(scope, name).await?;
        filter.only = Some(classes.without);
        unknown = Some(classes.unknown);
    }
    let page = state
        .db()
        .list_machines(scope, &filter, page_request(query.limit, query.offset))
        .await?;
    let total = state.db().count_machines(scope, &filter).await?;
    // Mêmes filtres, autre classe : les appareils dont on ne peut pas dire qu'ils sont « sans ».
    let software_unknown = match unknown {
        Some(only) => {
            let filter = MachineFilter {
                only: Some(only),
                ..filter.clone()
            };
            Some(state.db().count_machines(scope, &filter).await?)
        }
        None => None,
    };
    let ids: Vec<MachineId> = page.items.iter().map(|m| m.id).collect();
    let mut help = state.db().open_help_requests(scope, &ids).await?;
    let mut summaries = state.db().inventory_summaries(scope, &ids).await?;
    Ok(MachinePageDto {
        items: page
            .items
            .into_iter()
            .map(|machine| {
                let request = help.remove(&machine.id);
                let summary = summaries.remove(&machine.id);
                let mut dto = with_help(machine, request);
                dto.inventory_summary = summary.map(Into::into);
                dto
            })
            .collect(),
        next_offset: page.next_offset,
        total,
        software_unknown,
    })
}

/// Détail d'une machine.
#[utoipa::path(
    get,
    path = "/machines/{id}",
    tag = "machines",
    params(("id" = Uuid, Path)),
    responses((status = 200, body = MachineDto), (status = 404, body = ErrorBody))
)]
pub(crate) async fn get_machine(
    Need(ctx, _): Need<need::ViewMachines>,
    state: State,
    ApiPath(id): ApiPath<Uuid>,
) -> Result<Json<MachineDto>, ApiError> {
    let mut machine = machine_detail(&ctx.scope, &state, MachineId(id)).await?;
    annotate(&ctx.scope, &state, std::slice::from_mut(&mut machine)).await?;
    Ok(Json(machine))
}

/// La même fiche pour un agent IA (outil MCP `machine_get`), sans étiquettes ni note (#458).
pub(crate) async fn get_machine_for_agents(
    Need(ctx, _): Need<need::ViewMachines>,
    state: State,
    ApiPath(id): ApiPath<Uuid>,
) -> Result<Json<MachineDto>, ApiError> {
    Ok(Json(
        machine_detail(&ctx.scope, &state, MachineId(id)).await?,
    ))
}

/// Fiche, sans étiquettes ni note.
async fn machine_detail(
    scope: &rmm_server_core::OrgScope,
    state: &ApiState,
    id: MachineId,
) -> Result<MachineDto, ApiError> {
    let machine = state.db().get_machine(scope, id).await?;
    let request = state
        .db()
        .open_help_requests(scope, &[machine.id])
        .await?
        .remove(&machine.id);
    Ok(with_help(machine, request))
}

/// Fiche de la machine avec sa demande d'aide ouverte.
fn with_help(machine: Machine, request: Option<HelpRequestRecord>) -> MachineDto {
    let mut dto = MachineDto::from(machine);
    dto.help_request = request.map(HelpRequestDto::from);
    dto
}

/// Clôt la demande d'aide ouverte de l'utilisateur du poste (audité). L'ouverture d'une prise en
/// main sur la machine la clôt aussi. `404` si aucune demande n'est ouverte.
#[utoipa::path(
    post,
    path = "/machines/{id}/help-request/close",
    tag = "machines",
    params(("id" = Uuid, Path)),
    responses((status = 204), (status = 403, body = ErrorBody), (status = 404, body = ErrorBody))
)]
pub(crate) async fn close_help_request(
    Need(ctx, _): Need<need::RemoteControl>,
    state: State,
    ApiPath(id): ApiPath<Uuid>,
) -> Result<StatusCode, ApiError> {
    let machine = state.db().get_machine(&ctx.scope, MachineId(id)).await?;
    state
        .db()
        .close_help_request(&ctx.scope, machine.id, HelpCloseReason::Operator)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Retire la machine du parc (audité) : suppression logique. Elle disparaît des listes et des
/// cibles, sa session est coupée, son agent est refusé comme un inconnu ; son historique
/// (exécutions, déploiements, campagnes, audit) reste lisible sous son nom d'hôte.
#[utoipa::path(
    delete,
    path = "/machines/{id}",
    tag = "machines",
    params(("id" = Uuid, Path)),
    responses((status = 204), (status = 404, body = ErrorBody))
)]
pub(crate) async fn delete_machine(
    Need(ctx, _): Need<need::ManageMachines>,
    state: State,
    ApiPath(id): ApiPath<Uuid>,
) -> Result<StatusCode, ApiError> {
    // Lue d'abord (organisation de la portée) : il faut l'agent pour couper sa session.
    let machine = state.db().get_machine(&ctx.scope, MachineId(id)).await?;
    state.db().delete_machine(&ctx.scope, machine.id).await?;
    cut_off(&ctx.scope, &state, &machine, "machine retirée du parc");
    Ok(StatusCode::NO_CONTENT)
}

/// Dernier inventaire complet.
#[utoipa::path(
    get,
    path = "/machines/{id}/inventory",
    tag = "machines",
    params(("id" = Uuid, Path)),
    responses((status = 200, body = InventoryDto), (status = 404, body = ErrorBody))
)]
pub(crate) async fn get_inventory(
    Need(ctx, _): Need<need::ViewMachines>,
    state: State,
    ApiPath(id): ApiPath<Uuid>,
) -> Result<Json<InventoryDto>, ApiError> {
    let inventory = state.db().get_inventory(&ctx.scope, MachineId(id)).await?;
    Ok(Json(inventory.into()))
}

/// Logiciels installés sur la machine.
#[utoipa::path(
    get,
    path = "/machines/{id}/software",
    tag = "machines",
    params(("id" = Uuid, Path), PageQuery),
    responses((status = 200, body = SoftwarePageDto), (status = 404, body = ErrorBody))
)]
pub(crate) async fn list_machine_software(
    Need(ctx, _): Need<need::ViewMachines>,
    state: State,
    ApiPath(id): ApiPath<Uuid>,
    ApiQuery(query): ApiQuery<PageQuery>,
) -> Result<Json<SoftwarePageDto>, ApiError> {
    // Machine d'une autre organisation : 404, et non une liste vide.
    let machine = state.db().get_machine(&ctx.scope, MachineId(id)).await?;
    let page = state
        .db()
        .list_machine_software(
            &ctx.scope,
            machine.id,
            page_request(query.limit, query.offset),
        )
        .await?;
    Ok(Json(SoftwarePageDto::from_page(page)))
}

/// Activité de la machine, de la plus récente à la plus ancienne : scripts, paquets, correctifs et
/// demandes d'aide pour qui voit le parc ; prises en main, terminaux, fichiers et changements de
/// groupe, tirés du journal d'audit, seulement pour qui a le droit de le lire. Sans ce droit,
/// `journal_included` est faux, et demander une de ces natures est refusé (`403`, audité).
#[utoipa::path(
    get,
    path = "/machines/{id}/activity",
    tag = "machines",
    params(("id" = Uuid, Path), ActivityQuery),
    responses(
        (status = 200, body = ActivityPageDto),
        (status = 400, body = ErrorBody),
        (status = 403, body = ErrorBody),
        (status = 404, body = ErrorBody)
    )
)]
pub(crate) async fn list_machine_activity(
    Need(ctx, _): Need<need::ViewMachines>,
    state: State,
    ApiPath(id): ApiPath<Uuid>,
    ApiQuery(query): ApiQuery<ActivityQuery>,
) -> Result<Json<ActivityPageDto>, ApiError> {
    let kind = query.kind.map(ActivityKind::from);
    if kind.is_some_and(ActivityKind::needs_journal) {
        ctx.require(&state, Capability::ViewAudit).await?;
    }
    let filter = ActivityFilter {
        journal: ctx.scope.can(Capability::ViewAudit),
        kind,
        since: parse_time("since", query.since.as_deref())?,
        until: parse_time("until", query.until.as_deref())?,
        reboot_cancel: crate::reboot::cancel_scripts(),
    };
    // Machine d'une autre organisation : 404, et non une liste vide.
    let machine = state.db().get_machine(&ctx.scope, MachineId(id)).await?;
    let page = state
        .db()
        .list_machine_activity(
            &ctx.scope,
            machine.id,
            &filter,
            page_request(query.limit, query.offset),
        )
        .await?;
    Ok(Json(ActivityPageDto {
        items: page.items.into_iter().map(Into::into).collect(),
        next_offset: page.next_offset,
        journal_included: filter.journal,
        history_days: state.config().history_retention_days,
    }))
}

/// Désactive la machine : son agent est refusé à sa prochaine connexion (audité).
#[utoipa::path(
    post,
    path = "/machines/{id}/disable",
    tag = "machines",
    params(("id" = Uuid, Path)),
    responses((status = 200, body = MachineDto), (status = 404, body = ErrorBody))
)]
pub(crate) async fn disable_machine(
    Need(ctx, _): Need<need::ManageMachines>,
    state: State,
    ApiPath(id): ApiPath<Uuid>,
) -> Result<Json<MachineDto>, ApiError> {
    set_disabled(&ctx.scope, &state, MachineId(id), true).await
}

/// Réactive la machine (audité).
#[utoipa::path(
    post,
    path = "/machines/{id}/enable",
    tag = "machines",
    params(("id" = Uuid, Path)),
    responses((status = 200, body = MachineDto), (status = 404, body = ErrorBody))
)]
pub(crate) async fn enable_machine(
    Need(ctx, _): Need<need::ManageMachines>,
    state: State,
    ApiPath(id): ApiPath<Uuid>,
) -> Result<Json<MachineDto>, ApiError> {
    set_disabled(&ctx.scope, &state, MachineId(id), false).await
}

async fn set_disabled(
    scope: &rmm_server_core::OrgScope,
    state: &ApiState,
    id: MachineId,
    disabled: bool,
) -> Result<Json<MachineDto>, ApiError> {
    state.db().set_machine_disabled(scope, id, disabled).await?;
    let machine = state.db().get_machine(scope, id).await?;
    if disabled {
        cut_off(scope, state, &machine, "machine désactivée");
    }
    Ok(Json(machine.into()))
}

/// Coupe tout ce qui relie la machine au serveur : sa session de contrôle (la poignée de main
/// refuse ensuite la reconnexion) **et** ses sessions du relais (terminal, bureau, fichiers), dont
/// la jambe agent est une connexion distincte qui survivrait sinon à la coupure.
///
/// Le relais d'abord : la fin de session porte ce motif, et non la perte de la jambe agent que la
/// coupure du canal de contrôle peut entraîner.
fn cut_off(scope: &rmm_server_core::OrgScope, state: &ApiState, machine: &Machine, reason: &str) {
    state
        .relay()
        .close_machine_sessions(scope.org_id(), machine.id, reason);
    state.hub().disconnect(&machine.agent_id);
}

/// Range la machine dans un autre groupe de l'organisation (audité).
#[utoipa::path(
    put,
    path = "/machines/{id}/group",
    tag = "machines",
    params(("id" = Uuid, Path)),
    request_body = MoveMachineDto,
    responses((status = 200, body = MachineDto), (status = 404, body = ErrorBody))
)]
pub(crate) async fn move_machine(
    Need(ctx, _): Need<need::ManageMachines>,
    state: State,
    ApiPath(id): ApiPath<Uuid>,
    ApiJson(body): ApiJson<MoveMachineDto>,
) -> Result<Json<MachineDto>, ApiError> {
    let id = MachineId(id);
    state
        .db()
        .move_machine_to_group(&ctx.scope, id, GroupId(body.group_id))
        .await?;
    let machine = state.db().get_machine(&ctx.scope, id).await?;
    Ok(Json(machine.into()))
}
