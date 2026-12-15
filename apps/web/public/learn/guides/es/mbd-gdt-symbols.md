GD&T (dimensionado y tolerado geométrico) tiene catorce características agrupadas en cinco familias. La norma estadounidense es **ASME Y14.5-2018**; la internacional es **ISO 1101:2017** con las normas GPS que la rodean. Comparten los símbolos y la mayor parte del significado, con dos diferencias importantes al final de esta guía.

**Las familias.**

| Familia | Características | Referencias | Qué controla |
|---|---|---|---|
| Forma | Rectitud, planitud, redondez, cilindricidad | Nunca | La forma de un elemento por sí sola, comparada con una copia perfecta de sí mismo |
| Perfil | Perfil de una línea, perfil de una superficie | Opcionales | Solo la forma (sin referencias); con referencias, también orientación y ubicación |
| Orientación | Paralelismo, perpendicularidad, inclinación | Siempre | El ángulo respecto a las referencias, no la ubicación |
| Ubicación | Posición (y en ISO, concentricidad y simetría) | Posición: normalmente | Dónde está el eje o el plano medio de un elemento de tamaño |
| Oscilación | Oscilación circular, oscilación total | Siempre (un eje) | Cuánto se tambalea una superficie al girar la pieza alrededor de un eje de referencia |

**Cuándo usar cada una.**

| Característica | Úsala para | Ejemplo |
|---|---|---|
| Planitud | Una cara que sella o asienta, o una referencia primaria | Cara de montaje 0.02 |
| Rectitud | El eje de un árbol, o una línea en una cara larga | Pasador rectificado, rectitud del eje ⌀0.01 |
| Redondez | La redondez en cada sección transversal | El alojamiento de un retén |
| Cilindricidad | Redondez y rectitud a la vez | Un asiento de rodamiento |
| Perfil de una superficie | La forma y la posición de cualquier superficie, contornos, caras de forma libre | Contorno mecanizado 0.4 respecto a las referencias A, B, C |
| Perfil de una línea | Secciones de perfiles extruidos y álabes | Una sección de perfil aerodinámico |
| Paralelismo | Una cara que debe mantenerse paralela a una referencia | Cara superior 0.05 respecto a A |
| Perpendicularidad | Una cara o un alojamiento a escuadra con una referencia | Alojamiento ⌀0.02 respecto a A |
| Inclinación | Una cara a un ángulo básico distinto de 0° o 90° | Una rampa de 30° |
| Posición | Taladros, pasadores, ranuras, patrones | 4 taladros ⌀0.6 en MMC respecto a las referencias A, B, C |
| Oscilación circular | Cada sección de un diámetro torneado alrededor del eje | La llanta de una polea |
| Oscilación total | Toda una superficie torneada alrededor del eje | Un muñón de rodamiento |

Escribe las letras de referencia en un marco por orden de precedencia, la primaria primero: `A|B|C`.

**Cómo elegir entre controles que se solapan.**

- **Perfil en lugar de ± en los contornos.** Un solo marco de perfil respecto a A|B|C indica la posición de cada cara desde el sistema de inspección, en lugar de cadenas de tamaños ± medidos desde la cara en la que empiece cada una.
- **Posición para elementos de tamaño.** Los taladros y pasadores se ubican con posición y cotas básicas, no con coordenadas ±, que dan una zona cuadrada más pequeña que la zona redonda que realmente permiten los tornillos.
- **Oscilación solo en piezas torneadas.** Necesita un eje de referencia alrededor del cual gire la pieza; un soporte prismático no tiene ninguno.

**Refinamiento.** Los controles se anidan: una tolerancia de ubicación o de perfil también limita la orientación y la forma, y una tolerancia de orientación limita la forma. Una tolerancia más pequeña de un tipo inferior la **refina**: paralelismo 0.05 con planitud 0.02 en la misma cara. Un refinamiento mayor que el control bajo el que está no dice nada. Forma dentro de orientación dentro de ubicación es la práctica habitual, aunque las normas lo establecen control por control y no como una sola regla.

**Qué comprueba Thrivima.** Las tolerancias de forma con referencia, y las de orientación u oscilación sin ella, se rechazan antes de guardarse. MMC y LMC se rechazan en un elemento que no es un elemento de tamaño. Un marco que nombra una referencia que nadie ha definido muestra **«Comprobar»**.

**Donde ASME e ISO discrepan.**

- **Tamaño y forma (la regla por defecto).** **Regla n.º 1** de ASME: los límites de tamaño de un elemento de tamaño también controlan su forma (el principio de la envolvente); un alojamiento en su tamaño más pequeño debe ser perfectamente redondo y recto. El **principio de independencia** de ISO 8015: cada tolerancia de tamaño y geométrica se cumple de forma independiente salvo que se indique una relación, así que la forma no queda limitada por el tamaño a menos que añadas el símbolo de envolvente Ⓔ o una tolerancia de forma. Desde 2009 ASME tiene un símbolo de independencia para la excepción contraria. Indica en una nota qué norma sigue tu modelo.
- **Concentricidad y simetría.** ASME Y14.5-2018 las eliminó (término, símbolo y concepto) porque se aplicaban mal con frecuencia; usa posición, oscilación o perfil en su lugar. ISO 1101 las mantiene, con la concentricidad como control de ubicación de un punto central. Thrivima ofrece ambas para usuarios de ISO; en modelos ASME, evítalas.

Practica las familias en [Perfil, orientación y forma](lesson:mbd-profile-orientation); los modificadores de material están en [MMC, LMC y tolerancia adicional](guide:mbd-material-condition).
