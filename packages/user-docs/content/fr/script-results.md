# Relancer un script et exporter les résultats

Quand un script a échoué sur certains appareils, ou que d’autres étaient hors ligne, relancez-le sans refaire la sélection, et sortez les résultats dans un fichier.

## Relancer

Ouvrez l’exécution dans **Scripts › Exécutions**. Une fois terminée (plus aucun appareil en cours ni en attente), choisissez **Relancer…**, puis les appareils :

- **en échec** : code de retour différent de 0, délai dépassé ou échec de l’exécution ;
- **qui n’ont pas exécuté le script** : hors ligne, annulés ou non exécutés pour une autre cause ;
- **tous**.

Le formulaire de lancement s’ouvre prérempli : appareils, script tel qu’il a été exécuté, contexte et délai. Rien ne part avant votre validation, et l’exécution est lancée à votre nom, même si la première venait d’un agent IA ou d’une tâche planifiée.

> [!NOTE]
> Un paramètre secret n’est jamais repris : saisissez-le de nouveau.

Si le script de la bibliothèque a changé depuis, la console le signale et vous laisse choisir entre le script exécuté (proposé par défaut) et la version actuelle.

Les appareils retirés du parc ou déplacés hors de l’organisation sont écartés, et la console le dit. Relancer demande le droit d’exécuter des scripts.

## Exporter les résultats

**Exporter les résultats (CSV)** produit un fichier avec tous les appareils de l’exécution : appareil, état, code de retour, durée en millisecondes, début et fin (heure UTC), sortie et erreurs.

La colonne **Sortie tronquée** dit si la sortie a été coupée pendant l’exécution, ou par l’export : une cellule de tableur ne reçoit pas plus de 32 000 caractères. Le texte qu’un tableur prendrait pour une formule est précédé d’une apostrophe.

> [!WARNING]
> La sortie d’un script peut contenir des données sensibles : conservez le fichier comme telles.
