Una pieza de chapa metálica es una sola chapa de espesor constante, cortada en plano y luego plegada. Todo en ella se deriva de tres números, que Thrivima guarda en la [«Base de chapa metálica»](tool:sheet_metal) de la pieza (o en [«Convertir en chapa metálica»](tool:convert_sheet_metal)) y aplica a cada pliegue: **«Espesor»**, **«Radio de pliegue»** y **«Factor K»**.

**Espesor y calibre.** Los talleres tienen chapa en espesores estándar, a menudo designados por calibre (gauge). Un calibre es una fila de una tabla, y las tablas cambian según el material, así que el mismo número significa espesores distintos:

| Calibre | Acero dulce | Aluminio 5052 | Inoxidable 304 |
|---|---|---|---|
| 20 | 0.91 mm | 0.81 mm | 0.95 mm |
| 18 | 1.21 mm | 1.02 mm | 1.27 mm |
| 16 | 1.52 mm | 1.29 mm | 1.59 mm |
| 14 | 1.90 mm | 1.63 mm | 1.98 mm |
| 10 | 3.42 mm | 2.59 mm | 3.57 mm |

Elige **«Material»** y **«Calibre»** en la base y Thrivima rellena el espesor, el radio y K a partir de estas tablas. Indica siempre el espesor en milímetros en planos y presupuestos: "calibre 16" a secas es ambiguo.

**Radio de pliegue.** El radio interior del pliegue. Usa un solo radio para toda la pieza, para que el taller pueda plegarla con un punzón y una matriz sin cambiar de herramienta. Protolabs pliega aproximadamente el 95 % de sus piezas con un radio de 0.76 mm (0.030 in). Los mínimos dependen del material:

- Acero dulce y aluminio 5052: de 0.5 a 1 vez el espesor.
- Inoxidable 304: de 1 a 2 veces el espesor (la tabla de calibres de Thrivima usa 1.5 t).
- Aluminio 6061-T6: de 3 a 6 veces el espesor, y aun así se agrieta con facilidad. Pliega 5052-H32 en su lugar, o haz que plieguen el 6061 en el estado O, más blando, y que lo traten térmicamente después.

Una pestaña puede sobrescribir el radio (su **«Radio de pliegue»** es `auto` por defecto, que significa el radio de la pieza), pero cada radio distinto es otro cambio de herramienta.

**Qué pasa en un pliegue.** El exterior del pliegue se estira y el interior se comprime. En algún punto entre ambos está el **eje neutro**, una capa que conserva su longitud. El **factor K** es dónde se sitúa, como fracción del espesor medida desde la cara interior: K = 0.5 sería el centro. En los pliegues reales se desplaza hacia el interior, así que K siempre es menor que 0.5.

- Unos 0.33 para plegado al aire con un radio pequeño; unos 0.42 para plegado a fondo.
- Sube hacia 0.5 a medida que el radio crece respecto al espesor. Una regla práctica: 0.33 cuando R < 2T, 0.5 cuando R > 2T.
- Según el material: aluminio blando de 0.33 a 0.40, acero de 0.40 a 0.45, inoxidable de 0.45 a 0.50.
- 0.4468 es un valor por defecto habitual en CAD; el de Thrivima es 0.44.

**Tres formas de decir lo mismo.** La chapa plana debe tener la longitud del eje neutro. Las herramientas CAD y los talleres lo describen con uno de tres números, todos para un ángulo de pliegue A (en grados), radio interior R y espesor T:

- **Tolerancia de pliegue** (bend allowance), la longitud del eje neutro a lo largo del pliegue: BA = π × A × (R + K × T) / 180.
- **Retroceso exterior** (outside setback), desde la tangente del pliegue hasta el vértice virtual (donde se encontrarían las dos caras exteriores): OSSB = tan(A / 2) × (R + T), que es R + T a 90°.
- **Deducción de pliegue** (bend deduction), lo que hay que restar a las cotas exteriores: BD = 2 × OSSB − BA.

La longitud en plano de una pieza con pestañas a y b, ambas medidas por fuera hasta el vértice virtual, es L = a + b − BD. En la base, **«Tolerancia según»** elige cuál das: «Factor K», o una **«Tolerancia de pliegue»** o **«Deducción de pliegue»** a 90° de la tabla de tu taller (**«Valor a 90°»**).

**Un ejemplo resuelto.** Un soporte en L de acero de 1.5 mm, radio interior de 1.5 mm, plegado a 90°, con alas de 40 mm y 25 mm medidas por fuera:

| Paso | Fórmula | K = 0.44 | K = 0.33 | K = 0.50 |
|---|---|---|---|---|
| Tolerancia de pliegue | π/2 × (1.5 + K × 1.5) | 3.393 mm | 3.134 mm | 3.534 mm |
| Retroceso exterior | tan 45° × (1.5 + 1.5) | 3.000 mm | 3.000 mm | 3.000 mm |
| Deducción de pliegue | 2 × 3.000 − BA | 2.607 mm | 2.866 mm | 2.466 mm |
| Longitud en plano | 40 + 25 − BD | 62.393 mm | 62.134 mm | 62.534 mm |

Compruébalo de otra forma: los dos tramos rectos miden 40 − 3 = 37 mm y 25 − 3 = 22 mm, más la tolerancia de pliegue: 37 + 22 + 3.393 = 62.393 mm. En todo el rango de valores de K razonables, el desarrollo varía 0.4 mm por pliegue: poco para un pliegue, mucho a lo largo de cinco pliegues que deben alinearse con un patrón de taladros. Por eso defines K (o la deducción del taller) antes de enviar la pieza, como muestra la lección [El experimento del factor K](lesson:sm-k-factor).

**Cómo encontrar tu K.** Corta una tira de longitud conocida, pliégala una vez a 90° en la plegadora del taller, mide las dos alas por fuera y calcula hacia atrás: BD = ala a + ala b − longitud de la tira, después BA = 2 × (R + T) − BD y K = (BA / (π/2) − R) / T. Hazlo para cada material, espesor y matriz.

**En la aplicación.** [«Desarrollo»](cmd:sheet.flatPattern) muestra el tamaño en plano y una tabla de pliegues con el ángulo, el radio, K, la tolerancia y la deducción de cada pliegue. El Asistente lee los mismos números con `sheet_metal_info` y cambia las reglas en un solo paso con `set_sheet_metal_rules`. Empieza con la lección [Base de chapa metálica](lesson:sm-base).
