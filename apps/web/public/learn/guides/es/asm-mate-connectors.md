Toda relación de posición en Thrivima une dos **conectores**. Entenderlos marca la diferencia entre un ensamblaje que sobrevive a los cambios de diseño y uno que se desmorona tras la primera edición.

**Qué es un conector.** Un sistema de coordenadas en una pieza: un origen y tres ejes, X en rojo, Y en verde y Z en azul. Una relación de posición pone el conector de la segunda pieza sobre el conector de la primera y después deja libre lo que permita el tipo de relación. Z es el eje importante: una relación de revolución gira alrededor de él, una deslizante se mueve a lo largo de él y una plana mantiene las piezas en su plano XY.

**Dónde queda un conector, según en qué hagas clic.**

| Eliges | Origen | Eje Z |
|---|---|---|
| Una cara plana | el centro de la cara (o una esquina, el punto medio de una arista o el centro de un círculo sobre ella, cuando te ajustas ahí) | hacia fuera de la pieza, normal a la cara |
| Una cara redonda (la pared de un taladro, un eje) | sobre el eje, en mitad de la cara | a lo largo del eje |
| Una arista circular | el centro del círculo | a lo largo del eje del círculo |
| Una arista recta | el punto medio de la arista | a lo largo de la arista |
| Números | cualquier punto que escribas, en las coordenadas propias de la pieza | cualquier dirección que escribas |

Dos caras unidas cara a cara se giran para encontrarse: el segundo conector se invierte para que las caras se toquen en lugar de solaparse.

**Ajustar un conector.** En lugar de elegir otra cosa, ajusta:

- **«Desfase»** mueve el conector a lo largo de sus propios X, Y y Z, no los del mundo: mira su triedro antes de escribir. En la arista de una bisagra con X apuntando hacia arriba, un desfase de 0.5 mm en X levanta la tapa de su asiento.
- **«Invertir»** invierte Z. Úsalo cuando una pieza queda boca abajo o una articulación gira en el sentido equivocado. En una arista recta, Z va en el sentido en que el núcleo creó la arista, así que compruébalo e inviértelo a propósito.
- **«Eje X».** Dale al conector una dirección X cuando importe su giro alrededor de Z (una bisagra, una pieza que debe quedar a escuadra). Thrivima lo guarda como referencia, así que un cambio de diseño no puede girar la pieza media vuelta.
- **«Ángulo»** gira la segunda pieza alrededor de Z. Úsalo cuando una pieza queda girada.
- El **desfase** y el **ángulo** propios de una relación de posición hacen lo mismo para la pareja: una tapa fija desplazada 20 mm a lo largo de la cara, un carro que empieza a 30 mm a lo largo de su carril.

Los desfases y las inversiones son números guardados con la relación de posición, así que se mantienen exactos. Arrastrar una pieza hasta que parezca correcta nunca es tan bueno.

**Los conectores siguen a su geometría.** Un conector creado sobre una cara o una arista recuerda a partir de qué se creó. Cuando la pieza se reconstruye (una placa se hace más gruesa, un taladro se mueve), el conector se vuelve a encontrar en la nueva geometría y las piezas unidas lo siguen. Un conector creado con números se queda en sus números.

**Qué referenciar para que los ensamblajes sobrevivan a las ediciones.**

- Referencia las caras y aristas que **definen la función**: la cara sobre la que cierra una tapa, el alojamiento por el que pasa un pasador, la arista de la bisagra. Esas sobreviven a los rediseños porque son la razón de ser del diseño.
- Prefiere **taladros y caras redondas** para todo lo que gira o posiciona: su eje es exacto y no se mueve cuando cambia el contorno de la pieza.
- Evita las **caras de redondeos y chaflanes**, las aristas de elementos estéticos y las caras que una operación posterior pueda dividir. Quitar un redondeo elimina la cara y pierde el conector.
- Evita las aristas de una cara que pueda crecer: un conector en el punto medio de una arista se mueve cuando la arista se alarga. Ajústate a un taladro, a una esquina que está pensada para quedarse, o da números relativos al origen.
- Modela las piezas de modo que su **origen signifique algo**: el centro de la cara de montaje, el eje del árbol. Así los conectores por números son cortos y estables.
- Pon a las relaciones de posición nombres que digan lo que son (Hinge, Lid on base): las articulaciones, las posturas y las exportaciones usan los nombres.

**Comprobación.** Después de un cambio de diseño, la comprobación de conectores del Asistente informa de cada conector asociado como correcto, movido (ha seguido a su geometría) o perdido (su cara o arista ha desaparecido). Un conector perdido conserva su última posición hasta que lo vuelvas a elegir.

Pruébalo: [Conectores en aristas y ejes](lesson:asm-connectors).
