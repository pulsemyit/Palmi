# ADR 0047 — Origine et remise d'une livraison : image du registre, empreinte par un autre canal, clés laissées à Sève

- **Statut** : accepté. Choix de l'humain du 25 décembre 2026, par cartes de Sève Desktop ; choix 4 précisé le 27 décembre 2026
- **Date** : 2026-12-27 (rédaction)
- **Issue** : #75 (épopée #61) ; le suivi du choix 4 relève de #80
- **Dossier** : [document 10](../certification/cspn/10-configuration-et-livraison.md), § 9 (preuves), § 10 (paquet), § 11 (réponses citées)

## Contexte

Une version remise à un laboratoire doit être identifiable et son origine vérifiable. Le relevé de la 0.17.20
(document 10, § 2) a laissé quatre questions que le code ne tranche pas :

- les images existent en **deux constructions du même commit** : celle du registre (`main.yml`) et l'archive des releases Sève
  (`images.yml`), d'empreintes différentes ;
- le paquet de livraison prouve qu'il est entier, pas qui l'a produit : ni le certificat Sève ni les manifestes ne sont signés ;
- les clés qui signent les agents sont remises par Sève aux seuls runs de l'étiquette et de la demande, selon des règles lues
  dans sa documentation, pas prouvées ;
- Trivy bloque une image sur `CRITICAL`, pas sur `HIGH`, sans règle écrite pour ces dernières.

Une cinquième question, la signature macOS absente à l'étiquette, est traitée par l'[ADR 0017](0017-signature-agent-macos.md).

## Options et décision

| Sujet | Retenu | Écarté |
|---|---|---|
| 1. Images évaluées | **Celles du registre**, désignées par leur empreinte : ce que l'exploitant installe par défaut | L'archive de la release : installation sans réseau, autre empreinte. Les deux : `main.yml` et `images.yml` à refaire pour publier une seule construction |
| 2. Preuve d'origine du paquet | **L'empreinte de `SHA256SUMS`, transmise par un autre canal** | Paquet signé par une clé de l'éditeur : une clé de plus à garder. Attestation signée par la plateforme (type SLSA) : développement dans Sève |
| 3. Clés de signature | **Le réglage actuel, prouvé par l'exploitant de Sève** | Approbation humaine avant tout run qui signe : une personne disponible à chaque version. Signature sur un poste ou un service distinct : chaîne à refaire |
| 4. Failles `HIGH` des images | **Non bloquantes, avec un délai écrit et un registre d'exceptions** ; de même si la faille est déjà corrigée en amont (réponse du 27 décembre 2026) | Bloquantes si un correctif existe : filtre absent de l'étape Sève. Toujours bloquantes : versions arrêtées sans action possible |

## Test réel

- Choix 1 : sur la 0.17.20, l'empreinte construite, analysée, poussée et relue sur le registre public est la même (document 10,
  § 2.1). L'outil du paquet copie cette image sans changer son empreinte et refuse un candidat à qui elle manque
  (`tools/release/paquet-livraison.test.mjs`).
- Choix 2 : `paquet-livraison.mjs verifier --empreinte` compare l'empreinte reçue ; sans elle, il écrit que l'origine n'est pas
  contrôlée. La remise par deux canaux n'a pas encore été jouée avec un tiers.
- Choix 3 : **rien n'est prouvé**. Les pièces à demander sont listées au § 9.1 du document 10.

## Conséquences

- Aucun changement de la chaîne de construction des images, ni de l'outil du paquet.
- L'archive d'une release et les images arm64 restent livrées, hors de l'objet évalué.
- Le dossier ne revendique aucune provenance signée. L'origine d'un paquet vaut ce que vaut le second canal : une personne à
  désigner et deux canaux à convenir avec le destinataire.
- Qui peut livrer depuis `main` peut faire signer un agent, sans second regard. La protection repose sur les droits de Sève et de
  GitHub : une pièce du § 9.1 défavorable ou manquante rouvre le choix 3.
- Le délai et le registre du choix 4 sont fixés par #80 (document 11), pas ici.
- L'avis du laboratoire sur les choix 1 et 2 reste à obtenir ; il peut les faire revoir.
