# NutriPey — instrucciones para probar

> Texto para el campo «Instrucciones para probar» del portal (máximo 1000 palabras; este bloque no cuenta).
> La credencial de prueba NO se guarda en el repositorio: se pega solo en el portal, donde dice `<CREDENCIAL>`.

**Demo pública:** https://api.nutripey.y4ga.app (portada con acceso a Tutor, Caja y Escuela)
**Código:** https://github.com/rslnt1270/NutriPey_Hackathon_CDMX_2026

No necesitas crear cuenta. Funciona en el navegador del teléfono o de la computadora.

## 1. Recarga CoDi real de $0.01 (integración con pey)

Este recorrido mueve **un centavo real** desde tu banco a la cuenta de la cooperativa de prueba. Necesitas una app bancaria que pague CoDi.

1. Abre https://api.nutripey.y4ga.app/tutor en una computadora o en una pantalla distinta al teléfono con el que vas a pagar.
2. Baja a **«Pago real de prueba»**, escribe la credencial `<CREDENCIAL>` y pulsa **«Entrar al modo real»**.
3. Aparece un recuadro naranja: **«Modo real de prueba: la recarga es un pago CoDi verdadero de $0.01»**. El saldo del alumno de demostración se lee del ledger.
4. Pulsa **«Generar QR de $0.01»**. NutriPey crea el Mensaje de Cobro en pey (`POST /codi/qr`), con la cuenta de la cooperativa como destino, y dibuja el QR en tu navegador. El QR vence en 10 minutos.
5. Escanéalo con la app de tu banco y paga $0.01.
6. Deja la página abierta. Cuando pey avisa del pago, el webhook firmado acredita la recarga y la pantalla cambia sola a **«✅ Recarga de $0.01 acreditada»**. El saldo sube un centavo.
7. Si pagaste y aún no cambia, espera unos minutos: la pantalla sigue consultando aunque el QR haya vencido. **«En revisión»** significa que el pago no coincidió y que no se acreditó automáticamente, que es lo correcto.

Para volver, pulsa **«Volver a la demo simulada»**. El acceso dura 6 horas. Para evitar abusos se permite una recarga cada 20 segundos y 20 por hora.

## 2. Demo simulada del día escolar (sin dinero)

Las pantallas dicen **«Modo demo: datos y pagos simulados»**. Usa pestañas del mismo navegador: la caja y el reporte comparten datos en ese navegador.

1. **Tutor:** en https://api.nutripey.y4ga.app/tutor (sin credencial) elige $20, pulsa **«Generar QR»** y luego **«Simular pago (demo)»**. El saldo pasa de $45.00 a $65.00.
2. **Caja de la cooperativa:** en https://api.nutripey.y4ga.app/caja agrega una mandarina y un agua natural, pulsa **«Cobrar $17.00»** y luego **«Acercar pulsera (simulado)»**. La compra de $17 se aprueba y el saldo queda en $48. Después agrega un jugo de caja: el tutor bloqueó las bebidas azucaradas y la compra se rechaza con el motivo.
3. **Escuela:** en https://api.nutripey.y4ga.app/escuela el reporte muestra la venta y el rechazo sin recargar la página. **«Reiniciar demo»** lo deja en cero.

## 3. Qué verificar en el código

- **Mensaje de Cobro:** `src/server/pey/recargas.ts` y `src/server/pey/cliente.ts`. La recarga queda PENDIENTE antes de llamar a pey y siempre lleva el `bankAccountId` de la cooperativa.
- **Webhook:** `src/server/pey/webhook.ts`. Verifica Standard Webhooks sobre el cuerpo crudo y deduplica eventos.
- **Ledger:** `src/server/ledger/recargas.ts` acredita una sola vez con doble partida. El esquema y los permisos están en `db/migrations/` e `infrastructure/postgres/roles.sql`.
- **Modo real del tutor:** `app/(tutor)/_datos/fuente-real.ts`. El servidor fija el monto en $0.01 y la identidad del tutor nunca viene del navegador.
- **Pruebas:** `tests/`. Por ejemplo, `tests/tutor-real.test.mjs` recorre QR → webhook → saldo contra PostgreSQL, y `tests/webhook-pey.test.mjs` cubre firmas inválidas y eventos repetidos.

Para correr las pruebas: Node 22, `npm ci`, un PostgreSQL local desechable llamado `nutripey_test` (ver `docs/desarrollo/base.md`) y `npm test`.

## 4. Qué no hace todavía

- La lectura NFC de la pulsera en la caja está simulada y no hay sesión de tutor. El modo real usa un tutor y un alumno de demostración fijos.
- La caja no descuenta del ledger, y el reporte escolar sale del navegador, no del servidor.
- No hay recargas push ni en efectivo.
- Usamos solo datos ficticios: iniciales, sin nombres, fotos ni alergias de menores.

El estado completo, requisito por requisito, está en `docs/09_matriz_entrega.md`.
