/**
 * How far a spline strays from the curve it stands for: shared by the
 * generated curves, spline edits and section fits (feat/sketch-depth).
 */
import { splineBreaks, splineCurve, splineDerivs, splinePoint, type V2 } from "../spline";
import type { P } from "./build";

/**
 * Largest distance from samples of `truth` to the spline through/with `pts`.
 * Each sample finds its nearest chord of a dense polyline of the spline, then
 * refines with Newton from that chord's parameter: a global closest-point
 * search latches on to the wrong end of a closed curve at its seam, and the
 * polyline alone is too coarse for tight tolerances.
 */
export function deviation(truth: (v: number) => P, v0: number, v1: number, pts: readonly P[], interpolate: boolean, degree = 3, samples = 400): number {
  const bs = splineCurve(pts as V2[], degree, interpolate);
  if (!bs) return Infinity;
  const n = 64 * Math.max(1, splineBreaks(bs).length - 1);
  const us = Array.from({ length: n + 1 }, (_, k) => k / n);
  const poly = us.map((u) => splinePoint(bs, u) as P);
  let worst = 0;
  for (let i = 0; i <= samples; i++) {
    const q = truth(v0 + ((v1 - v0) * i) / samples);
    const near = nearestChord(q, poly);
    let u = us[near.i] + near.t * (us[near.i + 1] - us[near.i]);
    const lo = us[Math.max(0, near.i - 1)], hi = us[Math.min(n, near.i + 2)];
    for (let it = 0; it < 12; it++) {
      const [p, d1, d2] = splineDerivs(bs, u, 2);
      const r = [p[0] - q[0], p[1] - q[1]];
      const f = r[0] * d1[0] + r[1] * d1[1];
      const df = d1[0] * d1[0] + d1[1] * d1[1] + r[0] * d2[0] + r[1] * d2[1];
      if (!(Math.abs(df) > 1e-300)) break;
      const nu = Math.min(hi, Math.max(lo, u - f / df));
      if (Math.abs(nu - u) < 1e-15) break;
      u = nu;
    }
    const p = splinePoint(bs, u);
    worst = Math.max(worst, Math.min(near.d, Math.hypot(p[0] - q[0], p[1] - q[1])));
  }
  return worst;
}

function nearestChord(q: P, poly: readonly P[]): { i: number; t: number; d: number } {
  let best = { i: 0, t: 0, d: Infinity };
  for (let i = 1; i < poly.length; i++) {
    const a = poly[i - 1], b = poly[i];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2)) : 0;
    const d = Math.hypot(a[0] + t * dx - q[0], a[1] + t * dy - q[1]);
    if (d < best.d) best = { i: i - 1, t, d };
  }
  return best;
}

/** Distance from `q` to the polyline `poly`. */
export function toPolyline(q: P, poly: readonly P[]): number {
  let best = Infinity;
  for (let i = 1; i < poly.length; i++) {
    const a = poly[i - 1], b = poly[i];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2)) : 0;
    best = Math.min(best, Math.hypot(a[0] + t * dx - q[0], a[1] + t * dy - q[1]));
  }
  return best;
}

