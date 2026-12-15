/**
 * Words for "Select other" (the hover and cycle label, the right-click list):
 * what a click takes, named the way the feature list names it, so stepping
 * through overlapping things never lands on something the user did not see
 * named. Pure, so it is unit-tested.
 */
import { describeRef, type RefNames } from "./references";

/** The sketch feature a ref belongs to: the feature itself, or one of its points, curves or regions. */
export function sketchIdOfRef(ref: string, isSketch: (id: string) => boolean): string | null {
  const m = /^(feature|sline|spoint|region):([^:]+)/.exec(ref);
  if (!m) return null;
  return isSketch(m[2]) ? m[2] : null;
}

/** A sketch entity's own name ("Line 2", "Circle 1"), when the host can look it up. */
export type EntityName = (sketchId: string, entityId: string) => string | undefined;

/**
 * "Sketch 3 – Line 2", "Sketch 3 – End of Line 2", "Sketch 1 – region 2",
 * "End face of Extrude 1", "Edge of Fillet 1", "Top plane".
 */
export function pickLabel(ref: string, names: RefNames, entity?: EntityName): string {
  const m = /^(sline|spoint):([^:]+):(.+)$/.exec(ref);
  if (m) {
    const owner = names.feature(m[2]) ?? "Sketch";
    const own = entity?.(m[2], m[3]);
    return `${owner} – ${own ?? (m[1] === "sline" ? "curve" : "point")}`;
  }
  return describeRef(ref, names).replace(" · ", " – ");
}

/** "2 of 4": where a cycle is. */
export const cyclePosition = (index: number, count: number) => `${index + 1} of ${count}`;
