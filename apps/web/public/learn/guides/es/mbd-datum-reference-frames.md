Toda tolerancia geométrica que posiciona u orienta algo se mide *desde* algo. Ese algo es el **sistema de referencia** (datum reference frame): tres planos mutuamente perpendiculares construidos a partir de elementos de la pieza, en un orden.

**Elementos de referencia y referencias.** Un **elemento de referencia** es una cara o un taladro real de la pieza, imperfecto como todo lo fabricado. Una **referencia** es el plano, eje o punto perfecto que establece. La inspección simula las referencias con objetos reales casi perfectos: un mármol de granito para una cara, un pasador calibre o un mandril expansible para un taladro.

**Grados de libertad.** Una pieza libre tiene seis: tres traslaciones y tres rotaciones. Las referencias los eliminan por orden de precedencia:

| Referencia | Caso plano | Contacto (3-2-1) | Grados de libertad eliminados |
|---|---|---|---|
| Primaria (A) | Una cara sobre la que se apoya la pieza | 3 puntos | 3: una traslación, dos rotaciones |
| Secundaria (B) | Una cara a escuadra con A | 2 puntos | 2: una traslación, una rotación |
| Terciaria (C) | Una tercera cara | 1 punto | 1: la última traslación |

Una referencia de orden inferior solo controla los grados de libertad que dejaron las superiores. Por eso importa el orden: A|B|C y B|A|C son sistemas distintos que aceptan piezas distintas.

El esquema 3-2-1 es para elementos de referencia planos. Un taladro o un pasador como referencia da un **eje**: un cilindro como primaria elimina cuatro grados de libertad, y un taladro como secundaria sobre una cara elimina las dos traslaciones en esa cara. El software de inspección también usa otras combinaciones (plano, cilindro, cilindro).

**Elige las referencias a partir de la función.** El sistema debería reproducir cómo se sujeta la pieza en su ensamblaje, en el orden en que se monta:

1. **Primaria: sobre qué se apoya la pieza.** La cara de contacto más grande y estable. Un soporte atornillado a un bastidor: su cara de montaje.
2. **Secundaria: qué la posiciona.** El elemento que fija su posición: un centrador, un taladro para pasador, un alojamiento que lleva el eje.
3. **Terciaria: qué impide que gire.** Un segundo taladro para pasador, una ranura, una cara extrema contra un tope.

Una cara que simplemente es fácil de seleccionar, o la más grande, no es una referencia a menos que la pieza funcione a partir de ella. «Acotar automáticamente» en Thrivima elige las caras perpendiculares más grandes porque no puede conocer la función; [Acota automáticamente y luego revísalo](lesson:mbd-auto-review) lo corrige.

**Esquemas habituales.**

| Esquema | Referencias | Cuándo |
|---|---|---|
| Tres planos | A cara, B lateral, C extremo | Piezas posicionadas contra caras y topes |
| Plano, taladro, extremo | A cara, B un alojamiento, C una cara extrema | Un alojamiento lleva la función (el soporte de rodamiento del itinerario) |
| Plano, taladro, taladro (o ranura) | A cara, B taladro para pasador, C segundo taladro para pasador o ranura | Piezas con pasadores. Una ranura para C evita sobrerrestringir C a lo largo de la línea entre ambos; un taladro sirve si C está posicionado de forma estrecha respecto a A y B |

**Califica los elementos de referencia.** Una referencia solo es tan buena como su elemento: dale a la primaria una planitud, a la secundaria una perpendicularidad respecto a A, y a la terciaria una orientación o posición respecto a A (y B). Si no, el sistema cambia cada vez que se apoya la pieza.

**Letras.** Las letras de referencia van A, B, C… pero no se usan I, O ni Q (se parecen a 1, 0 y O). Thrivima las rechaza.

**En Thrivima.** Selecciona una cara o un taladro, abre [«Anotaciones 3D»](cmd:panel.pmi) y pulsa **«Referencia»**. Los marcos nombran las referencias como `A|B|C`; un marco que nombra una referencia que nadie ha definido muestra **«Comprobar»**. Pruébalo en [Un sistema de referencia a partir de la función](lesson:mbd-datum-frame).
