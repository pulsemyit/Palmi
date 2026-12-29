# Référentiel et fournitures pour la préparation CSPN

| Métadonnée | Valeur |
| --- | --- |
| Référence documentaire | RMM-CSPN-REF-001 |
| Révision / date | 0.2 — 27 décembre 2026 (#62 : éditions courantes vérifiées, empreintes, textes manquants, décisions du 25 décembre) ; 0.1 le 4 décembre 2026 |
| État | Projet, à valider avec le CESTI et le CCN. **Un seul des cinq textes principaux est obtenu dans son édition courante** (§ 2.1) |
| Produit étudié | PALMI, nom de code PROJET-RMM ; version déclarée 0.17.26, commit `73c0bdde086500cb9dca43e0682dda21936b0011` |
| Propriétaire proposé | Responsable de la démarche CSPN, à désigner par PULSE MYIT |
| Approbation | Non obtenue ; aucun dépôt de demande ni certificat n'est revendiqué |

## 1. Objet et limites de ce dossier

Ce dossier prépare une évaluation indépendante d'un produit identifié. Il rassemble une proposition de périmètre, la description des mécanismes présents, les écarts constatés et les éléments qui restent à produire. Il ne constitue ni une évaluation officielle, ni un rapport technique d'évaluation de CESTI, ni une attestation de conformité.

Le périmètre à évaluer a été confirmé par l'humain le 25 décembre 2026 : console, serveur et agent Windows x86_64, en auto-hébergement, sans IA. Les agents Linux, macOS, Android et Windows aarch64 en sont exclus. La décision sur chaque composant et chaque interface, son origine et ses preuves sont au [document 16](16-perimetre-et-applicabilite.md). La décision écrite de l'éditeur et l'avis du laboratoire manquent encore. L'absence d'une option dans la configuration évaluée ne suffit pas à démontrer son isolation.

Une revue du dépôt peut établir l'existence d'un contrôle et détecter des incohérences. Elle ne démontre pas à elle seule sa résistance en exploitation, les permissions effectives d'un binaire installé, la configuration du cloud ou la provenance d'une livraison. Chaque affirmation de sécurité devra donc être associée à une preuve portant sur les artefacts effectivement remis.

## 2. Registre des textes

Ce registre fait foi pour les versions, les dates et les empreintes. L'applicabilité de chaque texte au produit est au [document 16](16-perimetre-et-applicabilite.md) § 7.

**Méthode, 27 décembre 2026.** `cyber.gouv.fr` a répondu à chaque requête, catalogue et fichiers, par une page de filtrage des robots. Ce filtre n'a pas été contourné. Les éditions sont donc établies par recoupement :

- **I** : texte du [catalogue ANSSI CSPN][CAT] rendu par un moteur de recherche limité au domaine officiel. C'est un indice, à confirmer dans un navigateur ;
- **A** : copie publique d'une page officielle à l'Internet Archive, avec sa date ;
- **B** : annexe B d'un rapport de certification officiel, obtenu et haché (§ 2.3).

« Manquant » veut dire que le fichier de l'édition courante n'a pas été obtenu. Son contenu n'est alors ni supposé, ni remplacé par une ancienne édition.

### 2.1 Les cinq textes principaux

| Texte | Édition courante | Date du texte | Établi par | Fichier |
| --- | --- | --- | --- | --- |
| ANSSI-CSPN-CER-P-01, procédure de certification | **7.0** | 12 mai 2026 | I ; A : lien « v7.0 » de la [FAQ, copie du 7 décembre 2026][FAQ-A] ; B : 2026/23 et 2026/26 | **Manquant** |
| ANSSI-CSPN-CER-P-02, critères d'évaluation | **5.0** | 12 juillet 2024, applicable au 1er septembre 2024 | I ; A : catalogue du 19 avril 2026 ; B ; page de garde | **Obtenu**, empreinte au § 2.3 |
| ANSSI-CSPN-NOTE-09, contenu de la cible | **1.0** | Non établie | I ; A : catalogue du 19 avril 2026 | **Manquant.** Lu le 4 décembre 2026 sans empreinte conservée |
| ANSSI-CC-CRY-P-01, analyses cryptographiques | **5.0** | 30 juin 2026 | I ; A : catalogue Critères communs du 9 août 2026 ; B : 2026/23 et 2026/24 | **Manquant** |
| ANSSI-CSPN-CER-F-01, formulaire de demande | **14.8** | Non établie | I. La copie du 19 avril 2026 affichait encore 14.7 | **Manquant** (DOCX) |

**CRY-P-01 : édition à faire confirmer.** Le rapport 2026/26, signé le 16 décembre 2026, cite encore la v4.2 du 18 mars 2025, alors que 2026/24, du 17 novembre, cite la v5.0. La cause n'est pas établie. L'édition courante est la v5.0 ; celle qui s'appliquera à cette évaluation se demande au laboratoire (Q-10).

### 2.2 Autres textes suivis

| Texte | Édition repérée | Établi par | Fichier | Rôle dans le projet |
| --- | --- | --- | --- | --- |
| ANSSI-CSPN-NOTE-01 | 4.0 du 12 juillet 2024 | A, B | **Manquant.** Lu le 4 décembre 2026 sans empreinte conservée | Structure du RTE du laboratoire |
| Fournitures cryptographiques | 1.2 | A | **Manquant.** Lu le 4 décembre 2026 sans empreinte conservée | Description des mécanismes |
| ANSSI-PG-083, mécanismes cryptographiques | 3.00 du 20 mars 2026 | B | **Obtenu** | Règles et recommandations |
| Guide de sélection d'algorithmes | 1.0 | Document obtenu | **Obtenu** | Appui de PG-083 |
| ANSSI-CC-NOTE-20 | 1.0 | A | **Obtenu**, copie du 6 avril 2024 | Mise en œuvre des évaluations |
| ANSSI-CC-NOTE-21 | 1.0 du 1er février 2017 | A, B | Manquant | Évaluation d'une gamme |
| ANSSI-CC-NOTE-27 | 1.0 | A | Manquant | Recherche de vulnérabilités publiques |
| ANSSI-CC-VUL-P-01 | 1.0 | I, A | Manquant | Gestion des vulnérabilités |
| ANSSI-CSPN-MAI-P-01 | 1.1 | I, A | Manquant | Continuité d'assurance |
| ANSSI-CSPN-MAI-F-01 | 4.0 | A | Manquant | Demande de confirmation d'impact |
| ANSSI-CSPN-NOTE-06 | 1.2 selon I ; 1.1 selon A et B (2026/26) | I | Manquant | Déploiement sur infrastructure cloud |
| ANSSI-CSPN-NOTE-07 | 2.2 du 28 octobre 2025 | A, B | Manquant | Contrôle d'accès **physique** : son intitulé ne vise pas les droits logiciels du RMM |
| ANSSI-CSPN-NOTE-08 | 1.1 selon I ; 1.0 selon A | I | Manquant | Applications mobiles |
| ANSSI-CC-MAR-P-01 | 2.1 | A | Manquant | Usage de la marque |
| ANSSI-CSPN-AGR-P-01 | 2.0 | A | Manquant | Agrément des centres d'évaluation |
| ANSSI-CSPN-CER-F-04 | 1.0 | Lecture du 4 décembre 2026 | Manquant | Poursuite d'évaluation, si applicable |

Pour NOTE-06 et NOTE-08, l'indice le plus récent est retenu, à confirmer dans un navigateur. Les deux notes sont hors du périmètre actuel.

### 2.3 Fichiers obtenus

| Fichier | Provenance | Octets | SHA-256 |
| --- | --- | --- | --- |
| CER-P-02 v5.0, 19 pages | [Copie Internet Archive du 29 novembre 2025][CRITERES-A] | 435 233 | `2bac8863f5deae29cbcc07e06e71bc40168eb9ff6c57b11c73098d8b58f96b90` |
| NOTE-20 v1.0 | Copie Internet Archive du 6 avril 2024 | 38 281 | `317810f5d9dee418c13b56a918fe83755af86d6d6832e35f1cf07571e7fef452` |
| PG-083 v3.00 | [messervices.cyber.gouv.fr][PG083] | 1 365 473 | `1baf13e8ae81bd476f09aed12885587850429a6925a182b6b8d5c76b31b288ec` |
| Guide de sélection v1.0 | [messervices.cyber.gouv.fr][SELECTION] | 428 530 | `5b48eb227d57be08c7d0365b39e3168be7580222f8c0cf69e044fb9265950281` |
| Rapport ANSSI-CSPN-2026/23 | [messervices.cyber.gouv.fr][R2026] | 855 376 | `2ef374d9e6f77a18a12c4b954b746785f2e4431e0b8a8180f8061cbd0f811a6b` |
| Rapport ANSSI-CSPN-2026/24 | [messervices.cyber.gouv.fr][R24] | 811 796 | `0b1215c8775a89506f8070c151835c6fa46dccd742eb48299b57805e1c9812e7` |
| Rapport ANSSI-CSPN-2026/26 | [messervices.cyber.gouv.fr][R26] | 810 888 | `332c0abd8abf99cfeccaa4b2b526904920146b4b52bb74b98ec72e72db7f0589` |

La taille de la copie de CER-P-02 (425,0 Kio) est celle qu'affichait le catalogue le 19 avril 2026. Cela ne remplace pas une comparaison avec le fichier officiel. Les fichiers ne sont pas versés dans le dépôt.

**Reste à faire par une personne, dans un navigateur, avant tout envoi :**

1. ouvrir le [catalogue][CAT] et confirmer les cinq éditions du § 2.1 ;
2. télécharger CER-P-01 v7.0, NOTE-09 v1.0, CRY-P-01 v5.0 et CER-F-01 v14.8, puis les textes du § 2.2 que le laboratoire juge applicables ;
3. relever la date de consultation, la taille et l'empreinte SHA-256 de chaque fichier, et comparer celle de CER-P-02 ;
4. ranger les fichiers dans l'espace documentaire de l'entreprise, compléter ce registre et faire approuver la liste par le laboratoire.

Les délais, charges, règles de changement en cours d'évaluation et engagements du formulaire se liront dans CER-P-01 v7.0 et CER-F-01 v14.8. Aucun chiffre d'une ancienne édition n'est repris ici.

## 3. Ce que l'évaluation doit établir

[CER-P-02 v5.0][CRITERES-A] articule l'évaluation autour de cinq activités : examen de la cible et de la cryptographie, installation, analyse documentaire et des processus, conformité des mécanismes, puis résistance aux attaques. La protection de l'hôte fait partie du problème : pour ce RMM, les privilèges du service agent et les opérations distantes doivent donc être examinés. L'évaluateur n'écarte pas non plus les attaques qui passent par l'environnement, ni celles que permettent des fonctions ou des interfaces absentes de la cible (E_CSPN_P5_1 et P5_2). Une option coupée mais encore joignable entre donc dans son analyse.

Les fournitures obligatoires au démarrage comprennent la cible de sécurité, les fournitures cryptographiques applicables et les guides opérationnels. Les documents de cycle de vie sont classés parmi les fournitures facultatives par le §4.1.2 ; cela ne dispense pas de justifier la sécurité de la génération et de la livraison lorsque celles-ci conditionnent une fonction revendiquée.

Un résultat d'audit automatisé n'est pas une décision CSPN. Les recommandations internes de ce dossier, par exemple une SBOM exploitable, une politique d'habilitation ou une campagne de tests multi-organisations, sont des moyens de préparation. Leur statut formel doit être rattaché à une exigence, à une fonction annoncée ou à une décision du CCN, et pas seulement au nom d'un outil.

## 4. Plan de contrôle de la cible de sécurité

La matrice suivante repère les exigences de NOTE-09 v1.0 sans remplacer le texte officiel. Elle vient de la lecture du 4 décembre 2026 ; elle est à confronter au texte archivé (RES-01 de la [cible](02-cible-de-securite.md)).

| Identifiants | Contrôle documentaire |
| --- | --- |
| E_CSPN_ST_1–3 | Chapitres complets, compréhension par les utilisateurs, présentation loyale |
| E_CSPN_ST_4–6 | Produit complet, frontières, version et fonctionnalités |
| E_CSPN_ST_7–8 | Concepteurs identifiés et domaines d'agrément |
| E_CSPN_ST_9–10 | Environnement et position de confiance de chaque composant |
| E_CSPN_ST_11 | Dépendances, versions, maintenance et modifications |
| E_CSPN_ST_12–14 | Biens, utilisateurs humains et systèmes ; accès physique si pertinent |
| E_CSPN_ST_15 | Interfaces restant opérées par le développeur, notamment les mises à jour |
| E_CSPN_ST_16–17 | Mesures environnementales, responsabilités et menaces réalistes |
| E_CSPN_ST_18–20 | Fonctions de sécurité, couverture des menaces et admissibilité |
| E_CSPN_ST_21–23 | Interfaces, surface d'attaque et fonctions désactivées |

Pour une solution client-serveur, l'agent et le serveur doivent être pris en compte. Un composant fourni par l'éditeur et non maîtrisé par l'utilisateur ne peut être écarté par une simple hypothèse de confiance. Certaines annexes techniques peuvent être retirées de la version publique de la cible ; elles restent nécessaires au dossier d'évaluation.

### Application proposée au RMM

La cible devra permettre de répondre concrètement à ces questions :

- Quel ensemble de binaires, d'images, de migrations et de paramètres correspond au produit livré ?
- La console, les services Rust et le relais sont-ils déployés sur un même hôte ou sur plusieurs ? Où s'arrêtent les canaux chiffrés ?
- Quels utilisateurs peuvent administrer l'instance, une organisation, un groupe ou une machine ? Quels comptes techniques peuvent déclencher une opération ?
- Quel poste, navigateur ou agent peut être malveillant sans invalider les protections revendiquées ?
- Quelle propriété empêche une opération autorisée pour un client d'atteindre un autre client ?
- Comment les identités d'agents, les clés, les jetons et les mises à jour sont-ils acceptés, renouvelés et révoqués ?
- Quelles fonctions restent accessibles quand une option est désactivée dans la console ?
- Quel contrôle déterministe borne les appels MCP et les demandes générées par une IA ?
- Comment un exploitant constate-t-il une configuration non admissible et revient-il à une configuration prise en charge ?

Ces questions sont une grille de travail spécifique au projet, et non une liste de vulnérabilités constatées.

## 5. Cryptographie : dossier à constituer

Le guide actuel [ANSSI-PG-083 v3.00 du 20 mars 2026][PG083] distingue règles, recommandations et exigences liées à une prétention de sécurité post-quantique. Une affirmation de résistance quantique doit donc être explicite. L'absence de mécanisme post-quantique n'est pas, à elle seule, une conclusion d'échec CSPN. Pour les primitives classiques, la conformité des tailles ne suffit pas : protocole, gestion des clés et implémentation restent à examiner.

Le [guide de sélection d'algorithmes][SELECTION] complète PG-083. Il ne transforme pas toute bibliothèque utilisant un algorithme standard en composant validé par l'ANSSI. Les fournisseurs cryptographiques utilisés selon les systèmes et architectures doivent être identifiés séparément.

En suivant les fournitures cryptographiques v1.2, le dossier présentera le produit, ses propriétés attendues, les mécanismes et protocoles, les formats, la génération d'aléa et le cycle de vie des clés. Les spécifications doivent être suffisamment précises pour comprendre les constructions, les paramètres et les conditions d'erreur. Le code des primitives et leurs appels doivent être rendus accessibles au laboratoire selon CRY-P-01 dans sa version applicable.

### Inventaire concret à remettre

Pour chaque usage — TLS, authentification des agents, jeton console/API, contrôle du relais, stockage d'un secret, signature d'une mise à jour, empreinte d'un fichier — produire une ligne contenant :

| Champ | Contenu attendu pour le RMM |
| --- | --- |
| Usage et propriété | Confidentialité, authenticité, intégrité, anti-rejeu ou autre propriété précisément formulée |
| Implantation | Fichier et fonction, bibliothèque, version verrouillée, fournisseur et options de compilation |
| Paramètres | Algorithme, taille de clé, protocole, suite, encodage, nonce, tag et paramètres de dérivation |
| Identités | Partie authentifiée, racines de confiance, identifiant d'organisation ou de machine lié au message |
| Gestion des clés | Création, propriétaire, stockage, droits, durée, rotation, révocation, sauvegarde et destruction |
| Aléa | API système appelée, erreurs possibles, comportement au démarrage et absence de repli faible |
| Limites | Volumes, durée, épuisement des compteurs, rejeu, réutilisation et retour à une ancienne version |
| Vérification | Tests positifs, négatifs, vecteurs publics applicables et preuve de configuration effective |

Ce tableau est un format de collecte proposé pour le projet. Un champ inconnu doit rester identifié comme tel ; il ne doit pas recevoir une valeur par défaut supposée sûre.

## 6. Registre des livrables et responsabilités

| Livrable | Producteur / validation | Nature et état attendu |
| --- | --- | --- |
| Formulaire CER-F-01 actuel | Commanditaire, développeur, CESTI selon les signatures prévues | Demande officielle ; compléter les coordonnées légales, engagements et signatures réels, sans les inventer |
| Cible de sécurité | Éditeur ; revue CESTI puis recevabilité CCN | Fourniture formelle ; périmètre, hypothèses et propriétés encore à approuver |
| Dossier cryptographique et sources associées | Éditeur ; analyse par le laboratoire compétent | Fourniture formelle applicable au RMM ; versions et paramètres à prouver |
| Guides d'installation, d'administration et d'utilisation sécurisées | Éditeur ; revue CESTI | Fournitures formelles ; commandes et paramètres vérifiés sur la configuration candidate |
| Produit, plateforme et jeux de comptes de test | Éditeur / exploitant du banc | Fournitures techniques ; reproductibles sans accès à un parc client |
| Inventaire de livraison et empreintes | Éditeur | Moyen de maîtriser la version ; aucune empreinte de binaire ne doit être fabriquée à partir du seul SHA Git |
| Architecture et cartographie des flux | Éditeur | Pièces de soutien à la cible et à la cryptographie |
| Analyse de menaces et matrice des permissions | Éditeur / responsable sécurité | Pièces de soutien propres au RMM ; ne pas annoncer un EBIOS complet si les ateliers n'ont pas eu lieu |
| Inventaire de dépendances / SBOM et traitement des avis | Éditeur | Pièces de soutien à l'inventaire des composants et à la recherche de vulnérabilités |
| Plan de tests et résultats internes | Éditeur | Préparation et preuves ; résultats distincts des futurs essais indépendants |
| Procédure de livraison et maintenance | Éditeur | Cycle de vie proposé ; validation des engagements et de leur faisabilité |
| Registre d'écarts et suivi des corrections | Éditeur | Chaque écart relié au code, à une issue, à un test et à une preuve de clôture |
| Rapport technique d'évaluation (RTE) | **CESTI** | Résultat indépendant conforme à NOTE-01 ; non produit dans cette préparation |
| Analyse cryptographique indépendante | CESTI / intervenant compétent suivant CRY-P-01 | Résultat indépendant, éventuellement inclus dans le RTE |
| Rapport de certification et certificat | **ANSSI** | Décision future ; ni gabarit rempli ni certificat anticipé dans ce dépôt |
| Dossier de continuité d'assurance | Commanditaire, CESTI si demandé, CCN | À préparer lors d'une évolution après certification, selon MAI-P-01 |

NOTE-01 v4.0 exige du laboratoire un rapport structuré, des fiches de tests et une classification des vulnérabilités. Une fiche interne facilitera la transmission si elle précise : identifiant, version, fonction, prérequis, opérations, attendu, observé, pièces jointes et conclusion. Le laboratoire reste responsable de sa stratégie et de ses résultats.

## 7. Décisions à obtenir et pièces à geler

### Décisions de cadrage

| Sujet | Décidé | Reste à obtenir |
| --- | --- | --- |
| Éditeur et commanditaire | PULSE MYIT porte la demande : humain, 25 décembre 2026 | Concepteur et titulaire du certificat, pouvoirs de signature, coordonnées, **hors du dépôt** (ADM-01) |
| Produit | Nom présenté PALMI : humain, 25 décembre 2026 | Version candidate (#83), construite après le renommage de l'agent Windows (fait dans le code le 27 décembre 2026) |
| Configuration | Console, serveur, agent Windows x86_64, auto-hébergement, sans IA : humain, 25 décembre 2026. Caddy et PostgreSQL : statut ouvert jusqu'à l'avis du laboratoire, humain, 27 décembre 2026. Stripe et Feedback Hub exclus : délégation, 17 décembre 2026 | Décision écrite, versions de Windows et de l'hôte, preuves d'exclusion (#65) |
| Laboratoire | — | Domaines logiciel, web et cryptographie en cours de validité ; indépendance ; chiffrage ([12](12-dossier-administratif.md) § 4 à 6) |
| Éligibilité | IA hors périmètre | Avis du CCN. La [FAQ de l'ANSSI][FAQ-A] exclut un produit dont la sécurité repose sur l'IA, et renvoie au CCN pour une intégration fonctionnelle |
| Référentiel | Éditions courantes repérées (§ 2) | Textes manquants ; liste approuvée par le laboratoire ; dispositions applicables des guides MFA, TLS et GNU/Linux |
| Pièces confidentielles | Dans un espace documentaire de l'entreprise, jamais dans le dépôt : humain, 25 décembre 2026 (ADM-11) | Accès nominatifs et durée de conservation |

### Paquet de livraison proposé

Le paquet remis devrait contenir un manifeste unique reliant : tag et commit, sources, binaires Windows, images serveur par digest, migrations, fichiers de configuration expurgés, dépendances exactes, guides révisés, cible révisée et preuves. Chaque document possède un identifiant, une révision, un propriétaire, une date et un état d'approbation. Les secrets de test sont remis séparément ; les secrets de production n'entrent jamais dans le paquet.

Le banc utilise des organisations et postes fictifs, des rôles distincts et des comptes capables d'exercer les cas de refus. Son installation doit pouvoir être refaite à partir des seules fournitures. Les actions de correction pendant l'évaluation seront soumises aux règles du schéma et aux décisions du CCN ; le dépôt de développement peut continuer à évoluer, mais ne remplace pas automatiquement la version remise.

## 8. Maintenance et communication

La [FAQ officielle][FAQ] indique une validité CSPN maximale de trois ans, une portée attachée à une version et à des fonctions définies, et une certification non garantie. Une nouvelle release ne reçoit pas automatiquement le statut d'une précédente version. La procédure CSPN de continuité d'assurance doit être appliquée aux changements ; la procédure CC de même nom ne doit pas être substituée silencieusement.

Le dispositif proposé pour le projet comprend un responsable de traitement, un canal privé de signalement, la surveillance des dépendances, un registre d'impact sur la version candidate ou certifiée, les décisions de correction et les notifications exigées. Les délais réglementaires ou de notification au CCN doivent être repris de VUL-P-01 et du dossier contractuel effectivement approuvés, sans inventer un délai ANSSI. État de lecture de ces textes au 25 décembre 2026 : [document 11](11-vulnerabilites-et-maintenance.md), § 8.

Les formulations autorisées à ce stade sont « préparation à une éventuelle évaluation CSPN » et « périmètre candidat ». « Certifié ANSSI », « agréé ANSSI », « qualifié » ou l'apposition du Visa ne correspondent pas à l'état de cette démarche.

## 9. Conditions de passage à un dépôt de demande

- Les textes marqués « Manquant » au § 2.1 ont été obtenus, lus et archivés avec leur empreinte.
- Le périmètre a fait l'objet d'une décision écrite et d'une revue contradictoire ; le CESTI a donné son avis de cadrage et les points qui demandent une décision du CCN sont identifiés ([16](16-perimetre-et-applicabilite.md) § 10).
- Les issues bloquantes ont des preuves de correction et de non-régression, ou une décision de cadrage explicite.
- Les guides décrivent une configuration réelle, obtenue à partir d'une installation neuve.
- La cible ne revendique que des fonctions présentes dans les artefacts remis.
- L'inventaire cryptographique, les dépendances, les interfaces et la matrice des permissions sont complets pour le périmètre.
- Les tests internes sont datés et rattachés au commit ainsi qu'aux binaires utilisés ; les tests non exécutés restent signalés.
- Le formulaire officiel courant est complété par les personnes habilitées et accompagné des pièces demandées.

La [page du référentiel CCN][DEPOT] décrit l'envoi électronique des demandes à `certification@ssi.gouv.fr`, avec le formulaire et les fournitures nécessaires. Ce dossier ne déclenche aucun envoi.

## Sources

Consultées le 27 décembre 2026. Un catalogue établit une édition annoncée ; il ne remplace pas la lecture du texte. En cas d'écart avec cette synthèse, le texte officiel courant l'emporte.

[CAT]: https://cyber.gouv.fr/offre-de-service/solutions-certifiees-et-qualifiees/comprendre-levaluation-de-securite/certification-de-produits/referentiel-dexigences-pour-la-certification/documents-applicables-certification-de-securite-de-premier-niveau/
[CRITERES-A]: https://web.archive.org/web/20251129205404/https://cyber.gouv.fr/sites/default/files/document/ANSSI-CSPN-CER-P-02%20Criteres_pour_evaluation_en_vue_d%27une_CSPN_v5.0.pdf
[PG083]: https://messervices.cyber.gouv.fr/documents-guides/anssi-guide-mecanismes-crypto-3.00.pdf
[SELECTION]: https://messervices.cyber.gouv.fr/documents-guides/anssi-guide-selection_crypto-1.0.pdf
[R2026]: https://messervices.cyber.gouv.fr/visas/ANSSI-CSPN-2026-23-rapport.pdf
[R24]: https://messervices.cyber.gouv.fr/visas/ANSSI-CSPN-2026-24-rapport.pdf
[R26]: https://messervices.cyber.gouv.fr/visas/ANSSI-CSPN-2026-26-rapport.pdf
[FAQ]: https://cyber.gouv.fr/offre-de-service/solutions-certifiees-et-qualifiees/comprendre-levaluation-de-securite/faq-qualification-certification/
[FAQ-A]: https://web.archive.org/web/20261207172309/https://cyber.gouv.fr/offre-de-service/solutions-certifiees-et-qualifiees/comprendre-levaluation-de-securite/faq-qualification-certification/
[DEPOT]: https://cyber.gouv.fr/offre-de-service/solutions-certifiees-et-qualifiees/comprendre-levaluation-de-securite/certification-de-produits/referentiel-dexigences-pour-la-certification/
