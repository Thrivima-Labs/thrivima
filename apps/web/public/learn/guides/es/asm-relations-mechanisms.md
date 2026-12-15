Un mecanismo son articulaciones cuyos movimientos dependen unos de otros. En Thrivima cada articulación es una relación de posición, y una **relación** acopla dos de ellas para que al accionar una se mueva la otra.

**Las relaciones acoplan movimientos que ya existen.** Cada pieza que gira necesita su propia relación de revolución, y cada pieza que desliza, su propia relación deslizante. Solo entonces puede una relación unirlas. Una relación nunca sustituye a una relación de posición.

**Las cuatro relaciones.**

| Relación | Acopla | Su número | Ejemplo |
|---|---|---|---|
| Engranaje | dos rotaciones | relación: vueltas de la segunda por cada vuelta de la primera | engranajes rectos, poleas y correas, piñones y cadena |
| Piñón y cremallera | una rotación y un deslizamiento | mm de deslizamiento por vuelta | piñón y cremallera; un husillo que mueve una tuerca guiada |
| Tornillo | el giro y el deslizamiento dentro de una relación cilíndrica | paso: mm por vuelta | un tornillo en un taladro roscado, un gato de tornillo |
| Lineal | dos deslizamientos | relación | un mecanismo sin palancas, dos carros en una misma correa |

**Relaciones de transmisión.** La relación es el número de dientes del primer engranaje entre el del segundo, que es lo mismo que la relación entre sus diámetros primitivos: un piñón de 16 dientes que mueve un engranaje de 48 dientes da 16 / 48 = 0.333. Los engranajes exteriores giran en sentidos **opuestos**, así que activa «Invertir». Las correas, las cadenas y los engranajes con una rueda loca entre ellos giran en el **mismo** sentido. Si te equivocas de signo, la animación muestra los dientes atravesándose.

Modela los engranajes con sus **diámetros primitivos** para la disposición: la distancia entre centros es la suma de los radios primitivos, (16 + 48) / 2 = 32 mm aquí con módulo 1. Coloca los ejes según ese número, nunca a ojo.

**Piñón y cremallera.** Una vuelta del piñón desplaza la cremallera una circunferencia primitiva del piñón: π × d. Un piñón de 40 mm de diámetro primitivo desplaza su cremallera 125.66 mm por vuelta.

**Husillos.** El **avance** es cuánto se mueve la tuerca por vuelta; el **paso** es la distancia entre filetes; avance = paso × número de entradas. Un husillo Tr8×8 (habitual en impresoras 3D) tiene un paso de 2 mm y 4 entradas, así que 8 mm de avance. Modélalo como:

- una relación de revolución para el husillo, una deslizante para la tuerca (algo real debe impedir que la tuerca gire), y una relación de piñón y cremallera con el avance como mm por vuelta; o
- una relación cilíndrica entre un tornillo y su taladro roscado con una relación de tornillo, cuando una misma pieza gira y avanza a la vez.

**Cadenas de relaciones.** Las relaciones se multiplican. Del motor al husillo a 1 : 3, del husillo a la tuerca a 8 mm por vuelta: 2.67 mm por vuelta del motor. Acciona la entrada en el panel «Articulaciones» y todas las articulaciones acopladas la siguen; su valor se muestra a su lado.

**Correas y cadenas con geometría.** Para una correa o una cadena que haya que dibujar y contar (longitud, número de eslabones), usa [Cinta transportadora](cmd:assembly.conveyor) o [Cadena sobre carril](cmd:assembly.chain): trazan el recorrido sobre las poleas y acoplan todo lo que hay en él.

**Comprobar un mecanismo.**

- Lleva la entrada a ambos extremos de su recorrido y mira todas las articulaciones acopladas. Los límites de cualquiera de ellas detienen toda la cadena.
- Comprueba interferencias en ambos extremos, y reproduce una animación con interferencias en vivo para detectar choques intermedios.
- Si una relación no puede cumplirse (por ejemplo, si ambos engranajes también están fijos), Thrivima lo indica en lugar de ignorarlo.

Pruébalo: [Relaciones de engranaje y de piñón-cremallera](lesson:asm-relations), [Un husillo con engranajes](lesson:asm-gearbox).
