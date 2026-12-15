/**
 * Arc to circle: an arc from a point, tangent to a circle or arc where it
 * meets it (book 3D-03's R15 flanks, 3D-11's R20 neck). Without it a person
 * draws a 3-point arc, selects it with the circle and adds Tangent: about
 * nine actions an arc.
 *
 * Picks: the point (an existing one, or a spot), then the circle; then
 * either the pointer says where the arc touches the circle (its radius
 * follows), or a typed radius fixes it and the pointer only chooses among
 * the arcs that fit (inside or outside the circle, either way round).
 *
 * The arc ends on the circle, tangent there (tangency.ts form, so the solver
 * keeps full rank), and carries a radius dimension when one was typed. With
 * Trim to blend the circle is trimmed once its blends close (blend.ts).
 *
 * Pure: the caller solves and commits.
 */
import { trimBlendsAround } from "./blend";
import { isRef } from "./refs";
import { pointMap, type SEntity, type Sketch } from "./sketchModel";
import { SketchEdit } from "./tools/build";
import { tangentJoint } from "./tools/tangency";

type P = [number, number];
const sub = (a: P, b: P): P => [a[0] - b[0], a[1] - b[1]];
const len = (a: P) => Math.hypot(a[0], a[1]);
const dist = (a: P, b: P) => len(sub(a, b));
const TAU = 2 * Math.PI;
const ccw = (from: number, to: number) => (((to - from) % TAU) + TAU) % TAU;

/** One arc that fits: centre, radius, the touch point, and its ends counter-clockwise. */
export interface ArcFit {
  c: P;
  r: number;
  t: P;
  /** The arc runs counter-clockwise from `from` to `to` (each the point or the touch point). */
  from: "point" | "touch";
  /** Polyline, for the preview and for choosing the one nearest the pointer. */
  poly: P[];
}

function roundOf(s: Sketch, e: SEntity | undefined): { c: P; r: number } | null {
  if (!e) return null;
  const P0 = pointMap(s);
  const q = (id: string): P | null => {
    const p = P0.get(id);
    return p ? [p.x, p.y] : null;
  };
  if (e.type === "circle") {
    const c = q(e.center);
    return c && e.r > 0 ? { c, r: e.r } : null;
  }
  if (e.type === "arc") {
    const c = q(e.center), st = q(e.start);
    return c && st && dist(c, st) > 0 ? { c, r: dist(c, st) } : null;
  }
  return null;
}

function arcPoly(c: P, r: number, a0: number, sweep: number): P[] {
  const n = Math.max(8, Math.ceil((sweep / TAU) * 96));
  return Array.from({ length: n + 1 }, (_, k) => [c[0] + r * Math.cos(a0 + (sweep * k) / n), c[1] + r * Math.sin(a0 + (sweep * k) / n)] as P);
}

/** The arcs about centre `c` from `p` to `t`: the short way and the long way round. */
function bothWays(c: P, r: number, p: P, t: P, shortOnly: boolean): ArcFit[] {
  const ap = Math.atan2(p[1] - c[1], p[0] - c[0]), at = Math.atan2(t[1] - c[1], t[0] - c[0]);
  const pt = ccw(ap, at), tp = ccw(at, ap);
  const out: ArcFit[] = [
    { c, r, t, from: "point", poly: arcPoly(c, r, ap, pt) },
    { c, r, t, from: "touch", poly: arcPoly(c, r, at, tp) },
  ];
  if (!shortOnly) return out;
  return [pt <= tp ? out[0] : out[1]];
}

const polyDist = (q: P, poly: P[]) => {
  let best = Infinity;
  for (let i = 1; i < poly.length; i++) {
    const a = poly[i - 1], b = poly[i], d = sub(b, a), L2 = d[0] * d[0] + d[1] * d[1];
    const t = L2 > 0 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * d[0] + (q[1] - a[1]) * d[1]) / L2)) : 0;
    best = Math.min(best, dist(q, [a[0] + d[0] * t, a[1] + d[1] * t]));
  }
  return best;
};

/**
 * The arc from `p` tangent to circle (or arc) `circle`: with `radius`, of
 * that radius, the one of up to eight (outside or inside, either way round)
 * nearest `guess`; without, the short arc touching the circle where `guess`
 * projects onto it.
 */
export function arcToCircleGeometry(s: Sketch, p: P, circle: string, guess: P, radius?: number): ArcFit | { error: string } {
  const e = s.entities.find((x) => x.id === circle);
  if (!e || isRef(circle) || (e.type !== "circle" && e.type !== "arc")) return { error: "Click a circle or an arc for the arc to touch." };
  const k = roundOf(s, e);
  if (!k) return { error: "That circle has no size." };
  const dp = dist(p, k.c);
  if (Math.abs(dp - k.r) < 1e-9 * Math.max(1, k.r)) return { error: "The point lies on the circle: draw a tangent arc (J) from it instead." };
  if (radius == null) {
    const g = sub(guess, k.c), gl = len(g);
    if (gl < 1e-12) return { error: "Move the pointer to where the arc should touch the circle." };
    const u: P = [g[0] / gl, g[1] / gl];
    const t: P = [k.c[0] + u[0] * k.r, k.c[1] + u[1] * k.r];
    // The centre lies on the radius through t, as far from p as from t.
    const tp = sub(t, p);
    const den = 2 * (u[0] * tp[0] + u[1] * tp[1]);
    if (Math.abs(den) < 1e-12) return { error: "From here the arc would be a straight line: move the pointer along the circle." };
    const sgn = -(tp[0] * tp[0] + tp[1] * tp[1]) / den;
    const c: P = [t[0] + u[0] * sgn, t[1] + u[1] * sgn];
    return bothWays(c, Math.abs(sgn), p, t, true)[0];
  }
  if (!(radius > 0)) return { error: "Enter a radius greater than zero." };
  const fits: ArcFit[] = [];
  // Centres `radius` from p and r + R (outside) or |r − R| (inside) from the circle's centre.
  for (const D of [k.r + radius, Math.abs(k.r - radius)]) {
    if (D < 1e-12) continue;
    const v = sub(k.c, p), d = len(v);
    if (d < 1e-12) continue;
    const a = (radius * radius - D * D + d * d) / (2 * d);
    const h2 = radius * radius - a * a;
    if (h2 < -1e-9 * radius * radius) continue;
    const h = Math.sqrt(Math.max(0, h2));
    const m: P = [p[0] + (v[0] * a) / d, p[1] + (v[1] * a) / d];
    for (const sg of h > 0 ? [1, -1] : [1]) {
      const c: P = [m[0] - (v[1] * h * sg) / d, m[1] + (v[0] * h * sg) / d];
      const w = sub(c, k.c), wl = len(w);
      if (wl < 1e-12) continue;
      // Outside: the touch point faces the centre; inside a larger arc: on the far side of the circle.
      const out = Math.abs(wl - (k.r + radius)) < 1e-6 * Math.max(1, k.r + radius);
      const sign = out || radius < k.r ? 1 : -1;
      const t: P = [k.c[0] + (w[0] / wl) * k.r * sign, k.c[1] + (w[1] / wl) * k.r * sign];
      fits.push(...bothWays(c, radius, p, t, false));
    }
  }
  if (!fits.length) return { error: `No arc of radius ${+radius.toFixed(4)} mm from that point touches the circle. Try a larger one.` };
  return fits.reduce((x, y) => (polyDist(guess, x.poly) <= polyDist(guess, y.poly) ? x : y));
}

export type ArcToCircleResult = { ok: true; sketch: Sketch; arc: string; fit: ArcFit } | { ok: false; error: string };

/**
 * The arc from point `from` (an existing point's id, or a spot) tangent to
 * `circle`, as arcToCircleGeometry chooses it. With `trim`, the circle is
 * trimmed to its blends once they close.
 */
export function arcToCircle(s: Sketch, from: { id: string | null; at: P }, circle: string, guess: P, o: { radius?: number; trim?: boolean } = {}): ArcToCircleResult {
  const at: P = from.id ? (() => {
    const q = pointMap(s).get(from.id!);
    return q ? ([q.x, q.y] as P) : from.at;
  })() : from.at;
  const g = arcToCircleGeometry(s, at, circle, guess, o.radius);
  if ("error" in g) return { ok: false, error: g.error };
  const ed = new SketchEdit(s);
  const pid = from.id && s.points.some((q) => q.id === from.id) ? from.id : ed.point(at);
  const tid = ed.point(g.t);
  const cid = ed.point(g.c);
  const arc = g.from === "point" ? ed.arc(cid, pid, tid) : ed.arc(cid, tid, pid);
  ed.add({ type: "point_on_circle", p: tid, circle });
  tangentJoint(ed, arc, circle, tid);
  if (o.radius != null) ed.add({ type: "radius", circle: arc, r: o.radius });
  let out = ed.done();
  if (o.trim) out = trimBlendsAround(out, [circle]);
  return { ok: true, sketch: out, arc, fit: g };
}
