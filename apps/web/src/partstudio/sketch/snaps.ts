/**
 * Snap targets beyond the sketch's own points (plan 4.7 M4 task 13): where
 * two curves cross, and where a curve crosses an axis. A click there makes a
 * point on both, so the crossing stays a crossing when the sketch changes.
 *
 * Computed once per sketch state (the pointer moves far more often than the
 * sketch changes).
 */
import { crossings, curvesOf, endsOf, type Curve, type Pt } from "./curves";
import { isRef, REF_X, REF_Y } from "./refs";
import type { Sketch } from "./sketchModel";

export interface CrossingSnap {
  at: Pt;
  /** The two curves (an axis is REF_X or REF_Y). */
  on: string;
  on2: string;
}

const AXES: Curve[] = [
  { kind: "line", id: REF_X, a: [0, 0], b: [1, 0] },
  { kind: "line", id: REF_Y, a: [0, 0], b: [0, 1] },
];

const cache = new WeakMap<Sketch, CrossingSnap[]>();

/** Crossings that are not already an end of either curve (those snap as endpoints). */
export function crossingSnaps(s: Sketch): CrossingSnap[] {
  const hit = cache.get(s);
  if (hit) return hit;
  const curves = curvesOf(s, (id) => !isRef(id));
  const out: CrossingSnap[] = [];
  const scale = Math.max(1, ...curves.map(size));
  const tol = scale * 1e-7;
  const isEnd = (c: Curve, p: Pt) => endsOf(c).some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < tol * 10);
  for (let i = 0; i < curves.length; i++) {
    const A = curves[i];
    for (let j = i + 1; j < curves.length; j++) {
      const B = curves[j];
      for (const x of crossings(A, B, { tol })) if (!isEnd(A, x.at) && !isEnd(B, x.at)) out.push({ at: x.at, on: A.id, on2: B.id });
    }
    for (const axis of AXES) {
      for (const x of crossings(A, axis, { infiniteB: true, tol })) {
        // The origin is a snap of its own.
        if (Math.hypot(x.at[0], x.at[1]) < tol * 10 || isEnd(A, x.at)) continue;
        out.push({ at: x.at, on: A.id, on2: axis.id });
      }
    }
  }
  cache.set(s, out);
  return out;
}

function size(c: Curve): number {
  if (c.kind === "line") return Math.max(Math.abs(c.a[0]), Math.abs(c.a[1]), Math.abs(c.b[0]), Math.abs(c.b[1]));
  return Math.max(Math.abs(c.c[0]), Math.abs(c.c[1])) + c.r;
}
