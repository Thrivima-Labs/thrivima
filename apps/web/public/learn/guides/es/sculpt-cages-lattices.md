[Deformar](tool:deform) te da un puñado de puntos que mover en lugar de toda una superficie que modelar. Saber qué ocurre entre esos puntos es lo que hace que el resultado sea predecible.

**La jaula de caras.** Cuando eliges una cara, Thrivima coloca sobre ella una rejilla de **u × v** puntos (de 2 a 12 en cada dirección; 4 × 4 por defecto). u y v son las direcciones propias de la cara: en la parte superior de una losa van a lo largo de sus lados; en la pared de un cilindro, u da la vuelta y v va a lo largo del eje. El anillo exterior de puntos está sobre el borde de la cara; los puntos interiores son los que mueves.

- **Mover según la normal (dn).** Cada punto se mueve perpendicular a la cara en ese punto: +5 mm empuja hacia fuera, −3 mm tira hacia dentro. Esto es lo que hace arrastrar un punto o escribir en la tabla del panel de «Deformar».
- **Mover en x, y, z.** Un punto también puede moverse según un vector del mundo. Úsalo cuando la normal de la cara no es la dirección que quieres, por ejemplo para aplanar un lado de una empuñadura redonda en una sola dirección.
- **Los puntos sin mover se quedan.** Thrivima construye un desplazamiento suave a través de todos los puntos de la jaula, movidos o no, y reconstruye la cara a partir de él. Por eso un único punto en una rejilla fina crea un bulto pequeño y empinado; cuatro puntos vecinos crean un abultamiento amplio.

**Tamaño de la rejilla.** Elige la rejilla más gruesa que pueda contener la forma. Una jaula de 4 × 4 tiene cuatro puntos interiores: suficientes para un abultamiento. Una jaula de 6 × 6 u 8 × 8 puede contener una corona y una abolladura una al lado de la otra. Más puntos significan más control y más sitios donde se puede esconder un bulto. Los selectores de «Rejilla» del panel conservan la forma cuando cambias el tamaño: los movimientos antiguos se trasladan a los puntos nuevos.

**Atenuación.** Con **«Atenuación»** mayor que cero, cada movimiento arrastra también los puntos de la jaula que lo rodean, con un efecto que disminuye con la distancia: en el punto movido el seguimiento es del 100 %, en el radio de atenuación es 0. Se ofrecen dos perfiles:

- **«Coseno»**: ½(1 + cos πr), donde r es la distancia dividida por el radio.
- **«Cúbica»**: 1 − 3r² + 2r³ (smoothstep).

Ambos empiezan y terminan planos y ambos dan un 50 % a mitad de camino; el cúbico retiene un poco menos cerca del centro. La diferencia es pequeña: el radio importa mucho más que el perfil. La atenuación solo alcanza a los puntos de la jaula, así que un radio menor que la separación de la rejilla no cambia nada, y los puntos de un borde bloqueado nunca siguen. Usa la atenuación para esculpir formas amplias con un único movimiento; déjala en 0 para ediciones precisas y locales.

**El borde y la continuidad.** Con **«Bloquear borde»** activado (por defecto) el anillo del borde se queda quieto, así que la cara sigue unida a sus vecinas y solo cambia su interior. **«Continuidad del borde»** indica cómo sale la nueva superficie de ese borde:

| Ajuste | Qué se conserva en el borde | En las franjas cebra |
|---|---|---|
| G0 · posición | El borde se queda en su sitio; el ángulo puede cambiar | Las franjas saltan o se cortan en el borde: un pliegue visible |
| G1 · tangente | También el ángulo con el que la cara sale del borde | Las franjas se encuentran pero giran bruscamente: sin pliegue, una línea apagada en el brillo |
| G2 · curvatura | También la curvatura a través del borde | Las franjas fluyen suavemente |

G2 solo existe a través de una unión tangente. Si el borde es una arista viva (la parte superior de una caja simple se encuentra con sus lados a 90°), G2 se construye como G1 y la reconstrucción lo indica. Redondea primero esas aristas y después deforma la cara entre los redondeos: así todos los bordes son tangentes y G2 es posible. El panel de «Deformar» muestra la peor separación de borde medida tras cada reconstrucción.

**Desbloquear el borde.** Con **«Bloquear borde»** desactivado, se permite mover un punto del borde: la pieza se deforma alrededor del punto movido dentro del radio de atenuación (al menos un paso de rejilla), así que las caras vecinas se estiran con él. Úsalo para levantar toda una arista de una forma; mantenlo activado para todo lo demás.

**La jaula del cuerpo (retícula).** En el modo **«Jaula del cuerpo»** una retícula de **nx × ny × nz** puntos (de 2 a 6 por eje) rodea el rectángulo envolvente de la pieza. El punto (i, j, k) se cuenta desde la esquina inferior de la caja en x, y y z. Mueve puntos y el espacio dentro de la caja se curva con ellos, y con él todas las caras de la pieza. Es deformación de forma libre (FFD), tal como la describieron Sederberg y Parry en 1986: cada punto de la retícula tira del espacio que lo rodea con un peso suave (de Bernstein), así que el resultado siempre es suave y participa toda la pieza.

- **Dos puntos a lo largo de un eje** curvan de forma lineal: mueve las dos esquinas superiores de un extremo y ese extremo se inclina o se engrosa.
- **Tres puntos** permiten que el centro se arquee: mueve los puntos centrales hacia arriba y una barra se arquea.
- **Más puntos** dan control local: una joroba en la parte trasera de un ratón mientras su parte delantera se queda quieta.
- La retícula sigue al rectángulo envolvente, así que crece con la pieza cuando cambias la base.

Los movimientos de la retícula que se cruzan entre sí pliegan la pieza sobre sí misma; la reconstrucción falla entonces con un mensaje que pide mover menos los puntos.

**Simetría.** Un **«Plano de simetría»** copia cada movimiento en el punto opuesto. Necesita que la jaula o la retícula sean simétricas respecto al plano: centra la base en el plano y los puntos se emparejan. Un movimiento cuyo simétrico no cae en ningún punto no se replica, y aparece un aviso. Consulta [Simetría y cómo mantener editables los esculpidos](guide:sculpt-editable).

**Superficies exactas y tolerancia de reajuste.** Después de mover los puntos, Thrivima reajusta cada cara cambiada como una superficie exacta y suave (NURBS), manteniendo las filas del borde con la continuidad pedida. **«Tolerancia de reajuste»** (0.05 mm por defecto) es cuánto puede alejarse la superficie reconstruida de la deformación exacta. La reconstrucción informa de la **desviación máxima**, las caras que cambió y la separación de cada borde en grados. Un veredicto verde significa dentro de tolerancia y separaciones de borde por debajo de 0.5°; ámbar significa un aviso (un G2 que salió como G1, un movimiento ignorado en un borde bloqueado); rojo significa un mal reajuste o una separación de borde por encima de 2°. Añade puntos a la rejilla o mueve menos para corregirlo.

**En la ventana gráfica.** Arrastra un punto para moverlo; Shift mantiene el movimiento perpendicular a la cara, Alt lo mantiene en el plano de la cara, Esc cancela un arrastre, y cada arrastre es un paso de deshacer. La tabla del panel admite desfases escritos en mm o en % de la cara, y sus acciones rápidas **«Suave»**, **«Aplanar»**, **«Simetría»** y **«Restablecer»** ordenan una jaula. Tab pasa de un tirador a otro y las teclas de flecha desplazan 0.1 mm (1 mm con Shift).
