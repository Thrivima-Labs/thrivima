/**
 * Dimension roles and text (feat/sketch-depth), pure and free of the UI
 * layer (ai-core runs it under Node): radius ⇄ diameter, driving → driven
 * (a reference kept in the sketch JSON's `driven` list, which gc-sketch
 * ignores, so it constrains nothing on the server or in the browser), and
 * prefix / suffix / override text. dimDisplay.ts adds labels and driven →
 * driving, which need the measuring code.
 */
import { isDimension, type SConstraint, type Sketch } from "../sketchModel";

export interface DimText {
  prefix?: string;
  suffix?: string;
  override?: string;
}

type WithText = SConstraint & { display?: DimText; expr?: string };

/** The driven (reference) dimensions kept beside a sketch. */
export const drivenOf = (s: Sketch): SConstraint[] => {
  const d = (s as { driven?: unknown }).driven;
  return Array.isArray(d) ? (d as SConstraint[]).filter((c) => c && typeof c.type === "string") : [];
};

export const withDriven = (s: Sketch, driven: SConstraint[]): Sketch => {
  const out = { ...s } as Sketch & { driven?: SConstraint[] };
  if (driven.length) out.driven = driven;
  else delete out.driven;
  return out;
};

export type DimEdit = { ok: true; sketch: Sketch; note: string } | { ok: false; error: string };

/** Radius ⇄ diameter for the dimension at `index` of `s.constraints` (or of the driven list with `driven`). */
export function toggleRadiusDiameter(s: Sketch, index: number, o: { driven?: boolean } = {}): DimEdit {
  const list = o.driven ? drivenOf(s) : s.constraints;
  const c = list[index] as WithText | undefined;
  if (!c || (c.type !== "radius" && c.type !== "diameter")) return { ok: false, error: "Pick a radius or diameter dimension." };
  const toDia = c.type === "radius";
  const expr = c.expr ? (toDia ? `(${c.expr}) * 2` : `(${c.expr}) / 2`) : undefined;
  const { expr: _e, ...rest } = c;
  void _e;
  const next: SConstraint = toDia
    ? ({ ...rest, type: "diameter", circle: c.circle, d: (c as { r: number }).r * 2, ...(expr ? { expr } : {}) } as SConstraint)
    : ({ ...rest, type: "radius", circle: c.circle, r: (c as { d: number }).d / 2, ...(expr ? { expr } : {}) } as SConstraint);
  // A type change drops the other field.
  delete (next as { r?: number; d?: number })[toDia ? "r" : "d"];
  const copy = [...list];
  copy[index] = next;
  const sketch = o.driven ? withDriven(s, copy) : { ...s, constraints: copy };
  return { ok: true, sketch, note: toDia ? "Shown as a diameter" : "Shown as a radius" };
}

/**
 * Driving → driven: the dimension at `index` stops constraining and becomes a
 * reference that shows what it measures. The sketch gains the freedom it
 * held (the caller reports the DOF change).
 */
export function makeDriven(s: Sketch, index: number): DimEdit {
  const c = s.constraints[index];
  if (!c || !isDimension(c)) return { ok: false, error: "Pick a dimension." };
  const constraints = s.constraints.filter((_x, i) => i !== index);
  return { ok: true, sketch: withDriven({ ...s, constraints }, [...drivenOf(s), c]), note: "Driven: it now measures and no longer constrains" };
}

/** Sets (or, with all fields empty, clears) the text of the dimension at `index`. */
export function setDimensionText(s: Sketch, index: number, text: DimText, o: { driven?: boolean } = {}): DimEdit {
  const list = o.driven ? drivenOf(s) : s.constraints;
  const c = list[index] as WithText | undefined;
  if (!c || !(isDimension(c) || o.driven)) return { ok: false, error: "Pick a dimension." };
  const clean: DimText = {};
  for (const k of ["prefix", "suffix", "override"] as const) {
    const v = text[k];
    if (typeof v === "string" && v.length) {
      if (v.length > 64) return { ok: false, error: `The ${k} is longer than 64 characters.` };
      clean[k] = v;
    }
  }
  const { display: _d, ...rest } = c;
  void _d;
  const next = (Object.keys(clean).length ? { ...rest, display: clean } : rest) as SConstraint;
  const copy = [...list];
  copy[index] = next;
  const sketch = o.driven ? withDriven(s, copy) : { ...s, constraints: copy };
  return { ok: true, sketch, note: clean.override ? `Shown as "${clean.override}" (overridden: the measured value is hidden)` : Object.keys(clean).length ? "Text set" : "Text cleared" };
}

export const displayOf = (c: SConstraint): DimText | undefined => (c as WithText).display;

