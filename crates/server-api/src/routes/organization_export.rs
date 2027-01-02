//! Export des données de l'organisation (issue #552, ADR 0051) : une archive ZIP, produite et envoyée au
//! fil de l'eau.
//!
//! - **Mémoire** : une ligne de la base, l'état du compresseur et un morceau de 64 Kio environ. Le morceau suivant
//!   attend que la connexion ait pris le précédent, et la lecture de la base attend avec lui.
//! - **Jamais un fichier coupé pris pour complet** : le corps ne se termine normalement que sur
//!   [`Part::End`], envoyé après la dernière entrée de l'archive et l'inscription au journal. Toute autre
//!   fin est une erreur pour le client.
//! - **Trace** : `organization.export_start` avant le premier octet, puis `organization.export` ou
//!   `organization.export_interrupted`, reliées par `details.export_id`.

use std::fmt::Write as _;
use std::io::{self, Write};
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::task::{Context, Poll};
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::extract::{FromRequest as _, Request};
use axum::http::header::{CONTENT_DISPOSITION, CONTENT_TYPE};
use axum::http::{HeaderValue, StatusCode};
use axum::response::{IntoResponse as _, Response};
use futures_util::Stream;
use rmm_server_core::repo::organization_export::{
    DATASETS, ExportFormat, ExportSink, Fate, ORGANIZATION_DATA,
};
use rmm_server_core::{AuditEvent, OrgScope};
use serde_json::{Map, Value, json};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use tokio::sync::{mpsc, oneshot};
use uuid::Uuid;
use zip::write::{SimpleFileOptions, StreamWriter};
use zip::{CompressionMethod, ZipWriter};

use crate::auth::{ApiJson, Need, need, require_fresh_login};
use crate::dto_organization_export::{ExportedMemberDto, OrganizationExportRequestDto};
use crate::error::{ApiError, ErrorBody};
use crate::export_body::{STOP_GRACE, client_closed, failed};
use crate::routes::audit::release_after_abandoned_read;
use crate::routes::eventlogs::{ExportBusy, ExportSlot, csv_field};
use crate::state::ApiState;

/// Version de la forme de l'archive, dans `manifest.json`.
const FORMAT_VERSION: u32 = 1;
/// Taille à partir de laquelle un morceau part.
const CHUNK_BYTES: usize = 64 * 1024;
/// Délai de réception de la demande : la route est exclue du délai de requête commun.
const REQUEST_READ_TIMEOUT: Duration = Duration::from_secs(60);
/// Bornes de la demande. La console abrège les noms trop longs (`organization-export.ts`).
const MAX_MEMBERS: usize = 5_000;
const MAX_TEXT_CHARS: usize = 256;

const STARTED: &str = "organization.export_start";
const FINISHED: &str = "organization.export";
const INTERRUPTED: &str = "organization.export_interrupted";

const MEMBER_COLUMNS: &[&str] = &[
    "user_id",
    "name",
    "email",
    "role",
    "two_factor_enabled",
    "disabled",
    "joined_at",
    "last_sign_in_at",
];

/// Exporte toutes les données de l'organisation dans une archive ZIP. Propriétaire seulement, connexion
/// de moins de 15 minutes, un seul export à la fois par organisation.
///
/// L'archive est envoyée pendant sa préparation, sans longueur annoncée : une réponse qui se termine par
/// une erreur est un export interrompu, et son contenu n'est pas une archive lisible.
#[utoipa::path(
    post,
    path = "/organization/export",
    tag = "organisation",
    request_body = OrganizationExportRequestDto,
    responses(
        (status = 200, description = "Archive ZIP", content((Vec<u8> = "application/zip"))),
        (status = 400, body = ErrorBody),
        (status = 403, body = ErrorBody),
        (status = 409, body = ErrorBody),
        (status = 413, body = ErrorBody)
    )
)]
pub(crate) async fn export_organization(
    Need(ctx, _): Need<need::ExportOrganization>,
    state: axum::extract::State<ApiState>,
    request: Request,
) -> Result<Response, ApiError> {
    require_fresh_login(&ctx)?;
    let read = ApiJson::<OrganizationExportRequestDto>::from_request(request, &());
    let ApiJson(request) = tokio::time::timeout(REQUEST_READ_TIMEOUT, read)
        .await
        .map_err(|_| {
            ApiError::new(
                StatusCode::REQUEST_TIMEOUT,
                "request_timeout",
                "requête trop longue : abandonnée",
            )
        })??;
    check_request(&ctx.scope, &request)?;
    // Tâche tracée, attendue à l'arrêt du serveur : le départ du client pendant l'inscription du début
    // n'empêche pas d'inscrire la fin.
    let (ready, started) = oneshot::channel();
    let task_state = state.0.clone();
    state
        .relay()
        .spawn_traced(async move { run(task_state, ctx.scope, request, ready).await });
    let body = started.await.map_err(|error| {
        tracing::error!(%error, "export d'organisation interrompu avant l'envoi");
        ApiError::internal()
    })??;
    Ok((
        [
            (CONTENT_TYPE, HeaderValue::from_static("application/zip")),
            (
                CONTENT_DISPOSITION,
                HeaderValue::from_static("attachment; filename=\"organization-export.zip\""),
            ),
        ],
        Body::from_stream(body),
    )
        .into_response())
}

fn check_request(scope: &OrgScope, request: &OrganizationExportRequestDto) -> Result<(), ApiError> {
    if request.organization_id != scope.org_id().as_str() {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "organization_changed",
            "l'organisation active a changé : rechargez la page",
        ));
    }
    if request.members.len() > MAX_MEMBERS {
        return Err(ApiError::invalid(format!(
            "members : {MAX_MEMBERS} au plus"
        )));
    }
    let long = |text: &str| text.chars().count() > MAX_TEXT_CHARS;
    let member_long = |m: &ExportedMemberDto| {
        [&m.user_id, &m.name, &m.email, &m.role]
            .into_iter()
            .any(|text| long(text))
    };
    if long(&request.name) || request.members.iter().any(member_long) {
        return Err(ApiError::invalid(format!(
            "name, members : {MAX_TEXT_CHARS} caractères au plus par texte"
        )));
    }
    Ok(())
}

/// Mène l'export de bout en bout. `ready` reçoit le corps de la réponse dès que le début est inscrit.
async fn run(
    state: ApiState,
    scope: OrgScope,
    request: OrganizationExportRequestDto,
    ready: oneshot::Sender<Result<ArchiveBody, ApiError>>,
) {
    let export_id = Uuid::new_v4();
    let slot = match begin(&state, &scope, export_id).await {
        Ok(slot) => slot,
        Err(error) => {
            if ready.send(Err(error)).is_err() {
                tracing::debug!(%export_id, "export d'organisation refusé, client parti");
            }
            return;
        }
    };
    let (parts, body) = channel();
    if ready.send(Ok(body)).is_err() {
        // Le corps est détruit avec l'envoi : `parts.closed()` le constate ci-dessous.
        tracing::debug!(%export_id, "client parti avant l'export d'organisation");
    }

    let config = state.config();
    let sent = Arc::new(AtomicU64::new(0));
    let archive = Archive::new(
        parts.clone(),
        config.export_send_idle_timeout,
        Arc::clone(&sent),
    );
    let stopping = state.relay().stopping();
    let stopped = async {
        stopping.cancelled().await;
        tokio::time::sleep(STOP_GRACE).await;
    };
    let outcome = tokio::select! {
        biased;
        () = parts.closed() => Err(client_closed()),
        () = stopped => Err(ApiError::server_stopping()),
        () = tokio::time::sleep(config.organization_export_timeout) => Err(send_timeout()),
        produced = produce(&state, &scope, &request, export_id, archive) => produced,
    };
    let sent_bytes = sent.load(Ordering::Relaxed);
    match outcome {
        Ok(records) => {
            let event = AuditEvent::new(FINISHED).details(json!({
                "export_id": export_id,
                "records": records,
                "sent_bytes": sent_bytes,
            }));
            if let Err(error) = state.db().record_audit(&scope, event).await {
                // Sans la trace de sa fin, l'export n'est pas rendu pour complet : le corps se termine
                // par une erreur quand `parts` est détruit.
                tracing::error!(%error, %export_id, "fin d'un export d'organisation non inscrite");
                return;
            }
            // La place part avant la fin : qui a tout reçu peut relancer un export aussitôt.
            drop(slot);
            if parts.send(Part::End).await.is_err() {
                tracing::debug!(%export_id, "client parti après le dernier octet");
            }
        }
        Err(error) => {
            // Le client voit la coupure sans attendre l'inscription.
            drop(parts);
            release_after_abandoned_read(slot);
            tracing::warn!(code = error.code(), sent_bytes, %export_id, "export d'organisation interrompu");
            let event = AuditEvent::new(INTERRUPTED)
                .details(json!({ "export_id": export_id, "sent_bytes": sent_bytes }));
            if let Err(error) = state.db().record_audit(&scope, failed(event, &error)).await {
                tracing::error!(%error, %export_id, "export d'organisation interrompu, non inscrit");
            }
        }
    }
}

/// Réserve la place et inscrit le début. Sans cette inscription, aucun octet ne part. Un refus est inscrit
/// en échec.
async fn begin(
    state: &ApiState,
    scope: &OrgScope,
    export_id: Uuid,
) -> Result<ExportSlot, ApiError> {
    let details = json!({ "export_id": export_id });
    let refused = match state
        .organization_exports()
        .try_acquire_organization(scope.org_id())
    {
        Ok(slot) => {
            let event = AuditEvent::new(STARTED).details(details);
            state.db().record_audit(scope, event).await?;
            return Ok(slot);
        }
        Err(ExportBusy::Instance) => ApiError::new(
            StatusCode::CONFLICT,
            "exports_busy",
            "le serveur prépare déjà d'autres exports : réessayez dans quelques minutes",
        ),
        Err(ExportBusy::Machine | ExportBusy::Organization) => ApiError::new(
            StatusCode::CONFLICT,
            "export_in_progress",
            "un export de cette organisation est déjà en cours",
        ),
    };
    let event = failed(AuditEvent::new(FINISHED).details(details), &refused);
    state.db().record_audit(scope, event).await?;
    Err(refused)
}

fn send_timeout() -> ApiError {
    ApiError::new(
        StatusCode::GATEWAY_TIMEOUT,
        "export_send_timeout",
        "l'export a dépassé sa durée maximale",
    )
}

/// Écrit toute l'archive et rend le nombre de lignes, une fois le dernier octet pris par la connexion.
async fn produce(
    state: &ApiState,
    scope: &OrgScope,
    request: &OrganizationExportRequestDto,
    export_id: Uuid,
    mut archive: Archive,
) -> Result<u64, ApiError> {
    let exported_at = OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .map_err(|error| internal("date de l'export", &error))?;
    archive
        .whole(
            "LISEZ-MOI.txt",
            &readme(Language::Fr, &request.name, &exported_at),
        )
        .await?;
    archive
        .whole(
            "README.txt",
            &readme(Language::En, &request.name, &exported_at),
        )
        .await?;
    let organization = json!({
        "id": scope.org_id().as_str(),
        "name": request.name,
        "exported_at": exported_at,
        "exported_by": scope.actor().id(),
    });
    archive
        .whole("json/organization.json", &format!("{organization:#}\n"))
        .await?;
    for format in [ExportFormat::Json, ExportFormat::Csv(MEMBER_COLUMNS)] {
        archive.begin("members", format).await?;
        for member in &request.members {
            let row = serde_json::to_string(member).map_err(|e| internal("membre", &e))?;
            archive.row(&row).await?;
        }
        archive.end().await?;
    }
    state.db().export_organization(scope, &mut archive).await?;
    archive.finish(export_id, &exported_at).await
}

fn internal(what: &str, error: &dyn std::fmt::Display) -> ApiError {
    tracing::error!(%error, what, "export d'organisation impossible");
    ApiError::internal()
}

// ---------------------------------------------------------------- LISEZ-MOI

#[derive(Clone, Copy)]
enum Language {
    Fr,
    En,
}

/// Description de l'archive, tirée de la liste des jeux de données : un fichier ajouté y paraît d'office.
fn readme(language: Language, organization: &str, exported_at: &str) -> String {
    let pick = |fr: &'static str, en: &'static str| match language {
        Language::Fr => fr,
        Language::En => en,
    };
    let organization: String = organization.chars().filter(|c| !c.is_control()).collect();
    let mut lines = vec![
        format!("{}{organization}", pick("Données de l'organisation : ", "Organization data: ")),
        format!("{}{exported_at}", pick("Export du : ", "Exported at: ")),
        String::new(),
        pick("COMMENT LIRE CET EXPORT", "HOW TO READ THIS EXPORT").into(),
        pick(
            "json/ contient toutes les données : un tableau par fichier. csv/ reprend les principales listes pour un tableur.",
            "json/ holds all the data: one array per file. csv/ holds the main lists for a spreadsheet.",
        )
        .into(),
        pick(
            "Les dates sont en UTC. Les identifiants relient les fichiers entre eux (machine_id renvoie à id dans devices).",
            "Dates are in UTC. Identifiers link the files together (machine_id refers to id in devices).",
        )
        .into(),
        pick(
            "Dans les CSV, une valeur qui ressemble à une formule est précédée d'une apostrophe. Le JSON garde la valeur exacte.",
            "In CSV files, a value that looks like a formula is preceded by an apostrophe. JSON keeps the exact value.",
        )
        .into(),
        pick(
            "manifest.json, écrit en dernier, donne le nombre de lignes de chaque fichier. S'il manque, l'export est incomplet.",
            "manifest.json, written last, gives the number of rows of each file. If it is missing, the export is incomplete.",
        )
        .into(),
        String::new(),
        pick("FICHIERS", "FILES").into(),
        format!(
            "- json/organization.json : {}",
            pick("Identifiant et nom de l'organisation, date et auteur de l'export.", "Organization identifier and name, date and author of the export.")
        ),
        format!(
            "- json/members.json, csv/members.csv : {}",
            pick("Membres et rôles, tels que la console les a transmis.", "Members and roles, as sent by the console.")
        ),
    ];
    for dataset in DATASETS {
        let name = dataset.name;
        let csv = if dataset.csv.is_empty() {
            String::new()
        } else {
            format!(", csv/{name}.csv")
        };
        let description = pick(dataset.description.fr, dataset.description.en);
        lines.push(format!("- json/{name}.json{csv} : {description}"));
    }
    lines.extend([
        String::new(),
        pick("CE QUI N'Y EST PAS", "WHAT IS NOT INCLUDED").into(),
    ]);
    for (_, fate) in ORGANIZATION_DATA {
        if let Fate::Excluded(reason) = fate {
            lines.push(format!("- {}", pick(reason.fr, reason.en)));
        }
    }
    lines.extend(
        [
            pick("- Fichiers des paquets : seules leur fiche et leur empreinte sont là.", "- Package files: only their details and checksum are included."),
            pick("- Mots de passe, sessions, clés et invitations en attente.", "- Passwords, sessions, keys and pending invitations."),
            pick("- Clés des agents. Le journal d'audit désigne un agent par l'empreinte de sa clé publique, qui n'ouvre aucun accès.", "- Agent keys. The audit log refers to an agent by the fingerprint of its public key, which gives no access."),
            pick("- Historique déjà effacé par la durée de conservation du serveur.", "- History already deleted by the server retention period."),
            "",
            pick("À SAVOIR", "PLEASE NOTE"),
            pick(
                "Le texte des scripts, leurs sorties et les arguments d'installation sont repris tels quels. Si quelqu'un y a écrit un mot de passe, il s'y trouve : gardez ce fichier en lieu sûr.",
                "Script text, script output and install arguments are included as they are. If someone wrote a password in them, it is here: keep this file in a safe place.",
            ),
        ]
        .map(str::to_owned),
    );
    // UTF-8 avec BOM et fins de ligne Windows : lisible dans le Bloc-notes comme ailleurs.
    format!("\u{feff}{}\r\n", lines.join("\r\n"))
}

// ---------------------------------------------------------------- archive

/// Octets produits par le compresseur, pas encore remis à la connexion. L'écrivain ZIP termine l'archive
/// quand il est détruit : sur un export abandonné, ces octets restent ici et sont détruits avec lui.
#[derive(Clone, Default)]
struct Pending(Arc<Mutex<Vec<u8>>>);

impl Pending {
    fn take(&self, at_least: usize) -> Option<Bytes> {
        let mut bytes = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        (!bytes.is_empty() && bytes.len() >= at_least).then(|| std::mem::take(&mut *bytes).into())
    }
}

impl Write for Pending {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Fichier de l'archive en cours d'écriture.
struct Entry {
    path: String,
    format: ExportFormat,
    rows: u64,
}

struct Archive {
    zip: ZipWriter<StreamWriter<Pending>>,
    pending: Pending,
    parts: mpsc::Sender<Part>,
    idle: Duration,
    sent: Arc<AtomicU64>,
    options: SimpleFileOptions,
    entry: Option<Entry>,
    /// Lignes par fichier, pour le manifeste.
    files: Map<String, Value>,
    json_rows: u64,
}

impl Archive {
    fn new(parts: mpsc::Sender<Part>, idle: Duration, sent: Arc<AtomicU64>) -> Self {
        let pending = Pending::default();
        let now = OffsetDateTime::now_utc();
        let stamp = u16::try_from(now.year()).ok().and_then(|year| {
            zip::DateTime::from_date_and_time(
                year,
                now.month().into(),
                now.day(),
                now.hour(),
                now.minute(),
                now.second(),
            )
            .ok()
        });
        Self {
            zip: ZipWriter::new_stream(pending.clone()),
            pending,
            parts,
            idle,
            sent,
            // Taille inconnue au départ : l'en-tête prévoit ZIP64, sinon un fichier de plus de 4 Gio
            // serait refusé en route.
            options: SimpleFileOptions::default()
                .compression_method(CompressionMethod::Deflated)
                .large_file(true)
                .last_modified_time(stamp.unwrap_or_default()),
            entry: None,
            files: Map::new(),
            json_rows: 0,
        }
    }

    fn start(&mut self, path: &str) -> Result<(), ApiError> {
        self.zip
            .start_file(path, self.options)
            .map_err(|error| internal("entrée de l'archive", &error))
    }

    fn write(&mut self, bytes: &[u8]) -> Result<(), ApiError> {
        self.zip
            .write_all(bytes)
            .map_err(|error| internal("écriture de l'archive", &error))
    }

    /// Fichier entier, court.
    async fn whole(&mut self, path: &str, content: &str) -> Result<(), ApiError> {
        self.start(path)?;
        self.write(content.as_bytes())?;
        self.relay(CHUNK_BYTES).await
    }

    /// Remet à la connexion ce qui est prêt, à partir de `at_least` octets. Attend qu'elle ait pris le
    /// morceau précédent : sans progrès pendant `idle`, l'export est coupé.
    async fn relay(&mut self, at_least: usize) -> Result<(), ApiError> {
        let Some(chunk) = self.pending.take(at_least) else {
            return Ok(());
        };
        let length = chunk.len() as u64;
        tokio::time::timeout(self.idle, self.parts.send(Part::Chunk(chunk)))
            .await
            .map_err(|_| send_timeout())?
            .map_err(|_| client_closed())?;
        self.sent.fetch_add(length, Ordering::Relaxed);
        Ok(())
    }

    /// Écrit le manifeste et la table centrale, puis attend que la connexion ait pris le dernier morceau.
    async fn finish(mut self, export_id: Uuid, exported_at: &str) -> Result<u64, ApiError> {
        let manifest = json!({
            "format_version": FORMAT_VERSION,
            "export_id": export_id,
            "exported_at": exported_at,
            "rows": std::mem::take(&mut self.files),
            "complete": true,
        });
        self.whole("manifest.json", &format!("{manifest:#}\n"))
            .await?;
        // L'écrivain est remplacé pour être consommé ; le remplaçant, vide, n'écrit que dans un tampon
        // à lui.
        let zip = std::mem::replace(&mut self.zip, ZipWriter::new_stream(Pending::default()));
        zip.finish()
            .map_err(|error| internal("fin de l'archive", &error))?;
        self.relay(1).await?;
        tokio::time::timeout(self.idle, self.parts.reserve())
            .await
            .map_err(|_| send_timeout())?
            .map_err(|_| client_closed())?;
        Ok(self.json_rows)
    }
}

impl ExportSink for Archive {
    type Error = ApiError;

    async fn begin(&mut self, name: &str, format: ExportFormat) -> Result<(), ApiError> {
        let path = match format {
            ExportFormat::Json => format!("json/{name}.json"),
            ExportFormat::Csv(_) => format!("csv/{name}.csv"),
        };
        self.start(&path)?;
        if let ExportFormat::Csv(columns) = format {
            self.write(format!("\u{feff}{}\r\n", columns.join(",")).as_bytes())?;
        }
        self.entry = Some(Entry {
            path,
            format,
            rows: 0,
        });
        Ok(())
    }

    async fn row(&mut self, json: &str) -> Result<(), ApiError> {
        let Some(entry) = self.entry.as_mut() else {
            return Err(internal("ligne", &"hors d'un fichier"));
        };
        let first = entry.rows == 0;
        entry.rows += 1;
        match entry.format {
            ExportFormat::Json => {
                self.json_rows += 1;
                self.write(if first { b"[\n" } else { b",\n" })?;
                self.write(json.as_bytes())?;
            }
            ExportFormat::Csv(columns) => {
                let line = csv_line(json, columns)?;
                self.write(line.as_bytes())?;
            }
        }
        self.relay(CHUNK_BYTES).await
    }

    async fn end(&mut self) -> Result<(), ApiError> {
        let Some(entry) = self.entry.take() else {
            return Err(internal("fin de fichier", &"hors d'un fichier"));
        };
        if entry.format == ExportFormat::Json {
            self.write(if entry.rows == 0 { b"[]\n" } else { b"\n]\n" })?;
        }
        self.files.insert(entry.path, entry.rows.into());
        self.relay(CHUNK_BYTES).await
    }
}

/// Ligne CSV des `columns` de l'objet `json` : mêmes règles de cellule que les autres exports.
fn csv_line(json: &str, columns: &[&str]) -> Result<String, ApiError> {
    let row: Map<String, Value> =
        serde_json::from_str(json).map_err(|error| internal("ligne CSV", &error))?;
    let mut line = String::new();
    for (index, column) in columns.iter().enumerate() {
        if index > 0 {
            line.push(',');
        }
        let cell = match row.get(*column) {
            None | Some(Value::Null) => String::new(),
            Some(Value::String(text)) => csv_field(text),
            Some(Value::Array(items)) => {
                let mut joined = String::new();
                for item in items {
                    let separator = if joined.is_empty() { "" } else { ", " };
                    let written = match item {
                        Value::String(text) => write!(joined, "{separator}{text}"),
                        other => write!(joined, "{separator}{other}"),
                    };
                    written.map_err(|error| internal("cellule CSV", &error))?;
                }
                csv_field(&joined)
            }
            // Un nombre négatif n'est pas une formule.
            Some(number @ Value::Number(_)) => number.to_string(),
            Some(other) => csv_field(&other.to_string()),
        };
        line.push_str(&cell);
    }
    line.push_str("\r\n");
    Ok(line)
}

// ---------------------------------------------------------------- corps de la réponse

enum Part {
    Chunk(Bytes),
    /// Fin explicite : tout est envoyé, et la fin est inscrite au journal.
    End,
}

struct ArchiveBody {
    parts: mpsc::Receiver<Part>,
    done: bool,
}

/// Un seul morceau d'avance.
fn channel() -> (mpsc::Sender<Part>, ArchiveBody) {
    let (sender, parts) = mpsc::channel(1);
    (sender, ArchiveBody { parts, done: false })
}

impl Stream for ArchiveBody {
    type Item = io::Result<Bytes>;

    fn poll_next(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let this = self.get_mut();
        if this.done {
            return Poll::Ready(None);
        }
        match this.parts.poll_recv(cx) {
            Poll::Pending => Poll::Pending,
            Poll::Ready(Some(Part::Chunk(chunk))) => Poll::Ready(Some(Ok(chunk))),
            Poll::Ready(Some(Part::End)) => {
                this.done = true;
                Poll::Ready(None)
            }
            Poll::Ready(None) => {
                this.done = true;
                Poll::Ready(Some(Err(io::Error::other(
                    "export de l'organisation interrompu",
                ))))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use futures_util::StreamExt as _;

    use super::*;

    fn archive(idle: Duration) -> (Archive, ArchiveBody) {
        let (parts, body) = channel();
        (Archive::new(parts, idle, Arc::default()), body)
    }

    /// Octets reçus, et `true` si le corps s'est terminé normalement.
    async fn receive(mut body: ArchiveBody) -> (Vec<u8>, bool) {
        let mut received = Vec::new();
        while let Some(part) = body.next().await {
            match part {
                Ok(chunk) => received.extend_from_slice(&chunk),
                Err(_) => return (received, false),
            }
        }
        (received, true)
    }

    /// Texte peu compressible, pour dépasser un morceau.
    fn noisy_row(n: usize) -> String {
        let noise: String = (0..40).map(|_| Uuid::new_v4().to_string()).collect();
        json!({ "n": n, "text": noise }).to_string()
    }

    #[tokio::test]
    async fn sans_fin_explicite_le_corps_est_une_erreur_et_l_archive_ne_s_ouvre_pas() {
        let (mut archive, body) = archive(Duration::from_secs(5));
        let received = tokio::spawn(receive(body));
        archive
            .begin("devices", ExportFormat::Json)
            .await
            .expect("début");
        for n in 0..200 {
            archive.row(&noisy_row(n)).await.expect("ligne");
        }
        // Destruction en cours de route : la dépendance termine l'archive dans le tampon, qui ne part pas.
        drop(archive);
        let (bytes, complete) = received.await.expect("lecture");
        assert!(!complete, "corps terminé normalement");
        assert!(bytes.len() > CHUNK_BYTES, "{} octets", bytes.len());
        assert!(zip::ZipArchive::new(io::Cursor::new(bytes)).is_err());
    }

    #[tokio::test]
    async fn un_client_qui_ne_lit_plus_coupe_l_export() {
        let (mut archive, body) = archive(Duration::from_millis(50));
        archive
            .begin("devices", ExportFormat::Json)
            .await
            .expect("début");
        let mut cut = None;
        for n in 0..1_000 {
            if let Err(error) = archive.row(&noisy_row(n)).await {
                cut = Some(error.code());
                break;
            }
            // Jamais plus d'un morceau et d'une ligne en attente.
            let held = archive.pending.0.lock().expect("verrou").len();
            assert!(held < 2 * CHUNK_BYTES, "{held} octets retenus");
        }
        assert_eq!(cut, Some("export_send_timeout"));
        drop(body);
    }

    #[test]
    fn une_cellule_csv_reprend_les_regles_des_autres_exports() {
        let row = json!({
            "a": "=1+1", "b": ["x", "y"], "c": null, "d": -3, "e": true, "f": { "k": "v" },
        })
        .to_string();
        assert_eq!(
            csv_line(&row, &["a", "b", "c", "d", "e", "f", "absent"]).expect("ligne"),
            "'=1+1,\"x, y\",,-3,true,\"{\"\"k\"\":\"\"v\"\"}\",\r\n"
        );
    }

    #[test]
    fn le_lisez_moi_decrit_chaque_fichier_et_chaque_exclusion() {
        for language in [Language::Fr, Language::En] {
            let text = readme(language, "Exemple", "2026-12-31T00:00:00Z");
            for dataset in DATASETS {
                assert!(text.contains(&format!("json/{}.json", dataset.name)));
            }
            for (table, fate) in ORGANIZATION_DATA {
                if let Fate::Excluded(reason) = fate {
                    assert!(
                        text.contains(reason.fr) || text.contains(reason.en),
                        "{table}"
                    );
                }
            }
        }
    }
}
