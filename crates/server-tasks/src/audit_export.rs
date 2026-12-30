//! Transport de l'envoi continu du journal d'audit (ADR 0045, #77) : syslog sur TLS (RFC 5425) vers
//! l'unique collecteur de l'instance. File, numéros et contenu : [`rmm_server_core::audit_export`].
//!
//! **Confirmation.** Syslog n'a pas d'accusé de réception, et une écriture TCP réussie ne prouve rien : ce
//! que le noyau a gardé se perd avec la connexion. Un lot tient donc dans une connexion, que l'on ferme par
//! `close_notify` ; la RFC 5425 (§ 4.4) impose au collecteur d'y répondre par le sien. Cette réponse,
//! authentifiée par TLS, n'arrive qu'après la lecture de tout ce qui précède : elle seule retire le lot
//! de la file. Sans elle (connexion rompue, fin TCP nue), le lot repart à l'identique. Elle prouve la réception
//! par le collecteur, pas son écriture sur disque : un numéro perdu ensuite se voit à la comparaison.
//!
//! **Panne du collecteur.** Cette tâche est seule à en dépendre : aucune action ni écriture d'audit ne
//! l'attend. Elle réessaie à intervalle croissant ([`MAX_BACKOFF`] au plus).
//!
//! **Refus d'une entrée ou panne.** Syslog ne dit pas non : un collecteur qui refuse un message coupe la
//! connexion, comme un collecteur en panne. Un lot en échec est donc renvoyé message par message, et ceux qui
//! échouent laissent passer les suivants. Un refus n'est compté que si le message échoue seul, qu'un autre est
//! ensuite confirmé, puis qu'il échoue encore. À [`REFUSALS`] passages de ce genre, il est mis de côté : signalé,
//! gardé en file, réessayé toutes les heures et au démarrage. Sans autre message confirmé, rien n'est conclu.
//! Un délai dépassé, une connexion ou une négociation impossible ne comptent jamais.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use rmm_server_core::audit_export::{ExportMessage, is_lock_timeout};
use rmm_server_core::{Database, metrics};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::Mutex;
use tokio::time::{Instant, timeout};
use tokio_rustls::TlsConnector;
use tokio_rustls::rustls::pki_types::pem::PemObject;
use tokio_rustls::rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName};
use tokio_rustls::rustls::{ClientConfig, RootCertStore};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

/// Port de syslog sur TLS (RFC 5425).
pub const DEFAULT_PORT: u16 = 6514;
/// Intervalle des passages quand tout va bien : retard ordinaire d'une entrée.
pub const PERIOD: Duration = Duration::from_secs(5);
/// Attente la plus longue entre deux essais pendant une panne.
pub const MAX_BACKOFF: Duration = Duration::from_secs(60);
/// Délai de chacune des étapes d'une connexion.
const STEP_TIMEOUT: Duration = Duration::from_secs(30);
/// Rafraîchissement des jauges pendant un long rattrapage, en lots.
const STATS_EVERY: u32 = 20;
/// Passages où une entrée est refusée, le collecteur acceptant les autres, avant sa mise de côté.
pub const REFUSALS: u32 = 3;
/// Nouvel essai d'une entrée mise de côté : la limite du collecteur a pu être relevée.
const SET_ASIDE_RETRY: Duration = Duration::from_secs(3600);
/// Messages essayés seuls et en échec, à la suite, avant de tenir le collecteur pour en panne ; et entrées
/// suspectes réessayées par passage. Borne la durée d'un passage quand chaque essai attend son délai.
const LONE_FAILURES: usize = 3;
/// Entrées suspectes jamais refusées devant témoin, au plus : au-delà, le collecteur est tenu pour en panne et
/// elles reprennent leur place dans les lots.
const UNPROVEN_SUSPECTS: usize = 200;

/// Certificat présenté au collecteur (authentification mutuelle), fichiers PEM.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClientIdentity {
    pub cert_file: PathBuf,
    pub key_file: PathBuf,
}

/// Collecteur de l'instance. Aucun secret : seulement le chemin de la clé.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuditExportConfig {
    pub host: String,
    pub port: u16,
    /// Nom attendu dans le certificat du collecteur.
    pub server_name: String,
    /// Autorités admises pour ce certificat (PEM). Obligatoire : les autorités publiques n'ont pas à pouvoir
    /// désigner le collecteur.
    pub ca_file: PathBuf,
    pub client: Option<ClientIdentity>,
    /// Champ HOSTNAME des messages.
    pub sender: String,
    pub period: Duration,
}

/// Passage en échec : rien n'est perdu, il est repris.
#[derive(Debug, thiserror::Error)]
pub enum ExportError {
    #[error("activation différée : {0}")]
    Activation(#[source] rmm_server_core::Error),
    #[error("base de données : {0}")]
    Database(#[from] rmm_server_core::Error),
    #[error("certificats de l'envoi : {0}")]
    Config(String),
    #[error("collecteur injoignable : {0}")]
    Connect(std::io::Error),
    #[error("négociation TLS avec le collecteur : {0}")]
    Tls(std::io::Error),
    #[error("envoi interrompu : {0}")]
    Write(std::io::Error),
    #[error(
        "réception non confirmée par le collecteur (réponse close_notify de la RFC 5425 absente) : {0}"
    )]
    Confirm(std::io::Error),
}

impl ExportError {
    /// Étape, pour la métrique des échecs.
    pub fn stage(&self) -> &'static str {
        match self {
            Self::Activation(_) => "activation",
            Self::Database(_) => "database",
            Self::Config(_) => "config",
            Self::Connect(_) => "connect",
            Self::Tls(_) => "tls",
            Self::Write(_) => "write",
            Self::Confirm(_) => "confirm",
        }
    }

    /// Le collecteur était joint : le message lui-même peut être en cause.
    fn may_be_refusal(&self) -> bool {
        matches!(self, Self::Write(_) | Self::Confirm(_))
    }

    fn is_timeout(&self) -> bool {
        matches!(self, Self::Write(source) | Self::Confirm(source)
            if source.kind() == std::io::ErrorKind::TimedOut)
    }
}

/// Entrée qui a échoué seule dans sa connexion.
struct Suspect {
    refusals: u32,
    set_aside: bool,
    /// Pas d'essai avant cette date ; les plus anciennes d'abord.
    next_try: Instant,
}

impl Suspect {
    fn new(set_aside: bool) -> Self {
        Self {
            refusals: 0,
            set_aside,
            next_try: Instant::now(),
        }
    }

    /// Rien ne la distingue encore d'une entrée valide envoyée pendant une panne.
    fn is_unproven(&self) -> bool {
        self.refusals == 0 && !self.set_aside
    }
}

type Suspects = HashMap<Uuid, Suspect>;

fn set_aside(suspects: &Suspects) -> Vec<Uuid> {
    suspects
        .iter()
        .filter(|(_, suspect)| suspect.set_aside)
        .map(|(event, _)| *event)
        .collect()
}

/// Bilan d'un passage en cours.
#[derive(Default)]
struct Progress {
    confirmed: u64,
    /// Premier échec d'un message, à rendre si rien n'est parti.
    error: Option<ExportError>,
    /// Refus possibles, avec le nombre de messages confirmés à cet instant.
    refused: Vec<(Uuid, u64)>,
}

impl Progress {
    fn failed(&mut self, event: Uuid, error: ExportError) {
        if !error.is_timeout() {
            self.refused.push((event, self.confirmed));
        }
        self.error.get_or_insert(error);
    }
}

/// Envoi actif, ou à désactiver.
pub struct AuditExporter {
    db: Database,
    config: Option<AuditExportConfig>,
    /// `None` avant le premier passage : les entrées mises de côté sont à relire en base.
    suspects: Mutex<Option<Suspects>>,
}

impl AuditExporter {
    /// `config` absente : l'envoi est désactivé. Présente, ses fichiers sont lus une première fois : un
    /// certificat ou une clé illisible arrête le démarrage au lieu de laisser le retard s'accumuler.
    pub fn new(db: Database, config: Option<AuditExportConfig>) -> Result<Self, ExportError> {
        if let Some(config) = &config {
            tls_config(config)?;
        }
        metrics::AUDIT_EXPORT_ENABLED.set(&[], i64::from(config.is_some()));
        Ok(Self {
            db,
            config,
            suspects: Mutex::new(None),
        })
    }

    /// Met la base dans l'état voulu. À appeler avant la première purge : une entrée non envoyée lui échappe
    /// dès l'activation.
    pub async fn apply(&self) -> Result<(), ExportError> {
        if self.config.is_none() {
            self.db
                .disable_audit_export()
                .await
                .map_err(ExportError::Activation)?;
            return Ok(());
        }
        self.db
            .enable_audit_export()
            .await
            .map_err(ExportError::Activation)?;
        self.db.check_audit_export_stream().await?;
        Ok(())
    }

    /// Un passage : tout ce qui attend, lot par lot. Rend le nombre d'entrées confirmées.
    pub async fn pass(&self) -> Result<u64, ExportError> {
        self.apply().await?;
        let Some(config) = &self.config else {
            return Ok(0);
        };
        let mut guard = self.suspects.lock().await;
        let suspects = match &mut *guard {
            Some(suspects) => suspects,
            empty => empty.insert(
                self.db
                    .audit_export_set_aside()
                    .await?
                    .into_iter()
                    .map(|event| (event, Suspect::new(true)))
                    .collect(),
            ),
        };
        // Effacée (fin de contrat), une entrée n'est plus suspecte : son numéro part en `missing`.
        let known: Vec<Uuid> = suspects.keys().copied().collect();
        let waiting = self.db.audit_export_waiting(&known).await?;
        suspects.retain(|event, _| waiting.contains(event));
        self.refresh_metrics(suspects).await?;
        let result = self.drain(config, suspects).await;
        self.refresh_metrics(suspects).await?;
        result
    }

    async fn drain(
        &self,
        config: &AuditExportConfig,
        suspects: &mut Suspects,
    ) -> Result<u64, ExportError> {
        let mut progress = Progress::default();
        self.retry_suspects(config, suspects, &mut progress).await?;
        self.send_waiting(config, suspects, &mut progress).await?;
        self.judge_refusals(config, suspects, &mut progress).await?;
        match progress.error {
            Some(error) if progress.confirmed == 0 => Err(error),
            Some(error) => {
                // Le collecteur marche : le passage suivant n'a pas à attendre comme après une panne.
                metrics::AUDIT_EXPORT_FAILURES.inc(&[error.stage()]);
                tracing::warn!(
                    %error,
                    stage = error.stage(),
                    "envoi du journal d'audit : des entrées ne passent pas, les autres sont parties"
                );
                Ok(progress.confirmed)
            }
            None => Ok(progress.confirmed),
        }
    }

    /// Réessaie, seules, les entrées suspectes dont c'est le tour.
    async fn retry_suspects(
        &self,
        config: &AuditExportConfig,
        suspects: &mut Suspects,
        progress: &mut Progress,
    ) -> Result<(), ExportError> {
        if suspects.values().filter(|s| s.is_unproven()).count() >= UNPROVEN_SUSPECTS {
            suspects.retain(|_, suspect| !suspect.is_unproven());
        }
        let now = Instant::now();
        let mut recovered = false;
        let mut due: Vec<(Instant, Uuid)> = suspects
            .iter()
            .filter(|(_, suspect)| suspect.next_try <= now)
            .map(|(event, suspect)| (suspect.next_try, *event))
            .collect();
        due.sort();
        let due: Vec<Uuid> = due
            .into_iter()
            .take(LONE_FAILURES)
            .map(|(_, event)| event)
            .collect();
        for message in self.db.audit_export_messages(&due).await? {
            let sent = self.send(config, std::slice::from_ref(&message)).await;
            match sent {
                Ok(count) => {
                    progress.confirmed += count;
                    recovered |= suspects
                        .remove(&message.event_id)
                        .is_some_and(|suspect| suspect.is_unproven());
                }
                Err(error) if error.may_be_refusal() => {
                    let Some(suspect) = suspects.get_mut(&message.event_id) else {
                        continue;
                    };
                    suspect.next_try = Instant::now();
                    if suspect.set_aside {
                        // Déjà signalée : ni nouvel échec, ni nouvelle trace.
                        suspect.next_try += SET_ASIDE_RETRY;
                    } else {
                        progress.failed(message.event_id, error);
                    }
                }
                Err(error) => return Err(error),
            }
        }
        if recovered {
            // C'était une panne : les autres entrées prises pendant qu'elle durait repartent par lots, sauf
            // celles qui viennent encore d'échouer.
            suspects.retain(|event, suspect| {
                !suspect.is_unproven() || progress.refused.iter().any(|(failed, _)| failed == event)
            });
        }
        Ok(())
    }

    /// Tout ce qui attend, lot par lot, sauf les entrées suspectes. Un lot en échec est renvoyé message par
    /// message.
    async fn send_waiting(
        &self,
        config: &AuditExportConfig,
        suspects: &mut Suspects,
        progress: &mut Progress,
    ) -> Result<(), ExportError> {
        let mut batches = 0u32;
        let mut failures = 0;
        loop {
            let skipped: Vec<Uuid> = suspects.keys().copied().collect();
            let batch = self.db.next_audit_export_batch(&skipped).await?;
            if batch.is_empty() {
                // Les entrées d'avant l'activation entrent en file quand elle est vide : les nouvelles ne les
                // attendent jamais plus d'un versement.
                if self.db.backfill_audit_export().await? {
                    continue;
                }
                return Ok(());
            }
            match self.send(config, &batch).await {
                Ok(count) => {
                    progress.confirmed += count;
                    failures = 0;
                }
                Err(error) if !error.may_be_refusal() => return Err(error),
                Err(error) => {
                    let mut alone = (batch.len() == 1).then_some(error);
                    for message in &batch {
                        let error = match alone.take() {
                            Some(error) => error,
                            None => match self.send(config, std::slice::from_ref(message)).await {
                                Ok(count) => {
                                    progress.confirmed += count;
                                    failures = 0;
                                    continue;
                                }
                                Err(error) if !error.may_be_refusal() => return Err(error),
                                Err(error) => error,
                            },
                        };
                        suspects.insert(message.event_id, Suspect::new(false));
                        progress.failed(message.event_id, error);
                        failures += 1;
                        if failures == LONE_FAILURES {
                            // Panne probable. Sinon, le passage suivant reprend après ces entrées.
                            return Ok(());
                        }
                    }
                }
            }
            batches += 1;
            if batches.is_multiple_of(STATS_EVERY) {
                self.refresh_metrics(suspects).await?;
            }
        }
    }

    /// Une entrée refusée avant qu'une autre soit confirmée est essayée encore une fois : un nouvel échec
    /// compte pour un refus.
    async fn judge_refusals(
        &self,
        config: &AuditExportConfig,
        suspects: &mut Suspects,
        progress: &mut Progress,
    ) -> Result<(), ExportError> {
        let witnessed: Vec<Uuid> = std::mem::take(&mut progress.refused)
            .into_iter()
            .filter(|(_, confirmed)| *confirmed < progress.confirmed)
            .map(|(event, _)| event)
            .collect();
        for message in self.db.audit_export_messages(&witnessed).await? {
            match self.send(config, std::slice::from_ref(&message)).await {
                Ok(count) => {
                    progress.confirmed += count;
                    suspects.remove(&message.event_id);
                }
                Err(error) if error.is_timeout() => {}
                Err(error) if error.may_be_refusal() => {
                    let Some(suspect) = suspects.get_mut(&message.event_id) else {
                        continue;
                    };
                    suspect.refusals += 1;
                    if suspect.refusals >= REFUSALS {
                        self.db
                            .record_audit_export_set_aside(
                                &message,
                                suspect.refusals,
                                error.stage(),
                            )
                            .await?;
                        suspect.set_aside = true;
                        suspect.next_try = Instant::now() + SET_ASIDE_RETRY;
                    }
                }
                Err(error) => return Err(error),
            }
        }
        Ok(())
    }

    /// Envoie un lot et le retire de la file une fois confirmé. Rend le nombre de messages.
    async fn send(
        &self,
        config: &AuditExportConfig,
        batch: &[ExportMessage],
    ) -> Result<u64, ExportError> {
        deliver(config, batch).await?;
        self.db.confirm_audit_export(batch).await?;
        let count = u64::try_from(batch.len()).unwrap_or(0);
        metrics::AUDIT_EXPORT_CONFIRMED.add(&[], count);
        metrics::AUDIT_EXPORT_LAST_SUCCESS.set(&[], OffsetDateTime::now_utc().unix_timestamp());
        Ok(count)
    }

    async fn refresh_metrics(&self, suspects: &Suspects) -> Result<(), ExportError> {
        let set_aside = set_aside(suspects);
        let backlog = self.db.audit_export_backlog(&set_aside).await?;
        metrics::AUDIT_EXPORT_SET_ASIDE.set(&[], i64::try_from(set_aside.len()).unwrap_or(0));
        metrics::AUDIT_EXPORT_PENDING.set(&[], backlog.pending);
        metrics::AUDIT_EXPORT_OLDEST_PENDING.set(
            &[],
            backlog.oldest.map_or(0, OffsetDateTime::unix_timestamp),
        );
        Ok(())
    }

    /// Envoie jusqu'à l'arrêt. Un lot interrompu par l'arrêt n'est pas confirmé : il repart au démarrage.
    /// Désactivé, s'arrête dès que la base est dans cet état.
    pub async fn run(self, shutdown: CancellationToken) {
        let period = self.config.as_ref().map_or(PERIOD, |config| config.period);
        let mut delay = Duration::ZERO;
        loop {
            tokio::select! {
                () = shutdown.cancelled() => return,
                () = tokio::time::sleep(delay) => {}
            }
            let result = tokio::select! {
                () = shutdown.cancelled() => return,
                result = self.pass() => result,
            };
            match result {
                Ok(_) if self.config.is_none() => return,
                Ok(confirmed) => {
                    if confirmed > 0 {
                        tracing::debug!(confirmed, "envoi du journal d'audit");
                    }
                    delay = period;
                }
                Err(error) => {
                    metrics::AUDIT_EXPORT_FAILURES.inc(&[error.stage()]);
                    delay = (delay * 2).clamp(period, MAX_BACKOFF.max(period));
                    let busy = matches!(&error, ExportError::Activation(source) if is_lock_timeout(source));
                    if busy {
                        tracing::info!(
                            "envoi du journal d'audit : journal occupé, activation reprise plus tard"
                        );
                    } else {
                        tracing::warn!(
                            %error,
                            stage = error.stage(),
                            retry_secs = delay.as_secs(),
                            "envoi du journal d'audit en échec : entrées gardées, nouvel essai"
                        );
                    }
                }
            }
        }
    }
}

/// Configuration TLS, relue à chaque connexion : un certificat renouvelé sert sans redémarrage.
fn tls_config(config: &AuditExportConfig) -> Result<ClientConfig, ExportError> {
    let unreadable = |path: &PathBuf, error: &dyn std::fmt::Display| {
        ExportError::Config(format!("{} : {error}", path.display()))
    };
    let certificates = |path: &PathBuf| -> Result<Vec<CertificateDer<'static>>, ExportError> {
        let found = CertificateDer::pem_file_iter(path)
            .and_then(Iterator::collect::<Result<Vec<_>, _>>)
            .map_err(|error| unreadable(path, &error))?;
        if found.is_empty() {
            return Err(unreadable(path, &"aucun certificat"));
        }
        Ok(found)
    };
    let mut roots = RootCertStore::empty();
    for certificate in certificates(&config.ca_file)? {
        roots
            .add(certificate)
            .map_err(|error| unreadable(&config.ca_file, &error))?;
    }
    let provider = Arc::new(tokio_rustls::rustls::crypto::ring::default_provider());
    let builder = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|error| ExportError::Config(error.to_string()))?
        .with_root_certificates(roots);
    match &config.client {
        None => Ok(builder.with_no_client_auth()),
        Some(client) => {
            let key = PrivateKeyDer::from_pem_file(&client.key_file)
                .map_err(|error| unreadable(&client.key_file, &error))?;
            builder
                .with_client_auth_cert(certificates(&client.cert_file)?, key)
                .map_err(|error| unreadable(&client.cert_file, &error))
        }
    }
}

/// Étape bornée dans le temps.
async fn step<T>(work: impl Future<Output = std::io::Result<T>>) -> std::io::Result<T> {
    timeout(STEP_TIMEOUT, work)
        .await
        .unwrap_or_else(|_| Err(std::io::ErrorKind::TimedOut.into()))
}

/// Envoie un lot dans sa propre connexion et attend la confirmation du collecteur.
async fn deliver(config: &AuditExportConfig, batch: &[ExportMessage]) -> Result<(), ExportError> {
    let connector = TlsConnector::from(Arc::new(tls_config(config)?));
    let name = ServerName::try_from(config.server_name.clone())
        .map_err(|error| ExportError::Config(error.to_string()))?;
    let tcp = step(TcpStream::connect((config.host.as_str(), config.port)))
        .await
        .map_err(ExportError::Connect)?;
    let mut stream = step(connector.connect(name, tcp))
        .await
        .map_err(ExportError::Tls)?;
    for message in batch {
        let frame = frame(&config.sender, message);
        step(stream.write_all(&frame))
            .await
            .map_err(ExportError::Write)?;
    }
    step(stream.flush()).await.map_err(ExportError::Write)?;
    // `close_notify`, puis fin d'écriture TCP.
    step(stream.shutdown())
        .await
        .map_err(ExportError::Confirm)?;
    step(async {
        let mut ignored = [0u8; 1024];
        // Rend 0 seulement sur le `close_notify` du collecteur ; une fin TCP nue est une erreur.
        while stream.read(&mut ignored).await? > 0 {}
        Ok(())
    })
    .await
    .map_err(ExportError::Confirm)
}

/// Un message syslog (RFC 5424) précédé de sa longueur en octets (RFC 5425 § 4.3).
fn frame(sender: &str, message: &ExportMessage) -> Vec<u8> {
    // Sujet 13 (« log audit ») ; gravité 6 (information) ou 4 (avertissement).
    let priority = 13 * 8 + if message.notable { 4 } else { 6 };
    let at = message
        .occurred_at
        .to_offset(time::UtcOffset::UTC)
        .format(&Rfc3339)
        .unwrap_or_else(|_| "-".to_owned());
    let line = format!(
        "<{priority}>1 {at} {sender} rmm-server - audit - {}",
        message.body
    );
    let mut frame = format!("{} ", line.len()).into_bytes();
    frame.extend_from_slice(line.as_bytes());
    frame
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(notable: bool) -> ExportMessage {
        ExportMessage {
            seq: 1,
            event_id: Uuid::nil(),
            occurred_at: OffsetDateTime::UNIX_EPOCH + time::Duration::microseconds(1_500),
            notable,
            body: r#"{"seq":1}"#.into(),
        }
    }

    #[test]
    fn un_message_suit_les_rfc_5424_et_5425() {
        let text = String::from_utf8(frame("console.example.fr", &message(false))).expect("ASCII");
        let (length, line) = text.split_once(' ').expect("longueur");
        assert_eq!(length.parse::<usize>().expect("nombre"), line.len());
        assert_eq!(
            line,
            r#"<110>1 1970-01-01T00:00:00.0015Z console.example.fr rmm-server - audit - {"seq":1}"#
        );
        let warning = String::from_utf8(frame("-", &message(true))).expect("ASCII");
        assert!(warning.contains(" <108>1 "), "{warning}");
    }

    #[test]
    fn un_fichier_absent_ou_vide_est_refuse_en_nommant_son_chemin() {
        let dir = std::env::temp_dir().join(format!("rmm-export-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).expect("répertoire");
        let ca_file = dir.join("ca.pem");
        let config = AuditExportConfig {
            host: "127.0.0.1".into(),
            port: DEFAULT_PORT,
            server_name: "localhost".into(),
            ca_file: ca_file.clone(),
            client: None,
            sender: "-".into(),
            period: PERIOD,
        };
        for content in [None, Some("")] {
            if let Some(content) = content {
                std::fs::write(&ca_file, content).expect("fichier");
            }
            let error = tls_config(&config).expect_err("refus");
            assert_eq!(error.stage(), "config");
            assert!(error.to_string().contains("ca.pem"), "{error}");
        }
        std::fs::remove_dir_all(&dir).expect("nettoyage");
    }
}
