# Fiche de changement IMP-0.17.34

Modèle : [registre d'impact](22-registre-impact-et-fiche-de-changement.md), § 3. **Proposée par un agent, ni relue ni validée.**

## Identification

- Version et commit : 0.17.34 ; commit à compléter après intégration.
- Version de référence et commit : 0.17.20, `ff711e80a800e60baa1b3e98e8475f042e26a7f0` (aucune candidate gelée). Écart
  décrit ici : depuis la 0.17.33, `63123bd94d2a8de98a36e37f0b361ddd44c92d20`.
- Type : évolution et corrections. Cette fiche ne qualifie aucune vulnérabilité et ne porte aucune référence
  `VUL-AAAA-NNN` ; cette qualification relève du [document 11](11-vulnerabilites-et-maintenance.md), § 3 et 4.
- Rédigée par : agent (Claude Code) / relue par (deux personnes) : à faire / date : 2 janvier 2027.

## Ce qui change

- Résumé : la console gagne la page « À traiter », le résumé d'un appareil à copier, l'écran de fin de support Windows et
  le filtre « sans ce logiciel ». La lecture des droits et de la session en panne, la mise hors ligne pendant une coupure de la base, la purge
  de fin de contrat, l'icône des sessions sous Windows et des formulaires d'envoi sont corrigés.
- Issues et commits : #525 (`ef6e8730`) ; #526 (`ede6d9da`) ; #527 (`6836fb16`) ; #522 (`d6c0ec2e`) ; #545 (`a4a7440d`) ;
  #542 (`00a291a4`) ; #287 (`730201b5`) ; #554 (`d8fff623`) ; #555 (`7ca7d357`) ; #521 (`1b5d1d87`) ; #524 (`b1fc10c1`) ; #523 (`425d7a34`).
- Fichiers et composants : `rmm-server` (`server-core`, `server-api`, `server-gateway`), console (`apps/console`),
  `packages/api-client`, `packages/user-docs`, agent Windows (`crates/agent-windows`, `crates/agent-windows-host`),
  `tools`, site.
- Dépendances ajoutées, montées ou retirées : aucune.
- Migration de base ou modification de données : aucune migration. La purge de fin de contrat supprime les tâches
  planifiées avant les exécutions.
- Protocole, compatibilité avec les agents en place : `crates/protocol` inchangé. Le changement de l'agent Windows prend
  effet avec une nouvelle version de l'agent.

## Effet sur la cible de sécurité

- Biens (B-01 à B-08) : le résumé d'un appareil sort de la console par le presse-papiers ; les utilisateurs connectés et
  les adresses réseau n'y entrent qu'à la demande.
- Fonctions de sécurité : oui. FS-01 (session illisible, saisie du code à six chiffres), FS-02 (droits illisibles : aucun
  accordé ; filtre nouveau sous le droit de lecture des appareils), FS-03 (étanchéité complétée dans `c3_etancheite.rs`),
  FS-06 (exécutions closes au retour de la base ; icône des sessions ; transferts de front bornés), FS-08 (purge de fin de
  contrat), FS-09 (refus de la liste d'adresses IP affiché), FS-11 (caractère nul refusé), FS-12 (`without_software`
  ouvert aux agents IA).
- Menaces : aucune menace ajoutée dans cette fiche ; le réexamen reste à faire par l'éditeur.
- Hypothèses (H-01 à H-12) : pas de changement identifié.
- Interfaces, ports, points d'accès : aucune opération nouvelle ; paramètre `without_software` et champ `software_unknown`
  sur `GET /api/v1/machines`. Le contrat compte toujours 133 opérations. Aucun port d'écoute nouveau.
- Cryptographie, clés, aléa ([document 04](04-mecanismes-cryptographiques.md)) : pas de changement identifié.
- Configuration évaluée et guides ([06](06-installation-securisee.md), [07](07-administration-utilisation.md)) : aucune
  variable nouvelle, `deploy/compose` inchangé.

## Preuves

- Essais du plan 08 à rejouer : TEST-08, 10, 11, 13, 15, 19, 26, 28, 30, 32, 44. **Aucun n'a été rejoué pour cette
  fiche.**
- Essais automatisés : ajoutés ou complétés avec les changements ci-dessus ; leur résultat est celui de la vérification de
  chaque intégration, à rattacher à la version après intégration.
- Essais non faits : icône des sessions sur de vrais systèmes Windows ; retour à la 0.17.33 par l'image.
- Documents du dossier mis à jour : registre 22, cette fiche, [IMP-0.17.33](IMP-0.17.33.md) (commit et dépendance `zbus`), le README, le
  manifeste 13. La cible n'a pas été relue en entier pour cette version.

## Conclusion de l'éditeur

- Classement interne : **S** (proposé).
- Proposition : sans objet tant qu'aucune candidate n'est gelée ; analyse d'impact à valider au gel.
- Risque restant : à apprécier par l'éditeur.

## Suites

- Laboratoire consulté / centre de certification informé : non, aucune candidate.
- Exploitants informés : [notes de version](../../exploitation/notes-de-version.md) de la 0.17.34.
- Version retirée : non.
