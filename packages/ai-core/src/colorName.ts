/**
 * A part's colour in the words people use for it ("the red part", "the
 * light blue one"), so the Assistant and Talk can find a part by its colour.
 * Deliberately coarse: a dozen hue names with light / dark, from HSL; a
 * doodle of a request never says "#3a7bd5".
 */

export type Rgb = readonly [number, number, number];

/** sRGB 0..1 as "#rrggbb". */
export function rgbHex(rgb: Rgb): string {
  const ch = (c: number) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, "0");
  return `#${ch(rgb[0])}${ch(rgb[1])}${ch(rgb[2])}`;
}

/** The everyday name of an sRGB 0..1 colour: "red", "dark green", "light grey", "white". */
export function colorName(rgb: Rgb): string {
  const [r, g, b] = rgb.map((c) => Math.min(1, Math.max(0, c)));
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (l < 0.12) return "black";
  if (l > 0.93 && s < 0.5) return "white";
  if (s < 0.15) return l < 0.35 ? "dark grey" : l > 0.7 ? "light grey" : "grey";
  let h = 0;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  const hue =
    h < 15 || h >= 345 ? "red"
    : h < 40 ? (l < 0.4 ? "brown" : "orange")
    : h < 66 ? (l < 0.35 ? "olive" : "yellow")
    : h < 165 ? "green"
    : h < 195 ? "cyan"
    : h < 255 ? "blue"
    : h < 290 ? "purple"
    : l > 0.6 ? "pink"
    : "magenta";
  if (hue === "red" && l > 0.72) return "pink";
  if (hue === "brown" || hue === "olive" || hue === "pink") return hue;
  return l < 0.36 ? `dark ${hue}` : l > 0.75 ? `light ${hue}` : hue;
}

/** A part's colour for the model to read: { color: "#e0453a", color_name: "red" }, or nothing when it has none. */
export function colorFields(rgb: Rgb | null | undefined): { color?: string; color_name?: string } {
  return rgb ? { color: rgbHex(rgb), color_name: colorName(rgb) } : {};
}
