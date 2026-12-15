Thrivima guarda cuatro tipos de registro sobre un diseño. Responden a preguntas distintas, y usar el adecuado para cada tarea es la mayor parte de lo que significa un buen control de versiones.

| Registro | Qué es | Quién lo crea | ¿Puede cambiar? | La pregunta que responde |
|---|---|---|---|---|
| Historial | cada edición en una rama, en orden | Thrivima, automáticamente | no, solo crece | ¿Qué pasó y quién lo hizo? |
| Versión | un punto con nombre en una rama | tú, cuando importa | nunca | ¿A qué diseño nos referíamos? |
| Rama | una línea de cambios separada a partir de un punto de partida | tú, para una idea o un cambio | sí, es donde se trabaja | ¿Dónde puedo trabajar sin molestar a los demás? |
| Liberación | elementos de una versión con números de pieza y revisiones, aprobados | tú, y después los aprobadores | no, salvo su estado (liberado, obsoleto) | ¿Qué está aprobado para fabricar? |

**Historial.** Cada edición, desde una cota cambiada hasta una fusión, es una entrada en el historial de la rama con una descripción sencilla ("Set Plate depth to thickness", "Merged branch stiffer into main"), el autor y la hora. Ábrelo en [«Versiones e historial»](cmd:panel.versions). Haz clic derecho en cualquier cambio para:

- **«Comparar con la actual»**: qué ha cambiado desde entonces.
- **«Restaurar a este cambio»**: dejar la rama como estaba justo después de él, como un nuevo cambio.
- **«Rama desde este cambio»**: empezar una rama en ese punto.

Deshacer solo funciona con tus propias ediciones. Si un compañero cambió el redondeo mientras tú cambiabas el croquis, tu deshacer revierte tu cambio en el croquis y deja su redondeo intacto. Deshacer es para los últimos segundos de tu propio trabajo; restaurar y comparar son para todo lo demás.

**Versiones.** Pulsa **«Guardar versión»** en la cabecera de «Versiones» ([Guardar versión](cmd:version.save)), ponle nombre y descríbela. Una versión es una instantánea de todo el documento: todas las Piezas, ensamblajes, planos y listas de materiales juntos, así que dentro de una versión un plano y el modelo que muestra nunca pueden contradecirse. Guarda una cuando un diseño salga del equipo: enviado para presupuesto, impreso para una prueba, mostrado en una revisión de diseño, liberado. Pon a las versiones nombres que se ordenen y se lean bien (V1, V2 o "Quote 2026-03"), y usa la descripción para el porqué.

Haz clic en una versión para abrirla en solo lectura: su árbol de operaciones y su geometría reconstruidos en ese punto, con **«Comparar con main»**, **«Rama desde aquí»** y **«Restaurar en main»**. Restaurar cambia la rama para que coincida con la versión como un solo cambio, llamado "Restored V1" en el historial; no elimina nada, y deshacer lo revierte.

**Ramas.** Un documento nuevo tiene una rama, **main**. Crea otra desde el menú de ramas de la cabecera ([Nueva rama](cmd:branch.create)): ponle nombre y ya estás en ella. La rama empieza como una copia de su origen y a partir de ahí tiene su propio historial, sus propias versiones y su propio deshacer. Cambia de rama desde el mismo menú; la cabecera siempre muestra en qué rama estás.

Usa una rama cuando un cambio:

- puede no salir bien (un experimento);
- va a llevar más de una sesión, y mientras tanto los demás necesitan que main sea estable;
- debe comprobarlo otra persona antes de que cuente (una revisión);
- es un cambio de ingeniería que se convertirá en una nueva revisión.

Los cambios de una rama solo llegan a main cuando la rama se **fusiona**, directamente o a través de una revisión de diseño. Consulta [Fusionar un modelo paramétrico, y los conflictos](guide:ver-merging-conflicts) y [Revisiones de diseño](guide:ver-design-reviews).

**Liberaciones.** Una liberación toma elementos de una versión (una Pieza entera, o piezas sueltas de ella), da a cada uno un número de pieza y la siguiente letra de revisión, y lo envía a las personas que deben aprobarlo. Una vez liberada, "pieza TH-1001 revisión B" significa exactamente esa geometría para siempre. Consulta [Liberaciones, revisiones y números de pieza](guide:ver-releases-revisions).

**Cómo elegir entre restaurar, crear una rama y deshacer.**

- Te equivocaste hace un momento: **deshacer**.
- El diseño fue por mal camino durante la última hora o el último día, y main debería volver atrás: **guarda una versión de donde estás** y luego **restaura** la versión buena. Ambos estados quedan registrados.
- Quieres seguir trabajando en la idea abandonada sin molestar a main: **crea una rama desde** su versión.
- Solo quieres ver qué era distinto: **compara**. Comparar nunca cambia nada.

**Comparar.** Cada comparación se muestra de dos formas. En palabras: las operaciones, los parámetros, las variables, las líneas de OpenSCAD, las relaciones de posición e instancias del ensamblaje, las hojas de planos y las propiedades de la lista de materiales que difieren, cada uno con su valor antiguo y nuevo. En 3D: **«Ver cambios en 3D»** reconstruye ambos estados y muestra en color el material añadido y eliminado con sus volúmenes, superpuestos, uno al lado del otro, o antes y después. Las palabras te dicen qué hizo alguien; el 3D te dice qué le hace a la pieza.

Practica todo esto en [Guarda versiones y compáralas](lesson:ver-save-compare), [Vuelve a una versión anterior con seguridad](lesson:ver-restore) y [Crea una rama para probar una idea](lesson:ver-branch).
