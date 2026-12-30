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

## Tâches planifiées

Une tâche planifiée lance un script de la bibliothèque à intervalle régulier : **Scripts › Tâches planifiées**. Dans le menu **⋯** d’une ligne, et sur la fiche de la tâche :

- **Lancer maintenant** : après confirmation, un passage immédiat avec les réglages de la tâche, sans décaler le prochain. Il est marqué **Lancé à la main**, avec son auteur. Il remplace les attentes du passage précédent. Hors de la fenêtre de maintenance de la tâche, rien n’est lancé et la prochaine ouverture est indiquée. Deux demandes rapprochées, même de deux personnes, ne lancent qu’un passage, sauf si le premier a été annulé, ou la tâche ou son script modifiés entre-temps. Après l’annulation d’un script déjà envoyé, attendez que l’appareil l’ait confirmée avant de relancer.
- **Suspendre** et **Reprendre** : plus de passage, puis de nouveau. Les autres réglages ne changent pas. Suspendre annule aussi les envois en attente ; un script déjà envoyé à un appareil n’est pas arrêté. Suspendre reste possible quand la fonctionnalité Scripts est coupée.
- **Dupliquer** : le formulaire s’ouvre prérempli, sous un autre nom et suspendu. Rien n’est enregistré avant **Créer la tâche** ; reprenez ensuite la copie pour qu’elle passe.

Un script à paramètre secret, ou à paramètre sans valeur par défaut, ne se planifie pas : aucune valeur n’est conservée avec une tâche.

## Redémarrer un appareil

Sur la fiche d’un appareil Windows, Linux ou macOS en ligne, ouvrez le menu **Plus d’actions** et choisissez **Redémarrer…**. Il faut le droit de lancer des scripts. Sur un appareil Windows, l’onglet **Correctifs** le propose aussi quand un correctif de la liste demande un redémarrage ; la console ne sait pas si l’appareil en attend déjà un.

La confirmation nomme l’appareil, dit si une session y était ouverte au dernier inventaire et propose un délai de 1, 5 ou 15 minutes. **Le travail non enregistré est perdu** à l’échéance. Le message, facultatif (200 caractères au plus), est affiché par Windows à l’utilisateur connecté ; sous Linux et macOS, il n’apparaît que dans les terminaux ouverts.

Pendant le délai, **Annuler le redémarrage** l’arrête, même si « Scripts » a été désactivé entre-temps pour l’organisation. Une seconde demande ne remplace pas la première : la fiche le dit et continue de suivre le redémarrage déjà prévu. La demande et l’annulation sont des exécutions de script : elles figurent dans l’historique des exécutions et dans le journal d’audit.

La fiche dit **Redémarrage demandé**, puis **revenu en ligne** seulement si elle a vu l’appareil se déconnecter à l’échéance puis se reconnecter. Si vous fermez la page entre-temps, elle n’affirme rien : regardez l’état de l’appareil. Sous Linux, il faut systemd.
