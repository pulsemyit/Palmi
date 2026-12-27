//! Analyse des messages d'un agent admis.
//!
//! Un message ordinaire ([`LARGE_MESSAGE_BYTES`] au plus) est analysé tout de suite, dans la tâche
//! de sa session. Un gros message (inventaire fourni, page de journal, liste d'un répertoire) passe
//! par [`LargeDecoder`] : quelques fils communs à toutes les sessions
//! ([`crate::GatewayConfig::max_concurrent_large_messages`]) les analysent un par un, dans l'ordre
//! d'arrivée. Ni les messages ordinaires des autres agents, ni les battements de sa propre session
//! n'attendent derrière lui. Une session n'a qu'un message à la fois dans la file.
//!
//! Des fils dédiés, et non le pool de Tokio (`spawn_blocking`) : l'allocateur garde pour chaque fil
//! une partie de la mémoire qu'il a utilisée ; leur nombre fixe la borne, elle aussi, quel que soit
//! le nombre de cœurs.

use std::io;
use std::sync::{Arc, Mutex, PoisonError, mpsc};

use rmm_protocol::MAX_CONTROL_FRAME_BYTES;
use rmm_protocol::codec::{self, CodecError};
use rmm_protocol::messages::AgentMessage;
use tokio::sync::oneshot;
use tokio_tungstenite::tungstenite::Utf8Bytes;

/// Taille au-delà de laquelle un message passe par la file : celle qu'un pair peut faire lire avant
/// son admission. Une sortie de commande (morceaux de 8 Kio) ou un battement restent très en dessous.
pub(crate) const LARGE_MESSAGE_BYTES: usize = 64 * 1024;
const _: () = assert!(LARGE_MESSAGE_BYTES < MAX_CONTROL_FRAME_BYTES);

/// Message analysé, ou motif de son refus, avec la taille de sa trame.
pub(crate) type Decoded = (Result<AgentMessage, CodecError>, usize);

/// Ce message doit-il passer par la file ? Au-delà du maximum du protocole, il est refusé sur sa
/// seule longueur : il n'a pas à attendre.
pub(crate) fn is_large(size: usize) -> bool {
    (LARGE_MESSAGE_BYTES + 1..=MAX_CONTROL_FRAME_BYTES).contains(&size)
}

/// Analyse un message ordinaire, tout de suite.
pub(crate) fn decode(text: &Utf8Bytes) -> Decoded {
    (codec::decode(text.as_str()), text.len())
}

/// Gros message en attente, et la session à qui rendre le résultat.
struct Job {
    text: Utf8Bytes,
    done: oneshot::Sender<Decoded>,
}

/// File des gros messages de toutes les sessions. Ses fils s'arrêtent quand son dernier clone
/// disparaît.
#[derive(Clone)]
pub(crate) struct LargeDecoder {
    jobs: mpsc::Sender<Job>,
}

impl LargeDecoder {
    /// Crée la file et ses `threads` fils.
    pub(crate) fn start(threads: usize) -> io::Result<Self> {
        let (decoder, worker) = Self::channel();
        for n in 0..threads {
            let worker = worker.clone();
            std::thread::Builder::new()
                .name(format!("gros-messages-{n}"))
                .spawn(move || worker.run())?;
        }
        Ok(decoder)
    }

    pub(crate) fn channel() -> (Self, Worker) {
        let (jobs, queue) = mpsc::channel();
        let queue = Arc::new(Mutex::new(queue));
        (Self { jobs }, Worker { queue })
    }

    /// Met un gros message dans la file. Le résultat arrive dans le récepteur rendu ; l'abandonner
    /// retire le message de la file. Récepteur fermé sans résultat : les fils sont arrêtés.
    pub(crate) fn decode(&self, text: Utf8Bytes) -> oneshot::Receiver<Decoded> {
        let (done, decoded) = oneshot::channel();
        if self.jobs.send(Job { text, done }).is_err() {
            tracing::error!("analyse des gros messages arrêtée");
        }
        decoded
    }
}

/// Un fil d'analyse : un message à la fois.
#[derive(Clone)]
pub(crate) struct Worker {
    queue: Arc<Mutex<mpsc::Receiver<Job>>>,
}

impl Worker {
    pub(crate) fn run(&self) {
        loop {
            // Le verrou n'est tenu que pour prendre un message, jamais pendant l'analyse.
            let job = self
                .queue
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .recv();
            let Ok(Job { text, done }) = job else {
                return;
            };
            if done.is_closed() {
                continue;
            }
            let decoded = decode(&text);
            drop(text);
            if done.send(decoded).is_err() {
                tracing::trace!("session terminée pendant l'analyse de son message");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use rmm_protocol::messages::{AgentError, AgentErrorCode, Correlation};

    use super::*;

    const LIMIT: Duration = Duration::from_secs(20);

    fn message(text: &str) -> Utf8Bytes {
        let message = AgentMessage::Error {
            correlation: Correlation::None,
            error: AgentError {
                code: AgentErrorCode::Internal,
                message: text.repeat(LARGE_MESSAGE_BYTES),
            },
        };
        codec::encode(&message).expect("encodage").into()
    }

    #[test]
    fn seuls_les_gros_messages_analysables_passent_par_la_file() {
        assert!(!is_large(0));
        assert!(!is_large(LARGE_MESSAGE_BYTES));
        assert!(is_large(LARGE_MESSAGE_BYTES + 1));
        assert!(is_large(MAX_CONTROL_FRAME_BYTES));
        assert!(!is_large(MAX_CONTROL_FRAME_BYTES + 1));
    }

    #[tokio::test]
    async fn les_gros_messages_sont_analyses_y_compris_apres_un_illisible() {
        let decoder = LargeDecoder::start(1).expect("fil");
        let invalid = decoder.decode("[".repeat(LARGE_MESSAGE_BYTES + 1).into());
        let text = message("m");
        let size = text.len();
        assert!(is_large(size));
        let valid = decoder.decode(text);
        let (decoded, _) = tokio::time::timeout(LIMIT, invalid)
            .await
            .expect("délai")
            .expect("résultat");
        assert!(decoded.is_err());
        let decoded = tokio::time::timeout(LIMIT, valid)
            .await
            .expect("délai")
            .expect("résultat");
        assert!(matches!(decoded, (Ok(AgentMessage::Error { .. }), n) if n == size));
    }

    #[tokio::test]
    async fn un_message_abandonne_ne_garde_pas_son_tour() {
        let (decoder, worker) = LargeDecoder::channel();
        drop(decoder.decode(message("a")));
        let next = decoder.decode(message("b"));
        // La file se vide, puis le fil s'arrête : plus personne ne peut y écrire.
        drop(decoder);
        tokio::task::spawn_blocking(move || worker.run())
            .await
            .expect("fil d'analyse");
        assert!(next.await.expect("résultat").0.is_ok());
    }

    #[tokio::test]
    async fn sans_fil_d_analyse_le_recepteur_se_ferme() {
        let (decoder, worker) = LargeDecoder::channel();
        drop(worker);
        assert!(decoder.decode(message("m")).await.is_err());
    }
}
