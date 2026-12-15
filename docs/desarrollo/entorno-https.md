# Preparación de HTTPS de integración — #30

Estado al 8 dic 2026: integración en AWS al commit `d7b64bb`, HTTPS público
verificado, seis migraciones aplicadas y secretos de API/webhook instalados.
Webhook sin firma o con firma inválida: 401. Falta verificar la acreditación
automática de un pago real; #30 permanece abierto.
Rutas dedicadas: `infrastructure/entorno-inicial/` y este documento. Reutiliza la
imagen del Dockerfile fusionado en #19 sin modificar el Compose de desarrollo.
No altera la demo de Pages ni `nutripey.y4ga.app`.

## Diseño y requisitos pendientes

Una EC2 con Docker Engine y Compose v2: Caddy termina TLS, Next.js atiende solo
health/webhook desde el proxy y PostgreSQL 18 persiste en volumen privado.
No ofrece alta disponibilidad; perder la EC2/disco puede perder datos. Respaldo y
restauración verificada (#23), operación final y posible RDS (#11) siguen pendientes.
No usar con familias reales mientras esos controles no estén resueltos.

Antes de crear recursos, registrar en #30:

- Cuenta AWS, región y recursos reutilizables, obtenidos mediante inventario de
  solo lectura por la persona autorizada. No se consultaron credenciales locales.
- Tipo de EC2/arquitectura compatible con la imagen, AMI, EBS cifrado, tamaño y
  persistencia al terminar instancia; VPC/subred y rol mínimo para operar.
- Presupuesto aprobado: precio EC2 por hora × horas encendidas + EBS por GB/mes
  + IPv4 pública por hora + transferencia + snapshots + DNS/registro de imágenes.
  Consultar [AWS Pricing Calculator](https://calculator.aws/); no se presume que
  los 80 créditos cubran esos rubros. Aún no existe una estimación monetaria.
- Subdominio exclusivo de integración y acceso autorizado a DNS. A/AAAA deben
  apuntar solo a esta instancia; no publicar AAAA si no funciona IPv6.
- Security group: entrada pública TCP 80/443; sin 3000 ni 5432. Administración
  restringida mediante SSM o SSH desde IP autorizada; salida HTTPS/DNS necesaria.
- Digest aprobado de las tres imágenes y SHA fusionado de aplicación; PostgreSQL
  debe corresponder a `postgres:18.6-bookworm`, con el formato de volumen de v18.
- Secretos de integración fuera de Git: PEY_API_KEY, PEY_WEBHOOK_SECRET,
  PEY_BANK_ACCOUNT_ID, SESSION_SECRET, CRON_SECRET y contraseña PostgreSQL.
  Usar una API key exclusiva; no cambiar el webhook de otra instalación.

## Preparación y arranque (solo tras aprobar destino y despliegue)

Construir/publicar la imagen del commit fusionado mediante el Dockerfile existente.
Anotar SHA y digest. Las imágenes de Caddy y PostgreSQL también deben seleccionarse
por digest (`repositorio@sha256:...`); no usar `latest`. No se ejecuta build en EC2.

Crear fuera del repo `/etc/nutripey/integration.env`, propiedad del operador,
permisos 0600, a partir de `.env.example` de esta carpeta. Completar dominio sin
esquema/ruta/puerto, los tres digests y contraseña hexadecimal aleatoria. La
configuración exige valores pero no valida su formato: revisarlos antes de arrancar.
`APP_ENV_FILE` es una ruta absoluta a un segundo archivo 0600 con los secretos
aplicables de la `.env.example` raíz. Docker/administradores del host pueden leer
env vars: restringir acceso al daemon y al host. No adjuntar `inspect`, `config`
renderizado, cuerpos HTTP ni archivos secretos al PR.

Desde la raíz del checkout del SHA aprobado, en una shell Bash:

```bash
compose=(docker compose --project-name nutripey-integration \
  --env-file /etc/nutripey/integration.env \
  -f infrastructure/entorno-inicial/compose.yaml)
"${compose[@]}" config --quiet
"${compose[@]}" pull
"${compose[@]}" run --rm --no-deps proxy caddy validate --config /etc/caddy/Caddyfile
"${compose[@]}" up -d db
"${compose[@]}" exec -T db psql -U nutripey -d nutripey -c 'SELECT 1'
# Aplicar migraciones revisadas del release con la herramienta de Pagos.
# DETENER aquí si todavía no existe esa herramienta o faltan migraciones.
# Aplicar roles-bd.md y asignar APP_DATABASE_PASSWORD antes de arrancar app.
"${compose[@]}" up -d --no-build
"${compose[@]}" ps
```

La configuración standalone no publica app ni DB al host. La red `database` es
interna; app comparte `frontend` con proxy para acceso saliente a pey. Caddy conserva
certificados en `caddy-data` y obtiene/renueva TLS cuando DNS y 80/443 funcionan.
No tiene access logs habilitados; sus diagnósticos operativos y stdout de app/DB
persisten con rotación acotada. Auditar que app no emita secretos, firmas, cuerpos
o datos de menores antes de conectar pey; desactivar access logs no sanea esos logs.

## Verificación y condiciones para habilitar pey

Con `INTEGRATION_ORIGIN` configurado como el origen HTTPS aprobado:

```bash
curl --fail --silent --show-error "$INTEGRATION_ORIGIN/api/health"
curl --silent --show-error --output /dev/null --write-out '%{http_code}\n' \
  -X POST -H 'Content-Type: application/json' --data '{}' \
  "$INTEGRATION_ORIGIN/api/webhooks/pey"
```

Nunca usar `curl -k`. Exigir certificado válido, salud 200 y webhook 401. Un 404
indica implementación ausente y **no es éxito**. `/api/health` actual solo verifica
HTTP: aún falta readiness de DB en el carril correspondiente. #9 debe probar que
firmas ausentes/inválidas se rechazan sin escribir, y firma válida se verifica
sobre cuerpo crudo; #5 debe confirmar cuenta ACTIVE y credenciales. Este proxy no autentica ni reemplaza al handler.
El `SELECT 1` anterior prueba DB por separado, no conexión desde Next.js.
`pg` ya es dependencia de producción, pero la app actual aún no ejecuta consultas
de negocio. Pagos debe comprobar la conexión mediante el cliente real dentro de
la imagen cuando implemente las rutas; tener la dependencia no prueba ese flujo.

Antes de registrar el webhook, adjuntar resultados de #5/#9, conectividad
Next→DB y persistencia tras recrear contenedores en un entorno desechable.
Después, registrar la URL del subdominio elegido en pey y verificar un pago de
$0.01 según la guía `.claude/skills/deploy-check/SKILL.md`; no copiar su dominio
histórico de demo. No enviar dinero ni registrar webhook desde estos artefactos.
Las demás rutas devuelven 404: recargas se prueban por el mecanismo autorizado de
Pagos; exponer UI/API adicionales requiere revisar explícitamente el proxy.

La app usa `nutripey_app`; seguir [roles PostgreSQL](roles-bd.md) para la
transición del propietario y las credenciales. No conectar Next.js como `nutripey`.

## Parada, actualización y recuperación

Mantener siempre `--project-name nutripey-integration`: identifica los volúmenes.
`"${compose[@]}" down` conserva volúmenes. Nunca usar `down --volumes` con datos.
Cambiar POSTGRES_PASSWORD no rota una base inicializada: coordinar rotación en DB.
Antes de actualizar, respaldo verificable y migraciones compatibles. Para rollback,
restaurar APP_IMAGE al digest anterior compatible y ejecutar
`"${compose[@]}" up -d --no-build app`; no revertir migraciones con datos automáticamente.
Registrar digest, fecha, migraciones y evidencia saneada, sin identificadores sensibles.

## Pruebas locales de esta preparación

`python3 infrastructure/entorno-inicial/verificar.py` (requiere PyYAML) comprueba
puertos, aislamiento, persistencia declarada, orden de salud y ausencia de secretos
por defecto. Son pruebas estáticas: no acreditan arranque, TLS, conectividad,
restauración ni firma webhook. Compose y Caddy se validan realmente con los comandos
anteriores cuando haya Docker e imágenes aprobadas. No se requiere instalar AWS CLI.

Referencias: [Caddy en Docker](https://caddyserver.com/docs/running#docker-compose),
[HTTPS automático](https://caddyserver.com/docs/automatic-https),
[logs optativos](https://caddyserver.com/docs/caddyfile/directives/log),
[Docker local del proyecto](docker.md).

## Evidencia de actualización — 7 diciembre 2026 (#30)

Corte histórico de esta primera sesión: autorizada por el usuario; las pruebas
con CLABE estaban pendientes. Los avances posteriores constan abajo y en #5.
Se reactivó la EC2 existente de integración en `us-east-2`, sin crear cómputo,
volúmenes ni cambiar la demo de Pages. La instancia encendida vuelve a consumir
EC2. Se instaló `PEY_API_KEY` en `/etc/nutripey/app.env`, permisos 0600, sin
imprimir el valor ni enviarlo a Git. Esto verifica instalación, no autenticación
contra pey ni habilitación de una cuenta bancaria.

Release de aplicación: `7b23e6957e85379912680f5fe885fcd3c63e5544`, fusionado y con
CI verde. Imagen construida localmente con el Dockerfile existente, formato
Docker para conservar HEALTHCHECK y afinidad máxima de dos CPU. No se construyó
en EC2. El archivo transferido se comprobó por SHA-256 antes de importarlo:

- Archivo Docker: `b137522901fefe028b6533567e19fba189eaccdfca6b62d5e13bfeb4742651ee`.
- ID local Podman: `sha256:1fab510d8b2513822317bae65e4e85bfa10476c842f69a7dce5f79ae85bfa07f`.
- ID importado por Docker: `sha256:137504fb6d1769f8558c67da88ae4eccc97294fc4a46b3c58cf52fd7114f130b`.

`APP_IMAGE` quedó fijada al ID importado; no es un digest de registro. Esta entrega
usa `docker load` y `up --pull never`, no el paso `pull` de la receta general.
Se conserva la imagen anterior `nutripey-app:d8ef800` para rollback de aplicación.

Antes de migrar se creó un dump privado en
`/opt/nutripey/respaldo-30-20261207T144200Z`, se restauró en una base temporal y
se ensayaron allí las cuatro migraciones pendientes y `roles.sql`. El ensayo
terminó correctamente y se eliminó solo esa base temporal. Después se aplicaron
los mismos archivos fusionados, con `SET ROLE nutripey_migracion`, al entorno:

- `20261125_2340_transacciones_asientos.sql`
- `20261205_0030_intencion_auditoria.sql`
- `20261205_0130_recargas_webhook.sql`
- `20261206_1930_actores.sql`

Se reaplicaron los permisos y se registraron los hashes en
`/opt/nutripey/MIGRACIONES.log`. No se cambiaron migraciones ni datos de negocio.

Verificación posterior:

```text
Tablas: 16
Tablas sin SELECT app: 0
Propietarios: nutripey_migracion
Rol autenticado por TCP: nutripey_app
/api/health 200
/api/webhooks/pey 404
API key presente: true; rol configurado: nutripey_app
Conexión TCP app→DB: OK
app: healthy; db: healthy; proxy: running
Pruebas estáticas de infraestructura: 4/4 OK
Enlaces internos: todos válidos
```

La prueba TCP desde app comprueba red; la autenticación se probó por separado con
psql y el rol restringido. No equivale a una consulta de negocio desde Next.js.
En ese corte el webhook daba 404: no era una prueba de firma satisfactoria.
Esta sesión no registró webhook, creó cobros ni probó CLABEs. En ese momento
#70 no estaba fusionado; ahora está incluido en el despliegue de #9 descrito abajo.

## HTTPS y webhook operativos — 8 diciembre 2026

Actualización tras la revisión cruzada de Claude en PR #71:

- HTTPS público verificado directamente el 8 diciembre, con validación normal del
  certificado y resolución DNS, sin `--resolve` ni desactivar TLS: salud 200.
- La [evidencia de #5](https://github.com/rslnt1270/NutriPey_Hackathon_CDMX_2026/issues/5#issuecomment-7499261861)
  registra API key válida, cuenta ACTIVE y un QR de $0.01 pagado. Es evidencia
  de la integración pey previa; no acredita por sí sola el flujo del webhook.
- #70/#72 y los PR #73/#74 están fusionados. Claude desplegó `d7b64bb` antes
  de esta sesión, sin migraciones nuevas; su evidencia está en #30.
- Imagen importada documentada por Claude:
  `sha256:febf1a2aad67385285a4c2bc3d24fc4fccd943f81f28477a6b0d98304332f089`.
  Respaldo de BD previo: `/opt/nutripey/respaldo-9-20261208T063845Z`.
  Configuración de rollback: `/etc/nutripey/integration.env.antes-d7b64bb`.
- Según el traspaso del usuario, Claude registró el webhook en el portal y guardó
  `PEY_WEBHOOK_SECRET` localmente. En esta sesión se instaló ese valor en
  `/etc/nutripey/app.env`, 0600, mediante stdin cifrado por SSH, sin imprimirlo.
- Antes de sustituir el archivo se creó copia privada 0600:
  `/etc/nutripey/app.env.backup-webhook-20261208T071301Z`.
  Solo se recreó app; su estado es healthy. Se comprobó que el secreto cargado
  coincide con el local mediante hashes que no se publicaron.
- Se abrió SSH temporal solo a la IP actual /32 y se retiró la regla en `finally`.
  La regla administrativa previa de otra IP no fue modificada. Esa regla ya
  existía al comenzar la sesión del 7 diciembre; no fue creada por PR #71.

Pruebas públicas sin eventos de pago:

```text
GET  /api/health                         200 OK
GET  /api/webhooks/pey                   405 OK (solo POST)
POST /api/webhooks/pey sin firma         401 OK
POST /api/webhooks/pey firma inválida    401 OK
```

No se generó un secreto nuevo, no se cambió la API key y no se hizo un pago.
Falta una recarga real correlacionada con el ledger para comprobar acreditación
por webhook e idempotencia de extremo a extremo. No afirmar que un 5xx garantiza
reintentos ilimitados o ausencia de pérdida; conciliación (#16) sigue pendiente.
Las cabeceras de seguridad propuestas y la medición de latencia quedan para
infraestructura/endurecimiento; no se cambió Caddy en este PR documental.

## Evidencia de despliegue de la demo Caja y Escuela — 14 diciembre 2026 (#30)

Se desplegó `main` al commit `9e7b9d7` (fusión de #156, que incluye #83, #95, #141,
#143, #153 y #154) como **contenedor demo independiente**, sin tocar la app de
integración, su base de datos ni el proxy de pey. Autorizado por la persona
responsable; aprobaciones de #156 por una segunda persona y de #83/#95 por la cuenta
del autor de las demás PR, con el alcance dicho en cada revisión.

- Imagen construida localmente con Podman (`--format docker`) desde una exportación
  limpia del commit (`git archive`), sin directorios sin versionar. No se construyó
  en EC2. Se extrajo el `/app` standalone y se transfirió como tar por SSH.
- SHA-256 del tar transferido, comprobado en el host antes de extraerlo:
  `94682ff68792cf9410c3d3c6be2c8633fd4666956d98ec727bec7102eba23f6f`.
- Directorio de solo lectura `/opt/nutripey/demo-9e7b9d7`. Contenedor
  `nutripey-demo-9e7b9d7` sobre la imagen runtime `febf1a2aad67` (la de `d7b64bb`),
  red `nutripey-integration_frontend`, `NUTRIPEY_MODO_DEMO=1`, sistema de archivos
  de solo lectura, `--cap-drop ALL`, `no-new-privileges`, 256 MB, 0.6 CPU,
  128 procesos. Sin variables de entorno de base de datos, pey ni sesión.
- Sin migraciones ni cambios de datos. Sin respaldo nuevo: no se tocó la base.
- Caddy del host (que difiere del `Caddyfile` del repositorio): rutas `/tutor`,
  `/caja`, `/escuela` y `/_next/static/*` hacia el contenedor nuevo; `/api/health` y
  `/api/webhooks/pey` siguen en `app`; el resto responde 404. Respaldo previo:
  `/opt/nutripey/Caddyfile.antes-demo-9e7b9d7`. Se validó la configuración antes de
  aplicarla y se recargó sin reiniciar el proxy.
- SSH: regla temporal de entrada TCP 22 solo a la IP de quien operó, creada y
  retirada en la misma sesión (`sgr-0bf16ad6d6ff19699`); se comprobó que la conexión
  ya expira. La regla administrativa previa de otra IP no se modificó.

Prueba de humo pública, con certificado válido y sin `-k`:

```text
GET  /api/health                  200
GET  /tutor                       200
GET  /caja                        200
GET  /escuela                     200
POST /api/webhooks/pey sin firma  401
GET  /api/webhooks/pey            405
GET  /api/recargas                404 (no expuesta)
```

Recorrido en navegador sobre la URL pública: una compra simulada de $8.00 en Caja
pasó a «Aprobado» (saldo $65.00 → $57.00) y Escuela mostró $8.00 en ventas y en
Fruta, en otra pestaña y sin recargar. «Reiniciar demo» volvió a $0.00.

**Rollback.** Restaurar `Caddyfile.antes-demo-9e7b9d7` en `/opt/nutripey/Caddyfile`
escribiendo sobre el mismo archivo (el bind mount depende del inode, no usar `mv`) y
ejecutar `caddy reload` en el contenedor del proxy. Tras ese despliegue se retiraron
los contenedores `nutripey-demo-tutor-5c8cfcf` y `-dd7b3e5`; sigue en ejecución
`nutripey-demo-tutor-bdca386`.

**No verificado:** NFC ni Android reales; una recarga real de $0.01 acreditada por
webhook (sigue pendiente en #30); latencia. Caja y Escuela son simuladas: guardan sus
datos solo en `localStorage` del navegador, sin ledger ni dinero. El ledger y el
webhook siguen sin probarse de extremo a extremo.

## Evidencia de despliegues posteriores de la demo — 14 y 15 diciembre 2026 (#30, #162)

Mismo procedimiento que el despliegue de `9e7b9d7`: imagen construida con Podman
desde `git archive` del commit, tar transferido por SSH y comprobado con SHA-256,
contenedor de solo lectura con `NUTRIPEY_MODO_DEMO=1` en la red
`nutripey-integration_frontend`, respaldo y validación de Caddy antes de recargar, y
regla SSH temporal creada y retirada en la misma sesión. La app de integración, su
base de datos y el webhook no se tocaron. Sin migraciones.

| Commit de `main` | Qué incluye | Contenedor | SHA-256 del tar | Respaldo de Caddy |
| :--- | :--- | :--- | :--- | :--- |
| `2d3e0b9` (14 dic) | #145 (carga con marca), #158 (registro anterior), #159 (carril `src/lib`) | `nutripey-demo-2d3e0b9` | `6622605630eb511f21a6469ddd751452dcd07d71d82fb0560bbf00b6abe8ae0b` | `Caddyfile.antes-demo-2d3e0b9` |
| `b89c355` (15 dic) | #161: el recuadro del QR solo se dibuja con una recarga pendiente (#160) | `nutripey-demo-b89c355` | `f5ffca0a34e321c218bd4c791f13c1acd1b013b82ca14a07cabaea819813a482` | `Caddyfile.antes-demo-b89c355` |

Reglas SSH temporales de estas sesiones: `sgr-04ad2629e71df11be` y
`sgr-0894848f26934b3cc` (14 dic) y `sgr-06243f38571c4091c` (15 dic). Todas retiradas;
solo queda la regla administrativa previa.

Prueba de humo pública tras `b89c355`:

```text
GET  /api/health                  200
GET  /tutor                       200
GET  /caja                        200
GET  /escuela                     200
POST /api/webhooks/pey sin firma  401
GET  /api/webhooks/pey            405
GET  /api/recargas                404 (no expuesta)
```

Recorrido en navegador sobre la URL pública: en `/tutor` se generó el QR simulado de
$100.00 y «Simular pago (demo)» llevó el saldo de $45.00 a $145.00 con el mensaje
«Recarga de $100.00 acreditada» y sin recuadro vacío.

**Rollback.** Al terminar el despliegue del 15 de diciembre seguían en ejecución
`nutripey-demo-2d3e0b9` y `-9e7b9d7` (según `docker ps` en esa sesión). Para volver, restaurar el respaldo de Caddy indicado (`Caddyfile.antes-demo-b89c355`)
sobre `/opt/nutripey/Caddyfile` sin `mv` y ejecutar `caddy reload`.

**No verificado:** NFC ni Android reales; una recarga real de $0.01 acreditada por
webhook (sigue pendiente en #30); latencia. La demo es simulada y no mueve dinero.
