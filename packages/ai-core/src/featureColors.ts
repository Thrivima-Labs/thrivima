/**
 * Feature colours: `collections.feature_colors[featureId] = { color: [r, g, b] }`
 * (sRGB 0..1) on a Component. The faces a feature made (`face:<featureId>.…`)
 * are drawn in its colour even inside a part several features built, so "just
 * the boss in red" needs no split part. Display only: it lives in
 * `collections`, so changing it never rebuilds, and `set_entry` undoes it.
 */
import { rgbHex, type Rgb } from "./colorName";

export const FEATURE_COLORS = "feature_colors";

export type Rgb3 = [number, number, number];

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

function rgbOf(v: unknown): Rgb3 | null {
  if (!Array.isArray(v) || v.length < 3) return null;
  const c = v.slice(0, 3).map(Number);
  return c.every(Number.isFinite) ? [clamp01(c[0]), clamp01(c[1]), clamp01(c[2])] : null;
}

/**
 * Feature id → colour. Anything malformed is skipped rather than thrown on: a
 * hand-edited or newer document must still draw. Entries for deleted features
 * stay (undoing the delete brings the colour back) and simply match no face.
 */
export function parseFeatureColors(raw: unknown): Record<string, Rgb3> {
  const out: Record<string, Rgb3> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    const c = v && typeof v === "object" ? rgbOf((v as { color?: unknown }).color) : null;
    if (c) out[id] = c;
  }
  return out;
}

/** The stored entry: three decimals are finer than any screen shows, and keep documents diffable. */
export const featureColorValue = (rgb: Rgb): { color: number[] } => ({ color: rgb.slice(0, 3).map((c) => Math.round(clamp01(c) * 1000) / 1000) });

/** Words the model and people use, kept close to the Parts list palette where it has the colour. */
export const NAMED_COLORS: Record<string, string> = {
  red: "#d13d3d", orange: "#ed802e", yellow: "#edbf33", green: "#4d9e4d", teal: "#1f6c68", cyan: "#2bb5d1",
  blue: "#4078d9", purple: "#8a4fc7", magenta: "#c23ab0", pink: "#e88ab0", brown: "#8b5a2b",
  black: "#292b30", white: "#f2f2f2", grey: "#9ea6b0", gray: "#9ea6b0", silver: "#c0c4c8", gold: "#d4a52c",
  // Curated editorial industrial-design tones
  ivory: "#f1ede4", cream: "#f1ede4", charcoal: "#2f3338", graphite: "#43474d", slate: "#59626d",
  sage: "#738a66", olive: "#627347", sky: "#5899b8", blush: "#dfa5aa", terracotta: "#c66b4c",
  ochre: "#c99846", cobalt: "#2d5ea6", brass: "#cfa75c", copper: "#d99474", oak: "#b58d5e",
};

/** "#rrggbb", "rrggbb", "#rgb" or a colour name → sRGB 0..1; null when nothing is recognised. */
export function parseColorText(text: string): Rgb3 | null {
  const t = text.trim().toLowerCase();
  const hex = (NAMED_COLORS[t] ?? NAMED_COLORS[t.replace(/^(light|dark)\s+/, "")] ?? t).replace(/^#?([0-9a-f])([0-9a-f])([0-9a-f])$/, "$1$1$2$2$3$3");
  const m = /^#?([0-9a-f]{6})$/.exec(hex);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const rgb: Rgb3 = [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  // "light red" / "dark red": the named colour mixed toward white or black, so the words still mean something.
  if (hex !== t && /^light\s/.test(t)) return rgb.map((c) => c + (1 - c) * 0.45) as Rgb3;
  if (hex !== t && /^dark\s/.test(t)) return rgb.map((c) => c * 0.55) as Rgb3;
  return rgb;
}

export const sameColor = (a: Rgb, b: Rgb) => rgbHex(a) === rgbHex(b);
