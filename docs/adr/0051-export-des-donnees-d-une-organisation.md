# ADR 0051 — Export des données d'une organisation

- **Statut :** acceptée
- **Date :** 31 décembre 2026
- **Issue :** #552
- **Points du CDC :** § 7.5 et C3 (cloisonnement), S8 (audit), S11 (secrets)
- **ADR liées :** 0024 (enregistrements de terminal), 0031 (rôles PostgreSQL), 0034 (fin de contrat), 0045 (journal
  d'audit), 0049 (profil certifié)

## Contexte

Une organisation doit pouvoir reprendre ses données sans demander à l'exploitant : changer d'outil, archiver, répondre à
un audit. La console n'exporte aujourd'hui que des listes séparées. rmm-server ne lit pas le schéma `auth` (ADR 0031) et
dispose d'environ 1 Gio de mémoire en production.

## Décision

### 1. Format

Un fichier ZIP, produit par `POST /api/v1/organization/export` :

| Chemin | Contenu |
|---|---|
| `LISEZ-MOI.txt`, `README.txt` | Description de chaque fichier et de ce qui n'y est pas, en français et en anglais |
| `json/*.json` | Toutes les données : un tableau par fichier, un objet par ligne, dates en UTC |
| `csv/*.csv` | Les principales listes, pour un tableur (mêmes règles de cellule que les autres exports) |
| `manifest.json` | **Dernière entrée** : identifiant de l'export, lignes par fichier, `"complete": true` |

Les noms de fichiers et de champs sont en anglais, comme l'API. Un numéro de version du format est dans le manifeste.

### 2. Tables exportées et exclues

La liste est dans le code (`crates/server-core/src/repo/organization_export.rs`), et les deux LISEZ-MOI en sont tirés.
**Chaque table de l'organisation est « exportée » ou « exclue, avec la raison »** : un essai compare cette liste aux
tables lues en base, et une table nouvelle non classée le fait échouer.

| Table exclue | Raison |
|---|---|
| `enrollment_tokens` | Jetons d'enrôlement |
| `agent_download_links` | Liens de téléchargement : leur secret donne accès au fichier |
| `agent_download_pages` | Adresse de la page de téléchargement et empreinte de son mot de passe |
| `terminal_recording_chunks` | Contenu des sessions de terminal ; la liste des enregistrements est dans l'export |
| `organization_billing` | État de l'abonnement : relève de l'exploitant. La garde N6 (ADR 0035) réserve cette table au relevé et à la fin de contrat ; l'exporter demanderait une décision du commanditaire |
| `organization_contracts` | Fin de contrat : propre à l'exploitant, et une organisation résiliée n'a plus accès à la console |

Les colonnes sont **nommées une à une**, jamais `SELECT *` : une colonne nouvelle reste dehors tant qu'on ne l'ajoute pas.
Sont ainsi laissées de côté la clé publique et l'identifiant d'agent des appareils, et les empreintes des jetons de
téléchargement des déploiements et des campagnes. Un essai pose un témoin dans chaque colonne secrète et le cherche dans
l'archive. Seul le journal d'audit cite l'identifiant d'un agent, quand celui-ci est l'auteur d'une action : c'est
l'empreinte de sa clé publique, déjà visible dans la console, et elle n'ouvre aucun accès.

Le texte des scripts, les sorties et les arguments d'installation sont rendus tels quels : un secret qu'un membre y aurait
écrit s'y trouve. Le LISEZ-MOI le dit.

### 3. Membres et nom de l'organisation

Ils vivent dans `auth`. La console les lit par sa route existante (`GET /api/console/members`) et les joint à la demande,
comme les libellés de l'export du journal d'audit.

| Option | Conséquences | Verdict |
|---|---|---|
| Donner à rmm-server un droit de lecture sur `auth` | Défait l'ADR 0031 | Écartée |
| Faire produire l'archive par la console | Un second chemin vers toutes les données du parc, dans un processus qui n'a pas l'accès par organisation de rmm-server | Écartée |
| **Joindre les membres à la demande** | Aucun droit nouveau. Le propriétaire pourrait modifier cette partie, comme il peut modifier le fichier reçu | **Retenue** |

La demande porte l'identifiant de l'organisation pour laquelle la console a lu ces membres ; s'il diffère de celui du
jeton (organisation changée dans un autre onglet), elle est refusée. Le corps est typé et borné. Les invitations en
attente ne sont pas exportées.

### 4. Mémoire

- PostgreSQL rend les lignes une à une, déjà en JSON ; chacune est compressée puis oubliée. Le serveur garde une ligne, le
  tampon de compression et un morceau de 64 Kio environ, quelle que soit la taille du parc.
- Les morceaux partent quand la connexion les demande : un client lent ralentit la lecture, il ne remplit pas la mémoire.
- Tout est lu dans **un seul instantané** (`REPEATABLE READ`, lecture seule) : les fichiers sont cohérents entre eux.
- **Coût accepté :** l'export occupe une connexion à la base et garde son instantané jusqu'à la fin de l'envoi. D'où un
  seul export par organisation, deux pour l'instance, une minute au plus sans progression et une heure au total.
- Pas de plafond de volume : le fichier n'est pas en mémoire. La durée le borne.

**Dépendance : `zip` 9.8** (MIT, compatible AGPL, publiée régulièrement), avec la seule compression Deflate. Elle écrit
sans revenir en arrière et gère ZIP64, nécessaire au-delà de 4 Gio. L'écrire nous-mêmes a été écarté : le format est
simple, ses cas limites ne le sont pas. `flate2`, dont elle dépend, était déjà dans le verrou.

### 5. Arrêt

Client parti, délai dépassé, erreur de base ou arrêt du serveur : la lecture s'arrête, sa connexion est fermée, la place
est rendue. **Un export interrompu ne passe jamais pour complet :**

- la réponse se termine par une erreur, jamais par une fin normale : le navigateur n'enregistre rien ;
- la table centrale du ZIP et le manifeste sont écrits en dernier : un fichier partiel ne s'ouvre pas ;
- détruire l'écrivain ZIP de la dépendance termine l'archive : ces octets ne quittent pas le serveur, et un essai le vérifie.

### 6. Droits et journal

- Capacité nouvelle `export_organization`, **propriétaire seul**, et preuve d'identité de moins de 15 minutes
  (`auth_time`), comme les autres actions sensibles. Rien n'est ouvert aux agents IA.
- Trois actions au journal de l'organisation, reliées par `export_id` : `organization.export_start` avant le premier octet
  (sans elle, aucun fichier) ; puis `organization.export` (terminé) ou `organization.export_interrupted` (interrompu, avec
  la raison). « Terminé » est écrit une fois tous les octets remis à la connexion et avant la fin de la réponse : si cette
  écriture échoue, l'export échoue aussi. Un export refusé parce qu'un autre est en cours est inscrit en échec.

### 7. Profil certifié

La route est **incluse** : elle sert la réversibilité, sans tiers ni flux sortant. Définition en révision 12.

## Conséquences

- Aucune migration, aucune variable, aucun droit SQL nouveau.
- Ajouter une table d'organisation demande de la classer ici, comme pour la fin de contrat et le test C3.
- La console reçoit toute l'archive avant de la proposer, pour ne jamais enregistrer un fichier coupé : le navigateur la
  garde d'ici là. Un export de plusieurs Gio dépend donc du poste.
- Hors périmètre : réimport, export planifié, binaires des paquets.

## Test réel

Mesure du 31 décembre 2026 (`mesure_sur_un_grand_parc`, à lancer avec `RMM_EXPORT_MEASURE=1`), binaire optimisé, sur un
runner de CI avec sa base PostgreSQL : 5 000 appareils, chacun avec un inventaire de 120 logiciels, 100 000 résultats
d'exécution de 2 Kio et 100 000 entrées d'audit.

| Mesure | Valeur |
|---|---|
| Durée | 14,0 s (premier octet à 0,08 s) |
| Taille de l'archive | 159,9 Mio, 810 026 lignes |
| Mémoire maximale du processus | 25 Mio, contre 22 Mio avant l'export |

La mesure porte sur le processus de l'essai, qui sert l'API sans connexion réseau ni agents : elle donne ce que l'export
**ajoute**, pas la mémoire totale d'un serveur en production. L'essai échoue si l'export ajoute 128 Mio ou plus.
