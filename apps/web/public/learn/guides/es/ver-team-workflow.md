Los equipos de software adoptaron hace tiempo una forma de trabajar que mantiene sano el código compartido mientras muchas personas lo cambian: una línea principal protegida, una rama corta por cada cambio, una revisión antes de fusionar nada y liberaciones etiquetadas. Se traslada al diseño mecánico casi sin cambios, y Thrivima está construido en torno a ella.

**Cómo es.**

- **main** es el diseño en el que todos confían. De él salen los planos, los ensamblajes de otros documentos, los presupuestos y las liberaciones.
- **Cada cambio tiene su propia rama** a partir de main, con el nombre de aquello para lo que sirve.
- **Una revisión de diseño** pide fusionar la rama en main. Un compañero la comprueba en palabras y en 3D, y la aprueba o pide cambios.
- **La fusión** lleva el cambio a main como un solo paso en su historial.
- **Una liberación** fija el diseño fusionado como la siguiente revisión cuando está listo para fabricarse.

**Protege main.** En [«Versiones e historial»](cmd:panel.versions), haz clic derecho en main y elige **«Proteger»** (solo propietarios). En una rama protegida:

- los cambios deben llegar a través de revisiones de diseño;
- una revisión solo puede fusionarse en ella con al menos una aprobación;
- una fusión directa desde el menú de la rama se rechaza para los editores; los propietarios y los administradores de la organización todavía pueden fusionar directamente, lo cual es para emergencias, no para el día a día.

Protege main en cuanto una segunda persona trabaje en el diseño. Si trabajas solo, no hay nadie que apruebe, así que déjala abierta y revisa tus propias ramas antes de fusionarlas: la comparación por sí sola detecta una cantidad sorprendente de errores.

**Roles.** El rol de cada persona en un documento decide qué puede hacer aquí.

| Rol | Puede |
|---|---|
| Lector | abrir el documento, sus versiones, revisiones y liberaciones |
| Comentarista | todo lo anterior, además de comentar, aprobar o solicitar cambios en revisiones, y aprobar o rechazar las liberaciones en las que figura |
| Editor | todo lo anterior, además de editar, crear ramas y versiones, solicitar revisiones, fusionar (en una rama no protegida) y crear liberaciones |
| Propietario | todo lo anterior, además de compartir, proteger ramas, eliminar ramas y fusionar directamente en una rama protegida |

Los revisores y los aprobadores de liberaciones necesitan al menos acceso de comentarista: comparte antes el documento con ellos. Nadie puede aprobar su propia revisión, ni aprobar una liberación que haya creado.

**Nombres de rama.** Pon a la rama el nombre del cambio, con un prefijo que diga de qué tipo es:

- `eco-142-thicker-plate` para una orden de cambio de ingeniería;
- `idea-cable-slot` para un experimento que puede descartarse;
- `fix-hole-clearance` para una corrección.

Usa solo letras minúsculas, dígitos y `-` para que los nombres se lean igual en todas partes donde aparezcan. Un buen nombre le dice al revisor qué esperar antes de abrir nada.

**Mantén las ramas pequeñas y cortas.** Una decisión por rama. Una rama que cambia el espesor, mueve un taladro y renombra seis operaciones es difícil de revisar y acaba aprobada sin una mirada de verdad. Cuanto más vive una rama, más se mueve main por debajo y más probable es un conflicto; fusiona pronto.

**El cambio de ingeniería, paso a paso.** Este es el flujo de trabajo de la lección de proyecto [Un cambio de ingeniería de principio a fin](lesson:ver-team-project):

- Un problema o una petición llega como orden de cambio (ECO-1: "la placa flexa en el uso real").
- Crea una rama desde main para ella: `eco-1-stiffer`.
- Haz solo el cambio que pide la ECO. Guarda una versión en la rama si vas a enseñársela a alguien.
- Solicita una revisión hacia main. Di qué cambió, por qué y si la pieza sigue encajando donde encajaba la anterior.
- El revisor comprueba el 3D y la lista de cambios, comenta y aprueba o solicita cambios.
- Fusiona. Después, comprueba el modelo en main.
- Libera el elemento como la siguiente revisión, citando la ECO en las notas.
- Elimina la rama fusionada: su historial, sus versiones y su revisión siguen siendo legibles.

**Cuando main se mueve mientras trabajas.** Ocurrirá. Si alguien fusionó un cambio en main después de que empezara tu rama, tu revisión muestra si los dos se solapan. Los cambios en valores distintos se fusionan solos; el mismo valor cambiado en ambos lados es un conflicto que resuelves en la revisión. Consulta [Fusionar un modelo paramétrico, y los conflictos](guide:ver-merging-conflicts).

**Trabajar con personas de fuera del equipo.** Los proveedores y los clientes deberían trabajar con revisiones liberadas, no con main: main cambia a diario. Exporta los archivos que necesitan cuando liberes, y etiquétalos con el número de pieza y la revisión. Un enlace de solo lectura muestra main tal como está ahora, lo cual está bien para un vistazo rápido y mal para cualquier cosa que se vaya a fabricar.

**Lista de comprobación para el responsable del equipo.**

- Main está protegida; al menos otra persona puede aprobar.
- Cada rama abierta tiene un responsable y un propósito; las abandonadas se fusionan o se eliminan.
- Cada liberación indica su versión, y sus notas citan la orden de cambio.
- Nadie exporta archivos de producción desde una rama.
