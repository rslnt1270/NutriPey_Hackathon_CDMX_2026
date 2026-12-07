-- #66: actores que autoriza el ledger. Operador de cooperativa, tutor y vínculo tutor↔alumno.
-- Contrato: docs/contratos/ledger.md (`saldo`, `historial`, efectivo de `acreditarRecarga`).
-- Mínimo para autorizar; alta, sesión y UI siguen en #14, que usa estas tablas y no las recrea.
BEGIN;
-- Igual que #44: search_path del esquema destino con pg_temp al final (ver 20261125_2340).
SELECT set_config('search_path', format('%I, pg_catalog, pg_temp', current_schema()), true);

CREATE TABLE operador (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    cooperativa_id uuid NOT NULL REFERENCES cooperativa(id),
    nombre text NOT NULL CHECK (length(btrim(nombre)) BETWEEN 1 AND 200),
    rol text NOT NULL CHECK (rol IN ('CAJERO', 'ADMIN')),
    -- Hash de la credencial de acceso; el método de sesión lo define #14. Nunca el secreto crudo.
    credencial_hash text CHECK (length(credencial_hash) BETWEEN 1 AND 500),
    activo boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, cooperativa_id)
);
CREATE INDEX operador_cooperativa_idx ON operador(cooperativa_id);

-- Un operador no cambia de cooperativa: se da de baja (activo = false) y se crea otro.
CREATE FUNCTION proteger_operador() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    IF (NEW.id, NEW.cooperativa_id, NEW.created_at) IS DISTINCT FROM (OLD.id, OLD.cooperativa_id, OLD.created_at) THEN
        RAISE EXCEPTION 'Identidad y cooperativa de un operador no cambian' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER operador_proteger BEFORE UPDATE ON operador
    FOR EACH ROW EXECUTE FUNCTION proteger_operador();
CREATE TRIGGER operador_sin_borrado BEFORE DELETE OR TRUNCATE ON operador
    FOR EACH STATEMENT EXECUTE FUNCTION rechazar_borrado();

CREATE TABLE tutor (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    nombre_completo text NOT NULL CHECK (length(btrim(nombre_completo)) BETWEEN 1 AND 200),
    -- 10 dígitos para CoDi push (#24).
    telefono text CHECK (telefono ~ '^[0-9]{10}$'),
    -- Indicador de saldo bajo en la PWA; 0 lo desactiva. Mismo tope que una operación.
    umbral_saldo_bajo_centavos bigint NOT NULL DEFAULT 0
        CHECK (umbral_saldo_bajo_centavos BETWEEN 0 AND 1000000),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION proteger_tutor() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    IF (NEW.id, NEW.created_at) IS DISTINCT FROM (OLD.id, OLD.created_at) THEN
        RAISE EXCEPTION 'La identidad de un tutor no cambia' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER tutor_proteger BEFORE UPDATE ON tutor
    FOR EACH ROW EXECUTE FUNCTION proteger_tutor();
CREATE TRIGGER tutor_sin_borrado BEFORE DELETE OR TRUNCATE ON tutor
    FOR EACH STATEMENT EXECUTE FUNCTION rechazar_borrado();

-- Vínculo vigente mientras revocado_en es nulo. Revocar es definitivo; volver a vincular crea
-- otra fila, así el historial conserva quién tuvo acceso y cuándo. Un solo vínculo vigente por par.
CREATE TABLE tutor_estudiante (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tutor_id uuid NOT NULL REFERENCES tutor(id),
    estudiante_id uuid NOT NULL REFERENCES estudiante(id),
    puede_configurar_reglas boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    revocado_en timestamptz,
    CHECK (revocado_en IS NULL OR revocado_en >= created_at)
);
CREATE UNIQUE INDEX tutor_estudiante_vigente ON tutor_estudiante(tutor_id, estudiante_id)
    WHERE revocado_en IS NULL;
CREATE INDEX tutor_estudiante_estudiante_idx ON tutor_estudiante(estudiante_id) WHERE revocado_en IS NULL;

-- Identidad fija; revocado_en solo pasa de nulo a la hora de la BD y no vuelve; un vínculo
-- revocado ya no cambia permisos.
CREATE FUNCTION proteger_tutor_estudiante() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    IF (NEW.id, NEW.tutor_id, NEW.estudiante_id, NEW.created_at)
       IS DISTINCT FROM (OLD.id, OLD.tutor_id, OLD.estudiante_id, OLD.created_at) THEN
        RAISE EXCEPTION 'La identidad de un vínculo tutor↔alumno no cambia' USING ERRCODE = '55000';
    END IF;
    IF OLD.revocado_en IS NOT NULL THEN
        RAISE EXCEPTION 'Un vínculo revocado no cambia' USING ERRCODE = '55000';
    END IF;
    IF NEW.revocado_en IS NOT NULL THEN
        -- Instante real de la revocación, no el inicio de la transacción: now() podría quedar antes
        -- de created_at (vínculo confirmado después de empezar) o ignorar una espera de bloqueo.
        NEW.revocado_en := greatest(clock_timestamp(), OLD.created_at);
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER tutor_estudiante_proteger BEFORE UPDATE ON tutor_estudiante
    FOR EACH ROW EXECUTE FUNCTION proteger_tutor_estudiante();
CREATE TRIGGER tutor_estudiante_sin_borrado BEFORE DELETE OR TRUNCATE ON tutor_estudiante
    FOR EACH STATEMENT EXECUTE FUNCTION rechazar_borrado();

-- Un vínculo nace vigente: la revocación solo llega por UPDATE con la hora de la BD.
CREATE FUNCTION nace_vigente() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    IF NEW.revocado_en IS NOT NULL THEN
        RAISE EXCEPTION 'Un vínculo nuevo no puede nacer revocado' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER tutor_estudiante_nace_vigente BEFORE INSERT ON tutor_estudiante
    FOR EACH ROW EXECUTE FUNCTION nace_vigente();

COMMIT;
