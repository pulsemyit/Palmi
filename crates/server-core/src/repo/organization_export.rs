//! Export des données d'une organisation (issue #552, ADR 0051) : ce qui en fait partie, et sa lecture au
//! fil de l'eau.
//!
//! Deux règles :
//! - chaque table qui porte une organisation est classée ([`ORGANIZATION_DATA`]) : exportée par un jeu
//!   de données, ou exclue avec sa raison. Un essai de `rmm-server-api` (`organization_export`) la compare aux
//!   tables de la base ;
//! - chaque colonne exportée est **nommée** : jamais `SELECT *`. Une colonne nouvelle (un secret, par
//!   exemple) reste donc dehors tant que personne ne l'ajoute ici.

use futures_util::TryStreamExt as _;

use crate::audit::AbandonableRead;
use crate::db::Database;
use crate::error::Error;
use crate::repo::usage::SUBSCRIPTION_TABLE;
use crate::scope::OrgScope;

/// Texte dans les deux langues du produit.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Bilingual {
    pub fr: &'static str,
    pub en: &'static str,
}

const fn text(fr: &'static str, en: &'static str) -> Bilingual {
    Bilingual { fr, en }
}

/// Jeu de données : un fichier JSON, et un CSV si [`Self::csv`] nomme des colonnes.
#[derive(Debug)]
pub struct Dataset {
    /// Nom des fichiers, sans extension.
    pub name: &'static str,
    /// Sélection, bornée à l'organisation `$1` dans **chaque** table lue, jointures comprises : un
    /// historique peut citer une machine passée depuis à une autre organisation.
    query: &'static str,
    /// Colonnes du CSV, parmi celles de la sélection. Vide : pas de CSV.
    pub csv: &'static [&'static str],
    pub description: Bilingual,
}

/// Sort d'une table dans l'export.
#[derive(Debug, Clone, Copy)]
pub enum Fate {
    /// Dans le jeu de données de ce nom.
    Exported(&'static str),
    /// Hors de l'export, pour cette raison.
    Excluded(Bilingual),
}

/// Format d'un fichier de données.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExportFormat {
    Json,
    Csv(&'static [&'static str]),
}

/// Destination de l'export : reçoit les fichiers l'un après l'autre. `row` attend que la destination
/// ait de la place : c'est ce qui règle la vitesse de lecture de la base.
pub trait ExportSink: Send {
    type Error: From<Error> + Send;

    fn begin(
        &mut self,
        name: &str,
        format: ExportFormat,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send;

    /// Une ligne : un objet JSON.
    fn row(&mut self, json: &str) -> impl Future<Output = Result<(), Self::Error>> + Send;

    fn end(&mut self) -> impl Future<Output = Result<(), Self::Error>> + Send;
}

/// Chaque table d'organisation et son sort.
pub const ORGANIZATION_DATA: &[(&str, Fate)] = &[
    ("machine_groups", Fate::Exported("groups")),
    ("machines", Fate::Exported("devices")),
    ("machine_tags", Fate::Exported("devices")),
    ("machine_notes", Fate::Exported("devices")),
    ("machine_inventories", Fate::Exported("inventories")),
    ("machine_software", Fate::Exported("software")),
    ("machine_pending_updates", Fate::Exported("missing_updates")),
    ("machine_help_requests", Fate::Exported("help_requests")),
    ("scripts", Fate::Exported("scripts")),
    ("packages", Fate::Exported("packages")),
    ("package_versions", Fate::Exported("package_versions")),
    ("scheduled_tasks", Fate::Exported("scheduled_tasks")),
    ("maintenance_windows", Fate::Exported("maintenance_windows")),
    ("command_jobs", Fate::Exported("executions")),
    ("command_results", Fate::Exported("execution_results")),
    ("deployments", Fate::Exported("deployments")),
    ("deployment_targets", Fate::Exported("deployment_results")),
    ("deployment_events", Fate::Exported("deployment_events")),
    (
        "agent_update_campaigns",
        Fate::Exported("agent_update_campaigns"),
    ),
    (
        "agent_update_targets",
        Fate::Exported("agent_update_results"),
    ),
    ("ai_action_request", Fate::Exported("ai_action_requests")),
    ("terminal_recordings", Fate::Exported("terminal_recordings")),
    ("org_features", Fate::Exported("settings_features")),
    ("org_ai_access", Fate::Exported("settings_ai_access")),
    (
        "org_terminal_recording",
        Fate::Exported("settings_terminal_recording"),
    ),
    (
        "ip_allowlist_entries",
        Fate::Exported("settings_ip_allowlist"),
    ),
    ("device_usage_daily", Fate::Exported("daily_usage")),
    ("audit_log", Fate::Exported("audit_log")),
    (
        SUBSCRIPTION_TABLE,
        Fate::Excluded(text(
            "État de l'abonnement, sur une instance hébergée : il relève de l'exploitant.",
            "Subscription status, on a hosted instance: it belongs to the operator.",
        )),
    ),
    (
        "enrollment_tokens",
        Fate::Excluded(text(
            "Jetons d'enrôlement : ils servent à ajouter un appareil.",
            "Enrollment tokens: they are used to add a device.",
        )),
    ),
    (
        "agent_download_links",
        Fate::Excluded(text(
            "Liens de téléchargement de l'agent : le lien donne accès au fichier.",
            "Agent download links: the link gives access to the file.",
        )),
    ),
    (
        "agent_download_pages",
        Fate::Excluded(text(
            "Page de téléchargement de l'agent : son adresse et son mot de passe donnent accès au fichier.",
            "Agent download page: its address and password give access to the file.",
        )),
    ),
    (
        "terminal_recording_chunks",
        Fate::Excluded(text(
            "Contenu des enregistrements de terminal : terminal_recordings en donne la liste. Chacun se relit dans la console.",
            "Content of terminal recordings: terminal_recordings lists them. Each one can be replayed in the console.",
        )),
    ),
    (
        "organization_contracts",
        Fate::Excluded(text(
            "Fin de contrat : donnée de l'exploitant du service, sans objet pour une organisation active.",
            "End of contract: data of the service operator, not relevant to an active organization.",
        )),
    ),
];

/// Jeux de données, dans l'ordre de l'archive.
pub const DATASETS: &[Dataset] = &[
    Dataset {
        name: "groups",
        query: "SELECT id, name, consent_mode, created_at \
                FROM rmm.machine_groups WHERE organization_id = $1 ORDER BY name, id",
        csv: &["id", "name", "consent_mode", "created_at"],
        description: text("Groupes d'appareils.", "Device groups."),
    },
    Dataset {
        name: "devices",
        query: "SELECT m.id, m.hostname, m.domain, m.group_id, g.name AS group_name, m.os_family, \
                  m.os_name, m.os_version, m.os_build, m.arch, m.agent_version, m.status, \
                  m.ip_addresses, m.logged_on_users, m.capabilities, m.enrolled_at, m.last_seen_at, \
                  m.disabled_at, m.deleted_at, m.inventory_at, m.updates_scanned_at, \
                  m.updates_scan_failed_at, m.updates_scan_error, \
                  ARRAY(SELECT t.tag FROM rmm.machine_tags t WHERE t.organization_id = $1 \
                    AND t.machine_id = m.id ORDER BY t.tag_key) AS tags, \
                  n.note, n.updated_by AS note_updated_by, n.updated_at AS note_updated_at \
                FROM rmm.machines m \
                LEFT JOIN rmm.machine_groups g ON g.organization_id = $1 AND g.id = m.group_id \
                LEFT JOIN rmm.machine_notes n ON n.organization_id = $1 AND n.machine_id = m.id \
                WHERE m.organization_id = $1 ORDER BY m.hostname, m.id",
        csv: &[
            "id",
            "hostname",
            "group_name",
            "domain",
            "os_name",
            "os_version",
            "os_build",
            "arch",
            "agent_version",
            "status",
            "ip_addresses",
            "tags",
            "note",
            "enrolled_at",
            "last_seen_at",
            "inventory_at",
            "disabled_at",
            "deleted_at",
        ],
        description: text(
            "Appareils, avec leur groupe, leurs étiquettes et leur note. deleted_at : appareil retiré du parc.",
            "Devices, with their group, tags and note. deleted_at: device removed from the fleet.",
        ),
    },
    Dataset {
        name: "inventories",
        query: "SELECT machine_id, collected_at, received_at, snapshot \
                FROM rmm.machine_inventories WHERE organization_id = $1 ORDER BY machine_id",
        csv: &[],
        description: text(
            "Dernier inventaire de chaque appareil : système, matériel, disques, réseau.",
            "Latest inventory of each device: system, hardware, disks, network.",
        ),
    },
    Dataset {
        name: "software",
        query: "SELECT s.machine_id, m.hostname, s.name, s.version, s.publisher, s.install_date \
                FROM rmm.machine_software s \
                LEFT JOIN rmm.machines m ON m.organization_id = $1 AND m.id = s.machine_id \
                WHERE s.organization_id = $1 ORDER BY s.machine_id, s.id",
        csv: &[
            "machine_id",
            "hostname",
            "name",
            "version",
            "publisher",
            "install_date",
        ],
        description: text(
            "Logiciels installés, par appareil.",
            "Installed software, by device.",
        ),
    },
    Dataset {
        name: "missing_updates",
        query: "SELECT u.machine_id, m.hostname, u.update_id, u.revision, u.title, \
                  u.kb_article_ids, u.classification, u.severity, u.size_bytes, u.is_downloaded, \
                  u.reboot_required, u.collected_at \
                FROM rmm.machine_pending_updates u \
                LEFT JOIN rmm.machines m ON m.organization_id = $1 AND m.id = u.machine_id \
                WHERE u.organization_id = $1 ORDER BY u.machine_id, u.update_id",
        csv: &[
            "machine_id",
            "hostname",
            "title",
            "kb_article_ids",
            "classification",
            "severity",
            "size_bytes",
            "reboot_required",
            "collected_at",
        ],
        description: text(
            "Correctifs Windows manquants, par appareil.",
            "Missing Windows updates, by device.",
        ),
    },
    Dataset {
        name: "help_requests",
        query: "SELECT id, machine_id, requested_at, origin, message, closed_at, closed_by, \
                  close_reason \
                FROM rmm.machine_help_requests WHERE organization_id = $1 \
                ORDER BY requested_at, id",
        csv: &[],
        description: text(
            "Demandes d'aide envoyées depuis les appareils.",
            "Help requests sent from the devices.",
        ),
    },
    Dataset {
        name: "scripts",
        query: "SELECT id, name, description, shell, body, parameters, created_by, created_at, \
                  updated_at \
                FROM rmm.scripts WHERE organization_id = $1 ORDER BY name, id",
        csv: &[],
        description: text(
            "Bibliothèque de scripts, avec leur texte.",
            "Script library, with their text.",
        ),
    },
    Dataset {
        name: "packages",
        query: "SELECT id, name, description, created_by, created_at, retired_at \
                FROM rmm.packages WHERE organization_id = $1 ORDER BY name, id",
        csv: &[
            "id",
            "name",
            "description",
            "created_by",
            "created_at",
            "retired_at",
        ],
        description: text("Paquets.", "Packages."),
    },
    Dataset {
        name: "package_versions",
        query: "SELECT v.id, v.package_id, p.name AS package_name, v.version, v.kind, \
                  v.install_args, v.success_exit_codes, v.timeout_secs, v.winget_id, \
                  v.winget_version, v.winget_source, v.file_name, encode(v.sha256, 'hex') AS sha256, \
                  v.size_bytes, v.uploaded_at, v.created_by, v.created_at, v.retired_at \
                FROM rmm.package_versions v \
                LEFT JOIN rmm.packages p ON p.organization_id = $1 AND p.id = v.package_id \
                WHERE v.organization_id = $1 ORDER BY v.package_id, v.created_at, v.id",
        csv: &[
            "id",
            "package_id",
            "package_name",
            "version",
            "kind",
            "file_name",
            "sha256",
            "size_bytes",
            "created_at",
            "retired_at",
        ],
        description: text(
            "Versions des paquets : fiche et empreinte du fichier, sans le fichier.",
            "Package versions: details and file checksum, without the file.",
        ),
    },
    Dataset {
        name: "scheduled_tasks",
        query: "SELECT t.id, t.name, t.script_id, s.name AS script_name, t.target_group_id, \
                  t.target_machine_ids, t.context, t.cron, t.timezone, t.catchup_minutes, \
                  t.timeout_secs, t.maintenance_window_id, t.enabled, t.next_run_at, t.last_run_at, \
                  t.created_by, t.created_at, t.updated_at \
                FROM rmm.scheduled_tasks t \
                LEFT JOIN rmm.scripts s ON s.organization_id = $1 AND s.id = t.script_id \
                WHERE t.organization_id = $1 ORDER BY t.name, t.id",
        csv: &[
            "id",
            "name",
            "script_name",
            "cron",
            "timezone",
            "enabled",
            "next_run_at",
            "last_run_at",
            "created_by",
            "created_at",
        ],
        description: text("Tâches planifiées.", "Scheduled tasks."),
    },
    Dataset {
        name: "maintenance_windows",
        query: "SELECT id, name, timezone, \
                  array_remove(ARRAY[CASE WHEN days_mask & 1 <> 0 THEN 'monday' END, \
                    CASE WHEN days_mask & 2 <> 0 THEN 'tuesday' END, \
                    CASE WHEN days_mask & 4 <> 0 THEN 'wednesday' END, \
                    CASE WHEN days_mask & 8 <> 0 THEN 'thursday' END, \
                    CASE WHEN days_mask & 16 <> 0 THEN 'friday' END, \
                    CASE WHEN days_mask & 32 <> 0 THEN 'saturday' END, \
                    CASE WHEN days_mask & 64 <> 0 THEN 'sunday' END], NULL) AS days, \
                  to_char(make_interval(mins => start_minute), 'HH24:MI') AS start_time, \
                  duration_minutes, created_by, created_at \
                FROM rmm.maintenance_windows WHERE organization_id = $1 ORDER BY name, id",
        csv: &[
            "id",
            "name",
            "timezone",
            "days",
            "start_time",
            "duration_minutes",
            "created_by",
            "created_at",
        ],
        description: text("Fenêtres de maintenance.", "Maintenance windows."),
    },
    Dataset {
        name: "executions",
        query: "SELECT id, author, shell, context, script, script_id, parameters, timeout_secs, \
                  max_output_bytes, created_at, catchup_until, scheduled_task_id, \
                  ai_action_request_id \
                FROM rmm.command_jobs WHERE organization_id = $1 ORDER BY created_at, id",
        csv: &[
            "id",
            "author",
            "shell",
            "context",
            "script_id",
            "scheduled_task_id",
            "created_at",
        ],
        description: text(
            "Scripts et commandes lancés, avec leur texte.",
            "Scripts and commands that were run, with their text.",
        ),
    },
    Dataset {
        name: "execution_results",
        query: "SELECT r.job_id AS execution_id, r.machine_id, m.hostname, r.status, r.exit_code, \
                  r.failure_reason, r.dispatched_at, r.started_at, r.finished_at, r.duration_ms, \
                  r.stdout, r.stderr, r.output_truncated \
                FROM rmm.command_results r \
                LEFT JOIN rmm.machines m ON m.organization_id = $1 AND m.id = r.machine_id \
                WHERE r.organization_id = $1 ORDER BY r.job_id, r.machine_id",
        csv: &[
            "execution_id",
            "machine_id",
            "hostname",
            "status",
            "exit_code",
            "failure_reason",
            "started_at",
            "finished_at",
            "duration_ms",
        ],
        description: text(
            "Résultat de chaque exécution sur chaque appareil. Les sorties sont dans le JSON seulement.",
            "Result of each execution on each device. The output is in the JSON file only.",
        ),
    },
    Dataset {
        name: "deployments",
        query: "SELECT id, name, kind, package_version_id, package_name, package_version, \
                  package_kind, encode(package_sha256, 'hex') AS package_sha256, update_ids, \
                  target_group_id, maintenance_window_id, start_at, expires_at, max_concurrency, \
                  max_attempts, timeout_secs, status, created_by, created_at, finished_at, \
                  cancelled_at \
                FROM rmm.deployments WHERE organization_id = $1 ORDER BY created_at, id",
        csv: &[
            "id",
            "name",
            "kind",
            "package_name",
            "package_version",
            "status",
            "created_by",
            "created_at",
            "finished_at",
            "cancelled_at",
        ],
        description: text(
            "Déploiements de paquets et de correctifs.",
            "Package and update deployments.",
        ),
    },
    Dataset {
        name: "deployment_results",
        query: "SELECT t.deployment_id, t.machine_id, m.hostname, t.status, t.attempts, t.stage, \
                  t.exit_code, t.failure_reason, t.log_tail, t.update_results, t.dispatched_at, \
                  t.deadline_at, t.started_at, t.finished_at \
                FROM rmm.deployment_targets t \
                LEFT JOIN rmm.machines m ON m.organization_id = $1 AND m.id = t.machine_id \
                WHERE t.organization_id = $1 ORDER BY t.deployment_id, t.machine_id",
        csv: &[
            "deployment_id",
            "machine_id",
            "hostname",
            "status",
            "attempts",
            "exit_code",
            "failure_reason",
            "started_at",
            "finished_at",
        ],
        description: text(
            "Résultat de chaque déploiement sur chaque appareil.",
            "Result of each deployment on each device.",
        ),
    },
    Dataset {
        name: "deployment_events",
        query: "SELECT id, deployment_id, machine_id, occurred_at, kind, message \
                FROM rmm.deployment_events WHERE organization_id = $1 ORDER BY id",
        csv: &[],
        description: text("Suivi des déploiements.", "Deployment history."),
    },
    Dataset {
        name: "agent_update_campaigns",
        query: "SELECT id, name, version, target_group_id, batch_size, failure_threshold_percent, \
                  rollback_after_secs, status, stop_reason, created_by, created_at, deadline_at, \
                  finished_at \
                FROM rmm.agent_update_campaigns WHERE organization_id = $1 ORDER BY created_at, id",
        csv: &[],
        description: text(
            "Campagnes de mise à jour de l'agent.",
            "Agent update campaigns.",
        ),
    },
    Dataset {
        name: "agent_update_results",
        query: "SELECT campaign_id, machine_id, release_id, from_version, status, reason, \
                  dispatched_at, updated_at, finished_at \
                FROM rmm.agent_update_targets WHERE organization_id = $1 \
                ORDER BY campaign_id, machine_id",
        csv: &[],
        description: text(
            "Résultat de chaque campagne sur chaque appareil.",
            "Result of each campaign on each device.",
        ),
    },
    Dataset {
        name: "ai_action_requests",
        query: "SELECT id, requested_by, client_id, kind, reason, shell, context, timeout_secs, \
                  script_id, script_body, script_sha256, parameters, machine_ids, duration_minutes, \
                  session_closed_at, status, created_at, expires_at, decided_by, decided_at, \
                  decision_note, execution_id \
                FROM rmm.ai_action_request WHERE organization_id = $1 ORDER BY created_at, id",
        csv: &[],
        description: text(
            "Actions proposées par des agents IA, et la décision prise.",
            "Actions proposed by AI agents, and the decision made.",
        ),
    },
    Dataset {
        name: "terminal_recordings",
        query: "SELECT r.id, r.machine_id, m.hostname, r.opened_by, r.opened_at, r.closed_at, \
                  r.shell, r.context, r.cols, r.rows, r.bytes_out, r.bytes_in, r.truncated \
                FROM rmm.terminal_recordings r \
                LEFT JOIN rmm.machines m ON m.organization_id = $1 AND m.id = r.machine_id \
                WHERE r.organization_id = $1 ORDER BY r.opened_at, r.id",
        csv: &[
            "id",
            "machine_id",
            "hostname",
            "opened_by",
            "opened_at",
            "closed_at",
            "shell",
            "context",
            "bytes_out",
        ],
        description: text(
            "Liste des sessions de terminal enregistrées, sans leur contenu.",
            "List of recorded terminal sessions, without their content.",
        ),
    },
    Dataset {
        name: "settings_features",
        query: "SELECT remote_control, terminal, scripts, files, packages, event_logs, updated_at, \
                  updated_by \
                FROM rmm.org_features WHERE organization_id = $1",
        csv: &[],
        description: text(
            "Réglage : fonctionnalités activées. Vide : réglage par défaut.",
            "Setting: enabled features. Empty: default setting.",
        ),
    },
    Dataset {
        name: "settings_ai_access",
        query: "SELECT enabled, actions_enabled, desktop_enabled, updated_at, updated_by \
                FROM rmm.org_ai_access WHERE org_id = $1",
        csv: &[],
        description: text(
            "Réglage : accès des agents IA. Vide : réglage par défaut.",
            "Setting: AI agent access. Empty: default setting.",
        ),
    },
    Dataset {
        name: "settings_terminal_recording",
        query: "SELECT enabled, updated_at, updated_by \
                FROM rmm.org_terminal_recording WHERE organization_id = $1",
        csv: &[],
        description: text(
            "Réglage : enregistrement des sessions de terminal. Vide : réglage par défaut.",
            "Setting: recording of terminal sessions. Empty: default setting.",
        ),
    },
    Dataset {
        name: "settings_ip_allowlist",
        query: "SELECT id, cidr::text AS cidr, label, expires_at, created_by, created_at \
                FROM rmm.ip_allowlist_entries WHERE organization_id = $1 ORDER BY created_at, id",
        csv: &[],
        description: text(
            "Réglage : adresses IP autorisées. Vide : aucune restriction.",
            "Setting: allowed IP addresses. Empty: no restriction.",
        ),
    },
    Dataset {
        name: "daily_usage",
        query: "SELECT day, devices, by_os, recorded_at \
                FROM rmm.device_usage_daily WHERE organization_id = $1 ORDER BY day",
        csv: &[],
        description: text(
            "Nombre d'appareils par jour, sur une instance hébergée.",
            "Number of devices per day, on a hosted instance.",
        ),
    },
    Dataset {
        name: "audit_log",
        query: "SELECT id, event_id, occurred_at, recorded_at, actor_kind, actor_id, action, \
                  target_kind, target_id, outcome, host(source_ip) AS source_ip, details \
                FROM rmm.audit_log WHERE organization_id = $1 ORDER BY occurred_at, id",
        csv: &[
            "id",
            "occurred_at",
            "actor_kind",
            "actor_id",
            "action",
            "target_kind",
            "target_id",
            "outcome",
            "source_ip",
            "details",
        ],
        description: text(
            "Journal d'audit de l'organisation.",
            "Audit log of the organization.",
        ),
    },
];

impl Database {
    /// Lit toutes les données exportées de l'organisation et les remet à `sink`, ligne par ligne, dans
    /// un seul instantané. La mémoire tenue ne dépend pas du volume : PostgreSQL attend que `sink`
    /// prenne la ligne précédente. Abandonnée ou en erreur, la lecture ferme sa connexion.
    pub async fn export_organization<S: ExportSink>(
        &self,
        scope: &OrgScope,
        sink: &mut S,
    ) -> Result<(), S::Error> {
        let mut reader = AbandonableRead::open(self.pool()).await?;
        let mut tx = reader.begin().await?;
        sqlx::query("SET LOCAL TIME ZONE 'UTC'")
            .execute(&mut *tx)
            .await
            .map_err(Error::from)?;
        for dataset in DATASETS {
            let json = format!("SELECT row_to_json(q)::text FROM ({}) q", dataset.query);
            let mut files = vec![(ExportFormat::Json, json)];
            if !dataset.csv.is_empty() {
                let csv = format!(
                    "SELECT row_to_json(c)::text FROM (SELECT {} FROM ({}) q) c",
                    dataset.csv.join(", "),
                    dataset.query
                );
                files.push((ExportFormat::Csv(dataset.csv), csv));
            }
            for (format, sql) in files {
                sink.begin(dataset.name, format).await?;
                let mut rows = sqlx::query_scalar::<_, String>(&sql)
                    .bind(scope.org_id().as_str())
                    .fetch(&mut *tx);
                while let Some(row) = rows.try_next().await.map_err(Error::from)? {
                    sink.row(&row).await?;
                }
                drop(rows);
                sink.end().await?;
            }
        }
        tx.commit().await.map_err(Error::from)?;
        reader.finish();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chaque_table_exportee_est_lue_par_son_jeu_de_donnees() {
        for (table, fate) in ORGANIZATION_DATA {
            let Fate::Exported(name) = fate else { continue };
            let dataset = DATASETS
                .iter()
                .find(|d| d.name == *name)
                .unwrap_or_else(|| panic!("{table} : jeu {name} absent"));
            assert!(
                dataset.query.contains(&format!("rmm.{table} ")),
                "{name} ne lit pas {table}"
            );
        }
        for dataset in DATASETS {
            assert!(
                ORGANIZATION_DATA
                    .iter()
                    .any(|(_, f)| matches!(f, Fate::Exported(n) if *n == dataset.name)),
                "{} n'est le jeu d'aucune table",
                dataset.name
            );
        }
    }

    #[test]
    fn chaque_table_lue_est_bornee_a_l_organisation() {
        for dataset in DATASETS {
            let reads = dataset.query.matches("rmm.").count();
            let bounds = dataset.query.matches("organization_id = $1").count()
                + dataset.query.matches("org_id = $1").count();
            assert_eq!(reads, bounds, "{}", dataset.name);
            assert!(!dataset.query.contains('*'), "{}", dataset.name);
        }
    }
}
