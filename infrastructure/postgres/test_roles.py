import os
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4
import pathlib
import subprocess
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]

class Roles(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix='nutripey-58-')
        cls.path = pathlib.Path(cls.tmp.name)
        cls.env = dict(os.environ, PGHOST=str(cls.path), PGDATABASE='nutripey_test', PGUSER=os.environ['USER'])
        subprocess.run(['initdb', '-D', str(cls.path / 'db'), '-A', 'trust', '--no-locale'], check=True, stdout=subprocess.DEVNULL)
        subprocess.run(['pg_ctl', '-D', str(cls.path / 'db'), '-l', str(cls.path / 'pg.log'), '-o', f"-k {cls.path} -c listen_addresses=''", '-w', 'start'], check=True, stdout=subprocess.DEVNULL)
        cls.addClassCleanup(cls.cleanup)
        subprocess.run(['createdb', 'nutripey_test'], env=cls.env, check=True)
        for migration in sorted((ROOT / 'db/migrations').glob('*.sql')):
            cls.sql(migration.read_text())
        cls.sql((ROOT / 'infrastructure/postgres/roles.sql').read_text())
        # Optional #57 migration, exported from Git without touching its worktree.
        # Migraciones aún sin fusionar (lista separada por os.pathsep), como dueño.
        for extra in filter(None, os.environ.get('LEDGER_MIGRATION', '').split(os.pathsep)):
            cls.sql(pathlib.Path(extra).read_text(), 'nutripey_migracion')
        cls.sql((ROOT / 'infrastructure/postgres/roles.sql').read_text())
        cls.sql((ROOT / 'infrastructure/postgres/roles.sql').read_text())
        cls.ledger = cls.sql("SELECT to_regclass('public.transaccion') IS NOT NULL").stdout.strip() == 't'

    @classmethod
    def cleanup(cls):
        subprocess.run(['pg_ctl', '-D', str(cls.path / 'db'), '-m', 'fast', '-w', 'stop'], check=True, stdout=subprocess.DEVNULL)
        cls.tmp.cleanup()

    @classmethod
    def sql(cls, sql, role=None, ok=True):
        env = dict(cls.env, PGUSER=role or cls.env['PGUSER'])
        p = subprocess.run(['psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], input=sql, text=True, capture_output=True, env=env)
        if ok and p.returncode:
            raise AssertionError(p.stderr)
        return p

    def test_tabla_sin_grants_detiene_el_script(self):
        self.sql('CREATE TABLE public.sin_grants(id int)', 'nutripey_migracion')
        try:
            p = self.sql((ROOT / 'infrastructure/postgres/roles.sql').read_text(), ok=False)
            self.assertNotEqual(p.returncode, 0)
            self.assertIn('sin_grants', p.stderr)
        finally:
            self.sql('DROP TABLE public.sin_grants', 'nutripey_migracion')

    def test_tablas_45_con_rol_app(self):
        if self.sql("SELECT to_regclass('public.webhook_evento') IS NULL").stdout.strip() == 't':
            self.skipTest('requiere migraciones de #45')
        e, c, a, i = (f'00000000-0000-0000-0000-0000000000{n}' for n in (11, 12, 13, 14))
        self.sql(f"""
          INSERT INTO escuela(id,cct_clave,nombre) VALUES ('{e}','SIMULADA63','Simulada');
          INSERT INTO cooperativa(id,escuela_id,nombre,tipo_titular) VALUES ('{c}','{e}','Simulada','PERSON');
          INSERT INTO estudiante(id,escuela_id,matricula,nombre) VALUES ('{a}','{e}','SIMULADA63','Simulado');""")
        self.sql(f"""
          INSERT INTO intento_operacion(id,cooperativa_id,operacion,llave,hash_entrada)
            VALUES ('{i}','{c}','COBRAR','k63',decode(repeat('ab',32),'hex'));
          BEGIN;
          SELECT id FROM intento_operacion WHERE id='{i}' FOR UPDATE;
          UPDATE intento_operacion SET estado='RECHAZADA', evaluaciones=1, ultimo_motivo='SALDO_INSUFICIENTE' WHERE id='{i}';
          INSERT INTO auditoria_rechazo(intento_id,cooperativa_id,escuela_id,estudiante_id,motivo,ocurrido_en)
            VALUES ('{i}','{c}','{e}','{a}','SALDO_INSUFICIENTE',now());
          INSERT INTO conteo_bloqueo(cooperativa_id,fecha_cdmx,alergeno) VALUES ('{c}',current_date,'soya')
            ON CONFLICT (cooperativa_id,fecha_cdmx,alergeno) DO UPDATE SET n = conteo_bloqueo.n + 1;
          COMMIT;
          INSERT INTO recarga(escuela_id,cooperativa_id,estudiante_id,metodo,monto_centavos,pey_codi_qr_id,expira_en)
            VALUES ('{e}','{c}','{a}','CODI_QR',1,'qr63',now()+interval '10 minutes');
          INSERT INTO incidencia_pago(pey_transaction_id,fuente,motivo) VALUES ('tx63','WEBHOOK','RECARGA_NO_ENCONTRADA');
          INSERT INTO webhook_evento(webhook_id,tipo,payload) VALUES ('msg63','codi.qr.payment_received','{{}}');
          UPDATE webhook_evento SET estado='PROCESADO', resultado='INCIDENCIA', intentos=1, procesado_en=now() WHERE webhook_id='msg63';
          SELECT count(*) FROM acreditacion_recarga;""", 'nutripey_app')
        # Acreditación CoDi completa como app: asientos, vínculo y PAGADA, validados al COMMIT.
        b, n, r, t = (f'00000000-0000-0000-0000-0000000000{n}' for n in (15, 16, 17, 18))
        self.sql(f"""INSERT INTO cuenta_ledger(id,escuela_id,cooperativa_id,estudiante_id,tipo) VALUES
          ('{b}','{e}','{c}',NULL,'BANCO'), ('{n}','{e}','{c}','{a}','ANTICIPO_ALUMNO');""", 'nutripey_app')
        acreditar = f"""
          BEGIN;
          SELECT id FROM recarga WHERE id='{r}' FOR UPDATE;
          SELECT id FROM cuenta_ledger WHERE id IN ('{b}','{n}') ORDER BY id FOR UPDATE;
          INSERT INTO transaccion(id,escuela_id,cooperativa_id,estudiante_id,tipo,idempotency_key,monto_centavos)
            VALUES ('{t}','{e}','{c}','{a}','RECARGA_CODI','tx64',1);
          INSERT INTO asiento_contable(transaccion_id,cooperativa_id,cuenta_ledger_id,tipo_asiento,monto_centavos)
            VALUES ('{t}','{c}','{b}','DEBITO',1), ('{t}','{c}','{n}','CREDITO',1);
          INSERT INTO acreditacion_recarga(recarga_id,cooperativa_id,transaccion_id,pey_transaction_id) VALUES ('{r}','{c}','{t}','tx64');
          UPDATE recarga SET status='PAGADA', pagada_en=now() WHERE id='{r}';
          COMMIT;"""
        self.sql(f"""INSERT INTO recarga(id,escuela_id,cooperativa_id,estudiante_id,metodo,monto_centavos,pey_codi_qr_id,expira_en)
          VALUES ('{r}','{e}','{c}','{a}','CODI_QR',1,'qr64',now()+interval '10 minutes');""" + acreditar, 'nutripey_app')
        self.assertEqual(self.sql(f"SELECT saldo_centavos FROM cuenta_ledger WHERE id='{n}'").stdout.strip(), '1')
        repetida = self.sql('\\set VERBOSITY sqlstate\n' + acreditar, 'nutripey_app', ok=False)
        self.assertIn('23505', repetida.stderr, 'el mismo pago no acredita dos veces')
        self.assertEqual(self.sql(f"SELECT saldo_centavos FROM cuenta_ledger WHERE id='{n}'").stdout.strip(), '1')
        for attack in ["INSERT INTO recarga(created_at) VALUES (now())", "INSERT INTO webhook_evento(recibido_en) VALUES (now())",
                       "INSERT INTO conteo_bloqueo(n) VALUES (100)", "UPDATE intento_operacion SET hash_entrada=NULL",
                       'DELETE FROM webhook_evento', 'TRUNCATE recarga CASCADE']:
            with self.subTest(sql=attack):
                p = self.sql('\\set VERBOSITY sqlstate\n' + attack, 'nutripey_app', ok=False)
                self.assertIn('42501', p.stderr)

    def test_actores_66_con_rol_app(self):
        if self.sql("SELECT to_regclass('public.tutor_estudiante') IS NULL").stdout.strip() == 't':
            self.skipTest('requiere migración de #66')
        e, c, a, o, t, v = (f'00000000-0000-0000-0000-0000000006{n}' for n in (61, 62, 63, 64, 65, 66))
        self.sql(f"""
          INSERT INTO escuela(id,cct_clave,nombre) VALUES ('{e}','SIMULADA66','Simulada');
          INSERT INTO cooperativa(id,escuela_id,nombre,tipo_titular) VALUES ('{c}','{e}','Simulada','PERSON');
          INSERT INTO estudiante(id,escuela_id,matricula,nombre) VALUES ('{a}','{e}','SIMULADA66','Simulado');""")
        self.sql(f"""
          INSERT INTO operador(id,cooperativa_id,nombre,rol) VALUES ('{o}','{c}','Cajero simulado','CAJERO');
          UPDATE operador SET activo=false, rol='ADMIN' WHERE id='{o}';
          INSERT INTO tutor(id,nombre_completo,telefono) VALUES ('{t}','Tutor simulado','5500000000');
          INSERT INTO tutor_estudiante(id,tutor_id,estudiante_id) VALUES ('{v}','{t}','{a}');
          SELECT id FROM tutor_estudiante WHERE id='{v}' FOR UPDATE;
          UPDATE tutor_estudiante SET revocado_en='2000-01-01' WHERE id='{v}';""", 'nutripey_app')
        self.assertEqual(self.sql(f"SELECT revocado_en > '2000-01-02' FROM tutor_estudiante WHERE id='{v}'").stdout.strip(), 't',
                         'revocado_en lo fija la BD, no la app')
        for attack in ["INSERT INTO operador(created_at) VALUES (now())", f"UPDATE operador SET cooperativa_id='{c}'",
                       "INSERT INTO tutor_estudiante(created_at) VALUES (now())", f"UPDATE tutor_estudiante SET tutor_id='{t}'",
                       'DELETE FROM tutor_estudiante', 'TRUNCATE operador CASCADE']:
            with self.subTest(sql=attack):
                p = self.sql('\\set VERBOSITY sqlstate\n' + attack, 'nutripey_app', ok=False)
                self.assertIn('42501', p.stderr)

    def test_regla_tutor_79_solo_lectura_app(self):
        if self.sql("SELECT to_regclass('public.regla_tutor') IS NULL").stdout.strip() == 't':
            self.skipTest('requiere migración de #79')
        e, c, a = (f'00000000-0000-0000-0000-0000000007{n}' for n in (91, 92, 93))
        self.sql(f"""
          INSERT INTO escuela(id,cct_clave,nombre) VALUES ('{e}','SIMULADA79','Simulada');
          INSERT INTO estudiante(id,escuela_id,matricula,nombre) VALUES ('{a}','{e}','SIMULADA79','Simulado');
          INSERT INTO regla_tutor(estudiante_id,tope_diario_centavos) VALUES ('{a}',2500);""")
        self.assertEqual(self.sql(f"SELECT tope_diario_centavos FROM regla_tutor WHERE estudiante_id='{a}'", 'nutripey_app').stdout.strip(), '2500')
        for attack in [f"INSERT INTO regla_tutor(estudiante_id,tope_diario_centavos) VALUES ('{a}',1)",
                       f"UPDATE regla_tutor SET tope_diario_centavos=NULL WHERE estudiante_id='{a}'",
                       'DELETE FROM regla_tutor', 'TRUNCATE regla_tutor']:
            with self.subTest(sql=attack):
                p = self.sql('\\set VERBOSITY sqlstate\n' + attack, 'nutripey_app', ok=False)
                self.assertIn('42501', p.stderr)
        self.assertEqual(self.sql(f"SELECT tope_diario_centavos FROM regla_tutor WHERE estudiante_id='{a}'").stdout.strip(), '2500')

    def test_venta_10_con_rol_app(self):
        # Nombre tras test_movimiento: este deja cuentas ANTICIPO que aquella cuenta por tipo.
        if self.sql("SELECT to_regclass('public.credencial') IS NULL").stdout.strip() == 't':
            self.skipTest('requiere migración de #10')
        e, c, a, p, b, n, t, k, r, z = (f'00000000-0000-0000-0000-0000000010{n}' for n in range(11, 21))
        h = lambda x: f"decode(repeat('{x}',32),'hex')"
        self.sql(f"""
          INSERT INTO escuela(id,cct_clave,nombre) VALUES ('{e}','SIMULADA10','Simulada');
          INSERT INTO cooperativa(id,escuela_id,nombre,tipo_titular) VALUES ('{c}','{e}','Simulada','PERSON');
          INSERT INTO estudiante(id,escuela_id,matricula,nombre) VALUES ('{a}','{e}','SIMULADA10','Simulado');
          INSERT INTO producto(id,cooperativa_id,nombre,precio_centavos,categoria,publicable) VALUES ('{p}','{c}','Agua',1,'BEBIDA',true);""")
        # Alta por columnas (#14), cambio de status y compra con detalle: el bloqueo del trigger corre como dueño.
        self.sql(f"""
          INSERT INTO credencial(id,estudiante_id,tipo,token_hash,uid_hash,status) VALUES ('{k}','{a}','NFC_NTAG21X',{h('a1')},{h('b1')},'ACTIVA');
          INSERT INTO credencial(tipo,token_hash) VALUES ('NFC_NTAG21X',{h('a2')});
          UPDATE credencial SET status='SUSPENDIDA' WHERE id='{k}';
          UPDATE credencial SET status='ACTIVA' WHERE id='{k}';
          UPDATE credencial SET status='BAJA' WHERE status='INVENTARIO';
          INSERT INTO cuenta_ledger(id,escuela_id,cooperativa_id,estudiante_id,tipo) VALUES
            ('{b}','{e}','{c}','{a}','ANTICIPO_ALUMNO'), ('{n}','{e}','{c}',NULL,'INGRESO_VENTAS');""", 'nutripey_app')
        self.sql(f"""
          INSERT INTO cuenta_ledger(id,escuela_id,cooperativa_id,tipo) VALUES ('{z}','{e}','{c}','BANCO');
          BEGIN;
          SELECT id FROM cuenta_ledger WHERE id IN ('{z}','{b}') ORDER BY id FOR UPDATE;
          INSERT INTO transaccion(id,escuela_id,cooperativa_id,estudiante_id,tipo,idempotency_key,monto_centavos)
            VALUES ('{r}','{e}','{c}','{a}','RECARGA_CODI','rec10',1);
          INSERT INTO asiento_contable(transaccion_id,cooperativa_id,cuenta_ledger_id,tipo_asiento,monto_centavos)
            VALUES ('{r}','{c}','{z}','DEBITO',1), ('{r}','{c}','{b}','CREDITO',1);
          COMMIT;""", 'nutripey_app')
        self.sql(f"""
          BEGIN;
          SELECT id FROM cuenta_ledger WHERE id IN ('{b}','{n}') ORDER BY id FOR UPDATE;
          INSERT INTO transaccion(id,escuela_id,cooperativa_id,estudiante_id,tipo,idempotency_key,monto_centavos)
            VALUES ('{t}','{e}','{c}','{a}','COMPRA','compra10',1);
          INSERT INTO asiento_contable(transaccion_id,cooperativa_id,cuenta_ledger_id,tipo_asiento,monto_centavos)
            VALUES ('{t}','{c}','{b}','DEBITO',1), ('{t}','{c}','{n}','CREDITO',1);
          INSERT INTO detalle_venta(transaccion_id,cooperativa_id,producto_id,cantidad,precio_unitario_centavos) VALUES ('{t}','{c}','{p}',1,1);
          COMMIT;""", 'nutripey_app')
        self.assertEqual(self.sql(f"SELECT count(*) FROM detalle_venta WHERE transaccion_id='{t}'").stdout.strip(), '1')
        self.assertEqual(self.sql("SELECT count(*) FROM credencial WHERE status='BAJA' AND revocada_en IS NOT NULL").stdout.strip(), '1')
        p_inv = self.sql(f"\\set VERBOSITY sqlstate\nUPDATE credencial SET status='INVENTARIO' WHERE id='{k}'", 'nutripey_app', ok=False)
        self.assertIn('55000', p_inv.stderr, 'el trigger rechaza transiciones inválidas también para la app')
        for attack in [f"UPDATE producto SET precio_centavos=2 WHERE id='{p}'", f"UPDATE credencial SET token_hash={h('cc')} WHERE id='{k}'",
                       f"UPDATE credencial SET estudiante_id='{a}' WHERE id='{k}'", f"UPDATE credencial SET revocada_en=now() WHERE id='{k}'",
                       f"INSERT INTO credencial(tipo,token_hash,vinculada_en) VALUES ('QR',{h('dd')},now())",
                       "INSERT INTO producto(cooperativa_id) VALUES (NULL)", 'DELETE FROM credencial', 'TRUNCATE credencial CASCADE',
                       'UPDATE detalle_venta SET cantidad=2', 'DELETE FROM detalle_venta']:
            with self.subTest(sql=attack):
                p_ = self.sql('\\set VERBOSITY sqlstate\n' + attack, 'nutripey_app', ok=False)
                self.assertIn('42501', p_.stderr)

    def test_movimiento_con_rol_app(self):
        if not self.ledger:
            self.skipTest('requiere migración #57 para movimientos')
        self.sql("""
          INSERT INTO escuela(id,cct_clave,nombre) VALUES ('00000000-0000-0000-0000-000000000001','SIMULADA58','Simulada');
          INSERT INTO cooperativa(id,escuela_id,nombre,tipo_titular) VALUES ('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000001','Simulada','PERSON');
          INSERT INTO estudiante(id,escuela_id,matricula,nombre) VALUES ('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000001','SIMULADA','Simulado');
        """)
        self.sql("""
          INSERT INTO cuenta_ledger(id,escuela_id,cooperativa_id,estudiante_id,tipo) VALUES
          ('00000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002',NULL,'BANCO'),
          ('00000000-0000-0000-0000-000000000005','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000003','ANTICIPO_ALUMNO');
          BEGIN;
          SELECT id FROM cuenta_ledger ORDER BY id FOR UPDATE;
          INSERT INTO transaccion(id,escuela_id,cooperativa_id,estudiante_id,tipo,idempotency_key,monto_centavos) VALUES
          ('00000000-0000-0000-0000-000000000006','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000003','RECARGA_CODI','simulada58',5);
          INSERT INTO asiento_contable(transaccion_id,cooperativa_id,cuenta_ledger_id,tipo_asiento,monto_centavos) VALUES
          ('00000000-0000-0000-0000-000000000006','00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000004','DEBITO',5),
          ('00000000-0000-0000-0000-000000000006','00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000005','CREDITO',5);
          COMMIT;
        """, 'nutripey_app')
        self.assertEqual(self.sql('SELECT sum(saldo_centavos) FROM cuenta_ledger', 'nutripey_app').stdout.strip(), '10')

        self.sql("INSERT INTO cuenta_ledger(id,escuela_id,cooperativa_id,tipo) VALUES ('00000000-0000-0000-0000-000000000007','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002','INGRESO_VENTAS')", 'nutripey_app')
        def movement(key, tipo='COMPRA', origin=None):
            tid = str(uuid4())
            debit, credit = ('5', '7') if tipo == 'COMPRA' else ('4', '5')
            if tipo == 'REVERSO':
                debit, credit = '7', '5'
            ref = f"'{origin}'" if origin else 'NULL'
            return self.sql(f"""\\set VERBOSITY sqlstate
              BEGIN;
              SELECT id FROM cuenta_ledger ORDER BY id FOR UPDATE;
              INSERT INTO transaccion(id,escuela_id,cooperativa_id,estudiante_id,tipo,idempotency_key,monto_centavos,transaccion_origen_id)
              VALUES ('{tid}','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000003','{tipo}','{key}',1,{ref});
              INSERT INTO asiento_contable(transaccion_id,cooperativa_id,cuenta_ledger_id,tipo_asiento,monto_centavos) VALUES
              ('{tid}','00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-00000000000{debit}','DEBITO',1),
              ('{tid}','00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-00000000000{credit}','CREDITO',1);
              COMMIT;
            """, 'nutripey_app', ok=False)
        with ThreadPoolExecutor(max_workers=20) as pool:
            results = list(pool.map(lambda i: movement(str(i)), range(20)))
        self.assertEqual(sum(p.returncode == 0 for p in results), 5)
        self.assertTrue(all('23514' in p.stderr for p in results if p.returncode))
        self.assertEqual(movement('repetida', 'RECARGA_CODI').returncode, 0)
        for _ in range(2):
            self.assertIn('23505', movement('repetida', 'RECARGA_CODI').stderr)
        self.assertEqual(self.sql("SELECT saldo_centavos FROM cuenta_ledger WHERE tipo='ANTICIPO_ALUMNO'", 'nutripey_app').stdout.strip(), '1')
        self.assertEqual(self.sql("SELECT count(*) FROM transaccion WHERE idempotency_key='repetida'", 'nutripey_app').stdout.strip(), '1')
        self.assertEqual(self.sql("SELECT count(*) FROM (SELECT t.id FROM transaccion t JOIN asiento_contable a ON a.transaccion_id=t.id GROUP BY t.id HAVING sum(CASE WHEN tipo_asiento='DEBITO' THEN a.monto_centavos ELSE -a.monto_centavos END)<>0) mal", 'nutripey_app').stdout.strip(), '0')

        origin = self.sql("SELECT id FROM transaccion WHERE tipo='COMPRA' LIMIT 1").stdout.strip()
        self.assertEqual(movement('reverso', 'REVERSO', origin).returncode, 0)
        self.assertIn('23505', movement('reverso2', 'REVERSO', origin).stderr)
        self.assertEqual(self.sql("SELECT saldo_centavos FROM cuenta_ledger WHERE tipo='ANTICIPO_ALUMNO'").stdout.strip(), '2')
        self.assertEqual(self.sql("SELECT count(*) FROM cuenta_ledger c WHERE saldo_centavos <> (SELECT coalesce(sum(CASE WHEN (c.tipo IN ('BANCO','CAJA_EFECTIVO'))=(a.tipo_asiento='DEBITO') THEN monto_centavos ELSE -monto_centavos END),0) FROM asiento_contable a WHERE a.cuenta_ledger_id=c.id)").stdout.strip(), '0')
        p = self.sql("\\set VERBOSITY sqlstate\nUPDATE cuenta_ledger SET id=gen_random_uuid()", 'nutripey_app', ok=False)
        self.assertIn('55000', p.stderr)

    def test_roles_y_propiedad(self):
        self.assertEqual(self.sql("SELECT rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb FROM pg_roles WHERE rolname='nutripey_app'").stdout.strip(), 'f')
        self.assertEqual(self.sql("SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tableowner <> 'nutripey_migracion'").stdout.strip(), '0')
        self.sql('CREATE TABLE public.prueba_futura(id int)', 'nutripey_migracion')
        self.assertNotEqual(self.sql('SELECT * FROM public.prueba_futura', 'nutripey_app', ok=False).returncode, 0)
        self.sql('DROP TABLE public.prueba_futura', 'nutripey_migracion')

    def test_privilegios_por_defecto_revocados(self):
        self.sql('ALTER DEFAULT PRIVILEGES GRANT ALL ON TABLES TO nutripey_app', 'nutripey_migracion')
        self.sql((ROOT / 'infrastructure/postgres/roles.sql').read_text())
        self.sql('CREATE TABLE public.prueba_defecto(id int)', 'nutripey_migracion')
        try:
            self.assertNotEqual(self.sql('SELECT * FROM public.prueba_defecto', 'nutripey_app', ok=False).returncode, 0)
        finally:
            self.sql('DROP TABLE public.prueba_defecto', 'nutripey_migracion')

    def test_ataques_rechazados(self):
        attacks = ["SET session_replication_role=replica", 'ALTER TABLE cuenta_ledger DISABLE TRIGGER ALL',
                   'TRUNCATE cuenta_ledger CASCADE', 'UPDATE cuenta_ledger SET saldo_centavos=1',
                   'DELETE FROM cuenta_ledger', 'CREATE TABLE public.intrusa(id int)',
                   'CREATE TEMP TABLE cuenta_ledger(id int)', 'SET ROLE nutripey_migracion',
                   'ALTER FUNCTION exigir_saldo_inicial_cero() SECURITY DEFINER']
        if self.ledger:
            attacks += ['UPDATE asiento_contable SET monto_centavos=1', 'DELETE FROM asiento_contable',
                        'TRUNCATE asiento_contable', 'UPDATE transaccion SET monto_centavos=1',
                        'DELETE FROM transaccion', 'ALTER TABLE asiento_contable DISABLE TRIGGER ALL',
                        'INSERT INTO transaccion(created_at) VALUES (now())',
                        'INSERT INTO asiento_contable(created_at) VALUES (now())']
        for attack in attacks:
            with self.subTest(sql=attack):
                p = self.sql('\\set VERBOSITY sqlstate\n' + attack, 'nutripey_app', ok=False)
                self.assertNotEqual(p.returncode, 0, attack)
                self.assertIn('42501', p.stderr)

if __name__ == '__main__':
    unittest.main(verbosity=2)
