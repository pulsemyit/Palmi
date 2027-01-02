# ADR 0049 — Profil d'instance certifié (`RMM_PROFILE=cspn`)

- **Statut :** **acceptée** le 29 décembre 2026. Choix C1 à C5 tranchés par le commanditaire (§ 11) ; C6 reste ouvert, en
  accès restreint, et ne bloque que le lot 10. **Le profil n'est pas disponible** : seuls
  les lots marqués « Développé » au § 10 le sont, et poser la variable refuse le démarrage (« profil incomplet », § 10)
- **Date :** 29 décembre 2026
- **Issue :** #65 (CSPN **DOS-17**, épopée #61), développement DEV-01. Voisines : #63 (DS-06, partie agent), #67
  (révocation), #68 (authentification)
- **Points du CDC :** § 7.5 et C3 (cloisonnement), S8 (audit), S11 (secrets), S14 (liste d'IP)
- **Spécification :** [note 17 du dossier CSPN](../certification/cspn/17-inventaire-variantes-exclues.md) (§ 5 à § 9). Elle
  dit **quoi** ; cet ADR dit **comment**
- **ADR liées :** 0002, 0018 et 0040 (jetons), 0031 (rôles PostgreSQL), 0035 et 0046 (inscription libre), 0043
  (révocation), 0044 (signature des mises à jour)
- **Base examinée :** `main` au commit `03c67087`. Lecture du code ; aucun essai du profil

**Document public.** Une limite connue y est citée sans détail, avec la mention « détail en accès restreint ».

## Contexte

L'évaluation CSPN porte sur une configuration réduite. Les fonctions écartées doivent être réellement fermées, sans que
le produit change pour les autres exploitants. Aujourd'hui, chaque variante a sa propre commande, ou aucune : des routes,
des écrans et des exemptions de liste d'IP restent en place (note 17, § 4).

### Décisions acquises

Réponses citées en entier dans la note 17, § 2. Cet ADR ne les rouvre pas.

| Id | Ce qui est décidé | Traité au |
|---|---|---|
| DM-1 | Agents Windows seuls ; profil d'instance explicite et versionné ; accès incompatibles invalidés avant activation ; faculté d'arrêt traitée à part | § 1, 5, 6 |
| DM-2 | Fonctions de l'offre hébergée toutes exclues | § 1 |
| DM-3 | Jetons OAuth marqués invalides, non supprimés ; sessions des opérateurs toutes fermées ; sortie libre et tracée | § 5 |
| DM-4 | Mise à jour automatique coupée dans l'agent (A) **et** retirée du serveur (B) | § 1 |
| DM-5 | Agent Windows téléchargeable, toutes versions, la dernière certifiée par défaut, versions distinguées | § 7 |
| DM-6 | Périmètre de la cible confirmé : ni IA, ni MCP, ni Stripe, ni Feedback Hub ; auto-hébergement seul | § 1, 2 |
| DM-7 | Inscription libre gardée, adaptée à l'auto-hébergement, sans Stripe | ADR 0046 |
| DM-8 | Publication d'un agent par l'accès actuel, réservé à l'administrateur de l'instance | § 8 |
| DM-9 | Versions certifiées déclarées par l'éditeur, par une liste signée que le serveur vérifie | § 7 |
| DM-10 | Agent non certifié accepté, avec avertissement, trace et écart affiché | § 7 |
| DM-11 | Réseaux de l'inscription libre choisis par l'exploitant pour toute l'instance | ADR 0046 |
| DM-12 | Console, serveur et agent Windows x86_64, en auto-hébergement, sans IA | § 6 |
| DM-13 | Inscription ouverte à tous les réseaux : permise, signalée comme un écart (carte `c_eyiw05`, ADR 0046 § 12) | § 9 |

## Décision

### 1. Définition et révision du profil

**Une seule définition, dans un fichier de données du dépôt**, `crates/server-core/profiles/cspn.json`. Elle contient :

- un numéro de **révision**, entier croissant ;
- les routes exclues de rmm-server et de la console, les exemptions de liste d'IP retirées, les variables interdites, les
  systèmes et architectures d'agent admis, les écarts permis et leur valeur recommandée.

| Option | Conséquences | Verdict |
|---|---|---|
| Constantes écrites dans chaque composant | Simple au départ ; trois listes qui divergent sans bruit | Écartée |
| Fichier lu au démarrage sur l'hôte | L'exploitant pourrait modifier ce qui est évalué | Écartée |
| **Un fichier du dépôt, compilé dans chaque image** | Une source ; copies contrôlées par un test | **Retenue** |

- rmm-server l'inclut à la compilation. La construction de la console ne copie pas `crates/`
  (`build/console/Dockerfile:35-36`) : une copie engagée va dans `packages/shared/`, et un test refuse tout écart, comme
  pour `packages/api-client/openapi.json`. Les fichiers de Caddy (§ 3) sont comparés à la même source.
- **Toute modification du fichier augmente la révision.** Un test compare le fichier à l'empreinte SHA-256 enregistrée
  pour sa révision. Composants et écrans affichent la révision et cette empreinte.
- La variable ne porte pas la révision : `RMM_PROFILE=cspn`, comme décidé. La révision est celle de l'image ; la cible la
  cite avec la version du produit.
- **Refus par défaut.** Un test liste toutes les routes montées dans le profil et exige que chacune soit déclarée incluse.
  Une route ajoutée plus tard sans décision fait échouer la CI au lieu d'entrer en silence dans le profil.
- Le contrat OpenAPI engagé reste celui du produit complet ; le profil ne fait que retirer des routes au montage.

### 2. Lecture de `RMM_PROFILE` et relation avec `RMM_HOSTING_MODE`

| `RMM_PROFILE` | Effet |
|---|---|
| Absente ou vide | Produit inchangé |
| `cspn` | Profil appliqué ; contrôles ci-dessous |
| Autre valeur, casse différente comprise | Démarrage refusé, comme pour `RMM_HOSTING_MODE` (`crates/server-core/src/hosting.rs`, `apps/console/server/lib/config.ts:275`) |

**Deux variables distinctes.** `RMM_HOSTING_MODE` dit qui exploite et facture ; `RMM_PROFILE` dit ce qui est fermé. En faire
une troisième valeur de `RMM_HOSTING_MODE` a été écarté : tout le code qui demande « hébergé ou non » devrait connaître le
profil.

| | `self-hosted` ou absent | `hosted` |
|---|---|---|
| Sans profil | Inchangé | Inchangé |
| `cspn` | Admis | **Démarrage refusé** |

Dans le profil, une variable d'une variante exclue (note 17, § 5.2) refuse aussi le démarrage. Le message nomme la
variable, jamais sa valeur. Chaque composant contrôle celles qu'il reçoit. `docker-compose.yml` doit donc transmettre
`RMM_PROFILE` à `rmm-server`, `console`, `console-admin` et `caddy`.

### 3. Cohérence entre console, serveur, CLI et proxy

| Composant | Application du profil | Preuve de sa révision |
|---|---|---|
| rmm-server | Routes, tâches et contrôles non montés, à partir de la définition | Journal de démarrage, `GET /api/v1/instance/status` |
| Console | Routes en 404 avant tout traitement ; exemptions de liste d'IP dérivées de la définition | Journal de démarrage, écran « Serveur » |
| CLI (`console-admin`, sous-commandes de `rmm-server`) | Mêmes contrôles ; une commande d'une fonction exclue est refusée | Sortie de `profile status` |
| Caddy | Fichier de règles propre au profil | En-tête posé vers l'amont |

**Caddy.** L'interpolation du Compose distingue « posée » de « vide », pas une valeur d'une autre.

| Option | Conséquences | Verdict |
|---|---|---|
| Exemptions posées par interpolation, `${RMM_PROFILE:+…}` | Une valeur inconnue retirerait les exemptions sans erreur ; listes longues dans le Compose | Écartée |
| Caddyfile généré à l'installation | Un fichier modifié sur l'hôte, à contrôler en plus | Écartée |
| **`import` d'un fichier par profil** | Les fichiers sont livrés et contrôlés avec le reste ; un nom inconnu empêche Caddy de démarrer | **Retenue** |

Le Compose transmet à Caddy `${RMM_PROFILE:-aucun}`, et le Caddyfile importe `profils/<valeur>.caddy`, qui contient tout le
filtre `@denied`. Lu dans Caddy 2.11.9 (`caddyconfig/caddyfile/parse.go`) : la valeur par défaut du Caddyfile ne sert que si
la variable est **absente**, pas si elle est vide, d'où le défaut posé dans le Compose ; un fichier importé introuvable est
une erreur. `test-proxy.sh` le prouve.

**Détecter une divergence.** Les quatre lisent la même ligne de `.env`. Une divergence vient d'un conteneur non recréé ou
d'un fichier modifié.

- Caddy écrase puis pose un en-tête avec son profil et sa révision vers la console et rmm-server. Un client ne peut pas
  le choisir. Les deux services ne le lisent que venant du proxy de confiance.
- L'écran « Serveur » compare console, rmm-server, Caddy et la marque d'activation (§ 4). Une différence s'affiche et
  s'inscrit une fois au journal de l'instance.
- `install.sh check --profil cspn` compare en plus les conteneurs en marche ; une divergence y est un refus.

Une divergence avec Caddy ne coupe pas le service : la console et rmm-server appliquent déjà leur propre profil, et la
console refait le filtrage d'IP. **Limite :** un exploitant qui remplace Caddy sort de la configuration évaluée.

### 4. Entrée et sortie du profil

**Une marque d'activation en base**, dans le schéma `rmm` : profil, révision, empreinte de la définition, date et auteur de
la préparation. Sans elle, rien ne distingue une instance préparée d'une instance où l'on a seulement posé la variable.

| Situation au démarrage | Comportement |
|---|---|
| `cspn`, marque de la même révision | Démarrage ; profil et révision au journal |
| `cspn`, marque absente ou d'une autre révision | **Démarrage refusé** (choix C3, `c_vynyx3`) ; le message donne la commande de préparation |
| `cspn`, un jeton OAuth encore actif en base | Démarrage de la console refusé |
| Sans profil, marque présente | Démarrage normal ; rmm-server ferme la marque et inscrit la **sortie** au journal de l'instance |

- **Commande unique :** `console-admin profile prepare`, avec `--dry-run`, plus `profile status`. Elle est dans la CLI de la
  console parce que rmm-server n'a aucun droit sur le schéma `auth` (ADR 0031), alors que cette CLI a accès aux deux.
- **Séquence :** arrêter console et rmm-server ; recenser à blanc ; préparer ; vérifier ; démarrer avec le profil. Services
  arrêtés, aucun accès ne se crée entre-temps, et les agents, sessions distantes et sessions visuelles d'IA sont coupés.
- La préparation est rejouable. Les schémas `auth` et `rmm` relèvent de deux rôles PostgreSQL (ADR 0031) : **deux
  transactions**, ouvertes ensemble (décision du commanditaire, 30 décembre 2026). Les accès de `auth` sont validés d'abord,
  puis le parc, la trace et la marque. Un échec entre les deux laisse des accès fermés et **aucune marque** : le démarrage
  reste refusé et la commande se relance.
- **Nouvelle installation :** même commande ; le recensement est vide.
- **Restauration d'une sauvegarde antérieure :** elle ramène d'anciens accès, mais aussi l'absence de marque. Le démarrage
  est donc refusé jusqu'à une nouvelle préparation.
- **Révision nouvelle :** une version qui change la définition demande une nouvelle préparation, donc une reconnexion de
  chacun. La plupart des versions ne la changent pas.
- **Sortie :** retirer la variable et redémarrer. Aucun droit invalidé n'est rétabli.

### 5. Marquage des accès déjà accordés

#### Jetons OAuth : ce que fait la bibliothèque

Lu dans le paquet publié `@better-auth/oauth-provider` 1.7.28, d'empreinte identique à celle de `pnpm-lock.yaml` :

- les tables des jetons d'accès et de rafraîchissement ont une colonne `revoked` ; celle des consentements n'en a pas ;
- un jeton de rafraîchissement **expiré** est refusé, sans rien supprimer ;
- un jeton non expiré mais **`revoked`** est refusé, **et tous les jetons de cette personne pour ce client sont supprimés**
  (`invalidateRefreshFamily`), y compris ceux qu'elle aurait obtenus depuis. L'expiration est testée avant.

| Option | Conséquences | Verdict |
|---|---|---|
| M1. `revoked` seul | Après une sortie du profil, rejouer un ancien jeton supprimerait des lignes, contre DM-3, et couperait un accès neuf | Écartée |
| **M2. `revoked` et `expiresAt` à l'instant de la préparation** | Refus sans suppression ; aucune colonne ni migration ; vaut encore hors du profil | **Retenue** |
| M3. Date limite pour toute l'instance, vérifiée par la console | Contrôle à greffer sur chaque chemin de la bibliothèque | Écartée |
| M4. Déplacer les lignes dans une table d'archive | Les lignes quittent leur table : lecture contestable de « non supprimés » | Écartée |

**Limite acceptée** (30 décembre 2026) : la route `/oauth2/revoke` teste `revoked` avant l'expiration. Hors du profil, un
client qui y révoque lui-même un ancien jeton de rafraîchissement fait supprimer tous les jetons de cette personne pour ce
client, nouveaux compris. Elle retire des accès, n'en rend jamais ; un test la fige.

M2 perd la date d'expiration d'origine, qui se recalcule depuis `createdAt` et la durée configurée.

#### Les autres accès

| Accès | Marquage |
|---|---|
| Consentements | `referenceId` reçoit une valeur propre à la préparation. La bibliothèque cherche un consentement **sans** référence : elle ne le trouve plus et redemande l'accord. Lignes et portées sont conservées. « Mes connexions » (`mcp-tokens.ts`) les écarte |
| Clients OAuth | Conservés : sans jeton ni consentement, ils n'ouvrent rien |
| Codes d'autorisation en attente (10 min) | Expirés ; la purge ordinaire des vérifications expirées les retire ensuite |
| Sessions des opérateurs | `expiresAt` à l'instant de la préparation ; la purge de conservation les retire à son échéance (`conservation.ts:463`) |
| Jetons d'API et du MCP déjà émis (5 min) | rmm-server refuse tout jeton dont `iat` ne dépasse pas la date de la marque. Sans cela, ils survivraient quelques minutes au redémarrage |
| Demandes d'action IA, liens APK, campagnes | Closes, révoqués, annulées, avec les états existants |

**Point fragile :** M2 et les consentements reposent sur l'ordre des contrôles de la bibliothèque. Des tests rejouent un
jeton et un consentement marqués, hors du profil, et comptent les lignes. Ils échoueront si une mise à jour change cet ordre.

### 6. Refus des agents hors profil

- **Où :** dans `perform` (`crates/server-gateway/src/handshake.rs:125`), après la vérification de la signature et avant
  `admit`. Le jeton d'enrôlement n'est donc pas consommé, et l'agent connu comme inconnu passe par ce contrôle.
- **Motif envoyé :** `AgentDisabled`, qui existe déjà. Les motifs sont volontairement grossiers
  (`crates/protocol/src/handshake.rs:93`), et un agent installé ne saurait pas lire un motif nouveau. Aucun changement du
  protocole, donc aucun agent à republier pour cela.
- **Trace :** vrai motif au journal de l'organisation si l'agent est connu, avec la limite de répétition des machines
  désactivées. Agent inconnu : journal de l'instance, une entrée par adresse et par période, avec le nombre de refus. Limiter
  par clé ne suffirait pas : un inconnu peut en changer à chaque essai. Précisé au lot 3 : l'entrée est écrite au premier
  refus de la période, avec le nombre de refus depuis la précédente ; ceux qui suivent la dernière entrée ne sont comptés
  qu'à la suivante, et le compteur, en mémoire, se perd au redémarrage. Une adresse IPv6 compte avec son réseau `/64`.
- **Limite :** système et architecture sont déclarés par l'agent. Le refus borne la configuration ; il n'authentifie rien.

### 7. Versions d'agent certifiées

#### Ce que protège la liste

Elle décide d'une **mention** et du choix par défaut à l'installation. Elle n'autorise ni l'installation ni la connexion
(DM-10), et ne remplace pas la vérification de la signature Windows. Une clé volée permettrait donc de faire afficher
« certifiée » à tort. Pour atteindre un poste, il faudrait en plus publier ce binaire avec les droits d'administrateur de
l'instance.

#### Format et vérification

- Un document JSON et sa signature Ed25519. La signature porte sur les octets exacts du document, précédés d'une ligne
  propre à cet usage, `palmi-certified-agents-v1`, comme l'ADR 0044 le fait pour les mises à jour.
- **Document :** numéro croissant, date d'émission, nom de la clé, clés révoquées, puis les entrées (référence du
  certificat, version du serveur, version, système, architecture et SHA-256 de l'agent, état valide ou retiré).
- **Mention :** « certifiée » si l'entrée est valide, cite **la version de ce serveur**, et si son SHA-256 est celui que
  rmm-server a calculé à la publication. Sinon « non certifiée ».
- La base garde le document signé. rmm-server le revérifie à chaque démarrage : modifier une ligne en base ne suffit pas à
  créer une mention.
- Liste absente, altérée ou d'une clé inconnue : aucune version n'est dite certifiée. Une liste refusée laisse la précédente
  en place, et le refus est tracé.
- Tant qu'aucun certificat n'existe, l'éditeur ne signe aucune entrée.

#### Choix C1 — la clé qui signe la liste

| | A. Réutiliser les clés de l'ADR 0044 | **B. Paire propre, hors ligne, dans des fichiers chiffrés** | C. Paire propre, sur matériel dédié |
|---|---|---|---|
| Garde | La clé courante est sur le poste, partagée avec l'équipe et présente dans la CI | Deux clés, `courante` et `secours`, sur deux supports chiffrés rangés en deux lieux. Jamais en CI | Deux jetons matériels ; la clé n'en sort pas |
| Qui signe | Toute personne ou tout run qui publie un agent | Une personne nommée, avec un relecteur | Idem, jeton en main |
| Rotation | Liée à celle des agents : changer l'une oblige l'autre | Indépendante | Indépendante |
| Exploitation | Rien à créer | Une création, puis un geste manuel à chaque certificat, donc rare. Outil existant à étendre (`sign-update.mjs keygen`) | Achat, compatibilité Ed25519 à vérifier, remplacement d'un jeton perdu |
| Effet CSPN | Une CI compromise pourrait déclarer une version certifiée ; une même clé pour deux affirmations différentes | Clé et procédure à décrire dans le [document 04](../certification/cspn/04-mecanismes-cryptographiques.md) ; séparation simple à expliquer | Comme B, avec une garde plus forte |
| Si la clé fuit | Les mises à jour **et** la liste sont touchées | La liste seule | La liste seule, et la copie est bien plus difficile |

Un service de signature en ligne est écarté : Azure Artifact Signing (ADR 0032) signe des binaires avec des certificats de
courte durée, pas ce document, et tout service ajouterait un compte et une dépendance pour un geste rare.

**Décidé : B** (`c_mb4pop`), « Une paire de clés réservée, hors ligne ». Elle sépare « l'éditeur a produit ce binaire »
de « cette version est certifiée », sans achat, pour un effet limité à une mention. Passer à C plus tard ne change ni le
format ni le serveur, qui ne connaît que des clés publiques.

**Rotation, perte et compromission.** Changer une clé publique de l'image change le produit évalué. Les
**deux** clés publiques sont donc dans l'image dès la version candidate.

| Événement | Conduite |
|---|---|
| `courante` perdue ou volée | Une liste signée par `secours` révoque `courante`. Elle s'impose quel que soit le numéro de la liste en place, pour qu'un voleur ne puisse pas bloquer la suite avec un numéro très élevé. `secours` signe ensuite |
| `secours` perdue ou volée | Remplacée dans la version suivante du serveur. `courante` ne peut pas la révoquer : un voleur de `courante` s'en servirait pour garder la main |
| Les deux perdues ou volées | Nouvelle version du serveur, avis aux exploitants |
| Instance qui n'a pas reçu la révocation | Elle garde l'ancienne liste : l'avis de sécurité doit demander l'import |

Les révocations reçues sont conservées en base. Le retour à une ancienne sauvegarde peut les perdre : la procédure de
restauration demandera de réimporter la dernière liste.

#### Choix C2 — l'import de la liste

| | **I1. Route de l'API et écran** | I2. Commande sur l'hôte | I3. Fichier lu au démarrage |
|---|---|---|---|
| Geste | L'administrateur de l'instance dépose le fichier sur l'écran des versions. `publish-agents.mjs` peut l'envoyer avec l'agent | `rmm-server` lit la liste sur l'entrée standard | Fichier monté dans le conteneur |
| Droit | Celui de la publication (DM-8) | Accès au serveur | Accès au serveur |
| Exploitation | Même personne et même endroit que la publication ; sans redémarrage | Deux personnes si l'administrateur n'a pas la main sur l'hôte | Redémarrage à chaque certificat |
| Effet CSPN | Une route de plus à éprouver : petite taille, signature vérifiée avant toute écriture | Aucune surface réseau | Aucune surface réseau ; refus peu visible |

**Décidé : I1** (`c_c5xqv1`), « Par la console, avec le droit de publier ». C'est cohérent avec DM-8, qui a écarté la
commande sur l'hôte pour la publication. L'authenticité vient de la signature, pas de la voie d'entrée. Corps limité à
256 Kio, import accepté ou refusé tracé au journal de l'instance. Aucun téléchargement automatique, qui serait un flux
sortant.

#### Choix C4 — l'ancienneté de la liste

| Option | Conséquences |
|---|---|
| Date de fin dans la liste, mentions retirées ensuite | Une instance sans Internet perd des mentions encore exactes |
| **Date d'émission affichée, avertissement au-delà de 180 jours** | Rien de faux n'est affiché ; un certificat retiré peut rester ignoré jusqu'à l'import |
| Aucune indication | Un retrait passe inaperçu |

**Décidé : la deuxième** (`c_gmtunu`), « Afficher sa date, avertir après 180 jours ». Les mentions restent affichées.
Aucun texte n'impose ces 180 jours : c'est un choix du commanditaire.

#### Choix C5 — présélection et retrait

**Décidé** (`c_2a67p9`), « Oui, les deux » :

- Sans version certifiée, l'écran d'installation ne présélectionne rien.
- Le retrait d'une version (`DELETE /agent-releases/{id}`) reste possible dans le profil.

### 8. Publication dans le profil

`PUT /agent-releases` reste montée, avec le droit actuel (DM-8). Le profil refuse tout autre système ou architecture que
Windows x86_64.

**E-17 — conditions d'usage de cette route : détail en accès restreint**, selon [SECURITY.md](../../SECURITY.md). Une
correction est menée dans une tâche séparée. L'ADR retient seulement que :

- le lot « publication » (§ 10) attend cette correction et son essai de non-régression ;
- toute condition qui irait au-delà de l'« accès actuel » de DM-8 est soumise au commanditaire par le canal restreint
  (choix C6) ;
- le cas 27-r prend son résultat attendu dans la version restreinte. La version publique viendra après la correction.

### 9. Écarts permis

La note 17 (§ 5.6) fixe les classes et l'affichage. Une fonction unique de rmm-server calcule les écarts à partir des
valeurs réelles ; l'écran « Serveur » et `install.sh check` la lisent tous deux. La console lui fournit les réglages du
schéma `auth`, que rmm-server ne lit pas. L'inscription ouverte à tous les réseaux y entre comme écart permis (DM-13), avec
l'état que l'ADR 0046 (§ 12) prévoit d'exposer. Une organisation ne voit que ses écarts ; le test C3 le couvre.

## 10. Découpage

**Règle commune :** jusqu'au dernier lot, `RMM_PROFILE=cspn` **refuse le démarrage** avec « profil incomplet ». Les tests
construisent le profil directement dans la configuration. Aucune version livrée ne peut ainsi se dire dans le profil alors
qu'une fonction exclue répond encore. Sans la variable, chaque lot laisse le produit inchangé, et le prouve. Chaque lot
porte ses tests (DEV-13).

| Ordre | Lot | Développements | Dépend de | Essais |
|---|---|---|---|---|
| 1 | Socle : définition, révision, lecture dans les quatre composants, variables refusées | DEV-02 | — | P-a, P-c, 26-d, 27-a |
| 2 | rmm-server : IA, Android et campagnes non montés, planificateur de campagnes arrêté | DEV-03, 04, 12 (serveur) | 1 | 26-b, 26-c, 27-c, 27-g |
| 3 | Passerelle : agents hors profil refusés | DEV-05 | 1 | 27-d, 27-f |
| 4 | Console : OAuth, IA, Stripe, formulaires, onboarding non montés | DEV-03, 04, 06 (console) | 1 | 26-a, 27-b, 27-h, IL-c |
| 5 | Caddy et exemptions de liste d'IP | DEV-07 | 1, 4 | 27-j, P-b |
| 6 | Écrans : variantes masquées, profil et révision affichés | DEV-08 | 2, 4 | 26-g |
| 7 | Préparation, marque, entrée et sortie tracées | DEV-09, 10 | 1 à 4 | 26-e, 26-f, 27-e, P-d, P-e, P-f |
| 8 | Liste signée : format, outil, vérification, import | DEV-14 | 1 | 27-l, 27-m, 27-s |
| 9 | Écran d'installation : mention et choix par défaut | DEV-15 | 8 | 27-k |
| 10 | Publication dans le profil | DEV-17 | 2, correction d'E-17, choix C6 | 27-o à 27-r |
| 11 | Suivi des agents non certifiés | DEV-16 | 3, 8 | 27-n |
| 12 | Écarts : calcul commun, écran, audit, contrôle | DEV-19 | 6, 11, #68 pour les durées de session | P-g à P-j |
| 13 | Ouverture de la variable, installation et guide, campagne de bout en bout | DEV-11, fin de DEV-13 | Tous | 26-h, 27-i, TEST-26 et TEST-27 en entier |

**État.**

| Lot | État |
|---|---|
| 1 | **Développé** le 29 décembre 2026 : définition `crates/server-core/profiles/cspn.json`, révision 1, et copie dans `packages/shared/` ; `RMM_PROFILE` lue par rmm-server et ses sous-commandes, la console, sa CLI et Caddy. `complete` y vaut `false` : tant qu'il le reste, `cspn` refuse le démarrage des quatre. Aucune route n'est fermée, aucune exemption retirée |
| 2 | **Développé** le 30 décembre 2026 : rmm-server ne monte que les routes déclarées incluses ; une route oubliée par la définition répond 404. IA, serveur MCP, page et liens Android, campagnes et usage facturable ne sont donc pas montés, ni `/packages/agent/…` ; le planificateur de campagnes ne tourne pas, et une campagne en base reste telle quelle jusqu'à sa préparation (lot 7). Le catalogue ne montre et ne sert que Windows x86_64 ; le retrait reste possible pour toute version (C5). `PUT /agent-releases` est inchangée (lot 10). Définition inchangée |
| 3 | **Développé** le 30 décembre 2026 : contrôle dans `crates/server-gateway/src/handshake.rs`, à partir de la liste `agents` de la définition, transmise par rmm-server. Définition inchangée par ce lot. Sans profil, admission inchangée |
| 4 | **Développé** le 30 décembre 2026 : intergiciel de la console placé juste après le filtre d'IP (`apps/console/server/lib/profile-routes.ts`), 404 avant tout traitement, refus par défaut sous `/api` et `/.well-known`. Better Auth ne garde du fournisseur OAuth et de Stripe que le schéma des tables. Page publique `/d/<identifiant>` en 404. Définition en révision 3 : chemins Better Auth inclus, `/api/auth/billing/**` exclu, route des icônes incluse. Sans profil, aucune route n'est examinée |
| 5 | **Développé** le 30 décembre 2026 : dans le profil, Caddy (`profils/cspn.caddy`) et la console n'exemptent de la liste d'IP que les deux images des courriels, liste `kept` de la définition ; hors liste, le webhook Stripe, la page Android et les formulaires répondent 403. Caddy pose `X-Rmm-Profile` (profil et révision) et retire celui du client, y compris sans profil. À l'ouverture de l'écran « Serveur », la console et rmm-server le comparent chacun à leur profil : une divergence s'inscrit au journal de l'instance (`instance.profile.diverged`), une fois par service, de nouveau après un redémarrage. Si la console et rmm-server divergent, l'un des deux diverge aussi de Caddy. L'affichage relève du lot 6, la marque du lot 7, l'exemption de l'inscription ouverte à tous les réseaux de l'ADR 0046. `profils/cspn.caddy` refuse toujours de démarrer (`profil_cspn_incomplet`). Définition inchangée : toute nouvelle révision se reporte dans ce fichier, un test l'exige |
| 7 | **Développé** le 30 décembre 2026 : `console-admin profile prepare` et `profile status` (`apps/console/server/lib/cli/profile.ts`) ; `prepare` refuse d'écrire tant que `complete` vaut `false`, `--dry-run` reste utilisable. Marque dans `rmm.instance_profile_marks` (migration 0037, additive, autorisée par l'humain le 30 décembre 2026), comparée au démarrage de rmm-server et de la console, révision et empreinte ; la console refuse aussi un jeton OAuth encore actif et ne sert aucune requête avant ce contrôle. rmm-server refuse les jetons antérieurs à la marque et inscrit l'entrée, une fois, et la sortie. Exécutions issues d'une IA encore en cours et agents hors profil : signalés, non modifiés, comme les entrées d'audit en attente d'envoi (C8). Définition en révision 7, reportée dans `profils/cspn.caddy` : `RMM_AUDIT_EXPORT_ADDRESS` interdite (C7) |
| 8 | **Développé** le 30 décembre 2026, **sans clé** : `crates/server-core/certified-agents-keys.txt` attend les deux clés publiques de l'éditeur ; d'ici là, toute liste est refusée et aucune version n'est dite certifiée. Outil `tools/release/sign-certified-agents.mjs`, vérification `crates/server-core/src/certified_agents.rs`, import `PUT /agent-certification`, mention et date dans la liste des versions publiées. Migration additive 0038. Définition en révision 8, reportée dans `profils/cspn.caddy` : route d'import incluse. L'envoi par `publish-agents.mjs`, facultatif, n'est pas fait. [Procédure](../exploitation/versions-certifiees.md). Révision 9 ensuite, hors de ce lot (#456) : route `GET /machines/{id}/activity` incluse, reportée au même endroit |
| 6, 9 à 13 | À développer |

Depuis le lot 8, la définition suit les routes ajoutées au produit. En **révision 10**, reportée dans `profils/cspn.caddy`,
les cinq routes de lecture du catalogue des logiciels du parc (`/api/v1/software/…`) sont incluses, comme
`GET /api/v1/software`. En **révision 11**, reportée au même endroit, les trois routes des étiquettes et de la note d'un
appareil (#458 : `GET` et `POST /api/v1/machine-tags`, `PUT /api/v1/machines/{id}/note`) sont incluses, comme les autres
routes de gestion des appareils. En **révision 12**, reportée au même endroit, l'export des données de l'organisation
(#552, [ADR 0051](0051-export-des-donnees-d-une-organisation.md) : `POST /api/v1/organization/export`) est inclus, comme
l'export du journal d'audit : propriétaire seul, sans tiers ni flux sortant.

- Le lot 1 classe les routes de l'API et de Nitro, et les exemptions de liste d'IP : une route ou une exemption ajoutée sans
  décision fait échouer la CI. Le lot 4 y ajoute les chemins de Better Auth **inclus** : un endpoint apporté par un greffon ou
  une montée de version, et non classé, la fait échouer aussi. Les routes hors OpenAPI de rmm-server sont déclarées ; depuis
  le lot 2, un test compare à la définition celles des sondes, du serveur MCP et du dépôt des binaires. `/agent` et `/relay`
  relèvent de la passerelle.
- La valeur recommandée des durées de session n'est pas fixée (`null`) : elle vient de #68.
- Les lots 2, 3, 4 et 8 peuvent avancer en parallèle après le 1. Chaque lot a sa propre tâche.
- Les lots 7, 8 et 11 ajoutent des tables ou des colonnes : migrations additives, une à la fois, avec l'accord du
  commanditaire.
- **Hors de ce découpage :** la seconde livraison de l'ADR 0046 (suite de DEV-18) et la partie agent de DS-06 (#63). Cette
  dernière est nécessaire pour revendiquer la coupure des mises à jour.
- Le lot 13 ne prouve rien sur l'artefact candidat : TEST-26 et TEST-27 restent à y rejouer.

## 11. Choix du commanditaire

Réponses du 29 décembre 2026, par cartes de Sève Desktop, transmises par le pilote Sève et citées telles quelles.

| N° | Question | Réponse | Carte | Lots |
|---|---|---|---|---|
| C1 | Quelle clé signe la liste des versions certifiées, et où est-elle gardée ? | « Une paire de clés réservée, hors ligne » : option B (§ 7) | `c_mb4pop` | 8 |
| C2 | Par où entre cette liste ? | « Par la console, avec le droit de publier » : option I1 (§ 7) | `c_c5xqv1` | 8 |
| C3 | Variable posée sans préparation, ou révision changée : refuser de démarrer ? | « Oui, refuser de démarrer » (§ 4) | `c_vynyx3` | 7 |
| C4 | Que faire d'une liste ancienne ? | « Afficher sa date, avertir après 180 jours » (§ 7) | `c_gmtunu` | 8 |
| C5 | Rien de présélectionné sans version certifiée ; retrait d'une version conservé ? | « Oui, les deux » (§ 7) | `c_2a67p9` | 2 et 9 |
| C6 | Conditions de publication (E-17) | **Ouvert**, traité en accès restreint (§ 8) | — | 10 |
| C7 | Que faire de l'envoi continu du journal d'audit (ADR 0045) dans le profil ? | « L'interdire dans le profil » : `RMM_AUDIT_EXPORT_ADDRESS` refuse le démarrage ; les autres `RMM_AUDIT_EXPORT_*` sont déjà refusées sans elle | `c_e7f1x7`, 30 décembre 2026 | 7 |
| C8 | Des entrées attendent encore leur envoi à la préparation : que faire ? | « Signaler et continuer » : leur nombre est affiché et inscrit (`audit_entries_not_exported`). Elles restent en base, non envoyées, et suivent la purge ordinaire, comme après une désactivation | Réponse dans la session du lot 7, 30 décembre 2026 | 7 |

Restent au CESTI : le code exclu laissé dans les images (Q-E) et la portée d'un écart permis (Q-J).

## Test réel

**Lot 1, tests du dépôt** (aucun essai sur un artefact candidat, aucun essai du profil actif : il ne démarre pas) :

| Essai | Preuve |
|---|---|
| P-a, 26-d, 27-a | `crates/server/tests/demarrage.rs` (binaire, `serve` et sous-commandes), `apps/console/tests/unit/profile.spec.ts` (console et CLI), `build/console/smoke.mjs` (image de la console), `deploy/compose/caddy/test-proxy.sh` (Caddy refuse un profil inconnu, vide ou incomplet) |
| P-c | Configuration identique sans la variable et avec une variable vide, variantes actives comprises (`crates/server/src/config.rs`, `profile.spec.ts`) ; configuration de Caddy identique avec `aucun` et sans la variable, tout le reste de `test-proxy.sh` inchangé ; suites existantes sans la variable |

**Lot 2, tests du dépôt** (profil construit dans la configuration, vraie base ; chaque essai refait le même appel sans
profil, sur les mêmes données) :

| Essai | Preuve |
|---|---|
| 26-b, partie rmm-server | `crates/server-api/tests/profil_routes.rs` : chaque route exclue de l'API en 404 pour les quatre rôles, l'administrateur de l'instance et sans compte. `/api/console/mcp-*` relève du lot 4 |
| 26-c, partie rmm-server | Même fichier : `org_ai_access` actif en base, sans effet, valeur conservée. `crates/server/tests/profil.rs` : `/mcp` en 404, même avec `RMM_MCP_RESOURCE` |
| 27-c, partie rmm-server | `profil_routes.rs` : page active et lien créés avant l'activation, en 404. La page de la console et le 403 d'une adresse non admise relèvent des lots 4 et 5 |
| 27-g | `crates/server-tasks/tests/campagnes.rs` : campagne antérieure, puis version plus récente publiée, aucun ordre émis. `profil.rs` : routes en 404 dans le vrai serveur, y compris le binaire avec un jeton encore valable ; campagne intacte après deux passages. L'agent est simulé : « il garde sa version » reste à constater sur l'artefact |
| Refus par défaut | `crates/server-api/tests/profil.rs` : les routes montées sont exactement les routes incluses |
| Produit inchangé sans la variable | Mêmes appels servis sans profil (fichiers ci-dessus), contrat OpenAPI engagé inchangé, suites existantes |

**Lot 3, tests du dépôt** (profil construit dans la configuration, agents simulés, vraie base) :

| Essai | Preuve |
|---|---|
| 27-d | `crates/server-gateway/tests/profil.rs` : Linux, macOS, Android et Windows aarch64 refusés, à l'enrôlement comme à la reconnexion ; jeton non consommé, puis utilisé par un agent Windows x86_64 ; refus tracé et borné. `crates/server/tests/profil_agents.rs` : rmm-server transmet le profil de sa configuration |
| 27-f | Mêmes fichiers : un agent simulé qui annonce Windows x86_64 s'enrôle, reçoit un ordre et se reconnecte. L'agent Windows réel reste à essayer sur l'artefact |
| Produit inchangé sans la variable | Les mêmes agents s'enrôlent sans profil (deux fichiers ci-dessus) ; suites existantes de la passerelle inchangées |

**Lot 4, tests du dépôt** (profil construit dans la configuration, MCP et Stripe configurés pour montrer que le profil prime) :

| Essai | Preuve |
|---|---|
| 26-a (console) | `apps/console/tests/integration/profile-routes.spec.ts` : chaque point OAuth et de découverte en 404, sans compte puis connecté, aucun client créé ; clés publiques et jeton d'API conservés. `/mcp` relève de rmm-server (lot 2) |
| 27-b | Même fichier : webhook et facturation en 404, aucun appel à Stripe. `apps/console/tests/unit/profile-routes.spec.ts` : 403 depuis une adresse non admise pour toute route exclue, webhook compris depuis le lot 5 |
| 27-h | Les deux fichiers : formulaires, onboarding et callback en 404, `ALTCHA_HMAC_KEY` et `BREVO_API_KEY` posées |
| IL-c | Les deux fichiers : inscription ouverte, son défi admis, celui des formulaires refusé et l'inverse ; routes des formulaires en 404 |
| Produit inchangé sans la variable | Toute route, incluse ou exclue, atteint son gestionnaire ; mêmes endpoints de Better Auth et mêmes tables ; suites existantes inchangées |

**Lot 5, tests du dépôt** (console : profil construit dans la configuration ; Caddy : vrai fichier du profil, sans la seule
directive qui le déclare incomplet, devant des services simulés) :

| Essai | Preuve |
|---|---|
| 27-j | `apps/console/tests/unit/profile-definition.spec.ts` : exemptions et révision de `cspn.caddy` égales à la définition. `profile-routes.spec.ts` : vrai filtre de la console, 403 sur chaque exemption retirée, MCP configuré compris. `deploy/compose/caddy/test-proxy.sh`, point 8 : mêmes refus dans le vrai Caddy. L'exemption de l'inscription n'existe pas encore |
| 27-b, 27-c (403) | `profile-routes.spec.ts` et `test-proxy.sh` : webhook Stripe, page et liens Android en 403 depuis une adresse non admise |
| P-b | `crates/server-api/tests/profil_divergence.rs` et `apps/console/tests/unit/proxy-profile.spec.ts` : Caddy sans profil ou d'une autre révision, service sans profil ; une entrée, en-tête lu du seul proxy de confiance. `test-proxy.sh` : le client ne choisit pas l'en-tête. L'affichage reste au lot 6 |
| Produit inchangé sans la variable | `profile-routes.spec.ts` : chaque exemption toujours servie hors liste ; `test-proxy.sh`, points 1 à 7 ; aucune entrée sans profil des deux côtés |

**Lot 7, tests du dépôt** (profil construit complet dans les tests, vraie base, vraie bibliothèque OAuth) :

| Essai | Preuve |
|---|---|
| 26-e | `apps/console/tests/integration/profile-prepare.spec.ts` : jetons d'accès et de rafraîchissement, code en attente et consentement refusés dans le profil puis hors de lui ; mêmes lignes en base ; un ancien jeton rejoué ne coupe pas un accès neuf ; limite de `/oauth2/revoke` figée |
| 26-f | Même fichier : session visuelle fermée, demandes en attente et en cours de validation closes et tracées, sans exécution |
| 27-e | `crates/server/tests/profil_agents.rs` : canal d'un agent Linux coupé à l'arrêt, retour refusé dans le profil ; machine et historique conservés |
| P-d | `crates/server/tests/profil_marque.rs` : démarrage refusé sans marque ou pour une autre définition, entrée inscrite une fois, sortie inscrite, jeton antérieur refusé. Fichier de 26-e : aucun droit rétabli après la sortie |
| P-e | Fichier de 26-e : toutes les sessions fermées, reconnexion possible |
| P-f | Même fichier : identifiants des lignes, comptes et parc, identiques avant et après |
| C7 | `crates/server/tests/demarrage.rs` : `RMM_AUDIT_EXPORT_ADDRESS` refusée et nommée, par `serve` et les sous-commandes. `crates/server/src/config.rs` : chaque autre réglage de l'envoi refusé sans l'adresse. Hors du profil : `crates/server/tests/audit_export_e2e.rs` et `crates/server-tasks/tests/audit_export.rs`, inchangés |
| C8 | Fichier de 26-e : entrées en attente comptées et inscrites, file et journal intacts, préparation menée à terme |
| Produit inchangé sans la variable | `crates/server/tests/profil_marque.rs` : ni marque ni trace écrite, jeton ancien admis. `apps/console/tests/unit/profile-gate.spec.ts` : aucun contrôle au démarrage de la console |

**Lot 8, tests du dépôt** (profil construit dans la configuration, clés jetables, vraie base) :

| Essai | Preuve |
|---|---|
| 27-l | `crates/server-api/tests/versions_certifiees.rs` : sans liste, liste altérée, mal signée, plus ancienne, ligne modifiée en base, certificat retiré ; refus tracés, liste précédente conservée. `crates/server/tests/versions_certifiees.rs` : contrôle au démarrage du vrai serveur. L'écran d'installation relève du lot 9 |
| 27-m | Même fichier de l'API : même numéro, empreinte différente, « non certifiée » |
| 27-s | Même fichier : clé remplacée acceptée, clé révoquée refusée même après un numéro très élevé, import sans droit refusé et tracé |
| Format commun à l'outil et au serveur | Liste de référence vérifiée par `tools/release/sign-certified-agents.test.mjs` et `crates/server-core/src/certified_agents/tests.rs` |
| Écran | `apps/console/tests/component/agent-certification.spec.ts` : mentions, date, avertissement après 180 jours, import, refus |
| Produit inchangé sans la variable | Mêmes fichiers : ni mention, ni état, import en 404, aucun contrôle au démarrage, écran sans changement |

Vérifié pour la rédaction de cet ADR, par lecture seule :

- ordre des contrôles d'un jeton de rafraîchissement, suppression de la famille et recherche du consentement, dans le
  paquet exact du fichier de verrouillage ;
- traitement d'une variable vide et d'un import absent, dans les sources de Caddy 2.11.9 ;
- place du contrôle d'admission, motifs de refus, droits PostgreSQL et purges, dans le code du dépôt.

## Conséquences

- Le produit ne change pas pour qui ne pose pas la variable.
- La définition devient une pièce de l'évaluation : la modifier demande une analyse d'impact.
- L'activation coupe le service le temps de la préparation, et chacun se reconnecte.
- Une paire de clés de plus est à garder (choix C1). La procédure et les personnes qui signent et relisent restent à nommer
  avant la première liste.
- Le code des fonctions exclues reste dans les images. Si le CESTI le refuse, il faudra une construction séparée.
- Le produit n'affiche jamais « instance certifiée » : il ne contrôle ni l'hôte, ni l'exploitation, ni le binaire qui tourne
  réellement sur un poste.
