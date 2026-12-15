/**
 * Tangency at a shared end point, in a form the solver keeps full rank.
 *
 * gc-sketch's Tangent measures the distance from a circle's centre to a line
 * (or between two centres) against the radius. When the two curves already
 * share an end point, that distance can never exceed the radius, so at the
 * tangent position the residual sits at a maximum: its gradient vanishes,
 * the solver's SVD counts the row as dependent, and the sketch reads as
 * redundant with one degree of freedom too many. The fix lives here, not in
 * gc-sketch (out of scope):
 *
 * - line and arc: the radius to the joint, a hidden helper line, is
 *   perpendicular to the line;
 * - arc and arc: the joint lies on the hidden line through both centres.
 *
 * Both are one well-conditioned equation, and the annotations still draw a
 * Tangent symbol between the two curves (meta.ts `tangentOf`).
 */
import type { SConstraint, SEntity } from "../sketchModel";
import type { SketchEdit } from "./build";

/** The centre point of a circle or arc; null for a line. */
const centreOf = (e: SEntity): string | null => (e.type === "circle" || e.type === "arc" ? e.center : null);

/**
 * Adds the constraints that keep `a` and `b` tangent where they meet at `p`
 * (at least one of them an arc or circle). Returns false when there is no
 * such tangency to express (two lines, or two arcs about one centre).
 */
export function tangentJoint(ed: SketchEdit, a: string, b: string, p: string): boolean {
  const ea = ed.entities.find((e) => e.id === a);
  const eb = ed.entities.find((e) => e.id === b);
  if (!ea || !eb) return false;
  const ca = centreOf(ea), cb = centreOf(eb);
  const tag = { tangentOf: [a, b] as [string, string] };
  if (ca == null && cb == null) return false;
  if (ca == null || cb == null) {
    const line = ca == null ? a : b;
    const centre = (ca ?? cb)!;
    const radius = ed.hiddenLine(centre, p, [a, b]);
    ed.add({ type: "perpendicular", a: line, b: radius, ...tag } as SConstraint);
    return true;
  }
  if (ca === cb) return false;
  const axis = ed.hiddenLine(ca, cb, [a, b]);
  ed.add({ type: "point_on_line", p, line: axis, ...tag } as SConstraint);
  return true;
}
