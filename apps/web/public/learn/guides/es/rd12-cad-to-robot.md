Una descripción de robot es el modelo CAD reducido a lo que necesitan un controlador y un simulador: eslabones rígidos, las articulaciones entre ellos con sus ejes y límites, la masa y la inercia de cada eslabón, y mallas para dibujar y detectar colisiones. Thrivima la escribe a partir del ensamblaje: [«Exportar URDF»](cmd:assembly.exportUrdf) para ROS, LeRobot y PyBullet, o [«Exportar MJCF»](cmd:assembly.exportMjcf) para MuJoCo.

**De dónde sale cada parte del archivo**

| En el archivo | Del ensamblaje |
|---|---|
| eslabones (links) | grupos rígidos; una pieza que no está en ningún grupo y que toca una articulación es un eslabón propio; los elementos de fijación con relación fija se unen al eslabón al que están fijados |
| articulaciones (joints) | relaciones de posición de revolución, deslizantes y cilíndricas; las relaciones fijas se convierten en articulaciones fijas |
| eje y origen de la articulación | los conectores de la relación de posición |
| límites | los límites de la relación de posición (los grados pasan a radianes, los milímetros a metros) |
| masa e inercia | el material o la densidad de cada pieza, sumados por eslabón |
| mallas | una por eslabón; el límite de 200,000 triángulos de MuJoCo se cumple dividiendo una malla sin simplificarla |
| fotograma clave (keyframe) | la postura del ensamblaje en el momento de exportar |

Así que el trabajo está en el ensamblaje, no en el archivo:

- **Agrupa las piezas en eslabones según cómo se mueven.** La carcasa de un servo pertenece al eslabón al que está atornillada; su brazo mueve el eslabón siguiente. RD-12 tiene 13 eslabones: el cuerpo (bandeja, carcasa, servos de balanceo) y, por cada pata, una coxa (soporte, servo de cabeceo), un muslo (fémur, servo de rodilla) y una espinilla (tibia, pie).
- **Pon los conectores de las articulaciones en el eje de salida del servo.** Así la articulación gira exactamente alrededor de la misma línea que el motor.
- **Orienta los ejes de forma coherente.** Los ejes de cabeceo y de rodilla de RD-12 apuntan todos hacia +Y, así que el mismo ángulo significa el mismo movimiento en todas las patas.
- **Nombra las articulaciones pensando en el código.** `fr_hip_pitch`, `rl_knee`: los nombres van directamente a los archivos y a todos los scripts.
- **Dale masa a cada pieza.** Un servo sustituto necesita una densidad que dé su masa real; doce de ellos son un tercio del robot.

**Límites de las articulaciones**

Los límites son topes físicos, definidos donde una pieza chocaría con algo o donde una articulación llegaría a una postura que el controlador nunca debería usar:

| Articulación | Límites | Por qué |
|---|---|---|
| balanceo de cadera | ±10° | los huecos de hombro y el espacio barrido por las caderas delanteras |
| cabeceo de cadera | -45° a 80° | el fémur contra el soporte y la carcasa |
| rodilla | 0° a 120° | de recta a plegada; en un solo sentido |

Lleva cada articulación a ambos límites en el ensamblaje y comprueba interferencias ahí. El simulador aplica los mismos límites, así que una postura que choca en el CAD choca en la simulación.

**Base fija o libre**

Un brazo está soldado al mundo: su eslabón base es fijo. Un robot que camina no lo está: expórtalo con **«Base»: «Libre»** para que el cuerpo pueda caer, ponerse de pie y caminar. Thrivima entonces coloca el robot de pie sobre el suelo y guarda la postura actual como fotograma clave.

**La comprobación de ida y vuelta**

Después de escribir los archivos, Thrivima los vuelve a leer, los lleva a posturas aleatorias y compara dónde acaba cada eslabón con dónde lo pone el ensamblaje. Una desviación por debajo de 0.1 mm significa que los sistemas de coordenadas, los ejes y los límites son correctos. Una grande suele significar un conector fuera de su eje o un eje de articulación que apunta en el sentido equivocado.

**Lo que el simulador necesita y el CAD no tiene**

- **Actuadores.** El ST3215 a 12 V: par limitado a ±2.9 N·m (bloqueo), unos 4.7 rad/s; ganancias de control de posición como kp 18, kv 0.4.
- **Contacto.** Fricción de tipo goma en los pies de TPU; el pie esférico da un único punto de contacto limpio.
- **Todo lo que no está modelado.** La batería de RD-12 no estaba en el CAD: añade su masa al cuerpo.

**Hazlo caminar y luego lee los números**

El RD-12 original, exportado desde Thrivima y puesto a trotar en MuJoCo con una marcha diagonal de 0.5 s:

| Medida | Resultado |
|---|---|
| velocidad | unos 0.19 m/s |
| deriva lateral en 10 s | 5–6 cm |
| balanceo / cabeceo del cuerpo | menos de 5° / menos de 4° |
| par máximo de servo | 0.97 N·m, un tercio del par de bloqueo |
| velocidad máxima de articulación | 4.6 rad/s, justo por debajo del límite del servo |

Una velocidad máxima de articulación cercana al límite del servo indica que la marcha es tan rápida como permiten estos servos. Un par máximo de un tercio del de bloqueo indica que las patas podrían ser más largas o el robot más pesado, pero no ambas cosas.

**Cambia, vuelve a exportar, vuelve a ejecutar**

Cuando un cambio de diseño afecta a la cinemática (la longitud de un eslabón, la posición de una articulación, una pieza más pesada), exporta de nuevo y vuelve a ejecutar las mismas comprobaciones. Una tibia más corta (`tibia_l` de 130 a 110 mm) baja las caderas y el par en la rodilla; la simulación te dice si la marcha sigue levantando los pies del suelo. Consulta la [visión general de RD-12](guide:rd12-overview) para ver el presupuesto de par que hay detrás de estos números.
