# ADR 0046 — Inscription libre en auto-hébergement, sans Stripe

- **Statut :** **proposée**. Choix n° 1 à 12 et écart au profil décidés (§ 13). Première livraison codée (réseaux
  autorisés, fermée au départ) ; seconde à venir
- **Date :** 27 décembre 2026
- **Tâche Sève :** `t_my5mdg0yjq53` ; suite de #63, en lien avec #65 et #68
- **Points du CDC :** N6 et N7 (§ 2.2), § 7.5 et C3 (cloisonnement), S8 (audit), S11 (secrets), S14 (liste d'IP)
- **Amende :** [ADR 0035](0035-saas-libre-service.md) § 7, pour l'auto-hébergement seulement. En mode hébergé,
  l'ADR 0035 reste entière.
- **ADR liées :** 0011 (journal de l'instance), 0026 (fonctionnalités par organisation), 0031 (rôles
  PostgreSQL), 0034 (conservation et fin de contrat)

Les numéros de ligne valent pour `main` au commit `b1fb57af`, **avant** la première livraison. Les noms propres à la
seconde livraison sont indicatifs.

## Contexte

### Décisions de l'humain

Transmises par le pilote Sève, citées telles quelles.

| Carte | Question | Réponse |
|---|---|---|
| `c_ygrpos` | Exclure aussi l'inscription libre du profil certifié ? | « Non, la garder dans le profil » |
| `c_gxv84u` | Contradiction signalée avec l'auto-hébergement seul et l'exclusion de Stripe | « La garder : l'adapter à l'auto-hébergement, sans Stripe » |
| `c_uez5ke` | Réseaux autorisés à créer un compte | « L'exploitant choisit pour toute l'instance : réseaux autorisés par défaut, ouverture possible avec avertissement » (remplace une première réponse, par organisation) |
| `c_eyiw05` | « En mode certifié, si l'exploitant ouvre la création de compte à tous les réseaux, que dit le dossier CSPN ? » | « Permis, mais signalé comme un écart au profil certifié » (§ 12) |
| `c_gekwuj` | « Au départ, l'inscription libre est-elle fermée ou ouverte ? » | « Fermée tant que l'exploitant ne l'ouvre pas » (§ 1) |
| `c_de5r3l` | « Qui peut l'ouvrir ? » | « L'administrateur de l'instance, par un bouton dans la console » (§ 1). Ce n'était pas l'option recommandée ici, qui passait par le fichier de réglages du serveur |
| `c_rcc2v3` | « Quelle limite pour les organisations créées ainsi ? » | « Un nombre maximal d'organisations, sans limite propre à chacune » (§ 4) |
| `c_354mn1` | « Si l'exploitant l'ouvre à tous les réseaux, qu'est-ce qui devient accessible de partout ? » | « Seulement la création de compte » (§ 3) |
| `c_dm2nxx` | « Quels textes faire accepter à la création du compte ? » | « Conditions d'utilisation et confidentialité ; contrat de sous-traitance facultatif » (§ 8) |
| `c_u80nax` | « Si l'inscription est ouverte à tous les réseaux, comment signaler l'écart au profil certifié ? » | « Contrôle d'installation et audit d'abord, écran « Serveur » plus tard » (§ 12) |
| `c_qo4n1j` | Où régler le nombre maximal d'organisations et les textes à accepter | « Dans le fichier de réglages du serveur » (§ 1) |
| `c_v6xop8` | À quelle étape la personne accepte les textes | « À la création de son organisation » (§ 8) |
| `c_i644d7` | Ce qu'il faut à l'administrateur de l'instance pour ouvrir l'inscription | « Une preuve d'identité récente et un second facteur actif » (§ 5) |
| `c_m575yx` | Nombre maximal d'organisations à conseiller dans le guide | « 8 au total » (§ 4) |
| `c_a443kt` | Ouvrir à tous les réseaux par le bouton seul ? | « Non : le serveur l'autorise d'abord, puis le bouton ouvre » (§ 3, voie R1) |
| `c_p0gijq` | Une instance sans liste de réseaux autorisés peut-elle ouvrir l'inscription à tous les réseaux ? | « Non, il faut d'abord poser une liste » (§ 3) |
| `c_ixzy96` | « Prévenir par courriel tous les administrateurs de l'instance à chaque ouverture de l'inscription ? » | « Oui, un courriel à tous à chaque ouverture » (§ 5) |
| `c_sbz8v1` | « Si le courriel aux administrateurs ne part pas, l'inscription s'ouvre-t-elle quand même ? » | « Oui, avec un échec bien visible » (§ 5) |
| `c_sjl9g8` | « Exiger que le second facteur de l'administrateur soit actif depuis 24 heures avant qu'il puisse ouvrir l'inscription ? » | « Oui, actif depuis 24 heures » (§ 5) |

Le reste vient de la conception : codé pour la première livraison, **proposé** pour la seconde.

### Ce qui bloquait avant la première livraison

| Sujet | État | Où |
|---|---|---|
| Démarrage | `self-service` hors mode hébergé arrête la console ; le mode hébergé exige Stripe | `apps/console/server/lib/signup/config.ts:86`, `server/lib/config.ts:290` |
| État commercial | Chaque organisation créée reçoit une ligne `rmm.organization_billing` à l'état `trial`, qui sert aussi à compter le plafond | `server/lib/signup/service.ts:162`, `:349`, `:398` |
| Ouverture | Lue dans l'environnement au démarrage, puis gardée en mémoire : l'ouvrir ou la fermer demande un redémarrage | `server/utils/auth.ts:88`, `:147` |
| Entretien | Il tourne dès que l'inscription est ouverte, et repose une ligne `trial` là où elle manque | `server/plugins/signup.ts:16`, `service.ts:421` |
| Brevo | L'abonnement aux nouvelles est branché dès que la clé et la liste Brevo existent | `server/utils/auth.ts:100` |
| Textes | Quatre documents fixes, conditions de vente comprises, à des chemins fixes | `apps/console/shared/signup.ts`, `shared/legal-links.ts` |
| Réseaux | `/inscription` et `/api/public/signup*` suivent la liste d'IP de l'instance ; vide, elle ne restreint rien | `deploy/compose/caddy/Caddyfile:87`, `server/middleware/00.ip-filter.ts:47` |
| Profil CSPN | Le contrôle refuse l'inscription ouverte (règle N10) | `deploy/install.sh:846`, `deploy/tests/run.sh:432` |

L'inscription elle-même n'appelle pas Stripe. La migration 0031 pose déjà la règle voulue : « Absence de ligne =
organisation hors facturation : c'est le cas de toute instance auto-hébergée ».

## Options

1. **Autoriser le mode hébergé sans Stripe.** Écartée : ce mode active le relevé d'usage
   (`crates/server-tasks/src/scheduler.rs`) et la route de facturation (`crates/server-api/src/routes/billing.rs`), et
   le profil certifié le refuse (N8).
2. **Écrire un second parcours d'inscription.** Écartée : deux codes à protéger et à prouver pour les mêmes risques
   (lien, plafonds, réponses identiques).
3. **Garder le parcours et en retirer le commerce en auto-hébergement (retenue).** Le mode d'exploitation décide de
   l'état commercial, de Brevo, des textes et du nom du plafond. Tout le reste est commun.

## Proposition

### 1. Ouverture et fermeture

**Décidé.** L'inscription est fermée tant que l'exploitant ne l'ouvre pas (`c_gekwuj`). C'est l'administrateur de
l'instance qui l'ouvre, par un bouton dans la console (`c_de5r3l`), avec une preuve d'identité récente et un second
facteur actif (`c_i644d7`). Les plafonds et les textes se règlent dans le fichier du serveur (`c_qo4n1j`) : un compte
administrateur ne peut ni les relever ni les changer depuis la console.

**Codé ainsi** (`server/lib/signup/state.ts`, `instance-setting.ts`).

- **Bouton.** Il est sur l'écran « Serveur », déjà réservé à l'administrateur de l'instance
  (`server/lib/instance-info.ts`). Avant d'ouvrir, une fenêtre dit qui pourra s'inscrire, depuis quels réseaux, avec
  quels plafonds et quels textes. Ouvrir ou fermer prend effet aussitôt, sans redémarrage.
- **État en base.** Une ligne dans la table `signupSetting` du schéma `auth` : ouverte ou fermée, réseaux, date, et
  relevé des réglages en vigueur (§ 7). L'auteur n'y est pas : il est au journal. Pas de ligne, ligne illisible ou
  valeur inconnue : fermée. Le schéma `auth` plutôt que `rmm`, parce que rmm-server n'y a aucun droit (ADR 0031) : même
  compromis, il ne pourrait pas ouvrir l'inscription. L'état est relu à chaque requête d'inscription.
- **Route** : `/api/console/instance/signup`, `GET` pour l'état et `POST { "open": true|false }`. Administrateur de
  l'instance seulement, même origine, dix demandes par minute et par compte ; 404 en mode hébergé.
- **`RMM_SIGNUP_MODE` reste propre au mode hébergé.** En auto-hébergement, `self-service` arrête toujours la console,
  avec un message qui renvoie au bouton. Une seule voie d'ouverture par mode. En mode hébergé, pas de bouton.
- **Préalables.** Tant qu'il en manque un, le bouton est inactif et l'écran nomme la variable, jamais sa valeur.

| Préalable | En auto-hébergement |
|---|---|
| `SMTP_HOST`, `SMTP_PORT` | exigés en production |
| `ALTCHA_HMAC_KEY` | exigée, 32 caractères au moins |
| `RMM_TRUSTED_PROXIES` | exigée en production ; la pile Compose la pose déjà (§ 5) |
| `RMM_CONSOLE_ALLOWED_CIDRS` | non vide et sans plage trop large, pour ouvrir aux réseaux autorisés (§ 3) |
| Plafonds : par adresse, par jour, nombre d'organisations (`RMM_SIGNUP_MAX_ORGS`, **nouveau**) | exigés, sans valeur par défaut (§ 4) |
| Textes à accepter (`RMM_SIGNUP_DOCUMENTS`, **nouveau**) | exigés (§ 8) |

- **Préalable perdu après l'ouverture** (réglage retiré ou devenu invalide) : l'inscription est **suspendue**, routes
  en 404, et l'écran dit pourquoi. La console démarre quand même : l'arrêter priverait l'administrateur de l'écran qui
  sert à fermer. C'est un écart avec le cas IL-e de la note 17, qui attend un démarrage refusé.
- Rien ne dépend de `RMM_PROFILE`, dont le profil n'est pas disponible (ADR 0049) : la règle vaut pour toute instance auto-hébergée.

### 2. Aucun état commercial, aucun appel à Brevo

- Aucune ligne `rmm.organization_billing` n'est écrite, et l'entretien ne tourne pas hors mode hébergé.
- L'organisation porte une origine **distincte** de `self_service` (`metadata.rmm.origin` :
  `open_signup`). Si l'instance passe un jour en mode hébergé, l'entretien ne la transforme pas en essai. Ce marqueur
  n'est pas modifiable par l'API (`server/lib/auth.ts:768-776`). L'accueil et l'écran de démarrage reconnaissent les
  deux origines.
- L'abonnement aux nouvelles n'est jamais branché, **même si Brevo est configuré** pour un autre usage : la case est
  absente et `newsletter: true` reste sans effet.
- Seul flux sortant du parcours : le SMTP de l'exploitant.

### 3. Réseaux autorisés à créer un compte

**Décidé.** Un choix pour toute l'instance, les réseaux autorisés par défaut, et une ouverture possible à tous, avec
avertissement (`c_uez5ke`). Ouverte à tous, l'inscription ne rend accessible de partout que la création de compte : le
reste de la console, connexion comprise, reste réservé aux réseaux autorisés, et la page d'inscription le dit à la
personne (`c_354mn1`).

#### Ce que le bouton change

La liste d'IP est appliquée deux fois : par Caddy, puis par la console. Caddy lit ses réglages **au démarrage**
(`deploy/compose/caddy/Caddyfile:14`) et ne lit pas la base. Un bouton de la console ne peut donc rien ouvrir dans
Caddy.

| Cas | Avant, avec le fichier | Avec le bouton |
|---|---|---|
| Liste des réseaux autorisés (`RMM_CONSOLE_ALLOWED_CIDRS`) | dans `.env` | **inchangée** : elle reste dans `.env`. Le bouton ouvre l'inscription à cette liste, sans la modifier |
| Liste vide, ou contenant une plage plus large que /8 en IPv4 ou /16 en IPv6 (seuils de la règle N2) | démarrage refusé | contrôle fait au clic, puis à chaque démarrage : « réseaux autorisés » n'est pas proposé, car il n'y a pas de restriction. La liste est vide dans `.env.example` : ce cas sera fréquent hors du profil. Il faut alors poser une liste, aussi pour ouvrir à tous les réseaux (`c_p0gijq`). Si la liste devient vide ou trop large après l'ouverture, l'inscription est suspendue |
| Tous les réseaux | `RMM_SIGNUP_NETWORKS=any`, lue par Caddy et par la console | **le bouton seul ne suffit pas** : voie R1 ci-dessous |

#### Ouvrir à tous les réseaux : le serveur l'autorise, puis le bouton ouvre

**Décidé** (`c_a443kt`) : « Non : le serveur l'autorise d'abord, puis le bouton ouvre ». C'est la voie R1, pour la
seconde livraison. R2 et R3 sont écartées ; elles restent ici pour mémoire.

| Voie | Fonctionnement | Conséquences |
|---|---|---|
| **R1. Le serveur autorise, le bouton ouvre** (retenue) | `RMM_SIGNUP_NETWORKS=any` dans `.env` permet le choix et lève le filtre de Caddy ; l'administrateur l'active ensuite. Sans la variable, le bouton n'offre que les réseaux autorisés | Deux gestes et un redémarrage, pour ce cas seulement. Un compte administrateur volé ne suffit pas pour ouvrir à tout Internet. Sans la variable, les deux filtres restent en place. Pour ce cas, l'administrateur n'est plus seul à décider : c'est une limite à la réponse `c_de5r3l` |
| R2. Le bouton seul, la console filtre | Caddy laisse toujours passer les chemins de l'inscription ; la console décide seule | Un clic suffit, y compris depuis un compte volé. Un filtre au lieu de deux sur ces chemins, sur **toutes** les instances, même fermées : leur Caddy change |
| R3. Le bouton seul, Caddy interroge la console | Pour ces chemins, Caddy demande à la console si l'inscription est ouverte à tous (`forward_auth`) | Un clic suffit, y compris depuis un compte volé. Caddy refuse encore quand l'inscription est fermée ou la console arrêtée, mais la décision ne dépend que de la console. Une pièce de plus à développer et à éprouver |

R1 ne concerne que l'ouverture à tous : l'ouverture aux réseaux autorisés se fait par le bouton seul.

#### Règles de l'ouverture à tous

- **Une liste d'abord** (`c_p0gijq`) : « Non, il faut d'abord poser une liste ». Sans liste de réseaux autorisés,
  l'instance ne peut pas ouvrir à tous les réseaux : toute la console, connexion comprise, y serait déjà ouverte à toute
  adresse, contre la décision `c_354mn1`. Même contrôle que pour la première livraison (§ 1) : liste vide ou trop
  large, bouton inactif ; liste perdue après l'ouverture, inscription suspendue.
- **Échec fermé.** La console n'exempte les chemins de l'inscription que si elle est ouverte à tous les réseaux.
  État illisible : aucune exemption.
- **Avertissement** : dans la fenêtre d'ouverture, avant de confirmer ; puis, tant que l'ouverture dure, sur l'écran
  « Serveur » et au journal de démarrage. L'ouverture est tracée à l'audit (§ 7).
- **Écartées** : un réglage par organisation (l'organisation n'existe pas encore au moment de l'inscription) ; une
  liste de réseaux propre à l'inscription (seconde liste à tenir, ajoutable plus tard) ; laisser la console modifier
  la configuration de Caddy (elle commanderait le filtre qui la protège).

#### Ce qui devient joignable de partout

Quatre chemins exacts, et eux seuls, échappent à la liste d'IP tant que l'inscription est ouverte à tous les réseaux :

| Chemin | Appels du parcours | Rôle |
|---|---|---|
| `/inscription` | `GET` | La page : saisie de l'adresse, puis choix du nom et du mot de passe |
| `/api/public/signup` | `GET`, `POST` | Lire ce que la page affiche ; demander le lien par courriel |
| `/api/public/signup/challenge` | `GET` | Obtenir le défi anti-robot ALTCHA |
| `/api/public/signup/complete` | `POST` | Vérifier le lien reçu et créer le compte |

**La vérification du courriel en fait partie, sans chemin de plus.** Le lien reçu mène à `/inscription#jeton=…`
(`shared/signup.ts:28`). Le jeton est dans la partie que le navigateur n'envoie pas au serveur ; la page le transmet
ensuite à `/api/public/signup/complete`, qui le vérifie et crée le compte (`service.ts:288`).

**Déjà joignables de partout aujourd'hui, sans changement.** La page a besoin des fichiers de l'interface, qui ne
portent aucune donnée : `/_nuxt/*`, `/fonts/*`, `/api/_nuxt_icon/*`, `/brand/*`, `/favicon.svg`, `/favicon.ico`,
`/apple-touch-icon.png` (`Caddyfile:91`, `server/lib/download-page-exemptions.ts:29-30`). Les autres exemptions
existantes (`Caddyfile:89-94`) ne servent pas à l'inscription et ne changent pas non plus.

**Tout le reste demeure filtré**, notamment :

- la connexion et le mot de passe oublié : `/login`, `/forgot-password`, `/reset-password`, et `/api/auth/*` sauf les
  exemptions existantes ;
- la **création de l'organisation** : `/demarrage` et `/api/console/signup`, comme tout `/api/console/*` ;
- l'API de rmm-server, `/api/v1/*`, sauf la page de téléchargement Android, déjà exemptée.

#### Ce que vit la personne hors des réseaux autorisés

Elle crée son compte, mais pas son organisation. Elle se connecte ensuite depuis un réseau autorisé, crée son
organisation et y accepte les textes : le code recueille les accords à cette étape (`service.ts:361`), pas à la
création du compte.

La page actuelle suppose que la personne peut se connecter aussitôt. Trois points sont donc à adapter :

| Aujourd'hui | Hors des réseaux autorisés | Proposé |
|---|---|---|
| La page et la garde de navigation lisent la session par `/api/auth/get-session` (`inscription.vue:27`, `auth.global.ts:16`) | Refusé, 403 | Ne pas l'appeler quand la connexion n'est pas possible depuis ce réseau, comme pour la page `/d/` (`auth.global.ts:14`) |
| Le compte créé, la page ouvre la session (`inscription.vue:119-121`) | Refusé, puis écran de connexion inutilisable | Un écran final dit que le compte est créé et où se connecter |
| La page et le courriel « Vous avez déjà un compte » mènent à `/login` (`service.ts:239`) | Page refusée depuis le courriel ; écran affiché mais inutilisable depuis la page | Remplacer le lien de la page par le message ; ajouter la phrase au courriel |

- **Message proposé, avant la saisie**, dès que l'inscription est ouverte à tous : « Vous pouvez créer votre compte
  d'ici. Pour vous connecter ensuite, vous devrez être sur un réseau autorisé par l'organisme qui gère ce service. »
- **Message proposé, compte créé** : « Votre compte est créé. Connectez-vous depuis un réseau autorisé pour créer votre
  organisation. » Les deux messages existent en français et en anglais, et ne citent aucune plage d'adresses.
- La console dit à la page si la connexion est possible depuis l'adresse du visiteur, avec la même liste et la même
  fonction que le filtre (`server/lib/ip-filter.ts:208`). Sur un réseau autorisé, le parcours ne change pas.
- **Limite à connaître** : un compte créé depuis un réseau non autorisé peut rester sans organisation. Le plafond
  d'organisations ne retient une demande qu'une heure ; ensuite, seuls les plafonds par adresse et par jour bornent
  le nombre de ces comptes.

### 4. Plafonds et limites

**Décidé** : un nombre maximal d'organisations, sans limite propre à chacune (`c_rcc2v3`) ; valeur conseillée dans le
guide, « 8 au total » (`c_m575yx`).

**Codé ainsi** (`server/lib/signup/service.ts`).

- **Plafond d'organisations** : `RMM_SIGNUP_MAX_ORGS` remplace le plafond des essais. Il compte les organisations
  existantes nées de l'inscription libre et les demandes de moins d'une heure, sous le verrou actuel
  (`service.ts:155-190`), sans lire la facturation. Une organisation résiliée compte jusqu'à sa suppression ; celles
  que crée l'administrateur ne comptent pas. L'abaisser sous le nombre atteint ne supprime rien : les nouvelles sont
  refusées.
- **Plafonds par adresse et par jour** : inchangés.
- **Dans l'organisation** : les quotas communs à toutes les organisations de l'instance s'appliquent, sans valeur
  particulière pour celles-ci.

#### Ce que ce choix laisse possible

- **Une seule organisation peut enrôler beaucoup de machines.** Aucun quota de machines n'existe, pour aucune
  organisation. Le plafond borne le nombre d'organisations, pas la taille du parc. Le produit est conçu pour tenir
  1 000 agents par instance (CDC, N4) : une organisation peut à elle seule en approcher.
- **Les quotas s'additionnent.** Chacun borne une organisation, pas leur somme :

| Ressource | Par organisation (défaut) | Pour l'instance | Effet du cumul |
|---|---|---|---|
| Sessions du relais (terminal, bureau, fichiers) | 32, `RMM_RELAY_MAX_SESSIONS_PER_ORG` | 256, fixe | 8 organisations à leur quota occupent tout le relais : une neuvième n'obtient plus aucune session (`503 relay_busy`) |
| Dépôt de paquets | 50 Gio, `RMM_PACKAGES_QUOTA_BYTES` | aucun quota commun : l'espace disque | 8 organisations à leur quota demandent 400 Gio |
| Téléchargements de paquets | 128, `RMM_PACKAGES_MAX_DOWNLOADS_PER_ORG` | 512 places | 4 organisations à leur quota prennent toutes les places ; l'agent réessaie |
| Installations en cours | 40, `RMM_DEPLOY_MAX_CONCURRENT_PER_ORG` | 50, `RMM_DEPLOY_MAX_CONCURRENT` | les suivantes attendent leur tour |

Valeurs : `crates/server/src/config.rs`, `crates/server-relay/src/config.rs:133-134`,
`docs/exploitation/serveur.md`.

#### Valeur du plafond

- **Dans le produit : aucune valeur par défaut**, comme pour les autres plafonds. La bonne valeur dépend du disque et
  des organisations déjà présentes, que le produit ne peut pas deviner.
- **Dans le guide : 8 organisations au total sur l'instance** (`c_m575yx`), celles de l'administrateur comprises. Soit `RMM_SIGNUP_MAX_ORGS=7` si l'instance n'a que son organisation interne. Si
  l'administrateur en crée d'autres, il baisse le plafond d'autant : le produit ne le fait pas à sa place.
- **Ce qui la justifie** : 256 sessions de relais divisées par 32 donnent 8. Jusque-là, aucune organisation ne peut
  être privée du relais par les autres, même si toutes sont à leur quota. C'est la ressource retenue parce que son
  refus touche un technicien au travail, alors que téléchargements et installations reprennent seuls. Il faut aussi
  400 Gio de disque pour les paquets, ou un quota plus bas.
- **C'est une valeur prudente**, tirée des quotas et non d'une mesure de charge. Pour accueillir plus d'organisations
  avec la même garantie, l'exploitant baisse les quotas : 16 sessions et 25 Gio par organisation en permettent 16, pour
  le même relais et le même disque. Ces quotas valent alors pour toutes les organisations de l'instance.

### 5. Protection contre les abus

- **Conservé tel quel** : adresse vérifiée avant tout compte, lien haché à usage unique valable 24 heures, réponse
  identique que l'adresse soit connue ou non, contrôle d'origine, défi ALTCHA calculé par la console et réservé à cet
  usage, débit par client, plafond des courriels, domaines refusés (`server/lib/signup/`).
- **Adresse réelle du client.** Caddy est le premier saut ; la console ne lit `X-Forwarded-For` que d'un proxy de
  confiance (`server/lib/ip-filter.ts`). Sans proxy déclaré, tous les clients partageraient l'adresse de Caddy, donc
  le même plafond : en production, le bouton reste alors inactif.
- **Autre proxy devant Caddy** : topologie déjà non couverte (`docs/exploitation/installation.md` § 11). Le guide de
  l'inscription le rappellera.
- **Défis ALTCHA et formulaires du site** : la clé seule n'ouvre pas les formulaires, qui exigent `BREVO_API_KEY`
  (`server/lib/lead.ts:64-68`).

#### Compte administrateur volé

**Risque qui vient avec le bouton.** L'ouverture dépend d'un compte administrateur de l'instance, et non d'un accès au
serveur. Les comptes créés pendant l'ouverture survivent à la fermeture.

**Ce qui le réduit.**

| Protection | Effet | Où | Pour le bouton |
|---|---|---|---|
| Liste d'IP de l'instance, si elle est posée | Des identifiants volés ne servent pas hors des réseaux autorisés, même si l'inscription est ouverte à tous : la connexion reste filtrée | `Caddyfile:87`, `server/middleware/00.ip-filter.ts` | s'applique d'elle-même |
| Second facteur (TOTP), s'il est actif sur le compte | Le mot de passe seul ne suffit pas ; au cinquième code faux, la session est fermée | `server/lib/auth.ts:312`, `:991` | s'applique d'elle-même |
| Gardes des écritures de `/api/console/**` | Refus sous l'identité d'un membre, pendant une session d'agent IA, ou si le compte a une exigence de sécurité en attente | `server/middleware/01` à `03` | s'appliquent d'elles-mêmes à une route nouvelle |
| Preuve d'identité de moins de 15 minutes | Une session volée ou un onglet resté ouvert ne suffit pas : code TOTP ou nouvelle connexion | `server/lib/auth.ts:318`, `:596-600`, `server/lib/member-admin.ts:124` | exigée pour ouvrir (`c_i644d7`) : même règle, même écran de confirmation |
| Contrôle d'origine | Un autre site ne peut pas déclencher le bouton | `server/lib/signup/handlers.ts` | exigé pour ouvrir et pour fermer |
| Journal de l'instance, en ajout seul (un déclencheur refuse les modifications) | L'ouverture, son auteur et son adresse sont tracés | `0009_audit_instance.up.sql` | branché (§ 7) |
| Changement de mot de passe, bannissement | Le mot de passe changé ferme les autres sessions du compte ; le bannissement coupe l'accès | `server/lib/auth.ts:814-816` ; ADR 0043 pour les délais | s'appliquent d'eux-mêmes |

La liste d'IP et le second facteur dépendent des réglages de l'instance. L'obligation du second facteur relève de #68.
Les plafonds limitent aussi les dégâts : ils sont dans le fichier du serveur, hors de portée de la console
(`c_qo4n1j`). Un compte créé n'obtient aucun droit sur l'instance ni sur une autre organisation (§ 6).

**Ajouté par la première livraison.**

- Un second facteur actif sur le compte **depuis au moins 24 heures**, exigé pour ouvrir (`c_i644d7`, `c_sjl9g8`) ; jamais
  pour fermer.
  - Le serveur l'applique (`server/lib/signup/instance-setting.ts`) : refus `SIGNUP_TWO_FACTOR_TOO_RECENT`, inscrit au
    journal de l'instance avec le moment où l'ouverture sera possible. La carte affiche la règle et ce moment.
  - Le délai compte depuis la **dernière** activation, c'est-à-dire le premier code accepté. La date est gardée sur le
    compte (`user.twoFactorSince`) ; le serveur seul l'écrit, à chaque activation (`server/lib/user-write.ts`), et refuse
    de la recevoir d'une requête.
  - Second facteur activé avant l'existence de cette date : elle est inconnue, et le délai part de la mise à jour
    (`db:migrate`). L'administrateur attend donc au plus 24 heures, une seule fois. Une date encore inconnue ensuite est
    posée à la première lecture ; elle n'est jamais supposée ancienne.
- Une commande `console-admin signup close`, lancée sur le serveur, pour fermer sans passer par un compte. Elle ne sait
  pas ouvrir.

- Un courriel à **tous les administrateurs de l'instance à chaque ouverture**, celui qui ouvre compris (`c_ixzy96`) : une
  ouverture faite depuis un compte volé se voit aussitôt. Il dit qui a ouvert et mène à l'écran où fermer
  (`server/lib/signup/open-notice.ts`).
  - Un compte bloqué n'est pas prévenu : il ne peut plus agir sur l'instance.
  - Langue : celle de la console qui ouvre, comme les autres courriels d'administration ; le serveur ne connaît pas
    celle des autres administrateurs.
  - Une fermeture n'envoie rien, ni une reprise après suspension (§ 1) : personne n'ouvre alors, et le journal de
    l'instance la garde.

**Si un envoi échoue, l'inscription s'ouvre quand même** (`c_sbz8v1` : « Oui, avec un échec bien visible »). C'est la règle déjà
suivie pour les actions sur un membre (`server/lib/member-admin.ts`).

- L'échec se voit à trois endroits : la carte nomme les administrateurs à prévenir soi-même, l'entrée
  `instance.signup.notified` du journal de l'instance est en échec, et le journal du serveur donne la cause.
- Sur la carte, l'alerte **reste après un rechargement**, pour tous les administrateurs de l'instance, tant que
  l'inscription est ouverte. La table `signupSetting` garde pour cela l'identifiant des comptes non prévenus, sans leur
  adresse ; la fermeture l'efface.
- Résultat inconnu (envoi en cours ou interrompu, liste des administrateurs illisible) : la carte dit que rien ne
  confirme que les administrateurs sont prévenus. L'ouverture l'inscrit d'avance, et seul un résultat connu le remplace.
- Un envoi sans réponse au bout de 15 secondes compte comme un échec.
- Refuser l'ouverture a été écarté : une seule adresse d'administrateur devenue invalide l'empêcherait pour toujours, et
  les courriels déjà partis annonceraient une ouverture qui n'a pas eu lieu. Si le serveur de courriel est en panne,
  personne ne reçoit non plus de lien d'inscription.
- Un envoi accepté par le serveur de courriel puis perdu ou rejeté plus tard n'est pas détecté.

### 6. Droits du propriétaire créé

- Compte au rôle global `user` ; rôle `owner` dans **sa** seule organisation ; une seule organisation par compte par
  ce moyen (comportement actuel).
- Aucun droit sur l'instance : écran « Serveur », journal de l'instance, publication d'un agent et création d'une
  autre organisation restent à l'administrateur de l'instance (`crates/server-api/src/routes/instance.rs:40`,
  `audit.rs:49`, `agent_updates.rs:108`, `apps/console/server/lib/auth.ts:1189`).
- Le second facteur et les durées de session suivent la décision de #68, sans exception pour ces comptes.
- L'exploitant garde ses gestes : bannir le compte, ou résilier l'organisation (`org end-contract`, ADR 0034).
- Le test C3 couvre une organisation née de ce parcours.

### 7. Journal d'audit

| Événement | Journal | Changement |
|---|---|---|
| `auth.sign-up` | instance | aucun |
| `organization.self_service_created` | instance | porte les seuls documents acceptés, avec leur version |
| `instance.signup.capacity_reached` | instance | en auto-hébergement : une entrée par plafond et par heure, au lieu d'une par heure tous plafonds confondus ; le plafond par adresse y est ajouté. L'entrée porte le nombre de refus depuis la précédente, sans adresse |
| `instance.signup.configured` | instance | **nouveau** : ouverture, fermeture, suspension ou changement de réglage, avec l'auteur, son adresse, l'ancienne et la nouvelle valeur ; à l'ouverture, les plages d'adresses autorisées, les plafonds et les versions des textes. Les refus sont tracés aussi |
| `instance.signup.notified` | instance | **nouveau** : une entrée par ouverture, avec le nombre d'administrateurs à prévenir et prévenus ; en échec si l'un ne l'est pas, avec l'identifiant de son compte |

- **Ouvrir sans trace est impossible** : l'entrée est écrite avant l'effet ; si elle échoue, l'inscription reste
  fermée. Fermer n'est jamais bloqué par le journal.
- Une suspension (§ 1) et un changement de réglage dans `.env` sont tracés après le démarrage, au nom de `system` : un
  fichier ne dit pas qui l'a modifié. La console compare au relevé gardé avec l'état (§ 1), sans relire le journal. Le
  relevé n'est mis à jour qu'une fois l'entrée écrite : un journal en panne retarde la trace, il ne la perd pas.
- Les plages d'adresses sont montrées dans la fenêtre d'ouverture et inscrites au journal : une plage trop large se
  voit avant d'ouvrir, puis dans la trace.
- Une instance qui n'a jamais ouvert l'inscription n'écrit rien.

### 8. Textes acceptés

L'instance est tenue par un tiers : la personne accepte les textes **de l'exploitant**, jamais ceux de l'éditeur
(`docs/exploitation/pages-juridiques.md` pose déjà cette règle).

**Décidé** : conditions d'utilisation et confidentialité ; contrat de sous-traitance facultatif (`c_dm2nxx`). La personne
les accepte « à la création de son organisation » (`c_v6xop8`).

**Codé ainsi.**

- `RMM_SIGNUP_DOCUMENTS` : objet JSON, une adresse `https://` et une version par document, sur le site de
  l'exploitant.
- `cgu` (conditions d'utilisation) et `privacy` (confidentialité) obligatoires : sans eux, l'inscription ne s'ouvre pas.
- `dpa` (sous-traitance) **facultatif pour l'exploitant** : s'il le fournit, la personne doit l'accepter ; sinon, l'écran
  n'en parle pas.
- `cgv` **refusé**, car rien n'est vendu.
- Les cases s'adaptent aux documents fournis ; aucune n'est pré-cochée.
- **Moment de l'accord** : la création de l'**organisation**, comme en mode hébergé (lot L3 de l'ADR 0035). Un compte
  sans organisation ne donne accès à rien. À la saisie de l'adresse, la page renvoie déjà à la politique de
  confidentialité de l'exploitant.
- La preuve garde sa forme : document, version, date, adresse IP, dans `legalAcceptance`, conservée 5 ans après la
  fin du contrat. Cette table ne change pas : la colonne `document` est un texte libre.
- Le produit ne fournit aucun modèle. L'exploitant répond de ses textes et les fait relire.

### 9. Fermeture

- La même carte ferme, aussitôt, sans preuve d'identité récente ni second facteur. Toutes les routes répondent 404, liens déjà
  envoyés compris. Comptes, organisations et preuves sont conservés.
- **Restauration** : une base restaurée ramènerait l'état de la sauvegarde, donc peut-être une inscription ouverte.
  `restaurer.sh` la ferme, avec la purge des sessions (`deploy/backup/restaurer.sh`).

### 10. Instances existantes

| Instance | Effet |
|---|---|
| Auto-hébergée, `invitation` ou variable absente | Aucun tant qu'un administrateur n'ouvre pas : l'écran « Serveur » montre seulement une inscription fermée |
| Auto-hébergée, `self-service` | Ne démarrait pas, et ne démarre toujours pas |
| Hébergée, inscription fermée ou ouverte | Aucun : mêmes variables, essai, entretien, Brevo, quatre documents, journal ; pas de bouton. Les variables nouvelles y sont refusées quand l'inscription est ouverte |

Une migration additive du schéma `auth` : une table, sans effet sur les autres. Aucun changement de l'agent ni du
protocole. Caddy ne change pas dans la première livraison.

### 11. Profil CSPN

- **La règle N10 ne change pas** : en auto-hébergement, `RMM_SIGNUP_MODE` vaut toujours `invitation`, et l'ouverture ne
  passe plus par elle.
- **L'état n'est plus dans la configuration**, que lit `install.sh check --profil cspn`, mais en base. Le contrôle le
  demandera à la console en marche : § 12, « Comment le contrôle lit l'état ».
- Fermée, ou ouverte aux seuls réseaux autorisés : ni refus ni alerte, sauf inscription suspendue (§ 1), signalée.
- Ouverte à tous les réseaux : écart permis et signalé, jamais un refus (§ 12).
- La note 17 (§ 5.5, contraintes 1, 2 et 11, et cas IL-e) décrit encore une ouverture par `RMM_SIGNUP_MODE` : elle
  sera à reprendre avec le dossier.

### 12. Ouverture à tous les réseaux : un écart signalé (`c_eyiw05`)

**Décidé.** Dans le profil certifié, l'ouverture à tous les réseaux est « permis, mais signalé comme un écart au
profil certifié ». Elle rejoint donc la classe « permis, signalé » de la note 17 du dossier CSPN (§ 5.6, intégrée à
`main` par `58e80210`), avec les durées de session et l'agent Windows non certifié. Le produit ne la refuse pas ;
l'écart ne doit pas passer inaperçu.

**Contenu de l'écart** (`c_354mn1`). Il se limite à la création de compte :

| | Valeur du profil | Écart permis |
|---|---|---|
| Qui atteint l'inscription | Les réseaux autorisés | Toute adresse |
| Chemins ajoutés hors de la liste d'IP | Aucun | `/inscription`, `/api/public/signup`, `/api/public/signup/challenge`, `/api/public/signup/complete`, en chemins exacts ; vérification du courriel comprise |
| Connexion, création d'organisation, reste de la console et API | Réseaux autorisés | **Inchangé** : réseaux autorisés |

Ouvrir toute la console n'est pas cet écart : une liste d'IP vide ou totale reste **refusée** par les règles N1 et N2.

**Signalement décidé** (`c_u80nax`) : « Contrôle d'installation et audit d'abord, écran « Serveur » plus tard ». Le
décompte « écarts : n » de cet écran viendra avec DEV-19, qui lira le même réglage. Rien à attendre de DEV-01, DEV-02 ni
DEV-19 pour ouvrir. L'avertissement demandé par `c_uez5ke` reste, lui, sur l'écran « Serveur » dès l'ouverture à tous :
il dit ce qui est ouvert, sans compter les écarts.

**Non décidé.** La portée de l'écart dans l'évaluation : toute l'instance sort-elle de la configuration évaluée, ou
seulement l'inscription ? La note 17 pose la question au CESTI (Q-J) et propose, d'ici là, la lecture prudente : toute
l'instance.

#### Ce qui existe

| Endroit | État | Où |
|---|---|---|
| `install.sh check --profil cspn` | **Existe.** Un écart permis donne une alerte : il est compté, la commande rend le code 0, et le guide d'installation demande de le justifier au procès-verbal. Un écart interdit donne un refus, code 1 | `deploy/install.sh:703-704`, `:969-974` ; `docs/certification/cspn/06-installation-securisee.md` § 7 |
| Écran « Serveur » : « valeurs du profil » ou « écarts : n » | **Décrit, non développé** | note 17, § 5.6 et DEV-19 |
| Audit du début et de la fin de chaque écart | **Décrit, non développé** | idem |
| Profil actif de l'instance (`RMM_PROFILE`) | **Décrit, non développé** : le produit ne sait pas encore s'il est dans le profil | note 17, DEV-01 et DEV-02 |

#### Repris du mécanisme existant ou décrit

- **Contrôle.** Une règle distincte (N17, premier numéro libre) rend une alerte (`profile_alert`) quand l'inscription
  est ouverte à tous les réseaux. Le message dit que c'est un écart permis, cite les quatre chemins et rappelle la
  valeur du profil : réseaux autorisés.
- **Avant l'ouverture.** La fenêtre du bouton affiche la valeur recommandée, dit que seule la création de compte
  s'ouvre et que la connexion reste réservée aux réseaux autorisés. Elle dit aussi que, pour une instance qui vise le
  profil certifié, cette ouverture est un écart. Ce texte ne demande pas de savoir si le profil est actif.
- **Audit.** `instance.signup.configured` (§ 7) trace le début et la fin de l'écart, avec l'auteur, l'ancienne et la
  nouvelle valeur, comme le demande la note 17.
- **État calculé, jamais enregistré.** Revenir aux réseaux autorisés efface l'écart ; l'audit en garde la trace.
- **Mots.** « Écart au profil certifié », jamais « instance certifiée » (note 17, § 5.6).

#### Comment le contrôle lit l'état

Relève de la **seconde livraison**. Le contrôle compare déjà les conteneurs en marche à la configuration écrite
(`profile_running`, `deploy/install.sh:918`) ; la lecture s'ajoute à la suite.

1. **Où lire.** Dans le conteneur `console` en marche, par `docker compose exec -T`, comme `install.sh` le fait déjà pour
   l'empreinte du serveur (`deploy/install.sh:258`) :
   `/nodejs/bin/node /app/rmm-console.mjs admin signup status`.
   Pas par le service `console-admin` : il ne reçoit ni les réglages SMTP, ni la clé ALTCHA, ni la liste d'IP
   (`deploy/compose/docker-compose.yml:206`), et ne verrait donc pas une inscription suspendue. Pas par une requête SQL
   dans `install.sh` : la règle « pas de ligne = fermée » serait écrite deux fois.
2. **Ce que fait la commande.** Une seule lecture, avec le même code que les routes d'inscription : le contrôle voit ce
   que la console applique. Elle n'écrit rien, pas même au journal, car le contrôle « constate, n'agit pas »
   (`deploy/install.sh:696`).
3. **Ce qu'elle répond.** Une ligne fixe, sans adresse, sans nom et sans secret, par exemple
   `signup state=open networks=any`. États : `closed`, `open`, `suspended`. Réseaux : `allowed`, `any`.
4. **Ce que le contrôle en fait** :

| Situation | Résultat de N17 | Code |
|---|---|---|
| Fermée, ou ouverte aux réseaux autorisés | Conforme | 0 |
| Ouverte à tous les réseaux | **Alerte** : écart permis, à justifier au procès-verbal | 0 |
| Suspendue (préalable manquant) | Alerte : ouverte en base, fermée de fait ; elle rouvrirait avec le préalable | 0 |
| Pile en marche, mais commande en échec ou réponse inconnue | **Refus** : rien ne prouve l'état. Même règle que pour des conteneurs illisibles (`deploy/install.sh:920-922`) | 1 |
| Pile arrêtée | Ligne « état de l'inscription non lu », à côté de « pile arrêtée : seule la configuration écrite est contrôlée » | inchangé |

Le refus porte sur l'absence de preuve, jamais sur l'ouverture elle-même, qui reste permise. **Limite** : pile arrêtée,
le contrôle ne voit pas l'écart. Celui du procès-verbal se fait donc pile démarrée ; le guide d'installation sécurisée
devra le dire, dans la tâche du dossier CSPN. La variable `RMM_SIGNUP_NETWORKS=any` (voie R1, § 3) permettra en plus une
alerte pile arrêtée, puisqu'elle est dans la configuration.

La première livraison (réseaux autorisés) ne crée aucun écart : le contrôle n'y change pas.

### 13. Cohérence des décisions et choix restants

#### Les décisions tiennent-elles ensemble ?

Oui, avec des jonctions à régler. Aucune décision n'en contredit une autre.

| Décisions | Ensemble | Reste à régler |
|---|---|---|
| Fermée au départ (`c_gekwuj`) + bouton (`c_de5r3l`) + second facteur et preuve récente (`c_i644d7`) + 24 heures (`c_sjl9g8`) | Compatibles : pas de ligne en base, donc fermée ; une restauration referme (§ 9). Une instance neuve attend 24 heures après l'activation du second facteur | — |
| Bouton + plafond (`c_rcc2v3`) + textes (`c_dm2nxx`) + fichier du serveur (`c_qo4n1j`) | Compatibles : le bouton reste inactif tant qu'un plafond ou un texte manque. La première ouverture demande donc un passage sur le serveur | — |
| Bouton + réseaux autorisés par défaut (`c_uez5ke`) | Compatibles si une liste d'IP existe : le bouton ouvre à cette liste, sans la modifier | Rien pour la première livraison, qui exige une liste |
| Bouton + ouverture à tous (`c_uez5ke`) | Le bouton ne commande pas Caddy : le serveur autorise d'abord (`c_a443kt`) | — |
| Ouverture à tous + création de compte seulement (`c_354mn1`) | Compatibles si une liste d'IP existe. Sans liste, toute la console est déjà ouverte à toute adresse : « la connexion reste réservée » n'est pas tenable. La liste est donc exigée d'abord (`c_p0gijq`) | — |
| Création de compte seulement + textes à la création de l'organisation (`c_v6xop8`) | Compatibles : hors des réseaux autorisés, la personne crée son compte, puis accepte les textes quand elle crée son organisation depuis un réseau autorisé (§ 3) | — |
| Création de compte seulement + plafond | Compatibles : le plafond compte des organisations, pas des comptes. Les comptes restés sans organisation sont bornés par les plafonds par adresse et par jour (§ 3) | — |
| Ouverture à tous + écart signalé (`c_eyiw05`) | Compatibles : écart permis, limité aux quatre chemins, signalé par le contrôle et l'audit (`c_u80nax`, § 12) | — |

#### Choix restants

Aucun. Les n° 1 à 12 sont **décidés** : `c_gekwuj`, `c_de5r3l`, `c_rcc2v3`, `c_354mn1`, `c_dm2nxx`, `c_u80nax`, `c_a443kt`,
`c_qo4n1j`, `c_m575yx`, `c_v6xop8`, `c_i644d7`, `c_p0gijq`. Le courriel aux administrateurs et le
délai de 24 heures, apparus avec le code, le sont aussi (`c_ixzy96`, `c_sbz8v1`, `c_sjl9g8`, § 5).

## Plan de tâches

La première livraison est codée ; les choix de la seconde sont faits, elle reste à coder. Les cas IL-a à IL-n sont ceux de
l'inventaire des variantes (note 17 du dossier CSPN, § 9.4). Les essais propres à l'auto-hébergement sont dans `tests/unit/open-signup.spec.ts`,
`tests/integration/open-signup.spec.ts` et `tests/component/instance-signup.spec.ts` ; ceux du mode hébergé n'ont pas
changé.

| N° | Contenu | Fichiers | Tests, refus compris | Cas |
|---|---|---|---|---|
| T1 | Préalables : lecture, validation, liste des manquants ; hébergé inchangé | `server/lib/signup/config.ts`, `server/lib/config.ts`, `shared/signup.ts`, `shared/legal-links.ts` | `tests/unit/signup.spec.ts` : `self-service` toujours refusé en auto-hébergement ; chaque préalable manquant ou invalide nommé, sans sa valeur ; `cgv` et adresse non HTTPS refusées ; liste vide ou trop large ; `billing-config.spec.ts` : hébergé inchangé | IL-e, à reprendre |
| T2 | Bouton : table d'état, route réservée à l'administrateur, preuve d'identité récente, lecture à chaque requête, suspension ; commande `signup close` | `server/lib/signup/` (état, route), `server/api/console/`, `server/utils/auth.ts`, `server/lib/conservation.ts` (sort de la table), `server/lib/cli/` | `tests/integration/signup.spec.ts` : fermée sans ligne, si l'état est illisible et si la valeur des réseaux est inconnue ; refus sans session, au propriétaire, à l'administrateur d'une organisation, sous l'identité d'un membre, pendant une session d'agent IA, avec une identité trop ancienne, sans second facteur ou avec un second facteur trop récent, depuis une autre origine, avec un préalable manquant ; ouverture et fermeture immédiates ; aucune écriture possible par rmm-server | IL-a, IL-l, IL-n |
| T3 | Service sans commerce : ni ligne `trial`, ni entretien, ni Brevo ; origine distincte ; plafond | `server/lib/signup/service.ts`, `server/plugins/signup.ts`, `server/utils/auth.ts` | `tests/integration/signup.spec.ts` : parcours complet, `organization_billing` vide, aucun appel HTTP sortant avec Brevo configuré et `newsletter: true` ; plafond exact sous demandes simultanées, organisations de l'administrateur non comptées, plafond abaissé sans suppression ; reprise après échec sans doublon ; défi ALTCHA d'un autre usage refusé ; passage en hébergé sans essai créé | IL-b, d, g, h |
| T4 | Ouverture à tous les réseaux, selon la voie du § 3 | `deploy/compose/caddy/Caddyfile`, `docker-compose.yml`, `server/middleware/00.ip-filter.ts`, `server/lib/signup/` | `caddy/test-proxy.sh` et `tests/unit/ip-filter.spec.ts` : hors liste, 403 par défaut ; ouverte à tous, seuls les quatre chemins du § 3 s'ajoutent aux exemptions existantes ; restent en 403 `/login`, `/forgot-password`, `/demarrage`, `/api/auth/get-session`, `/api/auth/sign-in/email`, `/api/console/signup`, `/api/v1/machines`, les chemins voisins, `..`, `//`, les encodages et les en-têtes forgés ; une seule des deux couches ouverte (R1), 403 ; après fermeture ou retour au défaut, plus rien ne passe | IL-f, IL-m |
| T5 | Écrans : bouton, fenêtre d'avertissement, préalables manquants, suspension ; cases selon les documents ; parcours et messages hors des réseaux autorisés (§ 3), courriel compris ; FR et EN | `app/pages/server/index.vue`, `app/pages/{inscription,demarrage,index}.vue`, `app/middleware/auth.global.ts`, `app/components/SignupOrganizationForm.vue`, `server/lib/signup/handlers.ts`, `server/lib/instance-info.ts`, `server/lib/mail-templates.ts`, `i18n/locales/*` | `tests/component/server.spec.ts`, `signup.spec.ts` : bouton inactif et variable nommée ; rien n'est envoyé sans confirmation ; identité redemandée ; avertissement affiché tant que l'ouverture à tous dure ; hors des réseaux autorisés, message avant la saisie et après la création, ni lecture de session ni tentative de connexion ; sur un réseau autorisé, parcours inchangé ; sans `dpa`, sans case Brevo | IL-b, d, m |
| T6 | Audit : ouverture et fermeture, plafonds distincts, plafond par adresse | `server/lib/signup/`, `server/plugins/signup.ts` | `tests/integration/signup.spec.ts` : auteur, adresse, ancienne et nouvelle valeur ; refus tracés ; journal en échec, ouverture refusée et fermeture possible ; rien sur une instance jamais ouverte ; une entrée par plafond et par heure | IL-h |
| T7 | Cloisonnement et droits | `tests/integration/c3-console.spec.ts`, `signup.spec.ts` ; test C3 côté Rust | Propriétaire neuf : aucune lecture ni écriture dans une autre organisation, aucune route d'instance, bouton compris, aucune publication d'agent, aucune seconde organisation | IL-i, IL-n, IL-j avec #68 |
| T8 | Déploiement et restauration | `docker-compose.yml`, `.env.example`, `deploy/backup/restaurer.sh`. `.env.cspn.example` et `generate-secrets.sh` ne changent pas : l'exploitant pose lui-même la clé ALTCHA, et le modèle du profil laisse l'inscription fermée | `deploy/backup/tests/{run,reel}.sh` : inscription fermée après une restauration ; `deploy/tests/run.sh`, inchangé : N10, `self-service` toujours refusé | IL-k, sans l'ouverture à tous |
| T9 | Documentation | `docs/exploitation/{inscription-libre,installation,pages-juridiques,conservation,sauvegarde}.md`, `docs/console/maquette.md`, ADR 0035 § 7 ; notes de version à la release ; dossier CSPN dans une tâche à part | Relecture ; aucune contradiction entre dossier, contrôle et produit | — |
| T10 | Signalement de l'écart : commande `signup status` et règle N17 du contrôle (§ 12) | `server/lib/cli/`, `deploy/install.sh`, `deploy/tests/{run.sh,faux-docker.sh}` | `tests/integration/signup.spec.ts` : réponse exacte pour chaque état, aucune écriture, aucun secret ; `deploy/tests/run.sh` : les cinq situations du § 12, codes compris, en français et en anglais | IL-k |

**Deux livraisons**, pour ne jamais laisser le produit, le contrôle et la documentation se contredire :

1. **Inscription depuis les réseaux autorisés** : T1, T2, T3 et T5 à T9. Le bouton n'offre pas encore « tous les
   réseaux », et une instance sans liste d'IP ne peut pas encore ouvrir. T2 ne part jamais sans T3 : seule, elle
   ouvrirait un parcours qui écrit encore un état `trial`.
2. **Ouverture à tous les réseaux** : T4, avec son avertissement et ses messages (T5), sa trace (T6) et son alerte
   (T10), selon la voie R1 du § 3. Elle a aussi un préalable, suivi par le pilote hors de ce document.

La première livraison ne crée aucun écart au profil. Du cas IL-c, seul le défi d'un autre usage est vérifié ici (T3) ;
le retrait des formulaires du site dans le profil relève de #65. Il en va de même pour IL-m, qui attend aussi un 403
sur ces formulaires.

## Test réel

**Première livraison, tests automatiques** (28 décembre 2026) : `seve test` vert, sur un vrai PostgreSQL.

- `tests/integration/open-signup.spec.ts` : fermée au départ, ouverte et fermée au bouton, chaque refus du § 5, délai de
  24 heures du second facteur et date inconnue, courriel aux administrateurs et son échec, parcours complet jusqu'à
  l'organisation et sa preuve d'accord sans essai ni appel sortant, plafonds sous envois simultanés, réglage perdu ou changé, commande `signup close`.
- `tests/integration/c3-console.spec.ts` : les deux routes du bouton sont refusées au propriétaire d'une
  organisation et à une personne non connectée.
- `tests/component/{instance-signup,server,signup}.spec.ts` : carte, avertissement, préalables manquants, administrateurs non
  prévenus, cases selon les documents fournis.
- `deploy/backup/tests/run.sh` : inscription refermée par une restauration, sur une pile simulée.

**Pas encore fait** :

- la restauration sur un vrai PostgreSQL (`deploy/backup/tests/reel.sh`, complété) : le workflow `deploiement.yml` la joue à
  l'intégration dans `main` ;
- un parcours complet dans un navigateur, sur une instance auto-hébergée, avec le trafic sortant capturé ;
- tout ce qui relève de la seconde livraison. Depuis une adresse hors liste, un navigateur devra créer un compte sans autre
  refus que ceux attendus : c'est ce qui prouvera que la liste des chemins du § 3 est complète.

## Conséquences

- Un administrateur de l'instance peut ouvrir la création de comptes sans Stripe, sans Brevo et sans texte de
  l'éditeur, et la fermer aussitôt.
- L'ouverture dépend d'un compte administrateur de l'instance, de son second facteur, actif depuis 24 heures, et d'une
  preuve d'identité récente, mais plus d'un accès au serveur : ce risque vient du choix du bouton (§ 5). Les plafonds et les textes, eux, restent
  sur le serveur.
- Chaque ouverture se sait : tous les administrateurs de l'instance reçoivent un courriel, et un envoi manqué est signalé à
  la personne qui ouvre.
- L'écran « Serveur » n'est plus entièrement en lecture seule (écart E22 de la maquette).
- Une personne inconnue peut devenir propriétaire d'une organisation sur une instance auto-hébergée. C'est une entrée
  nouvelle pour le modèle de menaces. L'inscription fermée au départ et l'avertissement limitent ce risque.
- Ouverte à tous les réseaux, l'inscription laisse n'importe qui créer un compte, mais pas s'en servir : connexion et
  création d'organisation demandent un réseau autorisé.
- La règle « le libre-service n'existe qu'en mode hébergé » (ADR 0035 § 7) devient « l'**abonnement** en
  libre-service n'existe qu'en mode hébergé ».
- Deux voies d'ouverture selon le mode : une variable en hébergé, un bouton en auto-hébergement. La variable reste
  refusée en auto-hébergement, pour qu'elle ne soit jamais ignorée en silence.
- Rien ne borne le nombre de machines d'une organisation, et les quotas s'additionnent : le plafond d'organisations se
  choisit d'après la capacité du serveur (§ 4).
- N6 est respecté : aucune fonction payante, aucune limite attachée à une offre.
