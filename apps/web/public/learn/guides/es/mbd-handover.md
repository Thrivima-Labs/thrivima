Una definición basada en modelo solo compensa si quienes fabrican e inspeccionan la pieza pueden usarla. Esta guía cubre qué enviar, qué lleva cada formato y qué incluye y qué no incluye la exportación de Thrivima.

**STEP AP242.** ISO 10303-242, *managed model-based 3D engineering*, es el formato neutro para un sólido con su PMI. Ya va por su cuarta edición (2025). Puede llevar la PMI de dos formas, y los buenos archivos llevan ambas:

- **semántica (representación)**: cotas, tolerancias y referencias como datos unidos a las caras, con los que el software de CAM y de MMC puede trabajar;
- **presentación**: cómo se ve cada anotación y dónde está, para que la lea una persona.

Cómo deben escribir la PMI los sistemas CAD está acordado en la práctica recomendada del MBx Interoperability Forum (CAx-IF) para la representación y presentación de PMI en AP242; los modelos de prueba de PMI de NIST son la forma habitual en que los fabricantes comprueban la conformidad.

**Qué escribe la exportación de Thrivima.** **«Exportar STEP AP242»** en [«Anotaciones 3D»](cmd:panel.pmi) escribe las piezas con:

| Elemento | En el archivo |
|---|---|
| Cotas (lineales, diámetro, radio, ángulo) | Semánticas, con tolerancias ± o de desviación, en sus caras |
| Marcos GD&T | Semánticos: característica, zona, ⌀, MMC o LMC, letras de referencia; cada fila de un marco de dos filas por separado |
| Referencias | Semánticas, en sus caras |
| Indicaciones de taladros y roscas | Como notas en sus caras, a partir de la operación «Taladro» |
| Ajustes (H7) | Solo el tamaño nominal: la clase de ajuste no se escribe |
| Modificadores de referencia como B(M) | Solo la letra |
| Acabado superficial, notas | No se escriben (la exportación del Asistente los pone en un archivo adjunto .pmi.json) |

Después **vuelve a leer el archivo** y compara recuentos y caras: el mensaje indica cuántas cotas, tolerancias y referencias se recuperaron. Antes de exportar:

1. escribe los ajustes como desviaciones (`+0.021/0`) y pon la clase en el nombre del elemento;
2. repite el acabado y las notas en un plano o en el pedido de compra;
3. indica al proveedor qué norma sigue el modelo (ASME Y14.5-2018 o ISO GPS), porque las reglas por defecto son distintas.

**Inspección.** Un programa de MMC creado a partir de PMI semántica toma su alineación del sistema de referencia y sus mediciones de las tolerancias, sin que nadie vuelva a escribir números desde un PDF. La norma **QIF** (Quality Information Framework, ANSI QIF 3.0, también ISO 23952:2020) transporta planes de medición, resultados y PMI como XML entre sistemas de CAD, de MMC y de calidad.

**Inspección de primer artículo.** En el sector aeroespacial, AS9102 pide un documento en el que **cada característica de diseño tiene un número único** trazado hasta el informe de inspección (Form 3), y acepta un modelo 3D con las características visibles. En Thrivima, pide al Asistente que **añada globos de inspección** a un plano: numera cada cota, indicación de taladro, marco GD&T y acabado de la hoja, con un informe del nominal y los límites y las columnas Medido y Resultado en blanco. Consulta [Entrégalo](lesson:mbd-step-export).

**Textura superficial.** Los símbolos son los de ISO 21920-1:2021 (que sustituyó a ISO 1302) o ASME Y14.36-2018. Valores típicos de mecanizado:

| Ra | Uso |
|---|---|
| 3.2 µm | Acabado estándar de mecanizado, la mayoría de las caras |
| 1.6 µm | Buen acabado: caras de estanqueidad, caras de montaje, asientos de rodamientos IT7 (SKF) |
| 0.8 µm | Precisión: caras de contacto y deslizantes, asientos de rodamientos IT6 |
| 0.4 µm | Normalmente rectificado |

**Lista de comprobación antes de enviar.**

- Todos los elementos de «Anotaciones 3D» están **OK**: ninguno «Roto», ninguno «Comprobar».
- Las referencias están en elementos funcionales, y las referencias de todos los marcos existen.
- Los ajustes están escritos como límites donde el software tenga que leerlos.
- Las notas indican material y estado de tratamiento, acabado y espesor, tolerancia general y su norma, y matado de aristas.
- Existen vistas guardadas para cada destinatario (mecanizado, acabado, inspección).
- Los recuentos de la relectura del STEP coinciden con lo que pusiste en el modelo.
- Si el proveedor pidió un plano, se generó a partir del mismo modelo y coincide con la PMI.
