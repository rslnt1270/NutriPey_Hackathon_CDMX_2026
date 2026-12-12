# Plan de frontend y demo de NutriPey

**Propuesta para revisión · 12 de diciembre de 2026 · Issue #130**

NutriPey se plantea como una **aplicación web progresiva (PWA)**. El tutor consulta su saldo e historial desde la web. En caja, el objetivo es cobrar desde Chrome en Android con una pulsera y Web NFC. La primera entrega de diseño será una comparación de dos pantallas de Caja en el teléfono y en el proyector. La grabación vendrá después de validar el recorrido en esos dos formatos.

## 1. Qué experiencia diseñar

Una compra durante el recreo conecta las tres vistas. En el escenario propuesto, un tutor de demostración tiene $45.00 de saldo, simula una recarga de $20.00 y el alumno compra fruta por $15.00. El saldo final es $50.00. Un segundo pedido activa una regla de categoría y conserva ese saldo. Estas cantidades pertenecen al guion simulado. Las pruebas bancarias reales de NutriPey se limitan a $0.01 MXN.

| Vista y dispositivo | Decisión de diseño | Prueba de aceptación |
| --- | --- | --- |
| **Caja · Android** | Productos frecuentes al alcance del pulgar. El pedido permanece visible y el total ocupa una posición fija. El área de cobro cambia entre espera de pulsera, procesamiento y resultado. | Un cajero identifica el total, el momento de acercar la pulsera y el resultado. Tras un rechazo puede retirar el producto señalado y seguir atendiendo. |
| **Tutor · móvil** | Saldo y último movimiento en primer plano. La acción «Recargar con CoDi» lleva al monto, al QR y al estado del pago. Reutilizar el panel, la generación local de QR y el reintento de consulta. | El tutor distingue QR generado, pago acreditado y saldo pendiente de actualizar. Si falla la consulta, puede reintentar sin ver un saldo anterior como vigente. |
| **Escuela · escritorio y proyector** | Un reporte con periodo visible, ventas confirmadas y desglose por categoría. Acompañar la gráfica con una tabla. | El jurado identifica a distancia periodo, unidad y resultado. En el escenario, la venta suma $15.00 al agregado y el pedido rechazado suma $0.00. |

El prototipo del kickoff vive en la rama `integracion/demo-kickoff`. Para diseñar Tutor se tomarán como referencia las aportaciones de Erika y las pruebas posteriores. Caja y Escuela se planifican como vistas siguientes. [Panel del tutor](https://github.com/rslnt1270/NutriPey_Hackathon_CDMX_2026/pull/95) · [Actualización de saldo](https://github.com/rslnt1270/NutriPey_Hackathon_CDMX_2026/pull/101) · [Imagen QR](https://github.com/rslnt1270/NutriPey_Hackathon_CDMX_2026/pull/110)

## 2. Lenguaje visual y movimiento

Se propone fondo marfil, texto carbón, verde profundo para la acción principal y ámbar para espera o revisión. DM Sans con cifras tabulares mantendría alineados precios y saldos. Reservar la fotografía de producto para facilitar su reconocimiento en caja. En una presentación, la imagen principal será el gesto de acercar la pulsera al teléfono.

| Momento | Movimiento propuesto | Comportamiento accesible |
| --- | --- | --- |
| Añadir fruta al pedido | Actualizar cantidad y total de inmediato. Resaltar la línea durante 120–180 ms. | Con movimiento reducido, conservar el cambio de cantidad y el foco en el producto. |
| Esperar la pulsera | Pulso suave junto al lector. Mantener quietos el pedido y el total. | Una indicación escrita y un icono estático comunican dónde acercarla. |
| Confirmar una compra | Mostrar el resultado al recibir confirmación. Una transición de 180–240 ms puede introducir el comprobante. | Importe y resultado se leen de inmediato, incluso con las animaciones desactivadas. |
| Rechazo o desconexión | Conservar el pedido y mostrar la acción que corresponde. Ante un resultado incierto, indicar que se está comprobando el cobro. | Texto e icono distinguen rechazo, espera y error. El foco permite retirar el producto o reintentar. |
| Mostrar un QR | Mantener inmóviles el código y su margen. Animar únicamente el cambio del texto de estado. | Probar lectura en el Android de presentación y verificar que la actualización del contador no interrumpa los anuncios del estado. |

Las duraciones son valores iniciales de ensayo. La prueba decisiva será que el cajero pueda continuar y que el jurado alcance a leer desde el fondo de la sala.

## 3. Herramientas y traspaso entre etapas

| Recurso | Uso previsto | Salida que recibe el siguiente responsable |
| --- | --- | --- |
| **Stitch MCP** | Crear dos composiciones de Caja con el mismo pedido. Aplicar la seleccionada a Tutor y Escuela. | Vistas de referencia y un `DESIGN.md` con tipografía, color, espaciado y estados. [Stitch de Google Labs](https://blog.google/innovation-and-ai/models-and-research/google-labs/stitch-ai-ui-design/) |
| **Claude Code** | Implementar la propuesta aprobada en los componentes Next.js existentes y conservar los comportamientos del panel probados. | Un PR por issue y carril, con capturas y pruebas. Codex realiza la revisión cruzada cuando Claude escribe el cambio. [MCP en Claude Code](https://code.claude.com/docs/en/mcp) |
| **CSS y Motion para React** | Empezar con CSS para foco, resaltados y transiciones. Evaluar Motion si el paso de pedido a lector y comprobante requiere coordinación entre componentes. | Especificación breve de tiempos, estados y variante de movimiento reducido. [Accesibilidad en Motion](https://motion.dev/docs/react-accessibility) |
| **Antigravity** | Recorrer el prototipo en navegador con teclado, red lenta y distintos tamaños de pantalla. Completar el ensayo físico de NFC en el teléfono elegido. | Capturas por estado, defectos reproducibles y veredicto de legibilidad. [Navegador de Antigravity](https://antigravity.google/docs/browser/) |
| **OBS Studio** | Grabar la interfaz a tamaño fijo y combinarla con el plano físico de pulsera y teléfono. | Video maestro subtitulado de tres minutos y copia local de respaldo. [Guía de OBS Studio](https://obsproject.com/kb/quick-start-guide) |

## 4. Secuencia de trabajo propuesta

Cada fila es una tarea candidata para la etapa posterior. Las responsabilidades son propuestas por función. El equipo asignará una persona al abrir cada issue, conforme a las [reglas del repositorio](../AGENTS.md).

| Orden | Tarea y responsable propuesto | Condición para avanzar |
| --- | --- | --- |
| 1 | Diseño de Caja · diseño y persona que opera caja | Elegir entre dos composiciones con el mismo pedido. Comparar total, acción siguiente y resultado en Android y proyección. |
| 2 | Storyboard de las tres vistas · diseño y producto | Aprobar secuencia, textos y estados de carga, vacío, confirmación, rechazo, desconexión y reintento. Identificar para cada escena la fuente de datos. |
| 3 | Frontend · carril Campus | Una vez habilitado Campus por #12, implementar por flujo. Tutor conserva sus pruebas; Caja completa el pedido; Escuela muestra el agregado correspondiente. |
| 4 | Movimiento y revisión visual · frontend y revisor independiente | Recorrer el guion con teclado, movimiento reducido y el teléfono final. Corregir saltos de composición, textos ilegibles y pérdida de foco. |
| 5 | Ensayo y producción · responsable de entrega | Fijar versión, dispositivo y datos reiniciables. Completar dos ensayos cronometrados y revisar subtítulos, audio y reproducción del video local. |

## 5. Guion de la demo · 3 minutos

| Tiempo | Acción en cámara | Evidencia visible |
| --- | --- | --- |
| 0:00–0:15 | Abrir con fruta, pulsera y teléfono sobre el mostrador. Presentar una compra durante el recreo. | El público reconoce el producto, quién cobra y qué dispositivo usa. |
| 0:15–0:45 | Mostrar Tutor. Generar el QR y completar la recarga simulada de $20.00. | El rótulo «Simulado» permanece visible. El saldo pasa de $45.00 a $65.00 al confirmarse el pago. |
| 0:45–1:35 | El cajero añade fruta por $15.00. Alternar plano de la interacción física y captura del resultado. | Se ve el total antes de cobrar y un solo comprobante después. Mostrar NFC únicamente si se verificó en el dispositivo final. En otro caso, mostrar y nombrar la alternativa ensayada. |
| 1:35–2:05 | Intentar un segundo pedido cuya categoría está bloqueada. El cajero identifica el producto y lo retira. | El motivo y la posible acción se entienden. El saldo sigue en $50.00. |
| 2:05–2:35 | Abrir el movimiento en Tutor y el reporte del mismo periodo en Escuela. | Se distingue la compra individual autorizada del reporte agregado, con datos ficticios. |
| 2:35–3:00 | Volver a la pulsera y el comprobante. Cerrar con el beneficio para la cooperativa. | Una lámina breve identifica las funciones verificadas en vivo, las escenas simuladas y el trabajo en integración. |

## 6. Pendientes diferidos

La decisión de identidad, el ámbito de lectura del saldo, la conexión del POS a producción, las revisiones y fusiones, el despliegue AWS y la prueba real de $0.01 vinculada a una acreditación siguen en su seguimiento técnico. Este plan organiza el diseño y la presentación. La evidencia de las ramas y sus dependencias se conserva en el [plan de deuda y entrega](https://github.com/rslnt1270/NutriPey_Hackathon_CDMX_2026/pull/104) y en la [matriz de entrega](https://github.com/rslnt1270/NutriPey_Hackathon_CDMX_2026/pull/124).
