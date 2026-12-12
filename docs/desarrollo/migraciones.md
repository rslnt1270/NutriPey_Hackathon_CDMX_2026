# Migraciones — primera parte de #6 (#43)

La migración `db/migrations/20261116_0120_base_referencial.sql` crea escuela, cooperativa y estudiante del modelo aprobado. No implementa la PWA, roles ni autenticación. No carga datos de alumnos, cuentas bancarias ni secretos.

Las claves únicas `(id, escuela_id)` permiten que la siguiente migración de cuentas/transacciones use FKs compuestas para exigir que cooperativa y alumno pertenezcan a la misma escuela. Esta migración prepara esas claves; todavía no existe una cuenta de ledger que pueda probarse en producción.

Los límites monetarios son bigint en centavos, positivos y dentro del entero seguro de la aplicación; NULL significa sin tope. No se fija una UDI ni se convierte moneda. `limite_efectivo_mes_centavos` completa el dato requerido por estadoLimiteCuenta. La CLABE se valida solo en formato; su titularidad y estado real se verifican mediante pey. ACTIVE requiere una cuenta receptora configurada, pero una fila SQL no prueba la activación bancaria.

## Ejecución

Se aplica una sola vez y en orden de nombre sobre el esquema de aplicación, con `psql -v ON_ERROR_STOP=1 -f db/migrations/20261116_0120_base_referencial.sql`. BEGIN/COMMIT forman parte del archivo; no envolverlo en una transacción externa. Una segunda aplicación falla, no omite silenciosamente un esquema distinto. Aún no hay runner con registro/checksums de migraciones; se debe registrar manualmente la aplicación y verificar la base de destino. No ejecutar sobre producción desde las pruebas.

No editar esta migración tras fusionarla. Cambios posteriores van en archivos nuevos. La eliminación de la base o un rollback destructivo no son procedimientos de actualización.

## Pruebas

Usar la base local desechable `nutripey_test` de la [guía de desarrollo](./base.md). Con TEST_DATABASE_URL exportada:

```bash
python3 scripts/con_dos_cpu.py node --test --test-concurrency=1 tests/migracion-base.test.mjs
```

La prueba crea y elimina solo un esquema aleatorio propio. Verifica migración real, unicidad, FKs, límites enteros, restricciones de cuenta activa, rollback y fallo intermedio sin borrar tablas existentes. Una tabla desechable dentro de ese esquema demuestra el patrón de FKs compuestas necesario para #44; no se instala como tabla del producto.

#44 añadirá cuentas, transacciones, asientos, inmutabilidad, partida doble diferida y saldo materializado. #45 añadirá persistencia de idempotencia, recargas, eventos y auditoría sin mensajería. Por ello esta parte no satisface aún los criterios de concurrencia 20/5, doble partida, reversos e idempotencia de #6: se exigirán contra PostgreSQL real en el núcleo contable. No cerrar #6 con este PR.

## Cuentas contables (#53, parte de #44)

Después de la base referencial, aplicar una sola vez `db/migrations/20261117_1440_cuentas_ledger.sql` con el mismo procedimiento manual. Ambas migraciones incluyen BEGIN/COMMIT. No editar archivos fusionados ni ejecutar pruebas en producción.

La nueva tabla exige ámbito escolar común, anticipo único por alumno y cuentas generales únicas por cooperativa/tipo. El trigger de alta rechaza un saldo inicial distinto de cero; los CHECK limitan el rango entero seguro y evitan anticipos negativos. No bloquea UPDATE directo de saldo: la actualización contable y su protección pertenecen a las siguientes partes de #44, junto con transacciones, asientos, reversos y partida doble. No habilita APIs ni pagos.

Con PostgreSQL desechable y TEST_DATABASE_URL de la guía, ejecutar:

```bash
python3 scripts/con_dos_cpu.py node --test tests/cuentas-ledger.test.mjs
```

Arrancar también PostgreSQL bajo `scripts/con_dos_cpu.py` para que servidor y pruebas compartan las mismas dos CPU. Los tests crean un esquema aleatorio, aplican las migraciones ordenadas y lo eliminan al finalizar. Comprueban tipos, FKs, unicidad entre cooperativas, límites de saldo y rollback; veinte conexiones compiten por el mismo anticipo y por la misma cuenta BANCO, obteniendo una alta y diecinueve conflictos de unicidad en cada caso. Esto no prueba cobros concurrentes 20/5 ni idempotencia de movimientos; siguen pendientes en #44/#45.

## Transacciones y asientos (entrega 2 de #44)

Aplicar después `db/migrations/20261125_2340_transacciones_asientos.sql`, con el mismo procedimiento manual. Crea `transaccion` y `asiento_contable` con FKs compuestas por cooperativa y escuela, y las invariantes de `docs/02_modelo_de_datos.md`:

- Centavos `bigint` positivos dentro del entero seguro. Unicidad `(cooperativa_id, tipo, idempotency_key)`: la misma llave no repite el efecto financiero y dos cooperativas no colisionan. La vinculación llave↔hash/resultado (`intento_operacion`) sigue en #45.
- Cada tipo mueve un solo par de cuentas (recarga CoDi: BANCO/ANTICIPO; efectivo: CAJA/ANTICIPO; compra: ANTICIPO/INGRESO; reverso: INGRESO/ANTICIPO; reembolso: ANTICIPO/BANCO), y el anticipo debe ser del alumno de la transacción.
- Partida doble diferida al `COMMIT`: débitos = créditos = monto. Una transacción sin asientos, descuadrada o con asientos añadidos después no se confirma.
- El trigger de asiento actualiza `saldo_centavos` en la misma transacción SQL (activos suben con débito; anticipo e ingreso con crédito). El CHECK de anticipo aborta el sobregiro. Cualquier cambio de saldo que no iguale el neto de los asientos de la cuenta se rechaza, aunque venga de otro trigger; la identidad de la cuenta no cambia. Las funciones fijan `search_path` en el esquema destino, `pg_catalog` y `pg_temp` al final, así que una tabla temporal o un esquema homónimo no suplantan a `asiento_contable` ni a `transaccion` (prueba con un rol que no es dueño). La protección no aplica al dueño ni al superusuario, que pueden desactivar triggers (separación de roles en #58).
- `transaccion` y `asiento_contable` solo admiten INSERT (UPDATE, DELETE y TRUNCATE dan 55000). Un `REVERSO` anula una compra completa del mismo alumno y el índice parcial lo hace único.

El llamador (futuro `src/server/ledger/`) abre la transacción, bloquea las cuentas con `SELECT ... FOR UPDATE` en orden ascendente de id, valida bajo el bloqueo e inserta transacción y asientos. `tests/asientos-ledger.test.mjs` reproduce ese patrón (mismo comando de dos CPU que arriba). Cubren concurrencia 20/5, compras y reversos simultáneos sin interbloqueo, la misma llave tres veces (en serie y en paralelo), sobregiro, descuadres y pares invertidos sin residuos (rollback), reverso único, inmutabilidad, un trigger ajeno que intenta inflar saldo, reconstrucción de saldos y el cuadre anticipos = banco + caja − ingresos. No cubren tope diario, reglas del tutor, `detalle_venta` ni la recuperación del resultado original: pertenecen a #10 y #45. La prueba de cuentas desactiva el trigger de protección solo para verificar los límites de columna. #44 y #6 siguen abiertos hasta la entrega 3 y #45.

## Intención, auditoría de rechazos y conteo (entrega 1 de #45)

Aplicar después `db/migrations/20261205_0030_intencion_auditoria.sql`. Implementa el contrato del ledger §1 (registro de intención) y §4 (auditoría), y reglas.md §5 (conteo RF-18):

- `intento_operacion`: `UNIQUE (cooperativa_id, operacion, llave)` y `hash_entrada` SHA-256 (32 bytes). La identidad, la llave y el hash nunca cambian, y la fila no se borra (55000). Solo `CONFIRMADA` lleva `resultado` y `transaccion_id`. `CONFIRMADA` es absorbente: cualquier UPDATE posterior da 55000. Las evaluaciones no retroceden. Una transacción confirma como máximo una intención.
- `auditoria_rechazo`: un hecho por `(intento_id, motivo)`, con FKs compuestas que impiden cruzar cooperativa o escuela. `estudiante_id` es nulo solo en `CREDENCIAL_INVALIDA`. `reglas` solo admite `ALERGENO` y `CATEGORIA`, y únicamente en `PRODUCTO_BLOQUEADO`, que además exige productos. No guarda códigos de alérgeno. Es solo de inserción.
- `conteo_bloqueo`: agregado por cooperativa, día CDMX y código de alérgeno. No tiene alumno, intento ni hora. `n` solo crece y no se borra.

`tests/intencion-auditoria.test.mjs` reproduce el flujo del contrato: alta en transacción propia; bloqueo de intención y después de cuenta; confirmación en la misma transacción del dinero; rechazo en otra transacción con transición condicional y conteo deduplicado. Cubre:

- la misma llave en 10 conexiones simultáneas: un cobro y un mismo resultado;
- la misma llave con otro hash;
- dos cooperativas con la misma llave;
- la supervivencia de la intención al rollback;
- A5 (un rechazo tardío después de confirmar);
- auditoría concurrente deduplicada;
- dos productos con el mismo alérgeno, que cuentan una vez;
- el rollback de la auditoría, que revierte el conteo;
- las restricciones de cada tabla.

No cubre la función `cobrar` ni el 409 y el 503 en TypeScript: pertenecen a #7 y #10. Los permisos de `nutripey_app` sobre estas tablas se agregan a `infrastructure/postgres/roles.sql` después de fusionar #59. Recargas, vínculo de acreditación, incidencias y `webhook_evento` quedan para la entrega 2 de #45.

## Recargas, acreditación, incidencias y webhook (entrega 2 de #45)

Aplicar después `db/migrations/20261205_0130_recargas_webhook.sql`. Implementa las tablas de `acreditarRecarga` (contrato del ledger) y del webhook (skill `pey-codi`):

- `recarga`:
  - El monto va de 1 a 1,000,000 centavos (tope por operación).
  - `pey_codi_qr_id` solo en QR; `pey_transaction_id` y `pey_codi_folio` solo en push. Cada referencia de pey se asigna una sola vez.
  - Identidad, monto y vencimiento son fijos.
  - Transiciones: `PENDIENTE` → `PAGADA`, `EXPIRADA` o `REVISION`, y `EXPIRADA` → `PAGADA` o `REVISION`. `PAGADA` es terminal. `REVISION` espera el proceso manual. La fila no se borra.
- `acreditacion_recarga`: vínculo inmutable, único por recarga, por pago y por transacción. Comprueba que el tipo de transacción corresponda al método y que alumno y monto coincidan. Al hacer COMMIT, `PAGADA` existe si y solo si existe el vínculo: no hay PAGADA sin asientos, y el cron no puede dejar fuera de PAGADA una recarga acreditada.
- `incidencia_pago`: deduplicada por `pey_transaction_id` (por separado para filas del ledger y de eventos malformados, desde #75) e inmutable. Las filas del ledger tienen `recarga_id` nulo en `RECARGA_NO_ENCONTRADA`. Un evento malformado en `REVISION_MANUAL` también deja `recarga_id` nulo. Si falta un identificador de pago válido, la clave única `webhook_id` deduplica las entregas. Antes de aplicar la migración #75, actualizar todos los escritores de incidencias (webhook y conciliador) al escritor compatible de #114. Tras migrar, usar esa versión como mínimo para el rollback de aplicación.
- `webhook_evento`: `webhook_id` es la llave primaria y el evento se inserta en una transacción propia. Si el efecto falla, el evento queda `PENDIENTE` y el reenvío de pey lo procesa de nuevo. `PROCESADO` es absorbente; el payload y la identidad no cambian.

`tests/recargas-webhook.test.mjs` reproduce el patrón de `acreditarRecarga` para CoDi: primero el lock de la recarga, después la consulta del vínculo antes de decidir por estado y al final las cuentas en orden. Cubre:

- el mismo pago en 10 conexiones simultáneas: una sola acreditación;
- A6, con dos pagos distintos en carrera y además P2 repetido y P3;
- monto distinto y `REVISION` sin asientos;
- la recuperación de una recarga `EXPIRADA`;
- la validación del vínculo;
- la deduplicación y el reproceso del webhook.

No cubre la verificación de la firma, la correlación por `codiQrId`, `pagadoEn <= expira_en`, el efectivo con operador ni `LIMITE_EFECTIVO`: pertenecen a #9, #7, #25 y #26. `tutor_id` y `operador_id` se agregarán cuando existan esas tablas (#14). Los permisos de `nutripey_app` se agregan a `roles.sql` después de #59.
