# Restauración local del ledger

Desde la raíz del repositorio, ejecutar `python3 infrastructure/postgres/test_restauracion.py` con las herramientas cliente y servidor de PostgreSQL instaladas y una cuenta de sistema sin privilegios. El ensayo crea un clúster temporal con socket privado, aplica las migraciones del checkout y configura los roles del proyecto. Genera movimientos sintéticos, incluidos cobros concurrentes y un reverso, exporta la base con `pg_dump -Fc` y la restaura en una segunda base del mismo clúster.

La prueba compara todas las filas de cuentas, transacciones y asientos con el origen, comprueba la partida doble y verifica que el rol de aplicación puede leer el saldo y carece del permiso para modificarlo directamente. El tiempo impreso abarca la ejecución de `pg_restore`.

Para cerrar #23 queda medir la recuperación desde una copia fuera del host en el entorno elegido, incluida la recuperación de roles, secretos y versión de aplicación. Registrar la antigüedad del último dato recuperado y el tiempo total hasta que un usuario autorizado pueda operar.
