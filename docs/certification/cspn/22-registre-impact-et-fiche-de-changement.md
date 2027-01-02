# Registre d'impact par version et fiche de changement

| Métadonnée | Valeur |
| --- | --- |
| Référence | RMM-CSPN-IMP-001 |
| Révision / date | 0.9 — 2 janvier 2027 (version 0.17.34) ; 0.8 — 31 décembre 2026 (version 0.17.33) ; 0.7 — 31 décembre 2026 (version 0.17.32) ; 0.6 — 30 décembre 2026 (version 0.17.31) ; 0.5 — 30 décembre 2026 (prochaine version : fin de contrat, #77) ; 0.4 — 29 décembre 2026 (version 0.17.30) ; 0.3 — 29 décembre 2026 (version 0.17.29) ; 0.2 — 29 décembre 2026 (versions 0.17.25 à 0.17.28) ; 0.1 — 25 décembre 2026 (DOS-11 / [#80](https://github.com/pulsemyit/Palmi/issues/80)) |
| État | Prêt à l'emploi ; lignes préremplies par l'éditeur, **non validées** |
| Référence de comparaison | 0.17.20, `ff711e80a800e60baa1b3e98e8475f042e26a7f0`, version décrite par la [cible 0.3](02-cible-de-securite.md) |
| Tenu par | Titulaire, à nommer ([11](11-vulnerabilites-et-maintenance.md), § 2) |

**Aucune version n'est gelée ni certifiée.** Le registre sert dès maintenant à deux choses : savoir ce qui a bougé depuis
la version décrite par le dossier, et roder la méthode avant le gel. Au gel, la version candidate devient la référence et
le tableau du § 2 repart de zéro. Il suit alors deux lignées : `main`, et la branche de sécurité de la candidate
([11](11-vulnerabilites-et-maintenance.md), § 8). La ligne d'une version de la branche s'écrit sur `main`, dans la tâche qui y
fusionne la branche avant l'étiquette ([`release.md`](../../exploitation/release.md) § 6 bis).

## 1. Mode d'emploi

À chaque version publiée, avant de poser l'étiquette :

1. Relever les changements depuis la version précédente :

   ```bash
   git log --oneline <précédente>..<nouvelle>
   git diff --stat <précédente>..<nouvelle> -- crates apps/console deploy build Cargo.lock pnpm-lock.yaml
   ```

2. Repérer les fonctions de sécurité à examiner avec le tableau ci-dessous, puis lire le code modifié : le chemin donne une
   piste, pas une conclusion.
3. Ajouter une ligne au § 2 avec l'un des trois classements.
4. Si le classement est **S**, remplir une fiche (§ 3).
5. Mettre à jour les documents du dossier devenus faux et rejouer les essais cités.

| Classement | Quand | Suite |
| --- | --- | --- |
| **N** — sans effet | Site public, Android, traductions, documentation hors guides, tests, CI sans effet sur l'artefact | Une ligne au registre |
| **V** — à vérifier | Composant du périmètre modifié, sans changement de fonction de sécurité constaté ; montée d'une dépendance | Une ligne, avec l'argument |
| **S** — touche la sécurité | Fonction de sécurité, hypothèse, interface, cryptographie, clé, droit, configuration sûre ou guide | Une ligne **et** une fiche |

En cas de doute entre deux classements, prendre le plus élevé. Ces lettres sont internes : « mineur » et « majeur » sont les
mots de la procédure de continuité de l'ANSSI, et c'est le centre de certification qui tranche.

| Chemin modifié | Fonctions à examiner en premier |
| --- | --- |
| `apps/console/server/lib/`, `crates/server-auth` | FS-01, FS-02 |
| `crates/server-api`, `crates/server-core` | FS-02, FS-03, FS-08 ; FS-12 pour l'IA et MCP |
| `crates/protocol`, `crates/agent/src/{tls,handshake}.rs` | FS-04, FS-05, FS-11 |
| `crates/server-gateway`, `crates/server-relay` | FS-04, FS-06, FS-11 |
| `crates/agent`, `crates/agent-windows*`, `crates/desktop` | FS-06, FS-09, FS-11 |
| `crates/agent/src/update`, `crates/recovery`, `build/agent-*`, `tools/release` | FS-07 |
| `deploy/compose`, `deploy/install.sh` | FS-09 et [guide 06](06-installation-securisee.md) |
| `deploy/backup` | FS-10 |
| `crates/server-core/migrations`, schéma `auth` | FS-03, FS-08 ; retour arrière impossible sans restauration |
| `Cargo.lock`, `pnpm-lock.yaml`, `build/*/Dockerfile` | [Inventaire 19](19-inventaire-et-sbom.md) ; FS-04 et [04](04-mecanismes-cryptographiques.md) si la cryptographie change |

## 2. Registre

Sources : historique Git et [notes de version](../../exploitation/notes-de-version.md), lus le 25 décembre 2026, puis le 29 à partir
de la 0.17.25 ; pour les 0.17.29 à 0.17.34, le code modifié a été consulté, sans revue de sécurité ligne à ligne. Les essais
cités sont ceux du [plan 08](08-plan-evaluation-et-recette.md) **à rejouer**, pas des essais réussis.

| Version | Commit | Agent modifié | Changements qui touchent la cible | Fonctions | Essais à rejouer | Classement |
| --- | --- | --- | --- | --- | --- | --- |
| 0.17.21, 24 déc. 2026 | `6e40d955d258b9db64069a01e5d9574d7f9b79a6` | Oui | Jeton et binaire du déploiement scripté (#299) ; restauration sans session superutilisateur (#301) ; droits posés par `roles.sql` (#300) ; fin et droits d'un fichier transféré (#288, #159) ; taille d'une page de journal (#151) ; contrôle d'installation du profil (#71) | FS-05, FS-06, FS-09, FS-10, FS-11 | TEST-03, 19, 32, 35, 38, 39, 40 | **S** |
| 0.17.22, 24 déc. 2026 | `5fc120679452a77d9f8d9a85d931ecf52fb66684` | Oui | Durée des jetons, âge du cache et rotation des clés de signature (#69) ; reprise d'envoi dans le seul fichier de l'agent (#11) ; restes d'installation (#339) ; restauration refusant du code dans les comptes (#368) | FS-01, FS-02, FS-06, FS-10 | TEST-13, 19, 34, 38, 39, 40, 41 | **S** |
| 0.17.23, 24 déc. 2026 | `2de1d62dd621cd99f5666463abf04d21b0b5f40f` | Non | Limite des liens de réinitialisation et taille des requêtes (#381) ; session d'un agent IA séparée, plafond à la relance, export CSV (#382) | FS-01, FS-11, FS-12 | TEST-08, 25, 28, 32 | **S** |
| 0.17.24, 25 déc. 2026 | `442640e354f3213ded7205e6b2e0d45e3be1eea4` | Oui | Délais de fin de transfert et de lecture du journal (#371) ; signature de l'agent Windows isolée de la compilation (#291) | FS-06, FS-07, FS-11 | TEST-02, 19, 32, 36 | **S** |
| 0.17.25, 26 déc. 2026 | `5c9162660a41a55b437ccc9d59352bd330990750` | Oui | Signature détachée des mises à jour, vérifiée par l'agent (#401) ; console en lecture seule sous identité empruntée, connexion récente pour changer un rôle ; liste d'adresses IP pour la prise en main par un agent IA (#399) ; jeton d'API remis à zéro (#400) ; contenus signés de transition d'identité (#70) ; chemins hostiles (#73) ; CLI de secours après restauration (#79) | FS-01, FS-02, FS-04, FS-06, FS-07, FS-08, FS-10, FS-11, FS-12 | TEST-09, 10, 15, 19, 21, 22, 23, 28, 33, 40, 41 | **S** |
| 0.17.26, 27 déc. 2026 | `15945904696cf55208bd49c33824b49ab0bfead3` | Non | Sessions fermées et liens annulés au changement de mot de passe (#67, première étape) ; traces de fin de session, d'annulation et de purge (#77) ; bornes de connexions et de gros messages (#73) ; délai d'arrêt et limites dans Docker Compose | FS-01, FS-08, FS-09, FS-11 | TEST-08, 13, 28, 29, 30, 32, 43 | **S** |
| 0.17.27, 28 déc. 2026 | `06cccabd6f0d2071dbc7cf0bbfad664f9cb5011b` | Oui ; publication d'agents non demandée | Connexion malgré un ancien cookie ; règle du nom de compte ; trace des transferts à l'arrêt (#415) ; paquets de Caddy et image PostgreSQL corrigés ; étiquette refusée sans signature macOS (#75) ; `zbus` 6.9 dans l'agent Linux ; état du Verr. num dans le protocole du bureau (#379) | FS-01, FS-06, FS-07, FS-08, FS-09, FS-11 | TEST-08, 13, 19, 28, 36, 37, 44 | **S** |
| 0.17.28, 28 déc. 2026 | `3e58693a9ae04e77f800b2e77bee8e4f4fc8160b` | Non | Filtre d'adresses IP sur le chemin réellement servi (#312) ; bornes par agent, reconnexions comprises (#284) ; enregistrement de terminal borné (#283) ; image trop grande refusée à un agent IA (#286) ; fin des suivis et des enregistrements à l'arrêt (#418) | FS-06, FS-08, FS-09, FS-11, FS-12 | TEST-15, 31, 32, 33 | **S** |
| 0.17.29, 29 déc. 2026 | `4a50f52f3450b22acd1f70a444a472cfa230831d` | Oui (nom affiché, Linux et macOS) ; publication d'agents non demandée | Inscription libre en auto-hébergement, fermée par défaut, réservée aux réseaux autorisés, refermée par une restauration faite avec `restaurer.sh` (Compose ; une base managée restaurée autrement reprend l'état sauvegardé : lancer alors `console-admin signup close`) ; organisation résiliée refusée, amorçage et connexion compris (#430, #439, #441) ; identifiant court en lecture seule, nom et logo bornés (#430) ; jeton d'API lié à la personne et à l'organisation affichées (#432, #437, #438) ; plafond de mémoire des sessions d'agent IA (#434) ; sortie contenant un octet nul conservée (#429) ; publication d'un agent macOS non signé refusée (#75) ; `node-forge` 1.5.0 (développement) ; nom affiché des agents (#81 ; sous macOS, « PALMI » seulement en texte de remplacement si le symbole de l'icône manque). [Fiche](IMP-0.17.29.md) | FS-01, FS-02, FS-03, FS-06, FS-07, FS-08, FS-09, FS-10, FS-11, FS-12 | TEST-08, 09, 11, 13, 15, 28, 32, 33, 40, 44 | **S** |
| 0.17.30, 29 déc. 2026 | `dbb5be9b9f431f915cf6a681a426474945ad5841` | Oui (nom affiché dans une notification, Linux) ; publication d'agents non demandée | Envoi continu du journal d'audit vers un collecteur externe, désactivé par défaut, avec la migration `0036_export_audit` (#77) ; compte réinitialisé par lien désigné dans l'audit (#77) ; nouvel appareil refusé dans une organisation résiliée (#443) ; écrans d'organisation résiliée (#442) ; capacités refusées dans l'image Caddy ; images de la branche de sécurité (#80) ; nom affiché de l'API et du serveur MCP (#81). [Fiche](IMP-0.17.30.md) | FS-05, FS-07, FS-08, FS-09 | TEST-03, 08, 28, 29, 30, 36, 43 | **S** |
| 0.17.31, 30 déc. 2026 | `df69376b46363692e992ee6932f545d03a11bed7` | Oui (Android, reprise d'une prise en main ; dépendance `zbus` de l'agent Linux) ; publication d'agents non demandée | Correctifs Windows du parc et cinq routes de lecture (#450) ; trois filtres d'appareils, API et MCP (#452) ; bibliothèque de scripts : recherche, copie, import, téléchargement (#454, #484) ; corrections de la console (#461, #462, #477) ; compte visé désigné à l'audit d'un compte créé ou d'une session révoquée ; sessions d'agent IA sans fin closes au démarrage (#47) ; prise en main Android que le serveur ne connaît plus libérée (#47) ; motif d'un transfert refusé remis au spectateur, attente bornée de la jambe de l'agent ; envoi du journal d'audit activé : à l'échéance d'une fin de contrat, entrées non envoyées effacées et leur nombre inscrit (#77) ; socle du profil d'instance certifié, sans effet tant que `RMM_PROFILE` n'est pas posée, profil non disponible, filtre d'adresses IP de Caddy déplacé dans `caddy/profils/` (#65) ; `zbus` 6.10.0 et `tar` 8.1.6 (#466) ; téléchargement de la CRL réessayé à la vérification de signature Windows (#469) ; empreintes du dossier inscrites au gel seulement ; pages du site (#449). [Fiche](IMP-0.17.31.md) | FS-02, FS-03, FS-06, FS-07, FS-08, FS-09, FS-11, FS-12 | TEST-10, 11, 15, 19, 25, 28, 29, 30, 36, 37 | **S** |
| 0.17.32, 31 déc. 2026 | `33efd2a875bbfea7d52c919eace6ec3dbd3b326d` | Non | Recherche rapide (#457) ; redémarrage d'un appareil par l'exécution de script existante, annulation seule admise « Scripts » coupé (#459, #505) ; relance d'un script et export des résultats (#455) ; export du journal d'audit en CSV, borné et inscrit au journal (#453) ; export des logiciels d'un appareil (#503) ; tâches planifiées lancées, suspendues et dupliquées (#460) ; invitations renvoyées, plafond de courriels par adresse (#501) ; courriel des demandes d'agent IA à valider, désactivé par défaut, avec une colonne et une table du schéma `auth` (#163) ; envoi du journal d'audit activé : entrée toujours refusée mise de côté (#447) ; exécutions et campagnes restées « en cours » conclues (#463) ; cible d'une entrée d'audit de la console laissée vide quand elle est inconnue ; mise en ligne d'un appareil refaite quand la base ne l'a pas enregistrée ; corrections (#464, #465, #486, #487, #488, #489, #500, #502) ; profil d'instance certifié, lots 2 à 5, 7 et 8 : IA, Android, campagnes et routes exclues fermés, agents hors profil refusés par la passerelle, filtre d'adresses IP sans exemption hors images des courriels, profil divergent signalé, préparation de l'instance par `console-admin profile prepare`, avec marque en base (migration `0037_profil_instance`), entrée et sortie inscrites au journal de l'instance, jetons antérieurs refusés, envoi continu du journal d'audit interdit, liste signée des versions d'agent certifiées, sans clé d'éditeur à ce jour (migration `0038_versions_certifiees`), sans effet hors du profil, toujours non disponible (#65) ; dépendances `ws` 8.23.4 et `js-yaml` 4.3.3. [Fiche](IMP-0.17.32.md) | FS-01, FS-02, FS-03, FS-04, FS-06, FS-07, FS-08, FS-09, FS-11, FS-12 | TEST-08, 10, 11, 13, 15, 18, 26, 27, 28, 29, 32, 43 | **S** |
| 0.17.33, 2 janv. 2027 | `63123bd94d2a8de98a36e37f0b361ddd44c92d20` | Oui (dépendance `zbus` de l'agent Linux) ; publication d'agents non demandée | Onglet « Activité » d'un appareil, les éléments tirés du journal réservés au droit de le lire (#456) ; catalogue des logiciels du parc, cinq routes de lecture et export borné (#451) ; étiquettes et note d'un appareil, écriture réservée aux propriétaires et administrateurs, non ouvertes aux agents IA, avec la migration `0039_etiquettes_note` (#458) ; exports du journal d'audit et des journaux Windows inscrits avant l'envoi du fichier, envoi coupé inscrit à son tour en échec, export abandonné arrêté, envoi borné à 60 secondes sans progression et 15 minutes au total (#516) ; invitations non parties retirées de la limite d'envois, arrêt de la console pendant un courriel (#520) ; réponse d'erreur sans corps signalée, renouvellement de session refusé (#541) ; agent qui réessaie pendant la fin de son enrôlement reconnu par la passerelle ; rôle contrôlé avant le parc à la suppression d'une organisation ; purge de conservation séparée de l'envoi des ordres ; définition du profil certifié en révision 11, sans effet hors du profil, toujours non disponible ; `zbus` 6.12.0 dans l'agent Linux, RUSTSEC-2026-0752 (`4724aa62`). [Fiche](IMP-0.17.33.md) | FS-01, FS-02, FS-03, FS-04, FS-05, FS-06, FS-08, FS-09, FS-11, FS-12 | TEST-03, 04, 10, 11, 12, 26, 28, 30, 32 | **S** |
| 0.17.34, 3 janv. 2027 | À compléter (commit de la version) | Oui (icône des sessions, Windows) ; publication d'agents non demandée | Lecture de la session et des droits en échec distinguée d'un refus, aucun droit accordé dans ce cas, aucune page protégée ouverte sans session lue (#525) ; filtre « sans ce logiciel » de la liste des appareils, paramètre `without_software` ouvert aux agents IA (#524) ; résumé d'un appareil à copier, utilisateurs et adresses réseau à la demande (#521) ; écran de fin de support Windows, lectures existantes (#522) ; page « À traiter », lectures existantes (#523) ; mise hors ligne et clôture des exécutions refaites au retour de la base (#545) ; tâches planifiées purgées avant les exécutions en fin de contrat, caractère nul refusé dans les filtres texte (#542) ; icône des sessions réservée à la console sur un Windows serveur ou multisession (#287) ; refus de la liste d'adresses IP affiché, saisie du code à six chiffres (#527) ; transferts de fichiers menés quatre à la fois (#555) ; corrections de la console (#526, #554). [Fiche](IMP-0.17.34.md) | FS-01, FS-02, FS-03, FS-06, FS-08, FS-09, FS-11, FS-12 | TEST-08, 10, 11, 13, 15, 19, 26, 28, 30, 32, 44 | **S** |
| Prochaine version | À remplir | À remplir | À remplir | À remplir | À remplir | À remplir |

De la 0.17.21 à la 0.17.28 :

- **schéma** : une seule migration, `0034_signature_mises_a_jour` (0.17.25), qui ajoute une colonne facultative ;
- **données** : la 0.17.22 donne une échéance aux clés de signature qui n'en avaient pas ;
- **paquets tiers** : changés par la seule 0.17.27 (`zbus` et `ksni` de l'agent Linux, outillage npm, paquets Alpine et modules Go
  de Caddy, image PostgreSQL). L'[inventaire 19](19-inventaire-et-sbom.md) porte sur la 0.17.20.

**Ce que montre ce premier relevé.** Huit versions en cinq jours, et chacune touche une fonction de sécurité. Suivre
« dernière 0.x » avec une version candidate demanderait une analyse complète presque à chaque version. L'éditeur a décidé le
25 décembre 2026 d'ouvrir à la place une branche de sécurité, du gel jusqu'à la décision de certification (D-VUL-03).

## 3. Fiche de changement

À copier pour chaque version classée **S**. Référence : `IMP-<version>`.

- Changement ordinaire : la fiche peut être publique, à côté du dossier.
- Correction d'une vulnérabilité : elle reste dans l'**espace privé** jusqu'à l'avis public
  ([11](11-vulnerabilites-et-maintenance.md), § 3).

```markdown
# Fiche de changement IMP-<version>

## Identification
- Version et commit :
- Version de référence et commit (candidate ou certifiée) :
- Type : évolution / correction / correction de sécurité (référence VUL-AAAA-NNN)
- Rédigée par / relue par (deux personnes) / date :

## Ce qui change
- Résumé, en trois phrases au plus :
- Issues et commits :
- Fichiers et composants :
- Dépendances ajoutées, montées ou retirées :
- Migration de base ou modification de données :
- Protocole, compatibilité avec les agents en place :

## Effet sur la cible de sécurité (oui / non, et pourquoi)
- Biens (B-01 à B-08) :
- Fonctions de sécurité (FS-01 à FS-12) :
- Menaces (T-01 à T-11), nouvelles ou modifiées :
- Hypothèses (H-01 à H-12) :
- Interfaces (I-xx), ports, points d'accès :
- Cryptographie, clés, aléa (document 04) :
- Configuration évaluée et guides (06, 07) :

## Vulnérabilité (seulement pour une correction de sécurité)
- La version de référence est-elle touchée ? Preuve :
- Conditions d'exploitation, dans la configuration évaluée :
- Mesure d'attente applicable sans changer de version :

## Preuves
- Essais du plan 08 rejoués, résultat et run :
- Essai de non-régression, rouge avant et vert après :
- Essais non rejoués, et raison :
- Documents du dossier mis à jour :

## Conclusion de l'éditeur
- Classement interne : N / V / S
- Proposition : sans effet / maintien par analyse d'impact / nouvelle évaluation
- Risque restant :

## Suites
- Laboratoire consulté le / réponse :
- Centre de certification informé le / canal / référence / décision :
- Exploitants informés le :
- Version retirée (tools/release/versions-retirees.json) : oui / non
```

Un exemple rempli, sur un cas fictif, figure dans l'[exercice 23](23-exercice-vulnerabilite-fictive.md), § 3.

## 4. Limites

- La procédure de continuité de l'ANSSI (MAI-P-01) et son formulaire (MAI-F-01) n'ont **pas pu être lus**
  ([11](11-vulnerabilites-et-maintenance.md), § 8). Cette fiche est un modèle de l'éditeur : la comparer au formulaire officiel
  avant tout envoi.
- Le préremplissage vient des titres de commits, des notes de version et des chemins modifiés. Aucune relecture de code
  ligne à ligne n'a été faite pour ces quatre versions.
- Aucun contrôle automatique ne vérifie qu'une version a sa ligne. L'étape est inscrite dans la
  [procédure de release](../../exploitation/release.md), § 2.
