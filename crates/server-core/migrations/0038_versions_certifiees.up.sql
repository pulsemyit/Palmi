-- Liste signée des versions d'agent certifiées (ADR 0049 § 7, #65) : le document signé tel qu'il a été
-- importé. rmm-server en revérifie la signature à chaque démarrage et à chaque lecture : modifier une ligne
-- ici ne crée pas de mention « certifiée ».
--
-- Migration additive : deux tables nouvelles, vides ; rien d'existant n'est modifié. Tables de l'instance,
-- sans organisation (exception C3, crates/server-core/tests/c3_etancheite.rs).
CREATE TABLE rmm.certified_agents_list (
    -- Une seule liste en place.
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    -- Octets signés, à l'identique.
    document text NOT NULL CHECK (octet_length(document) <= 262144),
    signature text NOT NULL CHECK (char_length(signature) <= 200),
    imported_by text NOT NULL,
    imported_at timestamptz NOT NULL DEFAULT now()
);

-- Clés révoquées par une liste reçue. Conservées quand une autre liste la remplace.
CREATE TABLE rmm.certified_agents_revoked_keys (
    public_key bytea PRIMARY KEY CHECK (octet_length(public_key) = 32),
    revoked_at timestamptz NOT NULL DEFAULT now()
);
