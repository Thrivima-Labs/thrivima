Una versión es para el equipo de diseño: una instantánea a la que puedes volver. Una **liberación** es para todos los demás: compras, producción, proveedores, clientes. Dice "este elemento, en esta revisión, está aprobado para fabricarse", y esa afirmación nunca debe cambiar por debajo de ellos.

**Qué es una liberación en Thrivima.** Una liberación fija una versión inmutable y enumera **elementos** de ella: una Pieza entera (u otra pestaña), o piezas sueltas de una Pieza. Cada elemento recibe:

- un **número de pieza**, texto libre como `TH-1001`, que nombra el elemento para el almacén y las compras;
- una **revisión**, la siguiente letra para ese elemento salvo que escribas una (A, luego B, y así sucesivamente).

También tiene un título, notas y, opcionalmente, **aprobadores**: personas con acceso para comentar que deben darle el visto bueno. Crea una en «Liberaciones» ([Nueva liberación](cmd:release.create)), o haz clic derecho en una versión y elige **«Liberar esta versión»**. El formulario puede guardar por ti una nueva versión de la rama, o liberar una existente.

**Estados.**

| Estado | Significa | Siguiente |
|---|---|---|
| Esperando aprobación | enviada a sus aprobadores | aprobada cuando todos los aprobadores la aprueban; rechazada si alguno la rechaza |
| Aprobada | todos la aprobaron | liberada en el acto (por defecto), o cuando el autor pulsa «Liberar» |
| Liberada | oficial: fabrica esto | obsoleta, cuando ya no deba fabricarse |
| Rechazada | un aprobador dijo que no, con un motivo | nada; sus letras de revisión vuelven a quedar libres |
| Obsoleta | ya no debe fabricarse | se queda en el historial para la trazabilidad |

Una liberación sin aprobadores queda aprobada en cuanto se crea. Nada más de una liberación puede cambiar después de crearla: ni sus elementos, ni sus revisiones, ni su versión. Cada acción sobre ella se registra con quién la hizo y cuándo.

**¿Revisión o nuevo número de pieza?** La regla que sigue la mayoría de las empresas es **forma, ajuste y función**. Si la pieza cambiada sigue siendo intercambiable con la antigua (encaja en los mismos sitios, funciona igual, y las antiguas y las nuevas pueden mezclarse en el almacén), es una nueva **revisión** del mismo número de pieza. Si no lo es (se movió un patrón de taladros, cambió una cara de contacto, ahora necesita otro tornillo), es un **nuevo número de pieza**, porque una pieza antigua y una nueva en el mismo cajón serían un error esperando a ocurrir.

- Placa engrosada de 6 a 8 mm, mismos taladros, sigue encajando: revisión B.
- Patrón de taladros cambiado de 56 a 60 mm: nuevo número de pieza.
- Corregida una nota del plano, geometría sin cambios: una revisión del plano; muchas empresas también revisan la pieza para que ambos vayan a la par.

**Letras de revisión.** Thrivima cuenta las revisiones por elemento: A, B, … Z, luego AA, AB, y así sucesivamente. Puedes escribir una revisión en su lugar (letras, dígitos, `.`, `-` y `_`), por ejemplo `01` o `P1` para un prototipo, siempre que ese elemento no la haya usado. Muchas empresas siguen ASME Y14.35, que omite las letras I, O, Q, S, X y Z porque se confunden fácilmente con dígitos; si la tuya lo hace, escribe tú la revisión cuando la siguiente letra fuera una de esas. Algunas también usan números para los prototipos y letras a partir de la primera liberación de producción.

**Números de pieza.** Mantenlos sencillos y únicos. Los números "inteligentes" que codifican material, tamaño o proyecto (`AL-PLT-80x50-6`) se vuelven incorrectos en cuanto cambia la pieza y el código deja de encajar; una secuencia simple (`TH-1001`) nunca. Pon la descripción en el nombre y las propiedades de la pieza, no en el número. Cuando liberas la siguiente revisión, Thrivima sugiere el último número de pieza del elemento, así que las revisiones de una pieza se quedan bajo un mismo número.

**Aprobadores.** Nombra a las personas que deben dar el visto bueno: normalmente el responsable de diseño y alguien de producción o de calidad. Reciben una notificación, ven la liberación con sus elementos y su versión, y la aprueban o la rechazan (un rechazo debe explicar el motivo). Con **«Liberar en cuanto todos aprueben»** desactivado, la liberas tú una vez aprobada: útil cuando la fecha de liberación es una decisión en sí misma.

**Comprobación de fabricabilidad.** Si una Pieza declara su proceso de fabricación, el formulario de liberación ejecuta sus comprobaciones de diseño antes de crear la liberación: los errores pueden bloquear la liberación, los avisos deben confirmarse, y el informe se guarda con la liberación.

**Obsoleta.** Liberar la revisión B no hace obsoleta la A. Deja A liberada cuando las piezas fabricadas según A sigan siendo válidas. Márcala como obsoleta cuando ya no deba fabricarse ni usarse, por ejemplo porque A no es segura o no encaja en el nuevo ensamblaje. Los planos y las listas de materiales la muestran entonces como obsoleta. Marcar como obsoleta no se puede deshacer; la liberación y su versión se quedan en el historial, así que una pieza encontrada en una estantería siempre se puede rastrear hasta su geometría exacta.

**Ver el historial de una pieza.** En «Liberaciones», **«Por pieza»** enumera las revisiones de cada elemento en orden, marca la vigente y enlaza cada revisión con su liberación. Esta es la vista que hay que darle a compras: qué revisión pedir hoy y qué hubo antes.

**Liberaciones y órdenes de cambio.** En la mayoría de las empresas una liberación sigue a una orden de cambio (una ECO o ECN) que dice qué cambia y por qué. Cita la orden de cambio en las notas de la liberación y en la rama y la revisión que hicieron el cambio, para que el rastro desde el "por qué" hasta el "qué" y el "aprobado" esté completo. La lección de proyecto [Un cambio de ingeniería de principio a fin](lesson:ver-team-project) lo recorre paso a paso; [Libera un diseño con una revisión](lesson:ver-release) practica el propio formulario de liberación.
