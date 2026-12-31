//! Types du contrat : étiquettes et note d'un appareil (#458).

use rmm_server_core::repo::annotations::{MachineNote, TagUsage};
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

/// Note d'une machine, avec son dernier auteur.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct MachineNoteDto {
    /// Texte simple, 500 caractères au plus.
    pub text: String,
    /// À renvoyer (`base_revision`) pour modifier la note.
    pub revision: Uuid,
    /// Identifiant de l'utilisateur qui l'a écrite en dernier.
    pub updated_by: String,
    #[serde(with = "time::serde::rfc3339")]
    pub updated_at: OffsetDateTime,
}

impl From<MachineNote> for MachineNoteDto {
    fn from(note: MachineNote) -> Self {
        Self {
            text: note.text,
            revision: note.revision,
            updated_by: note.updated_by,
            updated_at: note.updated_at,
        }
    }
}

/// Nouvelle note d'une machine.
#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct SetMachineNoteDto {
    /// 500 caractères au plus ; vide : la note est effacée.
    pub text: String,
    /// Révision lue avant de modifier ; absente s'il n'y avait pas de note.
    pub base_revision: Option<Uuid>,
}

/// Note après écriture.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct MachineNoteStateDto {
    /// `null` : pas de note.
    pub note: Option<MachineNoteDto>,
}

/// Étiquette utilisée dans l'organisation.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct MachineTagDto {
    pub name: String,
    /// Machines du parc qui la portent, désactivées comprises.
    pub machine_count: u64,
}

impl From<TagUsage> for MachineTagDto {
    fn from(tag: TagUsage) -> Self {
        Self {
            name: tag.name,
            machine_count: tag.machine_count,
        }
    }
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct MachineTagPageDto {
    pub items: Vec<MachineTagDto>,
    /// Décalage de la page suivante, absent sur la dernière page.
    pub next_offset: Option<u64>,
}

/// Filtre des étiquettes utilisées.
#[derive(Debug, Clone, Default, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct MachineTagQuery {
    /// Fragment de l'étiquette, sans distinction de casse.
    pub q: Option<String>,
    /// 1 à 200, 50 par défaut.
    pub limit: Option<u32>,
    pub offset: Option<u64>,
}

/// Étiquettes à ajouter et à retirer sur des machines. Une étiquette : 1 à 40 caractères, sans virgule
/// ni point-virgule ; 20 au plus par machine.
#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct ChangeMachineTagsDto {
    /// 1 à 500 machines.
    pub machine_ids: Vec<Uuid>,
    #[serde(default)]
    pub add: Vec<String>,
    #[serde(default)]
    pub remove: Vec<String>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct MachineTagsChangedDto {
    /// Machines dont les étiquettes ont changé.
    pub changed: u64,
}
