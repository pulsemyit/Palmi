//! Journal d'audit de l'organisation (S8, cloisonné : C5) et journal de l'instance (actions de
//! compte et d'instance, hors organisation ; ADR 0011).

use std::collections::HashMap;
use std::time::Duration;

use axum::Json;
use axum::extract::{FromRequest, Request};
use axum::http::{HeaderValue, StatusCode};
use axum::response::Response;
use rmm_server_core::{
    ABANDONED_READ_CHECK, AuditEntry, AuditEvent, AuditExport, AuditFilter, InstanceAuditor,
    OrgScope, Outcome,
};
use serde_json::{Value, json};
use time::UtcOffset;
use time::format_description::well_known::Rfc3339;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::auth::{ApiJson, ApiQuery, Need, need};
use crate::dto::{AuditExportLabelsDto, AuditPageDto, AuditQuery, page_request, parse_time};
use crate::error::{ApiError, ErrorBody};
use crate::export_body::{ExportFile, cancellation, export_response, failed, run_detached};
use crate::routes::eventlogs::{ExportBusy, ExportSlot, csv_field, export_busy};
use crate::routes::reject_nul;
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
    request: Request,
) -> Result<Response, ApiError> {
    let filter = audit_filter(&query)?;
    let labels = read_labels(request, LABELS_READ_TIMEOUT).await?;
    check_labels(&labels, &LABEL_LIMITS)?;
    let task_state = state.0.clone();
    run_detached(&state, |cancelled| async move {
        run_export(&task_state, &ctx.scope, &query, &filter, labels, cancelled).await
    })
    .await
}

/// Délai de réception des libellés : la route est exclue du délai de requête commun.
const LABELS_READ_TIMEOUT: Duration = Duration::from_secs(60);

async fn read_labels(request: Request, limit: Duration) -> Result<AuditExportLabelsDto, ApiError> {
    let read = ApiJson::<AuditExportLabelsDto>::from_request(request, &());
    let ApiJson(labels) = tokio::time::timeout(limit, read).await.map_err(|_| {
        ApiError::new(
            StatusCode::REQUEST_TIMEOUT,
            "request_timeout",
            "requête trop longue : abandonnée",
        )
    })??;
    Ok(labels)
}

/// Prépare le fichier, puis la réponse. La tentative est inscrite ici si la préparation échoue ou si
/// `cancelled` l'arrête, sinon juste avant l'envoi ([`export_response`]).
async fn run_export(
    state: &ApiState,
    scope: &OrgScope,
    query: &AuditQuery,
    filter: &AuditFilter,
    labels: AuditExportLabelsDto,
    cancelled: CancellationToken,
) -> Result<Response, ApiError> {
    // Un export à la fois par organisation, dans les mêmes places que les exports de journaux.
    let prepared = match state.exports().try_acquire_audit(scope.org_id()) {
        Ok(slot) => prepare_export(state, scope, filter, labels, slot, &cancelled).await,
        Err(ExportBusy::Machine) => Err(ApiError::new(
            StatusCode::CONFLICT,
            "export_in_progress",
            "un export du journal d'audit est déjà en cours pour cette organisation",
        )),
        Err(busy) => Err(export_busy(busy)),
    };
    let event = AuditEvent::new("audit.export").details(json!({
        "format": "csv",
        "records": prepared.as_ref().map_or(0, |file| file.records),
        "filters": filter_summary(query),
    }));
    match prepared {
        Ok(PreparedExport { csv, slot, .. }) => {
            let file = ExportFile {
                content_type: "text/csv; charset=utf-8",
                disposition: HeaderValue::from_static("attachment; filename=\"audit.csv\""),
                content: csv,
                slot,
            };
            export_response(
                state,
                file,
                scope.clone(),
                event,
                "audit.export_interrupted",
            )
            .await
        }
        Err(error) => {
            state
                .db()
                .record_audit(scope, failed(event, &error))
                .await?;
            Err(error)
        }
    }
}

/// Fichier prêt à partir, et la place d'export qu'il garde jusqu'à la fin de l'envoi.
struct PreparedExport {
    records: usize,
    csv: String,
    slot: ExportSlot,
}

/// Garde la place d'une lecture abandonnée tant que sa session PostgreSQL peut lui survivre. Rendue
/// aussitôt, une suite d'abandons laisserait derrière elle des sessions que ni les places ni le pool,
/// qui ne compte plus une connexion fermée, ne limiteraient.
pub(crate) fn release_after_abandoned_read(slot: ExportSlot) {
    tokio::spawn(async move {
        tokio::time::sleep(ABANDONED_READ_CHECK).await;
        drop(slot);
    });
}

/// Lit les entrées, puis les noms des machines, puis construit le fichier. Toute erreur revient à
/// l'appelant, qui l'inscrit au journal avant de la rendre.
async fn prepare_export(
    state: &ApiState,
    scope: &OrgScope,
    filter: &AuditFilter,
    labels: AuditExportLabelsDto,
    slot: ExportSlot,
    cancelled: &CancellationToken,
) -> Result<PreparedExport, ApiError> {
    let config = state.config();
    let max_records = config.audit_export_max_records;
    let max_bytes = config.export_max_bytes;
    let read = state
        .db()
        .export_audit(scope, filter, max_records, max_bytes);
    let read = tokio::time::timeout(config.export_timeout, read);
    let read = match cancelled.run_until_cancelled(read).await {
        Some(Ok(read)) => read?,
        Some(Err(_)) => {
            release_after_abandoned_read(slot);
            return Err(ApiError::new(
                StatusCode::GATEWAY_TIMEOUT,
                "export_timeout",
                "l'export du journal d'audit a dépassé sa durée maximale : réduire la période",
            ));
        }
        None => {
            release_after_abandoned_read(slot);
            return Err(cancellation(state));
        }
    };
    let entries = match read {
        AuditExport::Entries(entries) => entries,
        AuditExport::TooManyRecords => {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "export_too_many_records",
                format!("plus de {max_records} entrées : réduire la période"),
            ));
        }
        AuditExport::TooLarge => return Err(export_too_large()),
    };
    let names = cancelled
        .run_until_cancelled(machine_names(state, scope, &entries))
        .await
        .unwrap_or_else(|| Err(cancellation(state)))?;
    // Des dizaines de mégaoctets à mettre en forme : hors du fil asynchrone. La place suit le
    // travail, qui s'arrête à la ligne en cours si l'export est annulé.
    let stop = cancelled.clone();
    let built = tokio::task::spawn_blocking(move || -> Result<PreparedExport, ApiError> {
        let csv = to_csv(&entries, &names, &labels, max_bytes, &stop)?;
        Ok(PreparedExport {
            records: entries.len(),
            csv,
            slot,
        })
    })
    .await
    .map_err(|error| {
        tracing::error!(%error, "construction de l'export d'audit interrompue");
        ApiError::internal()
    })?;
    if cancelled.is_cancelled() {
        return Err(cancellation(state));
    }
    built
}

fn export_too_large() -> ApiError {
    ApiError::new(
        StatusCode::UNPROCESSABLE_ENTITY,
        "export_too_large",
        "export trop volumineux : réduire la période",
    )
}

/// Bornes des libellés reçus de la console. Les longueurs sont en caractères Unicode.
struct LabelLimits {
    key_chars: usize,
    label_chars: usize,
    entries: usize,
}

/// Une clé est un code d'action (33 caractères au plus aujourd'hui) ou un identifiant de membre (32).
/// Un libellé est un mot de l'écran (71 au plus), un nom (100 à la saisie) ou, à défaut de nom, une
/// adresse de courriel (254). Le plus grand dictionnaire est celui des membres de l'organisation.
/// La console tient les mêmes bornes (`AUDIT_LABEL_LIMITS`, `audit-export.ts`).
const LABEL_LIMITS: LabelLimits = LabelLimits {
    key_chars: 128,
    label_chars: 256,
    entries: 10_000,
};

fn check_labels(labels: &AuditExportLabelsDto, limits: &LabelLimits) -> Result<(), ApiError> {
    let LabelLimits {
        key_chars,
        label_chars,
        entries,
    } = *limits;
    if !labels.columns.is_empty() && labels.columns.len() != CSV_COLUMNS.len() {
        return Err(ApiError::invalid("columns : onze en-têtes attendus"));
    }
    let longer = |text: &str, max: usize| text.chars().count() > max;
    if labels.columns.iter().any(|c| longer(c, label_chars)) {
        return Err(ApiError::invalid(format!(
            "columns : {label_chars} caractères au plus par en-tête"
        )));
    }
    for (name, words) in [
        ("actions", &labels.actions),
        ("actors", &labels.actors),
        ("actor_kinds", &labels.actor_kinds),
        ("target_kinds", &labels.target_kinds),
        ("outcomes", &labels.outcomes),
    ] {
        if words.len() > entries {
            return Err(ApiError::invalid(format!(
                "{name} : {entries} entrées au plus"
            )));
        }
        if words.keys().any(|key| longer(key, key_chars)) {
            return Err(ApiError::invalid(format!(
                "{name} : {key_chars} caractères au plus par clé"
            )));
        }
        if words.values().any(|label| longer(label, label_chars)) {
            return Err(ApiError::invalid(format!(
                "{name} : {label_chars} caractères au plus par libellé"
            )));
        }
    }
    Ok(())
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
///
/// Le fichier fait au plus `max_bytes` octets, guillemets et échappement compris : chaque ligne est
/// comptée avant d'être ajoutée, et la première de trop arrête la construction. `cancelled` l'arrête
/// aussi, entre deux lignes.
fn to_csv(
    entries: &[AuditEntry],
    machines: &HashMap<Uuid, String>,
    labels: &AuditExportLabelsDto,
    max_bytes: usize,
    cancelled: &CancellationToken,
) -> Result<String, ApiError> {
    let header: Vec<String> = if labels.columns.is_empty() {
        CSV_COLUMNS.iter().map(|c| csv_field(c)).collect()
    } else {
        labels.columns.iter().map(|c| csv_field(c)).collect()
    };
    let mut out = String::new();
    push_line(
        &mut out,
        &format!("\u{feff}{}\r\n", header.join(",")),
        max_bytes,
    )?;
    let word = |words: &HashMap<String, String>, code: &str| {
        words.get(code).map_or(code, String::as_str).to_owned()
    };
    for e in entries {
        if cancelled.is_cancelled() {
            // Personne n'attend plus ce résultat : la trace porte la raison de l'annulation.
            return Err(ApiError::internal());
        }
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
        push_line(&mut out, &format!("{}\r\n", line.join(",")), max_bytes)?;
    }
    Ok(out)
}

/// Ajoute une ligne si le fichier reste dans `max_bytes` ; sinon, le tampon ne grandit pas.
fn push_line(out: &mut String, line: &str, max_bytes: usize) -> Result<(), ApiError> {
    if out.len().saturating_add(line.len()) > max_bytes {
        return Err(export_too_large());
    }
    out.push_str(line);
    Ok(())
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

/// Longueur maximale d'un filtre, en caractères : comme un libellé de l'export, bien au-delà des
/// codes et des identifiants inscrits au journal. Les filtres d'un export sont recopiés dans sa trace.
const MAX_FILTER_CHARS: usize = 256;

fn audit_filter(query: &AuditQuery) -> Result<AuditFilter, ApiError> {
    for (name, value) in [
        ("action", &query.action),
        ("actor_id", &query.actor_id),
        ("target_kind", &query.target_kind),
        ("target_id", &query.target_id),
        ("since", &query.since),
        ("until", &query.until),
        ("via", &query.via),
    ] {
        reject_nul(name, value.as_deref())?;
        if value
            .as_ref()
            .is_some_and(|value| value.chars().count() > MAX_FILTER_CHARS)
        {
            return Err(ApiError::invalid(format!(
                "{name} : {MAX_FILTER_CHARS} caractères au plus"
            )));
        }
    }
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

#[cfg(test)]
mod tests {
    use rmm_server_core::OrgId;
    use time::OffsetDateTime;

    use super::*;

    #[test]
    fn un_filtre_trop_long_est_refuse() {
        let fields: [fn(&mut AuditQuery) -> &mut Option<String>; 7] = [
            |q| &mut q.action,
            |q| &mut q.actor_id,
            |q| &mut q.target_kind,
            |q| &mut q.target_id,
            |q| &mut q.via,
            |q| &mut q.since,
            |q| &mut q.until,
        ];
        for (index, field) in fields.into_iter().enumerate() {
            let mut query = AuditQuery::default();
            *field(&mut query) = Some("é".repeat(MAX_FILTER_CHARS + 1));
            let error = audit_filter(&query).expect_err("au-delà de la borne");
            assert_eq!(error.status(), StatusCode::BAD_REQUEST);
            assert_eq!(error.code(), "invalid");
            assert!(error.message().contains("256 caractères"), "{error}");
            // À la borne, un filtre de texte passe ; une date reste soumise à son format.
            if index < 5 {
                *field(&mut query) = Some("é".repeat(MAX_FILTER_CHARS));
                audit_filter(&query).expect("à la borne");
            }
        }
    }

    #[tokio::test]
    async fn des_libelles_qui_n_arrivent_pas_sont_abandonnes() {
        let silent = futures_util::stream::pending::<std::io::Result<axum::body::Bytes>>();
        let request = Request::builder()
            .header("content-type", "application/json")
            .body(axum::body::Body::from_stream(silent))
            .expect("requête");
        let read = read_labels(request, Duration::from_millis(50));
        let error = tokio::time::timeout(Duration::from_secs(5), read)
            .await
            .expect("lecture bornée")
            .expect_err("corps jamais reçu");
        assert_eq!(error.status(), StatusCode::REQUEST_TIMEOUT);
        assert_eq!(error.code(), "request_timeout");
    }

    const LIMITS: LabelLimits = LabelLimits {
        key_chars: 4,
        label_chars: 6,
        entries: 2,
    };

    fn words(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect()
    }

    /// Les mêmes mots, tour à tour dans chaque dictionnaire.
    fn in_each_dictionary(pairs: &[(&str, &str)]) -> [AuditExportLabelsDto; 5] {
        let mut all: [AuditExportLabelsDto; 5] = std::array::from_fn(|_| Default::default());
        all[0].actions = words(pairs);
        all[1].actors = words(pairs);
        all[2].actor_kinds = words(pairs);
        all[3].target_kinds = words(pairs);
        all[4].outcomes = words(pairs);
        all
    }

    fn assert_refused(labels: &AuditExportLabelsDto) {
        let error = check_labels(labels, &LIMITS).expect_err("au-delà de la borne");
        assert_eq!(error.status(), StatusCode::BAD_REQUEST);
        assert_eq!(error.code(), "invalid");
    }

    #[test]
    fn a_la_borne_les_libelles_sont_acceptes() {
        // En caractères, non en octets : « é » en fait deux.
        for labels in in_each_dictionary(&[("éééé", "éééééé"), ("b", "")]) {
            check_labels(&labels, &LIMITS).expect("à la borne");
        }
        let labels = AuditExportLabelsDto {
            columns: vec!["éééééé".into(); CSV_COLUMNS.len()],
            ..Default::default()
        };
        check_labels(&labels, &LIMITS).expect("à la borne");
    }

    #[test]
    fn une_cle_trop_longue_est_refusee() {
        in_each_dictionary(&[("abcde", "x")])
            .iter()
            .for_each(assert_refused);
    }

    #[test]
    fn un_libelle_trop_long_est_refuse() {
        in_each_dictionary(&[("a", "abcdefg")])
            .iter()
            .for_each(assert_refused);
        let mut columns = vec!["x".to_owned(); CSV_COLUMNS.len()];
        columns[3] = "abcdefg".into();
        assert_refused(&AuditExportLabelsDto {
            columns,
            ..Default::default()
        });
    }

    #[test]
    fn trop_d_entrees_dans_un_dictionnaire_sont_refusees() {
        in_each_dictionary(&[("a", "x"), ("b", "x"), ("c", "x")])
            .iter()
            .for_each(assert_refused);
    }

    fn entry(details: Value) -> AuditEntry {
        AuditEntry {
            id: 1,
            event_id: Uuid::nil(),
            organization_id: OrgId::new("org-essai").expect("organisation"),
            occurred_at: OffsetDateTime::UNIX_EPOCH,
            actor_kind: "user".into(),
            actor_id: "u1".into(),
            action: "script.update".into(),
            target_kind: None,
            target_id: None,
            outcome: Outcome::Success,
            source_ip: None,
            details,
        }
    }

    /// La borne porte sur le fichier écrit : guillemets doublés et libellés compris, à l'octet près.
    #[test]
    fn le_volume_compte_est_celui_du_fichier() {
        let entries = [entry(json!({ "a": "\"\"\"" })), entry(json!({}))];
        let labels = AuditExportLabelsDto {
            actors: words(&[("u1", "Dupont; \"Camille\"")]),
            ..Default::default()
        };
        let names = HashMap::new();
        let whole = to_csv(
            &entries,
            &names,
            &labels,
            usize::MAX,
            &CancellationToken::new(),
        )
        .expect("sans borne");
        assert!(whole.contains("\"Dupont; \"\"Camille\"\"\""), "{whole}");
        let exact = to_csv(
            &entries,
            &names,
            &labels,
            whole.len(),
            &CancellationToken::new(),
        )
        .expect("à la borne");
        assert_eq!(exact, whole);
        for max_bytes in [whole.len() - 1, 10] {
            let error = to_csv(
                &entries,
                &names,
                &labels,
                max_bytes,
                &CancellationToken::new(),
            )
            .expect_err("un octet de trop");
            assert_eq!(error.status(), StatusCode::UNPROCESSABLE_ENTITY);
            assert_eq!(error.code(), "export_too_large");
        }
    }

    /// Un export abandonné ne met pas en forme les lignes restantes.
    #[test]
    fn un_export_annule_arrete_la_mise_en_forme() {
        let entries = [entry(json!({}))];
        let (names, labels) = (HashMap::new(), AuditExportLabelsDto::default());
        let cancelled = CancellationToken::new();
        to_csv(&entries, &names, &labels, usize::MAX, &cancelled).expect("export en cours");
        cancelled.cancel();
        to_csv(&entries, &names, &labels, usize::MAX, &cancelled).expect_err("export annulé");
    }

    #[test]
    fn une_ligne_de_trop_n_agrandit_pas_le_tampon() {
        let mut out = String::from("abc");
        let capacity = out.capacity();
        push_line(&mut out, "defg", 6).expect_err("au-delà");
        assert_eq!((out.as_str(), out.capacity()), ("abc", capacity));
    }
}
