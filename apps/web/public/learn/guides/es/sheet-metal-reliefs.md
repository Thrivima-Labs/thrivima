Cuando el metal se pliega, la zona del pliegue se estira por fuera y se comprime por dentro. Si un pliegue termina en medio de la chapa, el metal de al lado no se está plegando: la frontera entre ambos tiene que rasgarse, o se abomba y se deforma. Un **desahogo** es un pequeño corte que le da a esa frontera un sitio adonde ir.

**Desahogo de pliegue.** Donde una pestaña es más corta que su arista (una pestaña desplazada o una lengüeta), Thrivima corta una ranura en cada extremo del pliegue, definida por **«Desahogo de pliegue»** en la [«Base de chapa metálica»](tool:sheet_metal): «Rectangular», «Oblongo» (extremos redondos), «Rasgado» (un corte sin anchura) o «Ninguno».

- Anchura: al menos el espesor, y nunca menos de 0.76 mm.
- Profundidad: más allá del pliegue: al menos T + R + 0.4 mm, y al menos 1.5 T.
- Los extremos redondos («Oblongo») reparten la tensión en el fondo de la ranura; los extremos cuadrados son donde empiezan las grietas en materiales duros.

**Desahogo / espesor** dimensiona el desahogo como un múltiplo del espesor. Auméntalo para materiales duros o elásticos.

**Desahogo de esquina.** Donde dos pestañas se encuentran en una esquina, la esquina de la base queda atrapada entre dos pliegues y no puede seguir a ninguno. **«Desahogo de esquina»** en la base (o en una pestaña) la elimina:

- **Cuadrado:** una muesca cuadrada en la esquina. La más sencilla de programar y cortar.
- **Redondo:** un taladro centrado en la esquina. Queda limpio y resiste el agrietamiento; **«Tamaño del desahogo de esquina»** es su radio (0 significa un espesor).
- **Rasgado:** un corte sin holgura. Para chapa fina y blanda donde no se quiere un taladro visible.
- **Ninguno:** solo cuando la esquina está lo bastante abierta como para que nada quede atrapado. Thrivima avisa de que la esquina se rasga al plegarse.

**Cómo leer las comprobaciones.** [«Desarrollo»](cmd:sheet.flatPattern) muestra las comprobaciones de pliegues debajo del dibujo. "El pliegue B2 termina dentro del material: la chapa se rasga ahí al plegarla" significa un pliegue sin desahogo en uno de sus extremos. "La esquina donde se encuentran las pestañas no tiene desahogo de esquina" significa una esquina atrapada. Cada aviso dice qué cambiar. El Asistente lee la misma lista desde `sheet_metal_info`.

**Cuando un desahogo no es la solución.** A veces el desahogo quedaría a la vista en una cara estética. En ese caso, lleva el extremo del pliegue hasta un borde (haz la pestaña de longitud completa), o termínalo en un recorte que ya exista.

Míralo fallar y arréglalo en [Esquinas y desahogo de esquina](lesson:sm-corners).
