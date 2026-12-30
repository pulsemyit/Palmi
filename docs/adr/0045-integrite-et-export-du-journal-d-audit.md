# ADR 0045 — Intégrité du journal d'audit et export indépendant

- **Statut :** acceptée le 26 décembre 2026 (choix de l'humain, carte c_z6x9vv) : l'état actuel d'abord, puis un
  envoi continu vers un collecteur externe, désactivé par défaut. Cet envoi est **développé depuis le 29 décembre
  2026** (§ « Mise en œuvre de B ») ; il n'est pas revendiqué dans la cible CSPN.
- **Date :** rédigée le 25 décembre 2026, décision le 26
- **Issue :** #77 (CSPN **DOS-15**, épopée #61). Voisines : #22 (rôles PostgreSQL), #76 (garanties annoncées),
  #72 (acteur réel).
- **Complète :** ADR 0011 (journal de l'instance), 0024 (enregistrement du terminal), 0031 (rôles PostgreSQL),
  0034 (conservation et fin de contrat).
- **Base examinée :** `main`, commit `d56a6935` (version déclarée 0.17.24). Les lignes citées sont celles de ce
  commit. Lecture du code ; les essais cités sont ceux du dépôt, pas des résultats sur un artefact candidat.
  Constats confrontés le 27 décembre 2026 aux changements de `main` jusqu'à `5b12290f` (0.17.25).

## Contexte

L'exigence S8 du CDC parlait d'un journal « non répudiable ». L'humain a choisi le 25 décembre 2026 de dire
« journal attribué, sans réécriture » (carte c_gtdij1, #76, qui modifie le CDC) : le journal ne protège pas contre
un administrateur du serveur ou de la base. La cible CSPN l'écrit déjà (FS-08, T-07). Cette ADR fixe jusqu'où le
produit ira, et ce qu'il faudra construire pour le tenir.

### Ce qui existe

| Point | Constat | Référence |
| --- | --- | --- |
| Deux journaux | Un par organisation, un pour l'instance | `0004_ip_audit.up.sql:17`, `0009_audit_instance.up.sql:7` |
| Action du parc et sa trace | Même transaction : l'une n'existe pas sans l'autre | `crates/server-core/src/db.rs:276-296` |
| Action envoyée à un agent (terminal, bureau, fichiers, annulation) | Trace écrite juste après l'envoi, hors transaction : l'envoi ne s'annule pas | `crates/server-relay/src/lib.rs` (`open`), `routes/files.rs:140` |
| Refus et lectures sensibles | Écrits à part. Un refus non inscrit reste un refus ; la lecture du journal *Security* échoue si elle ne peut pas être tracée | `crates/server-api/src/auth.rs:152`, `routes/eventlogs.rs` |
| Actions de compte de la console | Trace écrite **après** l'action. En cas d'échec, erreur `AUDIT_WRITE_FAILED` pour l'administration de l'instance, ligne d'erreur dans la sortie du conteneur pour le reste | `apps/console/server/lib/auth.ts:818-912` |
| Modification d'une entrée | Refusée par un déclencheur, que le propriétaire des tables peut retirer (ADR 0031) | `0004_ip_audit.up.sql:34-43`, `0017_enregistrement_terminal.up.sql:55` |
| Suppression d'une entrée | Aucune route ne le permet ; seules les purges ci-dessous suppriment. Les services et l'administrateur de la base en gardent le pouvoir | ADR 0031, « Limites » |
| Rétention | 365 jours, de 1 à 3 650, purge horaire inscrite au journal de l'instance | `crates/server-core/src/config.rs:123`, `crates/server-tasks/src/conservation.rs` |
| Fin de contrat | À J+30, le journal de l'organisation est supprimé avec ses données, même récent | `crates/server-core/src/repo/retention.rs:178`, ADR 0034 |
| Horloge | Celle de la base pour `rmm-server`, celle du processus pour la console | `0004_ip_audit.up.sql:20`, `apps/console/server/lib/rmm-schema.ts:103` |
| Export | Aucun à cette date (depuis : § « Mise en œuvre de B »). L'API rend des pages ; la sauvegarde de la base contient le journal | `crates/server-api/src/routes/audit.rs:20` |

### Actions sans trace, ou tracées ailleurs

- Déconnexion, changement d'organisation active, nom et image du compte : non tracés, avec leur raison dans le
  code (`apps/console/server/lib/audit.ts:207-211`). La question posée par #76 sur ce point reste ouverte.
- Réinitialisation du mot de passe avec un lien : la demande du lien et l'annulation des autres liens en attente
  n'ont pas d'entrée propre. Jusqu'à la version 0.17.29, l'entrée `user.password.reset` ne nommait pas le compte de
  façon sûre. Depuis, une réussite a pour cible le compte dont le mot de passe a changé, un échec n'en nomme aucun.
  L'entrée va toujours au journal de l'instance, avec un acteur inconnu : le lien prouve l'accès à une boîte aux
  lettres, pas une identité. Le compte connecté dans ce navigateur, s'il y en a un, est en détail (`sessionUserId`) :
  le journal de son organisation ne reçoit donc pas l'identifiant d'un compte qui peut lui être étranger (choix de
  l'humain, carte c_doy7rj).
- Compte créé (`admin.create-user`) ou session fermée (`admin.revoke-user-session`) par un administrateur de l'instance :
  jusqu'à la version 0.17.30, la cible inscrite était l'administrateur. Depuis, une réussite a pour cible le compte
  visé, un échec n'en nomme aucun. Les entrées déjà écrites ne sont pas réécrites.
- Autres actions de la console sans cible connue (création d'organisation ou invitation refusée, organisation absente de
  la demande, client MCP non vérifié, webhook refusé, connexion ou inscription en échec, refus d'adresse au consentement
  MCP, écriture refusée pendant une session d'agent IA ou sous l'identité d'un membre) : jusqu'à la version 0.17.31, la
  cible inscrite pouvait être le compte connecté, parfois sous un autre type. Depuis, elle est vide. Seules les actions qui portent sur le compte connecté le
  désignent, par une liste explicite (`OWN_ACCOUNT_PATHS`, `apps/console/server/lib/audit.ts`) : une action ajoutée sans
  y être inscrite a une cible vide. Les entrées déjà écrites ne sont pas réécrites.
- Lecture du journal d'audit lui-même : non tracée.
- Requête sans jeton valable (401) et refus de la liste d'IP de la console : journal du processus seulement.
- Changement de la durée de rétention : c'est une variable d'environnement, donc un geste de l'exploitant. La
  valeur appliquée figure désormais dans chaque entrée de purge.
- Arrêt brutal (coupure, `SIGKILL`) : une session ouverte garde son entrée d'ouverture sans entrée de fin.
  Rien ne la clôt au redémarrage.
- Déplacements, clics et contenu d'un bureau à distance : jamais enregistrés ; seul le terminal l'est.

### Corrigé avec cette ADR

Ces défauts ne demandaient aucun choix d'architecture. Chacun a son essai de non-régression.

| Défaut | Correction | Essai |
| --- | --- | --- |
| Une ouverture de session à distance abandonnée par le client pouvait perdre sa trace et son enregistrement | Trace, enregistrement et surveillance dans une tâche que l'abandon n'interrompt pas | `crates/server-relay/src/tests.rs` : `une_ouverture_abandonnee_par_le_client_garde_ses_traces_et_son_enregistrement` |
| Même défaut pour l'annulation d'une exécution | Idem ; une lecture en échec n'empêche plus la trace | `crates/server-api/tests/executions.rs` : `une_annulation_abandonnee_par_le_client_reste_auditee` |
| Même défaut pour la validation et la fin d'une session d'agent IA | Idem | `crates/server-api/tests/ai_desktop.rs` : `une_validation_abandonnee_par_le_client_garde_ses_traces` |
| À l'arrêt du serveur, la fin des sessions pouvait ne pas être inscrite | Le serveur attend ces écritures, 10 s au plus (5 s avant #418), et signale un dépassement | `tests.rs` : `l_arret_attend_les_traces_de_fin_dans_un_delai_borne` ; `crates/server/tests/terminal_e2e.rs` : `l_arret_du_serveur_inscrit_la_fin_des_sessions_ouvertes` |
| À l'arrêt, la fin d'un transfert en cours attendait le résultat de l'agent plus longtemps que le serveur n'attendait le relais | La fin est inscrite tout de suite, résultat `unknown` s'il n'est pas arrivé (#415) | `tests.rs` : `l_arret_inscrit_la_fin_d_un_transfert_sans_attendre_l_agent` |
| Un suivi d'exécution ouvert (SSE) ou une requête longue pouvait retarder la suite de l'arrêt sans limite | Les suivis se terminent à l'arrêt ; l'écouteur opérateur ferme les connexions restantes après 10 s (#415) | `crates/server-api/tests/executions.rs` : `l_arret_du_serveur_termine_les_flux_de_suivi` ; `crates/server/src/operator.rs` : `l_arret_ferme_les_requetes_encore_en_cours_apres_la_borne` |
| Les tâches détachées de l'API qui écrivent une trace n'étaient pas attendues à l'arrêt | Suivies avec les fins de session, 10 s au plus en tout (#415, #418) | `crates/server-api/tests/` : `l_arret_attend_la_trace_d_une_annulation`, `l_arret_attend_la_trace_d_un_echange_de_fichiers`, `l_arret_attend_la_fin_d_une_session_d_agent_ia`, `l_arret_attend_une_validation_en_cours` |
| Un lancement de script interrompu (client parti, arrêt du serveur) pouvait laisser des ordres non envoyés, sans échec inscrit avant le délai | L'envoi est une tâche suivie : chaque ordre part, ou sa machine est marquée hors ligne tout de suite (#418) | `crates/server-api/tests/executions.rs` : `un_lancement_abandonne_par_le_client_va_a_son_terme_avant_l_arret` |
| La clôture d'un enregistrement (10 s) pouvait durer plus que l'attente de l'arrêt (5 s) | Clôture 8 s, attente 10 s ; l'arrêt entier reste borné à 20 s (#418) | `tests.rs` : `l_arret_attend_un_enregistrement_lent_a_clore` ; `crates/server/src/lib.rs` : `les_delais_d_arret_sont_coherents` |
| Une règle de purge en échec arrêtait les suivantes et effaçait le bilan de ce qui était déjà supprimé | Chaque règle est tentée ; le bilan compte tout, avec l'issue `failure` | `crates/server-tasks/tests/conservation.rs` : `une_regle_en_echec_n_efface_ni_les_autres_ni_le_bilan_de_la_purge` |
| Deux en-têtes secrets restaient dans le journal d'accès du proxy | Retirés | `apps/console/tests/unit/caddyfile-log.spec.ts` ; `deploy/compose/caddy/test-proxy.sh` |

## Adversaires

| Adversaire | Aujourd'hui | Avec l'envoi continu activé |
| --- | --- | --- |
| Utilisateur de l'application, administrateur d'organisation ou d'instance compris | **Couvert** : aucune route ne modifie ni ne supprime une entrée, et la durée de rétention ne se règle pas depuis l'application | Couvert |
| Agent ou poste compromis | **Couvert** pour le journal des autres organisations. Ce qu'il rapporte sur lui-même n'est pas une preuve | Idem |
| Service compromis (`rmm-server` ou console) | Non couvert | Entrées déjà exportées : altération **détectable**. Entrées suivantes : non couvert, le service peut mentir ou se taire |
| Administrateur de la base ou de l'hôte | Non couvert : supposé de confiance (H-01) | Idem ligne précédente |
| Administrateur du RMM **et** du collecteur | Non couvert | Non couvert : les deux rôles doivent être tenus par des personnes différentes |

Conséquence pour les textes : « non répudiable » n'est tenable dans aucun cas. La formule retenue, « journal
attribué, sans réécriture », décrit l'état actuel et reste vraie ensuite. « Altération détectable après export » ne
pourra s'y ajouter que pour une installation où l'envoi continu est éprouvé et activé. Le CDC et le site relèvent de #76, pas de cette ADR.

## Modèle visé

La décision du 26 décembre porte sur le modèle de confiance et le mode d'export. Le schéma et les règles ci-dessous
sont le point de départ du développement ; ce qui a été construit est au § « Mise en œuvre de B ».

### Événement

| Champ | Aujourd'hui | Cible |
| --- | --- | --- |
| Identifiant | `id` par table | Identifiant unique et stable, le même dans l'interface et à l'export |
| Date | `occurred_at`, deux horloges | `occurred_at`, plus la date d'enregistrement donnée par la base |
| Auteur réel | `actor_kind`, `actor_id` | Inchangé |
| Personne représentée | Détail `impersonatedUserId` | Champ du schéma exporté |
| Organisation | `organization_id`, absente du journal de l'instance | Inchangé |
| Machine | Cible, ou détail `machine_id` | Champ du schéma exporté |
| Action, cible, résultat, IP | Présents | Inchangé |
| Paramètres | `details` ; jamais la valeur d'un paramètre secret | Inchangé. Le texte des scripts y figure en entier : le collecteur doit être protégé comme la base |
| Corrélation | `session_id`, `job_id` ou `request_id` dans `details`, selon l'action | Champ unique, qui relie la demande, l'ordre et le résultat |
| Version du schéma | Absente | Présente |

### Règles de l'export

- **Pas de trou silencieux.** L'ordre des `id` n'est pas celui des validations : deux transactions simultanées
  peuvent se valider dans l'ordre inverse, et une transaction annulée laisse un `id` vide. Lire « après le
  dernier `id` » peut donc oublier une entrée. L'export ne lit que les transactions antérieures à la plus
  ancienne encore ouverte (`pg_snapshot_xmin`), puis pose son propre numéro, continu.
- **Pas de doublon ambigu.** Livraison « au moins une fois » ; l'identifiant stable permet au destinataire
  d'écarter une répétition.
- **Horloge.** Hôte synchronisé (H-07). L'écart entre la date de l'événement et celle de la réception révèle une
  dérive ou un retard.
- **Rétention.** Une entrée non exportée n'est pas purgée, sauf à l'échéance d'une fin de contrat (§ « Mise en œuvre de B »). La copie exportée a sa propre durée, fixée par le
  destinataire. En fin de contrat, elle survit à J+30 : c'est à prévoir dans l'accord de sous-traitance.
- **Panne.** L'export ne bloque ni une action ni l'écriture locale. Le retard se voit (âge de la plus ancienne
  entrée non exportée) et déclenche une alerte.
- **Alertes.** Retard d'export, trou de numérotation, échec d'écriture d'audit, `terminal.recording.degraded`,
  purge en `failure`, `audit.denials_throttled`.
- **Secrets.** Mêmes règles que le journal : ni jeton, ni cookie, ni URL à capacité, ni valeur d'un paramètre
  secret.

## Options

| | A. Administrateur de confiance | B. Export continu vers un collecteur tiers | C. Chaîne d'empreintes scellée |
| --- | --- | --- | --- |
| Principe | Aucun export dans le produit. L'exploitant relève le journal et range la copie ailleurs | `rmm-server` envoie chaque entrée à un collecteur (syslog sur TLS, RFC 5425) tenu par une autre personne | Chaque entrée porte l'empreinte de la précédente. Un sceau périodique est déposé hors de l'hôte |
| Revendication | Celle de la cible actuelle | Toute altération d'une entrée déjà exportée est détectable, et l'original reste lisible | Une altération antérieure au dernier sceau est détectable, sans retrouver l'original |
| Fenêtre sans protection | Tout l'intervalle entre deux relevés | Le retard d'export | L'intervalle entre deux sceaux |
| À développer | Rien | File d'export, client TLS et son secret, réglages, mesures, alertes, guide | Migration, écriture en série des entrées, dépôt des sceaux, outil de vérification |
| Coût d'exploitation | Relevés à tenir | Un collecteur et une seconde personne responsable | Un dépôt externe et une vérification régulière |
| Effet sur le dossier CSPN | Aucun | Une interface sortante et un secret de plus à évaluer | Un mécanisme cryptographique de plus à évaluer |
| Limite principale | Dépend de la discipline de l'exploitant | Le contenu du journal sort du serveur | Écrire en série ralentit les actions simultanées ; un journal effacé ne se reconstitue pas |

B et C peuvent se cumuler. C seule ne répond pas au critère de #77 qui compare l'interface au collecteur.

## Décision

Réponse de l'humain, le 26 décembre 2026 (carte c_z6x9vv) : « L'état actuel d'abord, puis un envoi continu vers un
collecteur externe, désactivé par défaut. » Soit **A maintenant, puis B**. C n'est pas retenue.

- **Maintenant (A).** L'administrateur du serveur et de la base est supposé de confiance (H-01). L'exploitant fait
  des relevés à la main et les garde hors du serveur (guide d'administration, § 7.2). C'est déjà ce que dit la cible
  CSPN : le dossier n'attend aucun développement.
- **Ensuite (B).** Envoi continu, désactivé par défaut. Il apporte la preuve utile en cas de litige : l'original,
  chez quelqu'un d'autre. Le protocole est lu par les collecteurs courants, sans agent propre au produit.
- **Revendication.** Celle de B n'entre dans la cible qu'après les essais ci-dessous, et seulement pour une
  installation où l'envoi est activé.
- **C** ajouterait de la cryptographie et de la contention pour une preuve plus faible que B.

## Précisé avant de développer B

Réponses de l'humain :

- **Qui tient le collecteur** (carte c_20lhs9) : l'exploitant de chaque instance, par une personne distincte de celle
  qui administre le serveur et la base.
- **Portée** (carte c_rp2dbe) : un seul collecteur pour toute l'instance.

## Mise en œuvre de B

Guide : [envoi du journal d'audit](../exploitation/envoi-du-journal-d-audit.md). Code :
`crates/server-core/src/audit_export.rs` (file, contenu, comparaison), `crates/server-tasks/src/audit_export.rs`
(transport), migration `0036_export_audit`.

- **File écrite avec l'entrée.** Un déclencheur, inactif par défaut, met chaque entrée en file dans sa propre
  transaction. Il remplace la lecture par `pg_snapshot_xmin` prévue plus haut : même garantie pour les
  validations dans le désordre, et la file ne dépend pas des numéros de transaction, qui ne survivent pas à la
  restauration d'un vidage. Les écritures de la console y passent aussi, sans changement de son code.
- **Numéro posé après la validation**, enregistré avant l'envoi : la suite est continue, et une répétition porte le même
  numéro et le même contenu. Une entrée disparue avant son envoi garde son numéro, avec `kind: missing`.
- **Base restaurée : nouvelle suite de numéros.** Sans elle, un même numéro désignerait deux entrées. Un disque
  ramené en arrière sans reprise PostgreSQL ne se reconnaît pas : la comparaison le montre.
- **Confirmation par la fermeture TLS.** Syslog n'a pas d'accusé. Un lot tient dans une connexion et ne quitte la
  file qu'après le `close_notify` du collecteur, que la RFC 5425 (§ 4.4) lui impose. Cela prouve la réception, pas
  l'écriture sur disque. Un collecteur non conforme sur ce point reçoit les mêmes lots sans fin, et le
  retard se voit. Écarté : tenir une écriture TCP réussie pour une réception, ce qui perd des entrées en silence.
- **Première activation : tout l'historique présent part.** Après une désactivation, l'envoi reprend où il s'était
  arrêté.
- **Activation sans blocage.** Poser le déclencheur demande un verrou bref sur les deux journaux. L'activation
  y renonce après 500 ms et réessaie : c'est elle qui attend, jamais une action.
- **Purge.** Une entrée en attente est gardée au-delà de sa rétention, tant que son organisation est active ou que
  l'échéance de sa fin de contrat n'est pas atteinte.
- **Fin de contrat pendant une panne.** Décision de l'humain (carte c_32bcvu, 29 décembre 2026) : « Les effacer à 30
  jours, avec une trace du nombre perdu ». À l'échéance (J+30 par défaut), les entrées non envoyées sont effacées avec
  les autres données. Leur nombre est inscrit au journal de l'instance, dans l'entrée `organization.data_purged`
  (`audit_entries_not_exported`), par la même transaction : ni effacement sans trace, ni trace sans effacement.
  Aucun contenu n'y figure, seulement l'identifiant de l'organisation, déjà gardé avec la fin de contrat. La trace a la
  durée du journal de l'instance et part elle aussi au collecteur. Les lignes de la file restent : le collecteur
  reçoit leurs numéros avec `kind: missing`, sans trou. Le nombre compte les entrées **sans confirmation** ; un lot reçu
  juste avant l'effacement, mais pas encore confirmé, y est inclus.
- **Entrée toujours refusée** (#447). Syslog n'a pas de refus : le collecteur coupe la connexion, comme en panne. Un lot
  en échec est renvoyé message par message, et ceux qui échouent laissent passer les autres. Un refus ne compte que si
  le message échoue seul, qu'un autre est ensuite confirmé, puis qu'il échoue encore ; délais dépassés, connexions et
  négociations impossibles ne comptent pas. Au troisième passage de ce genre, l'entrée est mise de côté : gardée en file
  avec son numéro, signalée par une métrique et par `instance.audit_export.entry_set_aside`, réessayée toutes les heures
  et au démarrage. Aucune table ni colonne ne s'ajoute : cette trace suffit à retrouver l'entrée au démarrage. Restant en
  file, elle suit la purge et la fin de contrat comme toute entrée en attente. Écarté : la retirer de la file, ce qui
  l'aurait sortie du nombre inscrit à la fin de contrat. **Limite :** sans refus explicite, une panne partielle peut passer pour
  un refus. Exemple : un collecteur réparti dont un nœud est en panne, si la même entrée tombe sur ce nœud à trois passages
  pendant que les autres nœuds confirment. Rien n'est perdu : elle repart à l'essai horaire. Une trace de mise de côté
  refusée à son tour n'en crée pas d'autre ; la métrique et le journal du serveur la signalent. Plus de 200 entrées refusées à la suite, sans aucune entrée acceptée entre elles, passent
  pour une panne et retiennent les suivantes, avec l'alerte de retard.
- **Alertes.** Le produit expose les métriques ; les règles sont proposées dans le guide (non-objectif : pas de
  supervision). Le trou de numérotation ne se constate que chez le collecteur, ou par la comparaison.
- **Comparaison** : `rmm-server compare-audit`.

## Essais de B

Avec un collecteur TLS de test. Références : `T` = `crates/server-tasks/tests/audit_export.rs`, `S` =
`crates/server/tests/audit_export_e2e.rs` (vrai serveur, vrai agent).

| Essai | Où |
| --- | --- |
| 1 | `T` : `essai_1_meme_echantillon_malgre_des_validations_dans_le_desordre` |
| 2 | `T` : `essai_2_une_panne_du_collecteur_ne_perd_rien_et_se_voit`, `essai_2_un_lot_non_confirme_repart_a_l_identique`, `la_fin_de_contrat_efface_les_entrees_non_envoyees_et_garde_leur_nombre`, `la_fin_de_contrat_n_annonce_aucune_perte_si_le_collecteur_revient_avant_l_echeance`, `la_fin_de_contrat_n_annonce_aucune_perte_quand_l_envoi_est_desactive`, `la_fin_de_contrat_n_efface_rien_sans_sa_trace` |
| 2, message toujours refusé (#447) | `T` : `une_entree_toujours_refusee_est_mise_de_cote_et_les_autres_partent`, `des_entrees_refusees_a_la_suite_n_arretent_pas_l_envoi`, `une_trace_de_mise_de_cote_refusee_n_en_cree_pas_une_autre`, `une_panne_ne_met_aucune_entree_de_cote`, `apres_une_longue_panne_sans_confirmation_la_reprise_est_immediate`, `la_fin_de_contrat_efface_et_compte_une_entree_mise_de_cote` |
| 3 | `T` : `essai_3_une_entree_modifiee_ou_supprimee_en_base_est_signalee` |
| 4 | `T` : `essai_4_les_traces_attendues_sont_des_deux_cotes` ; `S` : `essai_4_ce_que_l_arret_du_serveur_inscrit_arrive_au_collecteur` |
| 5 | `T` : `essai_5_aucun_secret_temoin_n_arrive_chez_le_collecteur` |

**Collecteurs courants**, essai fait une fois à la main le 30 décembre 2026 (job Sève `j_my9qrrwol4ye`), hors de la CI :
rsyslog 8.2504 et syslog-ng 4.8.1, paquets de Debian 13, certificat client exigé. Les deux répondent au `close_notify`.
Limite de taille relevée : un message de 1,5 Mo et les suivants arrivent, comparaison sans écart. Réglages d'origine :
syslog-ng refuse le message, qui est mis de côté ; rsyslog le coupe et confirme, ce que seule la comparaison montre.

Énoncé :

1. Même échantillon dans l'interface et chez le collecteur, sans doublon ni trou, avec des transactions
   simultanées validées dans le désordre.
2. Collecteur arrêté puis relancé : reprise complète, alerte pendant la panne, aucune entrée purgée avant export, sauf à
   l'échéance d'une fin de contrat, où leur nombre est inscrit.
3. Entrée supprimée ou modifiée en base par son administrateur : écart signalé par la comparaison.
4. Action réussie, refusée, faite sous l'identité d'un membre, expirée, puis arrêt du serveur : traces attendues
   des deux côtés.
5. Aucun secret témoin chez le collecteur.
