-- #45 (entrega 2): recarga, vínculo inmutable de acreditación, incidencias de pago y webhook.
-- Contrato: docs/contratos/ledger.md `acreditarRecarga`; skill pey-codi. tutor/operador llegan con #14.
BEGIN;
-- Igual que #44: search_path del esquema destino con pg_temp al final (ver 20261125_2340).
SELECT set_config('search_path', format('%I, pg_catalog, pg_temp', current_schema()), true);

CREATE TABLE recarga (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    escuela_id uuid NOT NULL,
    cooperativa_id uuid NOT NULL,
    estudiante_id uuid NOT NULL,
    metodo text NOT NULL CHECK (metodo IN ('CODI_QR', 'CODI_PN', 'EFECTIVO')),
    -- Tope por operación del contrato: MAX_MONTO_OPERACION_CENTAVOS.
    monto_centavos bigint NOT NULL CHECK (monto_centavos BETWEEN 1 AND 1000000),
    pey_codi_qr_id text UNIQUE CHECK (length(pey_codi_qr_id) BETWEEN 1 AND 200),
    pey_transaction_id text UNIQUE CHECK (length(pey_transaction_id) BETWEEN 1 AND 200),
    pey_codi_folio text CHECK (length(pey_codi_folio) BETWEEN 1 AND 200),
    status text NOT NULL DEFAULT 'PENDIENTE' CHECK (status IN ('PENDIENTE', 'PAGADA', 'EXPIRADA', 'REVISION')),
    expira_en timestamptz NOT NULL,
    pagada_en timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (expira_en > created_at),
    CHECK ((status = 'PAGADA') = (pagada_en IS NOT NULL)),
    CHECK (metodo = 'CODI_QR' OR pey_codi_qr_id IS NULL),
    CHECK (metodo = 'CODI_PN' OR (pey_transaction_id IS NULL AND pey_codi_folio IS NULL)),
    UNIQUE (id, cooperativa_id),
    FOREIGN KEY (cooperativa_id, escuela_id) REFERENCES cooperativa(id, escuela_id),
    FOREIGN KEY (estudiante_id, escuela_id) REFERENCES estudiante(id, escuela_id)
);
CREATE INDEX recarga_pendiente_idx ON recarga(status, expira_en) WHERE status = 'PENDIENTE';
CREATE INDEX recarga_estudiante_idx ON recarga(estudiante_id, created_at DESC);

-- Identidad y monto fijos; los ids de pey se asignan una sola vez. PAGADA es terminal y
-- REVISION solo sale por un proceso manual que aún no existe.
CREATE FUNCTION proteger_recarga() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    IF (NEW.id, NEW.escuela_id, NEW.cooperativa_id, NEW.estudiante_id, NEW.metodo, NEW.monto_centavos, NEW.expira_en, NEW.created_at)
       IS DISTINCT FROM (OLD.id, OLD.escuela_id, OLD.cooperativa_id, OLD.estudiante_id, OLD.metodo, OLD.monto_centavos, OLD.expira_en, OLD.created_at)
       OR (OLD.pey_codi_qr_id IS NOT NULL AND NEW.pey_codi_qr_id IS DISTINCT FROM OLD.pey_codi_qr_id)
       OR (OLD.pey_transaction_id IS NOT NULL AND NEW.pey_transaction_id IS DISTINCT FROM OLD.pey_transaction_id)
       OR (OLD.pey_codi_folio IS NOT NULL AND NEW.pey_codi_folio IS DISTINCT FROM OLD.pey_codi_folio) THEN
        RAISE EXCEPTION 'Identidad, monto y referencias pey de una recarga no cambian' USING ERRCODE = '55000';
    END IF;
    IF NEW.status <> OLD.status AND NOT (
        (OLD.status = 'PENDIENTE' AND NEW.status IN ('PAGADA', 'EXPIRADA', 'REVISION'))
        OR (OLD.status = 'EXPIRADA' AND NEW.status IN ('PAGADA', 'REVISION'))) THEN
        RAISE EXCEPTION 'Transición de recarga % → % no permitida', OLD.status, NEW.status USING ERRCODE = '55000';
    END IF;
    IF OLD.status = 'PAGADA' AND NEW.pagada_en IS DISTINCT FROM OLD.pagada_en THEN
        RAISE EXCEPTION 'pagada_en es inmutable' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER recarga_proteger BEFORE UPDATE ON recarga
    FOR EACH ROW EXECUTE FUNCTION proteger_recarga();

-- Vínculo recarga↔transacción↔pago: uno por recarga, uno por pago, uno por transacción.
CREATE TABLE acreditacion_recarga (
    recarga_id uuid PRIMARY KEY,
    cooperativa_id uuid NOT NULL,
    transaccion_id uuid NOT NULL UNIQUE,
    pey_transaction_id text UNIQUE CHECK (length(pey_transaction_id) BETWEEN 1 AND 200),
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (recarga_id, cooperativa_id) REFERENCES recarga(id, cooperativa_id),
    FOREIGN KEY (transaccion_id, cooperativa_id) REFERENCES transaccion(id, cooperativa_id)
);

-- La transacción debe ser la recarga correcta: tipo según método, mismo alumno y mismo monto.
CREATE FUNCTION validar_acreditacion() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
    r recarga%ROWTYPE;
    t transaccion%ROWTYPE;
BEGIN
    SELECT * INTO r FROM recarga WHERE id = NEW.recarga_id;
    SELECT * INTO t FROM transaccion WHERE id = NEW.transaccion_id;
    IF t.tipo <> (CASE r.metodo WHEN 'EFECTIVO' THEN 'RECARGA_EFECTIVO' ELSE 'RECARGA_CODI' END)
       OR t.estudiante_id <> r.estudiante_id OR t.monto_centavos <> r.monto_centavos
       OR ((r.metodo = 'EFECTIVO') <> (NEW.pey_transaction_id IS NULL)) THEN
        RAISE EXCEPTION 'La transacción no corresponde a la recarga' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER acreditacion_validar BEFORE INSERT ON acreditacion_recarga
    FOR EACH ROW EXECUTE FUNCTION validar_acreditacion();

-- Al confirmar: PAGADA si y solo si existe el vínculo. Un cron que expira o un rechazo nunca
-- dejan una recarga acreditada fuera de PAGADA, y no hay PAGADA sin asientos.
CREATE FUNCTION verificar_recarga_pagada() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
    rid uuid := coalesce(to_jsonb(NEW) ->> 'recarga_id', to_jsonb(NEW) ->> 'id')::uuid;
BEGIN
    IF (SELECT status = 'PAGADA' FROM recarga WHERE id = rid)
       IS DISTINCT FROM EXISTS (SELECT FROM acreditacion_recarga WHERE recarga_id = rid) THEN
        RAISE EXCEPTION 'Recarga % : PAGADA y acreditación deben ir juntas', rid USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER recarga_pagada AFTER INSERT OR UPDATE ON recarga
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION verificar_recarga_pagada();
CREATE CONSTRAINT TRIGGER acreditacion_pagada AFTER INSERT ON acreditacion_recarga
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION verificar_recarga_pagada();
CREATE TRIGGER acreditacion_inmutable BEFORE UPDATE OR DELETE OR TRUNCATE ON acreditacion_recarga
    FOR EACH STATEMENT EXECUTE FUNCTION rechazar_borrado();
CREATE TRIGGER recarga_sin_borrado BEFORE DELETE OR TRUNCATE ON recarga
    FOR EACH STATEMENT EXECUTE FUNCTION rechazar_borrado();

-- Pago CoDi que no se acreditó automáticamente. Deduplicada por pago; repetir la evidencia
-- no la borra ni la reabre. La resolución manual se define aparte.
CREATE TABLE incidencia_pago (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    pey_transaction_id text NOT NULL UNIQUE CHECK (length(pey_transaction_id) BETWEEN 1 AND 200),
    recarga_id uuid REFERENCES recarga(id),
    fuente text NOT NULL CHECK (fuente IN ('WEBHOOK', 'CONCILIADOR')),
    motivo text NOT NULL CHECK (motivo IN ('RECARGA_NO_ENCONTRADA', 'MONTO_DISTINTO', 'CUENTA_DISTINTA',
        'NO_CORRELACIONA', 'PAGO_ADICIONAL', 'REVISION_MANUAL')),
    bank_account_id text CHECK (length(bank_account_id) BETWEEN 1 AND 200),
    monto_centavos bigint CHECK (monto_centavos BETWEEN 1 AND 9007199254740991),
    pagado_en timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((motivo = 'RECARGA_NO_ENCONTRADA') = (recarga_id IS NULL))
);
CREATE TRIGGER incidencia_inmutable BEFORE UPDATE OR DELETE OR TRUNCATE ON incidencia_pago
    FOR EACH STATEMENT EXECUTE FUNCTION rechazar_borrado();

-- Evento recibido tras verificar la firma sobre el cuerpo crudo. Se inserta en su propia
-- transacción: si el efecto falla, queda PENDIENTE y el reenvío de pey lo reprocesa.
CREATE TABLE webhook_evento (
    webhook_id text PRIMARY KEY CHECK (length(webhook_id) BETWEEN 1 AND 200),
    tipo text NOT NULL CHECK (length(tipo) BETWEEN 1 AND 100),
    payload jsonb NOT NULL,
    estado text NOT NULL DEFAULT 'PENDIENTE' CHECK (estado IN ('PENDIENTE', 'PROCESADO')),
    resultado text CHECK (resultado IN ('ACREDITADO', 'DUPLICADO', 'SIN_RECARGA', 'INCIDENCIA', 'IGNORADO')),
    intentos integer NOT NULL DEFAULT 0 CHECK (intentos >= 0),
    recibido_en timestamptz NOT NULL DEFAULT now(),
    procesado_en timestamptz,
    CHECK ((estado = 'PENDIENTE' AND resultado IS NULL AND procesado_en IS NULL)
        OR (estado = 'PROCESADO' AND resultado IS NOT NULL AND procesado_en IS NOT NULL))
);
CREATE INDEX webhook_pendiente_idx ON webhook_evento(recibido_en) WHERE estado = 'PENDIENTE';

CREATE FUNCTION proteger_webhook() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    IF OLD.estado = 'PROCESADO' OR (NEW.webhook_id, NEW.tipo, NEW.payload, NEW.recibido_en)
       IS DISTINCT FROM (OLD.webhook_id, OLD.tipo, OLD.payload, OLD.recibido_en) OR NEW.intentos < OLD.intentos THEN
        RAISE EXCEPTION 'Evento webhook procesado o identidad modificada' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER webhook_proteger BEFORE UPDATE ON webhook_evento
    FOR EACH ROW EXECUTE FUNCTION proteger_webhook();
CREATE TRIGGER webhook_sin_borrado BEFORE DELETE OR TRUNCATE ON webhook_evento
    FOR EACH STATEMENT EXECUTE FUNCTION rechazar_borrado();

COMMIT;
