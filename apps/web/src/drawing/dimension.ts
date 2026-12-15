/**
 * The dimension the Dimension tool would place: its kind follows where the
 * cursor is (DT-8), so the live preview and the placed dimension are one and
 * the same.
 */
import type { Annotation, P2, Pick } from "./model";

export type Orientation = "horizontal" | "vertical" | "aligned";

const AXIS_TOL_DEG = 3;

/**
 * Which way a linear dimension between `a` and `b` measures when its text sits
 * at `p`, the way drafting tools read the cursor:
 * - above or below the span, its horizontal extent;
 * - left or right of it, its vertical extent;
 * - inside the span, or off a corner but beside the segment, along it (aligned);
 * - off a corner past an end, whichever side the cursor is further out on.
 * A segment that already runs along an axis measures along that axis, since
 * the other extent would be zero.
 */
export function linearOrientation(a: P2, b: P2, p: P2): Orientation {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return "horizontal";
  const ang = Math.abs((Math.atan2(dy, dx) * 180) / Math.PI) % 180;
  const horizontalSeg = ang < AXIS_TOL_DEG || ang > 180 - AXIS_TOL_DEG;
  const verticalSeg = Math.abs(ang - 90) < AXIS_TOL_DEG;
  if (horizontalSeg) return "horizontal";
  if (verticalSeg) return "vertical";
  const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (len * len);
  const [x0, x1] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
  const [y0, y1] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
  const outX = Math.max(x0 - p[0], 0, p[0] - x1);
  const outY = Math.max(y0 - p[1], 0, p[1] - y1);
  if (outX === 0 && outY === 0) return "aligned";
  if (outX === 0) return "horizontal";
  if (outY === 0) return "vertical";
  // Off a corner: beside the segment (within its length) measures along it; past an end, the far-out side wins.
  if (t >= 0 && t <= 1) return "aligned";
  return outY >= outX ? "horizontal" : "vertical";
}

/** The two points a linear dimension's orientation is read from. */
function span(picks: readonly Pick[]): [P2, P2] | null {
  if (picks.length >= 2) return [picks[0].at, picks[1].at];
  if (picks.length === 1 && picks[0].ends) return picks[0].ends;
  return null;
}

/**
 * The dimension `picks` make with its text at `at`: a diameter for one
 * circle, else a linear dimension oriented by the cursor. Null while nothing
 * is picked.
 */
export function dimensionAnnotation(id: string, picks: readonly Pick[], at: P2): Annotation | null {
  if (!picks.length) return null;
  const refs = picks.slice(0, 2).map((x) => ({ view: x.view, target: x.target }));
  let kind: Record<string, unknown>;
  if (picks.length === 1 && picks[0].circle) kind = { type: "diameter" };
  else {
    const s = span(picks);
    kind = { type: "linear", orientation: s ? linearOrientation(s[0], s[1], at) : "aligned" };
  }
  return { type: "dimension", id, kind, refs, text_position: at, tolerance: { type: "none" } };
}
