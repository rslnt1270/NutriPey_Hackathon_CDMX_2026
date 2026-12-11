# Matriz de entrega — 12 de diciembre de 2026 (#27)

**Corte:** 11 de diciembre de 2026, con `main` en `ba2719a`. Este documento dice qué está implementado y qué no. No presenta el prototipo como implementación (#27).

**Estados**

| Estado | Significa |
| :--- | :--- |
| ✅ En `main` | Fusionado con pruebas y CI en verde. |
| 🟡 En PR | Código escrito con pruebas, pero sin fusionar. Se indica si la revisión cruzada pidió cambios. |
| 🧪 Simulado | Funciona en la demo con datos o fuente simulada, rotulado como tal. No es el flujo real. |
| ⛔ Sin empezar | No hay código. |
| — | Retirado o fuera del MVP. |

## Requisitos funcionales

| Req. | Qué pide | Estado | Dónde | Falta para la entrega |
| :--- | :--- | :--- | :--- | :--- |
| RF-01 | Recarga CoDi por QR | ✅ backend · 🟡 pantalla | #74 (#8) · #83 (#14) | La pantalla del tutor usa una fuente simulada (`NUTRIPEY_MODO_DEMO=1`) porque todavía no hay sesión de tutor. |
| RF-02 | Recarga CoDi por push | ⛔ | #24 | Sin PR. |
| RF-03 | Webhook verificado | ✅ | #73 (#9) | — |
| RF-04 | Acreditación única | ✅ | #70, #72, #73 | — |
| RF-05 | Pago sin recarga a revisión | ✅ base · 🟡 bandeja | #62 · #78 (#75, cambios solicitados) | Corregir la revisión de Codex en #78. |
| RF-06 | Conciliación | 🟡 | #81, #88 (#16) | #81 tiene cambios solicitados; #88 está pendiente de revisión. |
| RF-07 | Estado de la recarga en pantalla | 🟡 🧪 | #83 (#14) | Consulta periódica sobre la fuente simulada. |
| RF-08 | Recarga en efectivo | ⛔ | #25 | Sin PR. |
| RF-09 | Lectura NFC (`NDEFReader`) | ⛔ | #14, #17 | El formato de la credencial (token NDEF) se define en #89. |
| RF-10 | Alternativas a NFC (QR o token) | ⛔ | #14 | — |
| RF-11 | Cobro en una sola llamada | 🟡 | #89 → #93 → #90 → #94 (#10), evaluador #85 (#84) | Cambios solicitados: #89 y #94 tienen bloqueantes. Falta la ruta `POST /api/pos/cobrar` y exportar `cobrar`. |
| RF-12 | Atomicidad e idempotencia | 🟡 | #90, #94 | Igual que RF-11. |
| RF-13 | Anulación en 2 minutos | ⛔ | #10 | No hay `anular` en los PR abiertos. |
| RF-14 | Verificación visual | 🟡 parcial | #94 devuelve iniciales y grupo | No hay pantalla de caja. La foto no se muestra porque falta el consentimiento de foto. |
| RF-15 | Suspensión de credencial | 🟡 esquema | #89 (estados de la credencial) | Falta la pantalla y los permisos (#14). |
| RF-16 | Catálogo conforme a la SEP | 🟡 esquema | #89 (`producto` con sellos y leyendas, y regla de publicación) | Falta la pantalla de catálogo (`src/server/catalogo/`). |
| RF-17 | Reglas del tutor | 🟡 parcial | Tope: #80 (aprobado). Evaluador: #85. | `cobrar` entrega alérgenos y categorías **vacíos** y el consentimiento en `false`: faltan las columnas y la tabla de consentimiento (migración de Pagos). Tampoco hay pantalla del tutor para configurar reglas. |
| RF-18 | Reporte agregado | 🟡 conteo | #94 (`conteo_bloqueo`) | Falta el reporte descargable. |
| RF-19 | Historial en la PWA | 🧪 | Demo #76 (aprobado) | No hay función `historial` en el ledger. |
| RF-20 | Resumen diario y semanal | ⛔ | — | — |
| RF-21 | Outbox y n8n | — | Retirado el 16 nov | — |
| RF-22 | Alta con consentimiento | ⛔ | — | No hay tabla de consentimiento. |
| RF-23 | Vinculación de mensajería | — | Retirado el 16 nov | — |
| RF-24 | Resumen con Bedrock (opcional) | ⛔ | #21 | Opcional; no bloquea. |

## Requisitos no funcionales

| Req. | Qué pide | Estado | Evidencia o falta |
| :--- | :--- | :--- | :--- |
| RNF-01 | Caja p95 ≤ 800 ms; servidor ≤ 300 ms | ⛔ sin medir | Requiere el flujo de caja. El evaluador solo mide 0.07 ms p95 (#85). |
| RNF-02 | Webhook firmado y respuesta en menos de 2 s | ✅ | Pruebas de #73: firma inválida, ausente o de otro secreto no deja filas. |
| RNF-03 | Partida doble, centavos enteros, asientos inmutables | ✅ | #57 y las pruebas `asientos-ledger`. |
| RNF-04 | Datos de menores | 🟡 | Cifrado de alérgenos en #85; token NDEF sin datos personales en #89. |
| RNF-05 | Disponibilidad y efectivo como respaldo | ⛔ | Depende de RF-08. |
| RNF-06 | Trazabilidad | 🟡 | Auditoría de rechazos (#60) y operador en `cobrar` (#90). |
| RNF-07 | Pruebas pey solo de $0.01 | ✅ | `crearRecargaQr` envía 0.01 (prueba 45 de #74). |
| RNF-08 | Reproducibilidad (Docker, healthcheck) | 🟡 | #71 (#30). El despliegue AWS (#11) sigue abierto. |
| RNF-09 | Respaldo y restauración ensayada | ⛔ | #23. |
| RNF-10 | Métricas sin datos personales | ⛔ | #23. |
| RNF-11 | Costo e IAM | 🟡 | #82, en borrador. |
| RNF-12 | Escalabilidad medida | ⛔ | #23. |

## Reglas de negocio

| Req. | Estado | Evidencia o falta |
| :--- | :--- | :--- |
| RN-01 Sin sobregiro | ✅ | Restricción en la base de datos (#57); prueba de 20 cobros con saldo para 5. |
| RN-02 Límite de la cuenta receptora | ⛔ | #26; falta `estadoLimiteCuenta`. |
| RN-03 Reposición de credencial | 🟡 | #89: una sola credencial activa por alumno; el saldo vive en la cuenta. |
| RN-04 Una cuenta receptora por escuela | 🟡 | Hay una cuenta BANCO por cooperativa (#57). La regla por escuela no está forzada. |
| RN-05 Reembolso manual | 🟡 | #87 (#29), pendiente de revisión. |
| RN-06 Solo cuentas ACTIVE | ✅ | Prueba 47 de #74. |

## Lo que pide la entrega (#27)

| Entregable | Estado |
| :--- | :--- |
| Flujo real completo ejecutado | ⛔ Depende de `cobrar` (#10) y de la sesión del tutor y la caja. |
| Video de respaldo | ⛔ |
| URL HTTPS | 🟡 Entorno de integración (#30, #71). Falta confirmar la URL de la entrega. |
| Repositorio público | ⛔ Por confirmar. |
| Demo NFC o alternativa | ⛔ |
| Reporte agregado | ⛔ |
| Reglas y hora de entrega confirmadas | ⛔ El formulario del kickoff no las define. |

## Riesgos para el 12 de diciembre

1. **El cobro no está fusionado.** La cadena #89 → #94 tiene bloqueantes de la revisión cruzada. Sin ella no hay caja, no se valida Pagos (#12) y no se cumplen RF-11 a RF-14.
2. **Las reglas del tutor no se aplican de punta a punta.** El evaluador (#85) existe, pero `cobrar` le pasa alérgenos y categorías vacíos hasta que exista la migración de esas columnas y del consentimiento. Solo el tope diario funciona de punta a punta.
3. **Falta la anulación (RF-13).** Es parte de la evidencia de #12: "reverso restaura saldo y límite".
4. **No hay sesión de tutor ni de cajero.** Las pantallas solo pueden mostrarse con la fuente simulada.

**Propuesta de recorte:** presentar como real la recarga QR, el webhook, la acreditación y el saldo (✅). Presentar el cobro con fixtures y pruebas si se fusiona a tiempo. Las pantallas se muestran rotuladas como simuladas.
