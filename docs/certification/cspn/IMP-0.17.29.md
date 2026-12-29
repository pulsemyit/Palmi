# Fiche de changement IMP-0.17.29

Modèle : [registre d'impact](22-registre-impact-et-fiche-de-changement.md), § 3. **Proposée par un agent, ni relue ni validée.**

## Identification

- Version et commit : 0.17.29 ; commit à compléter après intégration.
- Version de référence et commit : 0.17.20, `ff711e80a800e60baa1b3e98e8475f042e26a7f0` (aucune candidate gelée). Écart
  décrit ici : depuis la 0.17.28, `3e58693a9ae04e77f800b2e77bee8e4f4fc8160b`.
- Type : évolution et corrections. Cette fiche ne qualifie aucune vulnérabilité et ne porte aucune référence
  `VUL-AAAA-NNN` ; cette qualification relève du [document 11](11-vulnerabilites-et-maintenance.md), § 3 et 4.
- Rédigée par : agent (Claude Code) / relue par (deux personnes) : à faire / date : 29 décembre 2026.

## Ce qui change

- Résumé : une instance auto-hébergée peut ouvrir une inscription libre, fermée par défaut et réservée aux réseaux
  autorisés. Les contrôles sur les organisations (résiliation, identité, organisation affichée) sont renforcés. Les images
  des sessions d'agent IA sont plafonnées et la sortie des commandes mieux conservée.
- Issues et commits : #63 (`31efc700`) ; #313 (`72dbfd4d`) ; #307, #309, #292 (`cf8b8018`) ; #290 (`2a548999`) ; #433
  (`b2b34d68`, `1e8c68d5`) ; #431, #440 (`9ead8a47`, `03c67087`) ; #434 (`8769fb57`) ; #75 (`5dc8b35b`) ; #81 (`e491e52d`) ;
  `c7fce828`. Sans effet sur le produit : `ffb0dc6f`, `62533723`, `36a5563c`.
- Fichiers et composants : console (`apps/console`), `rmm-server` (`server-api`, `server-core`, `server-gateway`,
  `server-relay`), agents Linux et macOS (nom affiché ; sous macOS, « PALMI » seulement en texte de remplacement si le
  symbole de l'icône manque), `deploy/compose`, `deploy/backup/restaurer.sh`, `tools/release`.
- Dépendances : `node-forge` 1.4.4 vers 1.5.0 (serveur de développement) ; `sqlx` ajoutée aux dépendances d'essai de
  `server-gateway`.
- Migration de base ou modification de données : schéma `auth`, table `signupSetting` et colonne `user.twoFactorSince` ;
  les comptes dont le second facteur est déjà actif reçoivent la date de la mise à jour. Une résiliation annule désormais
  les invitations en attente. Aucune migration du schéma `rmm`.
- Protocole, compatibilité avec les agents en place : `crates/protocol` inchangé ; aucun agent à mettre à jour.

## Effet sur la cible de sécurité

- Biens (B-01 à B-08) : pas de bien nouveau identifié ; l'inscription ouverte ajoute des comptes et des organisations sur
  l'instance.
- Fonctions de sécurité : oui. FS-01 (création de compte, date du second facteur), FS-02 et FS-03 (organisation résiliée,
  jeton lié à l'organisation affichée), FS-06 (sessions fermées au changement d'organisation), FS-07 (garde de publication
  de l'agent macOS), FS-08 (nouvelles actions au journal), FS-09 (réglages nouveaux), FS-10 (voir ci-dessous),
  FS-11 et FS-12 (plafond des images).
- Restauration (FS-10) : `restaurer.sh` (Docker Compose) referme l'inscription. Une base managée restaurée autrement
  reprend l'état sauvegardé : lancer alors `console-admin signup close` (sous Compose,
  `docker compose run --rm console-admin signup close --reason "…"`).
- Menaces : T-01, T-02, T-07, T-08 et T-11 à réexaminer avec l'inscription ouverte et le plafond de mémoire. Aucune menace
  ajoutée dans cette fiche.
- Hypothèses (H-01 à H-12) : à réexaminer pour une instance qui ouvre l'inscription, où un compte ne vient plus seulement
  d'une invitation.
- Interfaces, ports, points d'accès : routes et page d'inscription en auto-hébergement, fermées par défaut ; route
  d'administration `/api/console/instance/signup`. Aucun port nouveau.
- Cryptographie, clés, aléa ([document 04](04-mecanismes-cryptographiques.md)) : la clé ALTCHA existante sert aussi à
  l'inscription auto-hébergée ; aucun mécanisme nouveau identifié.
- Configuration évaluée et guides ([06](06-installation-securisee.md), [07](07-administration-utilisation.md)) : deux
  variables facultatives, `RMM_SIGNUP_MAX_ORGS` et `RMM_SIGNUP_DOCUMENTS`. La place de l'inscription libre dans la
  configuration évaluée et dans ces guides reste à vérifier.

## Preuves

- Essais du plan 08 à rejouer : TEST-08, 09, 11, 13, 15, 28, 32, 33, 40, 44. **Aucun n'a été rejoué pour cette fiche.**
- Essais automatisés : ajoutés ou complétés avec les changements ci-dessus ; leur résultat est celui de la vérification de
  chaque intégration, à rattacher à la version après intégration.
- Documents du dossier mis à jour : registre 22 et cette fiche. La [cible](02-cible-de-securite.md) n'a pas été relue
  pour cette version.

## Conclusion de l'éditeur

- Classement interne : **S** (proposé).
- Proposition : sans objet tant qu'aucune candidate n'est gelée ; analyse d'impact à valider au gel.
- Risque restant : à apprécier par l'éditeur.

## Suites

- Laboratoire consulté / centre de certification informé : non, aucune candidate.
- Exploitants informés : [notes de version](../../exploitation/notes-de-version.md) de la 0.17.29.
- Version retirée : non.
