/**
 * Sketch curves as plain geometry, and where they cross: the intersection
 * snaps (inference) and Trim share it. Pure and allocation-light, since the
 * snaps run on every pointer move.
 *
 * Parameters: a line runs t = 0 → 1 from p1 to p2; a circle by its angle
 * from +x (0 to 2π); an arc by the angle swept counter-clockwise from its
 * start (0 to its sweep). Ellipses, elliptical arcs and splines are
 * curvesFree.ts's, with numeric crossings; `curveOf` leaves them out (the
 * line tool's tangent inference reads circles only), `anyCurveOf` has them.
 */
import { ellipseImplicit, freeClosed, freeCurveOf, freeDistance, freeEnds, freeExtent, freeParamOf, freePointAt, freePolyline, fullEllipse, rootsAlong, splineSplineCrossings, type FreeCurve } from "./curvesFree";
import { pointMap, type SEntity, type Sketch } from "./sketchModel";

export type Pt = [number, number];

export type Curve =
  | { kind: "line"; id: string; a: Pt; b: Pt }
  | { kind: "circle"; id: string; c: Pt; r: number }
  | { kind: "arc"; id: string; c: Pt; r: number; a0: number; sweep: number };

/** Any sketch curve: curvesFree.ts adds ellipses, elliptical arcs and splines. */
export type AnyCurve = Curve | FreeCurve;

const isFree = (c: AnyCurve): c is FreeCurve => c.kind === "ellipse" || c.kind === "spline";

/** One crossing: where, and the parameter on each curve. */
export interface Crossing {
  at: Pt;
  ta: number;
  tb: number;
}

const TAU = Math.PI * 2;
const EPS = 1e-9;

/** Angle in [0, 2π). */
export const wrap = (t: number) => ((t % TAU) + TAU) % TAU;

export function curveOf(e: SEntity, P: Map<string, { x: number; y: number }>): Curve | null {
  if (e.type === "line") {
    const a = P.get(e.p1), b = P.get(e.p2);
    return a && b ? { kind: "line", id: e.id, a: [a.x, a.y], b: [b.x, b.y] } : null;
  }
  // Ellipses and splines have no closed-form crossings here yet: no intersection snaps or trim on them.
  if (e.type !== "circle" && e.type !== "arc") return null;
  const c = P.get(e.center);
  if (!c) return null;
  if (e.type === "circle") return e.r > EPS ? { kind: "circle", id: e.id, c: [c.x, c.y], r: e.r } : null;
  const s = P.get(e.start), t = P.get(e.end);
  if (!s || !t) return null;
  const r = Math.hypot(s.x - c.x, s.y - c.y);
  if (!(r > EPS)) return null;
  const a0 = Math.atan2(s.y - c.y, s.x - c.x);
  let sweep = wrap(Math.atan2(t.y - c.y, t.x - c.x) - a0);
  if (sweep < 1e-12) sweep = TAU;
  return { kind: "arc", id: e.id, c: [c.x, c.y], r, a0, sweep };
}

/** Any sketch curve, ellipses and splines included. */
export function anyCurveOf(e: SEntity, P: Map<string, { x: number; y: number }>): AnyCurve | null {
  return curveOf(e, P) ?? freeCurveOf(e, P);
}

export function curvesOf(s: Sketch, keep: (id: string) => boolean = () => true): Curve[] {
  const P = pointMap(s);
  const out: Curve[] = [];
  for (const e of s.entities) {
    if (!keep(e.id)) continue;
    const c = curveOf(e, P);
    if (c) out.push(c);
  }
  return out;
}

/** A sketch's curves, built once per sketch object (a spline's samples are worth keeping across pointer moves). */
const built = new WeakMap<Sketch, Map<string, AnyCurve | null>>();

/** As curvesOf, with ellipses, elliptical arcs and splines. */
export function anyCurvesOf(s: Sketch, keep: (id: string) => boolean = () => true): AnyCurve[] {
  let all = built.get(s);
  if (!all) {
    const P = pointMap(s);
    all = new Map(s.entities.map((e) => [e.id, anyCurveOf(e, P)]));
    built.set(s, all);
  }
  const out: AnyCurve[] = [];
  for (const e of s.entities) {
    if (!keep(e.id)) continue;
    const c = all.get(e.id);
    if (c) out.push(c);
  }
  return out;
}

/** Whether the curve closes on itself (no ends): a circle, a whole ellipse, a closed spline. */
export const isClosed = (c: AnyCurve): boolean => (isFree(c) ? freeClosed(c) : c.kind === "circle");

export function pointAt(c: AnyCurve, t: number): Pt {
  if (isFree(c)) return freePointAt(c, t);
  if (c.kind === "line") return [c.a[0] + (c.b[0] - c.a[0]) * t, c.a[1] + (c.b[1] - c.a[1]) * t];
  const ang = c.kind === "circle" ? t : c.a0 + t;
  return [c.c[0] + c.r * Math.cos(ang), c.c[1] + c.r * Math.sin(ang)];
}

/** The parameter of the point of `c` nearest `p` (a line's is not clamped; an arc's is in [0, 2π)). */
export function paramOf(c: AnyCurve, p: Pt): number {
  if (isFree(c)) return freeParamOf(c, p);
  if (c.kind === "line") {
    const dx = c.b[0] - c.a[0], dy = c.b[1] - c.a[1];
    const L2 = dx * dx + dy * dy;
    return L2 > 0 ? ((p[0] - c.a[0]) * dx + (p[1] - c.a[1]) * dy) / L2 : 0;
  }
  const ang = Math.atan2(p[1] - c.c[1], p[0] - c.c[0]);
  return c.kind === "circle" ? wrap(ang) : wrap(ang - c.a0);
}

/** The parameter range a curve covers: [0, 1] for a line, [0, 2π) for a circle, [0, sweep] for an arc (curvesFree.ts for the rest). */
export const extent = (c: AnyCurve): number => (isFree(c) ? freeExtent(c) : c.kind === "line" ? 1 : c.kind === "circle" ? TAU : c.sweep);

/** Whether parameter `t` lies on the curve (with a tolerance in parameter units). */
function within(c: AnyCurve, t: number, tol: number): boolean {
  if (c.kind === "circle" || (c.kind === "ellipse" && c.full) || (c.kind === "spline" && c.closed)) return true;
  if (c.kind === "line" || c.kind === "spline") return t >= -tol && t <= 1 + tol;
  return t <= c.sweep + tol || t >= TAU - tol;
}

/** Where the infinite carriers of two curves meet (lines as lines, arcs as circles), before the extents are checked. */
/**
 * How far apart (mm) curves may be and still touch: tangent circles placed from
 * typed, rounded centres (4 decimals) miss by about 5e-5 mm. Below this they
 * meet at one tangent point, so Trim cuts there instead of finding no crossing
 * and taking the whole curve.
 */
export const TANGENT_TOL = 1e-4;

function carrierCrossings(A: Curve, B: Curve): Pt[] {
  if (A.kind === "line" && B.kind === "line") {
    const d1: Pt = [A.b[0] - A.a[0], A.b[1] - A.a[1]], d2: Pt = [B.b[0] - B.a[0], B.b[1] - B.a[1]];
    const den = d1[0] * d2[1] - d1[1] * d2[0];
    const n1 = Math.hypot(...d1), n2 = Math.hypot(...d2);
    if (Math.abs(den) <= 1e-12 * n1 * n2) return [];
    const w: Pt = [B.a[0] - A.a[0], B.a[1] - A.a[1]];
    const t = (w[0] * d2[1] - w[1] * d2[0]) / den;
    return [[A.a[0] + d1[0] * t, A.a[1] + d1[1] * t]];
  }
  if (A.kind === "line" || B.kind === "line") {
    const L = (A.kind === "line" ? A : B) as Extract<Curve, { kind: "line" }>;
    const R = (A.kind === "line" ? B : A) as Exclude<Curve, { kind: "line" }>;
    const d: Pt = [L.b[0] - L.a[0], L.b[1] - L.a[1]];
    const f: Pt = [L.a[0] - R.c[0], L.a[1] - R.c[1]];
    const a = d[0] * d[0] + d[1] * d[1];
    if (a < EPS * EPS) return [];
    const b = 2 * (f[0] * d[0] + f[1] * d[1]);
    const c = f[0] * f[0] + f[1] * f[1] - R.r * R.r;
    let disc = b * b - 4 * a * c;
    // A line that just touches (tangent, within TANGENT_TOL of the circle) meets once, at the foot of the perpendicular.
    const off = Math.abs(f[0] * d[1] - f[1] * d[0]) / Math.sqrt(a);
    if (disc < 0) {
      if (off - R.r <= TANGENT_TOL) disc = 0;
      else return [];
    }
    const s = Math.sqrt(disc);
    const ts = s < 1e-12 || Math.abs(off - R.r) <= TANGENT_TOL ? [-b / (2 * a)] : [(-b - s) / (2 * a), (-b + s) / (2 * a)];
    return ts.map((t) => [L.a[0] + d[0] * t, L.a[1] + d[1] * t]);
  }
  const P = A as Exclude<Curve, { kind: "line" }>, Q = B as Exclude<Curve, { kind: "line" }>;
  const dx = Q.c[0] - P.c[0], dy = Q.c[1] - P.c[1];
  const D = Math.hypot(dx, dy);
  if (D < EPS || D > P.r + Q.r + TANGENT_TOL || D < Math.abs(P.r - Q.r) - TANGENT_TOL) return [];
  // Touching from outside or inside (within TANGENT_TOL): one point, on the line of centres.
  const outside = Math.abs(D - (P.r + Q.r)) <= TANGENT_TOL, inside = Math.abs(D - Math.abs(P.r - Q.r)) <= TANGENT_TOL;
  if (outside || inside) {
    const k = outside || P.r >= Q.r ? P.r : -P.r;
    return [[P.c[0] + (dx * k) / D, P.c[1] + (dy * k) / D]];
  }
  const a = (P.r * P.r - Q.r * Q.r + D * D) / (2 * D);
  const h = Math.sqrt(Math.max(0, P.r * P.r - a * a));
  const mx = P.c[0] + (dx * a) / D, my = P.c[1] + (dy * a) / D;
  if (h < 1e-9) return [[mx, my]];
  return [
    [mx + (h * dy) / D, my - (h * dx) / D],
    [mx - (h * dy) / D, my + (h * dx) / D],
  ];
}

/**
 * Where curves A and B cross within their extents. `infinite` treats a line
 * as unbounded (the axes). Parameters are A's and B's.
 */
export function crossings(A: AnyCurve, B: AnyCurve, o: { infiniteA?: boolean; infiniteB?: boolean; tol?: number } = {}): Crossing[] {
  const tol = o.tol ?? 1e-7;
  if (isFree(A) || isFree(B)) return freeCrossings(A, B, o, tol);
  const out: Crossing[] = [];
  for (const at of carrierCrossings(A as Curve, B as Curve)) {
    const ta = paramOf(A, at), tb = paramOf(B, at);
    const okA = (A.kind === "line" && o.infiniteA) || within(A, ta, tolFor(A, tol));
    const okB = (B.kind === "line" && o.infiniteB) || within(B, tb, tolFor(B, tol));
    if (okA && okB) out.push({ at, ta: A.kind === "arc" && ta > A.sweep ? 0 : ta, tb: B.kind === "arc" && tb > B.sweep ? 0 : tb });
  }
  return out;
}

/** An arc's or elliptical arc's parameter just past its end reads as its start, as for the classic curves. */
const settle = (c: AnyCurve, t: number) => ((c.kind === "arc" || (c.kind === "ellipse" && !c.full)) && t > c.sweep ? 0 : t);

/**
 * Crossings where one curve (or both) is an ellipse or a spline: roots of
 * the other's implicit function along it (curvesFree.ts), or two splines'
 * polylines refined.
 */
function freeCrossings(A: AnyCurve, B: AnyCurve, o: { infiniteA?: boolean; infiniteB?: boolean }, tol: number): Crossing[] {
  if (A.kind === "spline" && B.kind === "spline") return splineSplineCrossings(A, B);
  // The curve walked along is a spline when there is one, else B (an ellipse); the other gives the implicit function.
  const walkA = A.kind === "spline" || (isFree(A) && !isFree(B));
  const F = (walkA ? A : B) as FreeCurve;
  const X = walkA ? B : A;
  const infiniteX = X.kind === "line" && (walkA ? o.infiniteB : o.infiniteA);
  const out: Crossing[] = [];
  for (const r of rootsAlong(F, implicitOf(X))) {
    const tx = paramOf(X, r.at);
    if (!infiniteX && !within(X, tx, tolFor(X, tol))) continue;
    const [ta, tb] = walkA ? [r.t, settle(X, tx)] : [settle(X, tx), r.t];
    out.push({ at: r.at, ta, tb });
  }
  return out;
}

/** Zero on the curve's carrier, opposite signs on its two sides. */
function implicitOf(c: AnyCurve): (p: Pt) => number {
  if (c.kind === "line") {
    const d: Pt = [c.b[0] - c.a[0], c.b[1] - c.a[1]];
    const n = Math.max(EPS, Math.hypot(...d));
    return (p) => (d[0] * (p[1] - c.a[1]) - d[1] * (p[0] - c.a[0])) / n;
  }
  if (c.kind === "ellipse") return ellipseImplicit(fullEllipse(c));
  if (c.kind === "spline") throw new Error("a spline has no implicit function");
  return (p) => Math.hypot(p[0] - c.c[0], p[1] - c.c[1]) - c.r;
}

/** A length tolerance as a parameter tolerance on `c`. */
function tolFor(c: AnyCurve, tol: number): number {
  if (c.kind === "line") return tol / Math.max(EPS, Math.hypot(c.b[0] - c.a[0], c.b[1] - c.a[1]));
  if (c.kind === "ellipse") return tol / Math.max(EPS, Math.hypot(...c.a) * Math.min(1, Math.abs(c.k)));
  // A spline's crossings are found along it, within its ends by construction.
  if (c.kind === "spline") return 0;
  return tol / c.r;
}

/** The curve's own end points (none for a circle). */
export function endsOf(c: AnyCurve): Pt[] {
  if (isFree(c)) return freeEnds(c);
  if (c.kind === "line") return [c.a, c.b];
  if (c.kind === "arc") return [pointAt(c, 0), pointAt(c, c.sweep)];
  return [];
}

/** Distance from `p` to the curve. */
export function distanceTo(c: AnyCurve, p: Pt): number {
  if (isFree(c)) return freeDistance(c, p);
  if (c.kind === "line") {
    const t = Math.max(0, Math.min(1, paramOf(c, p)));
    const q = pointAt(c, t);
    return Math.hypot(p[0] - q[0], p[1] - q[1]);
  }
  const radial = Math.abs(Math.hypot(p[0] - c.c[0], p[1] - c.c[1]) - c.r);
  if (c.kind === "circle") return radial;
  const t = paramOf(c, p);
  if (t <= c.sweep) return radial;
  return Math.min(...endsOf(c).map((q) => Math.hypot(p[0] - q[0], p[1] - q[1])));
}

/** The piece of `c` between parameters t0 and t1 (t0 < t1), sampled for drawing. */
export function piecePolyline(c: AnyCurve, t0: number, t1: number, perTurn = 96): Pt[] {
  if (isFree(c)) return freePolyline(c, t0, t1);
  if (c.kind === "line") return [pointAt(c, t0), pointAt(c, t1)];
  const n = Math.max(2, Math.ceil(((t1 - t0) / TAU) * perTurn));
  const out: Pt[] = [];
  for (let k = 0; k <= n; k++) out.push(pointAt(c, t0 + ((t1 - t0) * k) / n));
  return out;
}
