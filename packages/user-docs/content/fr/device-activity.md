# Activité d’un appareil

L’onglet **Activité** de la fiche d’un appareil réunit ce qui a été fait sur lui, du plus récent au plus ancien, avec la date, l’auteur et le résultat.

## Ouvrir l’activité

Ouvrez **Appareils**, choisissez l’appareil, puis l’onglet **Activité**. Vous y trouvez :

- les **scripts** lancés à la main, par une tâche planifiée ou par un agent IA ;
- les **paquets** et les **correctifs Windows** déployés ;
- les **prises en main** et les **sessions terminal**, avec les personnes qui les ont rejointes ;
- les **fichiers** envoyés, récupérés ou supprimés, et les dossiers créés ;
- les **changements de groupe** et les **demandes d’aide** de l’utilisateur.

Une action lancée sur plusieurs appareils apparaît sur la fiche de chacun, avec le résultat de cet appareil.

## Filtrer et ouvrir le détail

1. Choisissez un type dans la liste, ou gardez **Tous les types**.
2. Dans **Filtres**, indiquez une période avec **Du** et **Au**.
3. Suivez le lien d’une ligne pour ouvrir l’exécution, le déploiement ou l’enregistrement de la session terminal.

**Redémarrage demandé** correspond en général à l’action **Redémarrer** de la fiche ; un script écrit à la main sur le même modèle porte le même nom. **Sans effet** signale qu’un redémarrage était déjà prévu, ou qu’il n’y avait rien à annuler. **Lancé à la main** signale un passage d’une tâche planifiée lancé par la personne indiquée.

**Fin non enregistrée** signale une session dont le serveur n’a pas noté la fin : elle est encore en cours, ou un arrêt du serveur l’a coupée.

## Ce que votre rôle permet de voir

Les prises en main, les sessions terminal, les fichiers, les changements de groupe et les demandes d’aide closes viennent du journal d’audit. Seuls les **propriétaires** et **administrateurs** de l’organisation le lisent. Pour les autres rôles, l’onglet affiche le reste et indique ce qui manque.

## Durée de conservation

L’historique est supprimé après la durée réglée sur le serveur (`RMM_AUDIT_RETENTION_DAYS`, 365 jours par défaut), sauf les demandes d’aide, qui restent. L’onglet rappelle cette durée. Un appareil transféré vers une autre organisation y repart sans activité : son historique reste dans l’organisation d’origine.
