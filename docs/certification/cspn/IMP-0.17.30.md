# Fiche de changement IMP-0.17.30

Modèle : [registre d'impact](22-registre-impact-et-fiche-de-changement.md), § 3. **Proposée par un agent, ni relue ni validée.**

## Identification

- Version et commit : 0.17.30 ; commit à compléter après intégration.
- Version de référence et commit : 0.17.20, `ff711e80a800e60baa1b3e98e8475f042e26a7f0` (aucune candidate gelée). Écart
  décrit ici : depuis la 0.17.29, `4a50f52f3450b22acd1f70a444a472cfa230831d`.
- Type : évolution et corrections. Cette fiche ne qualifie aucune vulnérabilité et ne porte aucune référence
  `VUL-AAAA-NNN` ; cette qualification relève du [document 11](11-vulnerabilites-et-maintenance.md), § 3 et 4.
- Rédigée par : agent (Claude Code) / relue par (deux personnes) : à faire / date : 29 décembre 2026.

## Ce qui change

- Résumé : `rmm-server` peut envoyer en continu le journal d'audit à un collecteur externe, désactivé par défaut. Une
  organisation résiliée ne reçoit plus de nouvel appareil. L'entrée d'audit d'un mot de passe réinitialisé par lien
  désigne le bon compte.
- Issues et commits : #77 (`f7e3c15d`, `84d5dd3d`) ; #443 (`6a8bdb3c`) ; #442 (`af2168a7`) ; #81 (`700153e3`) ; contrôle des
  paquets de l'image Caddy (`f5a3b3cf`) ; #80, chaîne de livraison de la branche de sécurité (`d8464182`). Sans effet sur le
  produit : #62 (`43ad889f`), #65 (`6a02e32b`), essai du relais (`e37e639c`).
- Fichiers et composants : `rmm-server` (`server-tasks`, `server-core`, `server-api`, `server-gateway`), console
  (`apps/console`), agent Linux (nom affiché dans une notification), `deploy/compose`, `.seve/workflows`, `tools/release`.
- Dépendances : aucun paquet tiers nouveau dans `Cargo.lock` ; `server-tasks` utilise désormais `tokio-rustls` et `thiserror`,
  déjà présents. `rcgen` sert aux essais.
- Migration de base ou modification de données : `0036_export_audit`, schéma `rmm`. Elle ajoute deux colonnes aux deux
  journaux d'audit, qu'elle réécrit en les tenant bloqués, et trois tables. Aucune migration du schéma `auth`.
- Protocole, compatibilité avec les agents en place : `crates/protocol` inchangé ; aucun agent à mettre à jour.

## Effet sur la cible de sécurité

- Biens (B-01 à B-08) : pas de bien nouveau identifié. Envoi activé, une copie de B-05 sort de l'instance, avec des données
  de toutes les organisations (B-03).
- Fonctions de sécurité : oui. FS-08 (envoi, identifiant stable des entrées, cible d'une réinitialisation), FS-05
  (enrôlement refusé dans une organisation résiliée), FS-09 (réglages nouveaux), FS-07 (gardes de publication).
- Menaces : T-07 à réexaminer avec l'envoi continu ; T-10 et T-11 si l'exploitant l'active. Aucune menace ajoutée dans cette
  fiche.
- Hypothèses (H-01 à H-12) : inchangées tant que l'envoi reste désactivé. Activé, il suppose un collecteur tenu par une
  autre personne ([guide](../../exploitation/envoi-du-journal-d-audit.md)).
- Interfaces, ports, points d'accès : une connexion sortante facultative (syslog sur TLS, port 6514 par défaut) et la
  commande `rmm-server compare-audit`, absentes des tableaux d'interfaces de la cible. Aucun port d'écoute nouveau.
- Cryptographie, clés, aléa ([document 04](04-mecanismes-cryptographiques.md)) : TLS 1.2 ou 1.3 vers le collecteur
  (`rustls`, fournisseur `ring`), certificat client facultatif. Le document 04 ne décrit pas cet usage.
- Configuration évaluée et guides ([06](06-installation-securisee.md), [07](07-administration-utilisation.md)) : cinq
  variables facultatives `RMM_AUDIT_EXPORT_*`. Le guide 07 place l'envoi continu hors de la configuration évaluée.

## Preuves

- Essais du plan 08 à rejouer : TEST-03, 08, 28, 29, 30, 36, 43. **Aucun n'a été rejoué pour cette fiche.**
- Essais automatisés : ajoutés ou complétés avec les changements ci-dessus ; leur résultat est celui de la vérification de
  chaque intégration, à rattacher à la version après intégration.
- Documents du dossier mis à jour : registre 22 et cette fiche ; le 30 décembre 2026, 05, 07, 09 et 20 pour l'envoi continu. La [cible](02-cible-de-securite.md) a été modifiée par
  certains des changements ; elle n'a pas été relue en entier pour cette version.

## Conclusion de l'éditeur

- Classement interne : **S** (proposé).
- Proposition : sans objet tant qu'aucune candidate n'est gelée ; analyse d'impact à valider au gel.
- Risque restant : à apprécier par l'éditeur.

## Suites

- Laboratoire consulté / centre de certification informé : non, aucune candidate.
- Exploitants informés : [notes de version](../../exploitation/notes-de-version.md) de la 0.17.30.
- Version retirée : non.
