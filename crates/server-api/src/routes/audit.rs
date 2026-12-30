//! Journal d'audit de l'organisation (S8, cloisonné : C5) et journal de l'instance (actions de
//! compte et d'instance, hors organisation ; ADR 0011).

use std::collections::HashMap;

use axum::Json;
use axum::http::header::{CONTENT_DISPOSITION, CONTENT_TYPE};
use axum::http::{HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use rmm_server_core::{
    AuditEntry, AuditEvent, AuditExport, AuditFilter, InstanceAuditor, OrgScope, Outcome,
};
use serde_json::{Value, json};
use time::UtcOffset;
use time::format_description::well_known::Rfc3339;
use uuid::Uuid;

use crate::auth::{ApiJson, ApiQuery, Need, need};
use crate::dto::{AuditExportLabelsDto, AuditPageDto, AuditQuery, page_request, parse_time};
use crate::error::{ApiError, ErrorBody};
use crate::routes::eventlogs::{ExportBusy, csv_field, export_busy};
use crate::state::ApiState;

/// Entrées du journal d'audit, du plus récent au plus ancien.
#[utoipa::path(
    get,
    path = "/audit",
    tag = "audit",
    params(AuditQuery),
    responses((status = 200, body = AuditPageDto), (status = 403, body = ErrorBody))
)]
pub(crate) async fn list_audit(
    Need(ctx, _): Need<need::ViewAudit>,
    state: axum::extract::State<ApiState>,
    ApiQuery(query): ApiQuery<AuditQuery>,
) -> Result<Json<AuditPageDto>, ApiError> {
    let filter = audit_filter(&query)?;
    let page = state
        .db()
        .list_audit_filtered(&ctx.scope, &filter, page_request(query.limit, query.offset))
        .await?;
    Ok(Json(AuditPageDto::from_page(page)))
}

/// En-têtes du fichier exporté quand la console n'en donne pas.
const CSV_COLUMNS: [&str; 11] = [
    "occurred_at",
    "actor",
    "actor_id",
    "action_label",
    "action",
    "target_type",
    "target",
    "target_id",
    "outcome",
    "ip_address",
    "details",
];

/// Exporte en CSV le journal d'audit de l'organisation : toutes les entrées que retiennent les
/// filtres de `GET /audit` (`limit` et `offset` sont sans effet), du plus récent au plus ancien.
///
/// Au-delà de 50 000 entrées ou du volume maximal d'un export, rien n'est rendu (`422`) : un fichier
/// n'est jamais coupé. L'export est lui-même inscrit au journal (`audit.export`), réussi ou non ;
/// sans cette trace, aucun fichier n'est rendu.
#[utoipa::path(
    post,
    path = "/audit/export",
    tag = "audit",
    params(AuditQuery),
    request_body = AuditExportLabelsDto,
    responses(
        (status = 200, description = "Fichier CSV", content((String = "text/csv"))),
        (status = 400, body = ErrorBody),
        (status = 403, body = ErrorBody),
        (status = 409, body = ErrorBody),
        (status = 422, body = ErrorBody),
        (status = 504, body = ErrorBody)
    )
)]
pub(crate) async fn export_audit(
    Need(ctx, _): Need<need::ViewAudit>,
    state: axum::extract::State<ApiState>,
    ApiQuery(query): ApiQuery<AuditQuery>,
    ApiJson(labels): ApiJson<AuditExportLabelsDto>,
) -> Result<Response, ApiError> {
    if !labels.columns.is_empty() && labels.columns.len() != CSV_COLUMNS.len() {
        return Err(ApiError::invalid("columns : onze en-têtes attendus"));
    }
    let filter = audit_filter(&query)?;
    let config = state.config();
    let max_records = config.audit_export_max_records;
    // Un export à la fois par organisation, dans les mêmes places que les exports de journaux.
    let slot = state.exports().try_acquire_audit(ctx.scope.org_id());
    let read = match &slot {
        Ok(_) => {
            let read =
                state
                    .db()
                    .export_audit(&ctx.scope, &filter, max_records, config.export_max_bytes);
            match tokio::time::timeout(config.export_timeout, read).await {
                Ok(result) => match result? {
                    AuditExport::Entries(entries) => Ok(entries),
                    AuditExport::TooManyRecords => Err(ApiError::new(
                        StatusCode::UNPROCESSABLE_ENTITY,
                        "export_too_many_records",
                        format!("plus de {max_records} entrées : réduire la période"),
                    )),
                    AuditExport::TooLarge => Err(ApiError::new(
                        StatusCode::UNPROCESSABLE_ENTITY,
                        "export_too_large",
                        "export trop volumineux : réduire la période",
                    )),
                },
                Err(_) => Err(ApiError::new(
                    StatusCode::GATEWAY_TIMEOUT,
                    "export_timeout",
                    "l'export du journal d'audit a dépassé sa durée maximale : réduire la période",
                )),
            }
        }
        Err(ExportBusy::Machine) => Err(ApiError::new(
            StatusCode::CONFLICT,
            "export_in_progress",
            "un export du journal d'audit est déjà en cours pour cette organisation",
        )),
        Err(busy) => Err(export_busy(*busy)),
    };
    let body = match read {
        Ok(entries) => {
            let names = machine_names(&state, &ctx.scope, &entries).await?;
            Ok((entries.len(), to_csv(&entries, &names, &labels)?))
        }
        Err(error) => Err(error),
    };

    // La trace précède la réponse : sans elle, le fichier ne part pas.
    let mut details = json!({
        "format": "csv",
        "records": body.as_ref().map_or(0, |(records, _)| *records),
        "filters": filter_summary(&query),
    });
    let outcome = match &body {
        Ok(_) => Outcome::Success,
        Err(error) => {
            details["error"] = json!(error.code());
            Outcome::Failure
        }
    };
    state
        .db()
        .record_audit(
            &ctx.scope,
            AuditEvent::new("audit.export")
                .outcome(outcome)
                .details(details),
        )
        .await?;
    let (_, csv) = body?;
    Ok((
        [
            (
                CONTENT_TYPE,
                HeaderValue::from_static("text/csv; charset=utf-8"),
            ),
            (
                CONTENT_DISPOSITION,
                HeaderValue::from_static("attachment; filename=\"audit.csv\""),
            ),
        ],
        csv,
    )
        .into_response())
}

/// Filtres posés, recopiés dans la trace de l'export. Sous la clé `filters` : une clé `via` à la
/// racine des détails ferait passer l'entrée pour l'action d'un agent IA.
fn filter_summary(query: &AuditQuery) -> Value {
    let outcome = query.outcome.map(|o| Outcome::from(o).as_str());
    let fields = [
        ("action", query.action.as_deref()),
        ("actor_id", query.actor_id.as_deref()),
        ("target_kind", query.target_kind.as_deref()),
        ("target_id", query.target_id.as_deref()),
        ("outcome", outcome),
        ("since", query.since.as_deref()),
        ("until", query.until.as_deref()),
        ("via", query.via.as_deref()),
    ];
    Value::Object(
        fields
            .into_iter()
            .filter_map(|(key, value)| Some((key.to_owned(), Value::from(value?))))
            .collect(),
    )
}

/// Noms des machines visées par les entrées, dans l'organisation seulement.
async fn machine_names(
    state: &ApiState,
    scope: &OrgScope,
    entries: &[AuditEntry],
) -> Result<HashMap<Uuid, String>, ApiError> {
    let mut ids: Vec<Uuid> = entries
        .iter()
        .filter(|e| e.target_kind.as_deref() == Some("machine"))
        .filter_map(|e| Uuid::parse_str(e.target_id.as_deref()?).ok())
        .collect();
    ids.sort_unstable();
    ids.dedup();
    Ok(state.db().audit_machine_names(scope, &ids).await?)
}

/// Fichier CSV (UTF-8 avec BOM, pour les tableurs) : mêmes règles de cellule que l'export des
/// journaux Windows. Les dates sont en UTC (RFC 3339, suffixe `Z`) ; les détails sont ceux que
/// l'écran affiche, en JSON.
fn to_csv(
    entries: &[AuditEntry],
    machines: &HashMap<Uuid, String>,
    labels: &AuditExportLabelsDto,
) -> Result<String, ApiError> {
    let header: Vec<String> = if labels.columns.is_empty() {
        CSV_COLUMNS.iter().map(|c| csv_field(c)).collect()
    } else {
        labels.columns.iter().map(|c| csv_field(c)).collect()
    };
    let mut out = String::from("\u{feff}");
    out.push_str(&header.join(","));
    out.push_str("\r\n");
    let word = |words: &HashMap<String, String>, code: &str| {
        words.get(code).map_or(code, String::as_str).to_owned()
    };
    for e in entries {
        let occurred_at = e
            .occurred_at
            .to_offset(UtcOffset::UTC)
            .format(&Rfc3339)
            .map_err(|error| {
                tracing::error!(%error, id = e.id, "date d'audit hors RFC 3339");
                ApiError::internal()
            })?;
        let actor = if e.actor_kind == "user" {
            word(&labels.actors, &e.actor_id)
        } else {
            word(&labels.actor_kinds, &e.actor_kind)
        };
        let target_kind = e.target_kind.as_deref().unwrap_or_default();
        let target = e
            .target_id
            .as_deref()
            .filter(|_| target_kind == "machine")
            .and_then(|id| Uuid::parse_str(id).ok())
            .and_then(|id| machines.get(&id).cloned())
            .unwrap_or_default();
        let details = match &e.details {
            Value::Null => String::new(),
            Value::Object(map) if map.is_empty() => String::new(),
            other => other.to_string(),
        };
        let fields = [
            occurred_at,
            actor,
            e.actor_id.clone(),
            word(&labels.actions, &e.action),
            e.action.clone(),
            word(&labels.target_kinds, target_kind),
            target,
            e.target_id.clone().unwrap_or_default(),
            word(&labels.outcomes, e.outcome.as_str()),
            e.source_ip.map(|ip| ip.to_string()).unwrap_or_default(),
            details,
        ];
        let line: Vec<String> = fields.iter().map(|f| csv_field(f)).collect();
        out.push_str(&line.join(","));
        out.push_str("\r\n");
    }
    Ok(out)
}

/// Journal de l'**instance** : actions de compte (connexion, double authentification, mot de
/// passe) et d'administration de l'instance, sans organisation. Réservé à l'administrateur de
/// l'instance (rôle global) ; tout rôle d'organisation, propriétaire compris, reçoit 403 (refus
/// audité dans son organisation).
#[utoipa::path(
    get,
    path = "/instance/audit",
    tag = "audit",
    params(AuditQuery),
    responses((status = 200, body = AuditPageDto), (status = 403, body = ErrorBody))
)]
pub(crate) async fn list_instance_audit(
    Need(ctx, _): Need<need::Authenticated>,
    state: axum::extract::State<ApiState>,
    ApiQuery(query): ApiQuery<AuditQuery>,
) -> Result<Json<AuditPageDto>, ApiError> {
    ctx.require_instance_admin(&state).await?;
    let auditor = InstanceAuditor::from_verified_global_role(ctx.global_role)
        .ok_or_else(ApiError::forbidden)?;
    let filter = audit_filter(&query)?;
    let page = state
        .db()
        .list_instance_audit(&auditor, &filter, page_request(query.limit, query.offset))
        .await?;
    Ok(Json(AuditPageDto::from_page(page)))
}

fn audit_filter(query: &AuditQuery) -> Result<AuditFilter, ApiError> {
    Ok(AuditFilter {
        action: query.action.clone().filter(|a| !a.is_empty()),
        actor_id: query.actor_id.clone(),
        target_kind: query.target_kind.clone(),
        target_id: query.target_id.clone(),
        outcome: query.outcome.map(Into::into),
        since: parse_time("since", query.since.as_deref())?,
        until: parse_time("until", query.until.as_deref())?,
        via: query.via.clone().filter(|v| !v.is_empty()),
    })
}
