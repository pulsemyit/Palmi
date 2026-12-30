# Logiciels d’un appareil

Voir les logiciels installés sur un appareil, y chercher, et les exporter pour les joindre à un dossier ou comparer deux postes.

## Ouvrir la liste

Dans **Appareils**, ouvrez un appareil puis son onglet **Logiciels**. La liste vient du dernier inventaire reçu : elle n’interroge pas l’appareil.

La recherche porte sur le nom, l’éditeur et la version.

## Exporter

**Exporter (CSV)** enregistre les lignes affichées : pour tout exporter, effacez la recherche. Le bouton apparaît une fois la liste lue, et reste inactif quand la recherche ne trouve rien.

Le fichier a une ligne par logiciel, avec l’appareil, la date de l’inventaire, le nom, l’éditeur, la version et la date d’installation. La date de l’inventaire est donnée en temps universel (UTC). Une donnée inconnue reste vide. Une valeur qu’un tableur prendrait pour une formule est précédée d’une apostrophe.

## Liste limitée

Le serveur garde au plus 5 000 logiciels par appareil, les premiers par nom.

> [!WARNING]
> Quand la liste atteint cette limite, l’écran l’indique. Le fichier exporté ne le répète pas : il peut lui manquer des logiciels.
