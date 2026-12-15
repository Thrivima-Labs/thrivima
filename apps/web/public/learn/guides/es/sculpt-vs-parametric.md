La mayor parte de una pieza se dibuja mejor con números: un croquis, una extrusión, taladros en posiciones indicadas, redondeos de un radio indicado. Algunas formas no son así. El abultamiento para la palma, la joroba de un ratón, la cintura suave de una botella o el hueco donde descansa el pulgar se juzgan a ojo y con la mano, no con una cota. Esculpir es la forma de crear esas formas sin renunciar al modelo exacto y editable que hay debajo.

**Qué significa esculpir en Thrivima.** [Deformar](tool:deform) mueve los puntos de una jaula de control y las superficies de la pieza los siguen. Hay dos modos:

- **«Jaula de caras»**: una rejilla de puntos (de 2 a 12 en cada dirección) colocada sobre una cara. Empuja un punto hacia fuera o tira de él hacia dentro según la normal de la cara, o muévelo en x, y, z; la cara se reconstruye de forma suave a través de los puntos movidos y sigue unida a sus vecinas.
- **«Jaula del cuerpo»**: una retícula de puntos (de 2 a 6 por eje) alrededor del rectángulo envolvente de la pieza. Mover los puntos de la retícula curva, estrecha, abomba o entalla toda la pieza a la vez.

El resultado sigue siendo una representación de contorno (B-rep) exacta: cada cara es una superficie precisa (un parche NURBS donde se curvó), el sólido sigue cerrado y las caras conservan sus nombres. Los redondeos, vaciados, taladros y planos posteriores a «Deformar» siguen encontrando sus caras, y la exportación STEP lleva las superficies exactas, no una malla.

**Esculpir no es esculpir mallas.** Herramientas como Blender o ZBrush empujan millones de triángulos. Eso es ideal para personajes y arte, pero una malla no tiene caras exactas que acotar, redondear o mecanizar, y un taller CNC o un fabricante de moldes te pedirá un STEP. «Deformar» de Thrivima mueve unos pocos puntos de control y reajusta superficies reales. Obtienes formas más simples y suaves, que es lo que necesita un producto.

**Cuándo usar cada cosa.**

| Usa operaciones paramétricas cuando | Usa «Deformar» cuando |
|---|---|
| La forma tiene un tamaño, un ángulo o una posición indicados (un alojamiento, una cara de montaje, una ranura) | La forma se juzga a ojo o con la mano (un abultamiento, una corona, un hueco) |
| Otra pieza encaja contra ella | Nada encaja contra ella, o solo en sus bordes |
| La cambiarás más adelante con un número | La cambiarás más adelante a ojo |
| Debe mecanizarse o medirse con exactitud | Solo tiene que ser suave y estar dentro de una tolerancia |

La mayoría de los buenos productos usan ambas: una base paramétrica que lleva todos los ajustes, y una «Deformar» cerca del final del árbol para las partes que toca la mano.

**Un orden de trabajo sensato.**

1. Modela la base de forma paramétrica, controlada por [variables](guide:sculpt-editable): tamaño total, pared, las caras que tocan otras piezas.
2. Redondea las aristas alrededor de la cara que vas a esculpir, para que sus bordes sean tangentes. Solo así se puede mantener un borde con continuidad de curvatura (G2).
3. Añade «Deformar». Usa una jaula de caras para una cara y una jaula del cuerpo para toda la forma.
4. Haz el vaciado y añade los taladros y los salientes de fijación después, cuando deban seguir la forma esculpida; antes, cuando deban quedarse exactamente donde están.
5. [Comprueba las superficies](guide:sculpt-quality) con franjas cebra y el informe de reconstrucción.

**Qué admite una jaula y qué no.** Una jaula de caras necesita una cara cuyo contorno sean los cuatro lados de su superficie: el lateral de una caja, la parte superior de una losa, la pared de un cilindro (cerrada en redondo), una superficie de recubrimiento o de contorno. Una cara con un agujero, o con un contorno recortado como la parte superior de una extrusión de rectángulo redondeado (ocho aristas), no puede llevar una jaula. Usa en su lugar una jaula del cuerpo, o construye la forma de modo que la cara que quieres esculpir tenga cuatro lados (redondea las aristas después de la extrusión, no en el croquis). «Deformar» necesita el núcleo geométrico del servidor de Thrivima.

**Hasta dónde empujar.** Los movimientos de una fracción del tamaño de la cara dan resultados suaves. Los movimientos grandes en una jaula gruesa se amontonan cerca de los puntos movidos; los movimientos grandes de la retícula pueden plegar una pieza sobre sí misma, y la reconstrucción lo indica. Haz los cambios grandes en la base y deja «Deformar» para las últimas decenas de por ciento de la forma.

Empieza con [Empuja y tira de una losa con una jaula de caras](lesson:sculpt-face-cage).
