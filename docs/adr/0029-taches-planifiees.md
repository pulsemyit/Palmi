# ADR 0029 — Tâches planifiées : scripts récurrents et rattrapage des machines hors ligne

- **Statut :** acceptée
- **Date :** 7 décembre 2026
- **Tâche Sève :** `t_mxd5kpkddhsm` (issue #98)
- **Points du CDC :** §4.3 mécanisme 6 (exécution de commandes, tâche ponctuelle) et mécanisme 11
  (planificateur, stub vide dans la référence), lot 2 critère 5, S8 (journalisation), §7.5 (test C3)

## Contexte

Lancer un script de la bibliothèque à intervalle régulier (mises à jour chaque jour, contrôle de
conformité chaque semaine) obligeait le script à créer lui-même une tâche planifiée Windows, un launchd ou
un timer systemd sur le poste : le RMM n'en voyait ni les résultats ni les échecs. Le planificateur
(`crates/server-tasks`) ne servait que les déploiements de paquets. La référence n'a rien à étudier :
`taskmanager.js` est un stub vide (CDC §4.3 mécanisme 11).

Deux contraintes déjà en place :

- **Lot 2 critère 5** : une exécution lancée à la main ne met **rien** en file ; une machine hors ligne
  est marquée `offline` à la création de l'ordre.
- Le délai d'une exécution courait de la **création** de l'ordre (`command_jobs.created_at`).

Une tâche récurrente doit au contraire attendre le retour d'un poste éteint ou en veille.

## Options

1. **Planifier sur le poste (tâche planifiée Windows, launchd, systemd).** Écarté : c'est la situation
   actuelle (rien de visible côté RMM), et le moteur de planification serait dans l'agent (N9 en esprit).
2. **Réutiliser les déploiements** (cibles figées, simultanéité, relance). Écarté : un déploiement est
   un objet ponctuel ; son modèle (paquet, version, tentatives) ne porte ni script ni récurrence, et ses
   cibles sont figées à la création.
3. **Une tâche planifiée côté serveur dont chaque passage est une exécution ordinaire (retenu).**

## Décision

- **Ressource `rmm.scheduled_tasks`** (migration 0025) : script de la bibliothèque, groupe **ou**
  sélection de machines, contexte explicite, récurrence cron, fuseau IANA, délai de rattrapage (0 à
  7 jours), délai d'exécution, fenêtre de maintenance facultative, active ou suspendue. API
  `/scheduled-tasks` (lecture : `view_machines` ; écriture : `run_commands`, comme le lancement d'un
  script), auditée (`scheduled_task.create|update|delete`). Suspendre sans rien changer d'autre et
  supprimer demandent `run_commands` **au rôle seul**, « scripts » coupé ou non (ADR 0026). Cette
  suspension ne revérifie ni le script ni les cibles : une tâche dont le script a reçu un paramètre
  secret, ou dont une machine a quitté le parc, s'arrête toujours. La modifier ou la réactiver refait
  tous les contrôles (#464).
- **Récurrence : cron à cinq champs, écrit ici** (`crates/server-core/src/cron.rs`, sans nouvelle
  dépendance : `jiff` et sa base de fuseaux embarquée y sont déjà). Règle cron « jour du mois **ou**
  jour de la semaine » quand les deux sont restreints. Heure inexistante (passage à l'heure d'été) :
  glisse après le saut ; heure ambiguë (retour à l'heure d'hiver) : servie une fois. Au plus un passage
  toutes les 5 minutes (refus à la saisie).
- **Chaque passage est une exécution ordinaire** (`command_jobs`, `command_results`) : sortie, code de
  retour, durée, troncature, suivi et historique comme une exécution lancée à la main, provenance
  `scheduled_task_id`, auteur `system:scheduled_task`, audit `scheduled_task.run` (texte intégral du
  script, comme `command.run`). Le corps du script est **recopié au passage** ; les machines visées sont
  résolues **au passage** (une machine entrée dans le groupe est servie au passage suivant).
- **Rattrapage : nouvel état de résultat `queued`**, que seul le planificateur crée. Au passage, chaque
  machine active est `queued` ; à chaque tour du planificateur (10 s), les machines
  **jointes** (agent connecté, machine active), fenêtre de maintenance de la tâche ouverte, passent
  `pending` (réservation en base, puis envoi) ; un envoi refusé les remet en attente. Au bout du délai de
  rattrapage (compté depuis le déclenchement du passage : un délai nul sert encore, dans ce même
  tour, les machines en ligne), `offline` avec le motif que le serveur connaît (#464) : machine pas vue
  de tout le délai ; machine connectée, mais fenêtre de maintenance fermée à la fin du délai ; sinon un
  texte neutre (machine vue puis repartie, désactivée, planificateur arrêté). Modifier une tâche sans toucher à sa
  récurrence, à son fuseau ni à son activation garde le passage prévu. Le passage suivant clôt les attentes du précédent (« remplacé »).
  Le lot 2 critère 5 est inchangé pour les exécutions lancées à la main.
- **Le délai d'exécution court de l'envoi** (`command_results.dispatched_at`) : l'échéance des
  exécutions sans fin rapportée se calcule depuis `coalesce(dispatched_at, created_at)`.
- **Un passage, une exécution.** La tâche est verrouillée et son prochain passage avancé dans la même
  transaction que la création de l'exécution : deux tours qui se croisent, ou un redémarrage, ne créent
  jamais deux exécutions pour le même passage.
- **Gestes d'une tâche (#460).** *Lancer maintenant* (`POST /scheduled-tasks/{id}/run`, `run_commands`,
  « scripts » active) crée un passage par le même chemin que le planificateur (cibles résolues, script
  recopié, attentes du précédent remplacées, rattrapage), **au nom de la personne** (auteur de
  l'exécution, audit `scheduled_task.run` marqué `manual`) : c'est ce qui le distingue d'un passage
  planifié, sans colonne nouvelle. Le prochain passage et la suspension ne changent pas, une tâche
  suspendue se lance (pour l'essayer). Il part tout de suite aux appareils en ligne. La tâche est
  verrouillée et une seconde demande dans les 60 s rend le passage déjà créé (`200`, `created: false`).
  Hors de la fenêtre de maintenance : `409 window_closed` avec la prochaine ouverture, rien n'est créé
  (contrairement à un passage planifié, qui attend). Rattrapage d'au moins une minute, pour qu'un
  rattrapage nul ne close pas un appareil entre la création et l'envoi. Ce n'est pas une exécution
  lancée à la main au sens du lot 2 critère 5 (`POST /executions`, qui ne met rien en file).
  *Suspendre* et *Reprendre* (`…/suspend`, `…/resume`) n'écrivent que l'activation : une modification
  faite entre-temps par un autre membre est gardée. Une suspension (cette route, ou une modification
  qui désactive la tâche) clôt les envois en attente dans la même transaction, leur nombre audité ; un
  script déjà envoyé n'est pas arrêté, et un passage lancé à la main sur une tâche déjà suspendue part.
  La déduplication ignore un passage annulé ou antérieur à la dernière modification de la tâche ou de son script. Suspendre est permis au rôle seul, reprendre
  revérifie tout. *Dupliquer* est un geste de la console : le formulaire de création, prérempli et
  suspendu. Une tâche n'enregistre aucune valeur de paramètre, la copie n'a donc rien de secret à
  reprendre.
- **Passages sautés, audités (`scheduled_task.skip`)** : fonctionnalité « scripts » coupée pour
  l'organisation (la portée système du planificateur ne passe pas par `OrgScope::can`, la vérification
  est donc faite au passage, ADR 0026) ; serveur arrêté au-delà du délai de rattrapage (aucun rattrapage
  en rafale : le prochain passage est calculé depuis l'instant présent) ; aucune machine active visée.
- **Références protégées.** Script, groupe et fenêtre d'une tâche ne se suppriment pas (`409`) ; une
  tâche supprimée garde ses exécutions passées, ses attentes sont closes.

## Test réel

- `crates/server-core/src/cron.rs` (tests unitaires) : fuseau, listes, intervalles, pas, noms, règle
  « l'un ou l'autre », 28 mars et 31 octobre 2027 à Paris, date impossible, 29 février, période minimale.
- `crates/server-tasks/tests/taches_planifiees.rs` (job `rust-db`, vraie base) : un passage, une
  exécution sous deux tours concurrents ; rattrapage à T+3 h et délai compté depuis l'envoi ; clôture au
  bout du rattrapage ; fenêtre de maintenance ; groupe résolu au passage et remplacement des attentes ;
  fonctionnalité coupée et passage manqué ; suspension, reprise, annulation, suppression ; saisies
  refusées ; motif d'un passage non envoyé selon sa cause.
- `crates/server-api/tests/fonctionnalites.rs` : suspension et suppression au rôle seul, « scripts »
  coupé ; suspension d'une tâche devenue invalide.
- `apps/console/tests/component/scheduled-tasks.spec.ts` : gestes proposés au rôle seul ; un appareil
  que la console n'a pas pu lire reste visé et visible.
- #460 : `crates/server-tasks/tests/taches_planifiees.rs` (demandes simultanées, un seul passage ;
  fenêtre fermée, rattrapage nul, refus), `crates/server-api/tests/taches_planifiees_gestes.rs` (envoi,
  auteur, modification d'un autre membre gardée), `fonctionnalites.rs` (« scripts » coupé).
- Cloisonnement : `crates/server-core/tests/c3_etancheite.rs` (table `scheduled_tasks`, attentes d'une
  autre organisation) et `crates/server-api/tests/c3_http.rs` (routes `/scheduled-tasks`,
  `GET /executions?scheduled_task_id=`) ; matrice des droits dans `crates/server-api/tests/roles.rs`.

## Conséquences

- Le suivi en direct (SSE) d'une exécution ne compte pas les machines `queued` : il se termine quand les
  machines envoyées ont fini ; un envoi plus tardif se lit dans le détail de l'exécution.
- L'annulation d'une exécution clôt aussi ses attentes (`cancelled`, sans agent à prévenir). Les machines
  déjà servies sont prévenues toutes, lues par lots de 1 000 : un passage sur un groupe peut en viser plus
  (issue #463).
- Paramètres de script (issue #97) : une exécution planifiée ne peut pas porter de secret (sa valeur
  n'est jamais conservée). La planification d'un script qui déclare un paramètre secret ou sans valeur
  par défaut sera refusée quand les paramètres seront intégrés.
