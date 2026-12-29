# Gestion des vulnérabilités et maintien de la confiance

| Métadonnée | Valeur |
| --- | --- |
| Référence | RMM-CSPN-VUL-001 |
| Révision / date | 0.4 — 29 décembre 2026 (choix de livraison de la branche de sécurité) ; 0.3 — 29 décembre 2026 (failles `HIGH` déjà corrigées en amont, préparation de la branche de sécurité) ; 0.2 — 25 décembre 2026 (DOS-11 / [#80](https://github.com/pulsemyit/Palmi/issues/80)) |
| État | Projet de procédure ; choix principaux **décidés par l'éditeur les 25 et 27 décembre 2026** (§ 10), personnes à nommer |
| Base examinée | `main` au commit `d56a6935` (après la 0.17.24) ; § 6, 8 et 10 revus sur `03c67087` (après la 0.17.28) ; la révision 0.1 portait sur la 0.9.0 |
| Propriétaire | Titulaire (§ 2), à nommer |
| Approbation proposée | Direction, responsable produit et responsable exploitation |

**Comment lire.** « Constaté » : vu le 25 décembre 2026, avec sa source. « Décidé » : choisi par l'éditeur le 25 décembre
2026, sauf autre date (§ 10). « Proposé » : n'engage personne avant une décision de l'éditeur. Les pièces à utiliser au quotidien sont à part :

- [22 — registre d'impact et fiche de changement](22-registre-impact-et-fiche-de-changement.md) ;
- [23 — exercice sur une vulnérabilité fictive et simulations de la veille](23-exercice-vulnerabilite-fictive.md).

## 1. Ce qui existe

[SECURITY.md](../../../SECURITY.md) est la seule politique qui engage l'éditeur. Elle prévoit :

- un signalement privé, par GitHub ou à `hello@pulsemyit.fr`, et jamais par une issue publique ;
- un accusé de réception sous **cinq jours ouvrés** ;
- un échange privé pendant l'analyse, puis un avis publié **avec la version corrigée**, qui crédite le rapporteur s'il
  le souhaite ;
- des correctifs pour **la dernière version publiée en 0.x uniquement** ;
- la mise à jour du serveur avant celle des agents.

Rien dans ce document ne modifie SECURITY.md, un contrat ou une obligation légale.

Constats de l'issue #80, qui décrit la 0.9.0, revérifiés sur le code actuel :

| Sujet | Constaté le 25 décembre 2026 | Reste ouvert |
| --- | --- | --- |
| Signalement privé GitHub | Activé (API publique de GitHub, `private-vulnerability-reporting`) ; aucun avis publié à ce jour | Qui reçoit et répond |
| Adresse `hello@pulsemyit.fr` | Publiée | Destinataires, suppléance et suivi des délais : non vérifiés |
| Veille sans commit | En place depuis le 8 décembre 2026 (§ 6) | Titulaire à nommer (§ 2) |
| Exceptions de l'audit | Datées ; l'échéance de 90 jours est imposée par le contrôle depuis #80 | Nom de la personne qui les suit |
| Images | Une faille `CRITICAL` bloque la publication ([10](10-configuration-et-livraison.md), § 2.4) | `HIGH` : ne bloque pas, même déjà corrigée en amont, décidé (§ 6). Reste à ouvrir le registre d'exceptions |
| « Dernière version publiée » | Le site propose le serveur 0.17.24 et les agents 0.17.17 ; la page Releases de GitHub affiche 0.17.1 | Sens décidé : le couple proposé par le site (§ 8). Page Releases à tenir à jour ou à retirer |
| Version candidate | Aucune | Support décidé du gel à la décision de certification (§ 8) ; chaîne de livraison prête, essayée à blanc seulement |

## 2. Rôles

**Décidé par l'éditeur le 25 décembre 2026 (D-VUL-01) : un titulaire, un suppléant et un second lecteur**, soit trois
personnes. Leurs noms ne sont pas donnés, ni leur accord pour les publier : ce document n'écrit que les fonctions.

| Fonction | Personne | Rôle |
| --- | --- | --- |
| Titulaire | À nommer | Tient les quatre missions ci-dessous et suit les exceptions |
| Suppléant | À nommer | Remplace le titulaire, avec les mêmes accès |
| Second lecteur | À nommer | Relit chaque correctif ; toujours une autre personne que son auteur |

| Mission du titulaire | Contenu |
| --- | --- |
| Triage (responsable sécurité produit) | Lire le canal privé, accuser réception, qualifier, tenir le registre privé et les exceptions |
| Correction (responsable technique) | Corriger ou faire corriger, chercher les chemins voisins, écrire le test de régression |
| Publication et retrait (responsable de livraison) | Publier la version corrigée, retirer la version touchée ([`release.md` § 7](../../exploitation/release.md)), contrôler les preuves de provenance |
| Notification | Avertir les exploitants, publier l'avis, saisir l'ANSSI et les autorités (§ 5) |

La direction arbitre les moyens, le support, le risque résiduel et la communication.

- Les accès du suppléant sont vérifiés avant un congé. Aucune astreinte 24 h/24 n'est supposée.
- Ce dépôt est public : n'y écrire un nom qu'avec l'accord de la personne. La liste nominative se tient dans l'espace privé.
- L'exploitant d'une instance réduit l'exposition, installe les correctifs et vérifie leur déploiement chez lui.

### RACI de traitement proposé

Les colonnes Sécurité produit, Technique et Livraison sont des missions du titulaire.

R = réalise ; A = assume la décision finale ; C = consulté ; I = informé. Le CESTI et le CCN conservent leurs décisions indépendantes ; ce tableau n'impose aucun engagement à ces organismes.

| Activité | Direction | Sécurité produit | Technique | Livraison | Exploitant |
| --- | --- | --- | --- | --- | --- |
| Réception et triage | I | A/R | C | I | C |
| Mesure conservatoire d'une instance | I | C | C | I | A/R |
| Correction et tests | I | A | R | C | C |
| Approbation de la release de sécurité | A | C | C | R | I |
| Analyse d'impact sur la cible candidate/certifiée | I | A/R | C | C | C |
| Relation CESTI/CCN et dossier d'impact | A | R | C | C | I |
| Communication coordonnée | A | R | C | C | C |

## 3. Canal privé et publication coordonnée

| Étape | Où | Ce qui peut y figurer |
| --- | --- | --- |
| Signalement et échanges | Avis privé GitHub, ou `hello@pulsemyit.fr` recopié dans un avis privé | Tout, sauf secrets et données de clients |
| Registre et preuves | Registre privé (§ 4) | Tout, traces expurgées |
| Suivi public éventuel | Issue GitHub | Référence `VUL-AAAA-NNN` et objectif du correctif ; ni composant précis, ni scénario |
| Tâche Sève du correctif | Titre **et consigne** | Texte neutre et référence : tous deux deviennent publics à l'intégration |
| Avis public | GitHub Security Advisories et [notes de version](../../exploitation/notes-de-version.md) | Versions touchées et corrigées, impact, mesure d'attente, crédit |

**L'intégration publie le correctif avant la version.** `main` est public : le commit est lisible dès l'intégration, et
son message reprend le titre et le début de la consigne de la tâche (constaté sur `d56a6935`). De la 0.17.21 à la 0.17.24,
il a fallu ensuite de 10 à 55 minutes pour que les images soient publiées, et de 20 à 82 minutes pour l'agent Windows
signé. D'où trois règles proposées :

1. écrire une consigne et un titre neutres dès l'ouverture de la tâche ;
2. n'intégrer le correctif qu'une fois la montée de version prête, et enchaîner les deux ;
3. publier l'avis dès que le site propose le couple serveur et agents corrigé (sens décidé de « dernière version publiée »,
   § 8).

Avertir en privé un exploitant exposé, ou une autorité, n'attend jamais l'avis public.

## 4. Registre privé des vulnérabilités

Le registre est tenu **hors de ce dépôt**. Chaque signalement y reçoit une référence `VUL-AAAA-NNN`, sans indice dans son
libellé.

États : `reçu` → `en qualification` → `confirmé`, ou `non reproduit / hors périmètre` → `mesure conservatoire` →
`correctif en revue` → `recette` → `livraison disponible` → `communication coordonnée` → `clôturé`. Un rejet est justifié et
reste dans l'historique.

La reproduction se fait sur un banc isolé, avec des données fictives. Les secrets, jetons et traces de clients sont
expurgés avant tout partage.

### Fiche de traitement

| Champ | Valeur à renseigner |
| --- | --- |
| Identifiant / responsable | Référence interne et personnes chargées du traitement |
| Version / composant / configuration | Serveur, console, agent et architecture ; version candidate ou certifiée si concernée |
| Bien et frontière atteints | Référence B/FS/T de la cible, organisation, machine, rôle, hôte |
| Conditions | Authentification nécessaire, exposition, privilège, interaction et capacité de l'attaquant |
| État de preuve | Hypothèse, reproduction sur banc, résultat confirmé ; ne pas confondre les trois |
| Impact | Confidentialité, intégrité, disponibilité ; étendue à un poste, une organisation ou plusieurs |
| Mesure conservatoire | Action, responsable, effet attendu, vérification et durée prévue |
| Correctif | Commit, revue indépendante, migration et compatibilité |
| Preuves | Tests avant/après, versions réellement exécutées, fichiers expurgés et identifiants de campagne |
| Impact certification | Cible, guides, crypto ou hypothèses modifiés ; avis CESTI/CCN requis |
| Publication | Version corrigée disponible, destinataires informés, accord de coordination et texte approuvé |

## 5. Priorités, objectifs et notifications

### Objectifs internes

**Décidé par l'éditeur le 25 décembre 2026 (D-VUL-02) : des objectifs de correction internes de 7, 15, 30 et 90 jours, revus
après trois mois de mesures.** SECURITY.md ne change pas.

Le niveau se motive par l'impact sur un outil d'administration privilégié, pas par une note automatique. Dire qu'une
dépendance vulnérable n'est pas atteignable demande un argument vérifiable.

| Niveau | Exemple d'impact | Correction, en jours calendaires (**décidé**) | Première analyse après réception (proposé) |
| --- | --- | --- | --- |
| Critique | Compromission distante privilégiée, atteinte inter-organisations majeure, compromission d'une clé de livraison, exploitation active | **7 jours** | Même jour ouvré, avec escalade immédiate ; mesure d'attente sous 24 h si réalisable |
| Élevé | Escalade de rôle, accès sensible non autorisé, défaut important de révocation | **15 jours** | Un jour ouvré |
| Modéré | Dégradation limitée avec prérequis importants ou mesure compensatoire efficace | **30 jours** | Trois jours ouvrés |
| Faible | Défense supplémentaire sans compromission démontrée | **90 jours** | Cinq jours ouvrés |

Ces objectifs sont **internes** : ni délai ANSSI, ni engagement envers les utilisateurs. Le seul engagement publié reste l'accusé
sous cinq jours ouvrés.

Mode de calcul proposé : le délai part de la confirmation de la vulnérabilité. Il est tenu quand le site propose le couple
corrigé, pas quand toutes les instances l'ont installé.

Le titulaire note pour chaque cas la réception, la confirmation et la publication. La revue a lieu après trois mois de ces
mesures ; il en inscrit la date de départ au registre.

Si une échéance n'est pas tenable, le titulaire écrit la raison, la mesure d'attente, la nouvelle date et l'arbitrage.

**Repère mesuré.** Temps entre l'ouverture et la clôture des issues de sécurité closes du dépôt, au 25 décembre 2026 :

| Gravité | Issues closes | Médiane | Maximum |
| --- | --- | --- | --- |
| Haute | 2 | 5,6 jours | 7,2 jours |
| Moyenne | 30 | 4,5 jours | 9,8 jours |
| Basse | 47 | 7,2 jours | 18,1 jours |

Ces chiffres sont favorables : les défauts viennent surtout d'audits internes, déjà localisés ; la clôture marque
l'intégration et non la publication ; les issues encore ouvertes ne sont pas comptées ; la période couvre un mois.

### Notifications

| Destinataire | Déclencheur | Délai | Source et niveau de lecture |
| --- | --- | --- | --- |
| Rapporteur | Tout signalement | 5 jours ouvrés pour l'accusé | SECURITY.md |
| Exploitants connus | Exposition réelle, mesure à prendre | Aucun délai fixé | Aucun moyen de joindre les exploitants auto-hébergés n'est relevé : voir l'exercice ([23](23-exercice-vulnerabilite-fictive.md), § 5) |
| Centre de certification (CCN), **pour un produit certifié** | Toute vulnérabilité, avec son analyse d'impact | « Sans délai » ; aucun chiffre lu | Engagement du commanditaire écrit dans les certificats [ANSSI-CSPN-2026/12][C12] et [2026/16][C16], lus le 25 décembre 2026 ; détail dans VUL-P-01, **non lu** (§ 8) |
| ANSSI, au titre du [code de la défense][L2321], art. L. 2321-4-1 | Vulnérabilité significative d'un logiciel, ou incident chez l'éditeur | À relever dans le texte | [Page du CERT-FR][CERTFR] lue ; texte de Légifrance non relu (accès automatique refusé) |
| CSIRT coordinateur et ENISA, au titre du [règlement (UE) 2024/2847][CRA], art. 14 | Vulnérabilité **activement exploitée** | Alerte sous 24 h, notification sous 72 h, rapport final 14 jours après la mesure corrective | Texte officiel lu ; article applicable depuis le 11 septembre 2026 (art. 71) |

**Les deux dernières lignes sont légales et ne dépendent pas de la CSPN.** Leur application à l'éditeur (fabricant, ou
« intendant de logiciels ouverts » au sens de l'article 24 du règlement) est à confirmer par un juriste. Proposé en
attendant : traiter une exploitation avérée comme si elles s'appliquaient.

## 6. Veille continue et exceptions

### Ce qui surveille quoi

| Veille | Quand | Portée | Si elle trouve |
| --- | --- | --- | --- |
| Audit de chaque vérification (`checks.yml`, job `audit`) | Chaque `seve test`, chaque intégration | `Cargo.lock` contre RustSec ; npm de production, `high` et plus | Intégration bloquée |
| Audit quotidien (`audit-quotidien.yml`) | Chaque nuit, sans commit | Les mêmes, sur `main` ; aussi sur la branche de sécurité et ses images publiées, quand elle existera (§ 8) | Run rouge |
| Veille Sève des images publiées (`seve deps`) | Du lundi au vendredi à 6 h, et à chaque publication | Dernières images publiées du serveur, de la console, de Caddy et du site ; seuil « haute » | Relevé lu par `seve deps images` ; **décidé** : il n'est plus publié (§ 10) |
| Construction de nuit (`images.yml`) | Chaque nuit | Images reconstruites depuis `main` | Journal seulement |
| Publication (`main.yml` ; `images.yml` et `images-securite.yml` à l'étiquette) | Chaque version | Image à publier | `CRITICAL` : publication bloquée |
| Alertes Dependabot de GitHub | En continu | Verrous Rust, npm (outils de test compris) et Go | Alerte visible des seuls mainteneurs |

**Constaté** le 25 décembre 2026 : 18 audits quotidiens sur 18 jours, du 8 au 25 décembre, tous réussis (dernier run
`r_3y1y8s953aclq7lm`) ; dernier passage de la veille Sève le 24 décembre à 6 h, six images suivies.

**Simulé** le même jour, sans changer le dépôt : un avis fictif sur un crate, puis sur un paquet npm, fait échouer l'audit ;
une exception périmée aussi ([23](23-exercice-vulnerabilite-fictive.md), § 4). La simulation est rejouée par la CI dès que
l'outillage ou un verrou change : `sh tools/audit-dependances.sh simulation`.

### Ce que cette veille ne couvre pas

- **L'image PostgreSQL**, composant tiers du produit (DS-02), n'a qu'un **rapport de nuit** qui ne bloque rien (#74) : aucune
  alerte ne prévient d'une faille, il faut le lire ([`audit-dependances.md`](../../exploitation/audit-dependances.md), § 5).
- Le C et C++ liés aux binaires, la CRT Microsoft et les bibliothèques incluses dans Node.js : pas de paquet à comparer
  ([19](19-inventaire-et-sbom.md), § 7). Suivre les annonces de leurs éditeurs.
- Une version **plus ancienne** : seules `main` et la future branche de sécurité sont suivies. `seve deps images` ne suit que
  `main` ; pour la branche, l'audit quotidien analyse lui-même ses images.
- **L'alerte elle-même** : le titulaire n'est pas nommé, et l'envoi d'un message sur un run rouge n'est pas prouvé.

### Relecture

Proposé, pour le titulaire : regarder chaque jour ouvré l'audit de nuit, le relevé des images et les alertes
Dependabot ; ouvrir une fiche (§ 4) pour toute alerte de niveau élevé ou critique ; consigner la décision, y compris « non
atteignable » et son argument.

### Exceptions

Règles pour une vulnérabilité acceptée provisoirement, faute de correctif ou parce qu'elle n'est pas atteignable :

| Règle | Origine | Contrôle |
| --- | --- | --- |
| Une personne nommée la suit : le titulaire | Choix de l'éditeur, 25 décembre 2026 | **Aucun** tant que le nom manque |
| Réexamen tous les 90 jours | Idem | Automatique : une échéance absente, dépassée ou à plus de 90 jours fait échouer l'audit (`tools/exceptions.mjs`) |
| Un avis par ligne, avec sa date | #80 : le second avis d'une ligne échappait au contrôle | Automatique |
| Le paquet nommé reste hors du programme compilé (Rust) | [#41](https://github.com/pulsemyit/Palmi/issues/41) | Automatique : garde du graphe résolu |
| Motif et preuve écrits | #41 | Relecture |

À l'échéance : relire l'avis et chercher un correctif ; vérifier que l'argument tient encore ; retirer l'exception ou la
renouveler avec la date, le motif et le nom. Un renouvellement sans relecture n'est pas un réexamen. Procédure :
[`audit-dependances.md` § 3](../../exploitation/audit-dependances.md).

Les contrôles automatiques de ce tableau valent pour les dépendances Rust et npm. Les images suivent la règle ci-dessous.

### Failles `HIGH` des images : règle décidée

**Décidé par l'éditeur**, en deux réponses ([document 10](10-configuration-et-livraison.md), § 11, choix 4) :

- **25 décembre 2026** : une faille `HIGH` dans une image ne bloque pas la publication d'une version. En contrepartie, un délai
  écrit et un registre d'exceptions.
- **27 décembre 2026**, à la question « Une faille haute déjà corrigée en amont doit-elle bloquer la publication d'une image ? » :
  **« Non, la signaler avec un délai de correction »**.

Une faille `CRITICAL` reste bloquante.

| Point | Règle | État |
| --- | --- | --- |
| Publication | Une `HIGH` n'arrête pas la version, même déjà corrigée en amont | **Décidé** ; c'est déjà le comportement de la chaîne |
| Signalement | Elle est signalée, avec un délai de correction écrit | **Décidé** |
| Valeur du délai | 15 jours calendaires, l'objectif interne du niveau « Élevé » (§ 5) ; la réponse du 27 décembre n'en donne pas d'autre | **Décidé** (D-VUL-02) |
| Portée du délai | Faille déjà corrigée en amont | **Décidé** |
| Départ du délai | Jour où la faille est vue sur une image publiée ; sans correctif en amont, jour où il paraît | Proposé |
| Changement de niveau | L'analyse peut le changer, avec son motif | Proposé |
| Registre d'exceptions | Il est obligatoire pour les `HIGH` publiées sans correction | **Décidé** |
| Entrée au registre | Dès le relevé : la ligne porte la date « à corriger avant le ». Le motif d'exception s'y ajoute faute de correctif en amont, ou à l'échéance | Proposé |
| Suivi d'une exception | Le titulaire, avec un réexamen tous les 90 jours | **Décidé** (#74 et D-VUL-01) ; à nommer |
| Lieu du registre | Espace privé, avec le registre du § 4 : ce dépôt est public et la liste décrirait des failles non corrigées | Proposé |

Modèle de ligne proposé :

| Champ | À renseigner |
| --- | --- |
| Image et version | Première version publiée où la faille est vue |
| Paquet et avis | Nom, version, identifiant de l'avis |
| Vue le / à corriger avant le | Date du relevé, puis date fixée par le délai |
| Correctif | Version corrigée disponible, ou « aucun » avec la date de la recherche |
| Atteignable ? | Oui, non ou inconnu, avec l'argument ; « inconnu » se traite comme « oui » |
| Motif de l'exception | Pourquoi la version part quand même |
| Mesure d'attente | Réglage ou restriction, et sa vérification |
| Suivie par / décidée par | Deux noms |
| Réexamen avant le | 90 jours au plus après la décision |
| Sortie | Version corrigée publiée, ou renouvellement motivé |

**Ce qui manque encore :** le registre n'est pas ouvert, et aucun contrôle ne vérifie qu'une `HIGH` publiée y a sa ligne. Le
rapport du run de publication et `seve deps images` montrent la faille, pas son délai : il ne se tient qu'au registre. La chaîne de publication relève de #75.

## 7. Correction, validation et livraison

La [procédure de release](../../exploitation/release.md) impose une version unique, les contrôles Sève, puis l'intégration.
Une version livrée ne se remplace pas. La publication des agents sur une instance reste manuelle.

Pour une correction de sécurité :

1. Restreindre les échanges au canal privé et ouvrir une tâche à la consigne neutre (§ 3).
2. Identifier toutes les variantes touchées, y compris le code partagé avec les agents hors du périmètre CSPN.
3. Écrire un test qui échoue avant la correction et réussit après, puis examiner les chemins voisins et les refus attendus.
4. Faire relire par une autre personne. Exécuter les contrôles par Sève : une compilation pour Windows ne remplace pas un
   essai sur un Windows installé.
5. Vérifier la migration, les anciens agents, la révocation des sessions et le retour arrière.
6. Remplir la [fiche de changement](22-registre-impact-et-fiche-de-changement.md) : biens, fonctions de sécurité, essais.
7. Publier la nouvelle version et ses preuves ([10](10-configuration-et-livraison.md)) ; retirer la version touchée s'il ne
   faut plus l'installer.
8. Déployer le serveur avant les agents et constater les versions effectives, d'abord sur un lot pilote.
9. Publier l'avis avec la version corrigée. Aucun détail d'exploitation avant.

## 8. Version candidate ou certifiée

### Documents officiels

Vérifié le 25 décembre 2026. Le site `cyber.gouv.fr` **refuse les lectures automatiques** : ses pages et ses PDF n'ont pas
pu être ouverts. Les versions viennent de son index dans un moteur de recherche et concordent avec le relevé du 4 décembre
([01](01-referentiel-et-livrables.md)).

| Document | Version au [catalogue][CAT] | Texte | Ce qui est établi sans lui |
| --- | --- | --- | --- |
| ANSSI-CC-VUL-P-01, gestion des vulnérabilités | 1.0 | **Non lu** ; adresse directe non trouvée | Elle s'applique à la CSPN et le commanditaire alerte « sans délai » : certificats [2026/12][C12] et [2026/16][C16] |
| ANSSI-CSPN-MAI-P-01, continuité de l'assurance | 1.1 | **Non lu** ; [PDF officiel][MAI] à ouvrir dans un navigateur | Un [rapport de maintenance de 2024][M01] montre la forme de la décision : analyse d'impact fournie, évolutions jugées mineures, nouvelle version couverte |
| ANSSI-CSPN-MAI-F-01, demande de confirmation d'impact | 4.0 | **Non lu** | Rien |

Il manque donc le formulaire, le canal d'envoi et tout délai en jours. **Aucun délai n'est supposé.** À faire par une
personne : ouvrir ces trois fichiers, les archiver avec leur empreinte et compléter ce paragraphe.

Trois rappels officiels :

- un certificat vaut pour une version précise, dans sa configuration évaluée, trois ans à compter de sa signature
  (certificat 2026/16) ;
- une maintenance mineure ne refait pas l'analyse de vulnérabilité ; seule une réévaluation maintient la confiance dans le
  temps ([rapport de maintenance][M01]) ;
- une nouvelle version n'hérite pas du certificat ([FAQ][FAQ]).

### Support et règle « dernière 0.x »

**« Dernière version publiée », décidé par l'éditeur le 25 décembre 2026 (D-VUL-04) : le couple serveur et agents proposé par
le site.** Ce jour-là, c'est le serveur 0.17.24 avec les agents 0.17.17 ; le 29 décembre, le serveur 0.17.28 avec les
mêmes agents. Conséquences :

- une correction du serveur est publiée quand la documentation du site installe la version corrigée, ce qui suit la montée de
  version ;
- une correction de l'agent n'est publiée qu'une fois la version des agents du site montée, à la main, après un essai sur un
  vrai Windows ([`release.md` § 2](../../exploitation/release.md)) ;
- la page Releases de GitHub ne fait pas foi. Passée de 0.17.1 à 0.17.25 le 26 décembre, elle est déjà en retard : elle est à
  tenir à jour à chaque version, ou à retirer, par l'éditeur (§ 10).

**Version candidate, décidé par l'éditeur le 25 décembre 2026 (D-VUL-03) : une branche de sécurité, du gel jusqu'à la décision de
certification.** La règle « dernière 0.x » ne suffisait pas : 29 étiquettes de version ont été posées après `v0.9.0`, entre le 3
et le 25 décembre 2026, alors qu'une évaluation dure plus longtemps.

| Point | Règle | État |
| --- | --- | --- |
| Ouverture | Au gel, depuis le commit de la version candidate | **Décidé** |
| Fermeture | À la décision de certification | **Décidé** |
| Contenu | Corrections de sécurité seulement ; aucune fonction nouvelle | Proposé |
| Ordre | Correction sur `main` d'abord, puis portée sur la branche si la candidate est touchée | Proposé |
| Effet sur l'évaluation | Une correction crée une **autre version** : fiche de changement ([22](22-registre-impact-et-fiche-de-changement.md)) et accord du laboratoire sur la suite | Proposé |
| Statut d'une version de la branche | Jamais la « dernière version publiée » : ni le site, ni les instances ordinaires ne la proposent | Proposé |
| Autres versions | Règle publiée inchangée : seule la dernière version publiée est corrigée | En vigueur (SECURITY.md) |
| Après la décision de certification | Support de la version certifiée | **Non décidé** |

**La chaîne de livraison de la branche** est écrite : gardes de publication, veille de nuit, publication des images et procédures
d'ouverture, de report, de livraison et de fermeture ([`release.md` § 6 bis](../../exploitation/release.md)). Elle suit trois
choix de l'éditeur (§ 10, D-VUL-06). La branche, nommée `securite-cspn`, n'existe pas encore : elle s'ouvre au gel.
**L'essai fait est à blanc** : aucune étiquette, signature ni image n'est encore sortie d'elle.

### Dossier d'impact

Proposé : chaque version livrée après le gel a sa ligne au [registre d'impact](22-registre-impact-et-fiche-de-changement.md) et, si
elle touche une fonction de sécurité, sa fiche de changement. L'éditeur propose un classement ; le maintien, la suspension
ou une nouvelle évaluation relèvent du CCN.

## 9. Fiches de crise relatives aux secrets et aux clés

Ces fiches décrivent les décisions à préparer. Elles ne garantissent pas que les mécanismes de rotation et d'invalidation sont déjà disponibles. Les lacunes sont reliées au [registre d'issues](14-registre-issues.md) et au [dossier cryptographique](04-mecanismes-cryptographiques.md). Avant toute rotation, identifier la portée, la dépendance des agents et le risque de perte de contrôle des postes.

### 9.1 Compte, session ou jeton d'opérateur compromis

- Isoler le compte affecté, préserver les traces et identifier organisations, clients OAuth et opérations récentes.
- Révoquer les sessions et jetons par les mécanismes réellement supportés ; vérifier les sessions persistantes et les autorisations déjà mises en file.
- En l'absence d'invalidation immédiate prouvée, appliquer une restriction réseau ou arrêter les fonctions concernées selon le plan d'exploitation.
- Réinitialiser les facteurs d'authentification, contrôler la récupération de compte et tester qu'un ancien accès est effectivement refusé.
- Examiner les postes administrés pendant la fenêtre d'exposition avant d'autoriser la reprise.

### 9.2 Clé de signature de jetons, secret interservices ou clé TLS compromis

- Clé de signature de jetons ou `BETTER_AUTH_SECRET` : appliquer la procédure [clés de jetons](../../exploitation/cles-de-jetons.md) (suppression de la clé, `SIGHUP`, contrôle, redémarrage si un usage frauduleux est possible).
- Identifier chaque consommateur, cache, racine de confiance et durée d'acceptation résiduelle.
- Bloquer les émissions et opérations sensibles concernées ; générer un nouveau secret dans l'environnement maîtrisé.
- Préparer l'ordre de bascule et la révocation de l'ancien secret. Un agent épinglant un certificat peut nécessiter un reprovisionnement contrôlé ; ne pas remplacer cette vérification par une acceptation TLS permissive.
- Vérifier les cas d'ancien jeton, ancienne clé et nouvelle connexion ; consigner les interruptions et les agents restant à traiter.
- Informer les exploitants concernés et apprécier l'impact sur le périmètre de certification.

### 9.3 Identité d'agent compromise

- Isoler la machine et son canal, vérifier ses actions et conserver les traces utiles sans réinjecter son contenu non fiable dans la console d'administration.
- Révoquer l'identité et les jetons d'enrôlement concernés. Si une reconnexion reste possible, appliquer la mesure compensatoire définie pour la passerelle.
- Réinstaller ou reprovisionner depuis une base de confiance, avec nouvelle identité et nouvelle autorisation d'enrôlement.
- Contrôler que l'ancienne identité ne retrouve ni accès, ni tâches, ni sessions ; vérifier les autres machines de l'organisation si elles ont pu être atteintes.

### 9.4 Clé de livraison, registre ou sauvegarde compromis

- Suspendre la diffusion de nouveaux artefacts et identifier les versions ou images potentiellement substituées.
- Préserver les preuves, vérifier les accès CI/registre et la provenance des sources avant de reconstruire.
- Changer les identifiants et clés touchés selon un plan séparant publication, signature et récupération ; ne pas considérer une nouvelle empreinte calculée sur un artefact suspect comme une preuve d'authenticité.
- Établir la procédure de remplacement des versions exposées et de mise à jour des racines de confiance, puis faire une recette sur un banc isolé.
- Si une clé de déchiffrement de sauvegarde est exposée, qualifier les données historiques concernées : une rotation future ne protège pas rétroactivement les copies déjà divulguées.

## 10. Décisions de l'éditeur

**Décidé par l'éditeur le 25 décembre 2026**, et le 27 pour les failles déjà corrigées en amont.
Les choix D-VUL-06 sont inscrits ici le 29 décembre 2026 :

| Décision | Choix | Écartés |
| --- | --- | --- |
| D-VUL-01 — Responsables | Un titulaire, un suppléant et un second lecteur (§ 2) | Une personne par rôle ; triage confié à un prestataire |
| D-VUL-02 — Délais de correction | Objectifs internes de 7, 15, 30 et 90 jours, revus après trois mois de mesures (§ 5) | Délais publiés dans SECURITY.md ; aucun objectif au-delà de l'accusé |
| D-VUL-03 — Support de la version candidate | Une branche de sécurité, du gel jusqu'à la décision de certification (§ 8) | Garder « dernière 0.x » ; geler les fonctions nouvelles sur `main` |
| D-VUL-04 — « Dernière version publiée » | Le couple serveur et agents proposé par le site (§ 8) | La dernière version du registre public |
| D-VUL-05 — Relevé automatique des images | Ne plus le publier ; le lire avec `seve deps images` (§ 6) | Le laisser public |
| D-VUL-06 — Livraison de la branche de sécurité | Numéros : « La mineure de la candidate (0.18.1), main passant à 0.19.0 » (carte `c_nn4oyo`). Images : « Le même registre public » (`c_nlqx0e`). Signature : « Fusionner la branche dans main avant chaque étiquette » (`c_ukc05r`), sans secret ni droit nouveau | Suffixe ou lignée `1.0.x` ; dépôts dédiés ou archives seules ; branche déclarée de livraison ou dépôt Sève séparé |
| Failles `HIGH` des images ([#75](https://github.com/pulsemyit/Palmi/issues/75)) | Pas de blocage, même si la faille est déjà corrigée en amont : signalement, délai de correction de 15 jours et registre d'exceptions (§ 6) | Blocage si un correctif existe ; blocage systématique |

**Actions à faire par l'éditeur :**

| Action | Condition |
| --- | --- |
| Nommer les trois personnes et dire si leurs noms peuvent être publiés | Avant de jouer l'[exercice 23](23-exercice-vulnerabilite-fictive.md) |
| Tenir à jour ou retirer la page Releases de GitHub : 0.17.25 affichée le 29 décembre, alors que la 0.17.28 est publiée | À chaque version |
| Couper la publication du relevé des images, dans les réglages de Sève | Dès que possible |
| Ouvrir le registre d'exceptions et en choisir le lieu | Dès que possible : quatre versions sont sorties depuis la décision |
| Ouvrir la branche de sécurité : `main` en 0.19.0, règles de GitHub, branches suivies par Sève ([`release.md` § 6 bis](../../exploitation/release.md)) | Au gel |
| Constater la première livraison réelle de la branche : secrets remis, signatures, images au registre public | À la première correction |

**Reste à décider :** le support d'une version **certifiée**, après la décision de certification. Le
[règlement (UE) 2024/2847][CRA] prévoit, s'il s'applique, une période d'assistance d'au moins cinq ans, sauf durée d'utilisation
plus courte (art. 13, § 8, applicable le 11 décembre 2027).

## 11. Clôture et amélioration

La clôture exige la version corrigée disponible, ses essais, le statut des instances connues, l'avis approuvé et la fiche de
changement. L'absence de réponse d'un exploitant ne prouve pas l'installation : il reste à relancer.

Revue proposée chaque trimestre : délais observés, défauts récurrents, variantes oubliées, correctifs non déployés,
exceptions.

**Exercices avant le dépôt CSPN.** Le [premier](23-exercice-vulnerabilite-fictive.md) est écrit ; il reste à le jouer avec les
personnes désignées. Deux autres sont à préparer : une clé de jeton compromise et une mise à jour d'agent à retirer. Une
procédure sans compte rendu ne vaut pas preuve de mise en œuvre.

## Sources et pièces associées

- [SECURITY.md](../../../SECURITY.md), [release.md](../../exploitation/release.md),
  [audit-dependances.md](../../exploitation/audit-dependances.md) et [ci.md](../../exploitation/ci.md).
- [01 — référentiel](01-referentiel-et-livrables.md), [04 — cryptographie](04-mecanismes-cryptographiques.md),
  [08 — recette](08-plan-evaluation-et-recette.md), [10 — livraison](10-configuration-et-livraison.md),
  [14 — issues](14-registre-issues.md), [15 — suivi](15-suivi-evaluation.md),
  [19 — inventaire](19-inventaire-et-sbom.md).
- Sources officielles : catalogue et FAQ consultés le 4 décembre 2026 ; certificats, rapport de maintenance, règlement
  européen et page du CERT-FR lus le 25 décembre 2026.

[CAT]: https://cyber.gouv.fr/offre-de-service/solutions-certifiees-et-qualifiees/comprendre-levaluation-de-securite/certification-de-produits/referentiel-dexigences-pour-la-certification/documents-applicables-certification-de-securite-de-premier-niveau/
[FAQ]: https://cyber.gouv.fr/offre-de-service/solutions-certifiees-et-qualifiees/comprendre-levaluation-de-securite/faq-qualification-certification/
[MAI]: https://cyber.gouv.fr/sites/default/files/document/ANSSI-CSPN-MAI-P-01%20Maintien%20de%20la%20confiance%2C%20continuit%C3%A9%20de%20l%27assurance_v1.1.pdf
[C12]: https://messervices.cyber.gouv.fr/visas/ANSSI-CSPN-2026-12-certificat.pdf
[C16]: https://messervices.cyber.gouv.fr/visas/ANSSI-CSPN-2026-16-certificat.pdf
[M01]: https://messervices.cyber.gouv.fr/visas/ANSSI-CSPN-2021-04-M01-rapport.pdf
[L2321]: https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000047920584
[CERTFR]: https://cert.ssi.gouv.fr/politique-confidentialite-2321-4-1/
[CRA]: https://eur-lex.europa.eu/legal-content/FR/TXT/HTML/?uri=OJ:L_202402847
