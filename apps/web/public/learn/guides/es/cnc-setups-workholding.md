**Cuenta las direcciones.** Enumera las direcciones desde las que una herramienta debe llegar para alcanzar cada cara. Cada dirección es una sujeción en una fresadora de 3 ejes. En Thrivima, defínelas en Comprobaciones de diseño (**acceso**: por ejemplo, arriba y abajo) y la comprobación de alcance muestra lo que queda.

**Haz que una sujeción haga la mayor parte del trabajo.**
- Pon en el mismo lado los elementos que deben ser precisos entre sí (un alojamiento y sus taladros para tornillos): mecanizados en una sola sujeción, se alinean con la precisión de la máquina, no con la del reposicionamiento.
- Evita un único elemento pequeño en otro lado: cuesta una sujeción entera.
- Una pieza que es plana por un lado puede apoyarse sobre ese lado en una mordaza y terminarse desde arriba de una vez.

**Sujetar la pieza.**
- La mayoría de las piezas se sujetan en una **mordaza**: necesitan dos caras paralelas por donde agarrarlas y suficiente altura por encima de las garras.
- Los talleres parten de un **material en bruto** unos milímetros más grande que la pieza (unos 3 mm por lado) y lo planean. La configuración CAM de Thrivima tiene **sobrante lateral**, **por encima** y **por debajo** para esto.
- Las placas delgadas se sujetan con bridas, pestañas de sujeción o una mesa de vacío; las pestañas dejan pequeñas marcas que hay que limar.
- Los elementos altos y delgados necesitan apoyo; mantenlos por debajo de una relación altura/anchura de unos 4:1.

**¿3 ejes o 5 ejes?** Una máquina de 5 ejes inclina la pieza o la herramienta y alcanza varios lados y taladros inclinados en una sola sujeción. La hora cuesta más, pero para una pieza que necesitaría cuatro o cinco sujeciones en 3 ejes, a menudo sale más barata en total y es más precisa. Para piezas prismáticas sencillas, 3 ejes es lo más barato.

**Origen de trabajo.** La configuración CAM también define el punto cero (X0 Y0 Z0): normalmente el centro superior o una esquina superior del material en bruto. Elige uno que el operario pueda encontrar fácilmente con un palpador o un buscabordes, y anótalo en la hoja de preparación.
