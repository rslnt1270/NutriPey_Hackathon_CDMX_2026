# NutriPey — declaración de componentes previos y de terceros

> Texto para el campo de declaración del portal (sección 9 de las reglas).

## Trabajo previo

NutriPey se diseñó y construyó durante el Hackatón México 2026, del 14 de noviembre al 15 de diciembre de 2026. El prototipo ilustrativo del kickoff (15 de noviembre) es parte del mismo proyecto. No reutilizamos código de proyectos anteriores ni presentamos este proyecto en otros concursos.

## Servicios de terceros

- **API de pey** (https://docs.pey.mx): Mensajes de Cobro CoDi, consulta de transacciones y webhooks. Usamos el ambiente productivo con cobros de $0.01 MXN.
- **Amazon Web Services (EC2):** alojamiento del servidor de integración.
- **Let's Encrypt, mediante Caddy:** certificado HTTPS.

## Bibliotecas de código abierto (dependencias directas)

| Componente | Uso | Licencia |
| :--- | :--- | :--- |
| Next.js 16, React 19 | Aplicación web y servidor | MIT |
| PostgreSQL y `pg` (node-postgres) | Base de datos y cliente | PostgreSQL License / MIT |
| `standardwebhooks` | Verificación de la firma del webhook de pey | MIT |
| `qrcode-generator` | Dibujo del QR CoDi en el navegador | MIT |
| TypeScript, ESLint, typescript-eslint | Tipos y análisis estático (desarrollo) | Apache-2.0 / MIT |
| Caddy, Docker / Podman | Proxy HTTPS y contenedores | Apache-2.0 |

## Herramientas de IA

Usamos agentes de código (Claude Code y Codex) para escribir, revisar y auditar código y documentación. Toda la integración con pey, los contratos y las decisiones de diseño las revisaron y aprobaron personas del equipo.

## Recursos visuales

- **Clips ilustrativos generados con IA.** Tres planos de 4 s (cocina por la mañana, ventanilla de la cooperativa y pulsera junto al celular del cajero) generados con Google Flow (modelo Omni 1.2 Flash) a partir de prompts del equipo. En el video llevan el rótulo «Recreación ilustrativa · generada con IA». No muestran rostros reconocibles, marcas ni datos reales.
- **Grabación del pago real.** Grabación de pantalla del celular de un integrante durante el pago CoDi de $0.01 del 15 de diciembre de 2026. El titular, la CLABE, el saldo, las cuentas, el folio y el correo están difuminados.
- **Capturas de la app, cartelas y rótulos.** Hechos por el equipo con la propia app de NutriPey, Playwright y ffmpeg.
- No se usan música, imágenes de stock ni personajes de terceros.
