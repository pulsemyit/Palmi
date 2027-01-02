# Page « À traiter »

Voir en un coup d’œil ce qui mérite une action dans le parc, et ouvrir la liste correspondante.

## Les compteurs

Ouvrez **À traiter**, sous **Appareils** dans le menu. Chaque ligne ouvre la liste déjà filtrée :

- **Demandes d’aide** : les appareils dont l’utilisateur demande de l’aide ;
- **Disque presque plein** : moins de 10 % libres sur un volume ; un appareil dont la place libre est inconnue n’est pas évalué ;
- **Absents depuis 30 jours** : les appareils jamais vus sont compris ;
- **Correctifs manquants** : le nombre de correctifs Windows en attente, pas le nombre d’appareils ;
- **Inventaire ancien ou absent** : plus de 30 jours, ou jamais reçu.

Les appareils désactivés ne sont pas comptés. Un appareil peut figurer dans plusieurs lignes : il n’y a pas de total.

La ligne des correctifs disparaît quand la fonctionnalité « Paquets et correctifs » est coupée pour l’organisation.

## Relire

La page lit l’état du parc à son ouverture, avec l’heure de lecture. Elle ne se met pas à jour seule et n’envoie aucune alerte : **Actualiser** relit tout.

Une ligne marquée **Indisponible** n’a pas pu être lue : ce n’est pas zéro. **Réessayer** relit cette ligne seule, sans changer l’heure de lecture affichée.

> [!WARNING]
> « Aucun correctif » ne veut pas dire que le parc est à jour quand des appareils sont sans relevé récent : leur nombre est écrit sur la ligne.
