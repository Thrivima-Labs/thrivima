Hay dos formas de construir un ensamblaje, y la mayoría de los productos reales usan las dos. La elección decide dónde vive cada cota, así que tómala a propósito.

**De abajo arriba (bottom-up).** Cada pieza se diseña por separado, en su propia Pieza, y después se coloca con relaciones de posición. Nada en una pieza sabe nada de otra.

- Bueno para piezas compradas (rodamientos, motores, tornillos), piezas reutilizadas en varios productos y piezas de las que es responsable un proveedor u otro equipo.
- Los cambios se quedan en local: editar un soporte no puede romper una carcasa.
- El riesgo son las interfaces. Dos piezas que deben coincidir (un alojamiento y un rodamiento, un patrón de taladros y sus tornillos) solo coinciden porque alguien escribió dos veces el mismo número. La [comprobación de interferencias](cmd:assembly.interference) del ensamblaje es donde eso falla.

**De arriba abajo (top-down).** Las piezas se diseñan desde el ensamblaje: un croquis de disposición o una primera pieza fija las medidas clave, y las demás piezas toman de ahí sus interfaces.

- Bueno para piezas que solo tienen sentido juntas: una tapa y su base, una carcasa y su rodamiento, las dos mitades de una envolvente, mordazas que deben encontrarse.
- Un cambio arriba se propaga a todas las piezas que dependen de él.
- El riesgo es la dependencia oculta. Cambias la disposición y se mueven piezas en las que no estabas pensando. Las herramientas CAD clásicas también sufren aquí reconstrucciones en cascada y referencias circulares.

**Tres formas de trabajar de arriba abajo en Thrivima.**

| Forma | Qué es | Úsala cuando |
|---|---|---|
| Varias piezas en una Pieza | Modélalas una junto a otra; las operaciones posteriores ven las piezas anteriores. Una [relación de posición en la Pieza](lesson:asm-studio-mates) coloca una sobre otra. | Una misma persona diseña las piezas juntas y cambian juntas |
| Variables compartidas | Variables del documento usadas por varias Piezas | Unos pocos números (una pared, un paso, una anchura) controlan muchas piezas |
| Diseño en contexto | [«Editar en contexto»](cmd:assembly.editInContext) o [«Nueva pieza en contexto»](cmd:assembly.newPartInContext) captura caras y aristas de una pieza vecina en la Pieza de la pieza | Las piezas viven en Piezas separadas pero deben encajar con una vecina tal como está en el ensamblaje |

El diseño en contexto es el más potente y el que hay que usar con cuidado: consulta [Diseño en contexto y sus riesgos](guide:asm-design-in-context).

**Un flujo de trabajo que se sostiene.**

1. Empieza por la pieza que fija la disposición (el bastidor, la base, el chasis). Pon sus medidas clave en variables.
2. Insértala la primera en el ensamblaje: queda fija en el origen y todo lo demás se coloca respecto a ella.
3. Trae las piezas compradas de abajo arriba, desde la biblioteca de piezas normalizadas o desde otro documento, y añádeles relaciones de posición.
4. Diseña en contexto las piezas que deben encajar con ellas, tomando las menos referencias posibles, de caras que definen la interfaz.
5. Une todo con relaciones de posición que correspondan a cómo se mueve en realidad, y luego comprueba los grados de libertad: solo debería quedar el movimiento previsto. Consulta [Todos los tipos de relación de posición](guide:asm-mate-types).
6. Después de cada cambio de disposición, actualiza los contextos deliberadamente y comprueba interferencias en ambos extremos de cada movimiento.

**Regla práctica.** Las dependencias deberían ir en un solo sentido: de la disposición a los detalles, nunca al revés. Si una pieza controla a su vecina y a la vez se dimensiona a partir de ella, saca esa decisión a una variable o a una pieza de disposición que lean ambas.

Pruébalo: [Nueva pieza en contexto](lesson:asm-new-in-context), [Editar en contexto](lesson:asm-edit-in-context) y el [proyecto del tornillo de banco de arriba abajo](lesson:asm-project-vice).
