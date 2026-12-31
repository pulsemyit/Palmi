-- Étiquettes et note d'un appareil (issue #458). Deux tables vides, aucune colonne ni index ajouté à
-- `rmm.machines` : le verrou pris sur elle est celui de la pose des clés étrangères, sans lecture de ses lignes.
--
-- Migration NON destructive : la version précédente ignore ces tables. La clé étrangère vise la machine seule
-- (modèle de 0027), pas `(organization_id, machine_id)` : un transfert fait par la version précédente, qui ne les
-- efface pas, n'échoue pas et ne les emmène pas dans l'autre organisation. Elles restent à l'organisation
-- d'origine, invisibles : toute lecture joint la machine de la même organisation.
--
-- Clés primaires par machine d'abord : elles servent aussi la cascade.
CREATE TABLE rmm.machine_tags (
    machine_id uuid NOT NULL REFERENCES rmm.machines (id) ON DELETE CASCADE,
    organization_id text NOT NULL CHECK (organization_id <> ''),
    -- Forme comparée (minuscules, calculée par rmm-server) : « Serveur » et « serveur » sont la même.
    tag_key text NOT NULL CHECK (char_length(tag_key) BETWEEN 1 AND 120),
    tag text NOT NULL CHECK (char_length(tag) BETWEEN 1 AND 40),
    PRIMARY KEY (machine_id, organization_id, tag_key)
);

-- Filtre de la liste et étiquettes déjà utilisées dans l'organisation.
CREATE INDEX machine_tags_org_key_idx ON rmm.machine_tags (organization_id, tag_key, machine_id);

CREATE TABLE rmm.machine_notes (
    machine_id uuid NOT NULL REFERENCES rmm.machines (id) ON DELETE CASCADE,
    organization_id text NOT NULL CHECK (organization_id <> ''),
    note text NOT NULL CHECK (char_length(note) BETWEEN 1 AND 500),
    -- Change à chaque écriture : une écriture préparée sur une autre révision est refusée.
    revision uuid NOT NULL,
    -- Identifiant de l'utilisateur de la console.
    updated_by text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (machine_id, organization_id)
);

CREATE INDEX machine_notes_org_idx ON rmm.machine_notes (organization_id);
