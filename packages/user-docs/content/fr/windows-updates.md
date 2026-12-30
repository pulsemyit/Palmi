# Correctifs du parc

Voir sur un seul écran les correctifs Windows qui manquent aux appareils de l’organisation, sans ouvrir chaque fiche.

## Ouvrir l’écran

Dans **Appareils**, ouvrez le menu **⋯** puis **Correctifs du parc**. L’écran lit les derniers relevés déjà reçus : il n’interroge aucun appareil. Le serveur demande un relevé par jour aux appareils Windows connectés.

Seuls les appareils Windows actifs de l’organisation sont pris en compte : ni les appareils désactivés, ni les appareils retirés du parc.

## Par correctif

Chaque ligne donne le titre, le numéro KB, la gravité, le redémarrage éventuellement demandé et le nombre d’appareils concernés. Cliquez sur ce nombre pour afficher les appareils ; **Voir tous** affiche la suite quand la liste est longue. Les correctifs sont triés par gravité (une gravité non précisée vient après « Important »), puis par nombre d’appareils.

Une ligne correspond à un correctif Windows Update, reconnu par son identifiant : deux correctifs qui partagent un numéro KB (versions x64 et ARM64, par exemple) restent sur deux lignes, et un même correctif vu par des appareils de langues différentes n’en fait qu’une. Quand les appareils n’ont pas relevé la même révision, la ligne l’indique.

**Installer les correctifs**, sous la liste d’un correctif, ouvre un déploiement sur les appareils affichés : **tous** leurs correctifs en attente seront installés, pas seulement celui-ci. Pour n’en installer que certains, ouvrez un appareil : son onglet **Correctifs** permet de les choisir.

## Par appareil

Chaque ligne donne le nombre de correctifs en attente, la date du dernier relevé et son état :

- **Relevé récent** : relevé abouti depuis moins de 48 heures.
- **Relevé ancien** : dernier relevé abouti de plus de 48 heures.
- **Relevé en échec** : le dernier essai a échoué, la date et le motif sont affichés.
- **Jamais relevé** : aucun nombre n’est affiché, ce n’est pas « zéro ».

> [!WARNING]
> Un appareil sans relevé récent n’est pas forcément à jour. Un bandeau le rappelle tant qu’il y en a, et **Voir les appareils** n’affiche qu’eux.

## Filtrer et exporter

Filtrez par groupe, par gravité, ou recherchez un titre ou un numéro KB. La vue, les filtres et la page sont dans l’adresse : vous pouvez la partager ou la garder en favori.

En vue **Par appareil**, avec une gravité ou une recherche, le nombre ne compte que les correctifs retenus ; les appareils sans relevé récent restent listés.

**Exporter en CSV** enregistre toute la vue filtrée, pas seulement la page affichée. En vue **Par correctif**, le fichier contient une ligne par correctif et par appareil. Au-delà de 50 000 lignes, l’export est refusé : affinez les filtres.
