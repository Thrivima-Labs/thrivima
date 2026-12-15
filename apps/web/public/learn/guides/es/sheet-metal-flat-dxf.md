Un láser o una punzonadora corta la chapa plana; una plegadora la pliega. El desarrollo es lo que envías para lo primero, y el modelo plegado y el plano le dicen al taller cómo hacer lo segundo.

**Ábrelo.** [«Desarrollo»](cmd:sheet.flatPattern), en el menú «Chapa metálica» o en el menú contextual de una pieza de chapa, muestra la chapa plana con sus líneas de pliegue, el tamaño en plano, las reglas y la tabla de pliegues. Debajo aparecen las comprobaciones de pliegues: no envíes nada mientras siga habiendo un aviso. **«Reglas»** abre las reglas de chapa metálica de la pieza.

**Qué contiene el DXF.** **DXF** en el panel, o «Exportar», escribe el desarrollo como un DXF de AutoCAD R12 en milímetros, a escala 1:1, en estas capas:

| Capa | Contiene | El taller |
|---|---|---|
| OUTLINE | el contorno exterior | lo corta |
| INNER | taladros y recortes | los corta |
| BEND_UP | líneas centrales discontinuas de los pliegues hacia ti | pliega, o graba como guía |
| BEND_DOWN | pliegues alejándose de ti | lo mismo, en el otro sentido |
| BEND_EXTENT | dónde empieza y termina cada pliegue | lo usa para comprobar |
| ANNOTATION | etiquetas como B1 UP 90° R1.5 | las lee |

**SVG** escribe el mismo dibujo para una página; **JSON** contiene el contorno exacto y la tabla de pliegues para scripts. El Asistente obtiene lo mismo con `flat_pattern` (formato json, dxf o svg).

**Sangría de corte (kerf).** El haz elimina una tira de 0.1 a 1.0 mm de ancho, según la máquina y el espesor. No desplaces tu contorno para compensarlo: dibuja el tamaño real de la pieza y el software del taller lo compensa.

**Detalles pequeños.** El corte por láser también tiene límites:

- Taladros con un diámetro de al menos el espesor (los láseres consiguen aproximadamente la mitad del espesor, pero las punzonadoras y las tolerancias no).
- Muescas y ranuras de al menos max(T, 1 mm) de ancho; lengüetas de al menos max(2T, 3.2 mm).
- Almas y puentes no más finos que la mitad del espesor, o se deforman y se queman.
- Texto: las letras cortadas pierden su centro (O, A, D, R), así que usa una fuente de plantilla con puentes, o graba el texto en su lugar.

**Qué más necesita el taller.** Un DXF no tiene material, ni tolerancias, ni idea de qué lado va hacia arriba. Envía con él:

- Material, estado de tratamiento y espesor en milímetros (no solo un calibre), cantidad y acabado.
- Un STEP de la pieza plegada, para que puedan comprobar el orden de plegado y el utillaje.
- Un plano para las cotas con tolerancia, la dirección de laminación si importa, y los elementos de fijación (tuercas PEM, espárragos) con sus lados.
- Qué pliegues van en qué sentido, si las capas BEND_UP y BEND_DOWN pudieran leerse desde el lado equivocado.

Pruébalo en [Desarrollo y DXF](lesson:sm-flat-dxf).
