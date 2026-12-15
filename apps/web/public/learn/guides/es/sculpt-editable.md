Una forma esculpida solo es útil en un producto si sobrevive al siguiente cambio: un cuerpo más largo, una pared más gruesa, una nueva fijación. «Deformar» es una operación del árbol como cualquier otra, así que con un poco de cuidado un esculpido sigue siendo tan editable como un redondeo.

**Qué guarda una «Deformar».** Ni una malla ni una copia de la superficie: guarda las caras sobre las que trabaja, el tamaño de la rejilla y los movimientos de los puntos como índices de la rejilla y milímetros (o, para una jaula del cuerpo, el tamaño de la retícula y los movimientos de sus puntos). Cada reconstrucción coloca la jaula sobre la cara tal como está ahora y aplica los mismos movimientos. Así:

- Haz la base más larga y la jaula se estira con la cara; el abultamiento se queda en el mismo sitio respecto a ella.
- Haz la base más alta y la retícula de una jaula del cuerpo crece con el rectángulo envolvente de la pieza.
- Las caras conservan sus nombres a través de una «Deformar», así que un vaciado, un taladro o un redondeo posterior sigue encontrando sus caras.

**«Deformar» al final, sobre una base limpia.**

1. **Controla la base con variables.** Pon la longitud, la anchura, la altura y la pared totales en [variables](guide:variables) y úsalas en el croquis y en la extrusión. Cambia la variable, no el croquis.
2. **Haz que la cara que esculpes tenga cuatro lados.** Redondea las aristas que la rodean con «Redondeo» después de la extrusión, en lugar de dibujar esquinas redondeadas en el croquis: un croquis con esquinas redondeadas crea una cara superior de ocho lados, que no admite una jaula.
3. **Los redondeos que bordean la cara esculpida van antes de la «Deformar».** Así los bordes de la cara son tangentes y puedes pedir G2.
4. **«Deformar» cerca del final.** Las operaciones que deben seguir la forma esculpida (un vaciado que mantiene una pared uniforme, un hueco para el pulgar en un lateral) van después; las que deben quedarse exactamente donde están (taladros de montaje, un alojamiento para la batería) pueden ir antes y, si están sobre una cara que cambia la «Deformar», compruébalas después.
5. **Una «Deformar» por idea.** Una corona, un hueco para el pulgar y una cintura en tres operaciones «Deformar» son más fáciles de cambiar, suprimir y comparar que una sola jaula que lleve las tres.

**Simetría.** La mayoría de los productos de mano son simétricos. Modela la base centrada en un plano (un rectángulo centrado en el origen es simétrico respecto a **«Derecha»**, X = 0, y **«Frontal»**, Y = 0) y pon ese plano en el **«Plano de simetría»** de la «Deformar». Cada movimiento se copia en el punto opuesto de la jaula, así que esculpes una mitad y obtienes las dos. Funciona con jaulas de caras y jaulas del cuerpo.

La simetría necesita que los puntos formen parejas a ambos lados del plano:

- Centra la base en el plano. Una pieza desplazada respecto al plano crea una jaula cuyos puntos simétricos caen entre puntos de la rejilla: esos movimientos no se replican, y la reconstrucción te avisa.
- En una jaula de caras, los puntos se emparejan según u o v. Con un número impar de puntos (5, 7, 9) la fila central está sobre el plano y los movimientos ahí son su propio simétrico; con un número par, cada punto tiene pareja.
- Mueve solo una mitad. Un movimiento a cada lado además del simétrico suma los dos.

El botón **«Simetría»** del panel de «Deformar» hace algo relacionado pero distinto: copia una vez una mitad de la jaula actual sobre la otra, así que los movimientos posteriores no se replican.

**Cambiar el esculpido.** Edita la «Deformar» y arrastra o escribe nuevos desfases; cada cambio es un paso de deshacer. Para probar una variante, duplica el documento o trabaja en una rama en lugar de apilar operaciones «Deformar». Para volver a ver la base sin más, suprime la «Deformar»: la pieza vuelve al instante a su forma paramétrica.

**Qué rompe un esculpido.**

- **La cara que usa ha desaparecido.** Si un cambio en la base elimina o divide la cara elegida (un nuevo redondeo que la atraviesa, un croquis con esquinas redondeadas), la «Deformar» informa de que la cara ya no existe o no admite una jaula. Vuelve a seleccionar la cara.
- **La rejilla ya no encaja.** Cambiar el tamaño de la rejilla desde el panel conserva la forma; cambiar los números a mano mueve los índices.
- **Movimientos demasiado grandes para el nuevo tamaño.** Un abultamiento de 10 mm en una losa de 120 mm es suave; en una losa de 40 mm es un pico. Revisa los movimientos cuando cambies mucho la base, y escálalos a mano si hace falta.

Practica esto en [Esculpido simétrico respecto a un plano](lesson:sculpt-symmetry).
