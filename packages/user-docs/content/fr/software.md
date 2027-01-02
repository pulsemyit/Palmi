# Logiciels du parc

Voir quels logiciels sont installés sur les appareils de l’organisation, et trouver ceux qui ont l’un d’eux.

## Ouvrir le catalogue

Dans **Appareils**, ouvrez l’onglet **Logiciels**. Le catalogue lit les derniers inventaires déjà reçus : il n’interroge aucun appareil. L’agent envoie son inventaire à chaque connexion et après un déploiement de paquet.

Seuls les appareils actifs de l’organisation sont pris en compte : ni les appareils désactivés, ni les appareils retirés du parc.

Chaque ligne donne le nom du logiciel avec son éditeur, le nombre de versions et le nombre d’appareils. Les logiciels les plus répandus viennent d’abord. Les noms sont regroupés sans tenir compte des majuscules ; un appareil ne compte qu’une fois.

## Chercher un logiciel

Saisissez une partie du nom dans **Nom du logiciel**. La recherche et la page sont dans l’adresse : vous pouvez la partager ou la garder en favori.

## Voir les versions et les appareils

Cliquez sur un logiciel. Sa page, qui a sa propre adresse, donne d’abord ses versions et le nombre d’appareils de chacune, puis les appareils. Choisissez une version pour n’afficher que les siens. **Sans version** regroupe les appareils dont l’inventaire ne la donne pas.

## Appareils sans inventaire récent

Un inventaire est récent s’il a été reçu depuis moins de 3 jours. Un bandeau compte les appareils qui n’en ont pas, et **Voir les appareils** les liste avec la date de leur dernier inventaire.

> [!WARNING]
> Sans inventaire récent, on ne sait pas ce qui est installé aujourd’hui sur un appareil. Un appareil resté connecté plusieurs jours sans redémarrage ni déploiement peut apparaître dans cette liste.

## Trouver les appareils sans un logiciel

Dans la liste des **Appareils**, ouvrez **Filtres**, saisissez une partie du nom dans **Sans le logiciel** et validez avec Entrée. Le filtre se combine avec les autres ; la sélection et l’export CSV le suivent. Le poser vide la sélection en cours.

Un appareil n’est dit « sans » que si son inventaire permet de le savoir. Il est compté à part, **inconnu**, quand son inventaire manque, a plus de 3 jours, ne liste aucun logiciel (c’est toujours le cas sous Android) ou est tronqué (5 000 logiciels ou plus). Les appareils inconnus ne sont ni dans la liste, ni dans la sélection, ni dans l’export.

La saisie est comparée aux noms sans tenir compte des majuscules : une saisie courte écarte tous les logiciels dont le nom la contient. La liste comparée est celle que l’agent a pu lire : vérifiez sur un appareil avant un déploiement large.

## Exporter

Le menu **⋯** enregistre toute la vue filtrée en CSV, avec la date d’inventaire : une ligne par logiciel, version et appareil. Au-delà de 50 000 lignes, l’export est refusé : précisez le nom ou ouvrez un logiciel.
