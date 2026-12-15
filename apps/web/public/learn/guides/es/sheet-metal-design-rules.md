Repasa esta lista antes de enviar una pieza. T es el espesor y R el radio interior de pliegue. Los talleres publican sus propias tablas: cuando las suyas difieran, mandan las suyas.

**Pliegues**

- Un solo radio interior para toda la pieza; aproximadamente T para acero y 5052, de 1 a 2 T para inoxidable, de 3 a 6 T para 6061-T6 (mejor: usa 5052-H32). 0.76 mm sirve para la mayoría de las piezas.
- Pestañas de al menos max(4 T, el mínimo del taller). Pon **«Pestaña mínima»** de la base a ese número para que las comprobaciones de Thrivima lo usen.
- Desahogo de pliegue donde un pliegue termina dentro de la chapa: anchura de al menos max(T, 0.76 mm), profundidad de al menos max(T + R + 0.4 mm, 1.5 T).
- Desahogo de esquina donde se encuentran dos pestañas.
- Dobladillos: interior de al menos T, retorno de unas 6 T, abertura de al menos T / 4.
- Pliega en dirección transversal a la laminación cuando puedas, e indica la dirección de laminación en el plano.

**Taladros, ranuras y bordes**

- Taladros y ranuras a al menos 4 T de un pliegue, o como mínimo absoluto a 2.5 T + R; mide desde el borde del taladro hasta donde empieza el pliegue. Más cerca, se estiran y se vuelven ovalados.
- Diámetro del taladro de al menos T (un láser puede cortar unos 0.5 T, pero esos taladros no son lo bastante redondos para un tornillo).
- Taladros separados al menos 2 T. Ningún proveedor publica una cifra firme: confírmalo con el tuyo.
- Taladros a al menos max(2 T, 1.6 mm) de un borde.
- Avellanados: ángulos estándar de 82°, 90°, 100° o 120°, con una profundidad no mayor de 0.6 T. La chapa más fina lleva en su lugar un avellanado conformado (embutido).
- Elementos de fijación autoremachables (tuercas PEM, espárragos, separadores): tamaño de taladro y distancia al borde según el catálogo de PEM (Fictiv sugiere al menos 2.5 veces el diámetro del taladro desde un borde), y la chapa debe tener al menos el espesor mínimo para ese elemento.

**Tolerancias: qué es lo normal**

| Qué | Tolerancia típica |
|---|---|
| Ángulo de pliegue | ±1° |
| De taladro a taladro, misma cara | ±0.13 mm |
| De pliegue a borde o taladro | ±0.25 mm |
| A través de dos pliegues | ±0.38 mm |
| A través de tres o más pliegues | ±0.76 mm (chapa fina) |

Las tolerancias se acumulan con cada pliegue. Pon los elementos que deben alinearse (patrones de taladros para una placa electrónica, las dos mitades de una bisagra) en la misma cara, o acótalos desde un mismo pliegue, y usa taladros rasgados o sobredimensionados donde las piezas se unen a través de pliegues.

**Corte por láser**

- Sangría de corte de 0.1 a 1.0 mm: dibuja el tamaño real, no compenses.
- Muescas de al menos max(T, 1 mm), lengüetas de al menos max(2 T, 3.2 mm), puentes de al menos T / 2.
- Texto de plantilla, o grábalo.

**Comprobación en Thrivima.** [«Desarrollo»](cmd:sheet.flatPattern) comprueba los propios pliegues: pestañas cortas, desahogos que faltan, desarrollos que se solapan y colisiones. [«Comprobar la fabricabilidad»](cmd:panel.dfm) añade las reglas de chapa metálica para taladros cerca de pliegues, el tamaño del taladro frente al espesor y el radio de pliegue, con la fuente de cada límite. Practica con [Arregla una pieza que no se puede plegar](lesson:sm-fix-unbendable).
