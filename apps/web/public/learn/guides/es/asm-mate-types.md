Una pieza libre tiene **seis grados de libertad**: tres deslizamientos (X, Y, Z) y tres giros (alrededor de X, Y, Z). Cada relación de posición elimina algunos y deja el resto. Elegir una relación de posición es elegir qué movimientos quedan.

**La regla.** Usa la relación de posición que deja exactamente el movimiento que tiene la pieza real. Nada de una relación fija en una bisagra "por ahora", ni una cilíndrica donde corresponde una de revolución. Los grados de libertad que no querías dejar aparecen después como piezas que se desplazan al arrastrarlas, articulaciones que se animan mal y robots que se exportan con las articulaciones equivocadas.

**Todos los tipos de relación de posición en Thrivima.** Los grados de libertad son entre los dos conectores, en el sistema de coordenadas del primer conector. "Límites en" indica los grados de libertad a los que puedes poner límites.

| Relación | Deja libre | GDL | Límites en | Uso típico |
|---|---|---|---|---|
| Fija | nada | 0 | ninguno | piezas atornilladas, pegadas, prensadas |
| De revolución | giro alrededor de Z | 1 | el ángulo | bisagra, eje, salida de un servo |
| Deslizante | deslizamiento a lo largo de Z | 1 | la distancia | cajón, guía lineal, carro |
| Cilíndrica | deslizamiento a lo largo de Z, giro alrededor de Z | 2 | ambos | collarín en un eje; con una relación de tornillo, un tornillo en una tuerca |
| Ranura para pasador | giro alrededor de Z, deslizamiento a lo largo de X | 2 | ambos | un pasador que corre por una ranura |
| Plana | deslizamiento en X e Y, giro alrededor de Z | 3 | los tres | una pieza apoyada sobre una superficie |
| Bola | giro alrededor de X, Y y Z | 3 | ninguno (arrástrala) | rótula, terminal de varilla, cabezal de cámara |
| Universal | giro alrededor de X e Y | 2 | ninguno | junta cardán entre dos ejes |
| Paralelo | deslizamiento en X, Y, Z, giro alrededor de Z | 4 | los cuatro | mantiene dos ejes paralelos |
| Tangente | deslizamiento en X e Y, los tres giros | 5 | los dos deslizamientos | un punto mantenido sobre un plano |
| Coincidente | los tres giros | 3 | ninguno | dos puntos mantenidos juntos |
| Concéntrica | deslizamiento a lo largo de Z, giro alrededor de Z | 2 | ambos | dos ejes mantenidos alineados |
| Distancia | deslizamiento en X e Y, los tres giros | 5 | ninguno | un punto mantenido a una distancia (el desfase) de un plano |
| Ángulo | deslizamiento en X, Y, Z, giro alrededor de Y y Z | 5 | ninguno | dos ejes mantenidos con un ángulo |
| Perpendicular | deslizamiento en X, Y, Z, giro alrededor de Y y Z | 5 | ninguno | dos ejes mantenidos en ángulo recto |
| Ancho | deslizamiento en X e Y, los tres giros | 5 | ninguno | una pieza centrada entre dos caras |

El panel «Articulaciones» acciona por valor las articulaciones de revolución, deslizantes, cilíndricas y de ranura para pasador; las demás se colocan arrastrando. Las siete primeras son articulaciones: describen cómo se mueve algo en realidad. El resto son restricciones que sirven para posicionar piezas; una pieza sujeta solo por restricciones suele tener todavía grados de libertad, lo cual está bien para una disposición y mal para un producto terminado.

**Cómo leer el solucionador.** La barra de estado y la insignia de cada instancia indican en qué punto estás:

- **Totalmente definido**: nada puede moverse. Correcto para una estructura, incorrecto para un mecanismo.
- **Infradefinido, N grados de libertad**: algo todavía puede moverse. Correcto si cada grado de libertad es uno que sabes nombrar ("la bisagra de la tapa, el deslizamiento del carro"). Incorrecto si una pieza que debería estar quieta muestra un número: le falta una relación de posición.
- **Sobredefinido**: dos relaciones de posición dicen lo mismo (un engranaje con una relación fija a su eje y además su propia relación de revolución). Puede que se resuelva igualmente, pero oculta errores: elimina el duplicado.
- **En conflicto**: no se pueden cumplir todas las relaciones de posición. Thrivima rechaza una relación de posición que provocaría esto y dice qué pieza está sujeta.

**Fijar.** Fija exactamente una pieza por ensamblaje: el bastidor del que cuelga todo. «Fijar» ignora las relaciones de posición, así que una pieza fijada nunca se mueve para cumplirlas, y fijar varias piezas oculta relaciones que faltan. Une en su lugar el resto del bastidor a la pieza fijada con relaciones fijas; así lo sigue cuando el bastidor se mueve o cambia de tamaño.

**Límites y accionamiento.** Los límites son los topes reales de una articulación: los 0° a 110° de una bisagra, los extremos de una ranura, el recorrido de un carro. El accionamiento, el arrastre y las animaciones los respetan, y un valor fuera de ellos se rechaza. Lleva cada articulación a ambos límites y comprueba interferencias ahí: es donde fallan los diseños.

Pruébalo: [Plana, bola, ranura para pasador y tornillo](lesson:asm-joint-types), [Relaciones de revolución, límites y accionamiento](lesson:asm-revolute), [Deslizante y cilíndrica](lesson:asm-slider).
