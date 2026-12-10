-- #10: lo mínimo que `cobrar` lee y escribe (docs/02_modelo_de_datos.md y contrato del ledger §3):
-- CREDENCIAL, PRODUCTO y DETALLE_VENTA. La crea Pagos, como #66 y #79; Campus (#14, #17) construye
-- el alta de credenciales, el catálogo SEP y la UI encima, sin volver a crearlas.
-- NTAG 424 (llave SDM y contador) llega con el verificador de src/lib/nfc/: hasta entonces la BD solo
-- admite tokens estáticos, así que ningún cobro puede saltarse una verificación que todavía no existe.
BEGIN;
-- Igual que #44: search_path del esquema destino con pg_temp al final (ver 20261125_2340).
SELECT set_config('search_path', format('%I, pg_catalog, pg_temp', current_schema()), true);

-- Qué es el token (docs/02 §9). El UID del chip es un identificador, no autenticación: se lee sin
-- secreto y un tag "mágico" lo copia, así que nunca se usa como token. En cada pulsera se escribe por
-- NDEF un token aleatorio de 128 bits o más (CSPRNG, base64url) y aquí solo se guarda su hash de 32
-- bytes. Un NTAG21x es un token al portador: quien copie el NDEF cobra con él, y el bloqueo de
-- escritura por PWD/AUTH0 impide reescribir la pulsera, no leerla ni clonarla. Mitigaciones: foto en
-- el POS, tope diario, PIN para montos altos y suspensión inmediata. La autenticación real es NTAG 424
-- DNA (SUN/SDM), que llega con su verificador.
-- Hoy token_hash = sha256(token) (contrato del ledger). Si se adopta HMAC-SHA256 con pepper, también
-- son 32 bytes y el esquema no cambia.
CREATE TABLE credencial (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    estudiante_id uuid REFERENCES estudiante(id),
    tipo text NOT NULL CHECK (tipo IN ('NFC_NTAG21X', 'QR')),
    -- Hash del token; el token crudo no se guarda.
    token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
    -- Opcional, solo inventario y diagnóstico ("¿qué pulsera es esta?"): hash del UID. No es secreto
    -- (el UID es corto y legible por cualquiera) y nunca se usa para cobrar: cobrar busca por token_hash.
    uid_hash bytea CHECK (octet_length(uid_hash) = 32 AND uid_hash <> token_hash),
    status text NOT NULL DEFAULT 'INVENTARIO' CHECK (status IN ('INVENTARIO', 'ACTIVA', 'SUSPENDIDA', 'BAJA')),
    -- Las tres fechas las fija la BD (credencial_nace y credencial_proteger).
    vinculada_en timestamptz,
    revocada_en timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (status <> 'INVENTARIO' OR estudiante_id IS NULL),
    CHECK (status NOT IN ('ACTIVA', 'SUSPENDIDA') OR estudiante_id IS NOT NULL),
    CHECK ((estudiante_id IS NULL) = (vinculada_en IS NULL)),
    CHECK ((status = 'BAJA') = (revocada_en IS NOT NULL))
);
CREATE INDEX credencial_estudiante_idx ON credencial(estudiante_id);
-- Una sola credencial ACTIVA por alumno. Reasignar = BAJA de la vieja y alta de una nueva.
CREATE UNIQUE INDEX credencial_activa_por_alumno ON credencial(estudiante_id) WHERE status = 'ACTIVA';
-- Un chip físico no figura en dos credenciales vivas; tras la BAJA puede reutilizarse con token nuevo.
CREATE UNIQUE INDEX credencial_uid_vivo ON credencial(uid_hash) WHERE uid_hash IS NOT NULL AND status <> 'BAJA';

-- El alta nace en INVENTARIO (sin alumno) o ACTIVA (con alumno). Fechas de la BD.
CREATE FUNCTION credencial_nace() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    IF NEW.status NOT IN ('INVENTARIO', 'ACTIVA') THEN
        RAISE EXCEPTION 'Una credencial nueva nace en INVENTARIO o ACTIVA, no en %', NEW.status USING ERRCODE = '55000';
    END IF;
    NEW.created_at := clock_timestamp();
    NEW.vinculada_en := CASE WHEN NEW.estudiante_id IS NOT NULL THEN NEW.created_at END;
    NEW.revocada_en := NULL;
    RETURN NEW;
END;
$$;
CREATE TRIGGER credencial_nace BEFORE INSERT ON credencial FOR EACH ROW EXECUTE FUNCTION credencial_nace();

-- Ciclo de vida: INVENTARIO→ACTIVA, ACTIVA↔SUSPENDIDA, INVENTARIO/ACTIVA/SUSPENDIDA→BAJA. BAJA es
-- terminal. id, tipo, token_hash, uid_hash y created_at no cambian nunca; estudiante_id solo se fija
-- al vincular (INVENTARIO→ACTIVA) y después no cambia.
CREATE FUNCTION credencial_proteger() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    IF OLD.status = 'BAJA' THEN
        RAISE EXCEPTION 'Una credencial dada de baja no cambia' USING ERRCODE = '55000';
    END IF;
    IF (NEW.id, NEW.tipo, NEW.token_hash, NEW.uid_hash, NEW.created_at)
       IS DISTINCT FROM (OLD.id, OLD.tipo, OLD.token_hash, OLD.uid_hash, OLD.created_at) THEN
        RAISE EXCEPTION 'La identidad de una credencial no cambia; da de baja y crea otra' USING ERRCODE = '55000';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status AND NOT (OLD.status, NEW.status) IN (('INVENTARIO', 'ACTIVA'),
       ('ACTIVA', 'SUSPENDIDA'), ('SUSPENDIDA', 'ACTIVA'), ('INVENTARIO', 'BAJA'), ('ACTIVA', 'BAJA'), ('SUSPENDIDA', 'BAJA')) THEN
        RAISE EXCEPTION 'Transición de credencial no permitida: % → %', OLD.status, NEW.status USING ERRCODE = '55000';
    END IF;
    IF NEW.estudiante_id IS DISTINCT FROM OLD.estudiante_id
       AND NOT (OLD.estudiante_id IS NULL AND OLD.status = 'INVENTARIO' AND NEW.status = 'ACTIVA') THEN
        RAISE EXCEPTION 'El alumno de una credencial vinculada no cambia; da de baja y crea otra' USING ERRCODE = '55000';
    END IF;
    NEW.vinculada_en := CASE WHEN OLD.estudiante_id IS NULL AND NEW.estudiante_id IS NOT NULL
        THEN clock_timestamp() ELSE OLD.vinculada_en END;
    NEW.revocada_en := CASE WHEN NEW.status = 'BAJA' THEN greatest(clock_timestamp(), OLD.created_at) END;
    RETURN NEW;
END;
$$;
CREATE TRIGGER credencial_proteger BEFORE UPDATE ON credencial FOR EACH ROW EXECUTE FUNCTION credencial_proteger();
CREATE TRIGGER credencial_sin_borrado BEFORE DELETE OR TRUNCATE ON credencial
    FOR EACH STATEMENT EXECUTE FUNCTION rechazar_borrado();

CREATE TABLE producto (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    cooperativa_id uuid NOT NULL REFERENCES cooperativa(id),
    nombre text NOT NULL CHECK (length(btrim(nombre)) BETWEEN 1 AND 200),
    -- Sin precio 0 en el MVP (reglas.md §3) y nunca mayor que el tope por operación.
    precio_centavos bigint NOT NULL CHECK (precio_centavos BETWEEN 1 AND 1000000),
    sellos text[] NOT NULL DEFAULT '{}' CHECK (sellos <@ ARRAY['exceso_calorias', 'exceso_azucares',
        'exceso_sodio', 'exceso_grasas_saturadas', 'exceso_grasas_trans']::text[]),
    leyendas text[] NOT NULL DEFAULT '{}' CHECK (leyendas <@ ARRAY['cafeina', 'edulcorantes']::text[]),
    alergenos text[] NOT NULL DEFAULT '{}' CHECK (alergenos <@ ARRAY['gluten', 'lacteos', 'huevo', 'nueces',
        'cacahuate', 'soya', 'pescado']::text[]),
    categoria text NOT NULL CHECK (categoria IN ('BEBIDA', 'COMIDA_CALIENTE', 'FRUTA', 'SNACK')),
    publicable boolean NOT NULL,
    disponible boolean NOT NULL DEFAULT true,
    -- Con sellos o leyendas no es publicable (lineamientos SEP).
    CHECK (NOT publicable OR (sellos = '{}' AND leyendas = '{}')),
    UNIQUE (id, cooperativa_id)
);
CREATE INDEX producto_cooperativa_idx ON producto(cooperativa_id);

-- Partidas de una COMPRA con el precio del momento. Solo INSERT, como transaccion y asiento_contable.
CREATE TABLE detalle_venta (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    transaccion_id uuid NOT NULL,
    cooperativa_id uuid NOT NULL,
    producto_id uuid NOT NULL,
    cantidad integer NOT NULL CHECK (cantidad BETWEEN 1 AND 50),
    precio_unitario_centavos bigint NOT NULL CHECK (precio_unitario_centavos BETWEEN 1 AND 1000000),
    UNIQUE (transaccion_id, producto_id),
    FOREIGN KEY (transaccion_id, cooperativa_id) REFERENCES transaccion(id, cooperativa_id),
    FOREIGN KEY (producto_id, cooperativa_id) REFERENCES producto(id, cooperativa_id)
);
CREATE INDEX detalle_venta_producto_idx ON detalle_venta(producto_id);
CREATE TRIGGER detalle_venta_inmutable BEFORE UPDATE OR DELETE OR TRUNCATE ON detalle_venta
    FOR EACH STATEMENT EXECUTE FUNCTION rechazar_modificacion();

-- Al confirmar: el detalle solo cuelga de una COMPRA y sus partidas suman exactamente su monto.
-- La fila de la transacción se bloquea FOR NO KEY UPDATE para serializar dos confirmaciones que
-- agreguen detalle a la misma COMPRA: la segunda espera y, en READ COMMITTED, la suma siguiente ya ve
-- las partidas de la primera (en REPEATABLE READ falla con 40001). FOR SHARE no basta porque dos
-- lectores lo comparten; FOR NO KEY UPDATE no choca con el FOR KEY SHARE de las FKs, así que no crea
-- interbloqueos. Bloquear exige UPDATE en transaccion, que la app no tiene: SECURITY DEFINER con
-- search_path fijo.
CREATE FUNCTION verificar_detalle_venta() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
    SET search_path FROM CURRENT AS $$
DECLARE
    t transaccion%ROWTYPE;
    suma numeric;
BEGIN
    SELECT * INTO t FROM transaccion WHERE id = NEW.transaccion_id FOR NO KEY UPDATE;
    SELECT sum(cantidad::numeric * precio_unitario_centavos) INTO suma FROM detalle_venta WHERE transaccion_id = t.id;
    IF t.tipo IS DISTINCT FROM 'COMPRA' OR suma IS DISTINCT FROM t.monto_centavos::numeric THEN
        RAISE EXCEPTION 'El detalle de venta no cuadra con la compra %', NEW.transaccion_id USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER detalle_venta_cuadra AFTER INSERT ON detalle_venta
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION verificar_detalle_venta();

COMMIT;
