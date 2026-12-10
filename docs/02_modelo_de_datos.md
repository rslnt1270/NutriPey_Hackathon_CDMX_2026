# Modelo de Datos y Diagrama Entidad-Relación (ERD) — NutriPey

**Versión:** 1.1  
**Arquitectura de Datos:** PostgreSQL con ledger de doble partida.  
**Cambios respecto a 1.0:** ver [Auditoría y Decisiones](./05_auditoria_y_decisiones.md#a3-modelo-de-datos).

Convenciones: los montos son enteros en centavos (`bigint`), las fechas son `timestamptz` en UTC y los identificadores propios son UUID.

---

Decisión del 16 noviembre: sin mensajería externa, así que no hay outbox. El [contrato del ledger](./contratos/ledger.md) agrega `INTENTO_OPERACION` (registro de idempotencia) y `AUDITORIA_RECHAZO` (rechazos que el tutor ve en el historial), que se crearán por migración en #6. Ver [spec](./08_spec_entrega_diciembre.md).

## 1. Diagrama Entidad-Relación

```mermaid
erDiagram
    ESCUELA ||--o{ COOPERATIVA : opera
    ESCUELA ||--o{ ESTUDIANTE : matricula
    COOPERATIVA ||--o{ OPERADOR : emplea
    COOPERATIVA ||--o{ PRODUCTO : cataloga
    COOPERATIVA ||--o{ CUENTA_LEDGER : agrupa
    TUTOR ||--o{ TUTOR_ESTUDIANTE : participa
    ESTUDIANTE ||--o{ TUTOR_ESTUDIANTE : participa
    TUTOR ||--o{ CONSENTIMIENTO : otorga
    ESTUDIANTE ||--o{ CONSENTIMIENTO : ampara
    ESTUDIANTE ||--o{ CREDENCIAL : porta
    ESTUDIANTE ||--o| REGLA_TUTOR : tiene
    ESTUDIANTE ||--|| CUENTA_LEDGER : anticipo
    TUTOR ||--o{ RECARGA : inicia
    ESTUDIANTE ||--o{ RECARGA : recibe
    RECARGA ||--o| TRANSACCION : acredita
    OPERADOR ||--o{ TRANSACCION : ejecuta
    TRANSACCION ||--o{ ASIENTO_CONTABLE : registra
    CUENTA_LEDGER ||--o{ ASIENTO_CONTABLE : afecta
    TRANSACCION ||--o{ DETALLE_VENTA : genera
    PRODUCTO ||--o{ DETALLE_VENTA : incluye
    ESTUDIANTE ||--o{ AUDITORIA_RECHAZO : registra

    ESCUELA {
        uuid id PK
        string cct_clave UK "Clave de Centro de Trabajo SEP"
        string nombre
        string alcaldia
        timestamptz created_at
    }

    COOPERATIVA {
        uuid id PK
        uuid escuela_id FK
        string nombre
        string titular_nombre "Titular de la cuenta receptora"
        string tipo_titular "PERSON | BUSINESS"
        string clabe "Cuenta receptora con CoDi"
        string pey_bank_account_id UK "ULID de POST /bank-account"
        string codi_status "PENDING | PROCESSING | ACTIVE | ERROR"
        bigint limite_abonos_mes_centavos "Nulo si la cuenta no tiene tope"
        bigint limite_efectivo_mes_centavos "Nulo si no hay tope; RN-02, #26"
        boolean activa
    }

    OPERADOR {
        uuid id PK
        uuid cooperativa_id FK
        string nombre
        string rol "CAJERO | ADMIN"
        string credencial_hash
        boolean activo
    }

    TUTOR {
        uuid id PK
        string nombre_completo
        string telefono "10 digitos para CoDi push"
        bigint umbral_saldo_bajo_centavos "Indicador en la PWA; 0 lo desactiva"
        timestamptz created_at
    }

    TUTOR_ESTUDIANTE {
        uuid id PK
        uuid tutor_id FK
        uuid estudiante_id FK
        boolean puede_configurar_reglas
        timestamptz created_at
        timestamptz revocado_en "Nulo = vigente; lo fija la BD"
    }

    ESTUDIANTE {
        uuid id PK
        uuid escuela_id FK
        string matricula "Unica por escuela"
        string nombre
        string grado_grupo
        string foto_url "Opcional, requiere consentimiento"
        string pin_hash "Segundo factor del fallback"
        boolean activo
    }

    CONSENTIMIENTO {
        uuid id PK
        uuid tutor_id FK
        uuid estudiante_id FK
        string tipo "AVISO_PRIVACIDAD | DATOS_SALUD | FOTO"
        string version_aviso
        timestamptz otorgado_en
        timestamptz revocado_en
    }

    CREDENCIAL {
        uuid id PK
        uuid estudiante_id FK "Nulo mientras esta en inventario"
        string tipo "NFC_NTAG21X | NFC_NTAG424 | QR"
        string token_hash UK "SHA-256 del token; el token no se guarda"
        bytea llave_sdm_cifrada "Solo NTAG 424 DNA"
        int contador_sdm "Ultimo contador aceptado"
        string status "INVENTARIO | ACTIVA | SUSPENDIDA | BAJA"
        timestamptz vinculada_en
    }

    PRODUCTO {
        uuid id PK
        uuid cooperativa_id FK
        string nombre
        bigint precio_centavos
        text_arr sellos "exceso_calorias, exceso_azucares, exceso_sodio, exceso_grasas_saturadas, exceso_grasas_trans"
        text_arr leyendas "cafeina, edulcorantes"
        text_arr alergenos "gluten, lacteos, huevo, nueces, cacahuate, soya, pescado"
        string categoria "BEBIDA | COMIDA_CALIENTE | FRUTA | SNACK"
        boolean publicable "Falso si tiene sellos o leyendas"
        boolean disponible
    }

    REGLA_TUTOR {
        uuid estudiante_id PK, FK
        bytea alergenos_prohibidos_cifrado "Dato sensible"
        text_arr categorias_bloqueadas
        bigint tope_diario_centavos
        timestamptz updated_at
    }

    CUENTA_LEDGER {
        uuid id PK
        uuid escuela_id FK "Ámbito compartido de cooperativa y alumno"
        uuid cooperativa_id FK
        string tipo "BANCO | CAJA_EFECTIVO | ANTICIPO_ALUMNO | INGRESO_VENTAS"
        uuid estudiante_id FK "Solo para ANTICIPO_ALUMNO"
        bigint saldo_centavos "Materializado; anticipo no negativo"
        timestamptz created_at
    }

    TRANSACCION {
        uuid id PK
        uuid cooperativa_id FK
        string tipo "RECARGA_CODI | RECARGA_EFECTIVO | COMPRA | REVERSO | REEMBOLSO"
        uuid estudiante_id FK
        uuid operador_id FK "Nulo en recarga CoDi"
        uuid credencial_id FK "Solo en compras"
        uuid transaccion_origen_id FK "Solo en reversos"
        string idempotency_key UK
        bigint monto_centavos
        timestamptz created_at
    }

    ASIENTO_CONTABLE {
        uuid id PK
        uuid transaccion_id FK
        uuid cuenta_ledger_id FK
        string tipo_asiento "DEBITO | CREDITO"
        bigint monto_centavos "Siempre positivo"
        timestamptz created_at
    }

    DETALLE_VENTA {
        uuid id PK
        uuid transaccion_id FK
        uuid producto_id FK
        int cantidad
        bigint precio_unitario_centavos "Precio al momento de la venta"
    }

    RECARGA {
        uuid id PK
        uuid tutor_id FK
        uuid estudiante_id FK
        uuid cooperativa_id FK
        string metodo "CODI_QR | CODI_PN | EFECTIVO"
        bigint monto_centavos
        string pey_codi_qr_id UK "id devuelto por POST /codi/qr"
        string pey_transaction_id UK "ULID del pago"
        string pey_codi_folio "Folio Banxico, solo push"
        string status "PENDIENTE | PAGADA | EXPIRADA | REVISION"
        timestamptz expira_en
        timestamptz pagada_en
    }

    WEBHOOK_EVENTO {
        string webhook_id PK "Cabecera webhook-id"
        string tipo "codi.qr.payment_received, codi.pn.payment_received"
        jsonb payload
        string resultado "ACREDITADO | DUPLICADO | SIN_RECARGA | ERROR"
        timestamptz recibido_en
    }

    AUDITORIA_RECHAZO {
        uuid id PK
        uuid intento_id FK "UNIQUE con motivo"
        uuid estudiante_id FK "Nulo en CREDENCIAL_INVALIDA"
        string motivo
        string_arr reglas "ALERGENO y/o CATEGORIA; vacio para otros motivos"
        uuid_arr productos "A retirar; sin codigos de alergeno"
        timestamptz ocurrido_en
    }

    AUDIT_LOG {
        bigint id PK
        string actor_tipo "TUTOR | OPERADOR | SISTEMA"
        uuid actor_id
        string accion
        jsonb detalle
        timestamptz created_at
    }
```

**`REGLA_TUTOR` por partes.** #79 crea la tabla solo con `estudiante_id` y `tope_diario_centavos`; Campus agrega `alergenos_prohibidos_cifrado`, `categorias_bloqueadas` y `updated_at` en su propia migración. Significado del tope:

- Sin fila para el alumno, o `tope_diario_centavos IS NULL`: sin tope diario.
- `0`: bloquea toda compra.
- Un valor positivo: máximo de centavos que el alumno puede gastar en el día.

`nutripey_app` tiene `SELECT` sobre la tabla completa y ningún permiso de escritura. Cuando llegue `alergenos_prohibidos_cifrado`, revisar ese `SELECT` de tabla completa, porque la app podría leer el dato sensible sin un permiso nuevo.

---

## 2. Contabilidad

NutriPey no custodia dinero. El ledger describe, para cada cooperativa, cuánto dinero recibió y cuánto de ese dinero todavía le debe en producto a cada alumno.

| Cuenta | Naturaleza | Significado |
| :--- | :--- | :--- |
| `BANCO` | Activo | Dinero recibido por CoDi en la cuenta de la cooperativa. |
| `CAJA_EFECTIVO` | Activo | Recargas recibidas en efectivo. |
| `ANTICIPO_ALUMNO` | Pasivo | Consumo prepagado que la cooperativa debe al alumno. |
| `INGRESO_VENTAS` | Ingreso | Ventas ya entregadas. |

| Operación | Débito | Crédito |
| :--- | :--- | :--- |
| Recarga CoDi de $100 | `BANCO` | `ANTICIPO_ALUMNO` |
| Recarga en efectivo de $50 | `CAJA_EFECTIVO` | `ANTICIPO_ALUMNO` |
| Compra de $35 | `ANTICIPO_ALUMNO` | `INGRESO_VENTAS` |
| Anulación de la compra | `INGRESO_VENTAS` | `ANTICIPO_ALUMNO` |
| Reembolso de $20 al tutor | `ANTICIPO_ALUMNO` | `BANCO` |

**Invariantes**

1. En cada transacción, la suma de débitos es igual a la suma de créditos. Se verifica con un trigger diferido al confirmar.
2. `saldo_centavos` de cada cuenta es igual al neto de sus asientos. Se actualiza en la misma transacción que los inserta.
3. `CHECK (saldo_centavos >= 0)` en las cuentas `ANTICIPO_ALUMNO`. La base de datos impide el sobregiro aunque falle el código.
4. `ASIENTO_CONTABLE` y `TRANSACCION` solo admiten `INSERT`. Los errores se corrigen con un `REVERSO`.
5. Por cooperativa, la suma de anticipos es igual a `BANCO` más `CAJA_EFECTIVO` menos `INGRESO_VENTAS`. El conciliador diario lo comprueba y compara `BANCO` contra las transacciones que reporta pey.

---

## 3. Transacción de cobro

Toda la validación ocurre dentro de la transacción y bajo el bloqueo de la cuenta. Validar antes de abrirla permitiría que dos taps simultáneos pasaran ambos.

```sql
BEGIN;

-- 1. Idempotencia: si la llave ya existe, se devuelve el resultado original.
INSERT INTO transaccion (id, idempotency_key, tipo, cooperativa_id, estudiante_id,
                         operador_id, credencial_id, monto_centavos)
VALUES ($1, $2, 'COMPRA', $3, $4, $5, $6, $7)
ON CONFLICT (cooperativa_id, tipo, idempotency_key) DO NOTHING;

-- 2. Bloqueo de las cuentas en orden ascendente de id. Serializa los cobros concurrentes.
SELECT id, saldo_centavos FROM cuenta_ledger WHERE id IN ($anticipo, $ingreso) ORDER BY id FOR UPDATE;

-- 3. Con el bloqueo tomado: reglas del tutor y tope diario
--    (suma de compras menos reversos del dia en America/Mexico_City).

-- 4. Movimiento. El trigger de asientos actualiza saldo_centavos (un UPDATE directo
--    se rechaza) y el CHECK aborta la transaccion si no alcanza el saldo.
INSERT INTO asiento_contable (transaccion_id, cuenta_ledger_id, tipo_asiento, monto_centavos)
VALUES ($1, $anticipo, 'DEBITO', $7), ($1, $ingreso, 'CREDITO', $7);

-- 5. Detalle de venta en la misma transaccion.
INSERT INTO detalle_venta (...) VALUES (...);

COMMIT;
```

Los rechazos de negocio (alérgeno, tope, saldo) no crean una `TRANSACCION`. Se registran en `AUDITORIA_RECHAZO`, en otra transacción (contrato del ledger §4).

---

## 4. Índices

```sql
CREATE UNIQUE INDEX idx_credencial_token   ON credencial (token_hash);
CREATE UNIQUE INDEX idx_estudiante_matric  ON estudiante (escuela_id, matricula);
CREATE UNIQUE INDEX idx_cuenta_anticipo    ON cuenta_ledger (estudiante_id) WHERE tipo = 'ANTICIPO_ALUMNO';
CREATE INDEX idx_recarga_pendiente         ON recarga (status, expira_en) WHERE status = 'PENDIENTE';
CREATE INDEX idx_tx_estudiante_dia         ON transaccion (estudiante_id, created_at DESC);
CREATE INDEX idx_asiento_cuenta            ON asiento_contable (cuenta_ledger_id, created_at DESC);
CREATE INDEX idx_rechazo_estudiante        ON auditoria_rechazo (estudiante_id, ocurrido_en DESC);
```

El cobro resuelve credencial, alumno, reglas y cuenta con cuatro lecturas por llave. No suma asientos.

## 5. Implementación incremental de cuentas (#53)

La migración `20261117_1440_cuentas_ledger.sql` crea solamente `CUENTA_LEDGER`, sobre la base referencial de #43. Sus FKs compuestas `(cooperativa_id, escuela_id)` y `(estudiante_id, escuela_id)` exigen la misma escuela. Solo ANTICIPO_ALUMNO admite y exige estudiante; existe un anticipo por alumno y una cuenta general por cooperativa/tipo, incluso si varias cooperativas comparten escuela.

Toda cuenta nace con saldo cero. Los saldos usan bigint dentro de ±9,007,199,254,740,991 centavos y el anticipo no admite negativos; las cuentas generales pueden tener saldo negativo. Estos límites no sustituyen el tope por operación del contrato.

Todavía no hay asientos, transacciones, reconstrucción ni protección frente a UPDATE directo del saldo: #44 debe añadirlos antes de consumir estas tablas para pagos. La concurrencia probada aquí es de altas de cuentas, no de cobros ni de idempotencia financiera. #44 y #6 permanecen abiertos.

## 6. Intención y auditoría (#45, entrega 1)

`20261205_0030_intencion_auditoria.sql` crea `INTENTO_OPERACION`, `AUDITORIA_RECHAZO` y `CONTEO_BLOQUEO` según el contrato del ledger (§1 y §4). La auditoría incluye `cooperativa_id` y `escuela_id` para las FKs compuestas. El índice de historial es `(estudiante_id, ocurrido_en DESC)`. `RECARGA`, `ACREDITACION_RECARGA`, `INCIDENCIA_PAGO` y `WEBHOOK_EVENTO` llegan en la entrega 2 (`20261205_0130_recargas_webhook.sql`); `WEBHOOK_EVENTO` añade `estado`, `intentos` y `procesado_en` para reprocesar sin perder pagos.

## 7. Actores (#66)

`20261206_1930_actores.sql` crea `OPERADOR`, `TUTOR` y `TUTOR_ESTUDIANTE`. Las crea el carril Pagos porque `saldo`, `historial` y la recarga en efectivo autorizan contra ellas; #14 construye el alta, la sesión y la UI encima, sin volver a crearlas.

- `OPERADOR` no cambia de cooperativa ni se borra: la baja es `activo = false`. `credencial_hash` es nulo hasta que #14 defina el método de sesión.
- `TUTOR_ESTUDIANTE` tiene `id` propio en lugar de la llave compuesta del diagrama original. Un índice único parcial permite un solo vínculo vigente (`revocado_en IS NULL`) por par. Revocar es definitivo y `revocado_en` lo fija la BD; volver a vincular crea otra fila y conserva el historial de quién tuvo acceso.
- Ninguna de las tres tablas se borra. La app no escribe `created_at` ni cambia identidades (permisos por columna en `infrastructure/postgres/roles.sql`).
- Para #7 y siguientes: al autorizar dentro de la transacción del dinero, leer el operador o el vínculo con `FOR SHARE`, no `FOR KEY SHARE` ni sin bloqueo. Revocar y dar de baja toman `FOR NO KEY UPDATE`, que no choca con `FOR KEY SHARE`; con `FOR SHARE` una baja simultánea espera o se ve. El vínculo no lleva cooperativa: unir con `estudiante` y `cooperativa` para comprobar el ámbito.
- `revocado_en` usa `clock_timestamp()` acotado por `created_at`: el instante real, aunque la transacción empezara antes del alta del vínculo.

## 8. Lectura de saldo (#7)

`saldo` (`src/server/ledger/saldo.ts`) autoriza con el vínculo o el operador bloqueados `FOR SHARE`, unidos con `estudiante` y `cooperativa` para comprobar el ámbito. CAJERO y ADMIN activos leen. Saldo, gasto de hoy y tope salen de una sola sentencia. `gastadoHoyCentavos` suma las compras del día en `America/Mexico_City` que no tienen reverso, así que anular una compra de ayer no amplía el tope de hoy. Si el alumno todavía no tiene cuenta de anticipo, el saldo es 0; si su cuenta es de otra cooperativa, la respuesta es 403. Sin fila en `regla_tutor`, el tope es nulo.

## 9. Credencial, producto y detalle de venta (#10)

`20261210_1210_credencial_producto_venta.sql` crea lo mínimo que lee y escribe `cobrar`. La crea Pagos, como #66; #14 y #17 construyen la pantalla de alta de credenciales y el catálogo encima, sin volver a crear las tablas; los permisos de escritura del catálogo llegan con #17.

- `CREDENCIAL.token_hash` es `bytea` de 32 bytes y único; el token crudo no se guarda. Hoy es `sha256(tokenCredencial)` (contrato del ledger); si se adopta HMAC-SHA256 con pepper también son 32 bytes y el esquema no cambia. Por ahora solo se admiten `NFC_NTAG21X` y `QR`: `NFC_NTAG424` (llave SDM y contador) llega con el verificador de `src/lib/nfc/`, para que ningún cobro omita una verificación que aún no existe.
- **Qué es el token.** El UID del chip es un identificador, no autenticación: se lee sin secreto y se copia a un tag "mágico". El UID nunca se usa como token. En cada pulsera se escribe por NDEF un token aleatorio de 128 bits o más (CSPRNG, codificado en base64url) y la BD guarda su hash. Un NTAG21x es un token al portador y se puede clonar: el bloqueo de escritura por PWD/AUTH0 impide reescribir la pulsera, no leer ni copiar su NDEF. Mitigaciones: foto del alumno en el POS, tope diario, PIN para montos altos y suspensión inmediata. La vía para autenticación real es NTAG 424 DNA (SUN/SDM).
- `uid_hash` es opcional y sirve solo para inventario y diagnóstico ("¿qué pulsera es esta?"). No es secreto y `cobrar` nunca lo usa: busca por `token_hash`. Debe diferir de `token_hash` y es único entre credenciales que no están en `BAJA`, así que un chip dado de baja puede reutilizarse con un token nuevo.
- **Ciclo de vida** (trigger `credencial_proteger`): `INVENTARIO→ACTIVA`, `ACTIVA↔SUSPENDIDA` e `INVENTARIO/ACTIVA/SUSPENDIDA→BAJA`. `BAJA` es terminal; una pulsera en `INVENTARIO` sin alumno también puede pasar a `BAJA`. El alta nace en `INVENTARIO` (sin alumno) o `ACTIVA` (con alumno). `tipo`, `token_hash` y `uid_hash` no cambian nunca; `estudiante_id` solo se fija al vincular (`INVENTARIO→ACTIVA`) y después no cambia. Reasignar es dar de baja la credencial vieja y dar de alta otra. `vinculada_en`, `revocada_en` (al pasar a `BAJA`) y `created_at` los fija la BD. Un índice único parcial permite una sola credencial `ACTIVA` por alumno. No se borran filas.
- Permisos de la app: `SELECT`, `INSERT (id, estudiante_id, tipo, token_hash, uid_hash, status)` para el alta de #14 y `UPDATE (status)`. Sin `UPDATE` de `token_hash` ni de `estudiante_id`, la app vincula una pulsera de inventario dándola de alta ya `ACTIVA`; vincular por `UPDATE` queda para el rol de migración.
- `PRODUCTO.precio_centavos` va de 1 a 1,000,000 (sin precio 0 en el MVP). Sellos, leyendas, alérgenos y categoría son listas cerradas; con sellos o leyendas no es publicable.
- `DETALLE_VENTA` lleva `cooperativa_id` para las FKs compuestas con la transacción y el producto, no repite producto en una venta y solo admite `INSERT`. Un trigger diferido exige que cuelgue de una `COMPRA` y que `Σ cantidad × precio_unitario_centavos` sea igual a su monto. Bloquea la fila de la transacción (`FOR NO KEY UPDATE`, `SECURITY DEFINER`) antes de sumar, así que dos confirmaciones concurrentes no pueden duplicar el detalle de una misma compra. Hay índice por `producto_id`. Una `COMPRA` sin detalle sigue siendo válida: exigirlo rompería los movimientos de prueba del ledger y se decide con `cobrar`.
- `CONSENTIMIENTO` y las columnas de reglas de `REGLA_TUTOR` (alérgenos y categorías) siguen pendientes de Campus.

## 10. Cobro (#10, entrega 1)

Los tipos de la frontera con Campus (`EvaluadorReglas`, `DatosReglas`, `ResultadoReglas`) viven en `src/server/ledger/reglas.ts`. `crearCobrar({ db, evaluador })` en `src/server/ledger/cobrar.ts` (PR #90) sigue el orden de reglas.md §3. La intención se da de alta en su propia transacción corta; la del dinero autoriza al operador (`FOR SHARE`), bloquea la intención, resuelve la credencial por `token_hash`, bloquea anticipo e `INGRESO_VENTAS` en orden ascendente de id y lee catálogo, regla y gasto del día en una sola sentencia. Un rechazo sale con `ROLLBACK` y se audita en otra transacción.

- **Un solo reloj (#86):** el gasto del día de `cobrar` corta con `now()`, el inicio de la transacción, que es el mismo instante que pone `transaccion.created_at` a la compra (el rol de la app no escribe `created_at`). Validar y fechar nunca caen en días distintos. Como los cobros del mismo alumno se serializan con el bloqueo del anticipo, una compra confirmada antes con fecha del día siguiente también se cuenta: a medianoche el error es conservador. `saldo` sigue con `statement_timestamp()` porque solo lee.
- Si el anticipo del alumno es de otra cooperativa de la escuela, el cobro es `CREDENCIAL_INVALIDA`.
- Sin `CONSENTIMIENTO` ni columnas de reglas en `REGLA_TUTOR`, el evaluador recibe alérgenos y categorías vacíos y `consentimientoSaludVigente: false`; `fotoUrl` siempre es nulo.
- **Fila de la cooperativa:** el `FOR UPDATE` de `INGRESO_VENTAS` pone en fila todos los cobros de la cooperativa desde el paso 4 hasta el `COMMIT`, no solo los del mismo alumno. Quitarlo no evitaría la fila: el trigger `aplicar_asientos` actualiza esa misma fila al insertar los asientos y retiene su bloqueo hasta el `COMMIT`. Solo acortaría la espera, y a cambio dejaría que el cobro (anticipo → ingreso) y un futuro `anular` (orden ascendente) se bloquearan en orden inverso, con riesgo de interbloqueo. Se conserva el orden ascendente; el costo es la lectura y la evaluación en serie, del orden de milisegundos.
- **Tiempos (reglas.md §4):** al empezar, `SET LOCAL transaction_timeout = '1500ms'`, que acota también la espera por los bloqueos. Después de los bloqueos, `SET LOCAL statement_timeout = '200ms'` para la lectura única y cada escritura. Las dos dan `ErrorReintentable` (25P04 y 57014). La sesión terminada se descarta del pool. El pool de la app usa además `idle_in_transaction_session_timeout = 5000`.
- El evaluador recibe una copia profunda congelada de `DatosReglas`, y la integridad se verifica contra los datos leídos. Si el evaluador lanza una excepción, `ErrorInterno` no conserva su mensaje.
