# NutriPey — descripción para el portal

> Texto para el campo «Nombre y descripción» del portal (máximo 500 palabras; este bloque no cuenta).

**NutriPey: cobro sin efectivo para cooperativas escolares, con recarga por CoDi.**

## El problema

En las primarias de México la cooperativa escolar cobra en efectivo. El dinero en manos de niños se pierde o se gasta sin que el tutor sepa en qué. Una terminal bancaria cobra entre 2.5 % y 4 % de comisión, inviable para ventas de $5 a $20. Y desde marzo de 2025 las escuelas no pueden vender productos con sellos de advertencia, pero no tienen evidencia de lo que vende su cooperativa.

## Qué hace

El tutor recarga el saldo de su hijo desde la app de su banco con un cobro CoDi. El alumno compra en la cooperativa sin efectivo, y el tutor fija reglas, como no comprar bebidas azucaradas o un tope diario. La escuela ve un reporte agregado de ventas y rechazos.

**NutriPey nunca custodia dinero.** Cada recarga se liquida directamente en la cuenta bancaria de la cooperativa. El saldo es un anticipo ante esa cooperativa, y NutriPey lleva su contabilidad en un ledger de doble partida con asientos inmutables.

## Cómo usa el API de pey

1. **Mensaje de Cobro:** `POST /codi/qr` con el `bankAccountId` de la cooperativa. El monto se maneja en centavos enteros.
2. **Correlación:** la recarga se registra PENDIENTE antes de llamar a pey y se asocia al id del QR.
3. **Reacción al resultado:** el webhook se verifica con Standard Webhooks sobre el cuerpo crudo, antes de cualquier efecto, y acredita el anticipo en una transacción con bloqueo y deduplicación. Un evento repetido no acredita dos veces. Si el monto, la cuenta o la correlación no coinciden, el pago va a revisión en lugar de acreditarse.
4. **Pantalla del tutor:** consulta el estado hasta PAGADA y muestra el saldo releído del ledger.

## Qué es real y qué es simulado

- **Real, en producción:**
  - La recarga CoDi con pey, por $0.01 MXN, porque pey no tiene sandbox.
  - El webhook firmado.
  - El ledger en PostgreSQL.
  - HTTPS en AWS.
- **Simulado y rotulado en pantalla:**
  - La caja, porque la lectura NFC de la pulsera aún no está integrada.
  - El reporte escolar.
  - Un modo demo del tutor que no mueve dinero.

## Cómo está construido

Monolito Next.js con PostgreSQL, en contenedores sobre AWS EC2 detrás de Caddy. Más de 120 pruebas automatizadas cubren la idempotencia del webhook, la acreditación única, los asientos que cuadran y los permisos de un rol de base de datos restringido. Hubo revisión cruzada entre personas y agentes de código, y auditorías independientes antes de cada despliegue.

## Por qué importa

CoDi elimina la comisión que impide cobrar digitalmente montos pequeños. Con reglas del tutor y evidencia de cumplimiento, la cooperativa escolar se vuelve un punto de pago digital seguro sin hardware nuevo: el cajero usa su celular. Queremos llevar NutriPey a un piloto en una escuela real de la Ciudad de México.
