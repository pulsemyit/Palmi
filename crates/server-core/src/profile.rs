//! Profil d'instance certifié (`RMM_PROFILE`, ADR 0049, issue #65).
//!
//! Une seule définition, `profiles/cspn.json`, compilée dans rmm-server ; la console en lit la copie de
//! `packages/shared` (test d'égalité). Toute modification du fichier augmente sa révision, dont
//! l'empreinte est inscrite dans `profiles/cspn.revisions.json`.
//!
//! **Le profil n'est pas utilisable** : tant que la définition porte `complete: false`,
//! [`Profile::from_lookup`] refuse `RMM_PROFILE=cspn`. Un test qui a besoin du profil le construit avec
//! [`Profile::cspn`] et le pose dans la configuration.

use rmm_protocol::handshake::{Arch, OsFamily};
use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::repo::instance_profile::ProfileMark;

/// Variable d'environnement, lue par rmm-server, la console, sa CLI et Caddy.
pub const PROFILE_ENV: &str = "RMM_PROFILE";
/// Seule valeur admise de [`PROFILE_ENV`].
pub const CSPN: &str = "cspn";

/// En-tête où Caddy pose son profil et sa révision ([`Profile::label`]) ; absent sans profil. À ne lire que
/// venant d'un proxy de confiance.
pub const PROXY_PROFILE_HEADER: &str = "x-rmm-profile";

const CSPN_DEFINITION: &str = include_str!("../profiles/cspn.json");

/// Démarrage refusé. Le message nomme une variable, jamais sa valeur.
#[derive(Debug, thiserror::Error)]
pub enum ProfileError {
    #[error("variable RMM_PROFILE invalide : cspn attendu, ou vide")]
    Unknown,
    #[error("variable {name} interdite avec RMM_PROFILE=cspn : {expected}")]
    ForbiddenVariable { name: String, expected: String },
    #[error(
        "RMM_PROFILE=cspn refusé : profil incomplet (révision {revision}, empreinte {digest}). \
         Retirer la variable pour démarrer"
    )]
    Incomplete { revision: u32, digest: String },
    /// Aucune marque ouverte, ou marque d'une autre définition (ADR 0049 § 4, choix C3).
    #[error(
        "RMM_PROFILE=cspn refusé : {found} (attendu : révision {revision}, empreinte {digest}). \
         Arrêter la console et rmm-server, lancer « console-admin profile prepare », puis redémarrer"
    )]
    NotPrepared {
        found: String,
        revision: u32,
        digest: String,
    },
    #[error("définition du profil illisible : {0}")]
    Definition(#[from] serde_json::Error),
}

/// Définition d'un profil. Une clé inconnue est une erreur : elle serait ignorée sans bruit.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProfileDefinition {
    pub profile: String,
    pub revision: u32,
    /// Faux tant qu'une fonction exclue peut encore répondre (ADR 0049 § 10).
    pub complete: bool,
    pub forbidden_variables: Vec<ForbiddenVariable>,
    pub server: ServerRoutes,
    pub console: ConsoleRoutes,
    pub ip_exemptions: IpExemptions,
    /// Systèmes et architectures d'agent admis.
    pub agents: Vec<AgentPlatform>,
    pub allowed_deviations: Vec<AllowedDeviation>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ForbiddenVariable {
    /// Nom vu par le composant.
    pub name: String,
    /// Nom à corriger dans `.env`, si le Compose le transmet sous un autre.
    #[serde(default)]
    pub setting: Option<String>,
    /// Valeurs admises ; vide : la variable doit être absente ou vide.
    #[serde(default)]
    pub allowed: Vec<String>,
    pub variant: String,
}

/// Routes `MÉTHODE /chemin`, chemins au format d'axum.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RouteLists {
    pub included: Vec<String>,
    pub excluded: Vec<String>,
}

impl RouteLists {
    /// La route est-elle déclarée incluse ? Refus par défaut : une route non déclarée ne l'est pas.
    pub fn includes(&self, method: &str, path: &str) -> bool {
        self.included
            .iter()
            .any(|route| route.split_once(' ') == Some((method, path)))
    }
}

/// Routes de rmm-server, par écouteur.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ServerRoutes {
    pub operator: RouteLists,
    pub agent: RouteLists,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConsoleRoutes {
    /// Routes Nitro (`ANY` : toute méthode), chemins au format de h3.
    pub nitro: RouteLists,
    /// Chemins de Better Auth sous `/api/auth`, sans méthode.
    pub better_auth: RouteLists,
}

/// Exemptions de la liste d'IP de l'instance, communes à Caddy et à la console.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IpExemptions {
    pub removed: Vec<String>,
    pub kept: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AgentPlatform {
    pub os: OsFamily,
    pub arch: Arch,
}

/// Écart permis et signalé.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AllowedDeviation {
    pub id: String,
    pub scope: String,
    /// Valeur recommandée ; `None` : pas encore fixée.
    pub recommended: Option<String>,
}

/// Profil appliqué à une instance.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Profile {
    pub definition: ProfileDefinition,
    /// SHA-256 (hexadécimal) du fichier de définition.
    pub digest: String,
}

impl Profile {
    /// Profil `cspn` de cette version, complet ou non.
    pub fn cspn() -> Result<Self, ProfileError> {
        Ok(Self {
            definition: serde_json::from_str(CSPN_DEFINITION)?,
            digest: Sha256::digest(CSPN_DEFINITION)
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect(),
        })
    }

    /// Profil et révision, `cspn/<révision>` : la forme de [`PROXY_PROFILE_HEADER`].
    pub fn label(&self) -> String {
        format!("{}/{}", self.definition.profile, self.definition.revision)
    }

    /// Lit l'environnement du processus.
    pub fn from_env() -> Result<Option<Self>, ProfileError> {
        Self::from_lookup(&|name: &str| std::env::var(name).ok())
    }

    /// Profil demandé par [`PROFILE_ENV`] ; `None` si elle est absente ou vide. Une variable d'une
    /// variante exclue est signalée avant le profil incomplet : le message dit quoi corriger.
    pub fn from_lookup(
        lookup: &impl Fn(&str) -> Option<String>,
    ) -> Result<Option<Self>, ProfileError> {
        match lookup(PROFILE_ENV).as_deref().map(str::trim) {
            None | Some("") => return Ok(None),
            Some(CSPN) => {}
            Some(_) => return Err(ProfileError::Unknown),
        }
        let profile = Self::cspn()?;
        profile.check_variables(lookup)?;
        if !profile.definition.complete {
            return Err(ProfileError::Incomplete {
                revision: profile.definition.revision,
                digest: profile.digest,
            });
        }
        Ok(Some(profile))
    }

    /// L'instance a-t-elle été préparée pour cette définition exacte ? Rend la marque, sinon refuse.
    pub fn check_mark(&self, mark: Option<ProfileMark>) -> Result<ProfileMark, ProfileError> {
        let found = match mark {
            Some(mark)
                if mark.profile == self.definition.profile
                    && u32::try_from(mark.revision) == Ok(self.definition.revision)
                    && mark.digest == self.digest =>
            {
                return Ok(mark);
            }
            Some(mark) => format!(
                "instance préparée pour une autre définition, révision {}, empreinte {}",
                mark.revision, mark.digest
            ),
            None => "instance non préparée".to_owned(),
        };
        Err(ProfileError::NotPrepared {
            found,
            revision: self.definition.revision,
            digest: self.digest.clone(),
        })
    }

    /// Refuse la première variable d'une variante exclue.
    pub fn check_variables(
        &self,
        lookup: &impl Fn(&str) -> Option<String>,
    ) -> Result<(), ProfileError> {
        for variable in &self.definition.forbidden_variables {
            let Some(value) = lookup(&variable.name) else {
                continue;
            };
            let value = value.trim();
            if value.is_empty() || variable.allowed.iter().any(|allowed| allowed == value) {
                continue;
            }
            return Err(ProfileError::ForbiddenVariable {
                name: match &variable.setting {
                    Some(setting) => format!("{} ({setting} dans .env)", variable.name),
                    None => variable.name.clone(),
                },
                expected: if variable.allowed.is_empty() {
                    "la vider".to_owned()
                } else {
                    format!("{} attendu", variable.allowed.join(" ou "))
                },
            });
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::collections::{BTreeMap, BTreeSet};

    use super::*;

    const REVISIONS: &str = include_str!("../profiles/cspn.revisions.json");

    fn read(vars: &[(&str, &str)]) -> Result<Option<Profile>, ProfileError> {
        Profile::from_lookup(&|name: &str| {
            vars.iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| (*value).to_owned())
        })
    }

    #[test]
    fn sans_la_variable_aucun_profil_meme_avec_les_variantes_actives() {
        let variants = [
            ("RMM_HOSTING_MODE", "hosted"),
            ("RMM_MCP_RESOURCE", "https://console.exemple.fr/mcp"),
        ];
        assert_eq!(read(&variants).expect("absente"), None);
        for empty in ["", "  "] {
            let vars = [&variants[..], &[(PROFILE_ENV, empty)]].concat();
            assert_eq!(read(&vars).expect("vide"), None, "{empty:?}");
        }
    }

    #[test]
    fn une_valeur_inconnue_est_refusee_sans_etre_citee() {
        for unknown in ["CSPN", "Cspn", "cspn1", "aucun", "true", "valeur-temoin"] {
            let error = read(&[(PROFILE_ENV, unknown)]).expect_err(unknown);
            assert!(matches!(error, ProfileError::Unknown), "{error}");
            assert!(!error.to_string().contains("valeur-temoin"), "{error}");
        }
    }

    #[test]
    fn le_profil_incomplet_refuse_le_demarrage_avec_sa_revision() {
        let profile = Profile::cspn().expect("définition");
        assert!(!profile.definition.complete);
        let message = read(&[(PROFILE_ENV, CSPN), ("RMM_HOSTING_MODE", "self-hosted")])
            .expect_err("profil incomplet")
            .to_string();
        assert!(message.contains("profil incomplet"), "{message}");
        let revision = format!("révision {},", profile.definition.revision);
        assert!(message.contains(&revision), "{message}");
        assert!(message.contains(&profile.digest), "{message}");
    }

    #[test]
    fn seule_une_marque_de_la_meme_definition_est_admise() {
        let profile = Profile::cspn().expect("définition");
        let mark = ProfileMark {
            id: uuid::Uuid::new_v4(),
            profile: CSPN.to_owned(),
            revision: i32::try_from(profile.definition.revision).expect("révision"),
            digest: profile.digest.clone(),
            prepared_at: time::OffsetDateTime::UNIX_EPOCH,
            prepared_by: "system:cli".to_owned(),
            entered_at: None,
        };
        assert_eq!(
            profile.check_mark(Some(mark.clone())).expect("préparée"),
            mark
        );
        let other_revision = ProfileMark {
            revision: mark.revision - 1,
            ..mark.clone()
        };
        let other_digest = ProfileMark {
            digest: "0".repeat(64),
            ..mark.clone()
        };
        let other_profile = ProfileMark {
            profile: "autre".to_owned(),
            ..mark
        };
        for (case, expected) in [
            (None, "non préparée"),
            (Some(other_revision), "autre définition"),
            (Some(other_digest), "autre définition"),
            (Some(other_profile), "autre définition"),
        ] {
            let message = profile.check_mark(case).expect_err(expected).to_string();
            assert!(message.contains(expected), "{message}");
            assert!(message.contains("console-admin profile prepare"));
            assert!(message.contains(&profile.digest), "{message}");
        }
    }

    #[test]
    fn chaque_variable_interdite_est_nommee_sans_sa_valeur() {
        let profile = Profile::cspn().expect("définition");
        for variable in &profile.definition.forbidden_variables {
            let error = read(&[(PROFILE_ENV, CSPN), (&variable.name, "valeur-temoin")])
                .expect_err(&variable.name);
            assert!(
                matches!(error, ProfileError::ForbiddenVariable { .. }),
                "{error}"
            );
            let message = error.to_string();
            assert!(message.contains(&variable.name), "{message}");
            assert!(!message.contains("valeur-temoin"), "{message}");
            if let Some(setting) = &variable.setting {
                assert!(message.contains(setting), "{message}");
            }
            // Vide, comme le Compose la transmet : admise.
            profile
                .check_variables(&|name: &str| (name == variable.name).then(|| " ".to_owned()))
                .expect("variable vide");
        }
        for name in ["RMM_SIGNUP_MODE", "ALTCHA_HMAC_KEY"] {
            profile
                .check_variables(&|asked: &str| (asked == name).then(|| "posée".to_owned()))
                .expect(name);
        }
    }

    #[test]
    fn la_definition_correspond_a_l_empreinte_de_sa_revision() {
        let profile = Profile::cspn().expect("définition");
        let revisions: BTreeMap<u32, String> =
            serde_json::from_str(REVISIONS).expect("registre des révisions");
        assert_eq!(
            revisions.get(&profile.definition.revision),
            Some(&profile.digest),
            "profiles/cspn.json a changé : augmenter `revision`, ajouter son empreinte à \
             profiles/cspn.revisions.json, puis recopier les deux fichiers dans \
             packages/shared/src/profiles/"
        );
        let last = u32::try_from(revisions.len()).expect("nombre de révisions");
        assert_eq!(profile.definition.revision, last);
        assert!(
            revisions.keys().copied().eq(1..=last),
            "révisions sans trou"
        );
    }

    #[test]
    fn la_definition_ne_se_contredit_pas() {
        let definition = Profile::cspn().expect("définition").definition;
        assert_eq!(definition.profile, CSPN);
        for lists in [
            &definition.server.operator,
            &definition.server.agent,
            &definition.console.nitro,
        ] {
            let all: Vec<_> = lists.included.iter().chain(&lists.excluded).collect();
            assert_eq!(all.iter().collect::<BTreeSet<_>>().len(), all.len());
        }
        assert_eq!(
            definition.agents,
            [AgentPlatform {
                os: OsFamily::Windows,
                arch: Arch::X86_64
            }]
        );
    }
}
