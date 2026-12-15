Un **elemento de tamaño** (un taladro, un pasador, una ranura, una lengüeta: cualquier cosa con dos superficies opuestas entre las que se puede medir) tiene un tamaño que varía dentro de su tolerancia. Los modificadores de condición de material indican cómo reacciona a ese tamaño una tolerancia geométrica aplicada sobre él.

**Las tres condiciones.**

| Modificador | Símbolo | Taladro | Pasador | Significado |
|---|---|---|---|---|
| MMC, condición de máximo material | Ⓜ | Tamaño más pequeño | Tamaño más grande | La tolerancia se aplica en este tamaño y crece a medida que el elemento se aleja de él |
| LMC, condición de mínimo material | Ⓛ | Tamaño más grande | Tamaño más pequeño | La tolerancia se aplica en este tamaño y crece hacia MMC |
| RFS, independientemente del tamaño del elemento | (ninguno) | | | La tolerancia es la misma en cualquier tamaño |

RFS es el valor por defecto en ASME Y14.5 (Regla n.º 2 desde 1994) y, en la práctica, en ISO, donde los requisitos de material (ISO 2692) solo se aplican cuando escribes Ⓜ o Ⓛ.

**Tolerancia adicional (bonus), con un ejemplo.** Un taladro de ⌀10.0 a 10.2 con posición ⌀0.1 en MMC:

| Taladro fabricado a | Desviación respecto a MMC | Zona de posición permitida |
|---|---|---|
| 10.0 (MMC) | 0 | ⌀0.1 |
| 10.1 | 0.1 | ⌀0.2 |
| 10.2 (LMC) | 0.2 | ⌀0.3 |

Lo extra es la **tolerancia adicional** (bonus): bonus = tamaño real menos tamaño en MMC. Sale gratis porque un taladro más grande le deja más sitio al tornillo: el peor caso para el montaje es siempre el taladro en su tamaño más pequeño y lo más lejos posible de su posición verdadera.

**Condición virtual.** El límite del peor caso que debe librar la pieza que encaja:

- taladro: tamaño en MMC − tolerancia geométrica (10.0 − 0.1 = ⌀9.9);
- pasador: tamaño en MMC + tolerancia geométrica.

Un **calibre funcional** se construye en condición virtual: pasadores de ⌀9.9 en las posiciones exactas (básicas). Si la pieza entra, el patrón es bueno, sean cuales sean los tamaños individuales. Por eso MMC es adecuado para taladros de tornillos.

**Cómo calcular la tolerancia de posición a partir de los tornillos** (apéndice de ASME Y14.5, con H el tamaño en MMC del taladro y F el tamaño en MMC del tornillo):

| Caso | Fórmula | Ejemplo: tornillo M6 (F = 6.0), taladro 6.6 |
|---|---|---|
| Tornillo flotante: taladros pasantes con holgura en ambas piezas, una tuerca o un tornillo suelto | T = H − F para cada pieza | T = 0.6 en cada pieza |
| Tornillo fijo: una pieza roscada o con un elemento a presión | H = F + T1 + T2, así que T = (H − F) / 2 cuando son iguales | T = 0.3 en cada pieza |

Algunas calculadoras reparten el H − F del caso flotante entre las dos piezas; la fórmula de la norma le da a cada pieza el total. Las fórmulas suponen que los tornillos son lo único que alinea las piezas; los pasadores u otros elementos de posicionamiento cambian la situación.

**Cuándo no usar MMC.**

- **Asientos de rodamientos y ejes.** Un rodamiento gira sobre el eje real del alojamiento sea cual sea su tamaño: usa RFS.
- **Elementos que deben estar centrados por equilibrado o estanqueidad**, y cualquier cosa cuya función no se vuelve más fácil al hacerse más grande.
- **LMC** protege el espesor mínimo de pared: un taladro cerca de un borde, posicionado en LMC, conserva la pared cuando el taladro sale grande.

**Elementos de referencia en MMB.** Una letra de referencia también puede llevar Ⓜ (`A|B(M)|C`): la referencia se simula entonces en su límite de máximo material, un pasador calibre de tamaño fijo para un alojamiento. Un alojamiento fabricado más grande puede desplazarse sobre ese pasador, y el patrón controlado se desplaza con él. Este **desplazamiento de referencia** no es tolerancia adicional: mueve el patrón en conjunto, no agranda cada zona.

**En Thrivima.** En un «Marco GD&T» pon **«Condición de material»** en MMC o LMC (solo en elementos de tamaño redondos), y escribe los modificadores de referencia como `B(M)`. Pruébalo en [Posiciona un patrón de taladros en MMC](lesson:mbd-position-mmc).
