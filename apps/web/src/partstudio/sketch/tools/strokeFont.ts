/**
 * "Stroke Sans": the sketch's built-in single-stroke font, drawn for
 * Thrivima (not a copy of any font). Text becomes ordinary sketch geometry
 * (lines, arcs, circles), stroked, not filled: each glyph is the path a pen
 * or an engraving cutter follows, so it makes no closed region of its own
 * (offset it, or use it as a path, to cut a groove).
 *
 * Glyphs sit on a cap height of 1 unit; widths vary. Each is a pen program:
 *   M x y        move the pen
 *   L x y        line from the pen
 *   A cx cy s    arc about (cx, cy) from the pen, sweeping s degrees
 *                (counter-clockwise when positive); 360 makes a circle
 * Capitals, digits and common punctuation; lowercase letters are drawn as
 * small capitals (0.72 of the cap height).
 */

export type Stroke = { kind: "line"; a: [number, number]; b: [number, number] } | { kind: "arc"; c: [number, number]; r: number; from: number; sweep: number } | { kind: "circle"; c: [number, number]; r: number };

export const FONT_NAME = "Stroke Sans";
export const LOWER_SCALE = 0.72;
/** Gap after each glyph, in cap heights. */
const GAP = 0.2;

const G: Record<string, [number, string]> = {
  A: [0.6, "M0 0 L0.3 1 L0.6 0 M0.1 0.3333 L0.5 0.3333"],
  B: [0.65, "M0 0 L0 1 L0.4 1 A0.4 0.75 -180 L0 0.5 M0.4 0.5 A0.4 0.25 -180 L0 0"],
  C: [0.6, "M0.5598 0.85 A0.3 0.7 150 L0 0.3 A0.3 0.3 150"],
  D: [0.6, "M0 0 L0 1 L0.25 1 A0.25 0.65 -90 L0.6 0.35 A0.25 0.35 -90 L0 0"],
  E: [0.55, "M0.55 1 L0 1 L0 0 L0.55 0 M0 0.5 L0.42 0.5"],
  F: [0.55, "M0.55 1 L0 1 L0 0 M0 0.5 L0.42 0.5"],
  G: [0.6, "M0.5598 0.85 A0.3 0.7 150 L0 0.3 A0.3 0.3 180 L0.6 0.45 L0.35 0.45"],
  H: [0.6, "M0 0 L0 1 M0.6 0 L0.6 1 M0 0.5 L0.6 0.5"],
  I: [0.4, "M0.2 0 L0.2 1 M0 1 L0.4 1 M0 0 L0.4 0"],
  J: [0.6, "M0.6 1 L0.6 0.3 A0.3 0.3 -180 L0 0.4"],
  K: [0.6, "M0 0 L0 1 M0.6 1 L0 0.4 M0.2 0.6 L0.6 0"],
  L: [0.55, "M0 1 L0 0 L0.55 0"],
  M: [0.7, "M0 0 L0 1 L0.35 0.4 L0.7 1 L0.7 0"],
  N: [0.6, "M0 0 L0 1 L0.6 0 L0.6 1"],
  O: [0.6, "M0 0.3 L0 0.7 A0.3 0.7 -180 L0.6 0.3 A0.3 0.3 -180"],
  P: [0.6, "M0 0 L0 1 L0.35 1 A0.35 0.75 -180 L0 0.5"],
  Q: [0.65, "M0 0.3 L0 0.7 A0.3 0.7 -180 L0.6 0.3 A0.3 0.3 -180 M0.35 0.2 L0.65 -0.05"],
  R: [0.6, "M0 0 L0 1 L0.35 1 A0.35 0.75 -180 L0 0.5 M0.3 0.5 L0.6 0"],
  S: [0.6, "M0.5165 0.875 A0.3 0.75 240 A0.3 0.25 -240"],
  T: [0.6, "M0 1 L0.6 1 M0.3 1 L0.3 0"],
  U: [0.6, "M0 1 L0 0.3 A0.3 0.3 180 L0.6 1"],
  V: [0.6, "M0 1 L0.3 0 L0.6 1"],
  W: [0.7, "M0 1 L0.175 0 L0.35 0.6 L0.525 0 L0.7 1"],
  X: [0.6, "M0 0 L0.6 1 M0 1 L0.6 0"],
  Y: [0.6, "M0 1 L0.3 0.5 L0.6 1 M0.3 0.5 L0.3 0"],
  Z: [0.6, "M0 1 L0.6 1 L0 0 L0.6 0"],
  "0": [0.5, "M0 0.25 L0 0.75 A0.25 0.75 -180 L0.5 0.25 A0.25 0.25 -180 M0.1 0.15 L0.4 0.85"],
  "1": [0.5, "M0.05 0.8 L0.25 1 L0.25 0 M0.05 0 L0.45 0"],
  "2": [0.6, "M0.0402 0.85 A0.3 0.7 -210 L0 0 L0.6 0"],
  "3": [0.55, "M0.0835 0.875 A0.3 0.75 -240 A0.3 0.25 -240"],
  "4": [0.6, "M0.45 0 L0.45 1 L0 0.3 L0.6 0.3"],
  "5": [0.6, "M0.55 1 L0.1 1 L0.0702 0.4928 A0.3 0.3 -290"],
  "6": [0.6, "M0.5 1 L0.06 0.48 M0.6 0.3 A0.3 0.3 360"],
  "7": [0.6, "M0 1 L0.6 1 L0.2 0"],
  "8": [0.6, "M0.55 0.75 A0.3 0.75 360 M0.55 0.25 A0.3 0.25 360"],
  "9": [0.6, "M0.6 0.7 A0.3 0.7 360 M0.54 0.52 L0.1 0"],
  "-": [0.5, "M0.05 0.5 L0.45 0.5"],
  "+": [0.6, "M0.3 0.2 L0.3 0.8 M0 0.5 L0.6 0.5"],
  "=": [0.55, "M0.05 0.35 L0.5 0.35 M0.05 0.65 L0.5 0.65"],
  ".": [0.2, "M0.14 0.04 A0.1 0.04 360"],
  ",": [0.2, "M0.12 0.08 L0.04 -0.12"],
  ":": [0.2, "M0.14 0.04 A0.1 0.04 360 M0.14 0.54 A0.1 0.54 360"],
  "/": [0.5, "M0 0 L0.5 1"],
  "(": [0.35, "M0.25 1 A0.85 0.5 79.61"],
  ")": [0.35, "M0.1 1 A-0.5 0.5 -79.61"],
  "#": [0.7, "M0.2 0 L0.3 1 M0.4 0 L0.5 1 M0.05 0.35 L0.6 0.35 M0.1 0.65 L0.65 0.65"],
  "°": [0.3, "M0.25 0.85 A0.15 0.85 360"],
  "'": [0.15, "M0.075 1 L0.075 0.7"],
  "_": [0.6, "M0 -0.1 L0.6 -0.1"],
  "*": [0.5, "M0.25 0.4 L0.25 1 M0 0.85 L0.5 0.55 M0 0.55 L0.5 0.85"],
  "%": [0.7, "M0.25 0.8 A0.15 0.8 360 M0.6 0.2 A0.45 0.2 360 M0.05 0 L0.65 1"],
  "?": [0.5, "M0.0335 0.8 A0.25 0.75 -200 L0.25 0.3 M0.29 0.04 A0.25 0.04 360"],
  "!": [0.2, "M0.1 1 L0.1 0.3 M0.14 0.04 A0.1 0.04 360"],
  " ": [0.5, ""],
};

export const SUPPORTED_CHARS = Object.keys(G).join("") + "abcdefghijklmnopqrstuvwxyz";

/** One glyph's strokes in its own units (cap height 1), and its advance. */
function glyph(ch: string): { strokes: Stroke[]; advance: number } | null {
  const lower = ch >= "a" && ch <= "z";
  const def = G[lower ? ch.toUpperCase() : ch];
  if (!def) return null;
  const k = lower ? LOWER_SCALE : 1;
  const strokes: Stroke[] = [];
  const tok = def[1].trim() ? def[1].trim().split(/\s+/) : [];
  let pen: [number, number] = [0, 0];
  for (let i = 0; i < tok.length; ) {
    const cmd = tok[i][0];
    const first = tok[i].slice(1);
    const nums = [first, ...tok.slice(i + 1, i + 3)].filter((x) => x !== "").map(Number);
    const take = (n: number) => {
      const v = nums.slice(0, n);
      i += first ? n : n + 1;
      return v;
    };
    if (cmd === "M") {
      const [x, y] = take(2);
      pen = [x, y];
    } else if (cmd === "L") {
      const [x, y] = take(2);
      strokes.push({ kind: "line", a: [pen[0] * k, pen[1] * k], b: [x * k, y * k] });
      pen = [x, y];
    } else if (cmd === "A") {
      const [cx, cy, sweep] = take(3);
      const r = Math.hypot(pen[0] - cx, pen[1] - cy);
      if (Math.abs(Math.abs(sweep) - 360) < 1e-9) {
        strokes.push({ kind: "circle", c: [cx * k, cy * k], r: r * k });
      } else {
        const from = (Math.atan2(pen[1] - cy, pen[0] - cx) * 180) / Math.PI;
        strokes.push({ kind: "arc", c: [cx * k, cy * k], r: r * k, from, sweep });
        const to = ((from + sweep) * Math.PI) / 180;
        pen = [cx + r * Math.cos(to), cy + r * Math.sin(to)];
      }
    } else throw new Error(`bad glyph program for ${ch}: ${tok[i]}`);
  }
  return { strokes, advance: (def[0] + GAP) * k + (lower ? GAP * (1 - k) : 0) };
}

export interface TextLayout {
  strokes: Stroke[];
  /** Width of the whole line in cap heights. */
  width: number;
  /** Characters the font has no glyph for (drawn as a gap). */
  missing: string[];
}

/** The strokes of `text` on one line, in cap heights, starting at (0, 0) on the baseline. `spacing` scales the advance. */
export function layoutText(text: string, spacing = 1): TextLayout {
  const out: Stroke[] = [];
  const missing: string[] = [];
  let x = 0;
  for (const ch of text) {
    const g = glyph(ch);
    if (!g) {
      if (!missing.includes(ch)) missing.push(ch);
      x += 0.5 * spacing;
      continue;
    }
    for (const s of g.strokes) out.push(shift(s, x));
    x += g.advance * spacing;
  }
  return { strokes: out, width: Math.max(0, x - GAP * spacing), missing };
}

function shift(s: Stroke, dx: number): Stroke {
  if (s.kind === "line") return { ...s, a: [s.a[0] + dx, s.a[1]], b: [s.b[0] + dx, s.b[1]] };
  return { ...s, c: [s.c[0] + dx, s.c[1]] };
}
