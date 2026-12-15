/**
 * Ellipses, elliptical arcs and splines as plain curves: the counterpart of
 * curves.ts's lines, circles and arcs, for Trim, Extend, Offset and the
 * intersection snaps. The geometry is spline.ts's (a port of gc-sketch's
 * curve.rs), so a cut lands where the solver and the kernel put the curve.
 *
 * Parameters:
 * - an ellipse by its eccentric angle counted counter-clockwise from `t0`:
 *   a whole ellipse has t0 = 0 and runs 0 to 2π; an elliptical arc runs from
 *   its start, 0 to its sweep;
 * - a spline by its curve parameter, 0 to 1. A closed spline (its first and
 *   last points are one point) has no ends, like a circle: a parameter past 1
 *   goes on round its seam (v − 1).
 *
 * Their crossings have no closed form: the curve is sampled, a sign change
 * of the other curve's implicit function (or a crossing of two polylines,
 * for two splines) brackets each one, and it is refined to machine
 * precision. Tangent touches with no sign change are not found.
 */
import type { SEntity } from "./sketchModel";
import { ellipseDeriv, ellipseParam, ellipsePoint, ellipseSpan, splineBreaks, splineCurve, splineDerivs, splinePoint, type BSpline } from "./spline";

export type Pt = [number, number];

export interface EllipseCurve {
  kind: "ellipse";
  id: string;
  c: Pt;
  /** Centre to the end of the major axis. */
  a: Pt;
  /** Minor ÷ major radius. */
  k: number;
  t0: number;
  sweep: number;
  full: boolean;
}

export interface SplineCurveK {
  kind: "spline";
  id: string;
  bs: BSpline;
  closed: boolean;
  /** Samples for crossings: parameters and the points there. */
  us: number[];
  ps: Pt[];
}

export type FreeCurve = EllipseCurve | SplineCurveK;

const TAU = Math.PI * 2;
const EPS = 1e-9;
/** Samples per turn of an ellipse, and per knot span of a spline, when looking for crossings. */
const ELLIPSE_SAMPLES = 128;
const SPAN_SAMPLES = 16;

const wrap = (t: number) => ((t % TAU) + TAU) % TAU;
const hyp = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function freeCurveOf(e: SEntity, P: Map<string, { x: number; y: number }>): FreeCurve | null {
  if (e.type === "ellipse" || e.type === "elliptical_arc") {
    const c = P.get(e.center), m = P.get(e.major);
    if (!c || !m) return null;
    const cc: Pt = [c.x, c.y], a: Pt = [m.x - c.x, m.y - c.y];
    if (!(Math.hypot(...a) > EPS) || !(Math.abs(e.ratio) > EPS)) return null;
    if (e.type === "ellipse") return { kind: "ellipse", id: e.id, c: cc, a, k: e.ratio, t0: 0, sweep: TAU, full: true };
    const s = P.get(e.start), t = P.get(e.end);
    if (!s || !t) return null;
    const [t0, t1] = ellipseSpan(cc, a, e.ratio, [s.x, s.y], [t.x, t.y]);
    return { kind: "ellipse", id: e.id, c: cc, a, k: e.ratio, t0, sweep: t1 - t0, full: false };
  }
  if (e.type === "spline") {
    const pts: Pt[] = [];
    for (const id of e.points) {
      const p = P.get(id);
      if (!p) return null;
      pts.push([p.x, p.y]);
    }
    const bs = splineCurve(pts, e.degree ?? 3, e.interpolate ?? false);
    if (!bs) return null;
    const closed = e.points.length > 2 && e.points[0] === e.points[e.points.length - 1];
    return { kind: "spline", id: e.id, bs, closed, ...sampleSpline(bs) };
  }
  return null;
}

/** The whole ellipse an elliptical arc lies on, its parameter still counted from the arc's start. */
export const fullEllipse = (c: EllipseCurve): EllipseCurve => ({ ...c, sweep: TAU, full: true });

function sampleSpline(bs: BSpline): { us: number[]; ps: Pt[] } {
  const br = splineBreaks(bs);
  const us: number[] = [];
  for (let i = 1; i < br.length; i++) for (let k = 0; k < SPAN_SAMPLES; k++) us.push(br[i - 1] + ((br[i] - br[i - 1]) * k) / SPAN_SAMPLES);
  us.push(br[br.length - 1] ?? 1);
  return { us, ps: us.map((u) => splinePoint(bs, u)) };
}

/** A closed spline's parameter brought into [0, 1]. */
const splineU = (c: SplineCurveK, v: number) => (c.closed ? (v > 1 ? v - 1 : v < 0 ? v + 1 : v) : v);

export function freePointAt(c: FreeCurve, t: number): Pt {
  return c.kind === "ellipse" ? ellipsePoint(c.c, c.a, c.k, c.t0 + t) : splinePoint(c.bs, splineU(c, t));
}

/** The derivative along the parameter (the direction of travel). */
export function freeDeriv(c: FreeCurve, t: number): Pt {
  return c.kind === "ellipse" ? ellipseDeriv(c.a, c.k, c.t0 + t) : splineDerivs(c.bs, splineU(c, t), 1)[1];
}

/** The parameter range: [0, sweep] for an ellipse (2π whole), [0, 1] for a spline. */
export const freeExtent = (c: FreeCurve): number => (c.kind === "ellipse" ? c.sweep : 1);

export const freeClosed = (c: FreeCurve): boolean => (c.kind === "ellipse" ? c.full : c.closed);

export function freeEnds(c: FreeCurve): Pt[] {
  return freeClosed(c) ? [] : [freePointAt(c, 0), freePointAt(c, freeExtent(c))];
}

/**
 * The parameter of the point of `c` nearest `p`. An ellipse's is in
 * [0, 2π) (past the sweep of an arc, as curves.ts's arcs); a spline's is in
 * [0, 1].
 */
export function freeParamOf(c: FreeCurve, p: Pt): number {
  if (c.kind === "spline") return closestNear(c.bs, p, null);
  // The eccentric angle is exact on the ellipse; off it, Newton on the squared distance from there.
  let t = ellipseParam(c.c, c.a, c.k, p);
  for (let it = 0; it < 16; it++) {
    const q = ellipsePoint(c.c, c.a, c.k, t);
    const d1 = ellipseDeriv(c.a, c.k, t);
    const r: Pt = [q[0] - p[0], q[1] - p[1]];
    const f = r[0] * d1[0] + r[1] * d1[1];
    // P'' = c − P on an ellipse.
    const df = d1[0] * d1[0] + d1[1] * d1[1] - (r[0] * (q[0] - c.c[0]) + r[1] * (q[1] - c.c[1]));
    if (!(Math.abs(df) > 1e-300)) break;
    const step = f / df;
    t -= Math.max(-0.5, Math.min(0.5, step));
    if (Math.abs(step) < 1e-15) break;
  }
  return wrap(t - c.t0);
}

/** Distance from `p` to the curve (within its ends). */
export function freeDistance(c: FreeCurve, p: Pt): number {
  const t = freeParamOf(c, p);
  if (c.kind === "ellipse" && !c.full && t > c.sweep) return Math.min(...freeEnds(c).map((q) => hyp(q, p)));
  return hyp(freePointAt(c, t), p);
}

/**
 * A cheap test before freeDistance: false when `p` is surely further than
 * `d` from a spline (its sample polyline is further than the polyline can
 * stray from the curve). Always true for an ellipse, whose distance is cheap.
 */
export function mayBeNear(c: FreeCurve, p: Pt, d: number): boolean {
  if (c.kind === "ellipse") return true;
  const ps = c.ps;
  let best = Infinity, seg = 0;
  for (let i = 1; i < ps.length; i++) {
    const a = ps[i - 1], b = ps[i];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const L2 = dx * dx + dy * dy;
    seg = Math.max(seg, L2);
    const t = L2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2)) : 0;
    best = Math.min(best, Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t));
  }
  // A chord strays from its arc by at most a quarter of its length for any bend under a half turn.
  return best <= d + 0.25 * Math.sqrt(seg);
}

/** The piece from t0 to t1 (t0 < t1), sampled for drawing. */
export function freePolyline(c: FreeCurve, t0: number, t1: number): Pt[] {
  const n = c.kind === "ellipse" ? Math.max(4, Math.ceil(((t1 - t0) / TAU) * 96)) : Math.max(4, Math.ceil((t1 - t0) * (splineBreaks(c.bs).length - 1) * SPAN_SAMPLES));
  const out: Pt[] = [];
  for (let k = 0; k <= n; k++) out.push(freePointAt(c, t0 + ((t1 - t0) * k) / n));
  return out;
}

/** Samples of `c` over [lo, hi] (its extent by default): parameters and points. */
function samples(c: FreeCurve, lo = 0, hi = freeExtent(c)): { ts: number[]; ps: Pt[] } {
  if (c.kind === "spline" && lo === 0 && hi === 1) return { ts: c.us, ps: c.ps };
  const per = c.kind === "ellipse" ? (ELLIPSE_SAMPLES / TAU) * (hi - lo) : (splineBreaks(c.bs).length - 1) * SPAN_SAMPLES * (hi - lo);
  const n = Math.max(8, Math.ceil(per));
  const ts: number[] = [];
  const ps: Pt[] = [];
  for (let k = 0; k <= n; k++) {
    const t = lo + ((hi - lo) * k) / n;
    ts.push(t);
    ps.push(freePointAt(c, t));
  }
  return { ts, ps };
}

/**
 * Where `g` (an implicit function of the plane: zero on some other curve,
 * opposite signs on its two sides) changes sign along `c`: parameters on
 * `c` and the points there.
 */
export function rootsAlong(c: FreeCurve, g: (p: Pt) => number): { t: number; at: Pt }[] {
  const { ts, ps } = samples(c);
  const out: { t: number; at: Pt }[] = [];
  const push = (t: number) => {
    if (out.length && Math.abs(out[out.length - 1].t - t) < 1e-12) return;
    out.push({ t, at: freePointAt(c, t) });
  };
  let ga = g(ps[0]);
  if (ga === 0) push(ts[0]);
  for (let i = 1; i < ts.length; i++) {
    const gb = g(ps[i]);
    if (gb === 0) push(ts[i]);
    else if (ga !== 0 && ga * gb < 0) push(refine(c, g, ts[i - 1], ts[i], ga, gb));
    ga = gb;
  }
  // A closed curve's last sample is its first.
  if (freeClosed(c) && out.length > 1 && Math.abs(out[out.length - 1].t - freeExtent(c)) < 1e-12 && Math.abs(out[0].t) < 1e-12) out.pop();
  return out;
}

/** Regula falsi (Illinois) for g(c(t)) = 0 on a bracket. */
function refine(c: FreeCurve, g: (p: Pt) => number, a: number, b: number, ga: number, gb: number): number {
  let side = 0;
  for (let it = 0; it < 80; it++) {
    const t = (a * gb - b * ga) / (gb - ga);
    const gt = g(freePointAt(c, t));
    if (gt === 0 || Math.abs(b - a) < 1e-15 * Math.max(1, Math.abs(a))) return t;
    if (gt * gb < 0) {
      a = b;
      ga = gb;
      b = t;
      gb = gt;
      side = 0;
    } else {
      b = t;
      gb = gt;
      if (side === -1) ga /= 2;
      side = -1;
    }
  }
  return (a * gb - b * ga) / (gb - ga);
}

/** An ellipse's implicit function: signed distance-like, negative inside (gc-sketch's `on`). */
export function ellipseImplicit(c: EllipseCurve): (p: Pt) => number {
  const r = Math.hypot(...c.a);
  const k = Math.max(Math.abs(c.k), 1e-300);
  return (p) => {
    const d: Pt = [p[0] - c.c[0], p[1] - c.c[1]];
    const u = (d[0] * c.a[0] + d[1] * c.a[1]) / r;
    const w = (c.a[0] * d[1] - c.a[1] * d[0]) / r;
    return Math.hypot(u, w / k) - r;
  };
}

/** Where two splines cross: their polylines cross, then Newton on both parameters. */
export function splineSplineCrossings(A: SplineCurveK, B: SplineCurveK): { at: Pt; ta: number; tb: number }[] {
  const out: { at: Pt; ta: number; tb: number }[] = [];
  const pa = A.ps, pb = B.ps;
  // Runs of samples whose boxes overlap first, then their segments.
  const ra = runs(pa), rb = runs(pb);
  for (const x of ra)
    for (const y of rb) {
      if (x.box[2] < y.box[0] || y.box[2] < x.box[0] || x.box[3] < y.box[1] || y.box[3] < x.box[1]) continue;
      segmentCrossings(A, B, x.from, x.to, y.from, y.to, out);
    }
  return out;
}

const RUN = 8;
/** Consecutive samples in runs of RUN segments, with their bounding boxes [x0, y0, x1, y1]. */
function runs(ps: readonly Pt[]): { from: number; to: number; box: [number, number, number, number] }[] {
  const out: { from: number; to: number; box: [number, number, number, number] }[] = [];
  for (let i = 1; i < ps.length; i += RUN) {
    const to = Math.min(ps.length - 1, i + RUN - 1);
    const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (let k = i - 1; k <= to; k++) {
      box[0] = Math.min(box[0], ps[k][0]);
      box[1] = Math.min(box[1], ps[k][1]);
      box[2] = Math.max(box[2], ps[k][0]);
      box[3] = Math.max(box[3], ps[k][1]);
    }
    out.push({ from: i, to, box });
  }
  return out;
}

/** Crossings of A's segments ending at samples ia0..ia1 with B's ib0..ib1. */
function segmentCrossings(A: SplineCurveK, B: SplineCurveK, ia0: number, ia1: number, ib0: number, ib1: number, out: { at: Pt; ta: number; tb: number }[]) {
  const pa = A.ps, pb = B.ps;
  for (let i = ia0; i <= ia1; i++) {
    const a0 = pa[i - 1], a1 = pa[i];
    const ax0 = Math.min(a0[0], a1[0]), ax1 = Math.max(a0[0], a1[0]), ay0 = Math.min(a0[1], a1[1]), ay1 = Math.max(a0[1], a1[1]);
    for (let j = ib0; j <= ib1; j++) {
      const b0 = pb[j - 1], b1 = pb[j];
      if (Math.max(b0[0], b1[0]) < ax0 || Math.min(b0[0], b1[0]) > ax1 || Math.max(b0[1], b1[1]) < ay0 || Math.min(b0[1], b1[1]) > ay1) continue;
      const d1: Pt = [a1[0] - a0[0], a1[1] - a0[1]], d2: Pt = [b1[0] - b0[0], b1[1] - b0[1]];
      const den = d1[0] * d2[1] - d1[1] * d2[0];
      if (Math.abs(den) < 1e-300) continue;
      const w: Pt = [b0[0] - a0[0], b0[1] - a0[1]];
      const s = (w[0] * d2[1] - w[1] * d2[0]) / den;
      const t = (w[0] * d1[1] - w[1] * d1[0]) / den;
      // Half-open, so a crossing at a shared sample counts once.
      if (s < 0 || s >= 1 || t < 0 || t >= 1) continue;
      const hit = newton2(A, B, A.us[i - 1] + (A.us[i] - A.us[i - 1]) * s, B.us[j - 1] + (B.us[j] - B.us[j - 1]) * t);
      if (hit && !out.some((o) => hyp(o.at, hit.at) < 1e-9)) out.push(hit);
    }
  }
}

function newton2(A: SplineCurveK, B: SplineCurveK, ta: number, tb: number): { at: Pt; ta: number; tb: number } | null {
  for (let it = 0; it < 30; it++) {
    const [pa, da] = splineDerivs(A.bs, ta, 1), [pb, db] = splineDerivs(B.bs, tb, 1);
    const f: Pt = [pa[0] - pb[0], pa[1] - pb[1]];
    if (Math.hypot(...f) < 1e-13 * Math.max(1, Math.abs(pa[0]), Math.abs(pa[1]))) break;
    // [da, −db] · [Δa, Δb] = −f
    const det = da[0] * -db[1] - -db[0] * da[1];
    if (Math.abs(det) < 1e-300) break;
    const xa = (-f[0] * -db[1] - -db[0] * -f[1]) / det;
    const xb = (da[0] * -f[1] - -f[0] * da[1]) / det;
    ta = Math.max(0, Math.min(1, ta + xa));
    tb = Math.max(0, Math.min(1, tb + xb));
    if (Math.abs(xa) + Math.abs(xb) < 1e-15) break;
  }
  const pa = splinePoint(A.bs, ta), pb = splinePoint(B.bs, tb);
  return hyp(pa, pb) < 1e-7 * Math.max(1, Math.abs(pa[0]), Math.abs(pa[1])) ? { at: pa, ta, tb } : null;
}

/** The parameter on `bs` nearest `q`, by Newton from `u0` (or from the nearest sample when null). */
export function closestNear(bs: BSpline, q: Pt, u0: number | null): number {
  let u = u0 ?? 0;
  if (u0 == null) {
    const br = splineBreaks(bs);
    let best = Infinity;
    for (let i = 1; i < br.length; i++)
      for (let k = 0; k <= 8; k++) {
        const t = br[i - 1] + ((br[i] - br[i - 1]) * k) / 8;
        const p = splinePoint(bs, t);
        const d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2;
        if (d < best) [best, u] = [d, t];
      }
  }
  for (let it = 0; it < 20; it++) {
    const [p, d1, d2] = splineDerivs(bs, u, 2);
    const r: Pt = [p[0] - q[0], p[1] - q[1]];
    const f = r[0] * d1[0] + r[1] * d1[1];
    const df = d1[0] * d1[0] + d1[1] * d1[1] + r[0] * d2[0] + r[1] * d2[1];
    if (!(Math.abs(df) > 1e-300)) break;
    const step = f / df;
    u = Math.min(1, Math.max(0, u - step));
    if (Math.abs(step) < 1e-14) break;
  }
  return u;
}

// ---------------------------------------------------------------- re-fitting a piece

/** One point a re-fitted spline passes through: an existing sketch point (`id`) or a new one. */
export interface FitPoint {
  /** Parameter on the source curve (a closed spline's may pass 1). */
  v: number;
  at: Pt;
  id?: string;
}

/** Centripetal parameters, as splineCurve gives the points it interpolates. */
function centripetal(pts: readonly Pt[]): number[] {
  const d = pts.slice(1).map((q, i) => Math.sqrt(hyp(q, pts[i])));
  const total = d.reduce((a, b) => a + b, 0) || 1;
  const out = [0];
  for (const x of d) out.push(out[out.length - 1] + x / total);
  out[out.length - 1] = 1;
  return out;
}

/**
 * Points a fit-point spline (degree `degree`) needs to follow `src` from
 * parameter v0 to v1 within `tol`: the ends, the `keep` points that lie
 * strictly inside (kept by id), and samples of `src` between them, evenly
 * spread in parameter and doubled until the new curve strays no further than
 * `tol` (or `cap` points). Even spacing matters: global interpolation through
 * points bunched in one place and sparse in another wiggles. Used for a
 * spline's trimmed pieces and for offsets.
 */
export function fitPiece(src: (v: number) => Pt, v0: number, v1: number, keep: readonly FitPoint[], o: { degree: number; tol: number; start?: number; cap?: number }): FitPoint[] {
  const cap = o.cap ?? 64;
  const span = v1 - v0;
  const inside = keep.filter((k) => k.v > v0 + span * 1e-6 && k.v < v1 - span * 1e-6).sort((a, b) => a.v - b.v);
  const anchors: FitPoint[] = [{ v: v0, at: src(v0) }, ...inside, { v: v1, at: src(v1) }];
  const spread = (n: number): FitPoint[] => {
    const out: FitPoint[] = [anchors[0]];
    for (let i = 1; i < anchors.length; i++) {
      const a = anchors[i - 1], b = anchors[i];
      const m = Math.max(1, Math.round(((b.v - a.v) / span) * n));
      for (let k = 1; k < m; k++) {
        const v = a.v + ((b.v - a.v) * k) / m;
        out.push({ v, at: src(v) });
      }
      out.push(b);
    }
    return out;
  };
  let n = Math.max(1, (o.start ?? 0) + 1);
  let seq = spread(n);
  for (;;) {
    if (within(seq)) return seq;
    const next = spread(n * 2);
    if (next.length > cap) return seq;
    [n, seq] = [n * 2, next];
  }

  function within(seq: FitPoint[]): boolean {
    const fit = splineCurve(seq.map((s) => s.at), o.degree, true);
    if (!fit) return true;
    const us = centripetal(seq.map((s) => s.at));
    for (let i = 1; i < seq.length; i++)
      for (const f of [0.25, 0.5, 0.75]) {
        const q = src(seq[i - 1].v + (seq[i].v - seq[i - 1].v) * f);
        const u = closestNear(fit, q, us[i - 1] + (us[i] - us[i - 1]) * f);
        if (hyp(splinePoint(fit, u), q) > o.tol) return false;
      }
    return true;
  }
}

/** The point `delta` along the curve's left normal (of travel) at `t`. */
export function offsetPoint(c: FreeCurve, t: number, delta: number): Pt {
  const p = freePointAt(c, t);
  const d = freeDeriv(c, t);
  const n = Math.hypot(...d) || 1;
  return [p[0] - (d[1] / n) * delta, p[1] + (d[0] / n) * delta];
}

/**
 * Whether an offset of `delta` (to the left of travel) would fold over
 * itself: somewhere the curve bends towards that side tighter than |delta|.
 */
export function offsetFolds(c: FreeCurve, delta: number): boolean {
  const n = c.kind === "ellipse" ? 256 : Math.max(64, (splineBreaks(c.bs).length - 1) * 32);
  const ext = freeExtent(c);
  for (let i = 0; i <= n; i++) {
    const t = (ext * i) / n;
    const [d1, d2] = c.kind === "ellipse" ? [ellipseDeriv(c.a, c.k, c.t0 + t), ellipseDeriv2(c, t)] : splineDerivs(c.bs, splineU(c, t), 2).slice(1);
    const sp = Math.hypot(...d1);
    if (sp < 1e-12) continue;
    // Signed curvature: positive bending left.
    const kappa = (d1[0] * d2[1] - d1[1] * d2[0]) / (sp * sp * sp);
    if (kappa * delta > 0 && Math.abs(kappa * delta) >= 1 - 1e-9) return true;
  }
  return false;
}

function ellipseDeriv2(c: EllipseCurve, t: number): Pt {
  const p = ellipsePoint(c.c, c.a, c.k, c.t0 + t);
  return [c.c[0] - p[0], c.c[1] - p[1]];
}
