# Exercice : une vulnérabilité fictive, de la réception à l'avis

> **EXERCICE — TOUT EST FICTIF aux § 2 et 3.** La fonction, les versions 99.x, la vulnérabilité et la personne qui la
> signale n'existent pas. Aucun identifiant CVE n'est demandé, aucun avis n'est publié, personne n'a été prévenu.

| Métadonnée | Valeur |
| --- | --- |
| Référence | RMM-CSPN-EXE-001 |
| Révision / date | 0.1 — 25 décembre 2026 (DOS-11 / [#80](https://github.com/pulsemyit/Palmi/issues/80)) ; suites du § 5 revues le 29 décembre 2026 |
| État | Parcours écrit par un agent de l'éditeur ; **pas encore joué par les personnes responsables** |
| Procédure éprouvée | [11 — vulnérabilités et maintenance](11-vulnerabilites-et-maintenance.md), révision 0.3 |

## 1. Règles

- L'exercice suit la procédure telle qu'elle est écrite et note chaque endroit où elle ne suffit pas (§ 5).
- Les moments sont relatifs (`J`, `J+1`) : ce ne sont pas des délais tenus.
- L'exercice applique les choix décidés par l'éditeur le 25 décembre 2026 ([11](11-vulnerabilites-et-maintenance.md), § 10) : un
  titulaire, un suppléant et un second lecteur ; des objectifs internes de correction. Seul l'accusé sous cinq jours ouvrés est un
  engagement publié.
- La colonne « Rôle » du § 2 cite les missions du titulaire, sauf la seconde lecture et l'arbitrage de la direction.
- Les simulations du § 4 sont, elles, **réellement exécutées**, avec des avis fictifs.

## 2. Scénario et déroulé

**Fonction fictive.** Une « étiquette d'appareil », page de la console qui affiche le nom et l'emplacement d'une machine.
Elle n'existe pas dans le produit.

**Signalement fictif `FICTIF-2026-001`.** Un membre en lecture seule verrait, par cette page, une note réservée aux
administrateurs de sa propre organisation.

**Versions fictives.** 99.1.0, gelée comme candidate ; 99.2.0, version courante ; 99.2.1, version corrigée.

| Moment | Rôle | Action | Trace produite |
| --- | --- | --- | --- |
| J, 10 h | Triage | Reçoit le signalement par l'avis privé GitHub, ouvre la ligne `FICTIF-2026-001` au registre privé | Ligne à l'état `reçu` |
| J, 11 h | Triage | Accuse réception, demande la version et les étapes, rappelle de ne rien publier | Message A (§ 3) |
| J, 15 h | Triage, correction | Reproduit sur un banc isolé avec deux comptes fictifs ; le défaut existe en 99.1.0 et 99.2.0 | État `confirmé` ; fiche de traitement |
| J, 16 h | Triage | Classe « Élevé » : accès non autorisé à une donnée, limité à une organisation, compte valide nécessaire. Objectif interne : correction sous 15 jours | Motif et échéance écrits dans la fiche |
| J, 17 h | Triage, arbitrage | Vérifie s'il y a exploitation active : aucun indice. Consigne que les alertes légales sous 24 h ne sont pas déclenchées | Décision datée |
| J, 18 h | Notification | Si la version était certifiée : alerte le centre de certification dès la confirmation, avec une analyse d'impact provisoire ; la complète ensuite, sans attendre la version corrigée | Message C (§ 3) |
| J+1 | Triage | Propose une mesure d'attente : vider les notes réservées | Mesure vérifiée sur le banc |
| J+1 | Correction | Ouvre une tâche au titre et à la consigne neutres : « fix(console): complète les contrôles de lecture (FICTIF-2026-001) » | Tâche Sève |
| J+2 | Correction | Écrit l'essai, rouge avant et vert après ; cherche les autres pages qui lisent la même note | Runs archivés |
| J+3 | Seconde lecture | Relit le correctif et l'essai des quatre rôles | Avis favorable, autre personne |
| J+3 | Triage | Termine la fiche de changement, commencée le jour J : la version candidate est touchée | Fiche `IMP-99.2.1` (§ 3) |
| J+4 | Publication | Prépare la montée de version, puis intègre correctif et version à la suite ; constate que le site propose le serveur 99.2.1 ; les agents, non touchés, ne changent pas | 99.2.1 est la « dernière version publiée » |
| J+4 | Publication | Inscrit 99.2.0 comme version retirée, avec un motif public neutre | Registre des versions retirées |
| J+4 | Notification | Publie l'avis et les notes de version ; remercie la personne qui a signalé | Avis B (§ 3) |
| J+5 | Correction, publication | Porte la correction sur la branche de sécurité de la candidate 99.1.0, la monte en 99.1.1, la fusionne dans `main`, puis pose l'étiquette ; la version obtenue est présentée au laboratoire avec sa fiche | Images au registre public, agents signés. **Essayé à blanc seulement** (§ 5, E5) |
| J+30 | Triage | Relance les exploitants connus, compte les instances encore touchées | État `clôturé` ou reliquat écrit |

## 3. Pièces remplies

### Fiche de traitement

| Champ | Valeur (FICTIVE) |
| --- | --- |
| Identifiant / responsable | `FICTIF-2026-001` ; triage : à désigner |
| Version / composant | Console 99.1.0 et 99.2.0, page « étiquette d'appareil » ; agents non touchés |
| Bien et frontière atteints | B-03, FS-02 ; frontière entre rôles d'une même organisation |
| Conditions | Compte valide en lecture seule, aucune interaction d'un tiers |
| État de preuve | Reproduit sur banc, données fictives |
| Impact | Confidentialité ; une organisation à la fois ; ni modification, ni accès aux postes |
| Mesure conservatoire | Vider les notes réservées ; vérifiée sur le banc |
| Correctif | Commit fictif, relu par une seconde personne ; ni migration, ni changement de protocole |
| Preuves | Essai des quatre rôles, rouge avant et vert après |
| Impact certification | Candidate touchée : fiche `IMP-99.2.1` |
| Publication | 99.2.1 disponible avant l'avis |

### Fiche de changement `IMP-99.2.1` (extrait)

| Rubrique | Réponse (FICTIVE) |
| --- | --- |
| Biens et fonctions | B-03 ; FS-02 modifiée : un contrôle ajouté |
| Menaces | T-02, déjà décrite ; aucune nouvelle |
| Hypothèses, interfaces, cryptographie | Inchangées |
| Guides | 07 : préciser qui lit la note |
| La référence est-elle touchée ? | Oui, dans la configuration évaluée |
| Essais | TEST-10 et TEST-11 rejoués ; les autres non rejoués, code non touché |
| Classement interne | **S** |
| Proposition | Maintien par analyse d'impact ; décision du centre de certification |
| Risque restant | Exploitants restés en 99.1.0 ou 99.2.0 |

### Message A — accusé de réception

> **EXERCICE.** Bonjour, nous avons bien reçu votre signalement, enregistré sous la référence FICTIF-2026-001. Pouvez-vous
> nous indiquer la version utilisée et les étapes suivies ? Merci de ne rien publier pour l'instant : nous vous tiendrons au
> courant de l'analyse et conviendrons avec vous de la date de publication. Souhaitez-vous être cité dans l'avis ?

### Avis B — avis public

> **EXERCICE — CET AVIS NE DÉCRIT AUCUNE VULNÉRABILITÉ RÉELLE.**
>
> **Lecture non autorisée d'une note dans la console (FICTIF-2026-001)**
>
> - **Gravité :** élevée
> - **Versions touchées :** 99.1.0 et 99.2.0
> - **Version corrigée :** 99.2.1
> - **Impact :** un membre en lecture seule pouvait lire une note réservée aux administrateurs de son organisation. Les
>   autres organisations et les postes n'étaient pas accessibles.
> - **Que faire :** installer la version 99.2.1 du serveur. Les agents n'ont pas à être mis à jour.
> - **En attendant :** vider les notes réservées.
> - **Exploitation connue :** aucune à notre connaissance.
> - **Remerciements :** personne fictive.

### Message C — centre de certification

À n'employer que pour un produit certifié. **Le canal, le format et le formulaire sont à reprendre de VUL-P-01, non lue.**

> **EXERCICE.** Produit, version et référence du certificat : fictifs. Vulnérabilité confirmée le J, gravité élevée selon
> l'éditeur. La version certifiée est touchée dans sa configuration évaluée. Fonction atteinte : FS-02. Mesure d'attente
> à l'étude. Analyse d'impact jointe : IMP-99.2.1, provisoire. Correction prévue : 99.2.1. Contact : à désigner.

## 4. Simulations de la veille

Exécutées par Sève le 25 décembre 2026, avec les vraies commandes de l'audit. Les avis viennent d'une base RustSec locale et
d'un faux registre npm ; aucun fichier du produit n'est modifié.

| Cas | Attendu | Observé |
| --- | --- | --- |
| Rust, base sans avis | Audit vert | Vert |
| Rust, un avis fictif paraît sur un crate de `Cargo.lock`, **sans commit** | Audit rouge, avis nommé | Rouge, `RUSTSEC-2099-0001` |
| npm, registre sans avis | Audit vert | Vert |
| npm, un avis fictif « high » paraît sur un paquet de production, **sans commit** | Audit rouge, avis nommé | Rouge, « Avis FICTIF » |
| Exceptions réelles du dépôt, le jour de leur échéance (7 mars 2027) | Contrôle vert | Vert |
| Les mêmes, le lendemain (8 mars 2027) | Contrôle rouge | Rouge, « échéance dépassée » |

Preuve : job `j_my3cvdwajp6v`, code 0. Commande : `sh tools/audit-dependances.sh simulation`. La CI la rejoue quand
l'outillage ou un verrou change (`checks.yml`, job `audit`).

**Écarts trouvés par un premier essai** (job `j_my3cg1csmec8`), corrigés dans #80 :

- une échéance pouvait aller jusqu'à 366 jours, alors que l'éditeur a choisi 90 ;
- quand une ligne portait deux avis, le second échappait au contrôle.

**Ce que la simulation ne montre pas :** qu'une personne reçoit l'alerte, que l'avis réel paraît vite dans la base publique,
ni la détection dans les images, faite par un autre outil. Elle ne remplace pas TEST-37 sur la version candidate.

## 5. Enseignements

| ID | Écart rencontré | Suite proposée |
| --- | --- | --- |
| E1 | Personne n'est nommé : l'exercice s'arrête dès « qui accuse réception ? » | Organisation décidée (D-VUL-01, [11](11-vulnerabilites-et-maintenance.md), § 2) ; **trois noms à donner** |
| E2 | Les destinataires de `hello@pulsemyit.fr` ne sont pas vérifiés | Envoyer un message d'essai, constater qui le reçoit et en combien de temps |
| E3 | Le titre et la consigne d'une tâche deviennent publics à l'intégration, avant la version corrigée | Règles du document 11, § 3 ; textes neutres dès l'ouverture |
| E4 | Le dépôt privé temporaire d'un avis GitHub ne passe pas par les contrôles de Sève | Garder la discussion dans l'avis et le code dans une tâche neutre ; choix à revoir pour une faille critique |
| E5 | Une candidate touchée ne peut pas être corrigée sans devenir une autre version | Branche de sécurité décidée (D-VUL-03) et chaîne de livraison prête (D-VUL-06, [`release.md`](../../exploitation/release.md) § 6 bis) ; **première livraison réelle à constater** |
| E6 | Aucun moyen de joindre les exploitants auto-hébergés ; retirer une version ne prévient personne | Leur conseiller de suivre les avis GitHub du dépôt ; liste volontaire de contacts à décider |
| E7 | « Dernière version publiée » avait trois sens | Décidé : le couple proposé par le site (D-VUL-04) ; **page Releases de GitHub à tenir à jour ou à retirer** |
| E8 | Canal et formulaire du centre de certification inconnus | Lire VUL-P-01 (document 11, § 8) avant le dépôt |
| E9 | Une exploitation active ouvrirait des délais légaux de 24 h et 72 h, sans personne désignée ni astreinte | Avis d'un juriste, puis consigne écrite au titulaire et au suppléant |

## 6. À jouer par les personnes désignées

Durée conseillée : une heure, sur ce scénario, avec les vrais outils mais **sans rien publier**. L'avis reste un brouillon, à
supprimer après l'exercice.

| À constater | Résultat |
| --- | --- |
| Date et participants (titulaire, suppléant, second lecteur) | À remplir |
| Heure de réception et heure de l'accusé | À remplir |
| Accès du suppléant à l'avis privé et au registre | À remplir |
| Fiche de traitement remplie sans aide | À remplir |
| Seconde lecture faite par une autre personne | À remplir |
| Avis relu avant publication, sans détail exploitable | À remplir |
| Écarts nouveaux, responsable et échéance | À remplir |
| Verdict : procédure adoptée / à revoir | À remplir |
