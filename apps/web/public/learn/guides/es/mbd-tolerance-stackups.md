Las tolerancias de las piezas individuales se suman cuando las piezas se montan. Un **análisis de cadena de tolerancias** (stack-up) calcula cuánto puede variar un hueco, un voladizo o una holgura en el ensamblaje, para que puedas comprobar que las tolerancias de pieza que elegiste aún permiten que funcione, o aflojar las que no importan.

**El bucle.** Elige la magnitud que importa (el hueco) y recorre desde un lado de ella hasta el otro a través de las piezas que la determinan. Cada cota del recorrido suma o resta. Solo cuentan las cotas de ese recorrido; todo lo demás es irrelevante para este hueco.

**Peor caso.** Suma las tolerancias: T = suma de |a·T| a lo largo de la cadena (a es +1 o −1 para una simple suma o resta). Todas las piezas pueden estar a la vez en su peor límite, y el ensamblaje sigue funcionando. Es sencillo y seguro, y pesimista: con muchas piezas, el resultado es más amplio que nada que vayas a ver nunca.

**RSS (raíz de la suma de cuadrados).** T = √(suma de T²). Trata cada cota como una variable aleatoria y suma sus dispersiones estadísticamente. Supone que:

- cada cota sigue aproximadamente una distribución normal y está centrada en su nominal;
- cada tolerancia es ±3σ de su proceso, así que el 99.73 % de las piezas están dentro;
- las cotas son independientes (piezas de máquinas distintas, no el error repetido de un mismo utillaje).

Con n tolerancias iguales, el peor caso crece como n·T y RSS como √n·T: para cuatro, RSS es la mitad del peor caso.

**Ejemplo resuelto.** Una tapa cierra sobre tres piezas apiladas en una carcasa. El hueco entre la tapa y la pieza superior debe ser positivo y menor de 1 mm.

| Pieza | Cota | Signo |
|---|---|---|
| Profundidad de la carcasa A | 40.00 ±0.10 | + |
| Separador B | 12.00 ±0.05 | − |
| Placa C | 15.00 ±0.20 | − |
| Arandela D | 12.50 ±0.15 | − |
| **Hueco** | **0.50 nominal** | |

| Método | Tolerancia del hueco | Rango del hueco |
|---|---|---|
| Peor caso | 0.10 + 0.05 + 0.20 + 0.15 = ±0.50 | 0.00 a 1.00: llega a cero |
| RSS | √(0.10² + 0.05² + 0.20² + 0.15²) = √0.075 = ±0.27 | 0.23 a 0.77 |
| RSS inflado (×1.5) | ±0.41 | 0.09 a 0.91 |

El peor caso dice que el diseño puede llegar justo a cerrarse; RSS dice que en la práctica nunca ocurre. El término más grande, el ±0.20 de la placa, domina en ambos: ajustarlo a ±0.10 da un peor caso de ±0.40 (0.10 a 0.90). Mira siempre qué término contribuye más antes de ajustar nada.

**Cuándo usar cada uno.**

- **Peor caso** cuando el fallo es inaceptable (seguridad, una pieza que siempre debe poder montarse), para cadenas cortas de tres o cuatro piezas, y para lotes pequeños donde la estadística no se aplica.
- **RSS** para cadenas largas en producción en serie con procesos capaces y centrados.
- **RSS inflado** cuando no estás seguro de que los procesos estén centrados o tengan una anchura de ±3σ. La revisión de Scholz (Boeing) cita el factor de 1.5 de Bender (los operarios tienden a indicar unos dos tercios de la dispersión real) y el de 1.6 de Gilson; también se usan otros factores.

Las fuentes coinciden en las fórmulas y discrepan en el factor: no hay una única inflación correcta, depende de lo bien que conozcas los procesos.

**Cadenas con GD&T.** Las tolerancias de posición, perfil y oscilación también entran en una cadena: una posición de ⌀0.2 aporta ±0.1 a una ubicación. La tolerancia adicional en MMC amplía la contribución a medida que el elemento se hace más grande, por eso una cadena que depende de la ubicación de un taladro suele calcularse en RFS o en condición virtual.

**En Thrivima.** Thrivima no calcula cadenas de tolerancias. Úsalo para leer los datos de entrada: la tolerancia de cada cota en [«Anotaciones 3D»](cmd:panel.pmi), y **«Medir»** para los huecos nominales en el ensamblaje. Los límites ± y los ajustes salen de [Tolerancias dimensionales y ajustes](guide:mbd-fits-and-size-tolerances).
