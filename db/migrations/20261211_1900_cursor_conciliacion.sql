-- #112. Estado operativo del recorrido. Una cuenta recién registrada empieza sin fila.
BEGIN;
CREATE TABLE cursor_conciliacion (
    cooperativa_id uuid PRIMARY KEY REFERENCES cooperativa(id),
    bank_account_id text NOT NULL CHECK (btrim(bank_account_id) <> ''),
    next_token text CHECK (next_token <> ''),
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0)
);
COMMIT;
