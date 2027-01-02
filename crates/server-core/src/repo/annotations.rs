//! Étiquettes et note d'une machine (issue #458) : du texte libre posé par qui gère le parc, sans
//! effet sur la machine. Ni CMDB, ni règle automatique (CDC §2.2, N1).
//!
//! - **Étiquettes** : comparées sans distinction de casse ([`tag_key`]) ; une étiquette déjà utilisée
//!   dans l'organisation garde sa graphie. On en ajoute et on en retire, on ne remplace jamais la
//!   liste : deux personnes qui étiquettent la même machine ne s'effacent pas.
//! - **Note** : une seule par machine, avec son dernier auteur. Chaque écriture cite la révision
//!   qu'elle a lue ; si la note a changé entre-temps, elle est refusée ([`NOTE_CHANGED`]).
//!
//! Chaque écriture verrouille d'abord la ligne de la machine : elle passe avant ou après un retrait
//! ou un transfert, jamais pendant. Retrait, transfert et fin de contrat les effacent
//! ([`forget_annotations`], `repo/retention.rs`).
//!
//! **Le journal d'audit ne porte que des nombres**, jamais le texte : il survit à la machine, et les
//! agents IA le lisent (outil MCP `audit_list`) alors que note et étiquettes ne leur sont pas ouvertes.

use std::collections::{BTreeMap, HashMap};

use serde_json::json;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::audit::AuditEvent;
use crate::db::Database;
use crate::error::{Error, Result, rejected};
use crate::ids::MachineId;
use crate::page::{Page, PageRequest};
use crate::repo::machines::like_pattern;
use crate::scope::{OrgId, OrgScope};

/// Étiquettes d'une machine, au plus.
pub const MAX_TAGS_PER_MACHINE: usize = 20;
/// Longueur d'une étiquette, en caractères.
pub const MAX_TAG_CHARS: usize = 40;
/// Longueur d'une note, en caractères.
pub const MAX_NOTE_CHARS: usize = 500;
/// Machines par changement d'étiquettes : la sélection de la console.
pub const MAX_MACHINES_PER_TAG_CHANGE: usize = 500;

/// Code de refus : la note a changé depuis sa lecture.
pub const NOTE_CHANGED: &str = "note_changed";
/// Code de refus : une machine dépasserait [`MAX_TAGS_PER_MACHINE`].
pub const TOO_MANY_TAGS: &str = "too_many_tags";

/// Ajout d'étiquettes (`$1` organisation, `$2` machines, `$3` formes comparées, `$4` graphies
/// saisies). La graphie déjà utilisée dans l'organisation l'emporte sur celle de la saisie ; elle est
/// lue une fois par étiquette (`MATERIALIZED`), pas pour chaque machine (#542). Publique pour que
/// l'essai en lise le plan.
#[doc(hidden)]
pub const ADD_TAGS_SQL: &str = "\
    INSERT INTO rmm.machine_tags (machine_id, organization_id, tag_key, tag) \
    WITH k AS MATERIALIZED (SELECT i.key, coalesce((SELECT min(u.tag) FROM rmm.machine_tags u \
        WHERE u.organization_id = $1 AND u.tag_key = i.key), i.tag) AS tag \
        FROM unnest($3::text[], $4::text[]) AS i(key, tag)) \
    SELECT m.id, $1, k.key, k.tag FROM unnest($2::uuid[]) AS m(id) CROSS JOIN k \
    ON CONFLICT DO NOTHING RETURNING machine_id";

/// Note d'une machine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MachineNote {
    pub text: String,
    /// À citer pour la modifier.
    pub revision: Uuid,
    /// Identifiant de l'utilisateur qui l'a écrite en dernier.
    pub updated_by: String,
    pub updated_at: OffsetDateTime,
}

/// Ce que la console montre d'une machine.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Annotations {
    /// Triées, sans distinction de casse.
    pub tags: Vec<String>,
    pub note: Option<MachineNote>,
}

/// Étiquette utilisée dans l'organisation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TagUsage {
    pub name: String,
    /// Machines du parc qui la portent, désactivées comprises.
    pub machine_count: u64,
}

fn collapse_spaces(value: &str) -> String {
    value.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Forme comparée d'une étiquette. Calculée ici et non par `lower()` : le résultat ne dépend pas des
/// réglages de langue de la base.
pub(crate) fn tag_key(value: &str) -> String {
    collapse_spaces(value).to_lowercase()
}

/// Caractères sans dessin qui rendraient deux étiquettes identiques à l'œil, ou en inverseraient la
/// lecture. Le liant sans chasse (U+200D) reste admis : des émojis en ont besoin.
fn is_invisible(c: char) -> bool {
    matches!(c, '\u{200B}' | '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2069}' | '\u{FEFF}')
}

/// Étiquette saisie : 1 à [`MAX_TAG_CHARS`] caractères sur une ligne. Virgule et point-virgule sont
/// refusés : ils séparent les étiquettes à la saisie et dans l'export.
fn clean_tag(value: &str) -> Result<String> {
    let refused = |c: char| (c.is_control() && !c.is_whitespace()) || is_invisible(c);
    let tag = collapse_spaces(value);
    if tag.is_empty()
        || tag.chars().count() > MAX_TAG_CHARS
        || tag.chars().any(|c| refused(c) || matches!(c, ',' | ';'))
    {
        return Err(Error::Invalid(format!(
            "étiquette : 1 à {MAX_TAG_CHARS} caractères imprimables, sans virgule ni point-virgule"
        )));
    }
    Ok(tag)
}

/// Étiquettes par forme comparée : les doublons d'une même saisie n'en font qu'une.
fn clean_tags(values: &[String]) -> Result<BTreeMap<String, String>> {
    if values.len() > MAX_TAGS_PER_MACHINE {
        return Err(Error::Invalid(format!(
            "au plus {MAX_TAGS_PER_MACHINE} étiquettes par demande"
        )));
    }
    let mut tags = BTreeMap::new();
    for value in values {
        let tag = clean_tag(value)?;
        tags.entry(tag_key(&tag)).or_insert(tag);
    }
    Ok(tags)
}

/// Note saisie : texte simple, sauts de ligne admis, espaces de bord retirés. Vide : pas de note.
fn clean_note(value: &str) -> Result<String> {
    let text = value.replace("\r\n", "\n").replace('\r', "\n");
    let text = text.trim();
    if text.chars().count() > MAX_NOTE_CHARS
        || text
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\t'))
    {
        return Err(Error::Invalid(format!(
            "note : au plus {MAX_NOTE_CHARS} caractères, texte simple"
        )));
    }
    Ok(text.to_owned())
}

/// Efface étiquettes et note d'une machine qui quitte `org` (retrait, transfert), dans la transaction
/// de l'appelant, qui a déjà écrit la ligne de la machine.
pub(crate) async fn forget_annotations(
    conn: &mut PgConnection,
    org: &OrgId,
    machine: MachineId,
) -> Result<()> {
    for table in ["machine_tags", "machine_notes"] {
        // `table` : liste fixe ci-dessus, jamais une donnée reçue.
        sqlx::query(&format!(
            "DELETE FROM rmm.{table} WHERE organization_id = $1 AND machine_id = $2"
        ))
        .bind(org.as_str())
        .bind(machine.0)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

#[derive(sqlx::FromRow)]
struct NoteRow {
    machine_id: Uuid,
    note: String,
    revision: Uuid,
    updated_by: String,
    updated_at: OffsetDateTime,
}

impl From<NoteRow> for MachineNote {
    fn from(row: NoteRow) -> Self {
        Self {
            text: row.note,
            revision: row.revision,
            updated_by: row.updated_by,
            updated_at: row.updated_at,
        }
    }
}

impl Database {
    /// Étiquettes et note des machines données, celles du parc de l'organisation de la portée
    /// seulement. Une machine sans l'une ni l'autre est absente du résultat.
    pub async fn machine_annotations(
        &self,
        scope: &OrgScope,
        machines: &[MachineId],
    ) -> Result<HashMap<MachineId, Annotations>> {
        let mut found: HashMap<MachineId, Annotations> = HashMap::new();
        if machines.is_empty() {
            return Ok(found);
        }
        let ids: Vec<Uuid> = machines.iter().map(|m| m.0).collect();
        let tags: Vec<(Uuid, String)> = sqlx::query_as(
            "SELECT t.machine_id, t.tag FROM rmm.machine_tags t \
             JOIN rmm.machines m ON m.organization_id = t.organization_id AND m.id = t.machine_id \
             WHERE t.organization_id = $1 AND t.machine_id = ANY($2) AND m.deleted_at IS NULL \
             ORDER BY t.machine_id, t.tag_key",
        )
        .bind(scope.org_id().as_str())
        .bind(&ids)
        .fetch_all(self.pool())
        .await?;
        for (machine, tag) in tags {
            found.entry(MachineId(machine)).or_default().tags.push(tag);
        }
        let notes: Vec<NoteRow> = sqlx::query_as(
            "SELECT n.machine_id, n.note, n.revision, n.updated_by, n.updated_at \
             FROM rmm.machine_notes n \
             JOIN rmm.machines m ON m.organization_id = n.organization_id AND m.id = n.machine_id \
             WHERE n.organization_id = $1 AND n.machine_id = ANY($2) AND m.deleted_at IS NULL",
        )
        .bind(scope.org_id().as_str())
        .bind(&ids)
        .fetch_all(self.pool())
        .await?;
        for row in notes {
            let machine = MachineId(row.machine_id);
            found.entry(machine).or_default().note = Some(row.into());
        }
        Ok(found)
    }

    /// Étiquettes utilisées dans l'organisation, triées ; `contains` : fragment, sans distinction de
    /// casse.
    pub async fn list_machine_tags(
        &self,
        scope: &OrgScope,
        contains: Option<&str>,
        page: PageRequest,
    ) -> Result<Page<TagUsage>> {
        let rows: Vec<(String, i64)> = sqlx::query_as(
            "SELECT min(t.tag), count(*) FROM rmm.machine_tags t \
             JOIN rmm.machines m ON m.organization_id = t.organization_id AND m.id = t.machine_id \
             WHERE t.organization_id = $1 AND m.deleted_at IS NULL \
             AND ($2::text IS NULL OR t.tag_key LIKE $2 ESCAPE '\\') \
             GROUP BY t.tag_key ORDER BY t.tag_key LIMIT $3 OFFSET $4",
        )
        .bind(scope.org_id().as_str())
        .bind(contains.map(like_pattern))
        .bind(page.sql_limit())
        .bind(page.sql_offset())
        .fetch_all(self.pool())
        .await?;
        let tags = rows
            .into_iter()
            .map(|(name, count)| TagUsage {
                name,
                machine_count: u64::try_from(count).unwrap_or(0),
            })
            .collect();
        Ok(page.into_page(tags))
    }

    /// Ajoute et retire des étiquettes sur des machines : tout ou rien. Une machine introuvable dans
    /// l'organisation annule la demande ([`Error::NotFound`]), comme une machine qui dépasserait
    /// [`MAX_TAGS_PER_MACHINE`] ([`TOO_MANY_TAGS`]). Une entrée d'audit par machine changée. Rend le
    /// nombre de machines changées.
    pub async fn change_machine_tags(
        &self,
        scope: &OrgScope,
        machines: &[MachineId],
        add: &[String],
        remove: &[String],
    ) -> Result<u64> {
        let mut ids: Vec<Uuid> = machines.iter().map(|m| m.0).collect();
        ids.sort_unstable();
        ids.dedup();
        if ids.is_empty() || ids.len() > MAX_MACHINES_PER_TAG_CHANGE {
            return Err(Error::Invalid(format!(
                "de 1 à {MAX_MACHINES_PER_TAG_CHANGE} machines par demande"
            )));
        }
        let add = clean_tags(add)?;
        let remove: Vec<String> = clean_tags(remove)?.into_keys().collect();
        if add.is_empty() && remove.is_empty() {
            return Err(Error::Invalid(
                "aucune étiquette à ajouter ni à retirer".into(),
            ));
        }
        if remove.iter().any(|key| add.contains_key(key)) {
            return Err(Error::Invalid(
                "une même étiquette est à ajouter et à retirer".into(),
            ));
        }

        let org = scope.org_id().as_str();
        let mut tx = self.begin_write(scope).await?;
        // Par `id` croissant : deux demandes sur les mêmes machines s'attendent sans s'interbloquer.
        let locked: Vec<Uuid> = sqlx::query_scalar(
            "SELECT id FROM rmm.machines WHERE organization_id = $1 AND id = ANY($2) \
             AND deleted_at IS NULL ORDER BY id FOR NO KEY UPDATE",
        )
        .bind(org)
        .bind(&ids)
        .fetch_all(tx.conn())
        .await?;
        if locked.len() != ids.len() {
            return Err(Error::NotFound);
        }

        let mut changes: BTreeMap<Uuid, (u32, u32)> = BTreeMap::new();
        let removed: Vec<Uuid> = sqlx::query_scalar(
            "DELETE FROM rmm.machine_tags WHERE organization_id = $1 AND machine_id = ANY($2) \
             AND tag_key = ANY($3) RETURNING machine_id",
        )
        .bind(org)
        .bind(&ids)
        .bind(&remove)
        .fetch_all(tx.conn())
        .await?;
        for machine in removed {
            changes.entry(machine).or_default().1 += 1;
        }
        if !add.is_empty() {
            let (keys, tags): (Vec<String>, Vec<String>) = add.into_iter().unzip();
            let added: Vec<Uuid> = sqlx::query_scalar(ADD_TAGS_SQL)
                .bind(org)
                .bind(&ids)
                .bind(&keys)
                .bind(&tags)
                .fetch_all(tx.conn())
                .await?;
            for machine in added {
                changes.entry(machine).or_default().0 += 1;
            }
            let over: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM rmm.machine_tags \
                 WHERE organization_id = $1 AND machine_id = ANY($2) \
                 GROUP BY machine_id HAVING count(*) > $3)",
            )
            .bind(org)
            .bind(&ids)
            .bind(i64::try_from(MAX_TAGS_PER_MACHINE).unwrap_or(i64::MAX))
            .fetch_one(tx.conn())
            .await?;
            if over {
                return Err(rejected(
                    TOO_MANY_TAGS,
                    format!("une machine porte au plus {MAX_TAGS_PER_MACHINE} étiquettes"),
                ));
            }
        }

        let changed = u64::try_from(changes.len()).unwrap_or(u64::MAX);
        let mut events: Vec<AuditEvent> = changes
            .into_iter()
            .map(|(machine, (added, removed))| {
                AuditEvent::new("machine.tags_update")
                    .target("machine", machine)
                    .details(json!({ "added": added, "removed": removed }))
            })
            .collect();
        // Rien n'a changé : ni écriture ni trace.
        let Some(last) = events.pop() else {
            return Ok(0);
        };
        tx.audit_many(&events).await?;
        tx.commit(last).await?;
        Ok(changed)
    }

    /// Écrit la note d'une machine, ou l'efface si `text` est vide. `base` : révision lue avant de
    /// modifier, `None` s'il n'y avait pas de note ; la note a changé depuis : [`NOTE_CHANGED`], rien
    /// n'est écrit. Un texte identique ne change ni l'auteur ni la date.
    pub async fn set_machine_note(
        &self,
        scope: &OrgScope,
        machine: MachineId,
        text: &str,
        base: Option<Uuid>,
    ) -> Result<Option<MachineNote>> {
        let text = clean_note(text)?;
        let org = scope.org_id().as_str();
        let mut tx = self.begin_write(scope).await?;
        let locked: Option<Uuid> = sqlx::query_scalar(
            "SELECT id FROM rmm.machines WHERE organization_id = $1 AND id = $2 \
             AND deleted_at IS NULL FOR NO KEY UPDATE",
        )
        .bind(org)
        .bind(machine.0)
        .fetch_optional(tx.conn())
        .await?;
        if locked.is_none() {
            return Err(Error::NotFound);
        }
        let current: Option<MachineNote> = sqlx::query_as::<_, NoteRow>(
            "SELECT machine_id, note, revision, updated_by, updated_at FROM rmm.machine_notes \
             WHERE organization_id = $1 AND machine_id = $2",
        )
        .bind(org)
        .bind(machine.0)
        .fetch_optional(tx.conn())
        .await?
        .map(Into::into);
        if current.as_ref().map(|note| note.revision) != base {
            return Err(rejected(
                NOTE_CHANGED,
                "la note a été modifiée depuis sa lecture",
            ));
        }
        if current.as_ref().map_or("", |note| note.text.as_str()) == text {
            return Ok(current);
        }
        let length = text.chars().count();
        let written = if text.is_empty() {
            sqlx::query(
                "DELETE FROM rmm.machine_notes WHERE organization_id = $1 AND machine_id = $2",
            )
            .bind(org)
            .bind(machine.0)
            .execute(tx.conn())
            .await?;
            None
        } else {
            let row: NoteRow = sqlx::query_as(
                "INSERT INTO rmm.machine_notes \
                     (machine_id, organization_id, note, revision, updated_by) \
                 VALUES ($2, $1, $3, $4, $5) \
                 ON CONFLICT (machine_id, organization_id) DO UPDATE SET note = excluded.note, \
                     revision = excluded.revision, updated_by = excluded.updated_by, \
                     updated_at = now() \
                 RETURNING machine_id, note, revision, updated_by, updated_at",
            )
            .bind(org)
            .bind(machine.0)
            .bind(&text)
            .bind(Uuid::new_v4())
            .bind(scope.actor().id())
            .fetch_one(tx.conn())
            .await?;
            Some(row.into())
        };
        tx.commit(
            AuditEvent::new("machine.note_update")
                .target("machine", machine)
                .details(json!({ "length": length, "cleared": written.is_none() })),
        )
        .await?;
        Ok(written)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn une_etiquette_est_nettoyee_et_bornee() {
        assert_eq!(
            clean_tag("  Serveur   de\tsauvegarde ").expect("admise"),
            "Serveur de sauvegarde"
        );
        assert!(clean_tag(&"é".repeat(MAX_TAG_CHARS)).is_ok());
        for refused in [
            "".to_owned(),
            "   ".to_owned(),
            "é".repeat(MAX_TAG_CHARS + 1),
            "a,b".to_owned(),
            "a;b".to_owned(),
            "a\u{0}b".to_owned(),
            "a\u{202E}b".to_owned(),
            "\u{200B}".to_owned(),
        ] {
            assert!(clean_tag(&refused).is_err(), "{refused:?}");
        }
    }

    #[test]
    fn les_etiquettes_se_comparent_sans_la_casse() {
        assert_eq!(tag_key(" ÉTÉ  2026 "), "été 2026");
        let tags = clean_tags(&["Paie".into(), "PAIE".into(), "vip".into()]).expect("admises");
        assert_eq!(tags.into_values().collect::<Vec<_>>(), ["Paie", "vip"]);
        let many: Vec<String> = (0..=MAX_TAGS_PER_MACHINE).map(|n| n.to_string()).collect();
        assert!(clean_tags(&many[1..]).is_ok());
        assert!(clean_tags(&many).is_err());
    }

    #[test]
    fn une_note_garde_ses_lignes_et_sa_borne() {
        assert_eq!(clean_note(" a\r\nb\rc \n").expect("admise"), "a\nb\nc");
        assert_eq!(clean_note(" \n ").expect("vide"), "");
        assert!(clean_note(&"é".repeat(MAX_NOTE_CHARS)).is_ok());
        assert!(clean_note(&"é".repeat(MAX_NOTE_CHARS + 1)).is_err());
        assert!(clean_note("a\u{7}b").is_err());
    }
}
