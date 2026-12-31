//! Import de la liste signée des versions d'agent certifiées (ADR 0049 § 7, choix C2).
//!
//! Même droit que la publication d'une version : administrateur de l'instance. L'authenticité vient de la
//! signature de l'éditeur, vérifiée avant toute écriture, pas de la voie d'entrée. Chaque import, accepté ou
//! refusé, entre au journal de l'instance. Le serveur ne télécharge jamais de liste lui-même.
//!
//! N'existe que dans un profil d'instance : ailleurs, `404`. L'état de la liste est rendu avec les versions
//! publiées (`GET /agent-releases`).

use axum::Json;
use axum::body::Body;
use axum::http::StatusCode;
use futures_util::StreamExt as _;
use rmm_server_core::certified_agents::{ListRefusal, MAX_LIST_BYTES};
use rmm_server_core::repo::certified_agents::{IMPORT_ACTION, StoredList};
use rmm_server_core::{AuditEvent, Outcome};
use serde_json::json;
use time::OffsetDateTime;

use crate::auth::{Ctx, Need, need};
use crate::dto_agent_updates::{AgentCertificationDto, SignedCertifiedListBody};
use crate::error::{ApiError, ErrorBody};
use crate::state::ApiState;

type State = axum::extract::State<ApiState>;

impl From<ListRefusal> for ApiError {
    fn from(refusal: ListRefusal) -> Self {
        let status = match refusal {
            ListRefusal::TooLarge => StatusCode::PAYLOAD_TOO_LARGE,
            ListRefusal::NoKeys | ListRefusal::Older => StatusCode::CONFLICT,
            ListRefusal::Unreadable
            | ListRefusal::BadSignature
            | ListRefusal::RevokedKey
            | ListRefusal::InvalidDocument(_)
            | ListRefusal::ForbiddenRevocation => StatusCode::BAD_REQUEST,
        };
        Self::new(status, refusal.code(), refusal.to_string())
    }
}

/// Lit le corps sans jamais garder plus de [`MAX_LIST_BYTES`]. Un envoi coupé est illisible.
async fn read_list(body: Body) -> Result<Vec<u8>, ListRefusal> {
    let mut stream = body.into_data_stream();
    let mut bytes = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| ListRefusal::Unreadable)?;
        if bytes.len() + chunk.len() > MAX_LIST_BYTES {
            return Err(ListRefusal::TooLarge);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

/// Inscrit au journal de l'instance un import refusé faute de droit, en plus du refus déjà tracé dans
/// l'organisation. Même borne d'écriture que les autres refus (#31).
async fn record_unauthorized(ctx: &Ctx, state: &ApiState) -> Result<(), ApiError> {
    let actor = ctx.scope.actor();
    let now = std::time::Instant::now();
    if state
        .denials()
        .check("", &actor.id(), IMPORT_ACTION, now)
        .record
    {
        let event = AuditEvent::new(IMPORT_ACTION)
            .outcome(Outcome::Denied)
            .details(json!({ "capability": "instance_admin" }));
        state
            .db()
            .record_instance_audit(actor, ctx.scope.source_ip(), event)
            .await?;
    }
    Ok(())
}

/// Importe la liste signée des versions d'agent certifiées (administrateur de l'instance, inscrit au journal
/// de l'instance : `agent_certification.import`). Le corps est le fichier de l'éditeur, 256 Kio au plus. Une
/// liste refusée laisse la précédente en place. `404` hors d'un profil d'instance.
#[utoipa::path(
    put,
    path = "/agent-certification",
    tag = "agent-updates",
    request_body(content = SignedCertifiedListBody, content_type = "application/json"),
    responses(
        (status = 200, body = AgentCertificationDto),
        (status = 400, body = ErrorBody),
        (status = 403, body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 409, body = ErrorBody),
        (status = 413, body = ErrorBody)
    )
)]
pub(crate) async fn import_certified_list(
    Need(ctx, _): Need<need::Authenticated>,
    state: State,
    body: Body,
) -> Result<Json<AgentCertificationDto>, ApiError> {
    let in_profile = state.config().profile.is_some();
    if let Err(forbidden) = ctx.require_instance_admin(&state).await {
        if in_profile {
            record_unauthorized(&ctx, &state).await?;
        }
        return Err(forbidden);
    }
    if !in_profile {
        return Err(ApiError::not_found());
    }
    let keys = &state.config().certification_keys;
    let (actor, source_ip) = (ctx.scope.actor(), ctx.scope.source_ip());
    let bytes = match read_list(body).await {
        Ok(bytes) => bytes,
        Err(refusal) => {
            state
                .db()
                .record_refused_certified_list(actor, source_ip, &refusal)
                .await?;
            return Err(refusal.into());
        }
    };
    let list = state
        .db()
        .import_certified_list(actor, source_ip, keys, &bytes)
        .await??;
    Ok(Json(AgentCertificationDto::new(
        keys,
        &StoredList::Valid(list),
        OffsetDateTime::now_utc(),
    )))
}
