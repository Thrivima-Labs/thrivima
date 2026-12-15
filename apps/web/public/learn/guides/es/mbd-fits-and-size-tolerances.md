Una tolerancia de tamaño indica cuánto puede medir un elemento de tamaño. La mayoría de los tamaños de una pieza solo necesitan una tolerancia general; los pocos donde las piezas se tocan necesitan la suya propia, y donde un taladro se encuentra con un eje, un **ajuste**.

**ISO 286 en un párrafo.** Una clase de ajuste es una letra y un número. La **letra** sitúa la zona de tolerancia respecto al tamaño nominal (mayúscula para agujeros, minúscula para ejes): los agujeros H empiezan en cero y suben; los ejes h empiezan en cero y bajan; las letras anteriores a h son ejes más pequeños (holgura), las posteriores son más grandes (apriete). El **número** es el grado IT, la anchura de la zona: 6 y 7 son mecanizado de precisión, 11 es una holgura basta. Los valores salen de las tablas de ISO 286-2.

**Sistema de agujero base.** Haz el agujero H (H7 es lo habitual) y elige la letra del eje para el ajuste que necesites. Los escariadores y los calibres tampón vienen en H7, así que es el lado barato para estandarizar.

**Desviaciones límite (µm), según ISO 286-2.**

| Clase | más de 6 hasta 10 mm | más de 18 hasta 30 mm |
|---|---|---|
| H7 | +15 / 0 | +21 / 0 |
| H8 | +22 / 0 | +33 / 0 |
| H11 | +90 / 0 | +130 / 0 |
| J7 | +8 / −7 | +12 / −9 |
| f7 | −13 / −28 | −20 / −41 |
| g6 | −5 / −14 | −7 / −20 |
| h6 | 0 / −9 | 0 / −13 |
| j6 | +7 / −2 | +9 / −4 |
| k6 | +10 / +1 | +15 / +2 |
| m6 | +15 / +6 | +21 / +8 |
| n6 | +19 / +10 | +28 / +15 |
| p6 | +24 / +15 | +35 / +22 |

Así, ⌀22 H7 va de 22.000 a 22.021, y ⌀22 g6 va de 21.980 a 21.993.

**Ajustes preferentes de agujero base** (ISO 286-1, ANSI B4.2):

| Ajuste | Tipo | Uso |
|---|---|---|
| H11/c11 | Holgura, giro holgado | Tolerancias comerciales amplias, condiciones sucias o calientes |
| H9/d9 | Holgura, giro libre | Grandes cambios de temperatura, altas velocidades |
| H8/f7 | Holgura, giro ajustado | Giro preciso a velocidad moderada |
| H7/g6 | Holgura, deslizante | Piezas que deslizan y giran libremente pero se posicionan con precisión |
| H7/h6 | Holgura, de posicionamiento | Piezas que se montan y desmontan libremente, posicionadas |
| H7/k6 | Indeterminado | Posicionamiento preciso, un ligero prensado o golpe |
| H7/n6 | Indeterminado | Posicionamiento más ajustado |
| H7/p6 | Apriete, de posicionamiento | Prensado; posicionamiento rígido, sin par |
| H7/s6 | Apriete, medio | Prensado o contraído; transmite algo de par |
| H7/u6 | Apriete, forzado | Ajustes por contracción que soportan carga |

Ejemplo: ⌀22 H7/g6 da una holgura entre 0.007 y 0.041 mm; ⌀22 H7/p6 da un apriete entre 0.001 y 0.035 mm.

**Los rodamientos son distintos.** Las tolerancias del propio rodamiento las fija su fabricante (el diámetro exterior de un 608 va de 22.000 a unos 21.991), así que eliges el asiento a partir de las tablas del fabricante del rodamiento, según qué anillo gira respecto a la carga. La guía de SKF da **H7** para un alojamiento cuyo anillo exterior no gira respecto a la carga (el anillo puede deslizar lentamente, lo cual está bien), **J7** cuando la dirección de la carga es indeterminada, y señala que IT6 (H6) suele ser mejor para rodamientos de bolas de hasta 100 mm. Su tabla de rugosidad relaciona el Ra del asiento con su grado: 1.6 µm para IT7, 0.8 para IT6.

**Tolerancias generales.** Todo tamaño sin tolerancia propia queda cubierto por una nota de tolerancia general. La veterana **ISO 2768-1** (clases f, m, c, v; la clase m es ±0.2 mm de 6 a 30 mm y ±0.3 de 30 a 120) fue **anulada el 9 de noviembre de 2026** y sustituida por **ISO 2768:2026**. Su compañera para tolerancias de forma, **ISO 2768-2** (H, K, L), se anuló en 2021 y fue sustituida por **ISO 22081**. Los talleres siguen citando "ISO 2768-mK"; en trabajos nuevos, indica la norma y la edición que hayas acordado con el proveedor. ASME no tiene una tabla equivalente: indica el valor por defecto en una nota.

**Otras formas de indicar un tamaño.** Una tolerancia simétrica (±0.1), desviaciones (+0.1/0, unilateral cuando solo importa una dirección), límites (22.021 / 22.000), **básica** (exacta, enmarcada, con la tolerancia dada por GD&T) y **de referencia** (entre paréntesis, solo informativa, nunca se inspecciona).

**En Thrivima.** En el campo **«Tolerancia»** de una cota escribe `±0.1`, `+0.1/0`, `H7`, `basic` o `reference`. Thrivima muestra la clase de ajuste pero no busca sus límites, y su exportación STEP escribe un ajuste solo como nominal: cuando el archivo deba llevar los límites, escríbelos como desviaciones (`+0.021/0`) y nombra el elemento con el ajuste. Consulta [Dimensiona operaciones con ajustes](lesson:mbd-fits) y [Entrégalo](lesson:mbd-step-export).
