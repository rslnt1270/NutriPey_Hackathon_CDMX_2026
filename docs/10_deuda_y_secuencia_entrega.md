# NutriPey · Deuda técnica y orden de entrega

Corte del 11 de diciembre de 2026, con main en ba2719a. Este documento acompaña la matriz de requisitos de Erika (#96). Las prioridades indican qué puede liberarse y con qué evidencia. Los números de PR identifican trabajo existente que debe conservarse al rebasar ramas.

## Qué se puede demostrar hoy

| Alcance | Evidencia | Límite de esa evidencia |
| --- | --- | --- |
| Backend de integración | CI de aplicación y documentación verde en ba2719a. El único cambio respecto de d7b64bb, release documentado en #30, es documentación. GET /api/health devolvió 200 por HTTPS el 11 de diciembre. | El endpoint comprueba el proceso HTTP. Para comprobar la BD y el crédito hace falta una operación correlacionada. |
| Integración local de Erika | #83, #85, #95, #96 y #98 juntos sobre ba2719a. Con npm ci, Node 22 y PostgreSQL desechable pasaron lint, tipos, build, 95 pruebas, cuatro verificaciones estáticas de infraestructura y enlaces. | Con demo desactivada, /tutor informa que el inicio de sesión está pendiente. El conjunto ensayado excluye las ramas de Pagos todavía abiertas. |
| CoDi | #5 documenta un QR real de un centavo pagado. #70, #72, #73 y #74 incorporan acreditación, verificación del webhook y creación de QR. | Pendiente enlazar una ejecución real con evento, recarga y movimiento único. Publicar únicamente resultados saneados. |

## Orden de trabajo y criterios de aceptación

| Prioridad y responsable del issue | Issues y PR | Dependencia y resultado comprobable |
| --- | --- | --- |
| 1 · Pagos, rslnt1270 | #79/#80 y #7/#77 | Integrar la migración aprobada de tope antes del lector. Acordar el ámbito de un alumno sin cuenta en una escuela con varias cooperativas. Probar denegación del acceso cruzado y revocación concurrente con el rol de aplicación. Separar la exportación compartida. |
| 1 · Pagos, rslnt1270 | #10, #86 · #89 → #93 → #90 → #94 | Revisar el diff propio de cada rama contra su antecedente. Corregir cambios solicitados y repetir CI tras cada integración. Probar integridad de venta, veinte cobros simultáneos con saldo para cinco, triple reintento y cuadratura de asientos. Implementar anular y verificar que el reverso restaura saldo y tope dentro de la ventana contractual. |
| 1 · Pagos, rslnt1270 | #75/#78 y #16/#81/#88, #91, #92 | Validar que un pago sin correspondencia o con importe inválido quede rastreable y que una reparación cierre la incidencia. Probar reintento, paginación acotada y concurrencia entre webhook y conciliador. Una falla parcial debe poder recuperarse sin duplicar abonos. |
| 1 · Campus, eri2905 | #97/#98, #14/#83/#95, #84/#85 | Integrar primero la dependencia compartida. Probar que el QR dibujado decodifica al texto original. Hacer visible el fallo al releer saldo tras un pago. Conservar la etiqueta de simulación mientras la sesión y la fuente real estén pendientes. |
| 1 · Validación, eri2905 | #12, con Pagos | Ejecutar la batería de invariantes sobre el candidato fusionado, registrar SHA y datos ficticios. Documentar la recarga de un centavo correlacionada. El cobro, el rechazo y el reverso deben ejercerse por las entradas del producto. |
| 2 · Campus, eri2905 | #14 y #17 | Tras #12, conectar sesiones de tutor/cajero, POS con NFC y alternativas, catálogo, consentimiento, reglas reales y reporte. Aceptar con lectura por tutor autorizado, denegación cruzada, compra permitida, rechazo por regla y reporte agregado reproducible. |
| 2 · Pagos, rslnt1270 | #8, #24, #25, #26 y #29/#87 | Completar consulta de estado, push, efectivo auditado, límite mensual de cuenta receptora y revisión del reembolso manual. Probar reintentos, separación de cooperativas, límites de mes CDMX y ausencia de doble crédito. |
| 2 · Operación, rslnt1270 | #11/#82, #23 y #30 | Registrar candidato, imagen anterior y respaldo restaurado. Medir recuperación, latencia de caja y servidor, y presupuesto con el entorno identificado. Hay un antecedente de restauración en #30, falta el ensayo del candidato. |
| 2 · Entrega, eri2905 | #27/#96 y #51/#76 (demo a cargo de rslnt1270) | Confirmar URL, reglas y hora del evento, video, evidencia de NFC y reporte. Anotar qué flujo se mostró en integración y qué parte se mostró con datos simulados. |
| 3 · Evaluaciones, responsables de #20 y #21 | Lambda/SQS y Bedrock | Registrar decisión y fundamento frente a la alternativa existente. Abrir implementación únicamente si la evaluación la justifica. |

## Decisión de despliegue

1. Seleccionar SHA fusionado con CI verde y aprobación humana. Reconstruir y ejecutar la suite completa sobre ese SHA, incluidas las pruebas de concurrencia con PostgreSQL y el rol de aplicación.
2. Ensayar las migraciones sobre una copia restaurada del entorno. Registrar imagen, tiempos de restauración, resultado de permisos y compatibilidad del release anterior.
3. Tras confirmar el destino y la ventana de despliegue, verificar HTTPS, salud y conexión de negocio. Registrar una operación de un centavo correlacionada con el webhook, la acreditación única y su lectura autorizada. Mantener identificadores bancarios y datos de menores fuera de la evidencia.
4. Si falla el acceso, la integridad o la atribución de un pago, detener la promoción y restaurar la imagen de aplicación registrada. Revisar el estado de los datos antes de cualquier actuación sobre PostgreSQL.

El [procedimiento de integración](./desarrollo/entorno-https.md) documenta el respaldo, la imagen desplegada y el mecanismo de retorno de la aplicación. El [contrato del ledger](./contratos/ledger.md) fija quién puede leer saldo e historial y cómo se representan cobros y reversos.
