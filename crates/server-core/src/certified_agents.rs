//! Liste signée des versions d'agent certifiées (ADR 0049 § 7, issue #65) : format, clés publiques et
//! vérification. L'accès en base est dans [`crate::repo::certified_agents`].
//!
//! Le fichier importé ([`SignedList`]) porte un document JSON et sa signature Ed25519, posée sur les
//! octets exacts du document précédés de la ligne [`DOMAIN`]. `tools/release/sign-certified-agents.mjs`
//! le produit ; `tests/fixtures/certified-agents/` prouve que les deux implémentations s'accordent.
//!
//! La liste ne décide que d'une **mention**. Elle n'autorise ni une installation ni une connexion, et ne
//! remplace pas la vérification de la signature Windows.

use std::collections::BTreeSet;

use ed25519_dalek::{Signature, VerifyingKey};
use rmm_protocol::handshake::{Arch, OsFamily};
use serde::Deserialize;
use time::{Duration, OffsetDateTime};

use crate::repo::agent_updates::{AgentRelease, check_version};
use crate::store::sha256_hex;

/// Première ligne du message signé : sépare cet usage de tout autre usage d'Ed25519.
pub const DOMAIN: &str = "palmi-certified-agents-v1";
/// Taille maximale du fichier importé (choix C2).
pub const MAX_LIST_BYTES: usize = 256 * 1024;
/// Au-delà, la date de la liste est signalée ; ses mentions restent (choix C4).
pub const STALE_AFTER: Duration = Duration::days(180);
/// Préfixe de la signature transportée.
const SIGNATURE_PREFIX: &str = "v1:";
/// Plus grand entier que JavaScript, côté outil et console, représente sans perte.
const MAX_NUMBER: u64 = (1 << 53) - 1;
const MAX_CERTIFICATE_CHARS: usize = 100;

/// Clés publiques compilées dans rmm-server ; aucun réglage ne les remplace.
const EMBEDDED_KEYS: &str = include_str!("../certified-agents-keys.txt");

/// Clé publique Ed25519.
pub type PublicKey = [u8; 32];

/// Clé qui a signé une liste.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Signer {
    /// Clé ordinaire.
    Current,
    /// Clé de secours : la seule qui peut révoquer la clé courante.
    Spare,
}

impl Signer {
    /// Nom de la clé, dans le fichier des clés comme dans le document.
    pub fn name(self) -> &'static str {
        match self {
            Self::Current => "courante",
            Self::Spare => "secours",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct KeyPair {
    current: VerifyingKey,
    spare: VerifyingKey,
}

/// Clés publiques acceptées : la clé courante et la clé de secours, ou aucune.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CertificationKeys(Option<KeyPair>);

impl CertificationKeys {
    /// Clés de cette version de rmm-server. Un fichier illisible ne donne aucune clé, et le dit au journal.
    pub fn embedded() -> Self {
        Self::parse(EMBEDDED_KEYS).unwrap_or_else(|error| {
            tracing::error!(%error, "clés publiques des versions certifiées illisibles");
            Self::default()
        })
    }

    /// Lit `<nom> <64 chiffres hexadécimaux>` par ligne ; lignes vides et `#` ignorés. Les deux clés, ou
    /// aucune : toute autre composition refuse le fichier entier.
    pub fn parse(text: &str) -> Result<Self, String> {
        let (mut current, mut spare) = (None, None);
        for (index, line) in text.lines().enumerate() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let number = index + 1;
            let mut fields = line.split_whitespace();
            let (Some(name), Some(value), None) = (fields.next(), fields.next(), fields.next())
            else {
                return Err(format!("ligne {number} : « <nom> <clé publique> » attendu"));
            };
            let slot = if name == Signer::Current.name() {
                &mut current
            } else if name == Signer::Spare.name() {
                &mut spare
            } else {
                return Err(format!(
                    "ligne {number} : nom « courante » ou « secours » attendu"
                ));
            };
            let key = decode_key(value)
                .and_then(|bytes| VerifyingKey::from_bytes(&bytes).ok())
                .filter(|key| !key.is_weak())
                .ok_or_else(|| format!("ligne {number} : clé publique Ed25519 invalide"))?;
            if slot.replace(key).is_some() {
                return Err(format!("ligne {number} : nom en double"));
            }
        }
        match (current, spare) {
            (None, None) => Ok(Self(None)),
            (Some(current), Some(spare)) if current != spare => {
                Ok(Self(Some(KeyPair { current, spare })))
            }
            _ => Err("deux clés distinctes attendues, « courante » et « secours »".into()),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_none()
    }

    /// Clé publique courante, celle que la clé de secours peut révoquer.
    pub(crate) fn current(&self) -> Option<PublicKey> {
        self.0.as_ref().map(|keys| keys.current.to_bytes())
    }

    /// Vérifie une liste : signature d'abord, puis révocation, puis contenu. Le document n'est interprété
    /// qu'une fois sa signature reconnue.
    pub fn verify(
        &self,
        signed: &SignedList,
        revoked: &BTreeSet<PublicKey>,
    ) -> Result<CertifiedList, ListRefusal> {
        let keys = self.0.as_ref().ok_or(ListRefusal::NoKeys)?;
        let signature = decode_signature(&signed.signature).ok_or(ListRefusal::BadSignature)?;
        let message = format!("{DOMAIN}\n{}", signed.document);
        let (signer, key) = [
            (Signer::Current, &keys.current),
            (Signer::Spare, &keys.spare),
        ]
        .into_iter()
        .find(|(_, key)| key.verify_strict(message.as_bytes(), &signature).is_ok())
        .ok_or(ListRefusal::BadSignature)?;
        if revoked.contains(&key.to_bytes()) {
            return Err(ListRefusal::RevokedKey);
        }
        let document: Document = serde_json::from_str(&signed.document)
            .map_err(|error| ListRefusal::InvalidDocument(error.to_string()))?;
        document.into_list(signer, &key.to_bytes())
    }
}

fn decode_key(text: &str) -> Option<PublicKey> {
    let mut bytes = [0u8; 32];
    hex::decode_to_slice(text, &mut bytes).ok()?;
    Some(bytes)
}

fn decode_signature(text: &str) -> Option<Signature> {
    let mut bytes = [0u8; 64];
    hex::decode_to_slice(text.strip_prefix(SIGNATURE_PREFIX)?, &mut bytes).ok()?;
    Some(Signature::from_bytes(&bytes))
}

/// Motif du refus d'une liste. [`ListRefusal::code`] est stable : la console le traduit, le journal le
/// garde.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ListRefusal {
    #[error("ce serveur ne contient pas encore les clés publiques des versions certifiées")]
    NoKeys,
    #[error("liste trop volumineuse : {} octets au plus", MAX_LIST_BYTES)]
    TooLarge,
    #[error("fichier illisible : liste signée attendue (document et signature)")]
    Unreadable,
    #[error("signature non valable pour les clés de ce serveur")]
    BadSignature,
    #[error("liste signée par une clé révoquée")]
    RevokedKey,
    #[error("liste signée mais mal formée : {0}")]
    InvalidDocument(String),
    #[error("cette clé ne peut pas prononcer cette révocation")]
    ForbiddenRevocation,
    #[error("liste plus ancienne que celle en place, ou de même numéro et différente")]
    Older,
}

impl ListRefusal {
    pub fn code(&self) -> &'static str {
        match self {
            Self::NoKeys => "certified_list_no_keys",
            Self::TooLarge => "certified_list_too_large",
            Self::Unreadable => "certified_list_unreadable",
            Self::BadSignature => "certified_list_bad_signature",
            Self::RevokedKey => "certified_list_revoked_key",
            Self::InvalidDocument(_) => "certified_list_invalid",
            Self::ForbiddenRevocation => "certified_list_forbidden_revocation",
            Self::Older => "certified_list_older",
        }
    }
}

/// Fichier importé : le document, à l'octet près, et sa signature (`v1:` et 128 chiffres hexadécimaux).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SignedList {
    pub document: String,
    pub signature: String,
}

impl SignedList {
    /// Lit le corps d'un import.
    pub fn parse(body: &[u8]) -> Result<Self, ListRefusal> {
        if body.len() > MAX_LIST_BYTES {
            return Err(ListRefusal::TooLarge);
        }
        serde_json::from_slice(body).map_err(|_| ListRefusal::Unreadable)
    }
}

/// Document signé, tel que l'outil l'écrit. Une clé inconnue est une erreur : elle serait ignorée sans
/// bruit.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Document {
    number: u64,
    #[serde(with = "time::serde::rfc3339")]
    issued_at: OffsetDateTime,
    /// Nom de la clé qui signe.
    key: String,
    /// Clés publiques révoquées (hexadécimal). Par clé et non par nom : le nom resservira à la suivante.
    revoked_keys: Vec<String>,
    entries: Vec<CertifiedEntry>,
}

/// Couple serveur et agent cité par un certificat.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CertifiedEntry {
    /// Référence du certificat.
    pub certificate: String,
    pub server_version: String,
    /// Version de l'agent.
    pub version: String,
    pub os: OsFamily,
    pub arch: Arch,
    /// SHA-256 du binaire de l'agent, en hexadécimal minuscule.
    pub sha256: String,
    pub state: EntryState,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EntryState {
    Valid,
    /// Certificat retiré.
    Withdrawn,
}

/// Liste dont la signature et le contenu ont été vérifiés.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CertifiedList {
    pub signer: Signer,
    pub number: u64,
    pub issued_at: OffsetDateTime,
    pub revoked_keys: BTreeSet<PublicKey>,
    pub entries: Vec<CertifiedEntry>,
}

impl Document {
    fn into_list(self, signer: Signer, key: &PublicKey) -> Result<CertifiedList, ListRefusal> {
        let invalid = |what: &str| ListRefusal::InvalidDocument(what.to_owned());
        if self.key != signer.name() {
            return Err(invalid("nom de clé différent de celui de la clé qui signe"));
        }
        if !(1..=MAX_NUMBER).contains(&self.number) {
            return Err(invalid("numéro hors bornes"));
        }
        let mut revoked_keys = BTreeSet::new();
        for text in &self.revoked_keys {
            let revoked = decode_key(text).ok_or_else(|| invalid("clé révoquée illisible"))?;
            if !revoked_keys.insert(revoked) {
                return Err(invalid("clé révoquée en double"));
            }
        }
        // Un voleur de la clé courante s'en servirait pour garder la main (ADR 0049 § 7).
        if (signer == Signer::Current && !revoked_keys.is_empty()) || revoked_keys.contains(key) {
            return Err(ListRefusal::ForbiddenRevocation);
        }
        for (index, entry) in self.entries.iter().enumerate() {
            entry.check().map_err(invalid)?;
            if self.entries[..index].iter().any(|seen| {
                seen.certificate == entry.certificate
                    && seen.server_version == entry.server_version
                    && seen.version == entry.version
                    && seen.os == entry.os
                    && seen.arch == entry.arch
            }) {
                return Err(invalid("entrée en double"));
            }
        }
        Ok(CertifiedList {
            signer,
            number: self.number,
            issued_at: self.issued_at,
            revoked_keys,
            entries: self.entries,
        })
    }
}

impl CertifiedEntry {
    fn check(&self) -> Result<(), &'static str> {
        let certificate = self.certificate.trim();
        if certificate.is_empty()
            || certificate != self.certificate
            || certificate.chars().count() > MAX_CERTIFICATE_CHARS
            || certificate.chars().any(char::is_control)
        {
            return Err("référence de certificat invalide");
        }
        for version in [&self.server_version, &self.version] {
            if !check_version(version).is_ok_and(|checked| checked == *version) {
                return Err("version invalide");
            }
        }
        let digits = self
            .sha256
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
        if self.sha256.len() != 64 || !digits {
            return Err("SHA-256 invalide");
        }
        Ok(())
    }
}

impl CertifiedList {
    /// La version publiée est-elle certifiée avec ce serveur ? Son SHA-256 est celui que rmm-server a
    /// calculé à la publication.
    pub fn certifies(&self, server_version: &str, release: &AgentRelease) -> bool {
        let sha256 = sha256_hex(&release.sha256);
        self.entries.iter().any(|entry| {
            entry.state == EntryState::Valid
                && entry.server_version == server_version
                && entry.version == release.version
                && entry.os == release.os_family
                && entry.arch == release.arch
                && entry.sha256 == sha256
        })
    }

    /// La liste est-elle assez ancienne pour être signalée ?
    pub fn is_stale(&self, now: OffsetDateTime) -> bool {
        now - self.issued_at > STALE_AFTER
    }
}

#[cfg(test)]
mod tests;
