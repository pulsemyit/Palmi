# Exporter les données de l’organisation

Le propriétaire peut enregistrer toutes les données de son organisation dans un seul fichier ZIP, pour les archiver ou changer d’outil.

## Lancer l’export

1. Ouvrez **Paramètres**, puis **Organisation**, **Général**.
2. Dans **Données et propriété**, cliquez sur **Exporter**, lisez l’avertissement et confirmez.
3. Si votre connexion date de plus de 15 minutes, saisissez le code de votre application d’authentification, ou reconnectez-vous.
4. Gardez la page ouverte jusqu’à la fin : le navigateur enregistre alors le fichier.

## Ce que contient le fichier

- Les appareils avec leur dernier inventaire, leurs logiciels, leurs correctifs manquants, leurs étiquettes et leur note.
- Les groupes, les scripts avec leur texte, les paquets sans leur fichier, les tâches planifiées et les fenêtres de maintenance.
- Les exécutions et les déploiements avec leurs résultats.
- Les membres et leurs rôles, les réglages et le journal d’audit.

Le dossier `json` contient toutes les données. Le dossier `csv` reprend les principales listes pour un tableur. Les fichiers `LISEZ-MOI.txt` et `README.txt` décrivent chaque fichier.

## Ce qui n’y est pas

- Les mots de passe, clés et jetons, dont les jetons d’enrôlement et les liens de téléchargement.
- Les fichiers des paquets.
- Le contenu des sessions de terminal enregistrées : le fichier en donne la liste, et chacune se relit dans la console.
- L’état de l’abonnement, sur une instance hébergée.
- L’historique déjà effacé par la durée de conservation du serveur.

## Ce qu’il faut savoir

- Gardez le fichier en lieu sûr : le texte des scripts et leurs résultats y sont tels quels, avec les adresses des membres.
- Un seul export à la fois par organisation, et une heure au plus.
- Quitter la page arrête l’export. Un export interrompu n’enregistre aucun fichier ; relancez-le.
- Le journal d’audit indique qui a lancé l’export, quand, et s’il est terminé ou interrompu.
- Le fichier ne peut pas être réimporté.
