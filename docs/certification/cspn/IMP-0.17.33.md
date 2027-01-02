# Fiche de changement IMP-0.17.33

Modèle : [registre d'impact](22-registre-impact-et-fiche-de-changement.md), § 3. **Proposée par un agent, ni relue ni validée.**

## Identification

- Version et commit : 0.17.33, `63123bd94d2a8de98a36e37f0b361ddd44c92d20`.
- Version de référence et commit : 0.17.20, `ff711e80a800e60baa1b3e98e8475f042e26a7f0` (aucune candidate gelée). Écart
  décrit ici : depuis la 0.17.32, `33efd2a875bbfea7d52c919eace6ec3dbd3b326d`.
- Type : évolution et corrections. Cette fiche ne qualifie aucune vulnérabilité et ne porte aucune référence
  `VUL-AAAA-NNN` ; cette qualification relève du [document 11](11-vulnerabilites-et-maintenance.md), § 3 et 4.
- Rédigée par : agent (Claude Code) / relue par (deux personnes) : à faire / date : 31 décembre 2026.

## Ce qui change

- Résumé : la console gagne l'activité d'un appareil, le catalogue des logiciels du parc, et des étiquettes et une note
  sur les appareils. La trace et les bornes des exports, les invitations, l'enrôlement et la planification des ordres sont
  corrigés.
- Issues et commits : #456 (`efe034a3`) ; #451 (`3b930131`) ; #458 (`2cbdca72`) ; #516 (`6e2a2119`) ; #520 (`4fcfc71f`) ;
  #541 (`8a49e54b`) ; enrôlement réessayé (`d970802d`) ; suppression d'une organisation (`ce745995`) ; purge de
  conservation (`b676bffd`). Essais : #518 (`db6415ea`). Dépendance : RUSTSEC-2026-0752 (`4724aa62`).
- Fichiers et composants : `rmm-server` (`server-core`, `server-api`, `server-gateway`, `server-tasks`, `server`), console
  (`apps/console`), `packages/shared`, `packages/api-client`, `packages/user-docs`, `deploy/compose`, essais de
  `crates/agent`, `tools`, site.
- Dépendances ajoutées, montées ou retirées : `zbus` 6.12.0 dans l'agent Linux (RUSTSEC-2026-0752) ; aucun paquet tiers nouveau ; `tokio-util`, déjà présent, devient
  une dépendance directe de `rmm-server-api`.
- Migration de base ou modification de données : migration additive de rmm-server `0039_etiquettes_note`, tables
  `rmm.machine_tags` et `rmm.machine_notes`, vides. La purge efface aussi les étiquettes et notes orphelines. Aucune
  migration de la console.
- Protocole, compatibilité avec les agents en place : `crates/protocol` et le code de l'agent inchangés (essais de
  transfert de fichiers et dépendance `zbus` de l'agent Linux seulement).

## Effet sur la cible de sécurité

- Biens (B-01 à B-08) : la note d'un appareil est un texte libre nouveau, lu par les membres qui voient les appareils et
  repris dans l'export ; l'écran demande de ne pas y mettre de mot de passe. Le catalogue des logiciels sort en CSV.
- Fonctions de sécurité : oui. FS-01 (limite d'envois des invitations), FS-02 (droits des nouvelles routes ; activité
  tirée du journal réservée au droit de le lire ; écriture des étiquettes et de la note réservée aux propriétaires et
  administrateurs ; rôle contrôlé avant le parc à la suppression d'une organisation), FS-03 (étanchéité complétée dans
  `c3_etancheite.rs` et `c3_http.rs`), FS-04 et FS-05 (enrôlement réessayé), FS-06 (purge séparée de l'envoi des ordres),
  FS-08 (trace des exports, des étiquettes et de la note, sans recopie du texte), FS-09 (en-tête de profil de Caddy, délai
  d'arrêt de la console), FS-11 (bornes des exports, attentes abandonnées), FS-12 (étiquettes et note absentes des outils
  MCP).
- Menaces : aucune menace ajoutée dans cette fiche ; le réexamen reste à faire par l'éditeur.
- Hypothèses (H-01 à H-12) : pas de changement identifié.
- Interfaces, ports, points d'accès : `GET /api/v1/machines/{id}/activity` ; `GET /api/v1/software/catalog`, `versions`,
  `machines`, `outdated-machines` et `export` ; `GET` et `POST /api/v1/machine-tags` ; `PUT /api/v1/machines/{id}/note` ;
  filtre `tag` de `GET /api/v1/machines`. Le contrat compte 133 opérations. Aucun port d'écoute nouveau.
- Cryptographie, clés, aléa ([document 04](04-mecanismes-cryptographiques.md)) : pas de changement identifié.
- Configuration évaluée et guides ([06](06-installation-securisee.md), [07](07-administration-utilisation.md)) : aucune
  variable nouvelle ; le Compose laisse 30 secondes à la console pour s'arrêter ; définition du profil certifié en
  révision 11, reportée dans `caddy/profils/cspn.caddy` ; la trace d'un export est décrite au guide 07, § 7.2.

## Preuves

- Essais du plan 08 à rejouer : TEST-03, 04, 10, 11, 12, 26, 28, 30, 32. **Aucun n'a été rejoué pour cette fiche.**
- Essais automatisés : ajoutés ou complétés avec les changements ci-dessus ; leur résultat est celui de la vérification de
  chaque intégration, à rattacher à la version après intégration.
- Essais non faits : retour à la 0.17.32 par l'image.
- Documents du dossier mis à jour : registre 22, cette fiche, [IMP-0.17.32](IMP-0.17.32.md) (commit), le README, le
  manifeste 13, [02](02-cible-de-securite.md) et [16](16-perimetre-et-applicabilite.md) (nombre d'opérations) ; d'autres l'ont été avec les changements. La cible n'a pas
  été relue en entier pour cette version.

## Conclusion de l'éditeur

- Classement interne : **S** (proposé).
- Proposition : sans objet tant qu'aucune candidate n'est gelée ; analyse d'impact à valider au gel.
- Risque restant : à apprécier par l'éditeur.

## Suites

- Laboratoire consulté / centre de certification informé : non, aucune candidate.
- Exploitants informés : [notes de version](../../exploitation/notes-de-version.md) de la 0.17.33.
- Version retirée : non.
