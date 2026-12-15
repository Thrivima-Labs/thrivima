/**
 * Dimension display and role (feat/sketch-depth):
 *
 * - radius ⇄ diameter on a circle or arc (the value doubles or halves; an
 *   expression keeps its variable: "rad" becomes "(rad) * 2");
 * - driving ⇄ driven: a driven (reference) dimension measures and constrains
 *   nothing. It lives in the sketch JSON's `driven` list beside
 *   `constraints`, which gc-sketch ignores like every other key it does not
 *   know, so the server and the WASM solver never see it as a constraint.
 *   Made driving again it takes the value it measures at that moment;
 * - dimension text: a prefix, a suffix ("2× ", " TYP"), or an override that
 *   replaces the number. An override is always marked (a trailing asterisk
 *   and "overridden" in its tooltip), because the shown text no longer is the
 *   measured value.
 *
 * Pure; one commit each.
 */
import { formatDimension, measuredValue } from "../dimensions";
import { dimensionValue, type SConstraint, type Sketch } from "../sketchModel";
import { displayOf, drivenOf, withDriven, type DimEdit } from "./dimRole";

export { displayOf, drivenOf, makeDriven, setDimensionText, toggleRadiusDiameter, type DimEdit, type DimText } from "./dimRole";


type WithText = SConstraint & { display?: { prefix?: string; suffix?: string; override?: string }; expr?: string };

/** Driven → driving: the reference at `index` of the driven list constrains again, at the value it measures now. */
export function makeDriving(s: Sketch, index: number): DimEdit {
  const list = drivenOf(s);
  const c = list[index] as WithText | undefined;
  if (!c) return { ok: false, error: "Pick a driven dimension." };
  const v = measuredValue(s, c);
  const { expr: _e, ...rest } = c;
  void _e;
  const fresh = (c.type === "radius" || c.type === "major_radius" || c.type === "minor_radius" ? { ...rest, r: v } : c.type === "angle" ? { ...rest, deg: v } : { ...rest, d: v }) as SConstraint;
  return { ok: true, sketch: withDriven({ ...s, constraints: [...s.constraints, fresh] }, list.filter((_x, i) => i !== index)), note: `Driving at ${formatDimension(fresh, v)}` };
}

/**
 * What a dimension's label shows: prefix, the value (or the override, marked
 * with an asterisk), suffix; a driven one in parentheses, as drawings show a
 * reference dimension.
 */
export function dimensionLabel(c: SConstraint, value: number, o: { driven?: boolean } = {}): { text: string; overridden: boolean; title: string } {
  const d = displayOf(c);
  const base = formatDimension(c, value);
  const core = d?.override ? `${d.override}*` : base;
  const body = `${d?.prefix ?? ""}${core}${d?.suffix ?? ""}`;
  const text = o.driven ? `(${body})` : body;
  const parts = [o.driven ? "Driven (reference)" : null, d?.override ? `overridden: measures ${base}` : null].filter(Boolean);
  return { text, overridden: !!d?.override, title: parts.join(", ") };
}

/** The value a driven dimension shows: what it measures in `s`. */
export const drivenValue = (s: Sketch, c: SConstraint): number => measuredValue(s, c);

/** True when the constraint is a dimension with a value to show. */
export const hasValue = (c: SConstraint) => dimensionValue(c) != null;
