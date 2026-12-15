**Definición basada en modelo (MBD)** significa que el modelo 3D, con sus anotaciones, es la definición oficial de una pieza. Los tamaños, las tolerancias, las referencias, el acabado superficial y las notas que llevaría un plano van unidos a las caras y aristas del modelo como **PMI** (información de producto y fabricación). El plano, si lo hay, se genera a partir del modelo y deja de ser el documento maestro.

**Las normas.**

| Norma | Qué cubre |
|---|---|
| ASME Y14.41 (edición actual 2026) | Requisitos para preparar y revisar los datos de definición digital del producto: cómo se relacionan las anotaciones, las vistas y el modelo. Donde no dice nada, se aplican las demás normas ASME Y14 (Y14.5 para GD&T). |
| ISO 16792:2021 | La equivalente ISO, basada en Y14.41. Permite un conjunto de datos de **solo modelo** o de **modelo con un plano 2D** en formato digital. Hay una revisión en curso. |
| ASME Y14.5-2018 y ISO 1101:2017 | El propio lenguaje de tolerancias, el mismo en un modelo que en papel. |

**PMI semántica y de presentación.** Hay dos tipos de datos de anotación, y la diferencia es la clave de la MBD:

- **La PMI de presentación (gráfica)** son líneas y texto que una persona lee correctamente: un dibujo de una tolerancia.
- **La PMI semántica** (NIST la llama *representación de PMI*) son datos que un programa puede leer: esta cara, esta referencia, una tolerancia de posición de 0.6 en MMC. Solo la PMI semántica permite que el software de CAM y de MMC use las tolerancias sin que alguien las vuelva a escribir.

Las anotaciones 3D de Thrivima son semánticas: cada elemento nombra las caras en las que está (por sus nombres persistentes), y el servidor lo mide y lo comprueba contra el modelo.

**Por qué molestarse: lo que midió NIST.** El estudio de MBE de NIST (Hedberg et al., 2016) mandó fabricar e inspeccionar piezas a partir de planos y a partir de modelos. El tiempo de ciclo fue de 60.3 horas de media con planos frente a 18.5 con modelos; las diapositivas citan una reducción media del 74.8 % (una media de las reducciones por pieza; las medias por sí solas dan aproximadamente un 69 %). El proveedor que trabajó con planos hizo 12 preguntas de interpretación, cada una con un coste de unos 2.8 días; el que trabajó con modelos no hizo ninguna.

**Qué cambia en la práctica.**

- **Una única fuente de verdad.** Un plano y un modelo pueden contradecirse; un modelo y sus propias anotaciones no, porque cada anotación se mide sobre el modelo. En Thrivima una cota muestra el tamaño que mide el modelo, un nominal escrito a mano que el modelo no cumple muestra **«Comprobar»**, y un elemento cuya cara ha desaparecido muestra **«Roto»**. Consulta [Mantén la PMI correcta ante un cambio de diseño](lesson:mbd-design-change).
- **Las vistas sustituyen a las hojas.** Las vistas de anotación guardadas (Y14.41 llama a la idea organizadora planos de anotación y vistas guardadas) muestran al lector, desde una dirección, los elementos que van juntos. En Thrivima: **«Capturar vista»** en [«Anotaciones 3D»](cmd:panel.pmi).
- **El proveedor tiene que estar preparado.** La MBD solo compensa cuando el software de CAM y de inspección del taller lee la PMI. Pregunta antes de prescindir del plano; muchos talleres todavía quieren uno, y Thrivima puede generarlo a partir de la PMI ([Entrégalo](lesson:mbd-step-export)).

**Cuándo sigue siendo correcto un plano.** Piezas sencillas hechas a mano, proveedores sin software preparado para MBD y contratos que exigen un plano. ISO 16792 permite precisamente un modelo con un plano para esos casos; el modelo sigue siendo donde se guarda la definición.

**Por dónde empezar.** Empieza por las referencias: consulta [Sistemas de referencia](guide:mbd-datum-reference-frames) y la lección [Un sistema de referencia a partir de la función](lesson:mbd-datum-frame).
