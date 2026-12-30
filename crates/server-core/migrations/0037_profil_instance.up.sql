-- Marque d'activation du profil d'instance certifié (ADR 0049 § 4, issue #65). Une ligne par préparation
-- (`console-admin profile prepare`) ; une seule ouverte à la fois. rmm-server et la console refusent
-- `RMM_PROFILE=cspn` sans marque ouverte de la révision qu'ils portent. Aucune donnée d'organisation.
CREATE TABLE rmm.instance_profile_marks (
    id uuid PRIMARY KEY,
    profile text NOT NULL CHECK (profile <> ''),
    revision integer NOT NULL CHECK (revision > 0),
    -- SHA-256 de la définition (packages/shared/src/profiles/).
    digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
    -- Un jeton de l'API émis jusqu'à cet instant est refusé dans le profil.
    prepared_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    prepared_by text NOT NULL CHECK (prepared_by <> ''),
    -- Premier démarrage de rmm-server dans le profil.
    entered_at timestamptz,
    -- Sortie du profil, ou marque remplacée par une nouvelle préparation.
    closed_at timestamptz
);

CREATE UNIQUE INDEX instance_profile_marks_open_idx
    ON rmm.instance_profile_marks ((true)) WHERE closed_at IS NULL;
