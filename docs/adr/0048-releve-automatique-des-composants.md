# ADR 0048 — Relevé automatique des composants (SBOM) : artefacts publiés, workflow séparé, canal privé

- **Statut** : accepté pour le rangement et le comportement en cas de manque (choix de l'humain du 28 décembre 2026, par
  cartes de Sève Desktop) ; les outils sont une proposition technique de cette tâche
- **Date** : 2026-12-28
- **Issue** : #74, suite ; paquet de livraison : #75 (épopée #61)
- **Dossier** : [document 19](../certification/cspn/19-inventaire-et-sbom.md), § 2 et § 3

## Contexte

L'inventaire de la 0.17.20 a été relevé à la main. L'éditeur a retenu le format CycloneDX et l'option A du document 19 : graphe
résolu, complété par une analyse de l'image. Il restait à choisir les outils exacts et le branchement sur une version, sous quatre
contraintes :

- l'objet évalué est l'image du **registre** ([ADR 0047](0047-origine-et-remise-d-une-livraison.md)) : le relevé décrit ce qui est
  publié, pas une reconstruction ;
- une vulnérabilité `HIGH` ne bloque pas une version : le relevé n'ajoute pas ce blocage ;
- aucune liste de composants en attente de correctif n'est rendue publique ;
- un relevé manquant ou incomplet doit se voir.

Images et agents viennent de cinq workflows différents. Sève n'a pas de déclencheur « après un autre workflow »
(`seve ci lint` refuse `workflow_run` et `release`).

## Options et décision

| Sujet | Retenu | Écarté |
|---|---|---|
| 1. Où ranger le relevé | **Canal Sève privé `sbom`**, une release par version, sans expiration | Canal public : tout le contenu d'une version, versions exactes comprises, lisible par tous. Fichiers engagés dans le dépôt, qui est public : même défaut |
| 2. Relevé absent ou incomplet | **Alerte, sans bloquer** : workflow séparé `sbom.yml` au tag, run rouge, rien de rangé ; le paquet de livraison refuse la version comme candidate | Échec de la construction : une déclaration périmée retiendrait un correctif de sécurité |
| 3. Source de l'observation | **Artefacts relus là où ils sont distribués** : registre public et pages publiques Sève, empreintes vérifiées | Artefacts des runs de construction : l'image de `images.yml` n'est pas celle du registre |
| 4. Outils | **`cargo tree` et `cargo metadata`** (toolchain du dépôt), **`tools/cspn/inventaire.mjs`** pour l'observation et la SBOM, `skopeo` et `tar` des runners | `cargo-cyclonedx`, Syft, Trivy : trois outils de plus à figer, trois formats à fusionner, et ni le navigateur ni la bibliothèque standard Rust couverts |
| 5. Composants qu'aucun verrou ne nomme | **`tools/release/releve-sbom.json`**, chaque entrée avec la condition qui la rend valable | Déclaration libre : elle vieillit sans que rien ne le dise |

### Ce que fait le relevé

1. Il attend que les neuf artefacts soient publiés (trois images, six binaires d'agents), 120 minutes au plus.
2. Il les télécharge et vérifie leurs empreintes, la version et le commit inscrits dedans.
3. Il résout, sur les sources du commit publié, le graphe Cargo de chaque binaire et celui de la bibliothèque standard Rust. Il
   reconstruit la console avec ses cartes de source ; chaque fichier du navigateur doit être celui de l'image.
4. Il confronte cette liste à ce qui se voit dans l'artefact. **Un composant vu et non expliqué rend le relevé incomplet.**
5. Il écrit une SBOM par artefact et `releve.json`, sans date d'exécution : deux exécutions donnent les mêmes octets.

Est incomplet, donc rouge : un artefact absent ou d'un autre commit ; un type de composant attendu et vide ; un composant
inexpliqué ; un crate à code natif sans déclaration ; une déclaration périmée ; un binaire compilé par un autre `rustc`.

## Test réel

Essais du 28 décembre 2026 sur la **0.17.26**, déjà publiée, puis sur la **0.17.27** pendant sa publication : images lues sur le
registre public, agents sur leurs pages publiques. Aucune étiquette posée, aucune publication faite par ces essais.

| Essai | Résultat |
|---|---|
| 0.17.26 : relevé complet (job `j_my72r7wl2ho8`) | 9 artefacts, commit `15945904696cf55208bd49c33824b49ab0bfead3`. Console : 148 fichiers du navigateur sur 148 retrouvés par la reconstruction |
| Seconde exécution | Identique à l'octet, dans le même job puis entre deux jobs différents |
| Artefact manquant (agent macOS retiré) | Code 1, le manque est nommé, aucun fichier écrit |
| Workflow `sbom.yml` en entier, hors étiquette (run `r_2moewe34xuwpwgmo`) | Réussi ; relevé déposé en artefact, étape de release sautée |
| 0.17.27 : attente réelle, lancée d'un poste | Les agents Linux manquaient, et étaient nommés ; ils sont sortis une heure après l'étiquette, et l'attente a rendu la main |
| 0.17.27 : relevé complet (job `j_my74fmcpaydq`) | 9 artefacts, seconde exécution identique. Les dépendances mises à jour depuis la 0.17.26 (agents Linux, Caddy) sont toutes relevées, sans toucher à l'outil |
| Comparaison de la 0.17.26 aux tables relevées à la main sur la 0.17.20 | Mêmes composants embarqués pour la console et Caddy. Serveur et agent Windows x86_64 : seuls changent les crates du projet, par leur version, et `foldhash`, absent du graphe résolu de la bibliothèque standard |

Le premier essai a échoué comme prévu, sans rien écrire : lecture des paquets `.deb` et image de base de Caddy, corrigées depuis.
Les cas d'erreur sont rejoués sur une version synthétique à chaque intégration (`tools/release/releve-sbom.test.mjs`).

**Pas essayé** : le déclenchement par une vraie étiquette et le dépôt dans la release privée. La première version qui suivra
l'intégration les montrera.

## Conséquences

- Chaque version a son relevé sans geste humain. L'opérateur du paquet le télécharge dans `sbom/`
  ([release.md](../exploitation/release.md), § 6) ; `paquet-livraison.mjs` contrôle version, commit, empreintes, et qu'une SBOM
  décrit chaque image et chaque fichier d'agent livré.
- Un run rouge demande une action, sans urgence pour les utilisateurs : la version reste publiée. Personne n'est prévenu en
  dehors de Sève : regarder ce run fait partie de la procédure de version.
- Mettre à jour `openh264-sys2` ou les polices demande de relire une entrée de `releve-sbom.json` ; le test du job `version`
  le dit avant l'intégration. Un nouveau crate à code natif, lui, ne se voit qu'au relevé.
- Limites, écrites dans chaque `releve.json` : outils et paquets système des images de construction, dépendances npm de
  construction, dépendances de test, PostgreSQL (image tierce), archives d'`images.yml` et images arm64.
- Les licences des paquets Debian et des modules Go viennent des tables de la 0.17.20. Pour une autre version du même paquet,
  la note le dit ; un paquet nouveau sort sans licence.
- Le relevé n'est pas signé. Son origine est celle du canal Sève, comme pour le reste du paquet (ADR 0047).
- Le format reste à présenter au laboratoire.
