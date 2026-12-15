Todos los equipos de diseño han visto la carpeta: `bracket_v3.step`, `bracket_v3_final.step`, `bracket_v3_final_JS_edits.step`, `bracket_USE_THIS.step`. Nadie está seguro de cuál se envió al proveedor, cuál tiene la corrección del taladro que era demasiado pequeño, o si los dos archivos "final" son siquiera distintos. El control de versiones sustituye esa carpeta por un registro que responde a esas preguntas por ti.

**Qué falla con las copias de archivos.**

- **No hay una única verdad.** Dos personas copian el mismo archivo, cada una hace un cambio, y uno de los cambios se pierde cuando la otra guarda encima. Nadie se da cuenta hasta que una pieza vuelve mal hecha.
- **No hay motivos.** Un nombre de archivo puede decir "v4", pero no por qué existe la v4, quién lo decidió ni qué estaba mal en la v3.
- **No hay comparación.** Para saber qué cambió entre dos copias, abres las dos y miras. Un taladro movido o un radio de 0.5 mm en lugar de 5 mm se pasa por alto fácilmente a simple vista.
- **No hay experimentos seguros.** Probar una idea significa otra copia, y una semana después nadie recuerda qué copia tiene la idea y cuál tiene el diseño de producción.
- **No hay vínculo con la fabricación.** El archivo que presupuestó un proveedor y el archivo que hoy está en la carpeta se van separando, y un plano puede describir sin que nadie lo note un modelo que ha cambiado desde entonces.

**Qué te da un diseño con control de versiones.** En Thrivima, un documento nunca es un archivo que guardas y copias. Es un modelo en un servidor que registra cada edición en el momento en que ocurre:

- **Historial**: cada cambio, con quién lo hizo y cuándo, en la rama donde se hizo. Puedes comparar cualquier punto con el estado actual, restaurarlo o empezar una rama desde él.
- **Versiones**: puntos del historial a los que pones nombre ("V2, enviada para presupuesto"). Una versión nunca cambia.
- **Ramas**: líneas de cambios separadas que parten de otra rama, para poder probar una idea sin tocar el diseño sobre el que construyen todos los demás.
- **Fusiones y revisiones de diseño**: la forma en que vuelven los cambios de una rama, comparados valor a valor y en 3D, con un registro de quién dio su conformidad.
- **Liberaciones**: elementos fijados a una versión con un número de pieza y una letra de revisión, aprobados y después congelados para siempre.

**Por qué encaja con un modelo paramétrico.** Un archivo STEP es geometría: para comparar dos, comparas formas. Una Pieza de Thrivima es una lista de operaciones y valores: un croquis, una extrusión cuya profundidad es `thickness`, un redondeo cuyo radio es `corner_r`. Un cambio es "thickness pasó de 6 mm a 8 mm", algo que una persona puede leer y sobre lo que una fusión puede razonar. Dos personas que cambian valores distintos nunca chocan, y cuando cambian el mismo valor, Thrivima puede decir exactamente cuál y pedirte que elijas. Consulta [Fusionar un modelo paramétrico, y los conflictos](guide:ver-merging-conflicts).

**En qué se diferencia de un PDM basado en archivos.** Los sistemas clásicos de gestión de datos de producto (PDM) guardan los archivos en un almacén y usan desproteger y proteger (check-out y check-in): una persona bloquea un archivo, lo edita y vuelve a subir una copia nueva. Eso evita perder ediciones haciendo esperar a todos los demás, y sigue guardando archivos completos, así que comparar y fusionar siguen siendo tareas manuales. En Thrivima varias personas editan el mismo documento a la vez (cada una ve en directo los cambios de las demás), deshacer solo revierte tus propias ediciones, y el trabajo que no debe molestar a otros va a una rama en lugar de detrás de un bloqueo.

**Lo que no hace por ti.** El control de versiones registra decisiones; no las toma. No sabe distinguir un buen cambio de uno malo, así que las revisiones siguen necesitando una persona que mire. Una rama que nadie fusiona no es más que una copia olvidada con mejor contabilidad. Y una versión solo es útil si se le pone nombre cuando importa: el momento en que un diseño sale del equipo (para un presupuesto, una impresión, un cliente) es el momento de guardar una.

**Hábitos que compensan desde el primer día.**

- Guarda una versión con nombre cada vez que el diseño salga de tus manos, y explica el motivo en su descripción.
- Pon en variables los tamaños que la gente vaya a discutir: así los cambios se leen como valores, no como geometría.
- Prueba las ideas arriesgadas en una rama; mantén main como el diseño en el que los demás pueden confiar.
- Compara antes de fusionar o liberar, en palabras y en 3D.

Empieza con la lección [Guarda versiones y compáralas](lesson:ver-save-compare) y después lee [Historial, versiones, ramas y liberaciones](guide:ver-history-versions-branches-releases).
