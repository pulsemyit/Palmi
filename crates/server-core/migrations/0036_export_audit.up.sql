-- Envoi continu du journal d'audit vers un collecteur externe (ADR 0045, option B, #77). DÉSACTIVÉ par
-- défaut : les déclencheurs de la file sont posés ici mais inactifs ; rmm-server les active quand un
-- collecteur est réglé (`RMM_AUDIT_EXPORT_ADDRESS`).

-- Identifiant unique et stable d'une entrée, le même dans l'API et chez le collecteur. `id` ne suffit pas :
-- il est propre à chaque journal, et une base restaurée le réattribue à d'autres entrées. La valeur par
-- défaut est volatile : PostgreSQL réécrit les deux tables (verrou exclusif le temps de la migration).
ALTER TABLE rmm.audit_log ADD COLUMN event_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE rmm.instance_audit_log ADD COLUMN event_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX audit_log_event_idx ON rmm.audit_log (event_id);
CREATE UNIQUE INDEX instance_audit_log_event_idx ON rmm.instance_audit_log (event_id);

-- Date d'enregistrement, toujours donnée par la base (`occurred_at` vient de l'horloge de la console pour
-- ses entrées). NULL pour les entrées antérieures à cette migration : leur date n'est pas connue.
ALTER TABLE rmm.audit_log ADD COLUMN recorded_at timestamptz;
ALTER TABLE rmm.audit_log ALTER COLUMN recorded_at SET DEFAULT clock_timestamp();
ALTER TABLE rmm.instance_audit_log ADD COLUMN recorded_at timestamptz;
ALTER TABLE rmm.instance_audit_log ALTER COLUMN recorded_at SET DEFAULT clock_timestamp();

-- État de l'envoi : une seule ligne.
CREATE TABLE rmm.audit_export_state (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    enabled boolean NOT NULL DEFAULT false,
    -- Suite de numéros en cours. Une base restaurée en ouvre une autre : ses numéros repartent d'un état
    -- passé et désigneraient sinon deux entrées différentes.
    stream uuid NOT NULL DEFAULT gen_random_uuid(),
    -- Base où cette suite a été ouverte (voir `audit_export.rs`).
    origin text,
    last_seq bigint NOT NULL DEFAULT 0,
    -- Entrées déjà confiées à l'envoi, par journal : une activation reprend après celles-ci.
    organization_through bigint NOT NULL DEFAULT 0,
    instance_through bigint NOT NULL DEFAULT 0,
    last_confirmed_at timestamptz
);
INSERT INTO rmm.audit_export_state DEFAULT VALUES;

-- File : une ligne par entrée à envoyer, écrite dans la transaction de l'entrée, retirée quand le collecteur
-- a confirmé. Une entrée validée tard y paraît tard : elle n'est jamais dépassée par un curseur. `seq` est
-- posé plus tard, sur les seules lignes validées : il est donc continu.
CREATE TABLE rmm.audit_export_queue (
    position bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    journal text NOT NULL CHECK (journal IN ('organization', 'instance')),
    entry_id bigint NOT NULL,
    event_id uuid NOT NULL,
    seq bigint UNIQUE,
    queued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (journal, entry_id)
);
CREATE INDEX audit_export_queue_unnumbered_idx ON rmm.audit_export_queue (position) WHERE seq IS NULL;

-- Plages d'entrées antérieures à une activation, versées dans la file par lots.
CREATE TABLE rmm.audit_export_ranges (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    journal text NOT NULL CHECK (journal IN ('organization', 'instance')),
    next_id bigint NOT NULL,
    to_id bigint NOT NULL,
    added_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION rmm.audit_export_enqueue() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO rmm.audit_export_queue (journal, entry_id, event_id)
    VALUES (TG_ARGV[0], NEW.id, NEW.event_id)
    ON CONFLICT DO NOTHING;
    RETURN NULL;
END;
$$;

CREATE TRIGGER audit_log_export
    AFTER INSERT ON rmm.audit_log
    FOR EACH ROW EXECUTE FUNCTION rmm.audit_export_enqueue('organization');
CREATE TRIGGER instance_audit_log_export
    AFTER INSERT ON rmm.instance_audit_log
    FOR EACH ROW EXECUTE FUNCTION rmm.audit_export_enqueue('instance');
ALTER TABLE rmm.audit_log DISABLE TRIGGER audit_log_export;
ALTER TABLE rmm.instance_audit_log DISABLE TRIGGER instance_audit_log_export;
