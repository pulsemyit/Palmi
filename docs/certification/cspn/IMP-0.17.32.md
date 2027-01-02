# Fiche de changement IMP-0.17.32

Modèle : [registre d'impact](22-registre-impact-et-fiche-de-changement.md), § 3. **Proposée par un agent, ni relue ni validée.**

## Identification

- Version et commit : 0.17.32, `33efd2a875bbfea7d52c919eace6ec3dbd3b326d`.
- Version de référence et commit : 0.17.20, `ff711e80a800e60baa1b3e98e8475f042e26a7f0` (aucune candidate gelée). Écart
  décrit ici : depuis la 0.17.31, `df69376b46363692e992ee6932f545d03a11bed7`.
- Type : évolution et corrections. Cette fiche ne qualifie aucune vulnérabilité et ne porte aucune référence
  `VUL-AAAA-NNN` ; cette qualification relève du [document 11](11-vulnerabilites-et-maintenance.md), § 3 et 4.
- Rédigée par : agent (Claude Code) / relue par (deux personnes) : à faire / date : 31 décembre 2026.

## Ce qui change

- Résumé : la console gagne la recherche rapide, le redémarrage d'un appareil, des exports CSV, des gestes sur les tâches
  planifiées et les invitations, et un courriel facultatif pour les demandes d'agent IA. Les traitements restés en cours,
  l'envoi du journal d'audit et plusieurs écrans sont corrigés. Le profil d'instance certifié avance (lots 2 à 5, 7 et 8), inactif.
- Issues et commits : #463 (`b706eb16`) ; #488 (`5c3ffdf0`) ; #487 (`e1bef486`) ; #465 (`7a1f4e58`) ; #469 (`f1a7f3f6`) ;
  #486 (`6fa37b48`) ; #464 (`9e34fbb5`) ; #457 (`84488d40`) ; #459 (`50c17ae5`) ; #455 (`d234c4ab`) ; #65 (`517962bf`,
  `13c472d4`, `aaba5b4f`, `2911a626`) ; #502 (`07733149`) ; #500 (`c13cbfe5`) ; #453 (`81b2f105`, `694de9fc`,
  `06777f15`) ; #505 (`706307be`) ; #503 (`07c8f96a`) ; #163 (`99bfef84`, `ededa19d`) ; #447 (`11b10c50`) ; #460
  (`f7e50930`) ; #489 (`53a4bc5d`) ; #501 (`5c1adcb8`) ; cible d'audit inconnue (`286bb2fd`). Essais et site :
  `7951d476`, `9206f4e5`, `bd1d102a`. Lot 7 du profil : #65 (`049cc01a`) ; essais : `43683caf`. Lot 8 : #65
  (`45c4cb62`). Dépendances : `35976ea4` et `c02fcea5` (#539, #540). Mise en ligne d'un appareil non enregistrée :
  `0d1930c5` ; essai de la console : `c241c4a8`.
- Fichiers et composants : `rmm-server` (`server-core`, `server-api`, `server-gateway`, `server-tasks`, `server`), console
  (`apps/console`), `packages/shared`, `packages/api-client`, `packages/user-docs`, `deploy/compose/caddy`, essais de
  `build/agent-windows`, `.seve/workflows`, `tools`, site.
- Dépendances ajoutées, montées ou retirées : aucun paquet tiers nouveau dans les verrous ; `ws` monte de 8.23.0 à
  8.23.4 et `js-yaml` de 4.3.2 à 4.3.3 (`pnpm-lock.yaml`, avis de sécurité) ; `sqlx`, déjà présent, devient aussi une
  dépendance d'essai de rmm-server ; `ed25519-dalek` et `hex`, déjà présents, deviennent des dépendances directes de
  `rmm-server-core`.
- Migration de base ou modification de données : migration additive de rmm-server `0037_profil_instance`, table
  `rmm.instance_profile_marks` vide hors du profil ; `0038_versions_certifiees`, tables `rmm.certified_agents_list` et
  `rmm.certified_agents_revoked_keys`, vides, sans effet hors du profil. La migration du schéma `auth` de la console ajoute la colonne
  facultative `user.aiActionMail` et la table `aiActionNotice`.
- Protocole, compatibilité avec les agents en place : `crates/protocol` et les agents inchangés. Dans le profil certifié,
  la passerelle refuse les agents hors profil.

## Effet sur la cible de sécurité

- Biens (B-01 à B-08) : pas de bien nouveau identifié. Le journal d'audit et les résultats de script peuvent désormais
  sortir en fichier CSV, avec les droits de lecture existants ; un courriel peut signaler une demande d'agent IA, sans le
  script ni le nom des appareils.
- Fonctions de sécurité : oui. FS-01 (invitations, fermetures du profil dans l'authentification, sessions et jetons antérieurs refusés
  dans le profil), FS-02 et FS-03 (nouvelles
  routes, étanchéité complétée dans `c3_etancheite.rs`, `c3_http.rs` et `c3-console.spec.ts`), FS-04 et FS-11 (refus et
  bornes de la passerelle), FS-07 (liste signée des versions d'agent certifiées : une mention dans la liste des versions,
  sans clé d'éditeur à ce jour), FS-06 (redémarrage par exécution de script, transferts), FS-08 (export et envoi du journal
  d'audit, cible des entrées, préparation, entrée et sortie du profil tracées), FS-09 (filtre d'adresses IP de Caddy, en-tête de profil), FS-12 (courriel des demandes
  d'agent IA ; IA fermée dans le profil).
- Menaces : T-02, T-05 et T-07 à réexaminer ; aucune menace ajoutée dans cette fiche.
- Hypothèses (H-01 à H-12) : pas de changement identifié. Le courriel facultatif passe par le serveur de courriel déjà
  configuré.
- Interfaces, ports, points d'accès : `POST /api/v1/audit/export` ; `POST` sur les routes `run`, `suspend` et `resume` des
  tâches planifiées ; `GET` et `PUT /api/console/ai-action-mail`. `POST /api/v1/executions` admet, « Scripts » coupé, la
  seule annulation d'un redémarrage prévu. Commandes `console-admin profile prepare` et `profile status`. `PUT /api/v1/agent-certification`, réservée à
  l'administrateur de l'instance, en 404 pour lui hors du profil ; `GET /api/v1/agent-releases` rend les champs
  `certified` et `certification` dans le profil seulement. Aucun port
  d'écoute nouveau.
- Cryptographie, clés, aléa ([document 04](04-mecanismes-cryptographiques.md)) : un mécanisme nouveau, la signature
  Ed25519 de la liste des versions certifiées (CR-22) ; les clés de l'éditeur restent à créer.
- Configuration évaluée et guides ([06](06-installation-securisee.md), [07](07-administration-utilisation.md)) : aucune
  variable nouvelle ; les fichiers de `caddy/profils/` changent.
  `RMM_AUDIT_EXPORT_ADDRESS` est interdite dans le profil (révision 7) ; la route d'import y
  entre avec la révision 8.

## Preuves

- Essais du plan 08 à rejouer : TEST-08, 10, 11, 13, 15, 18, 26, 27, 28, 29, 32, 43. **Aucun n'a été rejoué pour cette
  fiche.**
- Essais automatisés : ajoutés ou complétés avec les changements ci-dessus ; leur résultat est celui de la vérification de
  chaque intégration, à rattacher à la version après intégration.
- Essais non faits : redémarrage sur un appareil réel et courriel avec un vrai serveur de courriel.
- Documents du dossier mis à jour : registre 22, cette fiche, [05](05-menaces-et-risques.md) et
  [09](09-matrice-exigences-preuves.md) ; d'autres l'ont été avec les changements. La
  [cible](02-cible-de-securite.md) n'a pas été relue en entier pour cette version.

## Conclusion de l'éditeur

- Classement interne : **S** (proposé).
- Proposition : sans objet tant qu'aucune candidate n'est gelée ; analyse d'impact à valider au gel.
- Risque restant : à apprécier par l'éditeur.

## Suites

- Laboratoire consulté / centre de certification informé : non, aucune candidate.
- Exploitants informés : [notes de version](../../exploitation/notes-de-version.md) de la 0.17.32.
- Version retirée : non.
