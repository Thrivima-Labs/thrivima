A medida que los ensamblajes crecen necesitas formas de agrupar piezas, reutilizar grupos y probar alternativas sin copiarlo todo. Thrivima tiene cuatro, cada una para un trabajo distinto.

**Subensamblajes.** Un ensamblaje insertado en otro ensamblaje: una instancia que se mueve como un solo cuerpo, con sus propias relaciones de posición guardadas dentro.

- Usa uno para una unidad con identidad propia: algo que se fabrica, se compra, se prueba o se reutiliza como un todo (una rueda, una caja reductora, un motor con su soporte).
- Si cambias el subensamblaje, cambian todas sus instancias. La lista de materiales lo muestra como una línea sangrada con sus piezas debajo («Estructurado»), o lo deshace en sus piezas («Solo piezas»).
- Ponle relaciones de posición usando sus propias caras y los conectores de sus hijos, como a una pieza.
- «Editar en contexto» en un subensamblaje abre su propia pestaña de ensamblaje (o su documento) para cambiarlo ahí.
- Un ensamblaje no puede contenerse a sí mismo, ni directamente ni a través de otros: Thrivima rechaza la inserción y muestra la cadena.

**Grupos rígidos.** Varias instancias del mismo ensamblaje que conservan sus posiciones relativas actuales y se mueven como un solo cuerpo, sin relaciones de posición entre ellas.

- Más rápido que fijar cada pareja, y exactamente lo que una exportación para robots lee como un solo eslabón. [Agrupar en eslabones](cmd:assembly.groupLinks) propone grupos a partir de lo que se toca.
- Coloca antes los miembros: un grupo congela la separación entre ellos tal como está, y avisa de un miembro que no toca a ningún otro.
- No se comprueban interferencias entre los miembros. Al disolver un grupo, las piezas se quedan donde están.

**¿Cuál usar?** Una relación de posición fija es una interfaz que quizá quieras cambiar (un desfase, una inversión). Un grupo rígido es "esto es un solo cuerpo a efectos de movimiento". Un subensamblaje es "esto es una cosa con su propio nombre y su propia línea en la lista de materiales".

**Piezas de otro documento.** «Insertar desde otro documento» vincula una pieza o un ensamblaje de una biblioteca o de un documento de un proveedor. Fijado a una versión, nunca cambia hasta que actualices el vínculo; siguiendo el espacio de trabajo, muestra lo último. Fija a una versión todo lo que publiques. Los cambios hechos allí solo llegan a este ensamblaje a través de esa actualización.

**Iteraciones.** Otro diseño de la misma pieza, creado con [«Nueva iteración»](cmd:assembly.newIteration):

- La Pieza de la pieza se copia como una pestaña nueva ("Bracket · B") con los mismos identificadores de operación, así que la pieza conserva su identidad: las relaciones de posición, la fila de la lista de materiales y los planos se mantienen cuando una instancia cambia a ella.
- En el panel «Iteraciones y variantes», pasa el ratón sobre una iteración o configuración para **probártela**: se dibuja en su sitio con la forma antigua contorneada y una insignia de ajuste (choques con las vecinas, relaciones de posición que ya no se cumplen). Probar no escribe nada; elegirla es un solo cambio.
- Usa iteraciones para ideas que pueden acabar en un callejón sin salida, sin una rama y sin copias llamadas final2.

**Variantes.** Una variante es una configuración de montaje con nombre: qué iteración y configuración usa cada instancia, y cuáles están suprimidas.

- [«Guardar piezas como variante»](cmd:assembly.variant.save) registra el ensamblaje tal como está. «Usar variante» cambia todas las piezas en un solo paso que «Deshacer» revierte exactamente.
- [Gestionar variantes](cmd:assembly.variant.manage) muestra la matriz: piezas en filas, variantes en columnas.
- [«Comparar»](cmd:assembly.variant.compare) muestra otra variante en su sitio con las piezas que difieren contorneadas (o mantén pulsada B para que parpadeen).
- Las pestañas posteriores (lista de materiales, planos, exportaciones) leen instancias simples, así que siempre muestran la variante activa.

**Configuraciones, iteraciones, variantes, versiones.** Una configuración es un mismo diseño con valores distintos, todos válidos (una familia de tamaños). Una iteración es un diseño diferente de una pieza. Una variante es una elección de una por pieza. Una versión congela todo el documento. Prueba ideas como iteraciones, guarda las opciones de montaje como variantes y guarda una versión cuando hayas elegido una.

Pruébalo: [Grupos rígidos y subensamblajes](lesson:asm-rigid-sub), [Iteraciones y variantes](lesson:asm-variants), [Trae piezas](lesson:asm-bring-in).
