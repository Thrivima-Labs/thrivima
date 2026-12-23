/**
 * One-word requests and answers that are no name for a key ring tag, in the interface's languages whose letters can be
 * cut out (English, Spanish, Russian). Left out where many people are called that (Rosa, Blanca, Estrella).
 */
const list = (s: string) => s.trim().split(/\s+/);

export const RESERVED: ReadonlySet<string> = new Set([
  ...list(`
    yes yeah yep no nope ok okay sure please thanks hi hello hey help stop wait undo redo back save send print share done
    name names my your letter letters text font number change edit delete remove clear new again next more less
    bigger smaller big small larger large longer shorter long short taller tall higher lower wider wide narrower narrow
    thicker thinner thick thin rounder round softer soft smoother smooth sharper stronger strong lighter heavier flatter flat
    curved curvy straight bold italic better nicer nice cute cool beautiful simple simpler plain fancy different
    make put add give turn move flip rotate center centre
    red blue green yellow orange purple pink black white grey gray brown gold silver colour color colours colors
    square rectangle circle oval triangle heart star flower cat dog fish bone car hole holes ring chain key keyring tag border edge edges corner corners
  `),
  ...list(`
    sí si no vale gracias hola ayuda nombre letra letras texto cambiar borrar quitar otro otra más mas menos
    grande pequeño pequeña mayor menor largo larga corto corta alto alta bajo baja ancho ancha estrecho estrecha
    grueso gruesa fino fina redondo redonda suave fuerte plano plana bonito bonita
    rojo roja azul verde amarillo amarilla naranja morado negro negra blanco gris dorado plateado color
    cuadrado círculo circulo óvalo corazón corazon flor gato perro agujero
  `),
  ...list(`
    да нет ок хорошо спасибо привет помощь помоги имя буквы буква текст изменить удалить убрать убери другой другая ещё еще
    больше меньше большой большая маленький маленькая длиннее короче выше ниже шире уже толще тоньше круглее круглый круглая
    мягче прочнее крепче плоский красиво красивее
    красный красная синий синяя зелёный зеленый жёлтый желтый оранжевый розовый чёрный черный белый серый золотой цвет
    квадрат круг овал сердце звезда цветок кошка собака дырка отверстие
  `),
]);
