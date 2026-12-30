//! Tâches planifiées (issue #98, ADR 0029) : scripts de la bibliothèque lancés à intervalle
//! régulier.
//!
//! Un passage, dans le même tour que les déploiements, toutes organisations :
//!
//! 1. déclenche les tâches échues ([`Database::fire_scheduled_task`]) : une exécution ordinaire
//!    dont chaque machine est `queued`, prochain passage avancé dans la même transaction (jamais
//!    deux exécutions pour un même passage, même si deux tours se croisent) ;
//! 2. envoie l'ordre `RunCommand` aux machines en attente **jointes**
//!    ([`Database::dispatch_queued_commands`], qu'emploie aussi « lancer maintenant », #460) ;
//! 3. clôt `offline` les attentes arrivées au bout du délai de rattrapage, avec le motif que le
//!    serveur connaît.
//!
//! La suite (sortie, fin, échéance du délai) est celle de toute exécution : enregistrée par la
//! passerelle, close par [`Database::expire_overdue_commands`].
//!
//! [`Database::fire_scheduled_task`]: rmm_server_core::Database::fire_scheduled_task
//! [`Database::dispatch_queued_commands`]: rmm_server_core::Database::dispatch_queued_commands
//! [`Database::expire_overdue_commands`]: rmm_server_core::Database::expire_overdue_commands

use rmm_server_core::repo::scheduled_tasks::FireOutcome;
use rmm_server_core::{AgentHub, Database, Error, OrgScope};
use time::OffsetDateTime;

/// Acteur des passages planifiés (auteur des exécutions : `system:scheduled_task`).
pub const ACTOR: &str = "scheduled_task";

/// Bilan d'un passage sur les tâches planifiées.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ScheduledReport {
    /// Passages déclenchés (exécutions créées).
    pub fired: u32,
    /// Passages sautés (fonctionnalité coupée, passage manqué, aucune machine).
    pub skipped: u32,
    /// Ordres `RunCommand` remis.
    pub dispatched: u32,
    /// Ordres non remis (agent déconnecté entre-temps) : machines remises en attente.
    pub send_failed: u32,
    /// Attentes closes sans envoi à la fin du délai de rattrapage.
    pub expired: u32,
    /// Passages paramétrés refusés à un agent qui ne sait pas recevoir de paramètres (#97).
    pub unsupported: u32,
    /// Tâches ou organisations dont le passage a échoué (journalisé).
    pub errors: u32,
}

/// Un passage sur toutes les tâches planifiées.
pub async fn tick(
    db: &Database,
    hub: &dyn AgentHub,
    now: OffsetDateTime,
) -> Result<ScheduledReport, Error> {
    let mut report = ScheduledReport::default();
    for (org, id) in db.scheduler_due_scheduled_tasks(now).await? {
        let scope = OrgScope::system_for(org, ACTOR);
        match db.fire_scheduled_task(&scope, id, now).await {
            Ok(Some(FireOutcome::Fired { .. })) => report.fired += 1,
            Ok(Some(FireOutcome::Skipped(reason))) => {
                tracing::info!(scheduled_task_id = %id, reason, "passage planifié sauté");
                report.skipped += 1;
            }
            // Déjà déclenché par un tour concurrent.
            Ok(None) => {}
            Err(error) => {
                tracing::warn!(scheduled_task_id = %id, %error, "passage planifié en échec");
                report.errors += 1;
            }
        }
    }
    for org in db.scheduler_queued_command_orgs().await? {
        let scope = OrgScope::system_for(org, ACTOR);
        match db.dispatch_queued_commands(&scope, hub, None, now).await {
            Ok(sent) => {
                report.dispatched += sent.dispatched;
                report.send_failed += sent.send_failed;
                report.unsupported += sent.unsupported;
            }
            Err(error) => {
                tracing::warn!(%error, "envoi des passages planifiés en échec");
                report.errors += 1;
            }
        }
        let expired = db
            .expire_queued_commands(&scope, now, |agent| hub.is_online(agent))
            .await;
        match expired {
            Ok(expired) => report.expired += expired,
            Err(error) => {
                tracing::warn!(%error, "attentes des passages planifiés non closes");
                report.errors += 1;
            }
        }
    }
    Ok(report)
}
