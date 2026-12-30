# Fiche de changement IMP-0.17.31

Modèle : [registre d'impact](22-registre-impact-et-fiche-de-changement.md), § 3. **Proposée par un agent, ni relue ni validée.**

## Identification

- Version et commit : 0.17.31 ; commit à compléter après intégration.
- Version de référence et commit : 0.17.20, `ff711e80a800e60baa1b3e98e8475f042e26a7f0` (aucune candidate gelée). Écart
  décrit ici : depuis la 0.17.30, `dbb5be9b9f431f915cf6a681a426474945ad5841`.
- Type : évolution et corrections. Cette fiche ne qualifie aucune vulnérabilité et ne porte aucune référence
  `VUL-AAAA-NNN` ; cette qualification relève du [document 11](11-vulnerabilites-et-maintenance.md), § 3 et 4.
- Rédigée par : agent (Claude Code) / relue par (deux personnes) : à faire / date : 30 décembre 2026.

## Ce qui change

- Résumé : la console gagne la vue des correctifs du parc, des filtres d'appareils et des actions sur les scripts. Le
  journal d'audit, les sessions d'agent IA et les transferts refusés sont corrigés. Le socle du profil d'instance certifié
  est posé, inactif.
- Issues et commits : #450 (`09f4d7af`) ; #452 (`9c3a1354`) ; #454 (`bfdc71c3`) ; #461 (`6ae85c8b`) ; #462 (`59a8e06e`) ;
  #477 (`3bfc1d0d`) ; #484 (`012c72c5`) ; #47 (`f97dbb21`, `4b66d725`) ; #77 (`879cd196`) ; #65 (`a0b9af3b`) ; #466
  (`0dabb9e7`) ; #469 (`b40a7c53`) ; transfert refusé (`aa446bd5`) ; audit des actions d'administration (`e290ec21`) ;
  #449 (`c31f5132`). Dossier, outils du dossier et essais : `849e88de`, `ceb7c7d3`, `4b3d2fc2`.
- Fichiers et composants : `rmm-server` (`server-core`, `server-api`, `server-relay`, `server`), console (`apps/console`),
  `packages/shared`, agents Android et Linux, `deploy/compose`, `build/agent-windows`, `.seve/workflows`, `tools`, site.
- Dépendances : `zbus` 6.10.0 (agent Linux) et `tar` 8.1.6 (construction de la console).
- Migration de base ou modification de données : aucune migration. Envoi du journal d'audit activé, l'échéance d'une fin de
  contrat efface aussi les entrées d'audit non envoyées, y compris, au premier passage de la purge, celles qu'une échéance
  antérieure avait laissées.
- Protocole, compatibilité avec les agents en place : `crates/protocol` inchangé. Les corrections d'agents attendent une
  publication, non demandée.

## Effet sur la cible de sécurité

- Biens (B-01 à B-08) : pas de bien nouveau identifié. B-03 est lu par les nouvelles routes, dans l'organisation active ;
  B-05 change de règle de conservation à la fin d'un contrat.
- Fonctions de sécurité : oui. FS-02 et FS-03 (nouvelles routes et nouveaux filtres de lecture ; étanchéité complétée dans
  `c3_etancheite.rs` et `c3_http.rs`), FS-06 (transferts, sessions Android et agents IA), FS-07 (vérification de signature à
  la construction, dépendances), FS-08 (cible des entrées d'audit, clôture au démarrage, fin de contrat), FS-09 (variable
  `RMM_PROFILE`, filtre d'adresses IP dans `caddy/profils/`), FS-11 (attente bornée d'un transfert), FS-12 (filtres de l'outil
  MCP `machines_list`, sessions d'agent IA).
- Menaces : T-02 et T-07 à réexaminer ; aucune menace ajoutée dans cette fiche.
- Hypothèses (H-01 à H-12) : pas de changement identifié.
- Interfaces, ports, points d'accès : cinq routes de lecture des correctifs du parc et trois paramètres de `GET /machines`.
  Aucun port d'écoute nouveau.
- Cryptographie, clés, aléa ([document 04](04-mecanismes-cryptographiques.md)) : aucun mécanisme nouveau ; le profil porte
  l'empreinte SHA-256 de sa définition.
- Configuration évaluée et guides ([06](06-installation-securisee.md), [07](07-administration-utilisation.md)) : une variable
  facultative, `RMM_PROFILE`, à laisser vide ; le `Caddyfile` importe un fichier de `caddy/profils/`.

## Preuves

- Essais du plan 08 à rejouer : TEST-10, 11, 15, 19, 25, 28, 29, 30, 36, 37. **Aucun n'a été rejoué pour cette fiche.**
- Essais automatisés : ajoutés ou complétés avec les changements ci-dessus ; leur résultat est celui de la vérification de
  chaque intégration, à rattacher à la version après intégration.
- Documents du dossier mis à jour : registre 22 et cette fiche ; d'autres l'ont été avec les changements (#65, #77, audit).
  La [cible](02-cible-de-securite.md) n'a pas été relue en entier pour cette version.

## Conclusion de l'éditeur

- Classement interne : **S** (proposé).
- Proposition : sans objet tant qu'aucune candidate n'est gelée ; analyse d'impact à valider au gel.
- Risque restant : à apprécier par l'éditeur.

## Suites

- Laboratoire consulté / centre de certification informé : non, aucune candidate.
- Exploitants informés : [notes de version](../../exploitation/notes-de-version.md) de la 0.17.31.
- Version retirée : non.
