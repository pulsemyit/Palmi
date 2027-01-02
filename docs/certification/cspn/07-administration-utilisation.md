# Guide d'administration et d'utilisation sécurisées

| Métadonnée | Valeur |
| --- | --- |
| Référence | RMM-CSPN-ADMIN-001 |
| Révision / date | 0.6 — 31 décembre 2026 (trace d'un export du journal d'audit à partir de la 0.17.33, § 7.2) ; 0.5 — 30 décembre 2026 (cible vide d'une entrée de la console, § 7.1) ; 0.4 — 30 décembre 2026 (envoi continu du journal : ce qui est publié en 0.17.30 et ce qui vient ensuite, § 7) ; 0.3 le 27 décembre 2026 (journaux et traces, DOS-15 / #77) |
| État | Projet : matrice et règle d'enrôlement approuvées (§ 2.5), points « à compléter » ouverts, parcours à rejouer par un tiers sur les artefacts candidats (§ 11) |
| Base | Version 0.17.24, commit 442640e3, plus les correctifs de #72 (acteur réel au journal, aucune modification sous l'identité d'un membre sauf la révocation d'un client MCP, connexion récente pour les rôles et les invitations), livrés dans la 0.17.25, et ceux de #77 (traces d'une session interrompue, de l'arrêt et de la purge, § 7), à livrer dans la version suivante |
| Pilote proposé | Exploitation et responsable sécurité |

## 1. Responsabilités et limites

| Personne | Ce qu'elle fait | Ce qu'elle ne fait pas |
| --- | --- | --- |
| Exploitant | Accès SSH au serveur : installation, CLI, transfert de machine, sauvegarde, reprise | N'agit pas sous un compte nominatif : la CLI est tracée `system:cli`, avec un motif |
| Administrateur de l'instance | Comptes, création d'organisations, versions des agents, journal de l'instance | N'a **aucun droit** dans une organisation dont il n'est pas membre |
| Propriétaire (`owner`) | Tout dans son organisation, dont la facturation, la suppression et les autres propriétaires | N'agit pas hors de son organisation |
| Administrateur (`admin`) | Membres, machines, réglages, journaux | Ni facturation, ni suppression de l'organisation, ni action sur un propriétaire |
| Technicien (`technician`) | Interventions, scripts, paquets, enrôlement | Ni droits, ni réglages, ni journal d'audit |
| Lecteur (`viewer`) | Consultation du parc et des journaux d'événements hors *Security* | Aucune action |

Un poste distant, ses fichiers, son écran et ses réponses sont des entrées non fiables.

Contexte retenu pour la préparation, à confirmer par le responsable du périmètre : agent Windows x86_64 seul, auto-hébergement seul, fonctions IA exclues du profil évalué. Les fonctions exclues doivent être réellement désactivées et testées.

Dans tout le guide, **« à compléter »** marque une décision que ce document ne prend pas.

## 2. Droits applicatifs

### 2.1 Matrice des capacités (rmm-server)

20 capacités et 4 rôles, relevés dans [authz.rs](../../../crates/server-core/src/authz.rs). La colonne « Interrupteur » nomme la fonctionnalité d'organisation qui coupe la capacité (§ 2.3).

| Capacité | Permet | Owner | Admin | Technicien | Lecteur | Interrupteur |
| --- | --- | --- | --- | --- | --- | --- |
| `view_machines` | Parc, inventaire, groupes, exécutions et leurs sorties, déploiements, tâches planifiées, état des réglages | Oui | Oui | Oui | Oui | — |
| `read_event_logs` | Journaux d'événements hors *Security*, export compris | Oui | Oui | Oui | Oui | Journaux |
| `run_commands` | Commandes, lecture des scripts, tâches planifiées, demandes IA | Oui | Oui | Oui | Non | Scripts |
| `manage_scripts` | Bibliothèque de scripts | Oui | Oui | Oui | Non | Scripts |
| `open_terminal` | Terminal distant | Oui | Oui | Oui | Non | Terminal |
| `remote_control` | Bureau distant | Oui | Oui | Oui | Non | Prise en main |
| `transfer_files` | Parcourir, créer, supprimer, transférer | Oui | Oui | Oui | Non | Fichiers |
| `manage_packages` | Paquets, fenêtres de maintenance, déploiements | Oui | Oui | Oui | Non | Paquets |
| `install_patches` | Correctifs Windows | Oui | Oui | Oui | Non | Paquets |
| `manage_enrollment` | Jetons d'enrôlement et liens de téléchargement de l'agent | Oui | Oui | Oui | Non | — |
| `manage_machines` | Désactiver, réactiver, retirer, changer de groupe ; groupes et consentement ; campagnes de mise à jour des agents | Oui | Oui | Non | Non | — |
| `read_security_log` | Journal *Security* | Oui | Oui | Non | Non | Journaux |
| `view_audit` | Journal d'audit, enregistrements de terminal | Oui | Oui | Non | Non | — |
| `manage_ip_allowlist` | Liste d'IP, lecture comprise | Oui | Oui | Non | Non | — |
| `manage_members` | Membres (exercé par la console, § 2.2) | Oui | Oui | Non | Non | — |
| `manage_ai_access` | Accès des agents IA | Oui | Oui | Non | Non | — |
| `manage_terminal_recording` | Enregistrement du terminal | Oui | Oui | Non | Non | — |
| `manage_download_page` | Page publique de téléchargement | Oui | Oui | Non | Non | — |
| `manage_features` | Interrupteurs de l'organisation | Oui | Oui | Non | Non | — |
| `manage_billing` | Facturation | Oui | Non | Non | Non | — |

Réservés à l'administrateur de l'instance, quel que soit son rôle dans l'organisation : déposer et retirer une version d'agent, lire le journal et l'état de l'instance.

### 2.2 Matrice des actions de compte (console)

Relevée dans [access.ts](../../../apps/console/shared/access.ts), [auth.ts](../../../apps/console/server/lib/auth.ts) et [member-admin.ts](../../../apps/console/server/lib/member-admin.ts).

| Action | Owner | Admin | Technicien | Lecteur | Garde supplémentaire |
| --- | --- | --- | --- | --- | --- |
| Renommer l'organisation | Oui | Oui | Non | Non | Marqueur interne non modifiable |
| Supprimer l'organisation | Oui | Non | Non | Non | Refusé tant que le parc n'est pas vide |
| Inviter, annuler une invitation | Oui | Oui | Non | Non | Inviter un administrateur ou un propriétaire : connexion de moins de 15 minutes ; un propriétaire : propriétaire seul |
| Changer un rôle | Oui | Oui | Non | Non | Connexion de moins de 15 minutes ; nommer ou rétrograder un propriétaire : propriétaire seul |
| Retirer un membre | Oui | Oui | Non | Non | Connexion de moins de 15 minutes ; un propriétaire : propriétaire seul |
| Désactiver, réactiver, exiger un nouveau mot de passe | Oui | Oui | Non | Non | Connexion de moins de 15 minutes ; jamais sur soi-même ; un propriétaire : propriétaire seul |
| Réinitialiser le second facteur | Oui | Oui | Non | Non | Mêmes gardes ; refusé si le compte est partagé avec une autre organisation ou administrateur de l'instance |
| Déconnecter les sessions | Oui | Oui | Non | Non | Jamais sur soi-même ; un propriétaire : propriétaire seul ; même refus pour un compte partagé |
| Exiger le second facteur, envoyer un lien de mot de passe | Oui | Oui | Non | Non | Jamais sur soi-même ; un propriétaire : propriétaire seul. Liens : 3 envois au plus par 10 minutes, par administrateur et par personne visée |
| Facturation | Oui | Non | Non | Non | — |
| Créer une organisation, administrer les comptes de l'instance | Non | Non | Non | Non | Administrateur de l'instance seul |

« Connexion de moins de 15 minutes » : se reconnecter, ou saisir un code TOTP sur la session ouverte. Au-delà, le serveur refuse (`403 REAUTH_REQUIRED`) et l'écran propose de confirmer son identité.

Gardes communes : une requête n'agit que sur l'organisation **active** ; l'organisation garde toujours un propriétaire actif ; une organisation résiliée ou une appartenance désactivée ne s'ouvre plus.

**Sous l'identité d'un membre** : un administrateur de l'instance peut ouvrir la console comme un membre (par l'API ; aucun écran ne le propose). Il y consulte. Le serveur refuse toute modification (`403 IMPERSONATION_FORBIDDEN`), quel que soit le rôle du membre représenté : membres, rôles, invitations, réglages de l'organisation, facturation, profil, mot de passe et second facteur du membre. **Seule exception : retirer l'accès d'un client MCP (outil d'IA) connecté au compte du membre.** Ce retrait est inscrit au journal de l'instance (`mcp_client.revoke`) au nom de l'administrateur réel. Lire, changer d'organisation active, se connecter, se déconnecter et revenir à son compte restent possibles : ces gestes ne modifient que sa propre session. Aucun jeton d'API n'est délivré : aucune action sur une machine n'est possible. Pour agir, l'administrateur se fait donner un rôle dans l'organisation et utilise son propre compte.

### 2.3 Fonctions conditionnelles

- **Six interrupteurs par organisation**, tous activés par défaut : prise en main, terminal, scripts, fichiers, paquets, journaux d'événements ([ADR 0026](../../adr/0026-fonctionnalites-par-organisation.md)). Ils s'appliquent à tous les rôles, propriétaire compris. Le refus est `403 feature_disabled` ; un refus de rôle est `403 forbidden`.
- **Couper empêche de lancer, jamais d'arrêter** : annuler une exécution, un déploiement ou une demande IA, suspendre ou supprimer une tâche planifiée, annuler un redémarrage prévu depuis la fiche d'un appareil restent permis au rôle qui en a la capacité. Pour ce dernier cas, le serveur n'accepte que le script d'annulation fixe de la console, tant que le redémarrage est prévu.
- **Rien n'est annulé d'office** : un déploiement déjà créé se poursuit après la coupure. Une tâche planifiée saute ses passages tant que « Scripts » est coupé.
- **Liste d'IP** de l'organisation : contrôlée avant le rôle. **Accès IA** : coupé par défaut ; à laisser coupé dans le profil proposé.

### 2.4 Écarts entre la console et le serveur

Aucun droit accordé par un côté et refusé par l'autre n'a été trouvé. Points à connaître :

| Constat | Conséquence |
| --- | --- |
| Les écrans masquent les actions ; seul le serveur décide | Un bouton absent n'est pas une preuve de refus |
| L'état des réglages (fonctionnalités, accès IA, enregistrement) est lisible par tout membre | Voulu : chacun sait s'il est enregistré. Seule la liste d'IP est masquée au technicien et au lecteur |
| « Connexion de moins de 15 minutes » mesure la fraîcheur de la session, pas l'usage d'un second facteur | Ne pas présenter ce contrôle comme une preuve de second facteur (#68) |
| Les sorties d'exécution sont lisibles par le lecteur | Ne pas afficher de secret dans un script |

### 2.5 Règles approuvées

Décisions de l'humain responsable du projet, relayées par son agent local le 24 décembre 2026, sans validation directe de sa part dans l'outil de suivi. La trace écrite signée reste à joindre au dossier.

| Sujet | État actuel du produit | Règle approuvée |
| --- | --- | --- |
| Matrice § 2.1 et § 2.2 | Appliquée par le serveur | Les quatre rôles gardent leurs droits actuels |
| Enrôlement par le technicien | Permis ; jeton de 30 jours et 10 000 usages au plus | Autorisé, avec un jeton valable 7 jours au plus |

La durée de 7 jours est une règle d'organisation : le produit ne l'impose pas, la personne qui crée le jeton la choisit.

Simples conseils, sans valeur de règle : créer un jeton par intervention, limiter ses usages au nombre de postes, le révoquer à la fin et revoir de temps en temps les jetons actifs.

### 2.6 Preuves des refus

Les refus sont vérifiés par appel HTTP direct, sans passer par un écran :

| Couche | Essai | Ce qui est vérifié |
| --- | --- | --- |
| rmm-server | [roles.rs](../../../crates/server-api/tests/roles.rs) | Chaque route du contrat OpenAPI pour les 4 rôles ; une route ajoutée sans droit déclaré fait échouer l'essai ; refus audités |
| rmm-server | [fonctionnalites.rs](../../../crates/server-api/tests/fonctionnalites.rs) | Interrupteurs, fermeture des sessions, arrêt après coupure |
| Console | [matrice-roles.spec.ts](../../../apps/console/tests/integration/matrice-roles.spec.ts) | Actions du § 2.2 pour les 4 rôles : réponse, état relu en base, refus audité ; administration de l'instance refusée au propriétaire |
| Console | [impersonation.spec.ts](../../../apps/console/tests/integration/impersonation.spec.ts) | Sous l'identité d'un membre : chaque route de modification refusée, état inchangé en base, refus audité ; une seule exception, figée par l'essai ; lecture et retour permis |
| Console | [mcp-oauth.spec.ts](../../../apps/console/tests/integration/mcp-oauth.spec.ts) | Cette exception : client MCP réellement révoqué, administrateur réel au journal, réussite comme échec |
| Console | [member-admin.spec.ts](../../../apps/console/tests/integration/member-admin.spec.ts) | Effets et gardes de chaque action sur un membre |

Ces essais tournent sur un banc automatisé. Ils ne remplacent pas TEST-10 du [plan de recette](08-plan-evaluation-et-recette.md), à exécuter sur les artefacts candidats.

## 3. Comptes et authentification

Le mot de passe compte 12 caractères au moins. Le second facteur (TOTP) existe, mais le produit ne l'impose pas à un rôle : un administrateur l'exige membre par membre. La liste d'IP n'est pas un second facteur.

### 3.1 Arrivée

1. Faire valider le rôle et l'organisation par leur responsable ; noter la référence de la demande.
2. Utilisateurs › inviter, avec le rôle le plus faible qui convient. L'invitation vaut 7 jours.
3. Vérifier l'identité de la personne par un canal déjà connu. Elle choisit elle-même son mot de passe.
4. Action « Exiger la double authentification » sur le membre : tant qu'elle n'est pas activée, le compte ne peut rien faire d'autre.
5. La personne range ses codes de secours hors du poste. Contrôler dans la liste des membres que le facteur est actif.

### 3.2 Changement de droits

1. Changer le rôle dans Utilisateurs. Si la connexion date de plus de 15 minutes, la console demande de confirmer son identité.
2. Pour une baisse de droits, déconnecter aussi les sessions du membre.
3. Revoir ce que la personne a créé (§ 3.3, étape 3).
4. Contrôler l'entrée `member.role.update` au journal d'audit.

### 3.3 Départ

1. **Désactiver l'accès** du membre. Si le compte n'appartient qu'à cette organisation, ses sessions, ses appareils de confiance et ses accès OAuth sont coupés. S'il est partagé, seules ses sessions ouvertes sur cette organisation le sont.
2. Un jeton d'API déjà émis reste accepté 5 minutes, plus 10 secondes de tolérance. Une session ouverte (terminal, bureau, fichiers) s'arrête à son renouvellement, dans la même borne. rmm-server refuse tout jeton de plus de 5 minutes ([ADR 0040](../../adr/0040-rotation-et-revocation-des-cles-de-jetons.md)). **Cette borne est déduite du code, pas mesurée ; le délai à inscrire dans la cible est à compléter (#67).** En urgence, ne pas l'attendre : § 4.6.
3. Revoir ce qui survit à la personne : jetons d'enrôlement, liens de téléchargement, tâches planifiées, déploiements et exécutions en cours. **Une tâche planifiée continue après le départ de son auteur** : la reprendre, la suspendre ou la supprimer.
4. Changer les secrets que la personne connaissait (comptes de service, mots de passe inscrits dans des scripts).
5. Contrôler `member.disable` au journal, puis retirer le membre quand les vérifications sont closes.

Effets d'une révocation sur les sessions, les commandes en cours, les tâches planifiées et les actions IA déjà validées ; cas du serveur injoignable : état actuel et orientations retenues dans l'[ADR 0043](../../adr/0043-revocation-des-droits-en-cours.md). **Ces orientations ne sont pas encore dans le produit** : appliquer ce guide jusque-là (#67).

### 3.4 Second facteur perdu

| Situation | Ce qui existe aujourd'hui |
| --- | --- |
| La personne a un code de secours | Elle se connecte avec, puis régénère ses codes et enrôle un nouveau facteur |
| Membre d'une seule organisation | Un propriétaire ou un administrateur vérifie son identité, puis « Réinitialiser la double authentification » : facteur et codes supprimés, sessions coupées, nouvel enrôlement obligatoire. Un propriétaire ne peut être traité que par un autre propriétaire |
| Compte partagé entre organisations, ou administrateur de l'instance | Action refusée dans l'organisation. **Aucune opération dédiée n'existe au niveau de l'instance** : compte de remplacement (§ 3.5) |

Vérification d'identité exigée et personnes habilitées : **à compléter (#68)**.

### 3.5 Compte de secours

État du produit : pas de compte de secours intégré, ni de commande qui réinitialise un mot de passe ou un second facteur. L'exploitant peut créer un compte neuf depuis le serveur, sans passer par la console ni par la liste d'IP ([guide d'installation](../../exploitation/installation.md), CLI `console-admin`) :

- `admin create` : un nouvel administrateur de l'instance ;
- `org add-member --role owner` : un nouveau propriétaire dans une organisation qui n'en a plus de joignable ;
- `ip-allowlist list|add|remove|clear` : lever un verrouillage par liste d'IP.

Le mot de passe se donne par fichier protégé ou entrée standard, jamais en argument. Chaque commande est auditée avec un motif. Un accès SSH au serveur vaut donc un accès d'administration : le protéger au même niveau.

Après usage : enrôler un second facteur sur le compte créé, traiter l'ancien compte, retirer le compte de remplacement, noter l'incident.

**À compléter (#68)** : opérations qui redemandent un code, second facteur du lecteur, durée d'inactivité, les deux personnes du secours, lieu de conservation des accès et fréquence de l'exercice.

## 4. Opérations sur les machines

### 4.1 Avant toute action

1. Vérifier l'organisation active, puis le nom et l'identifiant du poste.
2. Noter la référence d'intervention et le résultat attendu.
3. Choisir l'outil le moins puissant, et le contexte utilisateur plutôt que système quand il suffit.

### 4.2 Avant une prise en main

1. Contrôler le mode de consentement du groupe : `prompt` (demande), `notify` (information) ou `none` (rien). Seuls propriétaire et administrateur le changent. Mode retenu et exceptions : **à compléter** ; recommandation : `prompt` pour les postes occupés, `none` seulement pour les machines sans utilisateur.
2. Prévenir la personne ; lui faire fermer ce qui ne concerne pas l'intervention.
3. Vérifier le bandeau d'enregistrement du terminal. **Le bureau et les fichiers ne sont pas enregistrés** : seules leur ouverture, leur fermeture et leurs opérations sont auditées.
4. Fermer la session à la fin. Par défaut, une session dure 8 heures au plus et se ferme après 1 heure sans saisie ; ces valeurs sont provisoires.

### 4.3 Avant une exécution de masse

Une exécution ou un déploiement vise 1 000 machines au plus. **Le produit ne demande pas de seconde validation.**

1. Script ou paquet d'origine connue ; version et paramètres notés ; aucun secret dans le texte ni dans la sortie.
2. Essai sur une machine, puis sur un petit groupe représentatif ; contrôler les résultats.
3. Préférer un déploiement avec fenêtre de maintenance et simultanéité réduite à une exécution immédiate.
4. Garder l'écran de l'exécution ouvert et savoir qui annule (§ 4.6).

### 4.4 Transfert d'une machine vers une autre organisation

Opération de l'exploitant, sur le serveur ; aucune route de l'API ne l'expose.

1. Accord des deux organisations.
2. Annuler les exécutions et déploiements qui visent la machine ; attendre la fin de ceux qui tournent.
3. Désactiver la machine dans l'organisation d'origine ; contrôler qu'elle est déconnectée.
4. Lancer `transfer-machine` ([guide du serveur](../../exploitation/serveur.md)). La commande refuse une machine active et une organisation cible résiliée. Les travaux encore en attente sont clos.
5. Contrôler `machine.transfer_out` et `machine.transfer_in` dans les deux journaux.
6. Vérifier le groupe d'arrivée et son consentement, puis réactiver.

L'inventaire suit la machine ; l'historique des exécutions reste à l'organisation d'origine.

### 4.5 Désactivation et retrait d'une machine

| | Désactiver | Retirer du parc |
| --- | --- | --- |
| Usage | Perte, vol, suspicion, transfert | Fin de vie |
| Connexion | Coupée, reconnexion refusée | Coupée, reconnexion refusée |
| Nouveaux ordres et téléchargements | Refusés | Refusés |
| Travaux en attente | **Conservés** : les annuler si la machine doit être réactivée | Clos |
| Données | Conservées | Inventaire effacé, historique conservé |
| Retour | Réactiver | Réenrôler l'agent : il devient une nouvelle machine |

La désactivation n'efface rien sur le poste et n'arrête pas de façon garantie un processus déjà lancé. Pour un poste volé, changer aussi les secrets qu'il contenait.

### 4.6 Arrêt d'urgence

Qui : propriétaire ou administrateur ; un technicien peut annuler une exécution ou un déploiement.

| À arrêter | Geste | Ce qu'il ne fait pas |
| --- | --- | --- |
| Terminal, bureau, fichiers | Couper l'interrupteur dans Paramètres › Politiques : les sessions de l'organisation se ferment aussitôt | N'annule aucune commande |
| Exécution | Annuler l'exécution | L'ordre part aux machines connectées seulement, et n'est pas renvoyé à une machine injoignable : la désactiver |
| Déploiement de paquet | Annuler le déploiement ; l'arrêt est redemandé aux agents injoignables | Un agent ancien ou un gestionnaire de paquets déjà lancé peut aller au bout |
| Correctifs Windows | Annuler : les machines en attente ne reçoivent rien | Une installation commencée va au bout |
| Tâches planifiées | Suspendre la tâche, annuler le passage en attente, **puis** couper « Scripts » si besoin | Une fois « Scripts » coupé, la tâche peut encore être suspendue ou supprimée, mais plus modifiée ni réactivée ; ses passages sont sautés. Suspendre n'arrête pas un passage déjà déclenché |
| Une machine | La désactiver | Voir § 4.5 |
| Un compte | Désactiver l'accès, puis couper l'interrupteur concerné sans attendre l'expiration du jeton | Voir § 3.3 |
| Toute l'instance | Exploitant : arrêter le service `rmm-server` ; plus aucun ordre ne part | Sort des processus déjà lancés sur les postes : **à compléter (#67)** |

La résiliation d'une organisation (`org end-contract`) **n'est pas un arrêt d'urgence** : elle ferme l'accès des membres, mais les agents restent connectés et les tâches planifiées tournent. Seul l'enrôlement d'un nouvel appareil est refusé (#443).

Après l'arrêt : lire les résultats machine par machine, car « annulé » ne prouve pas que rien ne s'est exécuté.

## 5. Terminal, scripts, paquets et bureau distant

Ne lancer que des scripts et paquets dont l'origine, la version, les paramètres et le périmètre sont identifiés. Le journal doit permettre de retrouver les paramètres réellement exécutés, même si la bibliothèque est modifiée ensuite (#58).

### 5.1 Enregistrement du terminal

Activé par défaut, réglable par le propriétaire ou l'administrateur. **Tout ce qui est tapé est enregistré, mots de passe compris** : informer les techniciens et ne pas saisir de secret. Seuls propriétaire et administrateur relisent ; chaque lecture est auditée (`terminal.recording.read`).

### 5.2 État dégradé

L'enregistrement peut devenir incomplet. L'écran le marque comme tronqué, le journal porte `terminal.recording.degraded` avec sa cause, et `terminal.close` porte `recording_truncated`.

| Cause | Effet sur la session | Conduite |
| --- | --- | --- |
| `queue_full`, `database_error`, `create_failed` | Continue, enregistrement incomplet ou absent | Fermer la session, prévenir l'exploitant (base, disque), ne rouvrir qu'après correction |
| `output_limit` (20 Mio de sortie) | Continue ; les saisies restent enregistrées | Rouvrir une session si la trace complète est nécessaire |
| `input_limit` (4 Mio de saisie) | Session fermée | Utiliser un transfert de fichier plutôt qu'un collage |

Si le poste du technicien perd sa connexion pendant l'ouverture, la session garde son entrée d'ouverture, son enregistrement et son entrée de fin. À l'arrêt normal du serveur, la fin des sessions ouvertes est inscrite avec le motif « arrêt du serveur ». Après un arrêt brutal, une session peut rester sans entrée de fin : la rapprocher de l'heure de l'incident.

Recommandation : contrôler ces événements chaque jour, et noter les gestes à la main tant que l'état dure. Si une session non enregistrée est inacceptable, couper l'interrupteur « Terminal » jusqu'au rétablissement : le produit ne bloque pas la session de lui-même.

## 6. Accès MCP/IA

Pour la première configuration proposée, les accès IA restent désactivés jusqu'à validation du périmètre. Une absence de menu ou une variable RMM_MCP_RESOURCE vide ne prouve pas la fermeture du serveur d'autorisation OAuth : elle se vérifie par TEST-26.

Si une variante est retenue, l'approbation doit identifier la personne, l'organisation, la machine, le client OAuth, la nature de l'action, ses paramètres et sa durée. Les contrôles doivent être appliqués côté serveur à chaque étape pertinente. La personne approuve depuis un poste qui n'est pas sous le contrôle de l'agent IA (#49).

Pour tout arrêter : couper « Accès des agents IA » dans Paramètres › Politiques ; les sessions IA de bureau se ferment. Une commande déjà validée s'annule comme une exécution (§ 4.6). Une décision produite par une IA ne tient jamais lieu de contrôle de sécurité déterministe.

## 7. Journaux et alertes

### 7.1 Consulter

| Trace | Qui | Où |
| --- | --- | --- |
| Audit de l'organisation, refus compris | Propriétaire, administrateur | Écran Audit ; `GET /api/v1/audit`, filtres par action, acteur, cible, résultat, dates et canal |
| Audit de l'instance (connexions, comptes) | Administrateur de l'instance | `GET /api/v1/instance/audit` |
| Enregistrements de terminal | Propriétaire, administrateur | Écran des enregistrements |
| Journaux d'événements d'un poste | Tous ; *Security* : propriétaire, administrateur | Fiche de la machine |

Une action faite par un administrateur de l'instance sous l'identité d'un membre porte l'administrateur réel comme acteur dans tous les journaux de la console, refus compris ; le membre représenté figure en détail (`impersonatedUserId`). Le début et la fin sont inscrits au journal de chaque organisation du membre (#6). Chaque modification refusée sous cette identité (§ 2.2) laisse une entrée `auth.impersonation.denied`, avec la route et l'action demandées.

**Entrées écrites par la version 0.17.24 ou une version antérieure** : pour une action sur le compte d'un membre ou la révocation d'un client MCP, l'acteur inscrit est le membre représenté et l'administrateur réel n'est que dans le détail `impersonatedBy` ; un refus opposé pendant une session d'agent IA n'y mentionne pas l'administrateur. Ces entrées ne sont pas réécrites. Une entrée qui porte `impersonatedBy` sans `impersonatedUserId` est de ce type : lire l'administrateur dans `impersonatedBy`.

**Mot de passe réinitialisé avec un lien** : l'entrée `user.password.reset`, réussie ou refusée, est toujours au **journal de l'instance**, jamais à celui d'une organisation.

- **Acteur** : inconnu (`unknown`), même si une personne est connectée dans ce navigateur. Le lien prouve l'accès à la boîte aux lettres, pas l'identité de qui l'utilise.
- **Cible** : le compte dont le mot de passe a changé ; vide si la réinitialisation est refusée.
- **Détail `sessionUserId`** : le compte connecté dans ce navigateur, s'il y en a un. Ce n'est ni l'acteur établi, ni forcément le compte réinitialisé.

Dans les entrées écrites par la version 0.17.29 ou une version antérieure, l'acteur et la cible sont le compte connecté dans ce navigateur, qui peut être un autre que le compte réinitialisé, et l'entrée est au journal de son organisation active ; sans session, l'acteur est inconnu et la cible est vide. Ne pas s'y fier : rapprocher l'entrée de la connexion suivante. Ces entrées ne sont pas réécrites.

**Compte créé ou session fermée par un administrateur de l'instance** : dans les entrées `admin.create-user` et `admin.revoke-user-session`, l'acteur est l'administrateur.

- **Cible, action réussie** : le compte créé, ou le compte dont la session est fermée. Elle est vide si la session n'existait déjà plus.
- **Cible, action refusée ou en échec** : vide. Le jeton de la session n'est jamais écrit.

Dans les entrées de ces deux actions écrites par la version 0.17.30 ou une version antérieure, la cible est l'administrateur lui-même. Ne pas s'y fier : pour une création, rapprocher l'heure de l'entrée de la date de création du compte ; pour une session fermée, le compte n'est inscrit nulle part. Ces entrées ne sont pas réécrites. Les comptes créés par l'outil d'amorçage en ligne de commande ne sont pas concernés.

**Cible vide dans une entrée de la console** : la cible n'était pas connue. Le compte connecté n'est inscrit comme cible, faute d'une autre, que pour une action sur lui-même : mot de passe, second facteur, codes de secours, ses propres sessions et, dans un refus, son profil. Quand la cible est vide, il se lit dans l'acteur ou, sous l'identité d'un membre, dans le détail `impersonatedUserId`.

Dans les entrées écrites par la version 0.17.31 ou une version antérieure, la cible des cas suivants peut être le compte connecté, à tort ; ces entrées ne sont pas réécrites :

- création d'organisation ou invitation refusée, demande qui ne nomme pas l'organisation (modification, facturation) ;
- client MCP refusé ou non vérifié, autorisation MCP refusée par une liste d'adresses IP (`mcp_client.ip_denied`) ;
- webhook refusé, connexion ou inscription en échec alors qu'une session était ouverte ;
- écriture refusée pendant une session d'agent IA (`auth.ai_session.denied`) ou sous l'identité d'un membre (`auth.impersonation.denied`).

Un identifiant de compte sous un type de cible `organization`, `invitation`, `oauth_client` ou `webhook` est de cette origine : lire l'acteur, et tenir la cible pour inconnue.

**Ce que le journal ne contient pas.** À dire à qui lit un relevé :

| Absent du journal d'audit | Où le chercher |
| --- | --- |
| Déconnexion, changement d'organisation active, nom et image du compte | Nulle part |
| Compte visé par une réinitialisation refusée | Nulle part : un lien inconnu, expiré ou déjà utilisé n'établit aucun compte. L'entrée `user.password.reset` en échec donne l'heure, l'adresse et le motif, sans cible |
| Demande de lien « mot de passe oublié » | Un envoi raté : sortie de `console`. La demande elle-même : nulle part |
| Annulation des liens de réinitialisation en attente | Pas d'entrée propre : elle suit tout mot de passe changé, réinitialisé ou imposé. Un échec : sortie de `console` |
| Lecture du journal d'audit lui-même | Journal d'accès du proxy : adresse et heure, pas la personne |
| Requête sans connexion valable ; refus de la liste d'IP par la console | Journaux du proxy et de la console |
| Changement de la durée de rétention | Registre de l'exploitant (§ 10) ; la durée appliquée figure dans chaque entrée `instance.retention.purge` |
| Contenu d'un bureau à distance, clics et frappes d'une personne | Nulle part : seuls l'ouverture, les arrivées, les départs et la fin sont tracés |

Une action de compte (console) est inscrite **après** avoir été faite. Si l'écriture échoue, une action d'administration de l'instance renvoie l'erreur `AUDIT_WRITE_FAILED` ; pour les autres, seule la sortie du conteneur `console` porte la ligne `[audit] écriture impossible`. Conserver cette sortie et la surveiller.

### 7.2 Exporter

- **Journaux d'événements d'un poste** : export CSV ou JSON, audité.
- **Enregistrement de terminal** : une ligne JSON par événement, par l'API.
- **Journal d'audit de l'organisation, en CSV** : « Exporter (CSV) » de l'écran **Événements**, avec les filtres affichés, toutes les pages, 50 000 entrées et 64 Mio au plus ; au-delà, aucun fichier. L'export, réussi ou en échec, est lui-même inscrit (`audit.export`). À partir de la 0.17.33, il l'est avant l'envoi du fichier : un résultat réussi dit que le fichier est prêt et que son envoi commence, pas qu'il est arrivé ; un envoi coupé ajoute une seconde entrée, en échec (`audit.export_interrupted`). Le journal de l'instance ne s'exporte pas ainsi.
- **Données de l'organisation** : « Exporter » de **Paramètres › Organisation › Général**, propriétaire seul, connexion de moins de 15 minutes. Un fichier ZIP ; ni mot de passe, ni clé, ni jeton, ni contenu des sessions de terminal. Un export à la fois par organisation. Le début est inscrit avant l'envoi (`organization.export_start`), puis la fin (`organization.export`) ou l'interruption (`organization.export_interrupted`). Décision : [ADR 0051](../../adr/0051-export-des-donnees-d-une-organisation.md).
- **Journal d'audit, envoi continu** : vers un collecteur externe, **désactivé par défaut** et hors de la configuration évaluée ; il sera interdit dans le profil certifié ([17](17-inventaire-variantes-exclues.md), DM-15). Activation, contenu et comparaison : [envoi du journal d'audit](../../exploitation/envoi-du-journal-d-audit.md).
- **Journal d'audit, sans envoi continu** : la sauvegarde de la base contient le journal. Pour un dossier, faire un relevé à la main :
  1. choisir une période **terminée** depuis au moins une heure, une action en cours pouvant encore écrire ;
  2. exporter la période en CSV depuis la console, sans filtre d'action ni de résultat (journal de l'instance : lire toutes les pages de l'API, 200 entrées au plus par page) ;
  3. noter la période, la date et l'auteur du relevé, et la version du serveur ;
  4. calculer l'empreinte SHA-256 des fichiers et la remettre à une personne qui n'administre pas le serveur ;
  5. ranger le relevé hors du serveur.

  Ce relevé prouve l'état du journal **au moment où il est fait**, pas ce qui a pu être retiré avant. Un numéro d'entrée absent n'est pas une anomalie à lui seul : une opération annulée en consomme un.

Conservation par défaut : 365 jours pour l'audit et les enregistrements ([conservation](../../exploitation/conservation.md)). Relever ce qui doit durer davantage avant l'échéance. **En fin de contrat, le journal de l'organisation est supprimé 30 jours après la résiliation, même récent** : faire le relevé avant. Si l'envoi continu est activé et le collecteur en panne à cette date, la 0.17.30 garde les entrées non envoyées jusqu'à leur envoi, puis les supprime. À partir de la version suivante (dans `main`, pas encore publiée), elles sont supprimées aussi à l'échéance ; leur nombre, sans leur contenu, reste au journal de l'instance (`organization.data_purged`, champ `audit_entries_not_exported`).

### 7.3 Limites et alertes

Le journal est **attribué, sans réécriture** : aucune route de l'application ne modifie ni ne supprime une entrée. Cela ne le rend pas inviolable face à la personne qui administre la base ou l'hôte, ni face à un service compromis : le guide la suppose de confiance (H-01). Par défaut, seul un relevé remis à une autre personne et gardé hors du serveur (§ 7.2) échappe à sa portée. L'envoi continu vers un collecteur externe, s'il est activé et si ce collecteur est tenu par une **autre personne**, rend détectable l'altération d'une entrée déjà envoyée ; il ne protège pas d'un service compromis qui ment avant l'envoi ([ADR 0045](../../adr/0045-integrite-et-export-du-journal-d-audit.md)).

Le produit n'envoie aucune alerte sur son journal. À surveiller par l'exploitant :

| Signal | Où | Conduite |
| --- | --- | --- |
| `[audit] écriture impossible` | Sortie de `console` | Vérifier la base ; noter l'action, son auteur et l'heure au registre |
| `terminal.recording.degraded` | Audit de l'organisation | § 5.2 |
| `audit.denials_throttled` | Audit de l'organisation | Refus trop nombreux pour être tous inscrits : chercher leur origine |
| `instance.retention.purge` avec l'issue `failure`, ou une valeur `retention_days` inattendue | Audit de l'instance | Lire le journal de `rmm-server` ; confirmer le changement de réglage |
| « des fins de session n'ont pas pu être inscrites » | Sortie de `rmm-server`, à l'arrêt | Relever les sessions ouvertes sans entrée de fin |
| `rmm_db_errors_total` ou `rmm_audit_write_failures_total` en hausse | Métriques | Vérifier la base |
| Envoi continu activé, après la 0.17.30 : `organization.data_purged` avec `audit_entries_not_exported` | Audit de l'instance | Des entrées d'une organisation résiliée ont été supprimées sans avoir été envoyées : noter le nombre au registre et rétablir le collecteur |
| Envoi continu activé, après la 0.17.31 : `rmm_audit_export_set_aside` au-dessus de 0, `instance.audit_export.entry_set_aside` | Métriques ; audit de l'instance | Le collecteur refuse une entrée : corriger sa limite de taille, puis redémarrer `rmm-server` ([guide](../../exploitation/envoi-du-journal-d-audit.md)) |
| Envoi continu activé : `rmm_audit_export_oldest_pending_timestamp_seconds` ancien, `rmm_audit_export_missing_total` en hausse | Métriques | Vérifier le collecteur, puis comparer ([guide](../../exploitation/envoi-du-journal-d-audit.md)) |

Ajouter des seuils pour les reconnexions anormales, les changements de privilège et les exécutions de masse. Garder l'hôte synchronisé (H-07) : `rmm-server` date ses entrées avec l'horloge de la base, la console avec la sienne.

Aucun secret ne doit figurer dans un journal. Le proxy livré retire jetons, cookies, clés d'invitation, liens à capacité et en-têtes secrets de son journal d'accès. Un autre proxy placé devant la console doit appliquer la même règle, en-têtes de réponse compris. Le texte des scripts lancés et ce qui est tapé dans un terminal sont, eux, conservés : ne pas y saisir de secret.

### 7.4 Limites ouvertes et mesures temporaires

État relevé le 23 décembre 2026, complété le 25 pour les issues de traçabilité (#7, #20, #22, #24, #28 à #30, #32, #58). Toutes sont **fermées** sauf **#22, rouverte** : la correction est dans le code, la recette sur les artefacts candidats n'est pas faite.

| Issue | Dans le code | Reste ouvert | Mesure applicable maintenant |
| --- | --- | --- | --- |
| #2 Transfert de machine | Travaux en attente clos, machine désactivée exigée | Recette avec un travail en cours | Suivre l'ordre du § 4.4 : annuler et attendre avant de transférer |
| #6 Action sous une autre identité | Acteur réel dans tous les journaux de la console, toute modification refusée sauf la révocation d'un client MCP, pas de jeton d'API | Recette de bout en bout ; choix par organisation (#68) | Réserver cette fonction au support, avec référence d'intervention ; pour les anciennes entrées, § 7.1 |
| #7, #29 Fichiers : trace des modifications et des parcours | Issue inscrite même si le client abandonne la requête | Recette de bout en bout | Relever `file.*` après une intervention |
| #17 Désactivation pendant une connexion | État relu après l'inscription de l'agent | Recette sur poste réel | Contrôler que la machine reste hors ligne après désactivation |
| #18 Téléchargements d'une machine désactivée | Refusés | Recette sur poste réel | Désactiver plutôt que seulement déconnecter |
| #20 Secrets dans les journaux d'accès | Jetons et liens à capacité masqués ; deux en-têtes ajoutés par #77 | Revue sur les artefacts candidats, proxy de l'exploitant compris | § 7.3 |
| #22 Rôles PostgreSQL (**ouverte**) | Installation Compose : trois rôles, ni `rmm-server` ni le rôle de la console pour le parc n'ont de droit sur les comptes (commit `23860b33`, postérieur à la réouverture) | Base managée à rôle unique : séparation non appliquée (ADR 0031, « Limites ») ; clôture de l'issue à revoir | Suivre l'installation Compose ; réserver l'accès à la base ; tenir des relevés hors du serveur (§ 7.2) |
| #24, #32 Actions de compte et refus | Chemins modifiants tracés ou déclarés sans trace ; refus classés `denied` | Écriture après l'action (§ 7.1) | Surveiller `[audit] écriture impossible` |
| #28 Arrivées et départs des spectateurs | Arrivée refusée si elle ne peut pas être tracée ; départ inscrit au mieux | Recette à deux techniciens | Comparer `*.join` et `*.leave` |
| #30 Purge de rétention | Exécutée chaque heure et inscrite ; une règle en échec n'arrête plus les autres | Recette d'une purge planifiée | § 7.3 |
| #49 Indépendance de l'approbation humaine (IA) | Console gelée pendant une session IA de bureau | Recette avec une session réelle | Garder les fonctions IA coupées ; sinon, approuver depuis un autre poste |
| #51 Taille des enregistrements | Plafonds par session, relecture en flux | Mesure de la taille cumulée en recette | Surveiller l'espace disque de la base |
| #55 Trace des troncatures | Événement d'audit et marque visible | La session continue sans trace complète | § 5.2 |
| #57 Arrêt après coupure d'une fonctionnalité | Annulation permise au rôle seul | Recette avec un travail en cours | Annuler les travaux avant de couper (§ 4.6) |
| #58 Paramètres réellement exécutés | Paramètres et valeurs précédentes d'une version de paquet inscrits | Recette d'une relance après modification | Lire l'entrée de l'exécution, pas la bibliothèque |

Issues ouvertes qui bornent ce guide : **#22** (rôles PostgreSQL), **#67** (révocation), **#68** (second facteur, secours) et **#77** (intégrité et envoi du journal : envoi continu publié en 0.17.30, désactivé par défaut ; points à corriger avant une première activation dans [#447](https://github.com/pulsemyit/Palmi/issues/447)).

## 8. Maintenance et mise à jour

Suivre la [gestion de configuration](10-configuration-et-livraison.md) et la [politique de vulnérabilités](11-vulnerabilites-et-maintenance.md). Installer le serveur avant les agents, conformément au comportement de compatibilité documenté. Conserver une capacité de restauration contrôlée.

Un retour arrière fonctionnel destiné à réparer un binaire défaillant est distinct d'une autorisation permanente d'installer n'importe quelle ancienne version. La politique de versions admises et d'exceptions de récupération doit être définie avec l'éditeur. Aucun plancher de version de sécurité n'est actuellement garanti par le contrôleur des agents de bureau ; le retour volontaire à une version antérieure fait partie du comportement décrit dans l'ADR 0007. Ne pas annoncer un refus technique d'une ancienne version avant son implémentation et sa preuve.

Une nouvelle version n'hérite pas automatiquement d'un éventuel certificat. Afficher la version réellement installée et sa correspondance avec le périmètre évalué.

## 9. Réponse à incident

En cas de suspicion : conserver les preuves, limiter les accès, arrêter les campagnes non nécessaires, identifier les organisations concernées et ouvrir le canal privé prévu par SECURITY.md. Le responsable décide des coupures et de la reprise à partir des informations vérifiées.

Distinguer perte de disque et compromission de clé ([`sauvegarde.md` § 7](../../exploitation/sauvegarde.md)). Après une panne, restaurer la même identité : les agents reviennent seuls. Après exposition d'une clé du serveur, ne pas la restaurer : nouvelle identité et réinstallation de chaque agent ; un poste pas encore réinstallé fait toujours confiance à la clé exposée. Toute restauration ramène les membres, machines et jetons retirés ou révoqués depuis la sauvegarde : les retirer de nouveau avant de basculer le DNS. Clé de signature des jetons ou `BETTER_AUTH_SECRET` : suivre la [procédure de révocation d'urgence](../../exploitation/cles-de-jetons.md) ; changer ce secret impose à chacun de réenrôler son second facteur. Le [dossier cryptographique](04-mecanismes-cryptographiques.md) recense les clés ; les exercices restent à effectuer.

## 10. Registre d'exploitation minimal

Pour chaque instance : version/digests, administrateurs habilités, réseaux autorisés, paramètres actifs, date du dernier contrôle de restauration, dernier audit des dépendances, décision de mise à jour, incidents et exceptions. Y noter aussi, **datés et hors du serveur**, chaque retrait de membre, désactivation de machine, révocation de jeton et révocation de clé : c'est la seule source pour les refaire après une restauration. Effectuer une revue périodique des accès et de la configuration ; sa périodicité doit être choisie et approuvée, pas présentée comme déjà contractuelle.

## 11. Relecture par une personne extérieure

**Non faite.** Elle relève de TEST-45 et exige une personne qui n'a participé ni au code ni à ce guide. Elle reçoit ce guide, une instance candidate avec des données fictives et un compte par rôle, sans explication orale ni accès au code.

| Parcours | À faire avec le seul guide | Attendu |
| --- | --- | --- |
| Administrateur | Inviter un technicien, exiger son second facteur, baisser son rôle, le désactiver ; couper le terminal pendant une session ; retrouver ces gestes au journal | § 3.1 à § 3.3, § 4.6, § 7.1 |
| Technicien | Créer puis révoquer un jeton d'enrôlement, prendre la main avec consentement, lancer puis annuler une exécution ; tenter d'inviter un membre et d'ouvrir le journal d'audit | § 4.1 à § 4.3 ; les deux tentatives sont refusées |
| Lecteur | Consulter une machine et ses journaux ; tenter une commande et le journal *Security* | § 2.1 ; les deux tentatives sont refusées |
| Exploitant | Lever un verrouillage par liste d'IP, créer un compte de remplacement, transférer une machine | § 3.5, § 4.4 |

À consigner : version et digests, nom et fonction du relecteur, date, étape bloquante, texte mal compris, écart constaté. Chaque écart alimente une issue avec correction du produit ou du guide, puis l'étape est rejouée. La clôture revient au mainteneur et au responsable sécurité.
