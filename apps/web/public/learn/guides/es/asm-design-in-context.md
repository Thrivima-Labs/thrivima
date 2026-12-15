**Diseñar en contexto** significa diseñar una pieza frente a sus vecinas tal como están en el ensamblaje: una carcasa cuyo alojamiento tiene el diámetro del rodamiento, una tapa que coincide con su base, una mordaza que se encuentra con la otra mordaza. Es la forma más potente de mantener bien las interfaces, y la manera más fácil de volver frágil un ensamblaje.

**Qué falla en otras herramientas.** Los vínculos vivos entre piezas reconstruyen una pieza cada vez que cambia su vecina. Los usuarios informan de:

- **Cascadas**: un cambio reconstruye una cadena de piezas, despacio, y algunas fallan lejos de donde se hizo el cambio.
- **Referencias circulares**: la pieza A se dimensiona a partir de B, y B se posiciona a partir de A; el modelo nunca se estabiliza.
- **Marcas de desactualización opacas** que dicen que algo cambió pero no qué.
- **Sorpresas**: una pieza de la que es responsable otra persona cambia porque editaste la tuya.

**Cómo lo mantiene explícito Thrivima.** Las piezas siguen siendo independientes. Todo lo que cruza de una pieza a otra se captura, se congela y se puede revisar.

- **«Editar en contexto»** abre la Pieza de una pieza con las demás instancias a su alrededor como fantasmas transparentes, exactamente donde las tiene el ensamblaje. [«Nueva pieza en contexto»](cmd:assembly.newPartInContext) hace lo mismo para una Pieza nueva, en el origen del ensamblaje.
- **Captura.** Cuando haces clic en una cara, arista o vértice de un fantasma (para croquizar sobre él, proyectarlo o colocar un taladro en él), sus números (plano, línea, círculo con centro y radio, punto) se copian en esta Pieza como una referencia. Un croquis o una operación usa entonces esa copia, nunca la otra pieza.
- **Congelado.** Reconstruir la pieza solo lee los números capturados. Nunca espera al ensamblaje, nunca entra en bucle a través de él, y se reconstruye siempre de la misma manera, para todos.
- **«Actualizar contexto».** Cuando el ensamblaje cambia, la isla de la parte superior de la Pieza indica que el contexto está desactualizado. Pulsa **«Actualizar contexto»** y todas las referencias se vuelven a capturar; Thrivima te dice cuántas se han movido y si alguna ha desaparecido. Una referencia perdida conserva sus últimos números hasta que la vuelvas a elegir.
- **Revisable.** Una actualización es un cambio en el historial, con su propia entrada. En una rama se fusiona y se revisa como cualquier otra edición, así que la pieza de nadie cambia sin un paso visible.
- **Las iteraciones las conservan.** Una nueva iteración de una pieza copia sus contextos capturados, así que sus referencias se siguen resolviendo.

**Cómo usarlo bien.**

- **Toma las menos referencias posibles.** Cada una es una dependencia que alguien tiene que tener en cuenta. Una tapa necesita la cara superior de la base y dos aristas, no todas las aristas.
- **Referencia interfaces, no geometría accesoria.** La cara sobre la que se apoya la tapa, la arista exterior del rodamiento, la cara de la mordaza. Nunca un redondeo, un chaflán o una arista que una operación posterior pueda dividir.
- **Mantén un solo sentido.** Las piezas de disposición controlan las piezas de detalle. Si dos piezas se necesitaran mutuamente, pon el número compartido en una variable o en una pieza de disposición.
- **No vincules los tamaños de las piezas compradas a las tolerancias.** Captura la arista del rodamiento para el diámetro nominal del alojamiento y después dale al alojamiento su ajuste como tolerancia.
- **Actualiza deliberadamente.** Después de un cambio de disposición, abre cada pieza en contexto, actualízala y comprueba interferencias en el ensamblaje.
- **Sabe cuándo no hacerlo.** Las piezas reutilizadas en otros productos, o de las que es responsable un proveedor, se diseñan de abajo arriba. Tráelas desde otro documento, fijadas a una versión.

**Dónde viven las referencias.** Una Pieza puede guardar varios contextos (uno por cada ensamblaje en el que se editó). El menú de la isla los muestra con su número de referencias, muestra u oculta uno y elimina uno al que ya no le quedan referencias.

Pruébalo: [Editar en contexto](lesson:asm-edit-in-context), [Nueva pieza en contexto](lesson:asm-new-in-context) y el [proyecto del tornillo de banco](lesson:asm-project-vice). Consulta también [De arriba abajo o de abajo arriba](guide:asm-top-down-bottom-up).
