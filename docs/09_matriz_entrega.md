# Matriz de entrega para el 15 de diciembre de 2026 (#27)

**Corte:** 15 de diciembre de 2026 (preparado la noche del 14), con la demo desplegada en `b89c355` (último código funcional de `main`). Este documento dice qué está implementado y qué no. No presenta el prototipo como implementación (#27).

El estado de los PR se volvió a consultar en GitHub el 14 de diciembre. Desde el corte del 13 solo cambiaron #83, #95 y #101 (ya en `main`) y se sumaron las pantallas simuladas de Caja y Escuela y la marca (#141, #143, #153, #154 y #156). Las demás filas conservan el estado del corte del 13; sus PR no cambiaron en GitHub.

**Estados**

| Estado | Significa |
| :--- | :--- |
| ✅ En `main` | Fusionado con pruebas y CI en verde. |
| 🟡 En PR | Código escrito con pruebas, pero sin fusionar. Se indica si la revisión cruzada pidió cambios. |
| 🧪 Simulado | Funciona en la demo con datos o fuente simulada, rotulado como tal. No es el flujo real. |
| ⛔ Sin empezar | No hay código. |
| — | Retirado o fuera del MVP. |

## Qué es real y qué es simulado en la demo desplegada

La demo está en `https://api.nutripey.y4ga.app` (`main` `b89c355`, desplegada el 15 de diciembre; evidencia en `docs/desarrollo/entorno-https.md`). El recuadro vacío del panel del tutor se corrigió en #161 (#160).

| Parte | Real o simulado | Detalle |
| :--- | :--- | :--- |
| HTTPS, salud y webhook de pey | ✅ Real | `/api/health` responde 200; `/api/webhooks/pey` rechaza lo no firmado con 401 (#30, #71, #73). Esta app de integración no cambió con la demo. |
| Recarga de un centavo con pey | ✅ Real, parcial | QR de $0.01 pagado en #5. Falta correlacionar un pago real con su acreditación por webhook en el ledger de integración (RNF-07). |
| `/tutor` | 🧪 Simulado | Datos ficticios con `NUTRIPEY_MODO_DEMO=1`. No hay sesión de tutor ni saldo autorizado. |
| `/caja` | 🧪 Simulado | Pedido, regla de bebidas azucaradas y comprobante en el navegador. El botón «Acercar pulsera (simulado)» no lee NFC. No llama a `cobrar` ni escribe en el ledger. |
| `/escuela` | 🧪 Simulado | Lee las ventas y rechazos que Caja guarda en el `localStorage` del mismo navegador. Sin ledger ni servidor; no se sincroniza entre dispositivos. |
| Dinero | Ninguno | La demo no mueve dinero. Las pruebas bancarias reales siguen limitadas a $0.01 MXN. |
| NFC y Android reales | ⛔ No verificado | Ninguna prueba en teléfono con pulsera. |

## Requisitos funcionales

| Req. | Qué pide | Estado | Dónde | Falta para la entrega |
| :--- | :--- | :--- | :--- | :--- |
| RF-01 | Recarga CoDi por QR | ✅ backend · ✅ 🧪 pantalla en `main` | #74 (#8) · fuente simulada #83 · pantalla #95 (#14), vista móvil #141 | La pantalla usa una fuente simulada (`NUTRIPEY_MODO_DEMO=1`) porque todavía no hay sesión de tutor. En `main` el QR se muestra como texto. La imagen escaneable está en #110, que usa la dependencia de #98; ninguno de los dos está fusionado. En la rama de #110, una captura móvil del flujo simulado se decodificó al texto original. #101 (en `main`) corrige la lectura de saldo posterior a la acreditación. No hay monto personalizado. |
| RF-02 | Recarga CoDi por push | ⛔ | #24 | Sin PR. |
| RF-03 | Webhook verificado | ✅ | #73 (#9) | — |
| RF-04 | Acreditación única | ✅ | #70, #72, #73 | — |
| RF-05 | Pago sin recarga a revisión | ✅ base · 🟡 bandeja | #62 · #78 (#75, cambios solicitados) | El escritor compatible #114 precede a la migración #78. Las 36 pruebas de regresión pasaron; falta revisión del último commit. |
| RF-06 | Conciliación | 🟡 | #81, #88 (#16) | #103 corrige la paginación y #107 aísla los errores por cuenta. El #126 reanuda el recorrido con el cursor de #113 y los permisos de #118. Falta completar la revisión y la promoción. |
| RF-07 | Estado de la recarga en pantalla | ✅ 🧪 base en `main` · 🟡 vencimiento local | #83, #95 (#14) | Consulta periódica sobre la fuente simulada. En #110, aún sin fusionar, el vencimiento local retira el QR y el botón de pago simulado, permite generar otro y mantiene la consulta de la recarga vigente. |
| RF-08 | Recarga en efectivo | ⛔ | #25 | Sin PR. |
| RF-09 | Lectura NFC (`NDEFReader`) | ⛔ | #14, #17 | El formato de la credencial (token NDEF) se define en #89. La Caja simulada (#153) tiene un botón «Acercar pulsera (simulado)» que no lee NFC. |
| RF-10 | Alternativas a NFC: abrir la URL NDEF con el lector nativo, código QR de la credencial, o matrícula más PIN con límite de intentos | ⛔ | #14 | Ninguno de los tres caminos está implementado. |
| RF-11 | Cobro en una sola llamada | 🟡 · 🧪 pantalla | #89 → #93 → #90 → #94 (#10), evaluador #85 (#84) | Los cuatro PR recibieron correcciones y conservan revisiones con cambios solicitados. Falta la ruta `POST /api/pos/cobrar` y exportar `cobrar`. La Caja simulada de `main` (#153) no llama a `cobrar`. |
| RF-12 | Atomicidad e idempotencia | 🟡 | #90, #94 | Igual que RF-11. |
| RF-13 | Anulación en 2 minutos | 🟡 | #117 y #129 | Las pruebas cubren ventana de 120 s, devolución de saldo, liberación de tope, concurrencia y llamada pública. Falta conectar la operación autenticada del POS e integrar las ramas. |
| RF-14 | Verificación visual | 🟡 parcial · 🧪 pantalla | #94 devuelve iniciales y grupo · Caja simulada #153 | La pantalla de Caja simulada muestra iniciales ficticias y grupo, sin foto. No usa el dato real de `cobrar`. La foto no se muestra porque falta el consentimiento de foto. |
| RF-15 | Suspensión de credencial | 🟡 esquema | #89 (estados de la credencial) | Falta la pantalla y los permisos (#14). |
| RF-16 | Catálogo conforme a la SEP | 🟡 esquema | #89 (`producto` con sellos y leyendas, y regla de publicación) | Falta la pantalla de catálogo (`src/server/catalogo/`). |
| RF-17 | Reglas del tutor | 🟡 parcial | Tope: #80 (aprobado, sin fusionar). Evaluador: #85. | `cobrar` entrega alérgenos y categorías **vacíos** y el consentimiento en `false`: faltan las columnas y la tabla de consentimiento (migración de Pagos). Tampoco hay pantalla del tutor para configurar reglas. |
| RF-18 | Reporte agregado | 🟡 conteo · 🧪 pantalla | #94 (`conteo_bloqueo`) · Escuela simulada #154, #156 | La pantalla simulada agrega las ventas de Caja del mismo navegador, con tabla alternativa. Falta el reporte real y descargable desde el ledger. |
| RF-19 | Historial en la PWA | 🧪 | Demo #76 (aprobado) | No hay función `historial` en el ledger. |
| RF-20 | Resumen diario y semanal | ⛔ | — | — |
| RF-21 | Outbox y n8n | — | Retirado el 16 nov | — |
| RF-22 | Alta con consentimiento | ⛔ | — | No hay tabla de consentimiento. |
| RF-23 | Vinculación de mensajería | — | Retirado el 16 nov | — |
| RF-24 | Resumen con Bedrock (opcional) | ⛔ | #21 | Opcional; no bloquea. |

## Requisitos no funcionales

| Req. | Qué pide | Estado | Evidencia o falta |
| :--- | :--- | :--- | :--- |
| RNF-01 | Caja p95 ≤ 800 ms; servidor ≤ 300 ms | 🟡 servidor local | #104 registra 3.000 cobros sintéticos con 20 concurrentes, sin errores. p95 del ledger entre 133,7 y 141,6 ms. Falta medir el recorrido desde el dispositivo con sesión real. |
| RNF-02 | Webhook firmado, tolerancia de 5 min y respuesta en menos de 2 s | 🟡 | ✅ Firma: las pruebas de #73 muestran que una firma inválida, ausente o de otro secreto no deja filas. El #121 comprueba dos entregas fuera de la ventana (±305 s), HTTP 401 y cero efectos en PostgreSQL. Falta medir la respuesta HTTP 2xx en integración con un tercero simulado cuya demora exceda dos segundos. |
| RNF-03 | Partida doble, centavos enteros, asientos inmutables | ✅ | #57 y las pruebas `asientos-ledger`. |
| RNF-04 | Datos de menores | 🟡 | Cifrado de alérgenos en #85; token NDEF sin datos personales en #89. |
| RNF-05 | Disponibilidad y efectivo como respaldo | ⛔ | Depende de RF-08. |
| RNF-06 | Trazabilidad | 🟡 | Auditoría de rechazos (#60) y operador en `cobrar` (#90). |
| RNF-07 | Pruebas pey solo de un centavo | 🟡 | ✅ El cliente envía un centavo (prueba 45 de #74, con pey simulado). El [issue #5](https://github.com/rslnt1270/NutriPey_Hackathon_CDMX_2026/issues/5#issuecomment-7499261861) registra un QR real de $0.01 pagado. Falta correlacionar un pago con su evento y una sola acreditación en el ledger de integración. |
| RNF-08 | Reproducibilidad (Docker, healthcheck) | 🟡 | #71 (#30). La demo se desplegó como contenedor independiente (#158). El despliegue AWS (#11) sigue abierto. |
| RNF-09 | Respaldo y restauración ensayada | 🟡 | #122 restauró una base sintética con pg_restore y verificó cuentas, transacciones, asientos y permisos. Pendiente recuperación desde copia fuera del host y medición de RPO/RTO en AWS (#23). |
| RNF-10 | Métricas sin datos personales | ⛔ | #23. |
| RNF-11 | Costo e IAM | 🟡 | #82, en borrador. |
| RNF-12 | Escalabilidad medida | ⛔ | #23. |

## Reglas de negocio

| Req. | Estado | Evidencia o falta |
| :--- | :--- | :--- |
| RN-01 Sin sobregiro | 🟡 | ✅ En la base de datos (#57, en `main`): restricción de saldo y `tests/asientos-ledger.test.mjs` («20 compras simultáneas con saldo para 5 aprueban exactamente 5»), que escribe asientos directamente, sin `cobrar` ni evaluador. ⛔ Falta la misma prueba a través de `cobrar` con reglas reales, que está en la cadena #89 → #94 (contrato de reglas §6–7). |
| RN-02 Límite de la cuenta receptora | ⛔ | #26; falta `estadoLimiteCuenta`. |
| RN-03 Reposición de credencial | 🟡 | #89: una sola credencial activa por alumno; el saldo vive en la cuenta. |
| RN-04 Una cuenta receptora por escuela | 🟡 | Hay una cuenta BANCO por cooperativa (#57). La regla por escuela no está forzada. |
| RN-05 Reembolso manual | 🟡 | #87 (#29), pendiente de revisión. |
| RN-06 Solo cuentas ACTIVE | ✅ | Prueba 47 de #74. |

## Lo que pide la entrega (#27)

| Entregable | Estado |
| :--- | :--- |
| Flujo real completo ejecutado | ⛔ Depende de `cobrar` (#10) y de la sesión del tutor y la caja. |
| Video de respaldo | 🟡 Escaleta en #150; el video no está producido. |
| URL HTTPS | 🟡 `https://api.nutripey.y4ga.app` con certificado válido (#30, #71, #158). Falta confirmar que sea la URL de la entrega. |
| Repositorio público | ✅ GitHub reporta visibilidad PUBLIC para [NutriPey](https://github.com/rslnt1270/NutriPey_Hackathon_CDMX_2026). |
| Demo NFC o alternativa | 🧪 Caja simulada con botón de pulsera; sin lectura NFC real ni alternativa RF-10. |
| Reporte agregado | 🧪 Pantalla simulada en `/escuela`; el reporte real sigue pendiente (RF-18). |
| Reglas y hora de entrega confirmadas | ⛔ El formulario del kickoff no las define. |

## Riesgos para la entrega del 15 de diciembre

1. **El cobro no está fusionado.** La cadena #89 → #94 espera nueva revisión sobre los commits corregidos. Sin ella no hay caja, no se valida Pagos (#12) y no se cumplen RF-11 a RF-14.
2. **Ninguna regla del tutor se aplica todavía de punta a punta.** El evaluador (#85) existe, pero `cobrar` le pasa alérgenos y categorías vacíos hasta que exista la migración de esas columnas y del consentimiento. El tope diario es lo más cercano: está persistido en #80 (aprobado, sin fusionar) y lo lee `cobrar`. Aun así, falta la ruta `POST /api/pos/cobrar` y probar ahí un cobro permitido y otro rechazado.
3. **La anulación está en PR (RF-13).** #117 y #129 la verifican contra PostgreSQL. Quedan la integración y su ejecución desde caja.
4. **No hay sesión de tutor ni de cajero.** Las tres pantallas (tutor, Caja y Escuela) usan datos simulados y se presentan rotuladas así. El contrato propuesto de alta, sesión y revocación se revisa en #127.

**Propuesta de recorte:**
- **Código fusionado con pruebas:** creación de la recarga QR, webhook verificado y acreditación única (✅). El pago de un centavo consta en #5. Para presentar el flujo completo falta verificar su acreditación por webhook y la lectura autorizada de saldo (RNF-07).
- **No es real todavía:** el saldo que ve el tutor. `saldo` autorizado (#77) y su exportación (#139) siguen en revisión. Falta la sesión de tutor. El saldo contable interno sí está en `main`, pero solo se consulta desde las pruebas. Para presentarlo como real y autorizado hace falta una prueba por la ruta de la PWA: un tutor con vínculo vigente recibe el saldo, y una consulta sin vínculo devuelve 403 sin datos.
- **El cobro:** si la cadena #89 → #94 se fusiona a tiempo, se muestran sus pruebas como evidencia del **núcleo** (atomicidad, idempotencia, sin sobregiro, con reglas de fixtures). El **flujo real** de cobro solo se presenta cuando se ejecute por `POST /api/pos/cobrar`, con sesión de cajero y reglas persistidas (contrato de reglas §6–7).
- **Las pantallas:** se muestran rotuladas como simuladas.

## Ensayo local para la entrega del 15

Este ensayo se hizo el 13 de diciembre sobre `ba2719a` y las ramas indicadas. No se repitió con `9e7b9d7`: es evidencia histórica de Pagos, no de la demo desplegada.

La suite de la base publicada ba2719a pasó 72 de 72 pruebas, además de lint, tipos y compilación.

Se integraron los cambios de Erika en #83 y #95 (hasta a8de327) con el ensayo de Pagos descrito en #104, el QR de #110 (6208b93) y el saldo de #77/#139 (0e50a7a y 811a9af). El árbol local resultante 46193c6 pasó lint, tipos, compilación y 188 de 188 pruebas sobre PostgreSQL desechable.

| Recorrido | Evidencia observada |
| --- | --- |
| Recarga de un centavo con pey simulado | Una entrega sin firma devolvió 401 y dejó cero eventos. Tres entregas válidas del mismo evento acreditaron una sola vez. |
| Saldo, compra y reverso | El saldo pasó por 0, 1, 0 y 1 centavos. Repetir compra y reverso conservó sus resultados. Se verificaron tres transacciones, seis asientos, partida doble y reconstrucción del saldo. |
| Ámbito del saldo | Antes del primer anticipo, con dos cooperativas de la misma escuela, el lector recibe un rechazo de autorización. Una cuenta atribuida permite leer el tope únicamente en su cooperativa. |
| Tutor en navegador móvil | Con el reloj del navegador vencido y el servidor todavía en PENDIENTE, se retiraron imagen y botón de pago simulado y se habilitó otro QR. La consulta de la recarga seguía activa. La decodificación independiente conservó acentos y emoji. |

Para presentar el cobro real, aprobar e integrar los PR de Pagos y Campus, comprobar las sesiones y el recorrido por POS en HTTPS, y correlacionar una transacción real de $0.01 MXN con su webhook, asiento único y saldo autorizado. Para la entrega simulada se puede ensayar la pantalla con datos ficticios y rotular el video. La carga a la plataforma requiere confirmar la URL de entrega, sus reglas y la hora de cierre.
