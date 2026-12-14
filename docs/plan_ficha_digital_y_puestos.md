# Compra sin pulsera, ficha digital y gobierno de los puestos

**Propuesta para el piloto · 14 de diciembre de 2026 · #148**

Una escuela puede empezar con alumnos registrados y puestos autorizados antes de entregar pulseras. La dirección decide qué negocios pueden operar. Cada proveedor conserva el acceso exclusivo al reporte comercial de sus puestos. Cada familia consulta las operaciones de los alumnos que tiene vinculados.

## Alta y separación de responsabilidades

1. La directiva verifica al proveedor y registra el puesto dentro de su escuela con nombre comercial, responsable y ubicación. La solicitud queda pendiente hasta que una persona con permiso de dirección registra su decisión. Se conserva quién la tomó, cuándo y el motivo.
2. Al aprobarlo, la directiva da de alta el puesto e invita a su titular. El proveedor vincula la cuenta receptora y habilita a sus cajeros. La dirección ve el estado administrativo del alta. Cambiar la cuenta receptora o recuperar el acceso comercial requiere una autorización independiente de la dirección.
3. Solo un puesto activo con receptor habilitado puede aceptar nuevas recargas. La suspensión administrativa detiene nuevos cobros y recargas. El historial permanece disponible para el proveedor y las familias en su ámbito. Antes del piloto hay que acordar con cada titular cómo se atenderán los anticipos pendientes y los reembolsos al cerrar un puesto.
4. Cada permiso tiene alcance de escuela o de puesto y se verifica en el servidor. La dirección no puede nombrarse titular, impersonar a un proveedor ni descargar sus cierres. Una titularidad coincidente con un cargo directivo requiere resolución expresa de conflicto de interés antes del alta.

| Persona | Información y acciones permitidas |
| --- | --- |
| Directiva | Padrón de negocios de su escuela, responsable, estado, vigencia y decisiones de alta o suspensión. Reporte administrativo de puestos autorizados. |
| Proveedor titular | Catálogo, precios, cajeros, movimientos, devoluciones y reportes de ventas de los puestos de su titularidad. Un cambio de titular exige definir el acceso a periodos anteriores. |
| Cajero | Abrir la ficha mínima durante la atención, preparar el carrito, confirmar el importe y consultar el resultado de esa operación. Carece de acceso al reporte de ventas del proveedor y al padrón de alumnos en bloque. |
| Tutor | Recargar el puesto elegido y consultar saldo, reglas y movimientos de sus alumnos vinculados. Al elegir receptor ve el nombre del puesto. |
| Alumno | Identificarse en caja por matrícula y PIN o por una pulsera vinculada. Ambos caminos conservan la misma ficha y el mismo anticipo en ese puesto. |

## Entidades y dinero

| Relación | Qué se conserva y qué se debe integrar |
| --- | --- |
| Escuela → alumno → ficha | Una matrícula única por escuela. La ficha es una vista del alumno registrado, no otra cuenta. El alta escolar y el vínculo tutor–alumno preceden al uso. La credencial física es opcional. |
| Escuela → directiva → autorización de puesto | Incorporar la asignación de dirección con alcance escolar y el historial de decisiones administrativas, separados de las transacciones. |
| Proveedor → puesto → cooperativa receptora | Para el piloto se propone asociar cada puesto que cobra de forma independiente con una cooperativa receptora del modelo actual. Un proveedor puede operar varios puestos. Confirmar con los titulares si existen puestos que comparten receptor antes de definir las migraciones. |
| Puesto → operador y catálogo | La sesión fija el puesto autorizado. El catálogo ofrece únicamente sus productos activos. El servidor resuelve precios y cantidades antes de confirmar el débito. |
| Tutor → recarga → anticipo del alumno en el puesto | La recarga lleva la cuenta receptora de la cooperativa. La ficha muestra el saldo disponible allí. Un saldo de $45 en el puesto A y de $8 en B permite una compra de $15 en A. En B se rechaza. Un monedero común entre proveedores requeriría otro acuerdo de liquidación. |
| Compra → detalle → asientos e historial | Una transacción identifica puesto, operador, alumno, partidas y medio de identificación. Alimenta el comprobante familiar y el reporte privado del titular. No guardar el PIN en transacciones, recibos ni logs. |

## Compra sin pulsera en caja

1. El cajero inicia sesión y abre **Compra sin pulsera**. Introduce la matrícula exacta y el alumno ingresa el PIN de forma discreta. El servidor verifica escuela, puesto activo, sesión, credencial y límite de intentos. Una matrícula inexistente o ajena y un PIN erróneo reciben la misma respuesta.
2. Tras verificar la identidad, caja muestra iniciales, grupo, matrícula parcialmente oculta y saldo utilizable en ese puesto. No muestra fotos, diagnósticos, datos bancarios ni compras anteriores. El tutor dispone de una vía de recuperación del PIN fuera de caja. Un olvido del PIN no autoriza al cajero a omitirlo.
3. Caja elige productos y cantidades. Antes de confirmar ve alumno, puesto, partidas y total. Cambiar de alumno, operador o puesto borra la selección y exige nueva identificación.
4. El contrato vigente de cobro espera un token físico. Acordar en Compartido una alternativa para presentar una autorización de caja de corta duración, vinculada en servidor al alumno, operador y puesto. Se invalida al cambiar la ficha. El rechazo o vencimiento deja el saldo intacto. Un reintento del mismo cobro confirmado devuelve el resultado original, incluso si la primera respuesta se perdió.
5. Pagos verifica la autorización y aplica las mismas reglas para ficha y NFC dentro de la transacción con cuenta bloqueada. Recalcula precios, límites, restricciones y saldo en centavos. Registra una sola compra con clave de idempotencia. Caja muestra el resultado y limpia la ficha antes de atender a la siguiente persona. El tutor ve el movimiento y el proveedor ve la venta.

## Privacidad de los reportes

RF-18 contempla estadísticas de productos vendidos y pagos digitales para la escuela. En una escuela con un solo puesto, incluso un agregado escolar puede revelar la actividad del titular. Para el piloto proponemos que dirección vea únicamente altas, vigencias, revisiones de catálogo y cumplimiento documental. Quedan fuera sus importes, cantidades vendidas, tickets, rankings, porcentajes de pago, descargas comerciales y filtros por periodo que permitan reconstruir esas cifras. Ajustar RF-18 y la matriz con la escuela antes de activar reportes. Aplicar el mismo alcance a API, exportaciones, cachés, auditoría administrativa y resúmenes automáticos. Registrar los accesos con identificadores técnicos y fijar con la escuela los plazos de conservación y el procedimiento de baja.

## Secuencia de implementación y criterios de salida

| Orden y responsable propuesto | Entrega | Evidencia para pasar a la siguiente etapa |
| --- | --- | --- |
| 1 · Escuela y titulares, con Producto | Validar alta, receptor por puesto, recuperación de PIN, suspensión, devolución de anticipos y reporte directivo. | Dos puestos de ejemplo y matriz de permisos aprobada por dirección y titulares. |
| 2 · Compartido | Acordar sesión y permisos (#125), credencial alternativa para cobrar, atribución del ingreso y revisión de RF-18 (#28). | Contratos revisados por un agente distinto al autor y aprobación humana. |
| 3 · Pagos e Infraestructura | Migraciones de relaciones nuevas, autorización y auditoría del alta, aislamiento de lecturas, permisos de base y operación de cobro (#10). | Pruebas en PostgreSQL con dos escuelas, dos proveedores y un proveedor con dos puestos. Una clave repetida tres veces produce un solo débito. NFC y ficha simultáneos respetan saldo y tope. Verificar partida doble y reverso. |
| 4 · Campus | Pantallas de alta y suspensión para dirección, gestión del titular, ficha y catálogo de caja (#146, #17), selector de puesto e historial del tutor (#14). | Ensayo de una recarga y una compra sin pulsera. Confirmar que el mismo alumno conserva su saldo al vincularle una pulsera. |
| 5 · Revisión cruzada y piloto | Probar desde las cuentas de cada actor y revisar con una familia, un cajero, dirección y titulares. | Dirección recibe denegación también por URL directa y exportación. El proveedor A no accede a B aunque altere el identificador. Rechazar PIN vencido o bloqueado, alumno ajeno, puesto suspendido, saldo insuficiente y productos restringidos. Ningún rechazo genera débito. |

El [prototipo de ficha #147](https://github.com/rslnt1270/NutriPey_Hackathon_CDMX_2026/pull/147) permite ensayar la atención con datos ficticios. Sus saldos locales y su PIN de práctica no acreditan autenticación ni aislamiento productivos. El piloto con operaciones reales depende de los contratos, pruebas y acuerdos anteriores.

### Referencias del proyecto

- [Modelo y alcance de los anticipos](02_modelo_de_datos.md)
- [Identificación alternativa en caja](03_flujos.md)
- [Requisitos de caja y reportes escolares](01_requisitos.md)
- [Contrato propuesto de sesión del tutor y del operador](https://github.com/rslnt1270/NutriPey_Hackathon_CDMX_2026/pull/127)
