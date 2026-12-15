La mayoría de las piezas de chapa metálica son una base con paredes plegadas hacia arriba desde sus aristas. En Thrivima cada pared es una [Pestaña de arista](tool:flange): elige una o varias aristas rectas de la chapa y define sus opciones.

**Longitud y ángulo.** **Longitud** se mide por fuera, desde el vértice virtual: la esquina que formarían las dos caras exteriores si no hubiera radio. Ese es el tamaño que muestra un plano y el que mide un inspector. **Ángulo** es cuánto se pliega: 90° para una pared, más para una visera abierta o un goterón. Usa el mismo sentido de ángulo en todas partes donde puedas (consulta [factores de coste](guide:sheet-metal-cost)).

**Longitud mínima de pestaña.** Una plegadora pliega la chapa sobre una matriz en V. La pestaña debe abarcar la abertura de la matriz, o se cae dentro y el pliegue no se puede hacer. Pide al menos 4 veces el espesor, o la tabla propia del taller si es mayor (Protolabs y SendCutSend publican una por material y espesor). Thrivima comprueba frente a **«Pestaña mínima»** de la base, `auto` por defecto, que es 2.5 t + r: ponla al número de tu taller si el suyo es mayor.

**Posición: dónde va la pared.**

| Posición | La pared queda | Úsala cuando |
|---|---|---|
| Material dentro | dentro de la arista: tamaño exterior = croquis | dibujaste el tamaño exterior de la pieza (envolventes) |
| Material fuera | fuera de la arista: la pieza crece t | la base es un tamaño interior fijo |
| Pliegue hacia fuera | el pliegue empieza en la arista: crece t + r | la cara plana debe conservar su tamaño completo hasta la arista |

**«Invertir»** pliega hacia el otro lado.

**Pestañas parciales.** Pon **«Extensión»** en «Desfases» y da un **«Desfase inicial»** y un **«Desfase final»** para que la pestaña se detenga antes de los extremos de la arista. Donde el pliegue termina dentro de la chapa, Thrivima corta un desahogo de pliegue para que no se rasgue (consulta [desahogos](guide:sheet-metal-reliefs)).

**Esquinas.** Elige varias aristas en una misma pestaña y sus paredes se encuentran en esquinas. **«Esquinas»** dice cómo:

- **Abierto:** las paredes se detienen en los pliegues y dejan un hueco en la esquina. Lo más barato; nada que soldar; bien para soportes y tapas.
- **Cerrado:** una pared pasa por delante de la otra y cubre el hueco, con una pequeña **«Separación de esquina»** (0.2 mm por defecto) para que no rocen y para que el soldador tenga algo que rellenar. Mantiene el polvo y los dedos fuera de las envolventes.
- **A inglete:** ambas paredes se cortan a 45° y se encuentran en la diagonal. Queda limpio, y es la opción habitual cuando la esquina se suelda y se amola.

Donde se encuentran los dos pliegues, la esquina de la base necesita desahogo: **«Desahogo de esquina»** en la pestaña sigue las reglas de la chapa a menos que elijas «Cuadrado», «Redondo», «Rasgado» o «Ninguno» para esa pestaña.

**Una pestaña o varias.** Las aristas de una misma pestaña comparten longitud, ángulo y esquinas, y sus esquinas se resuelven juntas. Las pestañas separadas también son pliegues separados para el taller: úsalas cuando las paredes de verdad sean distintas.

**Errores habituales.**

- Pestañas en aristas enfrentadas más cerca entre sí que la longitud de la pestaña: chocan al plegarse, y Thrivima avisa de que la pestaña colisiona con la pieza.
- Un taladro o una ranura cerca del pliegue (mantenlo a 4 t, o a 2.5 t + r; consulta la [lista de comprobación](guide:sheet-metal-design-rules)).
- Una pestaña muy larga en chapa muy fina: se pandea. Añade un dobladillo o una pestaña de retorno para rigidizarla.

Practica con [Pestañas de arista](lesson:sm-flange) y [Esquinas y desahogo de esquina](lesson:sm-corners).
