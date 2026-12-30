//! Marque d'activation du profil d'instance certifié (ADR 0049 § 4).
//!
//! La console la pose (`console-admin profile prepare`), avec les invalidations du parc et leur trace.
//! rmm-server la lit à son démarrage : il inscrit l'**entrée** au premier démarrage dans le profil, et la
//! **sortie** au premier démarrage sans lui. Ressource de l'instance : aucune [`crate::OrgScope`] n'y
//! mène, aucune route ne la rend.

use serde_json::json;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::audit::{self, AuditEvent};
use crate::db::Database;
use crate::error::Result;
use crate::scope::Actor;

const ACTOR: Actor = Actor::System("profile");

/// Préparation encore ouverte.
#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
pub struct ProfileMark {
    pub id: Uuid,
    pub profile: String,
    pub revision: i32,
    pub digest: String,
    pub prepared_at: OffsetDateTime,
    pub prepared_by: String,
    pub entered_at: Option<OffsetDateTime>,
}

impl ProfileMark {
    fn event(&self, action: &'static str) -> AuditEvent {
        AuditEvent::new(action)
            .target("instance", "profile")
            .details(json!({
                "profile": self.profile,
                "mark_id": self.id,
                "revision": self.revision,
                "digest": self.digest,
                "prepared_at": self.prepared_at.unix_timestamp(),
                "prepared_by": self.prepared_by,
                "entered": self.entered_at.is_some(),
            }))
    }
}

impl Database {
    /// Marque ouverte, s'il y en a une.
    pub async fn open_profile_mark(&self) -> Result<Option<ProfileMark>> {
        let mark = sqlx::query_as(
            "SELECT id, profile, revision, digest, prepared_at, prepared_by, entered_at \
             FROM rmm.instance_profile_marks WHERE closed_at IS NULL",
        )
        .fetch_optional(self.pool())
        .await?;
        Ok(mark)
    }

    /// Entrée dans le profil : inscrite une fois par marque au journal de l'instance.
    pub async fn enter_profile(&self, mark: &ProfileMark) -> Result<()> {
        let mut tx = self.pool().begin().await?;
        let entered_at: Option<OffsetDateTime> = sqlx::query_scalar(
            "UPDATE rmm.instance_profile_marks SET entered_at = clock_timestamp() \
             WHERE id = $1 AND entered_at IS NULL RETURNING entered_at",
        )
        .bind(mark.id)
        .fetch_optional(&mut *tx)
        .await?;
        if entered_at.is_some() {
            let entered = ProfileMark {
                entered_at,
                ..mark.clone()
            };
            let event = entered.event("instance.profile.entered");
            audit::insert_instance(&mut tx, &ACTOR, None, &event).await?;
        }
        tx.commit().await?;
        Ok(())
    }

    /// Sortie du profil : ferme la marque et l'inscrit au journal de l'instance. Aucun droit invalidé
    /// par la préparation n'est rétabli.
    pub async fn leave_profile(&self, mark: &ProfileMark) -> Result<()> {
        let mut tx = self.pool().begin().await?;
        let closed = sqlx::query(
            "UPDATE rmm.instance_profile_marks SET closed_at = clock_timestamp() \
             WHERE id = $1 AND closed_at IS NULL",
        )
        .bind(mark.id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        if closed > 0 {
            let event = mark.event("instance.profile.exited");
            audit::insert_instance(&mut tx, &ACTOR, None, &event).await?;
        }
        tx.commit().await?;
        Ok(())
    }
}
