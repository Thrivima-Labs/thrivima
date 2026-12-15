Una fusión lleva los cambios hechos en una rama a otra. En Thrivima, la rama **en** la que fusionas (normalmente main) se llama **nuestra** (*ours*), y la rama **desde** la que fusionas es **la suya** (*theirs*). Entender cómo decide una fusión es lo que te permite confiar en ella, y te dice qué comprobar después.

**Tres estados, no dos.** Comparar solo las dos ramas no permite saber quién cambió qué: si main dice 10 mm y la rama dice 5 mm, ¿cuál se movió? Por eso una fusión también mira la **base**, el estado del que partieron ambas:

- desde dónde se creó la rama (el punto de bifurcación registrado al crear la rama);
- o, si las dos ramas ya se fusionaron antes, el punto de esa última fusión.

Después, para cada valor, la regla es sencilla:

| Base | nuestra (main) | la suya (rama) | Resultado |
|---|---|---|---|
| 6 mm | 6 mm | 8 mm | 8 mm: solo lo cambió la rama |
| 6 mm | 10 mm | 6 mm | 10 mm: solo lo cambió main |
| 6 mm | 8 mm | 8 mm | 8 mm: ambas hicieron el mismo cambio |
| 6 mm | 10 mm | 5 mm | conflicto: ambas lo cambiaron, de forma distinta |

Esto es una fusión a tres bandas, la misma idea que usan los sistemas de control de versiones para software, aplicada a un modelo en lugar de a líneas de texto.

**Por valor, no por archivo.** Thrivima fusiona al nivel de propiedades individuales: cada parámetro de operación, cada variable, cada valor de configuración, el nombre y la supresión de cada operación, cada relación de posición e instancia del ensamblaje, cada hoja de plano y cada propiedad de la lista de materiales. Así:

- una persona que cambia la profundidad de la extrusión y otra que cambia el radio del redondeo nunca entran en conflicto;
- una persona que añade un taladro mientras otra añade un chaflán nunca entran en conflicto: llegan ambas operaciones;
- dos personas que cambian la misma variable a valores distintos sí.

El código OpenSCAD se fusiona línea a línea, como texto. Los cambios en partes distintas del archivo se fusionan; los cambios que se solapan son un conflicto de texto, que se muestra con las líneas en conflicto marcadas para que puedas elegir o reescribir.

**Tipos de conflicto.**

- **Conflicto de valor**: la misma propiedad cambiada de forma distinta en ambos lados. Elige el valor de main, el de la rama o (cuando tenga sentido) el original.
- **Conflicto de texto**: ediciones solapadas en las mismas líneas de un archivo OpenSCAD.
- **Eliminar y modificar**: un lado eliminó algo (una operación, una relación de posición) que el otro lado cambió. Elige mantenerlo eliminado o quedarte con la versión cambiada.

**Dos formas de fusionar.**

- **Fusionar directamente** desde «Versiones e historial» (clic derecho en la rama, «Fusionar en main», o [Fusionar rama](cmd:branch.merge)) es rápido. Sin conflictos, simplemente fusiona. Con conflictos, pregunta primero y, si sigues adelante, conserva el valor de la rama allí donde las dos no coinciden.
- **Fusionar a través de una revisión de diseño** ([Solicitar revisión](cmd:review.request)) muestra cada conflicto en la pestaña **«Cambios»** de la revisión con ambos valores (y el original) y te deja elegir uno a uno. La fusión permanece desactivada hasta que cada conflicto tiene una elección, y la lista de «Cambios» se actualiza para mostrar exactamente qué hará la fusión.

Usa la revisión siempre que haya un conflicto que todavía no se haya hablado: así la elección queda registrada con la revisión, y también quién la hizo.

**Cómo elegir.** Un conflicto son las decisiones de dos personas sobre el mismo valor. No elijas por costumbre el más reciente ni el tuyo. Pregunta por qué se tomó cada uno: un valor que sale de un ensayo o de un cálculo pesa más que una estimación; un valor del que depende otra cosa (un taladro que debe coincidir con una pieza que encaja) pesa más que uno del que no depende nada. Cuando ninguno es correcto, elige uno y cámbialo después de la fusión, y dilo en la revisión.

**Después de la fusión.** Una fusión llega como **un solo** cambio en el historial del destino ("Merged branch thin-plate into main"), así que un solo deshacer la revierte por completo. Los valores son correctos por construcción, pero el modelo se reconstruye a partir de ellos, y una combinación que nadie probó todavía puede fallar: un redondeo demasiado grande para una placa más fina, un taladro que ahora atraviesa una pared, una referencia de croquis a una arista que la otra rama eliminó. Comprueba después de cada fusión:

- que el árbol de operaciones no tiene errores ni avisos;
- que el 3D se ve como pretendían ambos cambios;
- la masa, las cotas críticas y las holguras en los ensamblajes que usan la pieza.

Si algo se rompió, arréglalo en main enseguida, o deshaz la fusión y arréglalo en la rama.

**Cómo hacer que los conflictos sean raros.** Fusiona a menudo, mantén las ramas cortas y pequeñas, pon los valores compartidos en variables de las que sea responsable una sola persona, y habla con los demás antes de que dos personas cambien lo mismo. Un conflicto no es un error; es la fusión haciendo una pregunta que solo una persona puede responder.

Practica ambos tipos en [Fusiona una rama y resuelve un conflicto](lesson:ver-merge).
