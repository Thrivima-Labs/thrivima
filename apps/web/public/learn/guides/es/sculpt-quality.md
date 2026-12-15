Una superficie esculpida puede parecer suave en la vista sombreada y aun así tener un pliegue, una ondulación o una pared demasiado delgada. El sombreado oculta pequeños cambios de curvatura; la fabricación y el ojo no. Comprueba estos puntos antes de enviar la pieza a ningún sitio.

**1. Lee el informe de reconstrucción.** Cada «Deformar» informa de lo que ha conseguido, en el panel de «Deformar» y en la operación:

- **Desviación máxima**: cuánto se aleja la superficie exacta reajustada de la deformación ideal. Debería estar por debajo de la **«Tolerancia de reajuste»** (0.05 mm por defecto). Si la supera, añade puntos a la jaula o mueve menos.
- **Separación en el borde**: el peor ángulo, en grados, entre la cara esculpida y su vecina en el borde. Por debajo de 0.5° es verde; por encima de 2° es un pliegue visible.
- **Avisos**: un borde G2 construido como G1 porque la vecina es una arista viva, un movimiento ignorado porque estaba en un borde bloqueado, una simetría que no encontró ningún punto. Cada uno dice qué hacer.

**2. Franjas cebra.** Abre **«Análisis»** en la barra lateral derecha y elige **«Franjas cebra»** (o ejecuta «Franjas cebra» desde la paleta de comandos). Las franjas son el reflejo de una habitación rayada, igual que se revisa la carrocería de un coche en un túnel de luz. Gira la pieza despacio, para que las franjas crucen los bordes en ángulo:

| Qué hacen las franjas en un borde | Continuidad | Qué significa |
|---|---|---|
| Saltan de lado o se cortan | G0 | Un pliegue: las caras se encuentran formando un ángulo |
| Se encuentran pero giran bruscamente | G1 | Tangente, pero la curvatura salta: una línea apagada en los brillos |
| Fluyen suavemente | G2 | Curvatura continua: el brillo pasa de largo |

Dentro de una cara, busca franjas que tiemblen, se estrechen o se separen de golpe. Eso es un bulto o una zona plana: normalmente un punto que se movió más que sus vecinos en una jaula fina. **«Suave»** en el panel de «Deformar» iguala los desfases.

No todos los bordes tienen que ser G2. Las superficies visibles, que se tocan y brillantes (la parte superior de un ratón, una botella) quieren G2 donde importa; las superficies mate, texturizadas u ocultas están bien en G1. Un redondeo siempre se encuentra con sus caras en G1.

**3. Continuidad de arista.** Selecciona una arista y ejecuta **«Continuidad de arista»**: el panel «Análisis» indica si es G0, G1 o G2, con el ángulo entre las caras y el radio de curvatura a cada lado. Úsalo para confirmar lo que sugieren las franjas.

**4. Curvatura.** **«Curvatura»** en el panel «Análisis» colorea la pieza según su curvatura e informa del radio más pequeño de cada cara. Importa para la fabricación:

- Una fresa de punta esférica de **CNC** no puede entrar en un radio cóncavo más pequeño que su propio radio; consulta [esquinas interiores](guide:cnc-inside-corners).
- Un **vaciado** o un **engrosado** hacia dentro no puede seguir un radio convexo más pequeño que la pared: el desfase interior se pliega sobre sí mismo y la operación falla. Mantén el radio convexo más pequeño por encima del espesor de pared.
- Un **molde** necesita ángulo de desmoldeo; un lateral esculpido que se inclina hacia el lado equivocado es un destalonado. Compruébalo con **«Ángulo de desmoldeo»** en el mismo panel.

**5. Espesor de pared.** «Deformar» mueve el exterior de una pieza vaciada o engrosada, no siempre el interior. Un hueco de 3 mm presionado en una pared de 2.5 mm la atraviesa. Ejecuta **«Espesor»** en el panel «Análisis» (informa de la pared más delgada y de dónde está), y o bien deforma antes del vaciado, para que el vaciado siga el exterior esculpido, o mantén los movimientos bien dentro de la pared.

**6. Para impresión 3D.**

- Espesor de pared: Formlabs recomienda al menos **1 mm** para paredes en FDM y 0.2 mm para SLA. En piezas de mano, 2 mm o más se siente sólido.
- Voladizos: una parte inferior esculpida que se inclina más de unos 45° respecto a la vertical necesita soportes en FDM. Imprime la pieza sobre su cara más plana.
- La impresora ve una malla: exporta con una tolerancia fina para que las facetas de una superficie esculpida queden por debajo de lo que puedes ver o tocar.

**7. Compara con la base.** Suprime la «Deformar» para ver la base paramétrica, o guarda una copia de la base como segunda pieza y ejecuta **«Desviación»** para ver cuánto movió el esculpido cada zona. Grandes desviaciones donde encaja otra pieza significan que el esculpido llega a un sitio donde no debería.

**8. Sujétala.** Ningún análisis sustituye a una impresión en la mano. Como una «Deformar» conserva su jaula, la siguiente iteración está a unos pocos números de distancia. Consulta [nociones básicas de diseño ergonómico](guide:sculpt-ergonomics).
