//! Liste signée des versions d'agent certifiées (ADR 0049 § 7) : liste en place, révocations reçues et
//! import. Ressource de l'**instance**, sans organisation ; importer est réservé à l'administrateur de
//! l'instance (vérifié par la couche API) et chaque import, accepté ou refusé, entre au journal de
//! l'instance.
//!
//! La signature est revérifiée à chaque lecture : la base garde le document signé, pas une conclusion.

use std::collections::BTreeSet;
use std::net::IpAddr;

use serde_json::json;
use sha2::{Digest, Sha256};
use sqlx::PgConnection;
use time::format_description::well_known::Rfc3339;

use crate::audit::{AuditEvent, Outcome, insert_instance};
use crate::certified_agents::{
    CertificationKeys, CertifiedList, ListRefusal, PublicKey, SignedList, Signer,
};
use crate::db::Database;
use crate::error::{Result, unexpected};
use crate::scope::Actor;
use crate::store::sha256_hex;

/// Import d'une liste, accepté ou refusé.
pub const IMPORT_ACTION: &str = "agent_certification.import";
/// Liste en place refusée au démarrage.
const VERIFY_ACTION: &str = "agent_certification.verify";

/// Liste en place, vérifiée avec les clés de ce serveur.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StoredList {
    /// Aucune liste importée.
    Absent,
    Valid(CertifiedList),
    /// Altérée en base, d'une clé que ce serveur ne connaît pas, ou d'une clé révoquée : aucune version
    /// n'est certifiée.
    Refused(ListRefusal),
}

impl StoredList {
    pub fn valid(&self) -> Option<&CertifiedList> {
        match self {
            Self::Valid(list) => Some(list),
            Self::Absent | Self::Refused(_) => None,
        }
    }
}

async fn revoked_keys(conn: &mut PgConnection) -> Result<BTreeSet<PublicKey>> {
    let rows: Vec<Vec<u8>> =
        sqlx::query_scalar("SELECT public_key FROM rmm.certified_agents_revoked_keys")
            .fetch_all(conn)
            .await?;
    rows.into_iter()
        .map(|key| {
            PublicKey::try_from(key.as_slice())
                .map_err(|_| unexpected("certified_agents_revoked_keys.public_key", "longueur"))
        })
        .collect()
}

async fn signed_list(conn: &mut PgConnection) -> Result<Option<SignedList>> {
    let row: Option<(String, String)> =
        sqlx::query_as("SELECT document, signature FROM rmm.certified_agents_list")
            .fetch_optional(conn)
            .await?;
    Ok(row.map(|(document, signature)| SignedList {
        document,
        signature,
    }))
}

/// La liste `next` peut-elle remplacer `current` ? Son numéro doit être supérieur. Exception : la clé de
/// secours qui révoque la clé courante s'impose quel que soit ce numéro, sans quoi un voleur de la clé
/// courante bloquerait la suite avec un numéro très élevé.
fn may_replace(
    keys: &CertificationKeys,
    revoked: &BTreeSet<PublicKey>,
    current: Option<(&SignedList, &CertifiedList)>,
    next: (&SignedList, &CertifiedList),
) -> bool {
    let Some((current_file, current)) = current else {
        return true;
    };
    let (next_file, next) = next;
    let revokes_current_key = next.signer == Signer::Spare
        && keys
            .current()
            .is_some_and(|key| next.revoked_keys.contains(&key) && !revoked.contains(&key));
    // Même liste importée de nouveau : sans effet, et sans erreur.
    let same = next.number == current.number && next_file.document == current_file.document;
    revokes_current_key || same || next.number > current.number
}

impl Database {
    /// Liste en place, vérifiée.
    pub async fn certified_list(&self, keys: &CertificationKeys) -> Result<StoredList> {
        let mut conn = self.pool().acquire().await?;
        // Révocations d'abord : un import entre les deux lectures rend la nouvelle liste, jamais l'ancienne
        // avec ses propres révocations.
        let revoked = revoked_keys(&mut conn).await?;
        let Some(signed) = signed_list(&mut conn).await? else {
            return Ok(StoredList::Absent);
        };
        Ok(match keys.verify(&signed, &revoked) {
            Ok(list) => StoredList::Valid(list),
            Err(refusal) => StoredList::Refused(refusal),
        })
    }

    /// Contrôle de la liste en place au démarrage. Refusée, elle reste en base mais ne certifie rien, et
    /// le refus est inscrit au journal de l'instance.
    pub async fn check_certified_list(&self, keys: &CertificationKeys) -> Result<StoredList> {
        let stored = self.certified_list(keys).await?;
        if let StoredList::Refused(refusal) = &stored {
            self.record_instance_audit(
                &Actor::System("agent_certification"),
                None,
                AuditEvent::new(VERIFY_ACTION)
                    .outcome(Outcome::Failure)
                    .details(json!({ "reason": refusal.code() })),
            )
            .await?;
        }
        Ok(stored)
    }

    /// Importe le fichier `body` : signature vérifiée avant toute écriture. Refusé, la liste en place ne
    /// change pas. Les deux issues sont inscrites au journal de l'instance.
    pub async fn import_certified_list(
        &self,
        actor: &Actor,
        source_ip: Option<IpAddr>,
        keys: &CertificationKeys,
        body: &[u8],
    ) -> Result<std::result::Result<CertifiedList, ListRefusal>> {
        let outcome = self.replace_list(actor, source_ip, keys, body).await?;
        if let Err(refusal) = &outcome {
            self.record_refused_certified_list(actor, source_ip, refusal)
                .await?;
        }
        Ok(outcome)
    }

    /// Inscrit un import refusé, y compris avant lecture complète du corps (taille).
    pub async fn record_refused_certified_list(
        &self,
        actor: &Actor,
        source_ip: Option<IpAddr>,
        refusal: &ListRefusal,
    ) -> Result<()> {
        self.record_instance_audit(
            actor,
            source_ip,
            AuditEvent::new(IMPORT_ACTION)
                .outcome(Outcome::Failure)
                .details(json!({ "reason": refusal.code() })),
        )
        .await
    }

    async fn replace_list(
        &self,
        actor: &Actor,
        source_ip: Option<IpAddr>,
        keys: &CertificationKeys,
        body: &[u8],
    ) -> Result<std::result::Result<CertifiedList, ListRefusal>> {
        let signed = match SignedList::parse(body) {
            Ok(signed) => signed,
            Err(refusal) => return Ok(Err(refusal)),
        };
        // Hors transaction : un fichier non signé ne prend aucun verrou.
        if let Err(refusal) = keys.verify(&signed, &BTreeSet::new()) {
            return Ok(Err(refusal));
        }
        let mut tx = self.pool().begin().await?;
        // Un import à la fois ; les lectures ne sont pas bloquées.
        sqlx::query("LOCK TABLE rmm.certified_agents_list IN SHARE ROW EXCLUSIVE MODE")
            .execute(&mut *tx)
            .await?;
        let revoked = revoked_keys(&mut tx).await?;
        let list = match keys.verify(&signed, &revoked) {
            Ok(list) => list,
            Err(refusal) => return Ok(Err(refusal)),
        };
        // Une liste en place qui ne se vérifie plus n'impose pas son numéro : il n'est plus sûr.
        let stored = signed_list(&mut tx).await?;
        let current = stored
            .as_ref()
            .and_then(|file| Some((file, keys.verify(file, &revoked).ok()?)));
        let current = current.as_ref().map(|(file, list)| (*file, list));
        if !may_replace(keys, &revoked, current, (&signed, &list)) {
            return Ok(Err(ListRefusal::Older));
        }

        sqlx::query(
            "INSERT INTO rmm.certified_agents_list (document, signature, imported_by) \
             VALUES ($1, $2, $3) ON CONFLICT (singleton) DO UPDATE SET \
             document = EXCLUDED.document, signature = EXCLUDED.signature, \
             imported_by = EXCLUDED.imported_by, imported_at = now()",
        )
        .bind(&signed.document)
        .bind(&signed.signature)
        .bind(actor.id())
        .execute(&mut *tx)
        .await?;
        for key in &list.revoked_keys {
            sqlx::query(
                "INSERT INTO rmm.certified_agents_revoked_keys (public_key) VALUES ($1) \
                 ON CONFLICT DO NOTHING",
            )
            .bind(key.as_slice())
            .execute(&mut *tx)
            .await?;
        }
        let digest: [u8; 32] = Sha256::digest(&signed.document).into();
        let revoked: Vec<String> = list.revoked_keys.iter().map(sha256_hex).collect();
        let event = AuditEvent::new(IMPORT_ACTION).details(json!({
            "number": list.number,
            "previous_number": current.map(|(_, list)| list.number),
            "issued_at": list.issued_at.format(&Rfc3339).ok(),
            "key": list.signer.name(),
            "entries": list.entries.len(),
            "revoked_keys": revoked,
            "sha256": sha256_hex(&digest),
        }));
        insert_instance(&mut tx, actor, source_ip, &event).await?;
        tx.commit().await?;
        Ok(Ok(list))
    }
}
