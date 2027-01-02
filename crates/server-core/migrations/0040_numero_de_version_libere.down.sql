-- Remet l'unicité sur toutes les versions, retirées comprises. Impossible si un numéro a été réutilisé après
-- un retrait : le retour arrière s'arrête alors sans rien changer. Que faire : renommer les versions RETIRÉES
-- en double avec la requête ci-dessous, puis relancer le retour arrière. Ne rien supprimer : les déploiements
-- passés citent ces lignes. Leur historique ne change pas, il a sa propre copie du numéro.
--
--   UPDATE rmm.package_versions v
--   SET version = left(v.version, 60) || ' (' || v.id || ')'
--   WHERE v.retired_at IS NOT NULL AND EXISTS (
--       SELECT 1 FROM rmm.package_versions o
--       WHERE o.organization_id = v.organization_id AND o.package_id = v.package_id
--         AND o.version = v.version AND o.id <> v.id);
DROP INDEX rmm.package_versions_active_version_idx;

DO $$
DECLARE
    doublons bigint;
BEGIN
    SELECT count(*) INTO doublons FROM (
        SELECT 1 FROM rmm.package_versions
        GROUP BY organization_id, package_id, version HAVING count(*) > 1
    ) d;
    IF doublons > 0 THEN
        RAISE EXCEPTION 'retour arrière de 0040 impossible : % numéro(s) de version de paquet en double. Renommer les versions retirées en double avec la requête donnée en tête de 0040_numero_de_version_libere.down.sql, puis relancer.', doublons;
    END IF;
END;
$$;

ALTER TABLE rmm.package_versions
    ADD CONSTRAINT package_versions_organization_id_package_id_version_key
    UNIQUE (organization_id, package_id, version);
