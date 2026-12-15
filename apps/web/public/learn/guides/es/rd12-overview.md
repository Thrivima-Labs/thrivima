RD-12 es un cuadrúpedo de 12 servos diseñado, comprobado y simulado en Thrivima antes de imprimir nada. Esta guía reúne los números que hay detrás de las lecciones del proyecto final: qué va dónde, hasta dónde llegan las patas, cuánto par necesitan las articulaciones y cuánto pesa el robot.

**Arquitectura**

Cuatro patas, tres articulaciones cada una, y cada articulación es el eje de salida de un servo:

| Articulación | Eje | Rango | Qué hace |
|---|---|---|---|
| balanceo de cadera (hip roll) | X (adelante) | ±10° | mueve la pata hacia los lados; se usa para el equilibrio y para girar |
| cabeceo de cadera (hip pitch) | Y (izquierda) | -45° a 80° | mueve el fémur adelante y atrás: la zancada |
| rodilla | Y | 0° a 120° | pliega la tibia: la longitud de la pata y, por tanto, la altura del cuerpo |

- Los **servos de balanceo** van de pie dentro de la bandeja inferior, dos en cada extremo, con los brazos saliendo por las paredes de los extremos.
- Cada **soporte de cadera** se atornilla a un brazo de balanceo y lleva un **servo de cabeceo** justo más allá del extremo de la bandeja, bajo los huecos de hombro de la carcasa superior.
- El **fémur** sujeta el brazo de cabeceo en su parte superior y aloja el **servo de rodilla** en un hueco en su parte inferior.
- La **tibia** es una horquilla alrededor del fémur: un brazo en el brazo del servo de rodilla, el otro en un muñón dentro de un rodamiento 608.
- La batería va bajo los servos de balanceo, baja y centrada; el ESP32-S3 y el adaptador del bus van encima.

**Un único sistema de coordenadas para todo**

X adelante, Y a la izquierda, Z arriba, con el origen en el centro del cuerpo sobre los ejes de balanceo (la convención de [ROS REP 103](https://www.ros.org/reps/rep-0103.html)). Cada pieza se modela en su sitio en la postura cero, con las patas rectas hacia abajo. Después las piezas entran en el ensamblaje donde se modelaron, las articulaciones son relaciones de posición sobre ejes que ya conoces, y la exportación del robot no necesita corregir sistemas de coordenadas. El croquis de disposición y sus variables (`hip_x`, `leg_y`, `femur_l`, `tibia_l`) son la única fuente para todo ello.

**Cinemática**

- Ejes de cabeceo separados 247.4 mm (`2 × hip_x`), vía de 156 mm (`2 × leg_y`).
- Altura de la cadera en la postura cero: `femur_l + tibia_l + foot_d / 2` = 110 + 130 + 14 = **254 mm**. El suelo de la bandeja inferior está 46 mm por debajo de los ejes de cadera, así que de pie queda a unos 208 mm del suelo.
- Agachado (cabeceo de cadera -30°, rodilla 60°), la rodilla avanza 55 mm y el pie vuelve a quedar bajo la cadera; la cadera baja a unos 220 mm. Los modos de marcha empiezan desde una posición agachada como esta, no con las patas rectas: una rodilla recta no puede empujar más hacia abajo.
- Vistos desde arriba, los cuatro pies forman el **polígono de apoyo**. De pie, el centro de masas debe quedar dentro de él; al trotar solo hay dos pies en diagonal apoyados, así que debe quedar cerca de esa diagonal. Por eso la batería, el elemento individual más pesado, va en el centro y abajo.

**Presupuesto de par**

El Waveshare ST3215 (12 V) se bloquea a 30 kg·cm = **2.94 N·m**. Trabajar cerca del bloqueo calienta el motor rápidamente, así que presupuesta:

- carga continua por debajo de aproximadamente un tercio del par de bloqueo (aproximadamente 1 N·m),
- picos breves por debajo de la mitad (aproximadamente 1.5 N·m).

Una comprobación aproximada solo necesita la disposición. RD-12 pesa unos 2.4 kg con su batería. Trotando sobre dos pies, cada pie soporta unos 2.4 × 9.81 / 2 ≈ **12 N**. El par de una articulación es esa fuerza multiplicada por la distancia horizontal del pie al eje de la articulación:

| Postura | De la rodilla al pie, en horizontal | Par en la rodilla |
|---|---|---|
| recta | 0 mm | 0 |
| agachada, tibia a 30° de la vertical | 65 mm | 0.77 N·m |
| muy agachada, pie a 80 mm de la rodilla | 80 mm | 0.94 N·m |

La simulación del modelo exportado coincidió: par máximo de servo de 0.97 N·m al trotar, un tercio del par de bloqueo. Eslabones más largos significan brazos de palanca más grandes: la revisión de la v2 recomienda una tibia de 110 mm, que baja las caderas y reduce el par de rodilla en apoyo en aproximadamente un 15 %. En Thrivima eso es una sola variable (`tibia_l`).

**Presupuesto de masa**

| Elemento | Masa |
|---|---|
| 12 servos ST3215 | unos 0.72 kg |
| piezas impresas en PETG (mitades del cuerpo, 4 patas, soportes, piezas pequeñas) | unos 1.35 kg |
| 4 pies de TPU | unos 0.03 kg |
| LiPo 3S de 5000 mAh | unos 0.35–0.40 kg |
| electrónica, tornillos, rodamientos, cableado | unos 0.2 kg |
| **total** | **unos 2.6 kg** |

La masa impresa sale de la comprobación de impresión con un 30 % de relleno y 4 perímetros; la masa de los servos, de pesar un servo. La propia estimación de la exportación sin la batería fue de 2.07 kg. Hay dos cosas que más mueven el total: el relleno de las piezas grandes del cuerpo y la batería. Cada gramo abajo y en el centro sale barato; cada gramo al final de una pata cuesta par en la rodilla y velocidad, porque la inercia de un eslabón crece con el cuadrado de su distancia a la articulación.

**Qué simplifican las lecciones**

- El soporte de cadera real es una sola pieza para las cuatro caderas; las lecciones hacen una copia simétrica para el lado izquierdo.
- Las patas reales tienen rodilleras, adaptadores para los brazos de los servos, ventanas para cables y una silueta de fémur más elaborada.
- Los huecos de hombro reales de la carcasa superior son la envolvente barrida de la cadera a lo largo de su rango de balanceo; las lecciones cortan cajas que la libran.
- Los tornillos, la bandeja de la electrónica y las correas de la batería se dejan fuera del CAD.

Consulta [Diseñar alrededor de piezas compradas](guide:rd12-bought-parts) para los ajustes y [Del CAD a un robot que camina](guide:rd12-cad-to-robot) para la exportación.
