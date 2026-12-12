"""Ensaya pg_dump y pg_restore sobre datos sintéticos y el rol real de la aplicación."""
import subprocess
import time
import unittest

import test_roles


class Restauracion(unittest.TestCase):
    def test_recuperar_movimientos_y_permisos(self):
        # El fixture crea su propio clúster en un directorio temporal, accesible por socket.
        configuracion = test_roles.Roles
        self.addCleanup(configuracion.doClassCleanups)
        configuracion.setUpClass()
        configuracion('test_movimiento_con_rol_app').test_movimiento_con_rol_app()
        origen = configuracion.env
        destino = dict(origen, PGDATABASE='nutripey_restaurada')
        respaldo = configuracion.path / 'nutripey.dump'
        subprocess.run(['pg_dump', '-Fc', '-f', respaldo], env=origen, check=True)
        subprocess.run(['createdb', 'nutripey_restaurada'], env=origen, check=True)

        inicio = time.monotonic()
        subprocess.run(['pg_restore', '--exit-on-error', '--single-transaction',
                        '--dbname', destino['PGDATABASE'], respaldo], env=destino, check=True)
        segundos = time.monotonic() - inicio

        def filas(entorno, consulta):
            return subprocess.check_output(['psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-c', consulta],
                                           env=dict(entorno, PGUSER='nutripey_app'), text=True)

        for tabla in ('cuenta_ledger', 'transaccion', 'asiento_contable'):
            consulta = f'SELECT row_to_json(t) FROM {tabla} t ORDER BY id'
            original = filas(origen, consulta)
            self.assertTrue(original.strip(), tabla)
            self.assertEqual(filas(destino, consulta), original, tabla)
        desbalances = filas(destino, """SELECT count(*) FROM (
            SELECT transaccion_id FROM asiento_contable GROUP BY transaccion_id
            HAVING sum(CASE WHEN tipo_asiento='DEBITO' THEN monto_centavos ELSE -monto_centavos END) <> 0
        ) AS descuadres""")
        self.assertEqual(desbalances.strip(), '0')
        permiso = filas(destino, "SELECT has_column_privilege(current_user, 'cuenta_ledger', 'saldo_centavos', 'UPDATE')")
        self.assertEqual(permiso.strip(), 'f')
        print(f'pg_restore local: {segundos:.3f} s; archivo sintético: {respaldo.stat().st_size} bytes')


if __name__ == '__main__':
    unittest.main(verbosity=2)
