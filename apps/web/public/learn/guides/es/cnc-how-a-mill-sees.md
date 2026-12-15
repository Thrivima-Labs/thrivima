Una fresadora quita material con una herramienta redonda que gira. Casi todas las reglas de diseño para CNC se derivan de dos hechos: **la herramienta es redonda** y, en una máquina de 3 ejes, **solo llega desde arriba**.

**La herramienta es redonda.** Una fresa de punta es un cilindro con filos de corte en su costado y en su punta. Puede cortar una pared recta y un suelo plano, pero donde dos paredes se juntan dentro de un cajeado deja un radio igual a su propio radio. Una esquina vertical interior viva no se puede fresar en absoluto; consulta [Esquinas interiores](guide:cnc-inside-corners).

**Llega desde arriba.** En una fresadora de 3 ejes la herramienta permanece vertical y se mueve en X, Y y Z. Puede alcanzar todas las caras que ve mirando en vertical hacia abajo. Las caras de los lados de un cajeado que se inclinan hacia fuera (destalonados), los taladros en el costado de la pieza y las caras de la parte inferior exigen dar la vuelta a la pieza y sujetarla de nuevo: una nueva **sujeción**.

**Las sujeciones cuestan tiempo.** Cada sujeción supone soltar, limpiar, volver a sujetar y volver a buscar el cero: de 15 a 30 minutos del tiempo de un operario, y el riesgo de desalinear los elementos cortados en una sujeción con los cortados en otra. Apunta a una sola sujeción; dos (arriba y abajo) es habitual; más de tres o cuatro es señal de que hay que rediseñar o pagar por 5 ejes.

**En qué es buena la máquina.**
- Caras planas, paredes rectas, cajeados con esquinas redondeadas, taladros redondos, chaflanes y redondeos en aristas exteriores.
- Elementos orientados todos hacia el mismo lado.
- Profundidades moderadas en comparación con el diámetro de la herramienta (consulta [Profundidad de cavidades y alcance](guide:cnc-depth-walls)).

**En qué es mala.**
- Esquinas interiores vivas, ranuras profundas y estrechas, paredes delgadas y altas, destalonados, y taladros que no son redondos o no son perpendiculares a una cara que pueda alcanzar.
- Grandes superficies de forma libre: posibles con pasadas de acabado 3D, pero lentas, y el acabado deja ver el paso lateral.

**Compruébalo en Thrivima.** Abre [«Comprobaciones de diseño»](cmd:panel.dfm) y pon el proceso de la pieza en «Fresado CNC». Las comprobaciones leen el modelo real: el radio de las esquinas interiores frente a la fresa y a la profundidad del cajeado, cuánto tiene que penetrar una herramienta, el espesor de pared, la profundidad de los taladros, los taladros roscados y la **zona que la herramienta no alcanza** desde las direcciones de sujeción (por defecto desde arriba y desde abajo). Cada problema se resalta en el modelo con la regla y su fuente.
