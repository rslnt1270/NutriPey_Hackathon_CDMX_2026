-- #29: auditoría de registrarReembolso (RN-05): quién registró la transferencia externa, con qué
-- clave de rastreo y por qué. Nunca CLABE ni datos bancarios del tutor.
BEGIN;
-- Igual que #44: search_path del esquema destino con pg_temp al final (ver 20261125_2340).
SELECT set_config('search_path', format('%I, pg_catalog, pg_temp', current_schema()), true);

CREATE TABLE reembolso (
    transaccion_id uuid PRIMARY KEY,
    cooperativa_id uuid NOT NULL,
    operador_id uuid NOT NULL,
    referencia_transferencia text NOT NULL CHECK (referencia_transferencia ~ '^[A-Za-z0-9]{1,30}$'),
    motivo text NOT NULL CHECK (motivo IN ('BAJA_ALUMNO', 'SOLICITUD_TUTOR', 'CORRECCION')),
    registrado_en timestamptz NOT NULL DEFAULT now(),
    -- Una transferencia real se registra una sola vez por cooperativa.
    UNIQUE (cooperativa_id, referencia_transferencia),
    FOREIGN KEY (transaccion_id, cooperativa_id) REFERENCES transaccion(id, cooperativa_id),
    FOREIGN KEY (operador_id, cooperativa_id) REFERENCES operador(id, cooperativa_id)
);

-- La auditoría acompaña solo a una transacción REEMBOLSO.
CREATE FUNCTION validar_reembolso() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    IF (SELECT tipo FROM transaccion WHERE id = NEW.transaccion_id) IS DISTINCT FROM 'REEMBOLSO' THEN
        RAISE EXCEPTION 'La auditoría de reembolso requiere una transacción REEMBOLSO' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER reembolso_validar BEFORE INSERT ON reembolso
    FOR EACH ROW EXECUTE FUNCTION validar_reembolso();
CREATE TRIGGER reembolso_inmutable BEFORE UPDATE OR DELETE OR TRUNCATE ON reembolso
    FOR EACH STATEMENT EXECUTE FUNCTION rechazar_borrado();

COMMIT;
