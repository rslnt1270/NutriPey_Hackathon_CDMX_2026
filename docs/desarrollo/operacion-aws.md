# Operación de AWS — #11

Estado al 10 dic 2026. Describe el entorno de integración que existe hoy; no es
una arquitectura de producción con familias reales. La instalación y la evidencia
de despliegue están en [entorno HTTPS](entorno-https.md) (#30, PR #71).

**Cómo se obtuvo.** Inventario de solo lectura con AWS CLI, con el usuario IAM
del responsable, el 10 dic 2026. No se creó, modificó ni borró ningún recurso, no
se abrieron puertos ni se entró por SSH. Ese usuario no tiene permiso para leer
presupuestos, AWS Backup, DLM, RDS, CloudWatch Logs, CloudTrail, ECR, SSM, Route 53,
KMS ni la API de precios. Lo que depende de esos servicios se marca
**no verificado**. Lo que viene del PR #71 se marca como tal: es evidencia de
otra sesión, no se repitió aquí.

## 1. Arquitectura desplegada

```mermaid
flowchart LR
    I["Internet"] -->|"TCP 80/443"| C["Caddy: TLS, solo /api/health y /api/webhooks/pey"]
    C --> A["Next.js (imagen importada)"]
    A -->|"red interna database"| D["PostgreSQL 18 en volumen Docker"]
    A -->|"HTTPS saliente"| P["api.pey.mx"]
    D -.-> R["pg_dump en /opt/nutripey (mismo disco)"]
```

| Elemento | Valor observado | Fuente |
| :--- | :--- | :--- |
| Región / zona | `us-east-2` (Ohio), una sola zona `us-east-2a` | CLI |
| Cómputo | 1 EC2 `t3.small` x86_64, encendida, Ubuntu 24.04 (AMI de Canonical, nov 2026) | CLI |
| Créditos de CPU | `unlimited`: el exceso sobre la línea base se cobra | CLI |
| Disco | 1 EBS gp3 de 20 GB, cifrado, 3000 IOPS / 125 MB/s; sobrevive si se termina la instancia | CLI |
| Red | VPC por defecto, subred pública, IPv4 elástica asociada, sin IPv6 | CLI |
| Security group | Entrada 80 y 443 desde cualquier IPv4; 22 desde una /32 etiquetada "admin"; salida sin restricción. 3000 y 5432 cerrados | CLI |
| Metadatos | IMDSv2 obligatorio | CLI |
| Rol IAM de instancia | Ninguno: no hay SSM ni agente de CloudWatch posible | CLI |
| Protección contra terminación | Desactivada | CLI |
| Monitoreo | Básico (5 min); sin alarmas para esta instancia | CLI |
| Contenedores | `proxy` (Caddy), `app` (Next.js), `db` (PostgreSQL 18.6) con Compose v2 | PR #71, no verificado hoy |
| Base de datos | Dentro de la misma EC2, red Docker interna, sin puerto publicado | Compose + SG; contenedores no verificados hoy |
| Snapshots EBS del volumen de NutriPey | Ninguno | CLI |
| RDS | No verificado (sin permiso de lectura) | — |

La cuenta tiene además otras tres EC2 apagadas, de otros proyectos, en la misma
VPC. No forman parte de NutriPey; se mencionan solo por su costo (§8).

**Puntos únicos de fallo:** la instancia, su zona y su disco. Si se pierde el
volumen, se pierden la base y los respaldos locales. No hay alta disponibilidad y
la spec no la promete.

## 2. Despliegue

Procedimiento seguido el 7 y 8 dic (PR #71); no se ejecutó en esta sesión.

1. La imagen se construye fuera de la EC2, desde el commit fusionado con CI verde,
   con el `Dockerfile` del repo (formato Docker, para conservar `HEALTHCHECK`).
2. Se exporta con `docker save`, se calcula su SHA-256, se transfiere y se
   comprueba el hash en la EC2 antes de `docker load`.
3. Respaldo de la base (§4) antes de tocar nada.
4. Se fija `APP_IMAGE` en `/etc/nutripey/integration.env` al ID importado y se
   guarda una copia del archivo anterior para el rollback.
5. Si hay migraciones, se aplican ahora (§3).
6. Se recrea solo la app:
   `docker compose --project-name nutripey-integration --env-file /etc/nutripey/integration.env -f infrastructure/entorno-inicial/compose.yaml up -d --no-build --pull never --no-deps app`
7. Healthcheck (§5) y registro de SHA, ID de imagen, migraciones y fecha.

El acceso administrativo es por SSH. El PR #71 abrió el puerto 22 a una /32
temporal y lo cerró al terminar. Además existe una regla /32 permanente,
anterior a esa sesión (§9).

## 3. Migraciones (manual, con psql)

No hay herramienta automática ni tabla de control. Las migraciones de
`db/migrations/` se aplican una vez, en orden de nombre, según
[migraciones](migraciones.md) y [roles PostgreSQL](roles-bd.md):

1. Respaldo y ensayo: `pg_dump`, restaurar en una base temporal, aplicar allí las
   migraciones pendientes y `infrastructure/postgres/roles.sql`, y eliminar
   solo esa base temporal.
2. Aplicar sobre la base real, como `nutripey_migracion`:
   `psql -X -v ON_ERROR_STOP=1 -f db/migrations/<archivo>.sql`.
   Cada archivo trae su propio `BEGIN`/`COMMIT`; no envolverlo en otra transacción.
3. Como administrador, reaplicar `roles.sql`. Si queda alguna tabla sin `SELECT`
   para la app, el script aborta.
4. Registrar nombre y SHA-256 de cada archivo en `/opt/nutripey/MIGRACIONES.log`.

Seis migraciones aplicadas al 7 dic, según el PR #71. Las migraciones son de
avance: no se revierten con datos reales. Un error se corrige con una migración
nueva.

## 4. Respaldos y restauración

**Hoy:** solo hay dumps lógicos manuales, previos a cada cambio, en
`/opt/nutripey/respaldo-*`, dentro del mismo volumen que la base. El 7 dic se
restauró uno en una base temporal como ensayo de migración (PR #71). No hay copia
fuera de la instancia, ni snapshots EBS del volumen, ni programación. No se pudo
verificar si existe un plan de AWS Backup o DLM: falta el permiso de lectura,
pero ningún snapshot del volumen lo indica. RPO y RTO están sin definir (#23).

**Respaldo manual:**

```bash
compose=(docker compose --project-name nutripey-integration \
  --env-file /etc/nutripey/integration.env -f infrastructure/entorno-inicial/compose.yaml)
destino=/opt/nutripey/respaldo-$(date -u +%Y%m%dT%H%M%SZ)
umask 077
"${compose[@]}" exec -T db pg_dump -U nutripey -d nutripey -Fc > "$destino.dump"
sha256sum "$destino.dump" > "$destino.sha256"
```

**Restauración ensayada** (en una base temporal, nunca sobre la real):

```bash
"${compose[@]}" exec -T db createdb -U nutripey nutripey_restauracion
"${compose[@]}" exec -T db pg_restore -U nutripey -d nutripey_restauracion --no-owner < "$destino.dump"
# Comparar conteos de filas y que los saldos se reconstruyan desde los asientos.
"${compose[@]}" exec -T db dropdb -U nutripey nutripey_restauracion
```

**Restauración real** (pérdida de la base): detener `app`, recrear la base vacía,
`pg_restore`, reaplicar `roles.sql`, arrancar `app` y verificar. Los pagos
recibidos después del dump se recuperan con la consulta a pey o el conciliador (#16,
pendiente). Este procedimiento **no se ha probado** de punta a punta.

**Pérdida de la instancia o del disco:** sin snapshot ni copia externa, hoy no hay
recuperación posible. Ver pendientes en §9.

## 5. Healthcheck

| Nivel | Qué prueba | Qué no prueba |
| :--- | :--- | :--- |
| `GET /api/health` → 200 | Caddy, TLS y que Next.js responde | La base: devuelve `{status:"ok"}` sin consultarla |
| `HEALTHCHECK` de la imagen y `pg_isready` de `db` | Procesos vivos; Compose solo arranca `app` cuando `db` está sana | Conexión de la app como `nutripey_app` |
| `POST /api/webhooks/pey` sin firma → 401 | Que el handler rechaza lo no firmado | Acreditación de un pago real |

Comandos y criterios en [entorno HTTPS](entorno-https.md#verificación-y-condiciones-para-habilitar-pey).
Nunca usar `curl -k`. Última verificación pública: 8 dic (PR #71); hoy no se
repitió. Readiness con consulta a la base: pendiente del carril Pagos.

## 6. Rollback

- **Aplicación:** volver a poner en `APP_IMAGE` el ID anterior (la imagen previa se
  conserva cargada en la EC2) o restaurar la copia de `integration.env`, y repetir
  el paso 6 de §2. Solo vale si el esquema sigue siendo compatible con esa versión.
- **Base:** no se revierten migraciones. Si una migración dañó datos, se restaura
  el dump previo (§4) tras decidirlo con la otra persona, y se reconcilian con pey
  los pagos posteriores.
- **Secretos:** las copias `app.env.backup-*` permiten volver al valor anterior.

## 7. Secretos y registro

**Dónde viven los secretos** (sin valores; ninguno está en Git):

| Secreto | Ubicación |
| :--- | :--- |
| `PEY_API_KEY`, `PEY_WEBHOOK_SECRET`, `PEY_BANK_ACCOUNT_ID`, `SESSION_SECRET`, `CRON_SECRET` | `/etc/nutripey/app.env`, permisos 0600, cargado por `env_file` |
| `POSTGRES_PASSWORD`, `APP_DATABASE_PASSWORD` | `/etc/nutripey/integration.env`, 0600 |
| Contraseña de `nutripey_migracion` | `.pgpass` 0600 del operador, fuera del contenedor `app` |
| Copias anteriores | `/etc/nutripey/*.backup-*` y `integration.env.antes-*`, 0600 |
| Llave SSH y `.env` local de quien opera | Equipo del operador |

No se usa Secrets Manager ni Parameter Store, y la instancia no tiene rol para
leerlos. Quien tenga root o acceso al daemon Docker en la EC2 puede leer todos
los secretos.

**Registro sin datos sensibles:**

- Caddy no tiene access logs, así que URLs, cabeceras y cuerpos no se escriben.
- `app`, `db` y `proxy` usan el driver `local` con 3 archivos de 10 MB por
  contenedor. Los logs se quedan en el host y no se envían a CloudWatch.
- Revisión estática de `src/` (10 dic): los `console.*` del cliente y del
  webhook de pey registran solo el nombre del error, el primer segmento de la ruta,
  el estado HTTP, el tipo de error y el `requestId` de pey. No registran cuerpo,
  firma, secreto, CLABE, nombres ni alergias. Cualquier `console.*` nuevo debe
  mantener esa regla.
- Los logs de PostgreSQL pueden incluir el texto SQL de un error. Las
  migraciones no llevan datos de menores, pero es **no verificado** que la
  configuración por defecto no registre parámetros en otros casos.

## 8. Costos mensuales estimados

Fuente: AWS Price List API pública, oferta `us-east-2`, consultada el 10 dic 2026
(`https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/<servicio>/current/us-east-2/index.json`;
publicación EC2 del 9 dic, VPC del 4 dic, RDS del 8 dic). Precios on demand en
USD, mes de 730 h, sin impuestos. No se pudo leer la facturación real ni el saldo
de los créditos (**no verificado**).

| Concepto | Tarifa | USD/mes |
| :--- | :--- | ---: |
| EC2 `t3.small` Linux, 24×7 | $0.0208/h | 15.18 |
| EBS gp3 20 GB (IOPS y throughput base incluidos) | $0.08/GB-mes | 1.60 |
| IPv4 pública en uso | $0.005/h | 3.65 |
| **Subtotal NutriPey encendida** | | **20.43** |
| Créditos T3 `unlimited`, si la CPU pasa la línea base | $0.05/vCPU-h | variable |
| Snapshots EBS diarios (si se adoptan), cota alta: 20 GB | $0.05/GB-mes | ≤ 1.00 |
| Transferencia saliente (webhooks y API, KB por evento) | — | ≈ 0, no verificado |
| NutriPey apagada (EBS + IPv4 ociosa) | | 5.25 |

Alternativa evaluada para separar la base: RDS PostgreSQL `db.t4g.micro` Single-AZ
($0.016/h = 11.68) + 20 GB gp3 ($0.115/GB-mes = 2.30) ≈ **$13.98/mes** adicionales.
Esa cifra no incluye el respaldo excedente ni el cambio de la app a otra red. Una
instancia Single-AZ tampoco da alta disponibilidad. La decisión es de #11 y queda
pendiente de la persona responsable (§9).

Otros recursos de la cuenta, ajenos a NutriPey: tres EC2 apagadas con 36 GB de EBS
(≈ $2.88), una IPv4 elástica asociada a una instancia apagada (≈ $3.65) y cuatro
snapshots de 56 GB (≈ $2.80 como cota alta). Suman ≈ $9/mes de gasto de la cuenta.

## 9. Pendientes accionables

Ninguno se corrigió en esta sesión. Se listan también en el PR de #11.

1. **Regla SSH permanente.** El puerto 22 sigue abierto a una /32 "admin" anterior al
   PR #71. Confirmar a quién pertenece y retirarla, o sustituir SSH por SSM con un rol
   mínimo.
2. **Sin respaldo fuera del host.** No hay snapshots del volumen y los dumps están en
   el mismo disco. Opciones: política DLM de snapshot diario con retención de 7 días
   (≤ $1/mes) o copiar los dumps cifrados a S3. Después, probar una restauración
   completa en una instancia desechable y fijar RPO/RTO (#23).
3. **Presupuesto no verificado.** El usuario IAM no puede leer AWS Budgets. Confirmar
   que existe un presupuesto con alerta (por ejemplo $25/mes para NutriPey) o crearlo.
   Una alerta no corta el gasto.
4. **Permisos de auditoría.** Dar a quien opera una política de solo lectura
   (Budgets, Backup, DLM, RDS, Logs, CloudTrail, SSM, KMS) para cerrar los
   "no verificado".
5. **Créditos `unlimited` sin alarma.** Crear una alarma de CPU o de
   `CPUSurplusCreditsCharged`, o pasar a `standard`.
6. **Healthcheck sin base.** `/api/health` no consulta PostgreSQL (carril Pagos).
7. **Decidir sobre RDS.** Costo arriba. Si no se adopta para el 12 dic, dejar
   constancia de la limitación y apoyarse en el punto 2.
8. **Protección contra terminación** desactivada. Activarla es gratis.
9. **Copias de secretos en el host.** Las copias `*.backup-*` acumulan valores
   viejos: fijar retención y borrado.
10. **Salida sin restricción** en el security group. Se puede limitar a HTTPS y DNS.
11. **Cifrado EBS por defecto** desactivado en la región. El volumen de NutriPey sí
    está cifrado, pero un volumen nuevo podría no estarlo.
12. **Gasto ajeno** de ≈ $9/mes (§8): la IPv4 elástica en una instancia apagada y
    los volúmenes de otros proyectos. Lo decide su dueño.
13. **Cabeceras de seguridad** en Caddy, pendiente desde el PR #71.
