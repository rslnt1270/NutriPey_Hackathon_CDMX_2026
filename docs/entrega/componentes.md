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

- **Clips ilustrativos generados con IA.** Tres planos de 4 s (cocina por la mañana, ventanilla de la cooperativa y pulsera junto al celular del cajero) generados con Google Flow (modelo Omni 1.2 Flash) a partir de prompts del equipo. Son recreaciones ilustrativas: no muestran rostros reconocibles, marcas ni datos reales.
- **Diseño de las pulseras.** Imágenes de referencia de siete conceptos de pulsera y dos láminas del alojamiento NFC, del material de diseño del equipo. Son conceptos: las pruebas físicas de material, cierre y lectura NFC están pendientes, y así se rotula en el video. El plano de producto de la pulsera de flor se generó con Google Flow a partir de la imagen de referencia del equipo.
- **Grabación del pago real.** Grabación de pantalla del celular de un integrante durante el pago CoDi de $0.01 del 15 de diciembre de 2026. El titular, la CLABE, el saldo, las cuentas, el folio y el correo están difuminados.
- **Capturas de la app, cartelas y rótulos.** Hechos por el equipo con la propia app de NutriPey, Playwright y ffmpeg.
- **Música y efectos de sonido.** Pista instrumental de 60 s generada con ElevenLabs Music v2.5 (a través de Higgsfield) a partir de un prompt del equipo, y extendida por frases de 8 compases para cubrir el video. Los efectos de sonido (acreditación, aprobación, rechazo y pulsera) los sintetizó el equipo con Python, NumPy y SciPy.
- **Logotipos de terceros.** pey, Hackatón México, SpaceXAI, AI Builders México, SEDECO CDMX y Utopía, tomados de hackatonmexico.com y pey.mx. Solo identifican el evento y la integración, y no implican respaldo. CoDi® es marca de Banco de México y aparece como texto. Los íconos del stack técnico (Next.js, React, TypeScript, PostgreSQL, AWS, Docker, Caddy, Cloudflare y GitHub Actions) vienen de Simple Icons (CC0); las marcas son de sus titulares.
- No se usan imágenes de stock ni personajes de terceros.
