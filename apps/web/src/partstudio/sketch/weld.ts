/**
 * Ends that land on each other become one point.
 *
 * Typed coordinates, typed lengths and angles, polar input and generated
 * geometry make points at exactly computed places, never through a snap, so a
 * line typed to an arc's end used to make a second point 0.00001 mm away. It
 * looked closed, but the profile stayed open (regions join ends closer than
 * 1e-7 mm only) and nothing told the user. An edit's new points that land
 * within `WELD_TOL` of a point that was already there are merged into it: the
 * old point keeps its id, place and constraints, and the new one's
 * constraints move over to it.
 */
import { isRef } from "./refs";
import { patternsOf } from "./tools/meta";
import { entityPoints, type SConstraint, type SEntity, type Sketch } from "./sketchModel";

/** Millimetres: closer than any dimension a person types or reads (4 decimals show 0.0000). */
export const WELD_TOL = 1e-3;

/** The curve `c` holds point `p` on, if it does. */
function heldOn(c: SConstraint, p: string): string | null {
  if (c.type === "point_on_line" && c.p === p) return c.line;
  if (c.type === "point_on_circle" && c.p === p) return c.circle;
  if (c.type === "point_on_curve" && c.p === p) return c.curve;
  return null;
}

/** `s` with point `from` replaced by `to` everywhere; constraints that become empty or repeated go. */
export function mergePoint(s: Sketch, from: string, to: string): Sketch {
  if (from === to) return s;
  const swap = (id: string) => (id === from ? to : id);
  const entities = s.entities.map((e) => renameInEntity(e, swap));
  const seen = new Set<string>();
  const constraints: SConstraint[] = [];
  for (const c of s.constraints) {
    const n = Object.fromEntries(Object.entries(c).map(([k, v]) => [k, typeof v === "string" && k !== "type" ? swap(v) : v])) as SConstraint;
    // A coincidence of the point with itself says nothing.
    if (n.type === "coincident" && n.a === n.b) continue;
    const key = JSON.stringify(n);
    if (seen.has(key)) continue;
    seen.add(key);
    constraints.push(n);
  }
  return { ...s, points: s.points.filter((p) => p.id !== from), entities, constraints };
}

function renameInEntity(e: SEntity, f: (id: string) => string): SEntity {
  switch (e.type) {
    case "line":
      return { ...e, p1: f(e.p1), p2: f(e.p2) };
    case "circle":
      return { ...e, center: f(e.center) };
    case "arc":
      return { ...e, center: f(e.center), start: f(e.start), end: f(e.end) };
    case "ellipse":
      return { ...e, center: f(e.center), major: f(e.major), ...(e.minor ? { minor: f(e.minor) } : {}) };
    case "elliptical_arc":
      return { ...e, center: f(e.center), major: f(e.major), start: f(e.start), end: f(e.end) };
    case "spline":
      return { ...e, points: e.points.map(f) };
  }
}

/**
 * The existing point (not the origin or an axis) within `tol` of `at`, nearest
 * first, or null. A typed coordinate on a point means that point, as a click
 * on it does: the session asks this before placing, so a chain typed back to
 * its start closes and ends there.
 */
export function pointNear(s: Sketch, at: readonly [number, number], tol = WELD_TOL): string | null {
  let best: { id: string; d: number } | null = null;
  for (const q of s.points) {
    if (isRef(q.id)) continue;
    const d = Math.hypot(q.x - at[0], q.y - at[1]);
    if (d <= tol && (!best || d < best.d)) best = { id: q.id, d };
  }
  return best?.id ?? null;
}

/**
 * `after` (an edit of `before`) with each new point that lies within `tol`
 * of an existing point merged into it. A merge that would give an entity the
 * same point twice (a line of zero length) is skipped. Returns how many
 * points were merged.
 */
export function weldNewPoints(before: Sketch, after: Sketch, tol = WELD_TOL): { sketch: Sketch; welded: number } {
  const old = before.points.filter((p) => !isRef(p.id));
  const had = new Set(before.points.map((p) => p.id));
  // A pattern's copies are held by the pattern: folded onto a point held otherwise (a tooth's tip
  // on the next tooth's root) it would be held twice, and with typed coordinates a hair apart
  // the sketch conflicted; pruning that cost a solve per pattern constraint (2D-26: 241 s).
  const copied = new Set(patternsOf(after).flatMap((p) => p.made.points));
  const fresh = after.points.filter((p) => !had.has(p.id) && !isRef(p.id) && !copied.has(p.id));
  if (!fresh.length || !old.length) return { sketch: after, welded: 0 };
  let s = after;
  let welded = 0;
  for (const p of fresh) {
    const target = pointNear(before, [p.x, p.y], tol);
    if (!target) continue;
    // Never fold an entity onto itself.
    if (s.entities.some((e) => { const pts = entityPoints(e); return pts.includes(p.id) && pts.includes(target); })) continue;
    // Nor a point held on a curve onto that curve's own end: Trim ends a piece there when the
    // end (a typed point) sits a hair off the trimmed curve, and folding it back conflicted (2D-50).
    if (s.constraints.some((c) => heldOn(c, p.id) && s.entities.some((e) => e.id === heldOn(c, p.id) && entityPoints(e).includes(target)))) continue;
    s = mergePoint(s, p.id, target);
    welded++;
  }
  return { sketch: s, welded };
}
