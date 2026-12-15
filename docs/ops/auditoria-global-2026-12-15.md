# Auditoría global del repositorio — 2026-12-15

Cifras obtenidas el 15 de diciembre de 2026 sobre `main` (commit `f72b94d`). Cada dato se comprobó con el comando indicado.

## Resumen

| Área | Estado | Cómo se comprobó |
| :--- | :--- | :--- |
| Vulnerabilidades de dependencias | 0 (producción y desarrollo) | `npm audit --json` |
| Alertas de Dependabot abiertas | 0 | `gh api repos/…/dependabot/alerts?state=open` |
| Alertas de secret scanning abiertas | 0 | `gh api repos/…/secret-scanning/alerts?state=open` |
| Lint | Pasa | `npm run lint` |
| Tipos | Pasa | `npm run typecheck` |
| CI en `main` | Aplicación y Documentación en verde | `gh run list --branch main` |
| Protección de `main` | Bloquea borrado y reescritura; **no exige revisión** | `gh api …/branches/main/protection` |

## Hallazgos

### 1. `main` no exige revisión antes de fusionar
La protección actual pide una comprobación (`Enlaces internos`) y **0 aprobaciones**. El CONTRIBUTING pide revisión cruzada y aprobación de una persona. Hoy eso depende de la disciplina del equipo, no del repositorio.
- Acción sugerida: exigir al menos 1 aprobación en `main`.
- Requiere decisión de un responsable: la configuración se cambia en GitHub, no en un archivo.

### 2. Ramas remotas sin limpiar
Hay 84 ramas distintas de `main`:
- 38 pertenecen a PR ya fusionados.
- 37 pertenecen a PR abiertos (la mayoría son borradores de trabajo en curso).
- 9 no tienen PR asociado.

Acción sugerida: borrar las 38 de PR fusionados. Las 9 sin PR y los 37 borradores requieren revisión de su autor antes de cualquier borrado.

### 3. Prueba intermitente de `next dev`
`tests/dev.test.mjs` falló una vez en CI y ocultó la causa real con un error de solo lectura. Se corrige en el PR #178 para que el stderr sea visible. La causa de fondo (tiempo de arranque en CI) no está confirmada.

### 4. Cabeceras de seguridad
La app ya envía `X-Content-Type-Options`, `Referrer-Policy` y `X-Frame-Options` (PR #176). La demo pública todavía no las muestra porque su configuración de Caddy no está en el repositorio y no se ha desplegado esta versión.

### 5. Política de contenido (CSP) pendiente
No hay `Content-Security-Policy`. Next inyecta scripts inline, así que una política sin nonces rompería las pantallas. Queda para un PR específico con nonces o hashes.

## Pendientes que requieren decisión humana
1. Activar la revisión obligatoria en `main` (punto 1).
2. Aprobar el borrado de las ramas de PR fusionados (punto 2).
3. Revisar los 37 PR abiertos y decidir cuáles se cierran.
4. Desplegar la versión actual para que la demo reciba las cabeceras.
