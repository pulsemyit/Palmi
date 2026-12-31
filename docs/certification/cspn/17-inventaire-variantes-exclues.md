# Variantes exclues du profil certifié : inventaire, orientations et comportement attendu

| Métadonnée | Valeur |
| --- | --- |
| Référence | RMM-CSPN-VAR-001 |
| Révision / date | 0.12 — 29 décembre 2026 : lot 1 de l'ADR 0049 développé (DEV-02) (0.11, le même jour : conception renvoyée à l'ADR 0049 (acceptée), Q-L et Q-M tranchées, inscription libre accordée à l'ADR 0046 ; 0.10 : 27 décembre ; 0.3 à 0.9 : 24 décembre ; 0.2 : 22 décembre ; 0.1 : 7 décembre) |
| État | Inventaire statique. **Orientations et règles du profil confirmées par le commanditaire** (§2). Le profil `RMM_PROFILE=cspn` **n'est pas disponible** : seuls les premiers lots de l'ADR 0049 sont développés, et il refuse le démarrage ; aucune exclusion n'est démontrée |
| Base examinée | `main` au commit `f0cfde5877a70d1d25459b77264baa0983cd26bd`, version déclarée 0.17.26 (révisions 0.3 à 0.9 : `bfcb4995`, 0.17.20). Les numéros de ligne valent pour ce commit. L'inscription libre (§4.1, §5.5) est relue au commit `03c67087` |
| Suivi | [#65 — DOS-17](https://github.com/pulsemyit/Palmi/issues/65). Réutilise les correctifs de [#56](https://github.com/pulsemyit/Palmi/issues/56) (OAuth) et de [#57](https://github.com/pulsemyit/Palmi/issues/57) (faculté d'arrêt), tous deux clos |

## 1. Objet et limites

Ce document relève, pour chaque fonction écartée du profil certifié, **les interfaces réellement servies et la commande qui les active ou les coupe**. Il décrit ensuite le comportement attendu du profil, ce qu'il faut développer et les essais à mener.

« Exclu » signifie « hors de la configuration certifiée ». **Le produit reste inchangé hors de ce profil** : toutes ses fonctions et tous ses agents y restent disponibles.

Analyse statique du code ; aucun essai n'a été exécuté pour ce relevé. Le code interne de `@better-auth/oauth-provider` et `@better-auth/stripe` n'a pas été lu. Les tests cités existent dans le dépôt : leur existence n'est pas un résultat sur l'artefact candidat.

**Document public.** Une limite connue et non corrigée y est citée sans détail, avec la mention « détail en accès restreint ».

## 2. Orientations et décisions

**Provenance.** Réponses de l'agent local du poste, transmises par le pilote Sève le 17 décembre 2026. L'agent cite cette demande de l'humain : « Pour RMM prends les décisions pour moi, tu fais au mieux, l'objectif est de simplifier la certification. » Elles étaient enregistrées avec la mention « pas un accord humain ».

**Confirmation.** Le commanditaire a ensuite répondu sur des cartes Sève. Le pilote a transmis ces réponses le 24 décembre 2026, DM-11 et DM-12 le 27 décembre, et DM-14 le 29 décembre ; DM-13 est reprise de l'[ADR 0046](../../adr/0046-inscription-libre-en-auto-hebergement.md) ; elles sont citées ici d'après lui, le texte des cartes n'ayant pas été relu depuis cette session. Ce sont des décisions de l'éditeur, pas un avis du CESTI ou du CCN.

| Id | Sujet de la carte | Réponse du commanditaire | Portée retenue ici |
| --- | --- | --- | --- |
| DM-1 | Les quatre orientations du profil certifié | « Oui, je confirme les quatre » | OR-1 à OR-4 confirmées |
| DM-2 | Exclure aussi les fonctions de l'offre hébergée apparues depuis | « Oui, les exclure toutes » | Q-A : formulaires du site public, onboarding, signature Openapi, registres d'entreprises. L'inscription libre, arrivée ensuite sur `main`, n'est pas couverte : voir DM-7 |
| DM-3 | Activation et sortie du profil, les trois règles proposées | « Oui, les trois » | Q-B, Q-C et Q-D : jetons OAuth marqués invalides et non supprimés ; sessions des opérateurs toutes fermées à l'activation ; sortie libre et tracée |
| DM-4 | DS-06 (#63), mise à jour automatique de l'agent Windows | « A + B : ce réglage, et le serveur retire aussi les routes de mise à jour » | La partie serveur (B) entre dans ce profil ; la partie agent (A) relève de DS-06. La route de publication est gardée par une réponse plus récente (DM-8) |
| DM-5 | Carte `c_ebvj14` : « Sur une instance installée en mode certifié CSPN, garder le bouton qui télécharge l'agent Windows depuis la console ? » | « Oui, toutes les version mais avec un "par défaut" sur la dernière version publiée certifiée (et une différenciation des versions d'agents qui ont été certifiés de ceux qui ne l'ont pas été) » | Q-F tranchée sur le principe. Conséquences et questions : §5.4 et §10 |
| DM-6 | Carte `c_og09br` : « Confirmes-tu le périmètre de la cible, choisi en ton nom par l'agent local ? » | « Oui, tout » | D'après le relevé du pilote : D-01, option A (IA, MCP, Stripe et Feedback Hub exclus), D-05 (auto-hébergement seul) et DS-01 à DS-03 confirmés. D-06 reste choisi par délégation |
| DM-7 | Cartes `c_ygrpos` puis `c_gxv84u` : inscription libre. La seconde signalait la contradiction avec DM-6 | « Non, la garder dans le profil », puis « La garder : l'adapter à l'auto-hébergement, sans Stripe » | **Incluse, à développer** (§5.5). DM-6 reste entière : ni mode hébergé, ni Stripe |
| DM-8 | Carte `c_r9n28u` (Q-G) : ajout d'une version d'agent après l'activation | « Par l'accès actuel de publication, réservé à l'administrateur de l'instance » | `PUT /agent-releases` reste dans le profil (§5.4.2). La commande d'import sur l'hôte, que ce document recommandait, est écartée |
| DM-9 | Carte `c_hntq25` (Q-H) : déclaration d'une version certifiée | « L'éditeur, par une liste signée que le serveur vérifie » | Principe complété par DM-14 : clé, import et ancienneté de la liste (§5.4.3) |
| DM-10 | Carte `c_144os9` (Q-I) : poste avec un agent non certifié | « L'accepter, avec avertissement, trace et écart affiché » | Connexion acceptée et écart signalé (§5.4.4, §5.6). Ne dit rien de la portée de l'écart, qui reste posée au CESTI (Q-J) |
| DM-11 | Carte `c_uez5ke` (Q-K) : réseaux depuis lesquels l'inscription libre est joignable | « L'exploitant choisit pour toute l'instance : réseaux autorisés par défaut, ouverture possible avec avertissement » | Réglage d'instance, à développer (§5.5, §5.6). Ce que dit le dossier quand l'inscription est ouverte à tous les réseaux : DM-13 |
| DM-12 | Carte `c_umrcl4` : périmètre « console, serveur et agent Windows x86_64, en auto-hébergement, sans IA » | « Oui, je confirme ce périmètre » | D-03 confirmé : agent Windows x86_64 seul (§3) |
| DM-13 | Carte `c_eyiw05` (Q-M) : « En mode certifié, si l'exploitant ouvre la création de compte à tous les réseaux, que dit le dossier CSPN ? » | « Permis, mais signalé comme un écart au profil certifié » | Écart permis et signalé (§5.6), détaillé par l'[ADR 0046](../../adr/0046-inscription-libre-en-auto-hebergement.md), §12. La portée de l'écart reste posée au CESTI (Q-J) |
| DM-14 | Cartes `c_mb4pop`, `c_c5xqv1`, `c_vynyx3`, `c_gmtunu`, `c_2a67p9` : choix C1 à C5 de l'[ADR 0049](../../adr/0049-profil-d-instance-certifie.md) (§11) | « Une paire de clés réservée, hors ligne » ; « Par la console, avec le droit de publier » ; « Oui, refuser de démarrer » ; « Afficher sa date, avertir après 180 jours » ; « Oui, les deux » | Clé et import de la liste (§5.4.3) ; démarrage refusé sans préparation ou après un changement de révision ; liste ancienne datée et signalée ; rien de présélectionné sans version certifiée, retrait d'une version conservé |
| DM-15 | Carte `c_e7f1x7`, 30 décembre 2026 : que faire de l'envoi continu du journal d'audit vers un collecteur externe ? | « L'interdire dans le profil » | `RMM_AUDIT_EXPORT_ADDRESS` refuse le démarrage dans le profil. Les entrées en attente à la préparation sont signalées et gardées (ADR 0049, §11, C7 et C8) |

**Correspondance avec la [cible](02-cible-de-securite.md) (§6.2).** DM-1 à DM-3 : DS-04. DM-4 : DS-06. DM-5 et DM-8 à DM-10 : DS-07. DM-7, DM-11 et DM-13 : DS-08. DM-6 et DM-12 : confirmation du périmètre.

**Réponse voisine, donnée sur #68.** À la question « En mode certifié, une organisation peut-elle changer les durées de session ? », le commanditaire a répondu : « Oui, sans aucune limite (réglage par défaut CSPN et rcommandation + warning dans les réglages si ecart) ». Elle ne porte que sur ces durées. Elle éclaire le signalement des écarts (§5.6) ; elle ne change ni les fonctions exclues, ni le refus des autres agents.

Les quatre orientations confirmées :

| Id | Sujet | Orientation, citée telle quelle | Traduction dans ce document |
| --- | --- | --- | --- |
| OR-1 | Systèmes d'agents | « Windows seul ; les autres sont refusés dans le profil certifié, le produit reste inchangé » | §3 et §5.3 |
| OR-2 | Mécanisme | « B : profil d'instance explicite et versionné (RMM_PROFILE=cspn) » | §5 |
| OR-3 | Droits déjà accordés | « Invalider les droits, sessions et jetons incompatibles, y compris les connexions existantes, avant activation. Vérifier la coupure effective, sans suppression destructive ni intervention en production. » | §6 |
| OR-4 | Faculté d'arrêt | « Tâche séparée pour #57 » | §7 |

L'exclusion de l'IA, de Stripe, du Feedback Hub et des autres agents vient du choix D-01, option A, du [document 16](16-perimetre-et-applicabilite.md) (§6), retenu d'abord par délégation, puis confirmé par le commanditaire (DM-6).

**Attention aux lettres.** L'option « B » d'OR-2 est celle des options de #65 : A, une variable par variante ; **B, un profil d'instance** ; C, une exclusion à la construction. Dans la décision D-02 du document 16, elle correspond à l'option **A** (une seule image, interfaces démontées par configuration), et non à sa lettre B.

## 3. Interfaces incluses et exclues du profil

| Famille | Profil certifié | Origine |
| --- | --- | --- |
| Console, API opérateur `/api/v1`, relais, passerelle agents, dépôt de paquets, CLI d'administration, sauvegarde | Inclus | D-01, option A |
| `/api/auth/jwks` et `/api/auth/token` | Inclus : rmm-server en dépend pour toute l'API, même sans MCP | Constat (ADR 0002) |
| Agent Windows x86_64 | Inclus | OR-1 ; D-03, confirmé (DM-12) |
| Agents Linux, macOS et Android | **Exclus : connexion refusée** | OR-1 |
| Agent Windows aarch64 | **Exclu** | D-03, confirmé (DM-12) ; OR-1 dit seulement « Windows seul » |
| Serveur MCP, fournisseur OAuth, actions IA, dépannage visuel IA, écrans correspondants | **Exclus** | D-01, option A |
| Facturation Stripe et mode hébergé | **Exclus** | D-01 (option A) et D-05, confirmés (DM-6) |
| Feedback Hub | **Exclu** | D-01, option A |
| Page publique et liens de téléchargement de l'APK Android, enrôlement Android | **Exclus** | D-01 (option A), OR-1 |
| Inscription libre, adaptée à l'auto-hébergement et sans Stripe | **Incluse** : réseaux autorisés développés, ouverture à tous à développer (§5.5) | DM-7, DM-11, DM-13 |
| Formulaires du site public (Brevo, ALTCHA), onboarding d'une structure, signature Openapi, registres d'entreprises | **Exclus** | DM-2 |
| Mise à jour automatique de l'agent : campagnes, ordre de mise à jour et binaire servi à l'agent | **Exclue** | DM-4 (DS-03, DS-06) |
| Liste et téléchargement manuel de l'agent Windows depuis la console | Inclus, avec distinction des versions certifiées | DM-5, §5.4 |
| Publication d'une version d'agent, avant ou après l'activation, par l'administrateur de l'instance | Incluse, Windows x86_64 seul | DM-8, §5.4.2 |

## 4. État constaté du code

### 4.1 Commande d'activation réelle

| Variante | Ce qui l'active réellement | État quand elle est coupée |
| --- | --- | --- |
| Serveur MCP | `RMM_MCP_RESOURCE` (`crates/server/src/config.rs:188`) | `POST /mcp` non monté (`crates/server/src/lib.rs:118-119`) |
| Fournisseur OAuth et découverte | La même variable, lue par `mcpEnabled` (`apps/console/server/lib/config.ts:141`) | **404** sur `/oauth2/*`, `/admin/oauth2/*` et `/.well-known/*` (`apps/console/server/lib/auth.ts:453-455,1155` ; `apps/console/server/lib/mcp-handlers.ts`). Le greffon reste chargé (`auth.ts:1244`) |
| Accès IA par organisation | `rmm.org_ai_access`, coupé par défaut ; `PUT /api/v1/ai-access` | Réglage et routes encore présents (E-03) |
| Facturation Stripe | `RMM_HOSTING_MODE=hosted` et les trois variables Stripe (`config.ts:287-300`) | En `self-hosted` (défaut), aucune route, **même si les variables sont posées** ; elles sont ignorées et signalées au démarrage (`config.ts:277` ; `apps/console/server/utils/auth.ts:31-32`) |
| Feedback Hub | Les trois variables `RMM_FEEDBACK_*` (`docker-compose.yml:333-336` ; `apps/console/app/utils/feedback.ts`) | Aucun script chargé |
| Page publique Android | Réglage par organisation, coupé par défaut (`0021_pages_telechargement.up.sql:14`) | Routes montées, 404 |
| Agents d'autres systèmes | **Aucune commande** dans le produit actuel (E-11) | Sans objet |
| Formulaires du site public | `BREVO_API_KEY` (`apps/console/server/lib/lead.ts:65`) | Routes montées, 503 (`lead.ts:248`, `altcha.ts:139`) |
| Onboarding, signature, registres d'entreprises | `RMM_ESIGN_OPENAPI_ENABLED=true` et ses clés (`apps/console/server/lib/onboarding/config.ts:103-134`). Le Compose livré ne transmet pas ce drapeau à la console | 404 `ONBOARDING_DISABLED`, sauf l'état `GET /api/console/onboarding`, qui répond `enabled: false` |
| Inscription libre (ADR 0035 et 0046) | En auto-hébergement, un bouton de l'écran « Serveur », réservé à l'administrateur de l'instance. En mode hébergé, `RMM_SIGNUP_MODE=self-service`, refusé au démarrage hors `RMM_HOSTING_MODE=hosted` (`apps/console/server/lib/signup/config.ts:114`) | 404 sur `/api/public/signup*` et `/api/console/signup` ; page `/inscription` servie |
| Mise à jour automatique de l'agent | **Aucune commande** : campagne créée par un administrateur, suivie par le planificateur (`crates/server-tasks/src/campaigns.rs:93`) | Sans objet |
| Six fonctionnalités d'organisation (ADR 0026) | `PUT /api/v1/features`, actives par défaut | Refus `403 feature_disabled` ; aucune ne concerne l'IA, le MCP ou Android |

**Paramètre d'instance.** `RMM_HOSTING_MODE` (`self-hosted` ou `hosted`) est désormais lu par la console et par rmm-server, et une valeur inconnue empêche le démarrage. C'est un précédent utile pour `RMM_PROFILE`. Il ne porte que sur la facturation : aucun paramètre d'instance ne prime sur les réglages d'organisation de l'IA ou de la page Android.

### 4.2 Interfaces qui restent servies

Sauf mention « sans compte », ces routes gardent leurs contrôles habituels : session ou jeton, et rôle.

| Interface | Référence | État, variante coupée |
| --- | --- | --- |
| `GET /api/console/mcp-consent`, `GET /api/console/mcp-clients`, `DELETE /api/console/mcp-clients/:clientId` | `mcp-handlers.ts:121,162,176` | Montées, session requise |
| `GET/PUT /api/console/ai-action-mail` (courriel d'une demande d'agent IA à valider) | `apps/console/server/lib/ai-action-mail/setting.ts` | Montées, session requise ; réglage personnel désactivé par défaut. Dans le profil : routes en 404 et aucun envoi |
| `GET/PUT /api/v1/ai-access` | `crates/server-api/src/lib.rs:174` | Montées |
| `GET /api/v1/ai-actions`, `GET …/{id}`, `POST …/{id}/{approve,refuse,stop}` | `crates/server-api/src/lib.rs:180-184` | Montées |
| Écran « Agents IA », carte « Accès des agents IA », carte « Notifications par e-mail » du profil, menu et pages `/ai-actions`, page `/consent` | `SettingsShell.vue:22` ; `policies.vue:280` ; `AiActionMailCard.vue` ; `layouts/default.vue:45` | Affichés ; le compteur des actions interroge l'API chaque minute |
| `GET /api/v1/download-pages/{slug}`, `POST …/{slug}/link` | `crates/server-api/src/lib.rs:237-238` | Montées, sans compte ; 404 si la page est coupée |
| `POST /api/v1/agent-releases/{id}/download-links`, `POST /api/v1/agent-download-links/{id}/revoke`, `GET /api/v1/agent-downloads/{jeton}` | `crates/server-api/src/routes/agent_updates.rs:359,403,432` | Montées ; le téléchargement se fait par jeton, sans compte |
| Page `/d/<identifiant>` et enrôlement Android par QR | `apps/console/app/pages/d/[slug].vue` ; `EnrollmentCreateModal.vue:24` | Servis |
| `POST /api/public/lead`, `/api/public/altcha-challenge` | `apps/console/server/api/public/` | Montées, sans compte ; 503 |
| `GET/POST /api/public/signup`, `GET …/challenge`, `POST …/complete`, `GET/POST /api/console/signup`, page `/inscription` | `apps/console/server/lib/signup/handlers.ts:37-39` ; `apps/console/app/pages/inscription.vue` | Montées ; 404. Non exemptées de liste d'IP |
| `GET/PUT /api/v1/agent-releases`, `DELETE …/{id}`, `GET …/{id}/file`, `/api/v1/agent-update-campaigns*` ; écrans « Mises à jour des agents » | `crates/server-api/src/lib.rs:221-226,239-244` ; `apps/console/app/pages/agent-updates/` | Toujours montées et affichées |
| `POST /api/public/esign/openapi` | `apps/console/server/lib/onboarding/handlers.ts:286` | Montée, sans compte ; 404 |

### 4.3 Exemptions de liste d'IP

Elles existent dans Caddy (`deploy/compose/caddy/Caddyfile:87-95`) et dans la console (`apps/console/server/middleware/00.ip-filter.ts`).

| Exemption | Condition |
| --- | --- |
| Points OAuth, découverte, JWKS et `/mcp` | Seulement si `RMM_MCP_RESOURCE` est posée |
| `/api/auth/stripe/webhook` | **Toujours** |
| Page, API et liens de téléchargement Android ; fichiers statiques `/_nuxt`, `/fonts`, `/brand`, icônes | **Toujours** |
| `/api/public/lead`, `/api/public/altcha-challenge` | **Toujours** |
| `/email/rmm-hub.png` (image des courriels) | **Toujours** ; sans lien avec une variante, à justifier dans le profil |

### 4.4 Appels sortants

| Origine | Destination | Condition |
| --- | --- | --- |
| rmm-server | JWKS de la console, seul client HTTP trouvé (`crates/server-auth/src/jwks.rs:98`) | Toujours ; interne |
| Console | Stripe | Mode hébergé |
| Console | `api.brevo.com` (`lead.ts:171`) | `BREVO_API_KEY` ; formulaires, et case « nouvelles par e-mail » de l'inscription libre |
| Console | Openapi, registre français, VIES, Companies House (`onboarding/`) | Onboarding actif, puis drapeau ou clé propre à VIES et à Companies House |
| Navigateur de l'opérateur | Script et point de collecte du Feedback Hub | `RMM_FEEDBACK_*` ; voir [#53](https://github.com/pulsemyit/Palmi/issues/53) et RES-11 de la [cible](02-cible-de-securite.md) |

Le SMTP et la sonde TLS de la console appartiennent aux fonctions incluses.

### 4.5 Écarts

Les identifiants E-01 à E-10 de la révision 0.1 sont conservés.

| Id | Écart | État sur `f0cfde58` |
| --- | --- | --- |
| E-01 | MCP coupé, le serveur d'autorisation OAuth répondait | **Corrigé dans le code** ([#56](https://github.com/pulsemyit/Palmi/issues/56)) ; à éprouver sur l'artefact |
| E-02 | Découverte OAuth servie sans MCP | **Corrigé dans le code** ; un point reste ouvert quand le MCP est actif, donc hors profil, détail en accès restreint |
| E-03 | Routes `ai-access`, `ai-actions` et `/api/console/mcp-*` montées sans MCP | **Corrigé dans rmm-server** pour le profil (lot 2 de l'ADR 0049), sans effet tant que le profil n'est pas disponible ; ouvert pour `/api/console/mcp-*` |
| E-04 | Écrans IA affichés sans MCP | Ouvert |
| E-05 | Couper une fonctionnalité retirait la faculté d'arrêter | **Corrigé côté serveur** (#57) ; reste suivi dans #311 (§7) |
| E-06 | Exemption d'IP du webhook Stripe inconditionnelle | **Corrigé dans le code** pour le profil (DEV-07) ; sans effet tant que le profil n'est pas disponible |
| E-07 | Feedback configuré : la console charge un script tiers | Ouvert (#53) ; sans effet si les variables sont absentes, ce que le profil devra imposer |
| E-08 | Exemptions d'IP de la page Android inconditionnelles | **Corrigé dans le code** pour le profil (DEV-07) ; sans effet tant que le profil n'est pas disponible |
| E-09 | Aucune commande d'instance ne coupe les interfaces Android | **Corrigé dans rmm-server** pour le profil (lot 2), sans effet tant que le profil n'est pas disponible ; ouvert pour la console |
| E-10 | Poser une variable réactive une fonction au redémarrage | Réduit pour Stripe (mode d'exploitation) ; ouvert pour MCP, Feedback, Brevo et Openapi |
| E-11 | La passerelle admet les agents de tous les systèmes pris en charge | **Corrigé dans le code** pour le profil (DEV-05) ; sans effet tant que le profil n'est pas disponible |
| E-12 | Formulaires du site public montés même sans Brevo | Ouvert |
| E-13 | Les accès accordés avant la coupure ne sont pas invalidés d'office (§6) | **Corrigé dans le code** pour le profil (DEV-09) ; sans effet tant que le profil n'est pas disponible ; détail en accès restreint |
| E-14 | Aucun réglage ne coupe la mise à jour automatique. Retirer les seules routes laisserait le planificateur suivre une campagne déjà créée | **Corrigé dans rmm-server** pour le profil (lot 2), sans effet tant que le profil n'est pas disponible ; partie agent ouverte (#63) |
| E-15 | Le catalogue des versions d'agent ne dit pas si une version est certifiée. L'écran d'installation propose la plus récente (`latestFor`, `apps/console/app/utils/install-command.ts:330`) | Ouvert (DM-5). Depuis le lot 8, le catalogue du profil porte la mention ; l'écran d'installation reste à faire (lot 9) |
| E-16 | L'état d'un poste repose sur ce que son agent déclare ; le produit ne prouve pas quel binaire y tourne | Limite de conception, à écrire dans la cible |
| E-17 | Conditions d'usage de la route de publication des versions d'agent dans le profil (§5.4.2) | Ouvert (DM-8), à traiter dans l'ADR ; détail en accès restreint |

## 5. Comportement attendu du profil (OR-2)

Tout ce paragraphe est une **spécification à développer**. Sont présents dans le code : l'inscription depuis les réseaux autorisés (§5.5) et le socle du profil (DEV-02), c'est-à-dire sa définition (`crates/server-core/profiles/cspn.json`, révision 10), la lecture de `RMM_PROFILE` et le refus des variables interdites, ainsi que la fermeture des variantes exclues dans rmm-server (lot 2 : DEV-12, et DEV-03 et DEV-04 pour ce composant), le refus des agents hors profil par la passerelle (lot 3 : DEV-05), la fermeture des routes exclues de la console (lot 4 : DEV-06, et DEV-03 et DEV-04 pour ce composant), le retrait des exemptions de liste d'IP des variantes exclues (lot 5 : DEV-07), la préparation de l'instance, avec sa marque et sa trace (lot 7 : DEV-09 et DEV-10), et la liste signée des versions d'agent certifiées, sans les clés de l'éditeur (lot 8 : DEV-14). Le profil n'étant pas disponible, rien n'est encore fermé sur une instance ; jusqu'au dernier lot, `RMM_PROFILE=cspn` refuse le démarrage (« profil incomplet »). La conception est fixée par l'[ADR 0049](../../adr/0049-profil-d-instance-certifie.md), acceptée le 29 décembre 2026 (DM-14). Seules les conditions de publication (E-17) y restent ouvertes, en accès restreint.

### 5.1 Principes

1. **Explicite.** `RMM_PROFILE=cspn` sélectionne le profil. Variable absente ou vide : produit inchangé. Valeur inconnue : refus de démarrer, comme pour `RMM_HOSTING_MODE`.
2. **Versionné.** La liste des interfaces incluses et exclues est une définition unique du dépôt, avec un numéro de révision. La cible cite cette révision ; la modifier impose une analyse d'impact.
3. **Cohérent.** La console, rmm-server et Caddy appliquent la même révision. Une divergence se détecte et s'affiche ; elle ne reste pas silencieuse.
4. **Prioritaire.** Le profil prime sur les variables des variantes et sur les réglages d'organisation.
5. **Visible.** Profil et révision figurent au journal de démarrage et sur l'écran « Serveur ». Un changement de profil laisse une trace d'audit d'instance.

### 5.2 Règles par interface

| Objet | Comportement attendu avec `RMM_PROFILE=cspn` |
| --- | --- |
| Routes exclues (§3) | Non montées : 404, quel que soit le rôle ou le réglage d'organisation |
| Exemptions de liste d'IP des variantes exclues | Retirées de Caddy **et** de la console |
| Variables d'une variante exclue (`RMM_MCP_RESOURCE`, `RMM_FEEDBACK_*`, variables Stripe, `RMM_HOSTING_MODE=hosted` ; `BREVO_API_KEY`, `RMM_ESIGN_OPENAPI_ENABLED`) et envoi continu du journal d'audit (`RMM_AUDIT_EXPORT_ADDRESS`, DM-15). `RMM_SIGNUP_MODE` et `ALTCHA_HMAC_KEY` restent admis (§5.5) | Démarrage **refusé** ; le message cite le nom de la variable, jamais sa valeur |
| `org_ai_access`, page Android d'une organisation | Lus comme coupés ; valeurs conservées ; aucune route ne permet de les modifier |
| Écrans, menus et interrogations périodiques des variantes exclues | Absents |
| Appels sortants vers Stripe, Brevo, Openapi, registres, Feedback Hub | Aucun |
| Mise à jour automatique de l'agent (DM-4) | Routes de campagne en 404, ainsi que la route qui sert le binaire à l'agent (`/packages/agent/…`, `crates/server-tasks/src/download.rs:86`) ; planificateur de campagnes arrêté ; aucun ordre de mise à jour émis ; écrans de campagne absents. La publication d'une version n'en fait pas partie (DM-8) |
| Catalogue des versions d'agent (DM-5, DM-8) | Lecture, téléchargement manuel et publication par l'administrateur de l'instance conservés, Windows x86_64 seul ; règles du §5.4 |
| Fonctions incluses et commandes d'arrêt | Inchangées |

### 5.3 Refus des agents hors profil (OR-1)

- Le refus a lieu à la poignée de main, **à chaque connexion** : enrôlement et reconnexion d'un agent déjà connu.
- Il précède l'usage du jeton d'enrôlement : un agent refusé ne consomme pas un jeton destiné à un poste Windows.
- Il est audité, avec une limite contre la répétition, comme le refus d'une machine désactivée (`crates/server-gateway/src/handshake.rs:245-268`).
- Le protocole n'a pas de motif adapté (`RejectReason`, `crates/protocol/src/handshake.rs:97-108`). Il faut en ajouter un, ou réutiliser un motif existant sans bloquer les anciens agents.
- L'écran d'enrôlement ne propose que Windows. Le catalogue n'accepte et ne montre que des binaires Windows x86_64.
- **Limite à écrire dans la cible :** le système et l'architecture sont **déclarés par l'agent** (`AgentInfo`, `crates/protocol/src/handshake.rs:112-116`). Ce refus borne la configuration ; il n'authentifie pas le système d'un agent qui mentirait.

### 5.4 Versions d'agent (DM-5, DM-8 à DM-10)

Les questions posées ici le 24 décembre 2026 sont tranchées. Les points marqués « proposé » restent des propositions, à décider dans l'ADR.

#### 5.4.1 Conciliation avec DS-06

La décision A + B retire « les routes de mise à jour ». Le même catalogue sert pourtant deux usages : pousser une version vers un agent en place, et proposer un fichier à la personne qui installe un poste. DM-5 garde le second usage, et DM-8 garde la route qui l'alimente.

| Élément du code | Usage | Dans le profil |
| --- | --- | --- |
| `/agent-update-campaigns*`, planificateur, `/packages/agent/…` | Mise à jour poussée | Retirés (B) |
| Capacité d'auto-mise à jour de l'agent | Mise à jour poussée | Coupée dans l'agent (A) |
| `GET /agent-releases`, `GET /agent-releases/{id}/file` | Installation manuelle | Conservés (DM-5) |
| `PUT /agent-releases` | Alimente le catalogue | **Conservé** (DM-8) |
| `DELETE /agent-releases/{id}` | Retrait d'une version | **Conservé** (DM-14) : c'est le moyen de ne plus proposer une version défectueuse |

**Conséquence pour DS-06.** La partie B se réduit aux campagnes, au binaire servi à l'agent et au planificateur. Jusqu'ici, on pouvait aussi compter sur un catalogue vide : sans version publiée, une campagne n'a rien à servir. Ce n'est plus vrai. La coupure repose donc entièrement sur les deux barrières de DS-06, qui restent à développer.

Depuis la 0.17.25, l'agent n'accepte une mise à jour automatique que si elle porte une signature détachée de l'éditeur ([ADR 0044](../../adr/0044-signature-detachee-des-mises-a-jour.md)). Cette vérification dit d'où vient le binaire. Elle ne coupe pas la mise à jour et ne remplace aucune des deux barrières.

Publier ne pousse rien par soi-même : seul le planificateur de campagnes émet l'ordre `UpdateAgent` (`crates/server-tasks/src/campaigns.rs:167`). L'essai 27-g doit le prouver avec une version publiée après l'activation et plus récente que l'agent connecté.

« Toutes les versions » s'entend de toutes les versions Windows x86_64 présentes au catalogue et non retirées. Un agent dont la version de protocole n'est pas celle du serveur reste refusé (`crates/server-gateway/src/handshake.rs:140-146`).

#### 5.4.2 Publication après l'activation (DM-8)

**Ce qui protège `PUT /api/v1/agent-releases` aujourd'hui.**

| Protection | Constat |
| --- | --- |
| Réseau | Écouteur opérateur, jamais celui des agents ; liste d'IP de l'instance dans Caddy, sans exemption pour cette route ; liste d'IP de l'organisation, vérifiée par rmm-server (`crates/server-api/src/auth.rs`, `authenticate_token`) |
| Identité | Jeton d'API de 5 minutes. Une session ouverte sous l'identité d'un membre ne peut pas demander de jeton (`apps/console/server/lib/auth.ts:363`). Elle ne reçoit qu'un jeton sans organisation ni rôle, refusé, comme un compte à qui il manque un second facteur ou un mot de passe exigé (`auth.ts:1215-1227`) |
| Droit | Rôle global d'administrateur de l'instance, vérifié avant la lecture du fichier ; aucun rôle d'organisation ne suffit, propriétaire compris ; refus audité (`auth.rs:131-144` ; `crates/server-api/tests/roles.rs:621-628`) |
| Fichier | Version et nom contrôlés ; 4 Gio au plus par défaut (`RMM_PACKAGES_MAX_BYTES`) ; envoi abandonné après 60 s sans données ou 2 h au total ; fichier vide refusé (`crates/server-api/src/routes/agent_updates.rs:101-179` ; `state.rs:145-153`). Signature de mise à jour facultative : le serveur en contrôle la forme et la transmet, l'agent la vérifie (ADR 0044) |
| Intégrité | SHA-256 calculé par le serveur ; une version active ne se remplace pas, 409 (`crates/server-core/migrations/0014_installeurs_agent.up.sql:14-15`) |
| Trace | `agent_release.publish` : auteur, version, système, empreinte et taille |

**Ce que la route ajoute à la surface à évaluer.**

- Une écriture en flux, de grande taille, sur l'écouteur opérateur, avec ses propres délais (`crates/server/src/operator.rs:102`).
- Un fichier destiné à être installé avec des droits élevés : la route entre dans l'analyse de la menace T-05 de la cible. L'authenticité repose sur la signature d'éditeur, vérifiée à l'installation (H-12), puis sur la mention « certifiée », fondée sur l'empreinte, une fois celle-ci développée. La signature de l'ADR 0044 ne sert qu'à la mise à jour automatique, exclue du profil : elle ne couvre pas une installation manuelle.
- Deux clients à couvrir : l'écran « Mises à jour des agents » de la console et l'outil `publish-agents.mjs`, qui reçoit un jeton d'administrateur (`docs/exploitation/release.md:115`).

**Autre limite connue, détail en accès restreint (E-17).** L'ADR dira si la route demande des conditions supplémentaires dans le profil. Aucune n'est décidée : le commanditaire a retenu l'accès **actuel**.

Un téléchargement direct par le serveur depuis le site de l'éditeur reste écarté : il ajouterait un flux sortant au profil.

#### 5.4.3 Déclaration d'une version certifiée (DM-9)

**Décidé :** l'éditeur la déclare, par une liste signée que le serveur vérifie.

La certification est prononcée par l'ANSSI sur un produit et des versions précises. L'éditeur ne fait que la relater. Trois conséquences :

- une version d'agent n'est « certifiée » qu'avec la version du serveur citée par le même certificat ; la déclaration porte donc sur le couple ;
- la certification est connue **après** la construction du serveur : une liste figée dans l'image ne peut pas annoncer la sienne ;
- tant qu'aucun certificat n'existe, **aucune version n'est affichée comme certifiée**. Une version en évaluation ne l'est pas.

**Contenu et contrôle (proposé).** Chaque entrée porte la référence du certificat, la version du serveur, la version, le système, l'architecture et le SHA-256 de l'agent, puis un état (valide ou retiré). La liste porte un numéro croissant, pour refuser le retour à une liste plus ancienne. rmm-server la vérifie avec une clé publique de l'éditeur, puis compare le SHA-256 à celui qu'il a **calculé lui-même** à la publication. Liste absente ou invalide : aucune version n'est dite certifiée. Ni la signature Authenticode, ni celle de l'ADR 0044 ne répondent à la question : elles prouvent l'éditeur, pas la certification.

**Clé et import (Q-L, tranchée par DM-14).** Une paire de clés réservée à la liste, gardée hors ligne ; un import par la console, avec le droit de publier. Une liste ancienne garde ses mentions : sa date est affichée, avec un avertissement après 180 jours. L'[ADR 0049](../../adr/0049-profil-d-instance-certifie.md) (§7) fixe le détail. Le tableau garde les questions qu'il fallait traiter.

| Sujet | Question posée | Ce qui contraignait le choix |
| --- | --- | --- |
| Création de la clé | Algorithme, outil, lieu, personnes présentes, trace de l'opération | Mécanisme cryptographique nouveau, à décrire dans le [document 04](04-mecanismes-cryptographiques.md) (#64). La signature Windows passe par Azure (ADR 0032) et ne signe pas cette liste. L'ADR 0044 signe déjà les mises à jour d'agent en Ed25519, avec une clé courante et une clé de secours : la liste a sa propre paire (DM-14) |
| Garde | Support (matériel dédié, coffre, service), personnes autorisées à signer, copie de secours, signature manuelle ou dans la chaîne de livraison (l'ADR 0044 écrit ce qu'une clé présente dans la CI ne protège pas) | Aucun secret dans le code ni en argument de commande (S11). Une copie de secours se protège autant que l'original |
| Remplacement | Façon dont une instance apprend la nouvelle clé publique ; période où deux clés sont admises | Si la clé publique est livrée dans l'image, la changer impose une nouvelle version du serveur, donc un autre produit que celui évalué. À résoudre **avant** le gel, par exemple avec une seconde clé admise dès le départ |
| Perte | Reprise de l'activité de signature | Les listes déjà importées restent vérifiables. Aucune nouvelle version ne peut être dite certifiée, et aucun retrait annoncé, tant que la clé n'est pas remplacée |
| Compromission | Révocation de la clé et information des exploitants | Les mentions « certifiée » perdent leur valeur. La révocation est à prévoir dès la conception |
| Fraîcheur | Durée de validité d'une liste, comportement une fois dépassée | Une instance sans accès à Internet doit pouvoir être tenue à jour |
| Import de la liste | Voie d'entrée et droit exigé | **Interface nouvelle**, que DM-9 ne précise pas. Pas de téléchargement automatique : ce serait un flux sortant |

**Écran d'installation (DM-5).** Toutes les versions sont listées. La plus récente des versions certifiées est choisie par défaut, et chaque version porte la mention « certifiée » ou « non certifiée ». Sans version certifiée, rien n'est présélectionné (DM-14). « Non certifiée » ne veut pas dire dangereuse : une version plus récente peut corriger une faille de la version certifiée ; le texte affiché doit le dire.

#### 5.4.4 Poste avec un agent non certifié (DM-10)

**Décidé :** il est accepté, avec avertissement, trace et écart affiché. Cela vaut pour un agent Windows x86_64 ; les autres systèmes restent refusés (OR-1).

| Moment | Comportement attendu |
| --- | --- |
| Avant le téléchargement | Avertissement ; la personne confirme en connaissance de cause |
| Téléchargement | Trace existante (`agent_release.download`, `agent_updates.rs:317`), à compléter par l'état de certification |
| Première connexion du poste | Acceptée et tracée ; pas de nouvelle trace à chaque reconnexion |
| Ensuite | Poste marqué ; écart affiché sur l'écran « Serveur », avec le nombre de postes (§5.6) |

**Limite.** L'état du poste repose sur la version **annoncée** par l'agent (E-16). L'affichage doit le dire et ne pas présenter cette mention comme une preuve.

Le certificat ne couvre que les versions qu'il cite : un poste équipé d'un autre agent est hors de la configuration certifiée. La portée pour le reste de l'instance est à confirmer par le CESTI (Q-J).

#### 5.4.5 Effet sur la cible

La [cible](02-cible-de-securite.md) (révision 0.3) tient compte de ces réponses. Son hypothèse H-12 admet un agent venu du paquet remis ou du téléchargement de la console, après vérification de la signature et du SHA-256. Seul l'administrateur de l'instance publie, pour Windows x86_64, et aucune campagne n'est lancée sur l'instance évaluée. Ce qui reste à développer et à prouver est dans la réserve RES-17.

### 5.5 Inscription libre : incluse, première livraison faite (DM-7, DM-11, DM-13)

**État actuel (28 décembre 2026).** L'[ADR 0046](../../adr/0046-inscription-libre-en-auto-hebergement.md) fixe la conception. Sa première livraison est dans `main` (`31efc700`) : en auto-hébergement, un administrateur de l'instance ouvre l'inscription par un bouton, aux seuls réseaux autorisés, sans Stripe ni Brevo. L'ouverture à tous les réseaux relève de la seconde livraison, non développée. En cas de différence avec les contraintes ci-dessous, l'ADR 0046 prévaut.

**Développement.** Il se fait dans une **tâche séparée**. Ce document en fixe seulement les contraintes. Trois états sont à éprouver :

| État | Effet sur la conformité |
| --- | --- |
| Fermée (valeur par défaut) | Aucun |
| Ouverte aux seuls réseaux autorisés, valeur par défaut quand elle est ouverte (DM-11) | Aucun, une fois éprouvée |
| Ouverte à tous les réseaux par l'exploitant, après avertissement (DM-11) | Écart permis et signalé (DM-13) |

**Ce qui entre dans l'évaluation.**

| Élément | Accès |
| --- | --- |
| Page `/inscription` ; `GET/POST /api/public/signup`, `GET …/challenge`, `POST …/complete` | Sans compte ; soumis à la liste d'IP, sauf si l'exploitant l'ouvre à tous les réseaux (DM-11, à développer) |
| Page `/demarrage` ; `GET/POST /api/console/signup` | Session, hors usurpation d'identité |
| Défi ALTCHA de l'inscription, clé `ALTCHA_HMAC_KEY` | Calculé par la console, sans service tiers |
| Courriels d'inscription | SMTP de l'exploitant, déjà inclus |
| Tables `signupPending`, `signupLedger`, `legalAcceptance` | Adresses, empreintes de jetons, preuves d'accord avec adresse IP |
| Création par une personne inconnue d'un compte, puis d'une organisation dont elle est propriétaire | Menaces T-01, T-02 et T-08 de la cible, à revoir avec ce développement |

**Séparation avec les fonctions exclues.**

| Partage | Constat | Règle dans le profil |
| --- | --- | --- |
| Clé et registre ALTCHA, communs avec les formulaires du site | La clé seule n'ouvre pas les formulaires : sans `BREVO_API_KEY`, ils restent inactifs (`lead.ts:64-68`). Un défi porte son usage et ne sert pas pour l'autre | `ALTCHA_HMAC_KEY` admise ; `/api/public/lead` et `/api/public/altcha-challenge` retirés quand même |
| Liste Brevo « nouvelles par e-mail » | Proposée si Brevo et sa liste sont configurés (`apps/console/server/utils/auth.ts`, `subscribeNewsletter`) | Case absente et aucun appel, imposés par le profil et pas seulement par l'absence de clé |
| Ligne `rmm.organization_billing` à l'état `trial` | Écrite pour chaque organisation et comptée pour le plafond (`signup/service.ts`), alors que l'ADR 0035 l'exclut en auto-hébergement | Aucun état commercial ; le plafond d'organisations est conservé sans dépendre de la facturation |
| Onboarding, signature, registres d'entreprises | Aucun appel depuis le service d'inscription ; le pays vient d'une liste locale | Reste ainsi |

**Contraintes du profil sur la tâche séparée.**

1. L'inscription fonctionne avec `RMM_HOSTING_MODE=self-hosted`, sans variable Stripe. **Fait**, par le bouton : `RMM_SIGNUP_MODE` y reste à `invitation`. Dans le profil, `hosted` reste refusé.
2. Fermée par défaut. Un réglage manquant **suspend** l'inscription, sans empêcher le démarrage (ADR 0046, §1).
3. **Réseaux (DM-11).** Par défaut, l'inscription n'est joignable que depuis les réseaux de la liste d'IP de l'instance : c'est déjà le comportement actuel. L'exploitant peut l'ouvrir à tous les réseaux. Ce choix vaut pour toute l'instance, jamais pour une seule organisation, et un avertissement le précède. Trois points étaient à définir ; l'ADR 0046 (§3) les fixe pour la seconde livraison :
   - la forme du réglage et le texte de l'avertissement ;
   - l'exemption de liste d'IP, dans Caddy et dans la console. Proposé : les seuls chemins de l'inscription, sans la connexion, l'API ni les formulaires du site ;
   - la suite du parcours pour une personne hors des réseaux autorisés : son compte est créé, mais le reste de la console lui est fermé.
4. Dans le profil, aucun appel sortant autre que le SMTP : ni Brevo, ni Stripe, ni Openapi, ni registre. Hors du profil, la case Brevo peut rester proposée ; elle doit donc pouvoir se retirer séparément (DEV-06).
5. Les protections actuelles restent : adresse vérifiée avant tout compte, lien haché à usage unique, réponse identique que l'adresse soit connue ou non, contrôle d'origine, plafonds par adresse, par jour et par instance, plafond des courriels.
6. Un compte né de l'inscription suit le profil d'authentification de [#68](https://github.com/pulsemyit/Palmi/issues/68) : second facteur obligatoire pour tous les comptes, avant tout usage de ses droits.
7. Il n'obtient aucun droit sur l'instance ni sur une autre organisation, et une seule organisation par ce moyen. Le test C3 couvre ces organisations.
8. Aucune fonction exclue n'est proposée dans son parcours. L'agent proposé suit le §5.4.
9. Les textes à accepter doivent convenir à un exploitant auto-hébergé : des conditions de vente n'ont pas de sens sans vente. La liste actuelle est fixe (`cgu`, `cgv`, `privacy`, `dpa`, `apps/console/shared/signup.ts`). Le choix est à poser dans cette tâche.
10. La création du compte et celle de l'organisation restent tracées à l'audit.
11. `install.sh check --profil cspn` ne lit pas encore l'état du bouton. La règle N10 reste : `RMM_SIGNUP_MODE` vaut `invitation` en auto-hébergement (`deploy/install.sh:846`). Une règle N17, prévue par l'ADR 0046 (§12), donnera une alerte pour l'ouverture à tous les réseaux.
12. Aucune dépendance à `RMM_PROFILE`, dont le profil n'est pas disponible : l'adaptation vaut pour toute instance auto-hébergée.

**À l'entrée dans le profil (OR-3).** Les sessions nées de l'inscription se ferment comme les autres. Les comptes, organisations et preuves d'accord sont conservés.

### 5.6 Écarts aux valeurs par défaut

Le profil distingue ce qu'il **interdit** de ce qu'il **signale**. Un écart permis ne doit jamais passer inaperçu.

| Classe | Exemples | Comportement attendu |
| --- | --- | --- |
| Interdit | Fonctions exclues, mode hébergé, agents d'un autre système | Refus : 404, démarrage ou connexion refusés. Aucun avertissement ne le remplace |
| Permis, signalé | Durées de session d'une organisation (réponse sur #68) ; agent Windows non certifié (DM-10) ; inscription libre ouverte à tous les réseaux (DM-11, DM-13) | Valeur du profil par défaut, recommandation affichée, avertissement en cas d'écart |
| Permis, sans effet sur la conformité | Inscription libre fermée, ou ouverte aux seuls réseaux autorisés, une fois éprouvée dans ces deux états | Aucun signalement |

Seuls ces exemples sont prévus à ce jour. Tout autre réglage à ranger parmi les écarts permis demande une décision.

**Signalement attendu, à développer.**

| Endroit | Contenu |
| --- | --- |
| Écran du réglage | Valeur recommandée, valeur actuelle, et avertissement **avant** l'enregistrement d'un écart |
| Écran « Serveur » | Deux informations séparées : le profil actif et sa révision ; puis « valeurs du profil » ou « écarts : n », avec leur nature, le nombre de postes ou d'organisations et la date du premier |
| Audit | Création et fin de chaque écart : auteur, organisation, ancienne et nouvelle valeur. Un agent non certifié est tracé à sa première connexion, pas à chaque reconnexion |
| `install.sh check --profil cspn` | Verdict « alerte » pour un écart permis, « refus » pour un interdit, comme aujourd'hui pour N9 et N10. Le contrôle ne lit pas encore les réglages enregistrés en base : il faudra une source commune avec l'écran « Serveur » |

L'état se calcule à partir des valeurs réelles, et non d'un indicateur enregistré : revenir à la valeur par défaut efface l'écart, l'audit en garde la trace. Une organisation ne voit que ses propres écarts ; seule l'administration de l'instance voit l'ensemble.

**Mots à employer.** Le produit affiche « valeurs du profil certifié » ou « écarts ». Il n'affiche jamais « instance certifiée » : il ne contrôle ni l'hôte, ni l'exploitation, ni le binaire réellement exécuté sur un poste (E-16).

**Ce que la cible peut encore revendiquer.**

| Situation | Revendication possible |
| --- | --- |
| Aucun écart | Les fonctions de sécurité, dans la configuration évaluée et sous ses hypothèses |
| Durées de session modifiées | Rien sur les bornes de session de l'organisation concernée. La revendication porte sur la valeur par défaut et sur le signalement de l'écart, s'ils sont éprouvés |
| Agent non certifié | Rien pour ce poste, ni pour les propriétés qui dépendent de son agent. Les protections du serveur face à un agent quelconque (identité, cloisonnement) restent à revendiquer seulement si elles sont éprouvées sans supposer l'agent conforme |
| Inscription libre ouverte à tous les réseaux | Écart permis et signalé (DM-13). Rien sur le filtrage par adresse des chemins de l'inscription ; pour le reste, lecture prudente ci-dessous, en attendant Q-J |
| Fonction exclue rouverte ou sortie du profil | Rien : l'instance n'est plus dans la configuration évaluée |

L'instance dans son ensemble est présentée comme **hors de la configuration évaluée** dès le premier écart ; c'est une lecture prudente, proposée et non décidée. Elle vaut aussi pour l'inscription ouverte à tous les réseaux (DM-13). Une lecture limitée à l'organisation ou au poste concerné ne pourra être retenue qu'avec l'accord du CESTI. Un réglage libre « sans aucune limite » lui est à signaler : il peut demander que la valeur modifiée soit aussi évaluée, ou que l'écart figure parmi les usages exclus du guide.

## 6. Accès déjà accordés (OR-3)

**Règle.** Avant d'activer le profil, tout droit, session, jeton ou connexion incompatible est invalidé, puis la coupure est vérifiée. Aucune donnée métier n'est supprimée. L'opération se prépare et s'éprouve sur un banc : **ce chantier ne prévoit aucune intervention en production.**

| Accès existant | Invalidation attendue | Ce que le code offre aujourd'hui |
| --- | --- | --- |
| Jetons OAuth d'accès et de rafraîchissement, codes en attente | **Marqués invalides, lignes conservées** (DM-3) ; inutilisables même si le MCP est rallumé plus tard | Révocation par personne seulement, **par suppression de lignes** (`apps/console/server/lib/mcp-tokens.ts:73-102`) ; rien pour toute l'instance |
| Consentements et clients OAuth | Inopérants ; une nouvelle autorisation est exigée hors profil | Consentements supprimés client par client ; clients conservés |
| Jeton d'accès MCP déjà émis (300 s) | Refusé : `/mcp` n'est plus monté, et l'API refuse son type et son audience | Séparation décrite par l'ADR 0018. Durée plafonnée à 300 s à la vérification ; retirer la clé de signature puis envoyer `SIGHUP` refuse tous les jetons de l'instance ([ADR 0040](../../adr/0040-rotation-et-revocation-des-cles-de-jetons.md)) |
| Demandes d'action IA en attente | Closes, sans exécution possible | Expiration et refus individuels |
| Exécution déjà lancée par une action IA | À lister ; arrêt possible par l'opérateur | Annulation de l'exécution, au rôle |
| Session de dépannage visuel IA ouverte | Fermée | Registre en mémoire (`crates/server-api/src/ai_desktop.rs`) ; `close_org` par organisation |
| Agents Linux, macOS, Android et Windows aarch64 connectés | Connexion coupée, reconnexion refusée ; fiche de machine et historique conservés | Désactivation machine par machine |
| Liens APK en cours | Révoqués | Révocation lien par lien, conservée en base (`agent_updates.rs:403`, `revoked_at`) |
| Pages Android actives | Lues comme coupées ; réglage conservé | Réglage par organisation |
| Sessions des opérateurs dans la console | **Toutes fermées** : chaque personne se reconnecte une fois (DM-3) | Révocation par personne ; rien trouvé pour toute l'instance |
| Campagnes de mise à jour en cours ou en attente | Annulées avant l'activation ; historique conservé (DM-4) | Annulation campagne par campagne (`agent_updates.rs:584`) |

**Séquence attendue :**

1. recenser les accès incompatibles, sans rien modifier ;
2. les invalider, avec une trace d'audit et sans suppression de données métier ;
3. vérifier qu'il n'en reste aucun d'actif ;
4. démarrer avec `RMM_PROFILE=cspn` ;
5. rejouer d'anciens accès et constater leur refus.

**Sortie du profil (DM-3).** L'exploitant peut en sortir librement. La sortie est tracée, l'instance n'est alors plus dans la configuration certifiée, et les droits invalidés ne sont pas rétablis.

Un redémarrage coupe les connexions en cours, mais n'invalide pas ce qui est en base. Il ne remplace donc pas l'étape 2.

Une contrainte de conception en découle : les fonctions actuelles de révocation OAuth suppriment les lignes. Il faut donc un marquage que le serveur d'autorisation respecte : l'[ADR 0049](../../adr/0049-profil-d-instance-certifie.md) (§5) en propose un, sans colonne nouvelle. Les délais de révocation relèvent de [#67](https://github.com/pulsemyit/Palmi/issues/67) et de l'[ADR 0043](../../adr/0043-revocation-des-droits-en-cours.md), proposé. Un seul de ses points est développé : changer son mot de passe ferme les autres sessions du compte.

## 7. Faculté d'arrêt (OR-4)

L'orientation confie #57 à une tâche séparée. **Cette tâche est faite** : #57 est clos depuis le 7 décembre 2026 (commit `81d0b1b5`), et l'ADR 0026 porte la règle « couper empêche de lancer, jamais d'arrêter ». L'annulation d'une exécution ou d'un déploiement et l'arrêt d'une action IA se décident sur le rôle seul (`can_by_role`, `crates/server-core/src/scope.rs:323`). Rien n'est annulé d'office à la coupure.

Le reste est suivi par [#311](https://github.com/pulsemyit/Palmi/issues/311), encore ouverte. #65 n'ajoute aucun développement ici. Il doit seulement vérifier que le profil ne retire aucune commande d'arrêt d'une fonction incluse.

## 8. Développements à prévoir

Aucun n'est commencé, sauf DEV-18, dont la première livraison est faite. L'ADR précède le code. L'[ADR 0049](../../adr/0049-profil-d-instance-certifie.md) (§10) fixe l'ordre, en treize lots intégrables séparément.

| Id | Développement | Composants | Écarts traités |
| --- | --- | --- | --- |
| DEV-01 | ADR « profil d'instance » : définition, révision, cohérence entre composants, relation avec `RMM_HOSTING_MODE`, forme du marquage des jetons OAuth, versions d'agent (§5.4) : conditions de la publication (E-17), clé de signature et import de la liste (Q-L) ; décisions DM-1 à DM-14. **Fait** : [ADR 0049](../../adr/0049-profil-d-instance-certifie.md), acceptée ; seul C6 (E-17) reste ouvert, en accès restreint | `docs/adr/` | — |
| DEV-02 | Lecture de `RMM_PROFILE`, valeur inconnue refusée, variables incompatibles refusées au démarrage. **Fait** (lot 1), avec la définition du profil et le choix du fichier de Caddy ; `cspn` refusé tant que le profil est incomplet | Console, rmm-server, CLI, Caddy | E-07, E-10 |
| DEV-03 | Routes IA et `/api/console/mcp-*` non montées. **Fait** pour rmm-server (lot 2 de l'ADR 0049) et pour la console (lot 4) | rmm-server, console | E-03 |
| DEV-04 | Page publique, liens et enrôlement Android non montés ; catalogue limité à Windows x86_64. **Fait** pour rmm-server (lot 2), lecture et téléchargement, et pour la page publique de la console (lot 4) ; la publication relève de DEV-17 | rmm-server, console | E-09 |
| DEV-05 | Refus des autres systèmes et architectures à la poignée de main, audité. **Fait** (lot 3 de l'ADR 0049), sans changement du protocole | Passerelle | E-11 |
| DEV-06 | Formulaires publics, onboarding, signature et registres non montés, sans toucher à l'inscription libre ni à son défi ALTCHA. **Fait** (lot 4) | Console | E-12 |
| DEV-07 | Exemptions de liste d'IP conditionnelles. **Fait** (lot 5 de l'ADR 0049) : seules restent les deux images des courriels ; une divergence de profil avec Caddy s'inscrit au journal de l'instance. L'exemption de l'inscription ouverte à tous les réseaux vient de DEV-18 (DM-11) | Caddy, Compose, console | E-06, E-08, E-12 |
| DEV-08 | Écrans, menus et interrogations masqués ; l'écran « Mises à jour des agents » garde les versions et leur publication, sans les campagnes ; profil, révision et état de conformité affichés sur « Serveur » (FR/EN) | Console | E-04 |
| DEV-09 | Commande de préparation : recensement à blanc, invalidation sans suppression, fermeture de toutes les sessions, annulation des campagnes, contrôle final. **Fait** (lot 7) ; la commande refuse d'écrire tant que le profil est incomplet | CLI, rmm-server, console | E-13, E-14 |
| DEV-10 | Journal de démarrage et audit d'instance de l'entrée et de la sortie du profil. **Fait** (lot 7) | Console, rmm-server | E-10 |
| DEV-11 | Installation : variable dans le Compose, `.env.example` et le guide | `deploy/`, [06](06-installation-securisee.md) | — |
| DEV-12 | Partie serveur de DS-06 : routes de campagne et `/packages/agent/…` non montées, planificateur de campagnes arrêté ; `PUT /agent-releases` **reste montée** (DM-8). **Fait** (lot 2) | rmm-server | E-14 |
| DEV-13 | Tests automatisés des cas du §9, C3 et proxy compris | Tous | — |
| DEV-14 | Déclaration des versions certifiées : format, outil de signature de l'éditeur, vérification et import (DM-9) ; clé et import fixés par DM-14. **Fait** (lot 8), sauf les clés de l'éditeur, à créer ([procédure](../../exploitation/versions-certifiees.md)) | rmm-server, console, `tools/release/` | E-15 |
| DEV-15 | Choix de version à l'installation : liste, mention, choix par défaut, avertissement (FR/EN) | Console, API | E-15 |
| DEV-16 | Suivi des agents non certifiés : audit, marquage des postes, état de l'instance (DM-10) | Passerelle, rmm-server, console | E-15, E-16 |
| DEV-17 | Publication dans le profil (DM-8) : autre système ou architecture refusé ; conditions supplémentaires si l'ADR en retient (E-17) ; `publish-agents.mjs` limité à Windows x86_64 face à une instance dans le profil. Plus aucune commande d'import à écrire | rmm-server, `tools/release/` | E-17 |
| DEV-18 | Inscription libre en auto-hébergement, sans Stripe (§5.5) : réglage d'instance des réseaux et avertissement (DM-11), ADR 0035 et contrôle `install.sh` compris. **Réseaux autorisés : fait** ; ouverture à tous : à faire (ADR 0046) | **Tâche séparée** : console, `deploy/`, `docs/adr/` | — |
| DEV-19 | Signalement des écarts (§5.6) : calcul commun, avertissement dans les réglages, écran « Serveur », audit, `install.sh check`. Les durées de session elles-mêmes relèvent de #68, et l'ouverture de l'inscription de DEV-18 | rmm-server, console, `deploy/install.sh` | — |

DM-5 modifie DEV-01, DEV-04 (le catalogue reste, limité à Windows x86_64), DEV-08, DEV-12 et DEV-13, et ajoute DEV-14 à DEV-17. DM-8 réduit DEV-12 et DEV-17 ; DM-9 et DM-10 fixent DEV-14 et DEV-16. DM-11 précise DEV-18 et touche DEV-07 et DEV-19. DEV-02, DEV-03, DEV-05, DEV-06 et DEV-09 à DEV-11 ne changent pas de ce fait.

La partie agent de DS-06 (réglage qui n'annonce plus la capacité et refuse l'ordre) se développe dans l'agent Windows. Elle est décrite par la [cible](02-cible-de-securite.md) (#63) et n'est pas comptée ici ; les deux parties sont nécessaires pour revendiquer la coupure.

## 9. Essais à prévoir

Statut de tous les cas : **à écrire ou à exécuter**. P-a, P-c à P-f, 26-a (`/mcp` compris, par le lot 2), 26-d à 26-f, 27-a, 27-b, 27-c, 27-d à 27-f, 27-h, 27-j, IL-c et P-b (journal ; l'affichage relève du lot 6) ont des tests dans le dépôt, ainsi que 26-b, 26-c et 27-g pour rmm-server, et 27-l (hors écran d'installation), 27-m et 27-s avec des clés jetables (ADR 0049, « Test réel ») ; ils restent à jouer sur l'artefact. Ils détaillent TEST-26 et TEST-27 du [plan](08-plan-evaluation-et-recette.md) et se jouent sur l'artefact candidat, profil actif.

TEST-24 et TEST-25 (accès des agents IA) sont exclus du périmètre avec D-01, option A, et ne sont pas joués sur le candidat ([document 20](20-preuves-et-couverture.md), § 6). L'exclusion elle-même se prouve par TEST-26.

Les versions d'agent n'ajoutent aucun cas à TEST-26. DM-5 a ajouté 27-k à 27-o à TEST-27 ; DM-8 et DM-9 ajoutent 27-p à 27-s.

### 9.1 TEST-26 — MCP, OAuth et IA

| Cas | Action | Résultat attendu |
| --- | --- | --- |
| 26-a | Appeler `/mcp`, `/api/auth/oauth2/*`, `/admin/oauth2/*` et `/.well-known/*`, sans compte puis connecté | 404 ; aucun client créé |
| 26-b | Appeler `ai-access`, `ai-actions*` et `/api/console/mcp-*` avec chaque rôle | 404 pour tous |
| 26-c | Mettre `org_ai_access` à « actif » en base sur le banc | Aucun effet |
| 26-d | Démarrer avec `RMM_PROFILE=cspn` et `RMM_MCP_RESOURCE` | Démarrage refusé ; variable nommée |
| 26-e | Rejouer un jeton d'accès, un jeton de rafraîchissement et un consentement antérieurs | Refus ; refus maintenu après retour hors profil |
| 26-f | Activer le profil avec une session visuelle IA ouverte et une demande en attente | Session fermée, demande close, aucune exécution |
| 26-g | Parcourir la console avec chaque rôle | Aucun écran, menu ni appel IA |
| 26-h | Utiliser JWKS, jeton d'API, terminal, bureau, fichiers, et les commandes d'arrêt | Fonctionnent |

### 9.2 TEST-27 — Feedback, Stripe, Android, autres agents et services externes

| Cas | Action | Résultat attendu |
| --- | --- | --- |
| 27-a | Démarrer avec une variable Feedback, Stripe ou `RMM_HOSTING_MODE=hosted` | Démarrage refusé ; variable nommée |
| 27-b | Appeler le webhook Stripe et les routes de facturation, depuis une adresse admise puis non admise | 404, puis 403 |
| 27-c | Appeler la page, l'API et les liens Android, y compris un lien créé avant l'activation | 404 depuis une adresse admise, 403 sinon |
| 27-d | Enrôler puis reconnecter un agent Linux, macOS, Android et Windows aarch64 | Refus audité ; jeton d'enrôlement non consommé |
| 27-e | Activer le profil avec un tel agent connecté | Connexion coupée ; machine et historique conservés |
| 27-f | Enrôler et exploiter un agent Windows x86_64 | Fonctionne |
| 27-g | Créer ou lire une campagne, demander `/packages/agent/…`, laisser tourner le planificateur avec une campagne antérieure ; recommencer après avoir publié une version plus récente que l'agent connecté | 404 ; aucun ordre de mise à jour émis ; l'agent garde sa version |
| 27-h | Appeler les formulaires publics, l'onboarding et le callback de signature, y compris avec `ALTCHA_HMAC_KEY` posée pour l'inscription libre | 404 |
| 27-i | Capturer le trafic sortant du serveur et du navigateur pendant un parcours complet | Aucun flux vers un service exclu |
| 27-j | Comparer les exemptions effectives de Caddy et de la console à la définition du profil | Identiques ; aucune exemption d'une variante exclue ; celle de l'inscription, seulement si l'exploitant l'a ouverte à tous les réseaux |
| 27-k | Ouvrir l'écran d'installation avec des versions certifiées et non certifiées, la plus récente n'étant pas certifiée | Toutes listées et distinguées ; la dernière version certifiée est choisie par défaut |
| 27-l | Même écran sans liste, avec une liste altérée, mal signée, plus ancienne, ou un certificat retiré | Aucune version dite certifiée à tort ; liste refusée et refus tracé |
| 27-m | Publier un binaire au même numéro qu'une version certifiée, mais d'empreinte différente | « Non certifiée » |
| 27-n | Télécharger puis connecter un agent Windows x86_64 non certifié, et le reconnecter | Avertissement avant le téléchargement ; connexion acceptée ; une seule trace de connexion ; poste marqué et écart affiché (DM-10) |
| 27-o | Publier une version Windows x86_64 après l'activation, comme administrateur de l'instance, par l'écran puis par l'outil ; publier pour un autre système ou une autre architecture | Acceptée, tracée, « non certifiée » tant qu'aucune liste ne la cite ; autre système ou architecture refusé |
| 27-p | Publier avec chaque rôle d'organisation, propriétaire issu de l'inscription libre compris ; avec une session d'usurpation ; avec un compte sans son second facteur exigé ; depuis une adresse hors liste | Refus ; aucun fichier conservé |
| 27-q | Publier un fichier vide, trop gros, un envoi interrompu ou trop lent, un numéro déjà publié | 400, 413, 400, 409 ; aucune version créée ni fichier temporaire restant |
| 27-r | Éprouver les conditions de la publication (E-17 ; détail en accès restreint) | Attendu fixé en accès restreint (ADR 0049, §8) ; au minimum, un fichier absent de la liste n'est jamais dit « certifié » |
| 27-s | Présenter une liste signée par une clé remplacée, puis par une clé révoquée ; importer une liste sans le droit exigé | Selon l'ADR 0049 (§7) : clé remplacée mais non révoquée, liste acceptée ; clé révoquée, liste refusée ; import sans droit refusé et tracé |

### 9.3 Commun aux deux

| Cas | Action | Résultat attendu |
| --- | --- | --- |
| P-a | Démarrer avec une valeur inconnue de `RMM_PROFILE` | Démarrage refusé |
| P-b | Donner des profils différents à la console, au serveur et à Caddy | Divergence signalée |
| P-c | Démarrer sans `RMM_PROFILE` | Produit inchangé, autres agents compris |
| P-d | Passer dans le profil puis en sortir | Changements tracés ; droits invalidés non rétablis |
| P-e | Activer le profil avec des sessions d'opérateurs ouvertes | Toutes fermées ; reconnexion possible |
| P-f | Comparer la base avant et après la préparation | Aucune ligne métier ni aucun jeton OAuth supprimé ; accès marqués invalides |
| P-g | Modifier une durée de session dans une organisation, puis revenir à la valeur par défaut | Avertissement avant enregistrement ; écart affiché sur « Serveur » puis effacé ; deux entrées d'audit |
| P-h | Lancer `install.sh check --profil cspn` avec un écart permis, puis avec un interdit | « Alerte », puis « refus » ; même liste que l'écran « Serveur » |
| P-i | Consulter les écarts depuis une autre organisation | Seuls ses propres écarts sont visibles |
| P-j | Chercher « certifiée » dans la console, avec et sans écart | Jamais appliqué à l'instance |

### 9.4 Inscription libre (DM-7, DM-11)

Fonction incluse : ces cas ne relèvent pas de TEST-26 ni de TEST-27, sauf IL-c, IL-d et IL-e, qui en vérifient la frontière. Les autres complètent les essais cités.

| Cas | Action | Résultat attendu | Essai complété |
| --- | --- | --- | --- |
| IL-a | Profil actif, inscription fermée : appeler toutes les routes d'inscription | 404 ; aucun courriel | TEST-08 |
| IL-b | Profil actif, inscription ouverte aux réseaux autorisés, `self-hosted`, sans Stripe : parcours complet | Compte, organisation, preuve et audit créés ; aucun état commercial | TEST-01, TEST-28 |
| IL-c | Même configuration : appeler `/api/public/lead` et `/api/public/altcha-challenge`, puis présenter un défi d'un usage à l'autre | 404 ; défi refusé | TEST-27 |
| IL-d | Même configuration : capturer le trafic sortant pendant le parcours ; envoyer `newsletter: true` | SMTP seul ; case absente ; aucun appel à Brevo | TEST-27 |
| IL-e | Retirer un réglage exigé, inscription ouverte ; puis démarrer avec `RMM_SIGNUP_MODE=self-service`, puis avec `hosted` | Inscription suspendue, routes en 404, variable nommée à l'écran ; démarrage refusé dans les deux autres cas | TEST-27 |
| IL-f | Réglage par défaut : appeler pages et routes depuis une adresse hors liste, en-têtes forgés compris | 403 | TEST-15 |
| IL-g | Comparer réponse et délai pour une adresse connue et inconnue ; rejouer, altérer et laisser expirer un lien | Réponses identiques ; lien refusé | TEST-08 |
| IL-h | Atteindre chaque plafond, avec des demandes simultanées | Plafond exact ; refus tracé ; console disponible | TEST-32 |
| IL-i | Avec un compte neuf, viser l'instance (publication d'un agent comprise, 27-p) et une autre organisation par appels directs | Aucun accès | TEST-10, TEST-11 |
| IL-j | Utiliser un compte neuf avant d'avoir posé son second facteur | Aucun droit utilisable (dépend de #68) | TEST-08 |
| IL-k | Lancer `install.sh check --profil cspn` dans les trois états | Fermée, ou ouverte aux réseaux autorisés : aucun refus, clé ALTCHA absente signalée si elle est ouverte. Ouverte à tous les réseaux : alerte, sans refus (DM-13) | TEST-01 |
| IL-l | Fermer l'inscription alors que des liens circulent | Liens refusés ; comptes et organisations conservés | TEST-13 |
| IL-m | Ouvrir l'inscription à tous les réseaux, puis, depuis une adresse hors liste, appeler l'inscription, la connexion, l'API et les formulaires du site ; revenir au réglage par défaut | Avertissement avant l'ouverture ; seule l'inscription répond, avec ses plafonds inchangés ; tout le reste en 403 ; après le retour, 403 partout | TEST-15 |
| IL-n | Chercher à régler les réseaux de l'inscription depuis une organisation, avec chaque rôle | Impossible : le choix appartient à l'exploitant de l'instance | TEST-10 |

### 9.5 Tests existants réutilisables

Ils couvrent une partie du comportement **sans profil** et ne valent pas preuve du profil.

| Test | Ce qu'il vérifie |
| --- | --- |
| `apps/console/tests/integration/console-securite.spec.ts:126-172` | OAuth et découverte en 404, MCP coupé ; JWKS et jeton d'API conservés |
| `crates/server/src/config.rs`, `sans_ressource_le_serveur_mcp_n_est_pas_monte` | Sans ressource, la configuration ne monte pas le serveur MCP |
| `apps/console/tests/integration/billing.spec.ts:735-750` | Facturation et webhook en 404 sans configuration |
| `apps/console/tests/integration/signup.spec.ts` | Inscription fermée en 404, liens, accords, réponses identiques, plafonds, courriels ; en mode hébergé |
| `crates/server-api/tests/fonctionnalites.rs:256` | Arrêt possible, fonctionnalité coupée |
| `crates/server-api/tests/roles.rs:619-628` | Publication et retrait d'une version refusés à tout rôle d'organisation |
| `crates/server-api/tests/installeurs.rs` ; `crates/server/tests/agent_update_e2e.rs` | Publication par l'administrateur, téléchargement authentifié et audité ; à compléter par 27-o à 27-r |
| `deploy/compose/caddy/test-proxy.sh:274-291` | Exemptions MCP retirées ; il **attend** que le webhook Stripe et la page Android restent exemptés : à compléter par un cas « profil » |

## 10. Questions

| Id | Question | État |
| --- | --- | --- |
| Q-0 | Confirmer les orientations OR-1 à OR-4 | **Tranchée** : confirmées (DM-1) |
| Q-A | Exclure les fonctions de l'offre hébergée | **Tranchée** : toutes exclues (DM-2) |
| Q-B | Jetons et consentements OAuth : suppression ou marquage | **Tranchée** : marqués invalides (DM-3) |
| Q-C | Fermer toutes les sessions des opérateurs à l'activation | **Tranchée** : oui (DM-3) |
| Q-D | Sortie du profil | **Tranchée** : libre et tracée (DM-3) |
| Q-E | Le code des fonctions exclues peut-il rester dans les images ? | **Ouverte**, à poser au CESTI (Q-01 du [document 16](16-perimetre-et-applicabilite.md)) |
| Q-J | Un écart permis sort-il toute l'instance de la configuration évaluée, ou seulement l'organisation ou le poste ? | **Ouverte**, à poser au CESTI ; lecture prudente **proposée** d'ici là, non décidée : toute l'instance (§5.6) |
| Q-F | La console peut-elle encore proposer l'agent Windows ? | **Tranchée** : oui, toutes les versions, avec distinction (DM-5) |
| Q-G | Par quelle voie une version d'agent sortie après l'activation entre-t-elle au catalogue ? | **Tranchée** : la route de publication actuelle, réservée à l'administrateur de l'instance (DM-8) |
| Q-H | Qui déclare une version certifiée, et sous quelle forme ? | **Tranchée** : l'éditeur, par une liste signée que le serveur vérifie (DM-9) |
| Q-I | Que fait le produit quand un poste utilise un agent non certifié ? | **Tranchée** : il l'accepte, avec avertissement, trace et écart affiché (DM-10) |
| Q-K | Depuis quels réseaux l'inscription libre est-elle joignable dans le profil ? | **Tranchée** : l'exploitant choisit pour toute l'instance ; réseaux autorisés par défaut, ouverture possible avec avertissement (DM-11). Une première réponse (carte `c_d45qvz`), « Paramètrable par organisation », ne pouvait pas s'appliquer : l'organisation n'existe pas encore au moment de l'inscription |
| Q-L | Comment gérer la clé qui signe la liste des versions certifiées, et par où entre cette liste ? | **Tranchée** : paire de clés réservée, hors ligne ; import par la console, avec le droit de publier (DM-14) |
| Q-M | Quand l'exploitant ouvre l'inscription au-delà des réseaux autorisés, est-ce un réglage admis ou un écart au profil ? Que dit alors le dossier ? | **Tranchée** : permis, signalé comme un écart (DM-13) |
| — | L'inscription libre est-elle dans le profil ? | **Tranchée** : oui, adaptée à l'auto-hébergement (DM-7, §5.5) |

**Options de Q-E.** (a) Code présent mais inactif, prouvé par TEST-26 et TEST-27 : une seule image, c'est l'hypothèse d'OR-2. (b) Images construites sans ce code : surface plus faible, mais seconde chaîne de construction à maintenir et à évaluer. Proposition : (a), et (b) en repli si le CESTI refuse.

**Options écartées par le commanditaire.** Q-G : une commande d'import sur l'hôte, recommandée ici. Q-H : une liste incluse dans l'image du serveur, ou une case cochée par l'administrateur. Q-I : avertir seulement au téléchargement, ou refuser la connexion.

**Q-K, ce que la réponse combine.** Ce document proposait deux options : (a) les seuls réseaux de la liste d'IP ; (b) tous les réseaux, par une exemption propre à l'inscription. Le commanditaire retient (a) par défaut et laisse (b) au choix de l'exploitant. Avec (b), une surface publique de plus est à évaluer.

## 11. Condition de levée

L'exclusion ne pourra être revendiquée qu'une fois les développements intégrés, et TEST-26 et TEST-27 exécutés sur l'artefact candidat avec leurs preuves archivées. D'ici là, le champ `exclusion_is_implemented_and_verified` du [manifeste](13-manifeste-evaluation.json) reste à `false`.
