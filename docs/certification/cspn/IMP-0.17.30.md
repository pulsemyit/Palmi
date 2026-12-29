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

- Résumé : une organisation résiliée n'accepte plus de nouvel appareil. Le journal d'audit peut être envoyé en continu vers
  un collecteur externe, désactivé par défaut. L'entrée d'une réinitialisation
  de mot de passe par lien désigne le compte changé. Des écrans et des noms affichés changent, et la chaîne sait publier les images
  de la branche de sécurité.
- Issues et commits : #443 (`6a8bdb3c`) ; #77 (`f7e3c15d`) ; #442 (`af2168a7`) ; #81 (`700153e3`) ; #80 (`d8464182`) ;
  journal d'audit d'une réinitialisation par lien, suite de #77 (`84d5dd3d`) ; contrôle de construction de l'image Caddy
  (`f5a3b3cf`). Sans effet sur le produit : `43ad889f` (#62, dossier) et `6a02e32b` (#65, dossier).
- Fichiers et composants : `rmm-server` (`server`, `server-api`, `server-core`, `server-gateway`, `server-tasks`), console,
  agent Linux (notification d'accord), `deploy/compose` (surcharge `docker-compose.audit-export.yml`, contrôle de l'image
  `rmm-caddy`), libellés des images,
  `.seve/workflows`, `tools/release`.
- Dépendances : aucun paquet tiers ajouté au verrou. `tokio-rustls` et `thiserror`, déjà présents, ajoutés à `server-tasks` ;
  `rcgen`, déjà présent, ajouté aux essais.
- Migration de base ou modification de données : `0036_export_audit`, appliquée même sans envoi. Colonnes `event_id` et
  `recorded_at` sur les deux journaux d'audit, qui sont réécrits sous verrou ; trois tables pour l'envoi ; rien de supprimé.
- Protocole, compatibilité avec les agents en place : `crates/protocol` inchangé ; aucune mise à jour d'agent nécessaire.

## Effet sur la cible de sécurité

- Biens (B-01 à B-08) : oui. B-05 (traces) : une copie peut exister hors du serveur quand l'envoi est activé. B-03 et B-08 :
  le journal envoyé porte des données des organisations.
- Fonctions de sécurité : oui. FS-05 (enrôlement refusé pour une organisation résiliée), FS-02 et FS-03 (écrans d'une
  organisation résiliée), FS-07 (chaîne de publication de la branche de sécurité), FS-08 (identifiant d'événement, envoi,
  comparaison ; réinitialisation par lien : cible limitée à un mot de passe réellement changé, acteur inconnu, journal de
  l'instance, entrées anciennes non réécrites), FS-09 (réglages nouveaux), FS-10 (nouvelle suite de numéros après une restauration). La conservation des
  traces change quand l'envoi est activé : une entrée en attente n'est pas purgée.
- Menaces : T-07 (altération d'une trace) et T-10 (fuite par les journaux) à réexaminer pour une instance qui active l'envoi.
  Aucune menace ajoutée dans cette fiche.
- Hypothèses (H-01 à H-12) : H-01 inchangée. L'envoi suppose un collecteur tenu par une autre personne, hors de la
  configuration évaluée.
- Interfaces, ports, points d'accès : une connexion sortante nouvelle, TLS vers le collecteur, seulement quand l'envoi est
  activé. Aucun port entrant nouveau.
- Cryptographie, clés, aléa ([document 04](04-mecanismes-cryptographiques.md)) : client TLS 1.2 ou 1.3 et, au choix, clé de
  certificat client lue dans un fichier.
- Configuration évaluée et guides ([06](06-installation-securisee.md), [07](07-administration-utilisation.md)) : l'envoi est
  hors de la configuration évaluée et n'est pas revendiqué dans la [cible](02-cible-de-securite.md).

## Preuves

- Essais du plan 08 à rejouer : TEST-03, 04, 11, 28, 29, 30, 36, 40, 43. **Aucun n'a été rejoué pour cette fiche.**
- Essais automatisés : ajoutés ou complétés avec les changements ci-dessus ; leur résultat est celui de la vérification de
  chaque intégration, à rattacher à la version après intégration.
- Documents du dossier mis à jour : registre 22, cette fiche et le sommaire du dossier.

## Conclusion de l'éditeur

- Classement interne : **S** (proposé).
- Proposition : sans objet tant qu'aucune candidate n'est gelée ; analyse d'impact à valider au gel.
- Risque restant : envoi du journal non éprouvé avec un collecteur courant ; limites connues suivies dans #447. Retour à la
  0.17.29 non essayé.

## Suites

- Laboratoire consulté / centre de certification informé : non, aucune candidate.
- Exploitants informés : [notes de version](../../exploitation/notes-de-version.md) de la 0.17.30.
- Version retirée : non.
