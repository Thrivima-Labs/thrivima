Las piezas compradas no cambian para adaptarse a tu diseño: eres tú quien diseña a su alrededor. En RD-12 eso significa 12 servos, 8 rodamientos, unos 100 insertos térmicos y un montón de tornillos. La regla que hace que funcione: **modela primero cada pieza comprada como una pieza sustituta, a partir de su hoja de datos y un calibre, y dimensiona cada alojamiento, taladro y asiento a partir de las variables de la sustituta más una holgura.**

**Modela la sustituta, no la pieza**

Una pieza sustituta tiene lo que toca tus piezas y nada más:

- la **envolvente** (el tamaño de la carcasa, cada resalte y saliente que tenga),
- las **interfaces** (el eje de salida, el brazo y sus taladros, los taladros de montaje),
- la **masa** (una densidad que haga que su volumen pese lo que pesa la pieza real).

Para el ST3215: una carcasa de 45.2 × 24.7 mm, 32 mm entre sus caras principales, el eje de salida a 10.1 mm del extremo de salida, un brazo metálico de Ø19.2 que sobresale 4.7 mm de la carcasa con 4 taladros roscados M3 en un círculo primitivo de 14 mm, y un saliente de 1.5 mm en la cara trasera. Ese saliente es el olvido clásico: si lo omites, todos los alojamientos quedan 1.5 mm demasiado poco profundos. Contrasta la hoja de datos con la pieza que tienes en la mano; los vendedores cambian de proveedor.

Coloca la sustituta por su **eje de salida**, porque el eje es la articulación. Así, todas las piezas que mueve se colocan a partir del mismo punto.

**Ajustes para piezas FDM (PETG, boquilla de 0.4 mm)**

Una impresora hace los taladros y alojamientos pequeños y los salientes grandes. Parte de estos valores y luego confírmalos en una probeta:

| Elemento | Tamaño | Por qué |
|---|---|---|
| alojamiento del servo | servo + 0.25 mm por lado, suelo 0.25 por debajo del punto más bajo | entra a mano, sin holgura que haga ruido |
| holgura M3 | Ø3.3 | 3.2 se atasca en una impresión, 3.4 deja que la pieza se mueva |
| holgura M2 | Ø2.4 | para los tornillos autorroscantes del servo a través de una placa |
| taladro piloto para autorroscante M2 (en el servo) | Ø1.6 | los taladros propios del servo |
| asiento de rodamiento 608 | Ø22.05 × 7 | un ligero prensado para un anillo exterior de Ø22 |
| eje del rodamiento | Ø8 | el diámetro interior del 608; un pasador de acero para cargas altas |
| inserto térmico M3 | taladro Ø4.0, profundidad mayor de 5.7 | el inserto se funde en el plástico y agarra |
| pasador de Ø3 (m6) | imprime Ø3.1, o escaria | los pasadores m6 entran a presión incluso en un taladro escariado |

Haz que la holgura sea una variable (`gap` en las lecciones). Cuando la probeta diga que tu impresora necesita 0.3 mm, un solo cambio actualiza todos los alojamientos del robot.

**Brazos de servo y longitud de tornillo**

El brazo metálico del ST3215 está roscado a M3. Por tanto, los tornillos atraviesan tu pieza y entran en el brazo, y su longitud importa: un tornillo que entra más de unos 3.5 mm en el brazo toca la carcasa y bloquea el servo. Calcúlalo para cada articulación:

- rodilla y cabeceo: 6 mm de apriete + 3 mm de rosca = tornillo Allen M3 × 12 (con un adaptador de 3 mm),
- balanceo: 4 mm de apriete + refrentado de Ø6.5 × 2 para una cabeza abombada + 3 mm de rosca = cabeza abombada M3 × 10.

Pon los taladros **sobre los ejes**, como los del brazo (aquí a 0°, 90°, 180° y 270° en un círculo primitivo de 14), y dale al tornillo central del brazo un taladro de acceso de Ø7.

**Rodamientos: apoya ambos lados de una articulación**

El rodamiento de salida de un servo está hecho para soportar par, no las cargas laterales de una pata. La tibia de RD-12 es una horquilla: un brazo en el brazo del servo, el otro en un muñón dentro de un **608-2RS** (8 × 22 × 7) en el fémur. Reglas para asientos impresos:

- apoya el rodamiento en toda su anchura; un asiento más corto que el rodamiento le permite inclinarse,
- presiona el anillo exterior, nunca las juntas,
- alinea el asiento exactamente con el eje del servo: se coloca a partir de las mismas variables de eje.

**Insertos térmicos**

Los insertos de latón M3 (Ø4.6 × 5.7 mm) aguantan muchos más ciclos de atornillado que las roscas cortadas en plástico. Dale a cada uno un saliente de al menos 2–2.5 mm de espesor alrededor del taladro de Ø4.0, un taladro un poco más profundo que el inserto, e introdúcelo con un soldador y una punta para insertos a aproximadamente la temperatura de impresión del filamento. Ponlos donde el robot se abre a menudo: la junta entre mitades, la bandeja de la electrónica, las correas de la batería.

**Comprueba con interferencias, no a ojo**

Con las piezas sustitutas en el ensamblaje, la [comprobación de interferencias](cmd:assembly.interference) encuentra un saliente sin rebaje, un alojamiento que se queda corto o una cabeza de tornillo en el camino de una pieza móvil. Ejecútala en la postura cero y en los límites de las articulaciones.

**Imprime primero la probeta**

Antes de cualquier pieza estructural, imprime una probeta con los elementos reales: el alojamiento del servo, taladros M2 y M3, un asiento de rodamiento y un taladro para inserto. Mídela con un calibre y prueba en ella las piezas reales. Si algo queda apretado, cambia la variable y vuelve a comprobar: cuesta una hora, no una placa de pata de 14 horas.
