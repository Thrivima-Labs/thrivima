/**
 * Feature colours on the canvas (stored shape: ai-core featureColors.ts): the
 * faces a coloured feature made, as index ranges the viewport paints over the
 * part's colour (ViewBody.faceTints), and the op that sets or clears one.
 */
import { FEATURE_COLORS, featureColorValue, parseFeatureColors, type Rgb3 } from "@graphicad/ai-core/src/featureColors";
import type { Op } from "../doc/types";
import type { ViewBody } from "../viewport/types";

export { FEATURE_COLORS, parseFeatureColors, type Rgb3 };

export type FaceTint = NonNullable<ViewBody["faceTints"]>[number];

/**
 * The triangle ranges of `faces` whose feature has a colour, with touching
 * ranges of one colour merged: a model of thousands of faces gives a handful
 * of runs. Undefined when none is coloured, so an uncoloured body is drawn
 * exactly as before. Face refs are `face:<featureId>.<suffix>`.
 */
export function faceTints(faces: readonly { ref: string; start: number; count: number }[] | undefined, colors: Readonly<Record<string, Rgb3>>): FaceTint[] | undefined {
  if (!faces?.length) return undefined;
  const out: FaceTint[] = [];
  for (const f of faces) {
    const dot = f.ref.indexOf(".");
    const c = f.ref.startsWith("face:") && dot > 5 ? colors[f.ref.slice(5, dot)] : undefined;
    if (!c || f.count <= 0) continue;
    const last = out[out.length - 1];
    if (last && last.start + last.count === f.start && last.color.every((v, k) => v === c[k])) last.count += f.count;
    else out.push({ start: f.start, count: f.count, color: c });
  }
  return out.length ? out : undefined;
}

/** Bodies with their feature-coloured faces; bodies without any are returned as they are (same objects). */
export function withFaceTints<T extends ViewBody>(bodies: readonly T[], colors: Readonly<Record<string, Rgb3>>): T[] {
  if (!Object.keys(colors).length) return bodies as T[];
  return bodies.map((b) => {
    const tints = faceTints(b.faces, colors);
    return tints ? { ...b, faceTints: tints } : b;
  });
}

/** Sets (or with null clears) one feature's colour: a single `set_entry`, undone exactly by its inverse. */
export const featureColorOp = (tab: string, feature: string, rgb: Rgb3 | null): Op => ({ op: "set_entry", tab, collection: FEATURE_COLORS, id: feature, value: rgb ? featureColorValue(rgb) : null });
