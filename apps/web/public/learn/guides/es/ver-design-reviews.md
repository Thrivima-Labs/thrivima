Una revisión de diseño es una solicitud para fusionar una rama, presentada de forma que otra persona pueda valorarla: qué cambió en palabras, qué hace en 3D, la discusión y el veredicto de cada revisor. Es la pull request del software aplicada a un modelo y, como una revisión de código, su valor está en un segundo par de ojos antes de que un error se convierta en stock, planos y presupuestos de proveedores.

**Solicitar una revisión.** En la rama, abre «Revisiones» en la barra lateral derecha y pulsa **«Solicitar revisión»** ([Solicitar revisión](cmd:review.request)):

- **De** tu rama **a** main (u otra rama).
- **Título**: el cambio en pocas palabras ("ECO-1: 8 mm plate").
- **Descripción**: qué cambió, por qué y qué quieres que se compruebe. "Por favor, revisa el alma entre la ranura y los taladros" consigue una revisión mejor que no poner descripción.
- **Revisores**: personas con al menos acceso para comentar en el documento. Se les notifica.

Un cambio por revisión. Un revisor puede valorar bien una ranura en pocos minutos; una rama con cinco cambios sin relación entre sí recibe una aprobación rápida y ninguna mirada de verdad.

**Las tres pestañas.**

- **Conversación**: la cronología (abierta, comentarios, cada veredicto, fusionada o cerrada), un cuadro para comentar o dar tu veredicto, y el cuadro de fusión con sus comprobaciones.
- **Cambios**: primero los conflictos que hay que resolver, después cada cambio que trae la fusión: operaciones añadidas, eliminadas o cambiadas, parámetros y variables con sus valores antiguo y nuevo, relaciones de posición e instancias del ensamblaje, hojas de planos, propiedades de la lista de materiales.
- **3D**: el destino y la rama reconstruidos uno al lado del otro, con **«Ver cambios en 3D»** para la ventana de comparación completa.

**Cómo leer la comparación 3D.** Thrivima reconstruye ambos estados con el núcleo exacto y compara los sólidos. El material que solo tiene la rama se muestra como añadido, el que solo tiene el destino como eliminado y el resto como sin cambios, y la leyenda da el volumen de cada uno. Cambia entre **«Superposición»** (dónde cambió), **«Lado a lado»** (ambos diseños tal como son, con las cámaras vinculadas), **«Antes»** y **«Después»**. Señala un cambio en la lista para resaltarlo. Cosas en las que fijarse:

- cambios que no esperabas por la descripción (una operación movida por la edición de un croquis en otro sitio);
- material eliminado donde una pared ya era delgada;
- un cambio de volumen mucho mayor o menor de lo que sugiere el cambio;
- caras que toca una pieza que encaja: ¿se ha movido alguna?

**Qué comprueba un revisor.**

- **Intención**: ¿hace el cambio lo que dice la descripción, y nada más?
- **Números**: lee la lista de «Cambios», no solo la imagen. Un radio de 0.5 mm donde se quería 5 mm se ve casi igual en 3D.
- **Robustez**: ¿los valores nuevos son variables donde deberían serlo, las operaciones tienen nombre, sobrevivirá el modelo al siguiente cambio?
- **Ajuste y función**: holguras, patrones de taladros, caras de contacto. Si la pieza sigue encajando donde encajaba la anterior, puede ser una nueva revisión; si no, necesita un nuevo número de pieza (consulta [Liberaciones, revisiones y números de pieza](guide:ver-releases-revisions)).
- **Fabricación**: ¿se puede seguir fabricando de la misma manera? Las comprobaciones de diseño de la Pieza ayudan (consulta las guías de CNC y de chapa metálica).

**Veredictos.** Un revisor responde con **«Aprobar»** o **«Solicitar cambios»**, cada uno con un comentario opcional (una solicitud de cambios debe decir qué cambiar). Puede cambiar de opinión: cada veredicto se guarda en la cronología y cuenta el último. El autor no puede aprobar su propia revisión, y los comentarios están abiertos a cualquiera con acceso para comentar.

**Las comprobaciones de fusión.** El cuadro de fusión indica qué está frenando la fusión:

- **Conflictos**: cada uno debe tener un valor elegido (en la pestaña «Cambios»).
- **Revisiones**: revisores todavía pendientes, o uno que ha solicitado cambios.
- **Protección**: un destino protegido necesita al menos una aprobación.
- **Nada que fusionar**: las ramas ya son iguales.

Cuando solo la frenan las revisiones, **«Fusionar de todos modos»** permite a un editor seguir adelante tras un aviso; los conflictos y la protección nunca se pueden saltar. Usa «Fusionar de todos modos» pocas veces y explica el motivo en la conversación: un revisor de vacaciones es un motivo; la impaciencia, no.

**Después de la fusión.** La revisión pasa a «Fusionada» y conserva su registro: quién lo pidió, quién dijo qué, quién fusionó y qué cambió la fusión. Elimina la rama fusionada desde el cuadro de fusión para mantener corta la lista de ramas; su historial sigue siendo legible. Una revisión que no debe seguir adelante se puede **cerrar** (y reabrir más tarde); la rama se queda como está.

**Comenta en la revisión, no en otro sitio.** Una decisión explicada en un chat se pierde en un mes. En la revisión, el razonamiento se queda con el cambio para siempre, y quien encuentre esta ranura el año que viene podrá leer por qué está ahí.

Practícalo en [Solicita y completa una revisión de diseño](lesson:ver-review); la fusión con conflictos a través de una revisión está en [Fusiona una rama y resuelve un conflicto](lesson:ver-merge).
