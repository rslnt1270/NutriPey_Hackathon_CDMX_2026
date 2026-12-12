# Sesión del tutor y del operador

Propuesta de #125 para #14 y #8. La [migración de actores](../../db/migrations/20261206_1930_actores.sql) distingue operador, tutor y vínculo tutor–estudiante. Permite que la credencial del operador esté pendiente y todavía carece de un mecanismo de acceso del tutor. El [contrato del ledger](./ledger.md) ya exige que la identidad proceda de la sesión y que el ledger compruebe la autorización vigente al ejecutar cada operación.

## Frontera entre identidad, Campus y Pagos

El servidor verifica la sesión en cada acción que lee información privada o solicita una operación. La interfaz de Campus recibe los datos de la pantalla. El contexto del actor permanece en el servidor.

| Actor verificado | Datos que el servidor entrega al adaptador | Comprobación en el dominio |
| --- | --- | --- |
| Tutor | Identificador interno del tutor autenticado. El alumno y la cooperativa que seleccione la persona son recursos solicitados. | Pagos verifica vínculo vigente y pertenencia del alumno a la cooperativa al crear el QR o consultar saldo. Al consultar una recarga autoriza por su alumno. Configurar reglas requiere además el permiso del vínculo. |
| Operador | Identificador interno del operador y cooperativa a la que pertenece. | Para caja, el ledger verifica el operador activo, su rol, la cooperativa y las reglas de la operación dentro de la transacción. Las operaciones administrativas exigen el permiso correspondiente. |

Un identificador de actor recibido en el cuerpo, una cabecera de cliente, el teléfono de CoDi o una pulsera carecen de valor como prueba de identidad. El adaptador entrega exclusivamente el actor verificado a las funciones del dominio. La sesión simulada de #83 se resuelve en su fuente de demostración, aislada del adaptador real.

Una sesión ausente, vencida o revocada da HTTP 401 en las rutas protegidas y un resultado de sesión inválida en las acciones del servidor. Con sesión válida y vínculo, cooperativa o rol insuficientes, la ruta usa HTTP 403 y el error de autorización del contrato. La respuesta evita distinguir un recurso ajeno de uno inexistente. Las lecturas privadas usan `Cache-Control: private, no-store`, se excluyen del almacenamiento offline y el panel limpia los datos al cambiar de sesión.

Para una aplicación web basada en cookies, la propuesta exige HTTPS, cookie de sesión limitada al host con `Secure`, `HttpOnly` y política `SameSite` compatible con el acceso elegido. El servidor rota el identificador al autenticar y al elevar privilegios e invalida la sesión al cerrar. Cada mutación autenticada verifica su protección CSRF antes de llamar al dominio. Los registros excluyen credenciales, cookies, identificadores de sesión en claro y datos de menores. [Gestión de sesiones de OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) y [prevención de CSRF](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html).

## Decisiones para el responsable de #14 y la cooperativa

| Decisión abierta | Resultado necesario antes de implementar |
| --- | --- |
| Alta y primer administrador | Nombrar quién verifica la identidad del tutor, quién confirma su vínculo con el alumno y quién habilita al primer administrador y a cada cajero. Registrar la evidencia mínima y su plazo de conservación. |
| Credencial de acceso | Elegir un mecanismo disponible para las familias y terminales de la cooperativa. Acordar cómo se vincula el identificador autenticado al actor local, cómo se evita un segundo alta para la misma identidad y qué ocurre en equipos compartidos. |
| Recuperación y baja | Definir quién puede recuperar el acceso, qué prueba solicita y cómo revoca las sesiones anteriores. Precisar la actuación ante una terminal perdida o un operador dado de baja. |
| Caducidad y persistencia | Fijar valores de inactividad y duración absoluta por perfil, política de sesiones simultáneas y almacenamiento que permita invalidarlas entre instancias y después de reiniciar. |
| Responsables y rutas | Acordar el módulo de identidad y sus rutas en un issue dedicado. Pagos prepara las migraciones que requiera el mecanismo aprobado. Infraestructura concede los permisos mínimos en su PR. Campus implementa el acceso y los adaptadores. |

La elección de una credencial requiere prever el alta y recuperación dentro del alcance de la [decisión vigente sobre mensajería externa](../05_auditoria_y_decisiones.md). El teléfono que existe para CoDi push tiene otro propósito. Registrar las decisiones en este contrato antes de conectar la fuente real.

## Aceptación de la implementación posterior

Utilizar dos cooperativas ficticias, dos tutores con vínculos diferentes y operadores con roles distintos. Ejecutar las pruebas con la ruta o acción utilizada por el navegador y con la base de pruebas. El doble de pey registra cuántas llamadas recibe.

| Caso | Resultado verificable |
| --- | --- |
| Alta autorizada y repetida | Una misma identidad verificada se vincula al mismo actor. Un alta sin autorización de la cooperativa carece de vínculo y privilegios. |
| Sesión válida de tutor | Solo se listan alumnos con vínculo vigente. El QR de prueba y su consulta corresponden al alumno seleccionado. La ruta deriva el tutor de la sesión. |
| Recurso ajeno o vínculo revocado | La siguiente consulta de saldo o de recarga devuelve el resultado de autorización acordado. Una solicitud de QR rechazada deja cero recargas nuevas y cero llamadas a pey. |
| Operador activo y baja | Caja autoriza al cajero dentro de su cooperativa. Tras desactivarlo, la siguiente operación se rechaza sin cargos. Un cajero carece de acceso a funciones de administrador. |
| Ausencia, cierre y expiración | La sesión anterior deja de servir en otra pestaña o instancia. Sesiones demo, vencidas y anónimas fallan antes de solicitar una operación real. La interfaz vuelve al acceso y limpia el estado privado. |
| Cambio de actor y terminal compartida | Iniciar la sesión de otra persona y volver atrás conserva el aislamiento del saldo y del historial. La identidad anterior nunca se reutiliza para una nueva operación. |
| Protección de mutaciones | Una petición que no cumple las condiciones CSRF del mecanismo acordado se rechaza sin efectos. La petición legítima del mismo navegador continúa funcionando. |
| Recuperación y reinicio | Una recuperación invalida las sesiones antiguas según la política acordada. La revocación continúa vigente tras reiniciar la aplicación. |

El PR del adaptador real enlazará las decisiones aprobadas y la salida de estas pruebas. La demostración de acreditación real y su correlación contable se sigue por separado en #8 y #12.
