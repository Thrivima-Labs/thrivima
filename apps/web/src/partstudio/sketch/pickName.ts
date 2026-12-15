/**
 * What a pick in the sketch is, in words (R5F-10): the status line and the
 * "Select other" list say exactly what the next click takes, so a typed value
 * can never land on something the user did not see named.
 */
import { refLabel, REF_ORIGIN } from "./refs";
import type { SketchHit } from "./hitTest";
import { entityLabel, type Sketch } from "./sketchModel";

const num = (v: number) => (Math.abs(v) < 5e-4 ? "0" : v.toFixed(2)).replace("-", "−");

/** "Origin", "Corner of Line 3 (10.00, 5.00)", "Centre of Circle 2 (0, 0)", "Line 4", "X axis". */
export function hitLabel(sketch: Sketch, hit: NonNullable<SketchHit>): string {
  if (hit.kind === "region") return "Region";
  if (hit.kind === "entity") {
    const ref = refLabel(hit.id);
    if (ref) return ref;
    const e = sketch.entities.find((x) => x.id === hit.id);
    return e ? entityLabel(e) : "Curve";
  }
  if (hit.id === REF_ORIGIN) return "Origin";
  const p = sketch.points.find((q) => q.id === hit.id);
  const at = p ? ` (${num(p.x)}, ${num(p.y)})` : "";
  const ends = sketch.entities.filter((e) => e.type === "line" && (e.p1 === hit.id || e.p2 === hit.id));
  if (ends.length >= 2) return `Corner of ${entityLabel(ends[0])}${at}`;
  if (ends.length === 1) return `End of ${entityLabel(ends[0])}${at}`;
  const centre = sketch.entities.find((e) => "center" in e && e.center === hit.id);
  if (centre) return `Centre of ${entityLabel(centre)}${at}`;
  const other = sketch.entities.find((e) => ("p1" in e && (e.p1 === hit.id || e.p2 === hit.id)) || ("start" in e && (e.start === hit.id || e.end === hit.id)));
  if (other) return `End of ${entityLabel(other)}${at}`;
  return `Point${at}`;
}

/** The next candidate to offer when Tab cycles through what is under the pointer. */
export function cycleNext(list: readonly NonNullable<SketchHit>[], current: number): number {
  return list.length ? (current + 1) % list.length : 0;
}

/** Same candidates in the same order: the pointer moved but what is under it did not change, so the cycle stays put. */
export function sameCandidates(a: readonly NonNullable<SketchHit>[], b: readonly NonNullable<SketchHit>[]): boolean {
  return a.length === b.length && a.every((h, i) => h.kind === b[i].kind && h.id === b[i].id);
}
