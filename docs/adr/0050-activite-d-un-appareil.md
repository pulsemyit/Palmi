# ADR 0050 — Activité d'un appareil : sources et droits

- **Statut :** proposée le 30 décembre 2026 avec le code de l'issue #456 ; acceptée si la PR est fusionnée
- **Date :** 30 décembre 2026
- **Issue :** #456
- **Points du CDC :** § 7.5 et C3 (cloisonnement), S8 (audit)
- **ADR liées :** 0012 (retrait d'une machine), 0024 (enregistrement des sessions terminal)

## Contexte

La fiche d'un appareil doit dire ce qui a été fait sur lui, du plus récent au plus ancien : scripts, prises en main,
terminaux, fichiers, paquets, correctifs, changements de groupe, demandes d'aide. Toutes ces données existent déjà. Restent
deux questions : **où les lire**, et **qui peut les lire**, le journal d'audit ayant son propre droit (`view_audit`,
propriétaires et administrateurs).

## Options pour la source

| Option | Conséquences | Verdict |
|---|---|---|
| Journal d'audit filtré par appareil | Une action groupée n'y écrit qu'une entrée, qui vise l'ordre (`command.run` → `command_job`) ou le déploiement, pas les appareils. Un script lancé sur 40 appareils n'apparaîtrait sur aucun | Écartée : fausse par omission |
| Tables métier seules | Exactes pour les scripts, déploiements et demandes d'aide (une ligne par appareil). Aucune table pour les prises en main, les transferts et les changements de groupe | Écartée : incomplète |
| **Les deux, chacune pour ce qu'elle est seule à bien dire** | Une requête réunit les deux | **Retenue** |

L'essai `un_script_lance_sur_quarante_appareils_apparait_sur_chacun` (`crates/server-core/tests/db_activite.rs`) vérifie les
deux faits : chaque appareil montre le script, et le journal filtré par appareil n'en rend rien.

## Décision

1. `GET /machines/{id}/activity` demande `view_machines`, comme la fiche, les exécutions et les déploiements.
2. **Ce qui vient du journal suit `view_audit`** : prises en main, terminaux, fichiers et changements de groupe. Sans ce
   droit, la requête ne lit pas `rmm.audit_log`, la réponse porte `journal_included: false` et l'écran dit ce qui manque.
   Demander une de ces natures est refusé (403, audité).
3. **Demande d'aide** : la demande ouverte est déjà sur la fiche, donc rendue à tous. Une demande close n'est lisible
   ailleurs que dans le journal : elle suit `view_audit`. Le texte de l'utilisateur n'est jamais rendu.
4. **L'issue d'un script ou d'un déploiement** suit la règle de son propre écran. Une session sans fin au journal est
   rendue « fin non enregistrée » : le journal ne distingue pas une session en cours d'une session coupée.
5. **Conservation** : la réponse porte la durée réglée (`RMM_AUDIT_RETENTION_DAYS`), absente en mode test des purges.
   Les demandes d'aide ne sont pas purgées : l'écran le dit.
6. **Session rejointe** : le journal note l'arrivée de chaque spectateur (`desktop.join`, `terminal.join`), y compris
   celle de la personne qui vient d'ouvrir la session. Une ligne « rejointe » est rendue pour toute autre personne, une
   fois par session, avec les droits du point 2. Rejoindre la session de son propre agent IA compte aussi. La durée va de
   la première arrivée au dernier départ. Le journal est relu depuis 7 jours avant la période demandée, plus longue durée
   réglable d'une session (`RMM_RELAY_MAX_SESSION_MINUTES`) : l'ouvreur qui revient n'est pas pris pour un autre.
7. **Redémarrage** : même contrôle que l'arrêt d'un redémarrage prévu (ADR 0026) : contexte système, shell
   de la console pour ce système, marqueur du redémarrage ou texte exact de l'annulation, hors bibliothèque, tâche
   planifiée et action d'agent IA. Ailleurs, la première ligne du script reste visible.
8. **Machine transférée** : l'activité reste à l'organisation où elle a eu lieu.

Ouvrir les prises en main aux techniciens demanderait de décider que cette partie du journal leur est lisible. C'est un
choix de droits à part, que cet ADR ne fait pas.

## Mesure et index

Journal inventé d'une organisation : 200 000 entrées sur un an, 500 appareils, un script de 2 Ko sur une entrée sur dix
(essai `l_activite_reste_rapide_sur_un_journal_de_200_000_entrees`, base de test de la CI, sept lectures par cas),
sessions rejointes comprises :

| Cas | Médiane | Pire |
|---|---|---|
| Appareil actif, première page | 56 ms | 328 ms |
| Appareil sans activité (tout le journal de l'organisation parcouru) | 68 ms | 73 ms |
| Appareil actif, 30 derniers jours | 10 ms | 24 ms |
| Appareil visé par une tâche toutes les 5 minutes pendant un an (105 120 exécutions, script de 3 Ko) | 212 ms | 1,54 s |

`rmm.audit_log` n'a pas d'index sur la cible. Le parcours du journal d'une organisation reste sous 100 ms à ce volume : **pas
d'index ajouté**, il ralentirait chaque écriture du journal pour un gain que l'écran ne montrerait pas. Le coût croît avec le
journal de l'organisation : au-delà de quelques millions d'entrées, un index partiel `(organization_id, target_id,
occurred_at)` sur les entrées qui visent une machine serait à mesurer. L'essai échoue si la médiane passe deux secondes.

La requête trie et pagine d'abord, puis lit le libellé et le geste des scripts de la seule page. Quand elle lisait le texte de
toutes les exécutions, le dernier cas prenait 1,50 s de médiane (pire : 1,96 s).

**Première lecture à froid.** Le pire du dernier cas (1,54 s pour 105 120 exécutions) est la première lecture de l'appareil.
La requête réunit et trie toutes ses exécutions avant de paginer ; à la première lecture, les lignes et les index que
l'essai vient d'écrire ne sont pas tous dans les caches de la base et du système, les suivantes les y trouvent (médiane
212 ms). L'essai ne mesure pas les lectures du disque : cette cause est déduite, pas isolée. C'est le temps à attendre à la
première ouverture de l'onglet d'un appareil très sollicité, ou après un redémarrage de la base.

Mesure du 30 décembre 2026, un seul passage ; l'essai la refait à chaque passage de `rust-db`.

## Limites connues

- **Tâche très fréquente** : la requête réunit et trie toutes les exécutions de l'appareil avant de rendre une page. Son
  coût croît donc avec leur nombre, même si le texte des scripts n'est lu que pour la page.
- **Pagination par décalage**, comme les autres listes : une activité ajoutée pendant la lecture décale les pages (une
  ligne peut revenir ou manquer), et une page lointaine coûte plus cher. Une pagination par curseur lèverait les deux.
- **Redémarrage écrit à la main** : le contrôle porte sur la forme du script, pas sur l'écran d'où il vient. Un script
  libre qui commence par la ligne de la console (`# rmm:reboot delay=5`), lancé dans les mêmes conditions, est nommé
  « Redémarrage demandé », quelle que soit la suite.
- **Ouverture purgée** : si la purge du journal efface l'ouverture d'une session avant le retour de son ouvreur, celui-ci
  apparaît comme l'ayant rejointe, jusqu'à la purge de ce retour.
- **Personne qui rejoint sans fin au journal** : rendue « fin non enregistrée », comme la session.

## Conséquences

- Aucune migration, aucune variable d'environnement. Revenir à la version précédente retire l'onglet, sans autre effet.
- Hors de la liste : mises à jour de l'agent, activation, désactivation et enrôlement, que l'issue ne demande pas.
