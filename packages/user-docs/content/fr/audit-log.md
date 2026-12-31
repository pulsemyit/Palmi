# Journal d’audit et export CSV

Le journal **Événements** dit qui a fait quoi, sur quoi, quand et avec quel résultat. Les propriétaires et administrateurs de l’organisation le consultent et l’exportent.

## Filtrer le journal

Le résultat (réussi, échec, refusé) se choisit à côté du bouton **Filtres**. Ce bouton donne la catégorie, les actions des agents IA, la cible, l’acteur et les dates.

## Exporter en CSV

1. Ouvrez **Événements** et posez les filtres voulus.
2. Cliquez sur **Exporter (CSV)**.
3. Le navigateur enregistre le fichier.

Le fichier reprend les filtres affichés, sur toutes les pages et non sur la seule page à l’écran. Ses colonnes : date en UTC, auteur et son identifiant, action en clair et son code, type de cible, nom de l’appareil visé, identifiant de la cible, résultat, adresse IP, détails.

## Limite d’un export

Un export porte sur **50 000 entrées au plus**, et le fichier fait **64 Mio au plus**. Au-delà, aucun fichier n’est produit : la console le dit, et il faut réduire la période avec les filtres **Du** et **Au**. Un fichier n’est jamais coupé.

## Ce qu’il faut savoir

- Chaque export est inscrit au journal avant l’envoi du fichier (**Export du journal d’audit demandé**), avec les filtres et le nombre d’entrées. Un résultat réussi veut dire que le fichier était prêt et que son envoi a commencé, pas qu’il est arrivé. Un export refusé, ou abandonné pendant sa préparation, y figure en échec.
- Un envoi coupé en route ajoute une seconde ligne (**Export du journal d’audit interrompu**).
- Fermer ou recharger la page arrête l’export en cours ; vous pouvez le relancer après une ou deux secondes.
- Le téléchargement s’interrompt après une minute sans progression, et au bout de 15 minutes dans tous les cas : un fichier de 64 Mio demande environ 0,6 Mbit/s.
- Les noms très longs sont abrégés à 256 caractères. Au-delà de 10 000 membres, une partie des auteurs peut n’apparaître que par son identifiant.
- Les valeurs masquées à l’écran le restent dans le fichier.
- Une cellule qui commencerait par `=`, `+`, `-` ou `@` est précédée d’une apostrophe, pour qu’un tableur ne la lise pas comme une formule.
- Un tableur peut tronquer à l’affichage une cellule très longue, par exemple un script entier dans les détails. Le fichier, lui, est complet.
- Le journal de l’instance, réservé à son administrateur, ne s’exporte pas depuis cet écran.
