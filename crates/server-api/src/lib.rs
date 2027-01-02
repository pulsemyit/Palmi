//! API consommée par la console (plan opérateur, CDC §7.6), montée par le binaire sous `/api/v1`
//! sur l'écouteur opérateur.
//!
//! - Chaque requête suit la chaîne de l'annexe C.7 : voir [`auth`].
//! - Le contrat OpenAPI est produit **depuis ce code** ([`openapi`]) ; le fichier engagé
//!   `packages/api-client/openapi.json` est comparé à chaque CI (test `openapi`), et le client
//!   TypeScript `@rmm/api-client` en est généré (CDC §4.7.1).
//! - Toute route est déclarée par `routes!` (utoipa-axum) : elle entre ainsi à la fois dans le
//!   routeur et dans le contrat, et le test d'étanchéité C3 compare la liste des routes du contrat à
//!   celles qu'il a éprouvées.
//!
//! Le serveur doit être servi avec `into_make_service_with_connect_info::<SocketAddr>()` : sans
//! l'adresse du pair, la liste d'IP ne peut pas s'appliquer et toute requête est refusée.

// Les tests peuvent `expect` (lint `expect_used` du workspace). Dispense portée par chaque crate
// (et non par un `clippy.toml`, que les chaînes de construction des binaires ne copient pas).
#![cfg_attr(test, allow(clippy::expect_used))]

mod ai_desktop;
pub mod auth;
mod denials;
pub mod dto;
pub mod dto_activity;
pub mod dto_agent_updates;
pub mod dto_ai_actions;
pub mod dto_annotations;
pub mod dto_billing;
pub mod dto_download_pages;
pub mod dto_features;
pub mod dto_files;
pub mod dto_fleet_software;
pub mod dto_fleet_updates;
pub mod dto_instance;
pub mod dto_lot5;
pub mod dto_organization_export;
pub mod dto_scheduled_tasks;
pub mod dto_terminal_recordings;
pub mod error;
mod export_body;
pub mod mcp;
mod proxy_profile;
mod reboot;
mod routes;
pub mod state;
mod viewer_lease;

use axum::Router;
use rmm_server_core::Profile;
use rmm_server_core::profile::RouteLists;
use utoipa::openapi::path::Paths;
use utoipa::openapi::security::{HttpAuthScheme, HttpBuilder, SecurityScheme};
use utoipa::{Modify, OpenApi};
use utoipa_axum::router::{OpenApiRouter, UtoipaMethodRouter};
use utoipa_axum::routes;

pub use error::{ApiError, ErrorBody};
pub use mcp::{MCP_PATH, McpConfig, McpSetupError, mcp_router};
pub use rmm_server_relay as relay;
pub use state::{
    ApiConfig, ApiState, CertificateValidity, McpTokenVerifier, PackageRepository, TokenVerifier,
    UploadLimits,
};

/// Préfixe de l'API sur l'écouteur opérateur.
pub const API_PREFIX: &str = "/api/v1";

#[derive(OpenApi)]
#[openapi(
    info(
        title = "PALMI — API de la console",
        description = "Plan opérateur : chaque requête porte un jeton Better Auth (organisation \
                       active), passe la liste d'IP de l'organisation et le contrôle des capacités."
    ),
    servers((url = "/api/v1")),
    // Schémas cités seulement par des paramètres de requête : utoipa ne les collecte pas seul.
    components(schemas(dto::EventLogNameDto, dto::ExportFormatDto)),
    modifiers(&BearerAuth),
    security(("bearer" = []))
)]
struct ApiDoc;

struct BearerAuth;

impl Modify for BearerAuth {
    fn modify(&self, openapi: &mut utoipa::openapi::OpenApi) {
        let components = openapi.components.get_or_insert_with(Default::default);
        components.add_security_scheme(
            "bearer",
            SecurityScheme::Http(
                HttpBuilder::new()
                    .scheme(HttpAuthScheme::Bearer)
                    .bearer_format("JWT")
                    .build(),
            ),
        );
    }
}

/// Montage des routes. Dans un profil d'instance (ADR 0049 § 1), une route qui n'est pas déclarée
/// incluse n'est pas montée : elle répond `404`, sans authentification ni lecture en base.
struct Mount<'a> {
    router: OpenApiRouter<ApiState>,
    /// Routes de l'écouteur opérateur du profil ; `None` : produit complet.
    profile: Option<&'a RouteLists>,
}

impl Mount<'_> {
    /// Monte les méthodes d'un chemin. Une seule méthode hors profil écarte le groupe entier ; un test
    /// compare les routes montées à la définition.
    fn routes(self, routes: UtoipaMethodRouter<ApiState>) -> Self {
        let mounted = self.profile.is_none_or(|lists| {
            operations(&routes.1)
                .iter()
                .all(|(method, path)| lists.includes(method, path))
        });
        if !mounted {
            return self;
        }
        Self {
            router: self.router.routes(routes),
            profile: self.profile,
        }
    }
}

/// Opérations déclarées, chemins préfixés de [`API_PREFIX`].
fn operations(paths: &Paths) -> Vec<(&'static str, String)> {
    let mut operations = Vec::new();
    for (path, item) in &paths.paths {
        for (method, operation) in [
            ("GET", &item.get),
            ("POST", &item.post),
            ("PUT", &item.put),
            ("PATCH", &item.patch),
            ("DELETE", &item.delete),
            ("HEAD", &item.head),
            ("OPTIONS", &item.options),
            ("TRACE", &item.trace),
        ] {
            if operation.is_some() {
                operations.push((method, format!("{API_PREFIX}{path}")));
            }
        }
    }
    operations
}

/// Routes de l'API ; `profile` : seulement celles qu'inclut ce profil d'instance.
fn api_router(profile: Option<&Profile>) -> OpenApiRouter<ApiState> {
    use routes::{
        agent_certification, agent_updates, ai_access, ai_actions, annotations, billing,
        deployments, desktop, download_pages, features, files, fleet_software, fleet_updates,
        instance, maintenance, packages, scheduled_tasks, scripts, software, terminal,
        terminal_recordings, windows_updates,
    };
    use routes::{
        audit, enrollment, eventlogs, executions, groups, ip_allowlist, machines, me,
        organization_export,
    };
    let mount = Mount {
        router: OpenApiRouter::with_openapi(ApiDoc::openapi()),
        profile: profile.map(|profile| &profile.definition.server.operator),
    };
    mount
        .routes(routes!(me::get_me))
        .routes(routes!(machines::list_machines))
        .routes(routes!(machines::get_machine, machines::delete_machine))
        .routes(routes!(machines::get_inventory))
        .routes(routes!(machines::list_machine_software))
        .routes(routes!(machines::list_machine_activity))
        .routes(routes!(machines::disable_machine))
        .routes(routes!(machines::enable_machine))
        .routes(routes!(machines::move_machine))
        .routes(routes!(machines::close_help_request))
        // Étiquettes et note d'un appareil (#458).
        .routes(routes!(annotations::set_machine_note))
        .routes(routes!(
            annotations::list_machine_tags,
            annotations::change_machine_tags
        ))
        .routes(routes!(eventlogs::read_event_log))
        .routes(routes!(eventlogs::export_event_log))
        .routes(routes!(software::search_software))
        .routes(routes!(fleet_software::list_software_catalog))
        .routes(routes!(fleet_software::list_software_versions))
        .routes(routes!(fleet_software::list_software_machines))
        .routes(routes!(fleet_software::list_outdated_inventory_machines))
        .routes(routes!(fleet_software::export_fleet_software))
        .routes(routes!(groups::list_groups, groups::create_group))
        .routes(routes!(
            groups::get_group,
            groups::update_group,
            groups::delete_group
        ))
        .routes(routes!(enrollment::list_tokens, enrollment::create_token))
        .routes(routes!(enrollment::get_token))
        .routes(routes!(enrollment::revoke_token))
        .routes(routes!(enrollment::get_install_info))
        .routes(routes!(
            executions::list_executions,
            executions::create_execution
        ))
        .routes(routes!(executions::get_execution))
        .routes(routes!(executions::list_execution_results))
        .routes(routes!(executions::execution_events))
        .routes(routes!(executions::cancel_execution))
        .routes(routes!(scripts::list_scripts, scripts::create_script))
        .routes(routes!(
            scripts::get_script,
            scripts::update_script,
            scripts::delete_script
        ))
        // Tâches planifiées (issue #98).
        .routes(routes!(
            scheduled_tasks::list_scheduled_tasks,
            scheduled_tasks::create_scheduled_task
        ))
        .routes(routes!(
            scheduled_tasks::get_scheduled_task,
            scheduled_tasks::update_scheduled_task,
            scheduled_tasks::delete_scheduled_task
        ))
        .routes(routes!(scheduled_tasks::run_scheduled_task))
        .routes(routes!(scheduled_tasks::suspend_scheduled_task))
        .routes(routes!(scheduled_tasks::resume_scheduled_task))
        .routes(routes!(terminal::open_terminal_session))
        .routes(routes!(terminal::add_terminal_viewer))
        .routes(routes!(terminal::terminal_viewer))
        // Enregistrement du contenu des sessions terminal (ADR 0024).
        .routes(routes!(
            terminal_recordings::get_terminal_recording_settings,
            terminal_recordings::set_terminal_recording_settings
        ))
        .routes(routes!(terminal_recordings::list_terminal_recordings))
        .routes(routes!(terminal_recordings::get_terminal_recording))
        .routes(routes!(terminal_recordings::terminal_recording_events))
        // Lot 4 : bureau distant.
        .routes(routes!(desktop::open_desktop_session))
        .routes(routes!(desktop::add_desktop_viewer))
        .routes(routes!(desktop::desktop_viewer))
        // Lot 6 : fichiers du poste et transferts.
        .routes(routes!(files::list_files))
        .routes(routes!(files::create_directory))
        .routes(routes!(files::delete_file))
        .routes(routes!(files::open_file_transfer))
        .routes(routes!(files::file_transfer_viewer))
        .routes(routes!(audit::list_audit))
        .routes(routes!(audit::export_audit))
        .routes(routes!(audit::list_instance_audit))
        .routes(routes!(organization_export::export_organization))
        // Écran « Serveur » de la console (lot 11) : état de l'instance, administrateur seul.
        .routes(routes!(instance::get_instance_status))
        .routes(routes!(
            ip_allowlist::list_ip_entries,
            ip_allowlist::create_ip_entry
        ))
        .routes(routes!(
            ip_allowlist::get_ip_entry,
            ip_allowlist::update_ip_entry,
            ip_allowlist::delete_ip_entry
        ))
        // Accès des agents IA (serveur MCP, ADR 0018).
        .routes(routes!(ai_access::get_ai_access, ai_access::set_ai_access))
        // Interrupteurs des fonctionnalités de l'organisation (ADR 0026).
        .routes(routes!(features::get_features, features::set_features))
        // Usage facturable, mode hébergé seulement (ADR 0035).
        .routes(routes!(billing::get_billing_usage))
        // Actions des agents IA validées par un humain (ADR 0022).
        .routes(routes!(ai_actions::list_ai_actions))
        .routes(routes!(ai_actions::get_ai_action))
        .routes(routes!(ai_actions::approve_ai_action))
        .routes(routes!(ai_actions::refuse_ai_action))
        .routes(routes!(ai_actions::stop_ai_action))
        // Lot 5 : dépôt de paquets, fenêtres, déploiements, correctifs Windows.
        .routes(routes!(packages::list_packages, packages::create_package))
        .routes(routes!(
            packages::get_package,
            packages::update_package,
            packages::retire_package
        ))
        .routes(routes!(packages::create_package_version))
        .routes(routes!(
            packages::get_package_version,
            packages::update_package_version,
            packages::retire_package_version
        ))
        .routes(routes!(packages::upload_package_file))
        .routes(routes!(
            maintenance::list_maintenance_windows,
            maintenance::create_maintenance_window
        ))
        .routes(routes!(
            maintenance::get_maintenance_window,
            maintenance::update_maintenance_window,
            maintenance::delete_maintenance_window
        ))
        .routes(routes!(
            deployments::list_deployments,
            deployments::create_deployment
        ))
        .routes(routes!(deployments::create_updates_deployment))
        .routes(routes!(deployments::get_deployment))
        .routes(routes!(deployments::list_deployment_targets))
        .routes(routes!(deployments::list_deployment_events))
        .routes(routes!(deployments::retry_deployment))
        .routes(routes!(deployments::cancel_deployment))
        .routes(routes!(windows_updates::get_windows_updates))
        .routes(routes!(windows_updates::refresh_windows_updates))
        // Correctifs manquants de tout le parc (#450).
        .routes(routes!(fleet_updates::list_fleet_updates))
        .routes(routes!(fleet_updates::list_fleet_update_machines))
        .routes(routes!(fleet_updates::export_fleet_updates))
        .routes(routes!(fleet_updates::list_fleet_machines))
        .routes(routes!(fleet_updates::export_fleet_machines))
        // Mécanisme 7 : versions d'agent publiées et campagnes de mise à jour.
        .routes(routes!(
            agent_updates::list_agent_releases,
            agent_updates::publish_agent_release
        ))
        .routes(routes!(agent_updates::retire_agent_release))
        // Liste signée des versions certifiées (ADR 0049 § 7).
        .routes(routes!(agent_certification::import_certified_list))
        .routes(routes!(agent_updates::download_agent_release))
        // Lot 13 : lien de téléchargement sans compte de l'APK Android.
        .routes(routes!(agent_updates::create_download_link))
        .routes(routes!(agent_updates::revoke_download_link))
        .routes(routes!(agent_updates::download_by_link))
        // Page publique de téléchargement de l'APK, une par organisation (ADR 0027).
        .routes(routes!(
            download_pages::get_download_page,
            download_pages::set_download_page
        ))
        .routes(routes!(download_pages::regenerate_download_page))
        .routes(routes!(download_pages::get_public_download_page))
        .routes(routes!(download_pages::create_public_download))
        .routes(routes!(
            agent_updates::list_campaigns,
            agent_updates::create_campaign
        ))
        .routes(routes!(agent_updates::get_campaign))
        .routes(routes!(agent_updates::cancel_campaign))
        .router
}

/// Routeur de l'API, à monter sous [`API_PREFIX`] sur l'écouteur opérateur. Le profil d'instance est
/// celui de [`ApiConfig::profile`].
pub fn router(state: ApiState) -> Router {
    let (router, _) = api_router(state.config().profile.as_ref()).split_for_parts();
    router.with_state(state)
}

/// Contrat OpenAPI de l'API : celui du produit complet, sans profil (ADR 0049 § 1).
pub fn openapi() -> utoipa::openapi::OpenApi {
    let (_, openapi) = api_router(None).split_for_parts();
    openapi
}

/// Routes montées par [`router`], `MÉTHODE /chemin`, avec ou sans profil d'instance.
pub fn mounted_routes(profile: Option<&Profile>) -> Vec<String> {
    let (_, openapi) = api_router(profile).split_for_parts();
    operations(&openapi.paths)
        .into_iter()
        .map(|(method, path)| format!("{method} {path}"))
        .collect()
}

/// Contrat OpenAPI sérialisé tel qu'il est engagé dans `packages/api-client/openapi.json`.
pub fn openapi_json() -> String {
    let mut json = openapi()
        .to_pretty_json()
        .unwrap_or_else(|error| format!("{{\"error\": \"{error}\"}}"));
    json.push('\n');
    json
}
