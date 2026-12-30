# Bibliothèque de scripts

La bibliothèque garde les scripts de l’organisation, à lancer sur une sélection d’appareils. Elle se trouve dans **Scripts › Bibliothèque**. Les propriétaires, administrateurs et techniciens la consultent et la modifient.

## Chercher un script

Saisissez une partie du **nom** ou de la **description** dans la recherche : la casse et les accents ne comptent pas. La liste **Tous les interpréteurs** limite l’affichage à PowerShell, cmd, sh ou Bash. La recherche et le filtre sont gardés dans l’adresse de la page : vous pouvez la mettre en favori ou la transmettre à un collègue.

## Dupliquer un script

Dans le menu **Autres actions** (trois points) d’un script, **Dupliquer** ouvre une copie avec un nom libre, ses paramètres compris. Rien n’est enregistré avant **Ajouter le script**.

Un paramètre secret n’a jamais de valeur enregistrée : la copie garde sa déclaration, et sa valeur sera saisie à chaque lancement.

## Importer un fichier

Le bouton **Importer** lit un fichier `.ps1`, `.cmd`, `.bat` ou `.sh` et préremplit le formulaire : le nom vient du fichier, l’interpréteur de son extension (`.sh` : Bash si sa première ligne le demande, sh sinon). Relisez, puis **Ajouter le script**. Rien n’est enregistré ni lancé sans ce clic.

Le fichier doit être un texte d’au plus 256 Kio :

- en **UTF-8**, avec ou sans BOM ;
- ou en **UTF-16 avec BOM** (format « Unicode » de PowerShell).

Les fins de ligne Windows sont acceptées. Un fichier vide, binaire, trop gros ou dans un autre encodage (ANSI, par exemple) est refusé : enregistrez-le en UTF-8, puis importez-le de nouveau.

## Télécharger un script

Dans le même menu, **Télécharger** enregistre le contenu du script dans un fichier. Les paramètres et leurs valeurs ne sont pas dans le fichier.

- PowerShell : `.ps1`, fins de ligne Windows, UTF-8 avec BOM si le script contient des accents ou d’autres caractères non ASCII ;
- cmd : `.cmd`, fins de ligne Windows, UTF-8 sans BOM. Sur un poste, lancez `chcp 65001` avant le script s’il contient des accents ;
- sh et Bash : `.sh`, fins de ligne Unix, UTF-8 sans BOM.
