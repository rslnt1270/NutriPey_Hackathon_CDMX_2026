-- #45 (entrega 1): registro de intención (idempotencia), auditoría de rechazos y conteo RF-18.
-- Contrato: docs/contratos/ledger.md §1 y §4, reglas.md §5. Recargas y webhook siguen en #45 (entrega 2).
BEGIN;
-- Igual que #44: search_path del esquema destino con pg_temp al final (ver 20261125_2340).
SELECT set_config('search_path', format('%I, pg_catalog, pg_temp', current_schema()), true);

-- Vinculación permanente llave↔entrada. Sobrevive a cualquier rollback del dinero porque se
-- inserta en su propia transacción corta, antes de la operación.
CREATE TABLE intento_operacion (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    cooperativa_id uuid NOT NULL REFERENCES cooperativa(id),
    operacion text NOT NULL CHECK (operacion IN ('COBRAR', 'ANULAR', 'RECARGA_EFECTIVO', 'REEMBOLSO')),
    llave text NOT NULL CHECK (length(llave) BETWEEN 1 AND 200),
    hash_entrada bytea NOT NULL CHECK (octet_length(hash_entrada) = 32),
    estado text NOT NULL DEFAULT 'EN_CURSO' CHECK (estado IN ('EN_CURSO', 'CONFIRMADA', 'RECHAZADA')),
    evaluaciones integer NOT NULL DEFAULT 0 CHECK (evaluaciones >= 0),
    ultimo_motivo text CHECK (length(ultimo_motivo) BETWEEN 1 AND 60),
    resultado jsonb,
    transaccion_id uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (cooperativa_id, operacion, llave),
    UNIQUE (id, cooperativa_id),
    -- Solo CONFIRMADA lleva resultado y transacción; ninguna otra los conserva.
    CHECK ((estado = 'CONFIRMADA') = (resultado IS NOT NULL)),
    CHECK ((estado = 'CONFIRMADA') = (transaccion_id IS NOT NULL)),
    FOREIGN KEY (transaccion_id, cooperativa_id) REFERENCES transaccion(id, cooperativa_id)
);
CREATE UNIQUE INDEX intento_transaccion_unica ON intento_operacion(transaccion_id) WHERE transaccion_id IS NOT NULL;

-- Identidad, hash y alta nunca cambian. CONFIRMADA es absorbente. Las evaluaciones no bajan.
CREATE FUNCTION proteger_intento() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    IF (NEW.id, NEW.cooperativa_id, NEW.operacion, NEW.llave, NEW.hash_entrada, NEW.created_at)
       IS DISTINCT FROM (OLD.id, OLD.cooperativa_id, OLD.operacion, OLD.llave, OLD.hash_entrada, OLD.created_at) THEN
        RAISE EXCEPTION 'La vinculación llave↔entrada es permanente' USING ERRCODE = '55000';
    END IF;
    IF OLD.estado = 'CONFIRMADA' THEN
        RAISE EXCEPTION 'Una intención CONFIRMADA no cambia' USING ERRCODE = '55000';
    END IF;
    IF NEW.evaluaciones < OLD.evaluaciones THEN
        RAISE EXCEPTION 'Las evaluaciones no retroceden' USING ERRCODE = '55000';
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;
CREATE TRIGGER intento_proteger BEFORE UPDATE ON intento_operacion
    FOR EACH ROW EXECUTE FUNCTION proteger_intento();

-- Registros de solo inserción (intención, auditoría): nada se borra.
CREATE FUNCTION rechazar_borrado() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    RAISE EXCEPTION '% no admite %', TG_TABLE_NAME, TG_OP USING ERRCODE = '55000';
END;
$$;
CREATE TRIGGER intento_sin_borrado BEFORE DELETE OR TRUNCATE ON intento_operacion
    FOR EACH STATEMENT EXECUTE FUNCTION rechazar_borrado();

-- Un hecho de rechazo por (intención, motivo). Sin códigos de alérgeno ni token crudo.
CREATE TABLE auditoria_rechazo (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    intento_id uuid NOT NULL,
    cooperativa_id uuid NOT NULL,
    escuela_id uuid NOT NULL,
    estudiante_id uuid,
    motivo text NOT NULL CHECK (motivo IN ('CREDENCIAL_INVALIDA', 'ALUMNO_INACTIVO', 'PRODUCTO_NO_DISPONIBLE',
        'PRODUCTO_BLOQUEADO', 'TOPE_DIARIO', 'SALDO_INSUFICIENTE', 'TOTAL_EXCEDE_LIMITE')),
    reglas text[] NOT NULL DEFAULT '{}' CHECK (reglas <@ ARRAY['ALERGENO', 'CATEGORIA']::text[]),
    productos uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(productos) <= 20),
    ocurrido_en timestamptz NOT NULL DEFAULT now(),
    UNIQUE (intento_id, motivo),
    CHECK ((motivo = 'CREDENCIAL_INVALIDA') = (estudiante_id IS NULL)),
    CHECK (motivo = 'PRODUCTO_BLOQUEADO' OR (reglas = '{}' AND productos = '{}')),
    CHECK (motivo <> 'PRODUCTO_BLOQUEADO' OR (reglas <> '{}' AND productos <> '{}')),
    FOREIGN KEY (intento_id, cooperativa_id) REFERENCES intento_operacion(id, cooperativa_id),
    FOREIGN KEY (cooperativa_id, escuela_id) REFERENCES cooperativa(id, escuela_id),
    FOREIGN KEY (estudiante_id, escuela_id) REFERENCES estudiante(id, escuela_id)
);
CREATE INDEX auditoria_estudiante_fecha_idx ON auditoria_rechazo(estudiante_id, ocurrido_en DESC);
CREATE TRIGGER auditoria_inmutable BEFORE UPDATE OR DELETE OR TRUNCATE ON auditoria_rechazo
    FOR EACH STATEMENT EXECUTE FUNCTION rechazar_borrado();

-- Agregado anónimo de RF-18: sin alumno, operador, intento ni hora. Solo crece.
CREATE TABLE conteo_bloqueo (
    cooperativa_id uuid NOT NULL REFERENCES cooperativa(id),
    fecha_cdmx date NOT NULL,
    alergeno text NOT NULL CHECK (alergeno ~ '^[a-z_]{1,40}$'),
    n bigint NOT NULL DEFAULT 1 CHECK (n >= 1),
    PRIMARY KEY (cooperativa_id, fecha_cdmx, alergeno)
);

CREATE FUNCTION proteger_conteo() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    IF (NEW.cooperativa_id, NEW.fecha_cdmx, NEW.alergeno) IS DISTINCT FROM (OLD.cooperativa_id, OLD.fecha_cdmx, OLD.alergeno)
       OR NEW.n < OLD.n THEN
        RAISE EXCEPTION 'El conteo solo incrementa' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER conteo_proteger BEFORE UPDATE ON conteo_bloqueo
    FOR EACH ROW EXECUTE FUNCTION proteger_conteo();
CREATE TRIGGER conteo_sin_borrado BEFORE DELETE OR TRUNCATE ON conteo_bloqueo
    FOR EACH STATEMENT EXECUTE FUNCTION rechazar_borrado();

COMMIT;
