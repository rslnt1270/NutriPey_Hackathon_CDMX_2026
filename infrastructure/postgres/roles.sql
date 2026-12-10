-- #58: ejecutar como administrador, solo en la BD dedicada de NutriPey.
-- Reaplicar tras cada migración; no contiene ni cambia contraseñas.
BEGIN;
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='nutripey_migracion') THEN
        CREATE ROLE nutripey_migracion LOGIN;
    END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='nutripey_app') THEN
        CREATE ROLE nutripey_app LOGIN;
    END IF;
    IF EXISTS (SELECT FROM pg_auth_members WHERE member IN
        (SELECT oid FROM pg_roles WHERE rolname IN ('nutripey_app','nutripey_migracion'))) THEN
        RAISE EXCEPTION 'Los roles dedicados no deben heredar ni poder asumir otros roles';
    END IF;
    IF EXISTS (SELECT FROM pg_database WHERE datname=current_database()
        AND datdba=(SELECT oid FROM pg_roles WHERE rolname='nutripey_app')) THEN
        RAISE EXCEPTION 'La app no puede ser dueña de la base';
    END IF;
END $$;
ALTER ROLE nutripey_app NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
ALTER ROLE nutripey_migracion NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
REVOKE ALL ON PARAMETER session_replication_role FROM PUBLIC, nutripey_app;
DO $$
BEGIN
    EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC, nutripey_app', current_database());
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO nutripey_app, nutripey_migracion', current_database());
END $$;
ALTER SCHEMA public OWNER TO nutripey_migracion;
REVOKE ALL ON SCHEMA public FROM PUBLIC, nutripey_app;
GRANT USAGE ON SCHEMA public TO nutripey_app;
-- Solo objetos de public en esta base dedicada; nunca REASSIGN OWNED del superusuario.
DO $$
DECLARE obj record;
BEGIN
    FOR obj IN SELECT tablename FROM pg_tables WHERE schemaname='public' LOOP
        EXECUTE format('ALTER TABLE public.%I OWNER TO nutripey_migracion', obj.tablename);
    END LOOP;
    FOR obj IN SELECT p.oid::regprocedure AS firma FROM pg_proc p
        JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prokind='f' LOOP
        EXECUTE format('ALTER FUNCTION %s OWNER TO nutripey_migracion', obj.firma);
        EXECUTE format('ALTER FUNCTION %s SET search_path TO pg_catalog, public, pg_temp', obj.firma);
    END LOOP;
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, nutripey_app;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, nutripey_app;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, nutripey_app;
ALTER DEFAULT PRIVILEGES FOR ROLE nutripey_migracion REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE nutripey_migracion REVOKE ALL ON TABLES FROM PUBLIC, nutripey_app;
ALTER DEFAULT PRIVILEGES FOR ROLE nutripey_migracion REVOKE ALL ON SEQUENCES FROM PUBLIC, nutripey_app;
ALTER DEFAULT PRIVILEGES FOR ROLE nutripey_migracion REVOKE ALL ON FUNCTIONS FROM nutripey_app;
-- Ningún permiso automático para tablas futuras: cada alta requiere revisar los grants.
GRANT SELECT ON public.escuela, public.cooperativa, public.estudiante, public.cuenta_ledger TO nutripey_app;
GRANT INSERT (id, escuela_id, cooperativa_id, estudiante_id, tipo) ON public.cuenta_ledger TO nutripey_app;
DO $$
BEGIN
    IF to_regclass('public.transaccion') IS NOT NULL THEN
        -- Coordinación con #57: único punto privilegiado que escribe el saldo.
        ALTER FUNCTION public.aplicar_asientos() SECURITY DEFINER;
        -- Sin created_at: el tope diario y la ventana de anulación usan el reloj de la BD.
        GRANT SELECT ON public.transaccion, public.asiento_contable TO nutripey_app;
        GRANT INSERT (id, escuela_id, cooperativa_id, estudiante_id, tipo, transaccion_origen_id,
            idempotency_key, monto_centavos) ON public.transaccion TO nutripey_app;
        GRANT INSERT (id, transaccion_id, cooperativa_id, cuenta_ledger_id, tipo_asiento, monto_centavos)
            ON public.asiento_contable TO nutripey_app;
        -- PostgreSQL exige UPDATE en alguna columna para SELECT FOR UPDATE.
        -- cuenta_proteger de #57 prohíbe cambiar id; no se concede UPDATE de saldo.
        GRANT UPDATE (id) ON public.cuenta_ledger TO nutripey_app;
    END IF;
END $$;
-- #45: grants por columna; las columnas de reloj (created_at, updated_at, recibido_en) las fija la BD.
-- ocurrido_en sí lo escribe la app: es el instante de evaluación del rechazo (contrato §1, paso 4).
DO $$
DECLARE g record;
BEGIN
    FOR g IN SELECT * FROM (VALUES
        ('intento_operacion', 'SELECT, INSERT (id, cooperativa_id, operacion, llave, hash_entrada),
            UPDATE (estado, evaluaciones, ultimo_motivo, resultado, transaccion_id)'),
        ('auditoria_rechazo', 'SELECT, INSERT (id, intento_id, cooperativa_id, escuela_id, estudiante_id, motivo,
            reglas, productos, ocurrido_en)'),
        ('conteo_bloqueo', 'SELECT, INSERT (cooperativa_id, fecha_cdmx, alergeno), UPDATE (n)'),
        ('recarga', 'SELECT, INSERT (id, escuela_id, cooperativa_id, estudiante_id, metodo, monto_centavos,
            pey_codi_qr_id, pey_transaction_id, pey_codi_folio, expira_en),
            UPDATE (status, pagada_en, pey_codi_qr_id, pey_transaction_id, pey_codi_folio)'),
        ('acreditacion_recarga', 'SELECT, INSERT (recarga_id, cooperativa_id, transaccion_id, pey_transaction_id)'),
        ('incidencia_pago', 'SELECT, INSERT (id, pey_transaction_id, recarga_id, fuente, motivo, bank_account_id,
            monto_centavos, pagado_en)'),
        ('webhook_evento', 'SELECT, INSERT (webhook_id, tipo, payload), UPDATE (estado, resultado, intentos, procesado_en)'),
        -- #66: actores. cooperativa_id de operador e identidad del vínculo no se actualizan;
        -- revocado_en lo reescribe el trigger con la hora de la BD.
        ('operador', 'SELECT, INSERT (id, cooperativa_id, nombre, rol, credencial_hash),
            UPDATE (nombre, rol, credencial_hash, activo)'),
        ('tutor', 'SELECT, INSERT (id, nombre_completo, telefono, umbral_saldo_bajo_centavos),
            UPDATE (nombre_completo, telefono, umbral_saldo_bajo_centavos)'),
        ('regla_tutor', 'SELECT'),
        -- #10: cobrar lee credencial y producto y escribe detalle_venta. La edición del catálogo (#17)
        -- declara sus permisos cuando exista. Credencial: alta de #14 (INVENTARIO o ACTIVA) y cambio
        -- de status con las transiciones de credencial_proteger; nunca UPDATE de token_hash ni de
        -- estudiante_id (reasignar = BAJA y alta nueva). Las fechas las fija la BD.
        ('credencial', 'SELECT, INSERT (id, estudiante_id, tipo, token_hash, uid_hash, status), UPDATE (status)'),
        ('producto', 'SELECT'),
        ('detalle_venta', 'SELECT, INSERT (id, transaccion_id, cooperativa_id, producto_id, cantidad, precio_unitario_centavos)'),
        ('tutor_estudiante', 'SELECT, INSERT (id, tutor_id, estudiante_id, puede_configurar_reglas),
            UPDATE (puede_configurar_reglas, revocado_en)')
    ) AS t(tabla, permisos) WHERE to_regclass('public.' || tabla) IS NOT NULL LOOP
        EXECUTE format('GRANT %s ON public.%I TO nutripey_app', g.permisos, g.tabla);
    END LOOP;
END $$;
-- Una tabla nueva sin grants declarados aquí detiene el script en vez de fallar en la app.
DO $$
DECLARE faltan text;
BEGIN
    SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO faltan
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
       AND NOT has_table_privilege('nutripey_app', c.oid, 'SELECT');
    IF faltan IS NOT NULL THEN
        RAISE EXCEPTION 'Tablas sin permisos para nutripey_app en roles.sql: %', faltan;
    END IF;
END $$;
COMMIT;
