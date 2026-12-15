Las esquinas verticales interiores son el motivo más habitual por el que una pieza CNC recibe un presupuesto más alto de lo debido, o se devuelve para rediseñarla.

**La regla.** Una esquina vertical interior conserva el radio de la fresa que la hizo. Por tanto:

- El radio de la esquina debe ser al menos el radio de la herramienta que la cortará. La comprobación **Radio de esquina interior / radio de la fresa** de Thrivima da error por debajo de 1.
- Dale aproximadamente **1 mm más que el radio de la herramienta**. Una herramienta que tiene que girar justo en una esquina de su propio radio pasa de golpe a tener media circunferencia en el corte, lo que provoca vibraciones y deja marca; una esquina un poco mayor le permite recorrerla con suavidad. Harvey Tool aconseja reducir el avance de un 30 a un 50 % en las esquinas estrechas.
- Haz que el radio sea al menos **un tercio de la profundidad del cajeado** (el aviso **Radio de esquina interior / profundidad de cavidad** de Thrivima). Un cajeado más profundo necesita una herramienta más larga, y una herramienta larga y delgada flexa y se rompe; un radio mayor permite al taller usar una más grande y rígida. Un cajeado de 12 mm de profundidad pide R5 o más, para que una herramienta de 8 mm lo corte rápido.
- Usa **un solo radio** para todas las esquinas interiores: cada radio distinto puede suponer un cambio de herramienta.

**Suelos.** La esquina entre una pared y el suelo de un cajeado es otra cuestión: una fresa plana la deja viva, y eso está bien. Si quieres un radio ahí, que sea de 0.5 mm o 1 mm (existen fresas esféricas o tóricas de esos tamaños), o déjala viva.

**Cuando una pieza debe encajar en una esquina viva.** Si una pieza cuadrada o una chapa tiene que asentarse del todo en un cajeado, un radio se lo impediría. Haz un **dog-bone** (un pequeño círculo taladrado en la esquina, centrado en la diagonal) o un **T-bone** (el círculo desplazado a lo largo de una pared, que queda más limpio). Así la pieza que encaja llega a la esquina y la herramienta sigue dejando su radio.

**En Thrivima.** Añade el radio como un [Redondeo](tool:fillet) en las aristas verticales del cajeado, o dibújalo en el croquis. En un croquis, dibuja un círculo en cada esquina y recorta. La comprobación de diseño compara el radio real de las esquinas del modelo con la fresa de punta más pequeña de la biblioteca de herramientas CAM del documento (6 mm si el documento no tiene ninguna).
