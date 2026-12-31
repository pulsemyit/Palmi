# Périmètre candidat, inventaire du produit et applicabilité du référentiel

| Métadonnée | Valeur |
| --- | --- |
| Référence | RMM-CSPN-PER-001 |
| Révision / date | 0.4 — 29 décembre 2026 (#62 : statut de Caddy et de PostgreSQL laissé ouvert, réponse de l'humain du 27 décembre) ; 0.3 le 27 décembre 2026 (#62 : inventaire repris sur la 0.17.26, une décision par composant et par interface, référentiel) ; 0.2 le 27 décembre 2026 (réponses de l'humain, #63 et #81) ; 0.1 le 4 décembre 2026 |
| État | **Choix inscrits, sans décision écrite de l'éditeur ni revue contradictoire.** Périmètre, nom PALMI et société PULSE MYIT confirmés par l'humain ; **statut de Caddy et de PostgreSQL ouvert** jusqu'à l'avis du laboratoire ; accès du laboratoire choisi par délégation (§ 6). Aucun avis du CESTI ni du CCN n'est obtenu |
| Base de lecture | Version déclarée 0.17.26, commit `73c0bdde086500cb9dca43e0682dda21936b0011` ; à revoir sur le tag candidat |
| Chantier | [#62 — DOS-01](https://github.com/pulsemyit/Palmi/issues/62), épopée [#61](https://github.com/pulsemyit/Palmi/issues/61) |
| Méthode | Lecture statique du dépôt. Aucun binaire construit, aucun essai joué pour ce document |

Ce document complète la [cible](02-cible-de-securite.md), l'[architecture](03-architecture-et-flux.md) et la
[fiche administrative](12-dossier-administratif.md). Il recense **tout ce que le dépôt livre ou expose** et dit, pour
chaque élément, s'il est dans le périmètre, pourquoi, et ce qui le prouve. Le détail des variantes exclues et du profil
attendu est tenu par le [document 17](17-inventaire-variantes-exclues.md).

**Une fonction inactive n'est pas réputée absente.** Son code reste dans l'image et certaines de ses routes répondent
encore. Pour chaque exclusion, les tableaux séparent ce qui reste exposé, la preuve qui existe et la preuve qui manque.
Aucune exclusion n'est démontrée à ce jour : le profil `RMM_PROFILE=cspn` qui doit fermer ces fonctions **n'est pas
disponible**, son socle seul étant développé ([#65](https://github.com/pulsemyit/Palmi/issues/65)), et aucun essai n'a été joué sur un candidat.

**Origine des décisions**

| Code | Origine | Portée |
| --- | --- | --- |
| **H** | Réponse de l'humain, avec sa date ou son repère : § 6, DM-x du document 17, DS-xx de la cible | Décision de l'humain, à reprendre par écrit |
| **D** | Choix fait par délégation le 17 décembre 2026 : « réponse de l'agent local, pas un accord humain » | Choix de préparation |
| **C** | Conséquence tirée ici des choix H et D, pour un élément qu'aucune réponse ne nomme | **Proposition**, à valider dans la décision écrite |

**Preuves.** Un test cité prouve un comportement dans la CI de l'éditeur, pas sur le produit installé. Les essais TEST-26
et TEST-27 ont chacun leurs tests dans le [document 20](20-preuves-et-couverture.md) : tous ont déjà réussi, aucun sur un
candidat. Un test marqué « présent » existe dans le dépôt ; son résultat n'est pas archivé au dossier.

## 1. Composants

### 1.1 Composants inclus, et deux composants au statut ouvert (C-03, C-04)

| ID | Composant et artefact | Raison | Origine | À l'exécution |
| --- | --- | --- | --- | --- |
| C-01 | Console Nuxt 4, Nitro et Better Auth : image `rmm-console` | Porte les comptes, les sessions, les droits et l'interface | H, 25/12 | Distroless Node 24, utilisateur 65532 (`build/console/Dockerfile:60,77`) |
| C-02 | Serveur Rust `rmm-server` : passerelle, API, relais et planificateur dans **un seul processus** | Décide des droits et commande les agents | H, 25/12 | Distroless Debian 13, utilisateur 65532 (`build/server/Dockerfile:79,94`). Contient aussi le code des options exclues (§ 2.1) |
| C-03 | Caddy 2.11.9 et `caddy-l4` 0.1.3 : image `rmm-caddy` | **Statut ouvert.** Seul composant publié sur le réseau ; construit et configuré par l'éditeur | H, 27/12 (DS-01, § 6) | Root dans le conteneur, toutes capacités retirées sauf `NET_BIND_SERVICE`, système de fichiers en lecture seule (`deploy/compose/docker-compose.yml:36-38,353`) ; modules Go figés (`deploy/compose/caddy/build/go.sum`) |
| C-04 | PostgreSQL 17.12, image officielle épinglée par empreinte | **Statut ouvert.** Porte les données, les traces et la séparation des rôles | H, 27/12 (DS-02, § 6) | Non publié, sans TLS ; trois rôles de connexion (`docker-compose.yml:43-51`, [ADR 0031](../../adr/0031-roles-postgresql-console-et-serveur.md)) |
| C-05 | Pile Compose, `deploy/install.sh`, `generate-secrets.sh`, fichier d'amorçage, modèle `.env.cspn.example` | La configuration livrée fait partie de ce qui s'évalue | C | Hôte de l'exploitant |
| C-06 | `console-admin`, CLI de la console | Amorce l'instance et l'administre sans passer par la console web | C | Image de C-01, profil Compose `admin`, accès direct à la base (`docker-compose.yml:215-218`) |
| C-07 | Sous-commandes de `rmm-server` : `cert-fingerprint`, `transfer-machine`, `record-backup`, `purge-retention` | Agissent sur l'identité du serveur, les machines et les traces | C | `crates/server/src/main.rs:39-53` |
| C-08 | Sauvegarde et restauration, `deploy/backup/*.sh` | Copie et restaure la base et les volumes de l'instance | C | Hôte de l'exploitant ; chiffrement age, signature `ssh-keygen -Y` |
| C-09 | Agent Windows **x86_64**, `rmm-agent.exe`, qui est son propre installeur | S'exécute en `SYSTEM` sur chaque poste | H, 25/12 | Service `rmm-agent`, gardien `rmm-agent-recovery`, assistants de session (`crates/agent-windows/src/service/mod.rs:33,44`) ; signé Authenticode à la livraison (ADR 0032) |
| C-15 | Outils de publication de l'agent, `tools/release/`, pour Windows x86_64 | Interface de livraison opérée par l'éditeur (T-05) | C | Lancés à la main, avec un jeton d'administrateur de l'instance |
| C-16 | Aide embarquée, `packages/user-docs` | Servie par la console | C | Dans l'image de C-01 |

Les bibliothèques internes `crates/protocol`, `crates/desktop` et `packages/api-client` suivent les composants qui les
embarquent. **C-03 et C-04 ne sont ici ni inclus, ni exclus** : produit évalué
ou environnement, leur statut attend l'avis du laboratoire (Q-04, § 6).

### 1.2 Composants exclus

| ID | Composant | Raison | Origine | Ce qui reste exposé | Preuve existante | Preuve qui manque |
| --- | --- | --- | --- | --- | --- | --- |
| C-09 bis | Agent Windows **aarch64** | Une seule architecture à éprouver | H, 25/12 (D-03) | Produit par la même chaîne ; le serveur l'admet et accepte sa publication | **Aucune** | Refus à la connexion et à la publication ; paquet livré sans ce binaire |
| C-10 | Agent Linux, binaire, `.deb` et `.rpm` | Un seul système à éprouver | H, 24/12 (DM-1) | La passerelle admet toute famille d'OS (`crates/protocol/src/handshake.rs:134-141`) ; publication et ordres propres à cet agent possibles | **Aucune** (E-11) | Idem, TEST-27 |
| C-11 | Agent macOS | Idem ; signature interne seulement (ADR 0017) | H, 24/12 (DM-1) | Idem, avec les paquets `.pkg` | **Aucune** (E-11) | Idem, TEST-27 |
| C-12, C-13 | Agent Android, voies « serveur » et Google Play | Idem ; relèverait de NOTE-08 | H, 24/12 (DM-1) | Idem, avec les messages de bureau propres à Android et la page publique V-06 | **Aucune** (E-11) | Idem, TEST-27 |
| C-14 | Binaire Windows de recette | Outil d'essai, jamais publié | C | Rien dans le binaire livré si la garde passe | Garde de construction qui refuse un binaire contenant le code de recette (`.seve/workflows/agent-windows.yml:107-109,221`, `build/agent-windows/check-dist.sh`) | Résultat de la garde sur le candidat |
| C-17 | Site public `apps/landing`, image `rmm-landing` | Site de l'éditeur, pas le produit | C | Rien dans la pile livrée ; ses formulaires appellent les routes de V-14 | Absent du Compose et du registre public (`docs/exploitation/release.md:67-75`), par lecture | Contrôle du paquet candidat |

## 2. Options et variantes

### 2.1 Options exclues

| ID | Option | Origine | Interrupteur et défaut | Ce qui reste exposé une fois coupée | Preuve existante | Preuve qui manque |
| --- | --- | --- | --- | --- | --- | --- |
| V-01 | Serveur MCP et serveur d'autorisation OAuth des clients MCP | H, 25/12 (« sans IA ») | `RMM_MCP_RESOURCE`, absente | `/mcp` non monté, OAuth et découverte en 404. **Restent** les routes `/api/console/mcp-*` (session exigée), les écrans, le greffon OAuth et ses tables | TEST-26 : `tests/integration/console-securite.spec.ts:126-172`, `crates/server/src/config.rs:997`. Exemptions de liste d'IP retirées : `deploy/compose/caddy/test-proxy.sh:274-291` | Retrait des routes restantes, sort des accès déjà accordés (E-03, E-04, E-13) |
| V-02 | Actions IA soumises à validation | H, 25/12 | Réglage par organisation, coupé (migration `0016`) | Routes `/api/v1/ai-access` et `/api/v1/ai-actions*` montées (jeton et rôle exigés), écrans affichés | Refus à chaque appel d'outil quand le réglage est coupé : `crates/server-api/tests/mcp.rs`, présent | 404 sur ces routes dans le profil (E-03) |
| V-03 | Dépannage visuel par une IA | H, 25/12 | Réglage par organisation, coupé (migration `0016`) | Décodeur vidéo OpenH264 lié au binaire serveur (`crates/server-relay/Cargo.toml:21`), même option coupée | **Aucune** pour le décodeur | Position du laboratoire (Q-08) |
| V-04 | Facturation Stripe | D (voir § 6) | `RMM_HOSTING_MODE=hosted` et trois variables ; ignorée en auto-hébergement | Routes en 404. `/api/auth/stripe/webhook` reste **exemptée de la liste d'IP** (`Caddyfile:89`, `00.ip-filter.ts:47`) | TEST-27 : `tests/integration/billing.spec.ts:735`, `crates/server-api/tests/usage_facturable.rs:21` | Retrait de l'exemption (E-06) |
| V-05 | Feedback Hub | D (voir § 6) | Variables `RMM_FEEDBACK_*`, vides | Rien côté serveur. Si elles sont posées, la console charge un script tiers | TEST-27 : `apps/console/tests/unit/feedback.spec.ts:15` | Refus de démarrer si la variable est posée (E-07, #53) |
| V-06 | Page publique et liens de téléchargement Android | H, 24/12 (DM-1) | Réglage par organisation, coupé (migration `0021`) | `/d/…`, `/api/v1/download-pages/…` montées, **sans compte et exemptées de la liste d'IP** ; 404 si la page est coupée | `crates/server-api/tests/pages_telechargement.rs:243-263`, présent | Retrait des routes et des exemptions (E-08, E-09) |
| V-12 | Surcharge Compose locale et données de démonstration | C | Fichier à part, « JAMAIS en production » | Publie 8443 si on l'emploie | Refus N11 du contrôle de profil : `deploy/tests/run.sh:433-477`, présent. Graine refusée en production (`apps/console/server/scripts/seed.ts:85-87`), par lecture | Contrôle du paquet candidat |
| V-14 | Formulaires du site public (Brevo, ALTCHA) | H, 24/12 (DM-2) | `BREVO_API_KEY`, absente | `/api/public/lead` et `/api/public/altcha-challenge` montées, **sans compte et exemptées de la liste d'IP** ; 503 | TEST-27 : `apps/console/tests/unit/lead.spec.ts:113` | Retrait des routes et des exemptions (E-12) |
| V-15 | Onboarding d'une structure, signature Openapi, registres d'entreprises | H, 24/12 (DM-2) | `RMM_ESIGN_OPENAPI_ENABLED`, absente et non transmise par le Compose | Routes de session en 404, sauf l'état ; `/api/public/esign/openapi` montée sans compte, 404 | `apps/console/tests/integration/onboarding.spec.ts:365,382`, présent | Retrait des routes |
| V-16 | Mode hébergé par l'éditeur | H, 25/12 (« en auto-hébergement ») | `RMM_HOSTING_MODE`, `self-hosted` | Le code reste dans les images ; une variable suffit à le réactiver | Refus N8 du contrôle de profil : `deploy/tests/run.sh:426`, présent | Refus de démarrer dans le profil |
| V-18 | Mise à jour automatique de l'agent | H, 24/12 (DM-4, DS-06) | **Aucun** : active | Tout : routes de campagne, planificateur, ordre `UpdateAgent`, `/packages/agent/…` | **Aucune.** Un seul cas voisin : un agent qui n'annonce pas la capacité est écarté (`crates/server-core/tests/db_mises_a_jour.rs:848`) | Réglage de l'agent et retrait côté serveur (E-14) |

`deploy/install.sh check --profil cspn` signale déjà V-01, V-04, V-05, V-12, V-14, V-15 et V-16 quand leur variable est
posée ([guide 06](06-installation-securisee.md) § 8). C'est un **contrôle de configuration** : il ne ferme aucune route.

### 2.2 Options incluses

| ID | Option | Origine | Défaut et condition |
| --- | --- | --- | --- |
| V-08 | Fonctionnalités par organisation : bureau, terminal, scripts, fichiers, paquets, journaux ([ADR 0026](../../adr/0026-fonctionnalites-par-organisation.md)) | H, 25/12 | Actives. Coupées : routes montées, refus `403 feature_disabled` ; les commandes d'arrêt restent ouvertes (#57 close, suite dans #311) |
| V-10 | Enregistrement des sessions de terminal | C | Actif (migration `0017`) ; données sensibles en base |
| V-11 | Envoi de courriels par SMTP | C | Facultatif ; sans lui, invitations et réinitialisations ne partent pas |
| V-13 | Relais `/relay` et dépôt `/packages/` | C | Toujours montés sur l'écouteur des agents ; `/packages/agent/…` suit l'exclusion V-18 |
| V-17 | Inscription libre | H (DM-7, DM-11, DS-08) | **À développer** pour l'auto-hébergement. Aujourd'hui 404, et refusée au démarrage hors mode hébergé |
| V-19 | Téléchargement et publication de l'agent Windows depuis la console | H (DM-5, DM-8 à DM-10, DS-07) | Windows x86_64 seul ; distinction des versions certifiées : liste signée et mention développées, clés de l'éditeur **à créer**, écran d'installation **à développer** |

V-07, les autres agents, est traitée au § 1.2. V-09, les métriques, est traitée avec I-07 au § 3.1.

## 3. Interfaces

Les identifiants I-01 à I-22 sont ceux de la [cible](02-cible-de-securite.md) § 4.1, qui en tient les sources. La
révision 0.2 du présent document employait une autre numérotation, abandonnée.

### 3.1 Décision par interface

| ID | Interface | Décision | Raison | Origine | Part d'une fonction exclue qui y passe encore |
| --- | --- | --- | --- | --- | --- |
| I-01 | TCP 443, nom de la console | **Incluse** | Seule entrée des opérateurs, filtrée par `RMM_PROXY_ALLOWED_IPS` | H, 25/12 | Routes exemptées de V-04, V-06 et V-14 |
| I-02 | TCP 443, nom des agents, vers 8443 | **Incluse** | Seule entrée des agents ; TLS terminé par `rmm-server` | H, 25/12 | Agents d'autres systèmes |
| I-03 | TCP 80 | **Incluse** | Publiée par le Compose (`docker-compose.yml:359`) ; comportement implicite de Caddy à constater (RES-12) | C | — |
| I-04 | HTTP 8080, API opérateur et sondes | **Incluse, sauf `/mcp`** | 123 opérations déclarées (recompte du 30/12) ; réseau interne | H, 25/12 | V-02, V-06 et V-18 ; `/mcp` seulement si V-01 est activée |
| I-05 | HTTP 3000, console | **Incluse** | Jointe par Caddy | H, 25/12 | V-01, V-14, V-15 |
| I-06 | TLS 8443, `/agent`, `/relay`, `/packages/…` | **Incluse** | Canal de commande des postes | H, 25/12 | V-18, agents d'autres systèmes |
| I-07 | HTTP 9464, métriques | **Exclue de la configuration évaluée** | Coupée par le modèle du profil (`.env.cspn.example:52`), sans authentification. Le Compose l'active par défaut (`docker-compose.yml:167`) | C | Écouteur interne si l'exploitant la réactive. Aucune preuve archivée de sa fermeture |
| I-08 | PostgreSQL 5432 | **Ouverte** | Suit le statut de C-04 | H, 27/12 (DS-02) | Tables des options exclues |
| I-09 | SMTP sortant | **Incluse** côté console | Porte les liens d'invitation et de réinitialisation ; le relais est dans l'environnement | C | — |
| I-10 | Lecture des clés publiques de la console par le serveur | **Incluse** | Fonde l'authentification de l'API | C | — |
| I-11 | Sorties vers Stripe, Brevo, Openapi, registres, Feedback Hub | **Exclue** | Fonctions exclues | D (voir § 6) ; H, 24/12 (DM-2) pour Brevo, Openapi et registres | Aucun appel sans variable posée : preuves de V-04, V-05, V-14, V-15 |
| I-12, I-13 | CLI du serveur et de la console | **Incluses** | C-06 et C-07 | C | — |
| I-14 à I-18 | Interfaces locales du poste Windows : tubes nommés, assistants, dialogue de consentement, fichiers, processus de session | **Incluses** | Élévation locale possible (T-06) | H, 25/12 | — |
| I-19 | Port d'écoute de l'agent | **Sans objet** | L'agent n'en ouvre aucun | — | — |
| I-20 | Sauvegardes importées | **Incluse** | C-08 | C | — |
| I-21 | Paquets et versions d'agent importés | **Incluse**, agent Windows x86_64 seul | Code exécuté en `SYSTEM` | H (DM-8) | Formats `.deb`, `.rpm`, `.pkg` et APK encore acceptés |
| I-22 | Livraison : registre d'images, publication des agents | **Incluse** comme interface opérée par l'éditeur | E_CSPN_ST_15 ; H-05 | C | — |
| — | Sorties de l'agent : connexion vers I-02, Windows Update, winget | **Incluses** ; les services appelés sont dans l'environnement | Fonctions de correctifs et de paquets | C | — |

La dernière ligne manque à la liste de la cible : à y ajouter (#63). Les interfaces locales des agents Linux, macOS et
Android sont exclues avec C-10 à C-13.

### 3.2 Routes joignables sans compte

C'est la surface offerte avant toute authentification. Sources et contrôles : cible § 4.2 et 4.3.

| Routes | Décision | Liste d'IP de l'instance | État dans la configuration du profil |
| --- | --- | --- | --- |
| `/api/auth/*` : connexion, inscription sur invitation, réinitialisation, vérification, `/jwks` | **Incluses** | Appliquée | Servies |
| `/api/console/invitations/:id` | **Incluse** | Appliquée | Servie ; le lien vaut droit de lecture |
| Pages de la console, `/_nuxt/*`, `/fonts/*`, `/brand/*`, icônes | **Incluses** | Pages : appliquée. Fichiers statiques : **exemptés** | Servis |
| `/email/rmm-hub.png` | **Incluse** | **Exemptée** | Servie ; exemption à justifier |
| `/api/public/signup*`, `/inscription` | **Incluses**, à développer (V-17) | Appliquée | 404 ; la page s'affiche |
| `/api/v1/agent-downloads/{jeton}` | **Incluse** pour l'agent Windows, exclue pour l'APK | Exemptée pour les seuls jetons `rmm_apk_…` | Servie |
| `/agent`, `/relay`, `/packages/…` | **Incluses** | Sans objet : entrée des agents | Servies ; signature ou jeton exigé |
| `/healthz`, `/readyz` | **Incluses** | Sans objet : non routées par Caddy | Servies en interne |
| `/api/auth/oauth2/*`, `/.well-known/*`, `/mcp` | **Exclues** (V-01) | Appliquée quand le MCP est coupé | 404 ; `/mcp` non monté |
| `/api/auth/stripe/webhook` | **Exclue** (V-04) | **Exemptée** | 404 |
| `/api/public/lead`, `/api/public/altcha-challenge` | **Exclues** (V-14) | **Exemptées** | 503 |
| `/api/public/esign/openapi` | **Exclue** (V-15) | Appliquée | 404 |
| `/d/{id}`, `/api/v1/download-pages/{id}[/link]` | **Exclues** (V-06) | **Exemptées** | Page sans donnée ; 404 |

La liste des points d'accès de Better Auth et de ses greffons est figée par un test
(`apps/console/tests/integration/c3-console.spec.ts`) ; leur liste effective se relève sur l'artefact candidat (RES-05).

### 3.3 Ordres du serveur à l'agent

`crates/protocol/src/messages.rs:20-83`. Le protocole n'a aucun ordre de désinstallation, de redémarrage, d'effacement ni
de verrouillage.

| Ordres | Décision | Raison |
| --- | --- | --- |
| `Ping`, `InventoryRequest`, `RunCommand`, `CancelCommand`, `EventLogQuery`, `ListWindowsUpdates`, `InstallWindowsUpdates`, `StartFileTransfer`, `FilesRequest`, `OpenChannel`, `CloseChannel` | **Inclus** | Fonctions de l'agent Windows |
| `InstallPackage`, `CancelDeployment`, `PackageResultRecorded` | **Inclus** pour MSI, EXE et winget | Fonctions de l'agent Windows |
| `InstallPackage` en `.deb`, `.rpm`, `.pkg` ; messages de bureau propres à Android | **Exclus** avec C-10 à C-13 | Émis vers les seuls agents exclus ; le code reste dans le serveur |
| `UpdateAgent` | **Exclu** avec V-18 | Encore émis aujourd'hui |

## 4. Dépendances et services externes

### 4.1 Composants tiers exécutés

Tous sont **inclus** avec le composant qui les embarque, sauf Caddy, PostgreSQL et ce qu'ils embarquent : statut ouvert (§ 6). Inventaire complet : [document 19](19-inventaire-et-sbom.md).

| Domaine | Composant | Remarque pour le périmètre |
| --- | --- | --- |
| Cryptographie et TLS | rustls 0.23.46 et `ring` 0.17.14, seul fournisseur ; ed25519-dalek 3.0.0, sha2, scrypt 0.11.0, rcgen 0.13.2 | `ring` contient du C et de l'assembleur. Ni aws-lc, ni OpenSSL, ni native-tls dans `Cargo.lock` |
| Jetons | Vérificateur EdDSA écrit par l'éditeur (`crates/server-auth/src/verifier.rs`) ; `jose` côté console | À présenter dans le [dossier cryptographique](04-mecanismes-cryptographiques.md) |
| Authentification | better-auth 1.7.28 et ses greffons, dont OAuth et Stripe | Ces deux greffons restent dans l'image, options coupées |
| Vidéo | OpenH264 0.9.10, décodeur en C++ du serveur ; Media Foundation, encodeur du système Windows | OpenH264 ne sert qu'à V-03, exclue (Q-08) |
| Base | sqlx 0.8.6 ; `libsqlite3-sys`, `sqlx-mysql` et `quinn` présents dans `Cargo.lock` | Présence dans le binaire à lire au document 19 |
| Socles | Node 24.24.0, distroless Debian 13, PostgreSQL 17.12, Caddy 2.11.9 | Épinglés par empreinte |

La construction et la livraison (registres publics, SDK Microsoft, signature) relèvent des documents
[10](10-configuration-et-livraison.md) et [19](19-inventaire-et-sbom.md).

### 4.2 Services externes

| Service | Décision | Raison | Coupure |
| --- | --- | --- | --- |
| DNS et autorité de certification ACME | **Environnement** | Nécessaires aux deux noms publics ; opérés par des tiers | Aucune avec un domaine public |
| Relais SMTP | **Environnement** | Choisi par l'exploitant (H-04) | Variables vides |
| Windows Update, sources winget | **Environnement** | Appelés par l'agent par les services du système | Aucun interrupteur d'instance relevé |
| Registre d'images, plateforme de construction, service de signature Windows | **Environnement**, opéré par l'éditeur | Conditionnent l'origine du produit (I-22, H-05) | Sans objet |
| Stripe, Brevo, Openapi, registres d'entreprises, Feedback Hub | **Exclus** | Fonctions exclues | V-04, V-05, V-14, V-15 |
| Clients et services d'IA | **Exclus** | V-01 à V-03. Flux **entrant** seulement : aucun appel vers une API d'IA trouvé, par recherche de motifs | `RMM_MCP_RESOURCE` absente |
| Google Play | **Exclu** | C-13 | Sans objet |
| Télémétrie des bibliothèques | **Exclue** | Nuxt et Better Auth : coupée dans le code (`apps/console/nuxt.config.ts:29`, `server/lib/auth.ts:1023`) | Sans objet |

## 5. Constats de l'inventaire

| ID | Constat du 4 décembre 2026 | État au 27 décembre 2026 |
| --- | --- | --- |
| N-01 | Aucun en-tête HSTS ni CSP global | **Corrigé** (#23) : cinq en-têtes posés (`Caddyfile:52-59`). La CSP ne restreint pas l'origine des scripts (RES-11) |
| N-02 | Le produit porte plusieurs noms | **Tranché, fait dans le code** le 27 décembre 2026, à livrer : PALMI. Jusqu'à la 0.17.26, l'agent Windows s'annonce « Pulse RMM » et l'application Android « myIT Agent » (D-04) |
| N-03 | L'éditeur exploite aussi une instance, hors du profil proposé | **Tranché** : hors périmètre (D-05). La communication devra le dire |
| N-04 | Dépôt privé | **Dépassé** : dépôt public, constaté les 25 et 27 décembre 2026 (D-06) |
| N-05 | Sources contradictoires sur la signature macOS | **Levé** le 24 décembre 2026 ([10](10-configuration-et-livraison.md) § 2.3) ; agent hors périmètre |
| N-06 | Le `README` présentait le MCP « en lecture seule » | **Corrigé** (#76) |
| N-07 | OAuth servi alors que le MCP est coupé, sans test | **Corrigé dans le code** (#56), avec tests ; à éprouver sur l'artefact |
| N-08 | Méthodes GET et DELETE sur `/mcp` : comportement non déterminé | Ouvert, **hors périmètre** avec V-01 |
| N-09 | L'exemple Prometheus cite une image sans tag ni empreinte | Ouvert (`deploy/compose/prometheus/prometheus.example.yml:11`) ; hors de la configuration évaluée avec I-07 |
| N-10 | Catalogue de l'ANSSI fermé aux lectures automatisées | **Confirmé** le 27 décembre 2026 : filtre anti-robot, non contourné ([01](01-referentiel-et-livrables.md) § 2) |
| N-11 | — | Nouveau. Trois groupes de routes exclues restent joignables sans compte **et** hors liste d'IP : V-04, V-06 et V-14 (§ 3.2). Suivi : #65 |
| N-12 | — | Nouveau. Aucune preuve n'existe pour l'exclusion des autres agents ni pour celle de la mise à jour automatique (§ 1.2, V-18). Suivi : #65 |

## 6. Décisions de l'éditeur

D-01, D-03, D-05 et D-06 ont d'abord reçu un choix par délégation, consigné avec son origine sous chaque décision.
D-02 (mécanisme d'exclusion) est traité par [#65](https://github.com/pulsemyit/Palmi/issues/65).

**Réponses de l'humain**, citées d'après le pilote Sève :

| Carte | Date | Sujet | Réponse | Portée ici |
| --- | --- | --- | --- | --- |
| `c_og09br` | 24 décembre 2026 | « Confirmes-tu le périmètre de la cible, choisi en ton nom par l'agent local ? » | « Oui, tout » | D-01 et D-05. Pour DS-01 à DS-03, voir ci-dessous. Ne porte pas sur D-06 |
| `c_umrcl4` (#81) | 25 décembre 2026 | Périmètre à faire évaluer : console, serveur et agent Windows x86_64, en auto-hébergement, sans IA | « Oui, je confirme ce périmètre » | D-01, D-05, et D-03 par la mention « Windows x86_64 » |
| `c_o93nee` (#81) | 25 décembre 2026 | « Sous quel nom présenter le produit à l'ANSSI et aux laboratoires ? » | « PALMI » | D-04, en partie |
| `c_xtnpec` (#81) | 25 décembre 2026 | « Quelle société porte la demande CSPN ? » | « PULSE MYIT » | D-04, en partie |
| `c_dog3qv` | 27 décembre 2026 | Caddy et PostgreSQL dans le périmètre évalué | « Attendre l'avis du laboratoire pour Caddy et PostgreSQL » | DS-01 et DS-02, C-03, C-04 et I-08 |

Deux autres réponses du 25 décembre, sur le lieu des pièces confidentielles et sur le programme open source, sont dans la
[fiche administrative](12-dossier-administratif.md) § 11 (ADM-11, ADM-12).

**Caddy et PostgreSQL : décision du 27 décembre 2026.** L'inclusion de Caddy et de PostgreSQL dans le périmètre évalué
reste **ouverte jusqu'à l'avis du laboratoire**. Cette réponse remplace, pour ces deux composants, le choix par délégation
du 17 décembre et toute lecture du « Oui, tout » du 24 décembre, y compris là où un document du dossier la cite encore. La
question, les faits et les deux lectures sont dans la [demande de cadrage](12-dossier-administratif.md) § 12.2.

**Ce que l'humain n'avait pas confirmé nommément avant cette date.** La réponse du 25 décembre ne cite ni Caddy, ni PostgreSQL, ni Stripe, ni
le Feedback Hub. Un relevé antérieur du pilote les rattachait au « Oui, tout » du 24 décembre, ce que reprennent la
[cible](02-cible-de-securite.md) (DS-01, DS-02) et le document 17 (DM-6). Son message du 27 décembre les présente comme des
choix par délégation, dont seul le périmètre a été confirmé ensuite. **Ce document retient la lecture prudente :
délégation**. Elle ne vaut plus que pour Stripe et le Feedback Hub, à confirmer nommément dans la décision écrite (§ 10).

Ces réponses ne sont ni une décision écrite de l'éditeur, ni un avis du CESTI ou du CCN. La décision écrite (auteur
habilité, date, motif) est à reporter dans le [suivi](15-suivi-evaluation.md), registre DEC-01.

### D-01 — Étendue du produit présenté au laboratoire

| Option | Contenu | Conséquences |
| --- | --- | --- |
| **A — Profil restreint** | C-01 à C-09 (agent Windows x86_64), C-15, C-16 ; V-01 à V-07 exclues avec preuve de fermeture | Évaluation la plus courte et un seul banc OS. Oblige à fermer réellement V-01, V-04 et V-06 (§2) avant de proposer le profil. Le certificat ne couvre ni l'IA, ni Linux, ni macOS, ni Android : la communication devra le dire |
| B — Profil restreint + MCP / IA | Option A, plus V-01 à V-03 | Exige un échange préalable avec le CCN (la FAQ ANSSI l'impose pour une intégration fonctionnelle d'IA) et la clôture de #49, #56, #57 et #66 avant dépôt. Allonge et renchérit l'évaluation ; valorise la fonction différenciante |
| C — Gamme multi-OS | Option A ou B, plus C-10 à C-13 | Note sur les gammes (NOTE-21) et, pour Android, NOTE-08 ; un banc par OS ; agents Linux et macOS non signés ou signés en interne seulement. Coût et durée les plus élevés |

**Recommandation : A**, en posant au CCN la question IA (Q-02) pour préparer une extension B ultérieure.
L'option A reste la seule compatible avec l'état actuel des écarts IA et de la signature des mises à jour.
(Recommandation du 4 décembre 2026 ; depuis la 0.17.25, l'état de la signature des mises à jour a changé, voir Q-06. La recommandation n'a pas été réexaminée.)

#### Choix retenu pour D-01 : option A

| Champ | Valeur |
| --- | --- |
| Choix | **Option A** — console, serveur et agent Windows x86_64 ; IA, Stripe, feedback et autres agents exclus, avec preuve de leur exclusion. Le choix du 17 décembre y comptait Caddy et PostgreSQL ; leur statut est ouvert depuis le 27 décembre 2026 |
| Origine, citée telle quelle | Réponse à la carte Sève `c_k7tvyl` (#62 D1, étendue du produit présentée au CESTI), « donnée par l'agent local du poste sur délégation de l'humain (« Pour RMM prends les décisions pour moi, tu fais au mieux, l'objectif est de simplifier la certification. ») ; l'app la marque « réponse de l'agent local, pas un accord humain » » |
| Transmise par | Pilote Sève du projet, message du 17 décembre 2026 |
| Confirmation | Console, serveur, agent Windows x86_64, auto-hébergement et absence d'IA : réponse de l'humain du 25 décembre 2026 (`c_umrcl4`). Caddy, PostgreSQL (ouverts), Stripe et Feedback Hub : voir en tête du § 6 |
| Portée | Choix de préparation. Ce n'est ni un avis du CESTI, ni une décision du CCN. La condition de clôture de #62 (décision écrite, revue par un mainteneur et un responsable sécurité) reste à remplir |

**Périmètre retenu et preuves d'exclusion.** Une ligne par élément : composants au § 1, options au § 2, interfaces au
§ 3, services externes au § 4.2. Les essais de fermeture relèvent de [#65](https://github.com/pulsemyit/Palmi/issues/65).

### D-02 — Manière de démontrer l'exclusion des options (décision d'architecture)

| Option | Principe | Conséquences |
| --- | --- | --- |
| **A — Interrupteurs d'instance qui démontent les routes** | Une seule image ; chaque option exclue est coupée par configuration et ses routes, exemptions de liste d'IP et écrans disparaissent (OAuth conditionné à `RMM_MCP_RESOURCE`, pages publiques Android et webhook Stripe conditionnés) ; état visible dans l'écran « Serveur » et journalisé | Un seul artefact à maintenir et à livrer. La configuration devient partie du profil évalué : il faut prouver qu'elle ne se réactive pas silencieusement (T-11) |
| B — Variante de construction « profil évalué » | Feature Cargo et build Nuxt qui n'embarquent pas le code des options | Preuve d'absence la plus forte. Deuxième jeu d'artefacts à construire, tester et maintenir ; le certificat ne couvre que cette variante |
| C — Filtrage par le proxy seul | Caddy bloque les chemins des options | Le plus simple, mais une seule couche, inopérante si l'exploitant change de proxy (cas de l'instance de l'éditeur, cf. N-03). Déconseillé |

**Choix retenu : A**, sous la forme d'un profil d'instance `RMM_PROFILE=cspn` : réponse de l'humain, 24 décembre 2026
(DM-1 du [document 17](17-inventaire-variantes-exclues.md) ; DS-04 de la cible). Le profil **n'est pas disponible** (socle seul développé). Passage à B
si le laboratoire l'exige (Q-01).

### D-03 — Plateformes de l'agent Windows

Retenir **x86_64 seul** (recommandé : un banc, une architecture) ou x86_64 et aarch64 (le même workflow
produit les deux binaires ; le banc aarch64 double les essais de l'agent). Dans les deux cas, éditions et
builds de Windows à figer.

**Choix retenu : Windows x86_64 seul.** Origine, citée telle quelle : réponse à la carte Sève `c_hiz7r9`
(#62 D3/D5), « donnée par l'agent local du poste sur délégation de l'humain (« Pour RMM prends les décisions
pour moi, tu fais au mieux, l'objectif est de simplifier la certification. ») ; l'app la marque « réponse de
l'agent local, pas un accord humain » », transmise par le pilote Sève le 17 décembre 2026. Conséquence : le
binaire aarch64 ne fait pas partie du paquet candidat ; son traitement reste à faire confirmer par le
laboratoire (Q-07). Les éditions et builds de Windows restent à figer. **Confirmation :** réponse de
l'humain du 25 décembre 2026 (`c_umrcl4`).

### D-04 — Nom commercial, version candidate et parties

**Réponses de l'humain, 25 décembre 2026** (en tête du § 6) : le nom présenté est **PALMI** et la société qui porte la demande est
**PULSE MYIT**. Une décision écrite reste à verser. L'écart relevé en N-02 est corrigé **dans le code** le 27 décembre
2026 : l'agent Windows s'annonce « PALMI » et « PALMI Agent » (`crates/agent-windows-host/src/versioninfo.rs`,
`crates/agent-windows/src/service/mod.rs`), l'application Android « PALMI Agent » (`android/res/values/strings.xml`).
Les agents publiés gardent les anciens noms jusqu'à la prochaine version, et le résultat reste à constater sur un poste
installé. Hors périmètre, les agents Linux et macOS suivent, **dans le code**, le 29 décembre 2026 (réponse de l'humain,
carte `c_woyymf`).

Restent à fournir par l'éditeur, sans valeur proposée ici : personne morale
conceptrice, titulaire du certificat, signataire et pouvoir, responsable produit, responsable sécurité,
référent technique, responsable de maintenance ([fiche administrative §1](12-dossier-administratif.md)).
La version candidate est un tag
postérieur aux corrections P0 ; 0.17.26 n'est qu'une base de lecture.

### D-05 — Mode d'exploitation présenté

Auto-hébergement seul (recommandé, cohérent avec la licence et avec la [cible](02-cible-de-securite.md)) ou
inclusion de l'offre hébergée par l'éditeur. Cette dernière ferait entrer l'infrastructure de l'éditeur
(Kubernetes, ingress, base managée, dépôt d'infrastructure absent de ce dépôt) et vraisemblablement NOTE-06.

**Choix retenu : auto-hébergement seul.** Origine, citée telle quelle : réponse à la carte Sève `c_hiz7r9`
(#62 D3/D5), « donnée par l'agent local du poste sur délégation de l'humain (« Pour RMM prends les décisions
pour moi, tu fais au mieux, l'objectif est de simplifier la certification. ») ; l'app la marque « réponse de
l'agent local, pas un accord humain » », transmise par le pilote Sève le 17 décembre 2026. Conséquence :
l'instance exploitée par l'éditeur (N-03) est hors du périmètre présenté et ne pourra pas se prévaloir de
l'évaluation ; la communication commerciale devra le dire. **Confirmation :** réponses de
l'humain des 24 et 25 décembre 2026 (`c_og09br`, `c_umrcl4`).

### D-06 — Accès du laboratoire au code

**Choix fait par délégation, non confirmé par l'humain : accès dédié au dépôt privé**, nominatif, temporaire, en lecture
seule, limité à la version à évaluer et sans secrets. **Aucun accès n'est créé.** Origine, citée telle quelle : réponse à la
carte Sève `c_x5ltg4` (#62 D-06), « donnée par l'agent local du poste sur délégation de l'humain (« Pour RMM prends les
décisions pour moi, tu fais au mieux, l'objectif est de simplifier la certification. ») ; l'app la marque « réponse de
l'agent local, pas un accord humain » », transmise par le pilote Sève le 17 décembre 2026.

**Ce choix suppose un dépôt privé, or le dépôt est public** : constaté le 25 décembre 2026 (#81), puis par un accès anonyme
le 27 décembre. Le laboratoire peut donc lire le code sans accès dédié. **Proposition, à valider dans la décision écrite :**
garder les mêmes règles (nominatif, temporaire, lecture seule) pour les seules pièces à diffusion restreinte, dans l'espace
documentaire de l'entreprise (ADM-11).

## 7. Applicabilité du référentiel

**Éditions courantes, dates, empreintes et textes manquants : [document 01](01-referentiel-et-livrables.md) § 2, qui fait
foi.** Ce tableau dit seulement si chaque texte s'applique. Vérification des éditions : 27 décembre 2026.

| Document | Version | Corroboration | Obtenu au 4 décembre 2026 | Applicabilité proposée |
| --- | --- | --- | --- | --- |
| Décret 2002-535 modifié | — | Annexe B du rapport 2026/23 | Non | Applicable (cadre) |
| ANSSI-CSPN-CER-P-01, procédure CSPN | 7.0 du 12 mai 2026 | Annexe B ; lien de la FAQ de l'ANSSI | Non | Applicable |
| ANSSI-CSPN-CER-P-02, critères d'évaluation | 5.0 du 12 juillet 2024 | Annexe B | Non (lien 404, N-10) | Applicable |
| ANSSI-CSPN-NOTE-01 | 4.0 du 12 juillet 2024 | Annexe B, sous l'intitulé « Méthodologie pour l'évaluation… ». CER-P-02 v5.0 l'intitule « Contenu et structure du RTE » | Non | Applicable au laboratoire |
| ANSSI-CSPN-NOTE-09, cible de sécurité | 1.0 | Catalogue (document 01) | Non | Applicable |
| ANSSI-CSPN-CER-F-01, formulaire de demande | 14.8 | Catalogue (document 01) | Non | Applicable ; version en vigueur à l'envoi |
| ANSSI-CC-CRY-P-01, analyses cryptographiques | 5.0 du 30 juin 2026 | Annexe B, 2026/23 et 2026/24 | Non | Applicable. Édition à confirmer par le laboratoire : 2026/26, signé le 16 décembre 2026, cite encore la v4.2 (Q-10) |
| Fournitures cryptographiques | 1.2 | Document 01 | Non (lien 404) | Applicable |
| ANSSI-PG-083, mécanismes cryptographiques | 3.00, mars 2026 | Annexe B | **Oui** — 1 365 473 octets, SHA-256 `1baf13e8ae81bd476f09aed12885587850429a6925a182b6b8d5c76b31b288ec` | Applicable |
| Guide de sélection d'algorithmes cryptographiques | 1.0 | Document 01 | **Oui** — 428 530 octets, SHA-256 `5b48eb227d57be08c7d0365b39e3168be7580222f8c0cf69e044fb9265950281` | Applicable en appui de PG-083 |
| ANSSI-CSPN-MAI-P-01 / MAI-F-01 | 1.1 / 4.0 | Document 01 | Non | Applicable après certification |
| ANSSI-CC-VUL-P-01, ANSSI-CC-NOTE-27 | 1.0 / 1.0 | Document 01 | Non | VUL-P-01 : applicable après certification, citée par des certificats CSPN de 2026 ([11](11-vulnerabilites-et-maintenance.md), § 8). NOTE-27 : à confirmer par le laboratoire |
| ANSSI-CC-NOTE-20 | 1.0 | Document 01 | Non | À confirmer par le laboratoire |
| ANSSI-CC-NOTE-21, gammes | 1.0 | Document 01 | Non | Non applicable avec D-01 = A (pas de gamme multi-OS) |
| ANSSI-CSPN-NOTE-06, cloud | 1.2 | Document 01 | Non | Non applicable avec D-05 = auto-hébergement seul ; à confirmer par le laboratoire |
| ANSSI-CSPN-NOTE-08, applications mobiles | 1.1 | Document 01 | Non | Non applicable avec D-01 = A (agent Android exclu) |
| ANSSI-CSPN-NOTE-07, contrôle d'accès **physique** | 2.2 du 28 octobre 2025 | Annexe B | Non | Non applicable proposé (le RBAC logiciel n'en relève pas) |
| ANSSI-CC-MAR-P-01, usage de la marque | 2.1 | Document 01 | Non | Applicable après décision |
| ANSSI-CSPN-CER-F-04, poursuite d'évaluation | 1.0 | Document 01 | Non | Conditionnel |
| Accord de reconnaissance mutuelle BSI/ANSSI (BSZ/CSPN) | 3.0, mai 2026 | Annexe B | Non | À examiner si une reconnaissance en Allemagne est visée (Q-09) |
| Guides transverses ANSSI (MFA et mots de passe, TLS, configuration GNU/Linux) | Non relevées | — | Non | Dispositions applicables à identifier avec le laboratoire |

Source de corroboration : rapport ANSSI-CSPN-2026/23, `https://messervices.cyber.gouv.fr/visas/ANSSI-CSPN-2026-23-rapport.pdf`,
855 376 octets, SHA-256 `2ef374d9e6f77a18a12c4b954b746785f2e4431e0b8a8180f8061cbd0f811a6b`. Les fichiers
obtenus ne sont pas versés dans le dépôt : leurs empreintes permettent de vérifier la copie archivée par le
responsable de la démarche.

**Reste à faire avant le gel :** compléter le registre du document 01 par une personne, dans un navigateur, puis faire
approuver cette liste par le laboratoire.

## 8. Questions à soumettre au laboratoire et au CCN

Elles complètent la [fiche administrative §6](12-dossier-administratif.md), sans la répéter.

| ID | Question | Lien |
| --- | --- | --- |
| Q-01 | Une exclusion par interrupteurs d'instance (D-02 A), testée et visible, est-elle recevable, ou faut-il une variante de construction sans le code des options (D-02 B) ? | § 1.2, § 2.1 |
| Q-02 | Pour le CCN : une intégration MCP limitée à la lecture, où aucune décision de sécurité ne repose sur un modèle, peut-elle entrer dans le périmètre ? Quelles conditions pour les actions approuvées par un humain ? | D-01 B |
| Q-03 | Les routes publiques communes à toutes les configurations (relais, dépôt de paquets, ressources statiques) doivent-elles être évaluées même si la fonction qui les utilise est exclue ? | §3.2, V-13 |
| Q-04 | Caddy, PostgreSQL, les images de base et le moteur de conteneurs font-ils partie du produit évalué ou de son environnement ? Quelles preuves pour chacun ? | C-03, C-04 |
| Q-05 | Quelles exigences d'en-têtes de sécurité HTTP (HSTS, CSP) le laboratoire attend-il pour une console web d'administration ? | N-01 |
| Q-06 | La vérification de l'auto-mise à jour par empreinte SHA-256 et certificat épinglé, sans signature de l'éditeur, peut-elle être revendiquée, ou la fonction doit-elle être retirée de la cible tant que #39 n'est pas résolu ? (question du 4 décembre 2026. Depuis la 0.17.25, l'agent vérifie aussi une signature Ed25519 détachée de l'éditeur, [ADR 0044](../../adr/0044-signature-detachee-des-mises-a-jour.md) ; pas d'anti-retour de version, pas encore essayé sur un vrai poste, et la cible ne la revendique pas) | FS-07 |
| Q-07 | Le binaire Windows aarch64, produit par la même chaîne, doit-il être évalué s'il n'est pas livré dans le paquet candidat ? | D-03 |
| Q-08 | Comment traiter un composant présent dans le binaire serveur mais réservé à une option exclue (décodeur OpenH264 du spectateur IA) ? | V-03 |
| Q-09 | La reconnaissance mutuelle BSI/ANSSI présente-t-elle un intérêt, et change-t-elle les fournitures attendues ? | §7 |
| Q-10 | Quelle édition des textes s'applique si une nouvelle version paraît pendant l'évaluation ? Pour CRY-P-01, la v5.0 ou la v4.2, que des certificats de fin 2026 citent toutes deux ? | §7 |

Aucune réponse n'est préremplie. Chaque réponse sera datée, attribuée et consignée dans le journal `CESTI-…`
du [suivi](15-suivi-evaluation.md).

## 9. Ce que ce document ne règle pas

- Il ne vaut ni décision écrite de l'éditeur, ni avis du laboratoire ou du CCN. Les lignes d'origine **C** sont des propositions.
- Il ne prouve aucune désactivation : les preuves relèvent de #65 (TEST-26 et TEST-27 du [plan](08-plan-evaluation-et-recette.md)).
- Il ne remplace ni l'inventaire des binaires construits (#74), ni la preuve de leur origine (#75).
- Il ne désigne aucune version candidate (#83). Le gel reste bloqué tant que les décisions du § 10 manquent.
- Restent **non déterminés** par lecture : effet de la coupure « paquets » sur un déploiement déjà planifié, réponse des
  points d'accès Better Auth sans configuration associée, routes implicites de Nuxt sur l'image construite.

## 10. Ce qui reste à une personne

Rien de cette liste ne peut être fait par la préparation documentaire. Aucun nom n'est proposé ici.

| N° | Action | Qui | Preuve attendue |
| --- | --- | --- | --- |
| 1 | Nommer les responsables produit, sécurité, technique et maintenance, un suppléant pour chacun, et le signataire | Direction de PULSE MYIT | Désignation datée, gardée hors du dépôt (ADM-01, ADM-11) |
| 2 | Signer la **décision écrite de périmètre**. Elle reprend les § 1 à 4 et confirme nommément Stripe, Feedback Hub, les lignes **C** et le sort de D-06. Caddy et PostgreSQL y restent ouverts tant que l'avis du laboratoire (n° 4) manque ; leur statut se décide ensuite | Personne habilitée | Décision datée, reportée en DEC-01 |
| 3 | Mener la **revue contradictoire** du périmètre et des preuves manquantes | Un mainteneur et un responsable sécurité, avec l'exploitation. Au moins un relecteur n'a pas contribué au dossier | Compte rendu daté, lié à un commit, avec les désaccords |
| 4 | Envoyer la demande d'avis de cadrage ([12](12-dossier-administratif.md) § 12), puis consigner les réponses | Personne autorisée par l'éditeur | Avis daté du laboratoire sur Q-01 et Q-03 à Q-10 |
| 5 | Interroger le CCN sur la recevabilité et sur l'exclusion de l'IA (Q-02, QA-01, QA-02) | La même | Réponse datée du CCN |
| 6 | Télécharger dans un navigateur les textes manquants et relever leurs empreintes ([01](01-referentiel-et-livrables.md) § 2.3) | Responsable de la démarche | Fichiers archivés, registre complété |
