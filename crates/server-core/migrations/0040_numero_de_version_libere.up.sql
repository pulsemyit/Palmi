-- Le numéro d'une version de paquet retirée redevient libre (issue #556), comme le nom d'un paquet retiré
-- (0005) : l'unicité ne porte plus que sur les versions encore au dépôt. L'historique ne change pas : un
-- déploiement garde sa copie du nom, de la version et de l'empreinte, et l'identifiant de sa version.
--
-- Compatible avec la version précédente du serveur encore en marche : elle lit une version par son
-- identifiant, n'emploie pas `ON CONFLICT` ici, et un numéro encore pris lui rend la même erreur (23505).
-- Aucune ligne n'est modifiée. L'index ne peut pas échouer : l'ancienne unicité était plus stricte.
--
-- Verrous : une seule table, `rmm.package_versions` (une ligne par version de paquet). Retirer une contrainte
-- demande un verrou exclusif, pris EN PREMIER et gardé le temps de construire l'index. L'ordre inverse
-- renforcerait un verrou déjà tenu : interblocage possible avec une correction de version en cours
-- (`SELECT … FOR UPDATE` puis `UPDATE`). Pas de `CONCURRENTLY` : impossible dans une transaction.
ALTER TABLE rmm.package_versions
    DROP CONSTRAINT package_versions_organization_id_package_id_version_key;

CREATE UNIQUE INDEX package_versions_active_version_idx
    ON rmm.package_versions (organization_id, package_id, version) WHERE retired_at IS NULL;
