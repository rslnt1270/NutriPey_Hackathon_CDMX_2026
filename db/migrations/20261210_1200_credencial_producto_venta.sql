-- #10: lo mínimo que `cobrar` lee y escribe (docs/02_modelo_de_datos.md y contrato del ledger §3):
-- CREDENCIAL, PRODUCTO y DETALLE_VENTA. La crea Pagos, como #66 y #79; Campus (#14, #17) construye
-- el alta de credenciales, el catálogo SEP y la UI encima, sin volver a crearlas.
-- NTAG 424 (llave SDM y contador) llega con el verificador de src/lib/nfc/: hasta entonces la BD solo
-- admite tokens estáticos, así que ningún cobro puede saltarse una verificación que todavía no existe.
BEGIN;
-- Igual que #44: search_path del esquema destino con pg_temp al final (ver 20261125_2340).
SELECT set_config('search_path', format('%I, pg_catalog, pg_temp', current_schema()), true);

CREATE TABLE credencial (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    estudiante_id uuid REFERENCES estudiante(id),
    tipo text NOT NULL CHECK (tipo IN ('NFC_NTAG21X', 'QR')),
    -- SHA-256 del token; el token crudo no se guarda.
    token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
    status text NOT NULL DEFAULT 'INVENTARIO' CHECK (status IN ('INVENTARIO', 'ACTIVA', 'SUSPENDIDA', 'BAJA')),
    vinculada_en timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((status = 'INVENTARIO') = (estudiante_id IS NULL)),
    CHECK ((estudiante_id IS NULL) = (vinculada_en IS NULL))
);
CREATE INDEX credencial_estudiante_idx ON credencial(estudiante_id);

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
CREATE TRIGGER detalle_venta_inmutable BEFORE UPDATE OR DELETE OR TRUNCATE ON detalle_venta
    FOR EACH STATEMENT EXECUTE FUNCTION rechazar_modificacion();

-- Al confirmar: el detalle solo cuelga de una COMPRA y sus partidas suman exactamente su monto.
CREATE FUNCTION verificar_detalle_venta() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
    t transaccion%ROWTYPE;
    suma numeric;
BEGIN
    SELECT * INTO t FROM transaccion WHERE id = NEW.transaccion_id;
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
