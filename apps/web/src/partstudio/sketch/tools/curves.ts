/**
 * Sketch entities as plain curves, and where they cross: for Extend, Split
 * and Offset. Arcs keep their counter-clockwise span; angles are radians.
 */
import { pointMap, type SEntity, type Sketch } from "../sketchModel";
import { add, cross, dist, dot, len, mul, sub, unit, type P } from "./build";

export type Curve =
  | { kind: "line"; id: string; a: P; b: P }
  | { kind: "circle"; id: string; c: P; r: number; /** Arc span, counter-clockwise from a0 to a1 (a1 > a0); absent for a full circle. */ span?: [number, number] };

const TAU = Math.PI * 2;

export function curveOf(s: Sketch, e: SEntity, P = pointMap(s)): Curve | null {
  if (e.type === "line") {
    const a = P.get(e.p1), b = P.get(e.p2);
    return a && b ? { kind: "line", id: e.id, a: [a.x, a.y], b: [b.x, b.y] } : null;
  }
  if (e.type !== "circle" && e.type !== "arc") return null;
  const c = P.get(e.center);
  if (!c) return null;
  if (e.type === "circle") return { kind: "circle", id: e.id, c: [c.x, c.y], r: e.r };
  const s0 = P.get(e.start), e0 = P.get(e.end);
  if (!s0 || !e0) return null;
  const a0 = Math.atan2(s0.y - c.y, s0.x - c.x);
  let a1 = Math.atan2(e0.y - c.y, e0.x - c.x);
  while (a1 <= a0 + 1e-12) a1 += TAU;
  return { kind: "circle", id: e.id, c: [c.x, c.y], r: Math.hypot(s0.x - c.x, s0.y - c.y), span: [a0, a1] };
}

/** Whether angle `t` lies on a span (with a little slack at its ends). */
export function onSpan(span: [number, number] | undefined, t: number, slack = 1e-9): boolean {
  if (!span) return true;
  let u = t;
  while (u < span[0] - slack) u += TAU;
  while (u > span[0] + TAU - slack) u -= TAU;
  return u <= span[1] + slack;
}

/** Where the infinite line through `a` along `d` meets curve `k`: each hit with its parameter along `d` (unit length per `d`). */
export function rayHits(a: P, d: P, k: Curve): { t: number; at: P }[] {
  if (k.kind === "line") {
    const r = sub(k.b, k.a);
    const den = cross(d, r);
    if (Math.abs(den) < 1e-12) return [];
    const w = sub(k.a, a);
    const t = cross(w, r) / den;
    const u = cross(w, d) / den;
    if (u < -1e-9 || u > 1 + 1e-9) return [];
    return [{ t, at: add(a, mul(d, t)) }];
  }
  const f = sub(a, k.c);
  const A = dot(d, d), B = 2 * dot(f, d), C = dot(f, f) - k.r * k.r;
  const disc = B * B - 4 * A * C;
  if (disc < 0) return [];
  const sq = Math.sqrt(disc);
  const out: { t: number; at: P }[] = [];
  for (const t of disc < 1e-18 ? [-B / (2 * A)] : [(-B - sq) / (2 * A), (-B + sq) / (2 * A)]) {
    const at = add(a, mul(d, t));
    if (onSpan(k.span, Math.atan2(at[1] - k.c[1], at[0] - k.c[0]))) out.push({ t, at });
  }
  return out;
}

/** Where the full circle (c, r) meets curve `k`, as angles about c. */
export function circleHits(c: P, r: number, k: Curve): number[] {
  if (k.kind === "line") {
    const d = sub(k.b, k.a);
    const L = len(d);
    if (L < 1e-12) return [];
    return rayHits(k.a, d, { kind: "circle", id: "", c, r })
      .filter((h) => h.t >= -1e-9 && h.t <= 1 + 1e-9)
      .map((h) => Math.atan2(h.at[1] - c[1], h.at[0] - c[0]));
  }
  const D = dist(c, k.c);
  if (D < 1e-12 || D > r + k.r + 1e-9 || D < Math.abs(r - k.r) - 1e-9) return [];
  const a = (r * r - k.r * k.r + D * D) / (2 * D);
  const h = Math.sqrt(Math.max(0, r * r - a * a));
  const u = unit(sub(k.c, c));
  const m = add(c, mul(u, a));
  const pts: P[] = h < 1e-12 ? [m] : [add(m, mul([-u[1], u[0]], h)), sub(m, mul([-u[1], u[0]], h))];
  return pts.filter((p) => onSpan(k.span, Math.atan2(p[1] - k.c[1], p[0] - k.c[0]))).map((p) => Math.atan2(p[1] - c[1], p[0] - c[0]));
}

/** The point of curve `k` nearest to `p`, with its parameter (0..1 along a line, an angle on a circle). */
export function nearestOn(k: Curve, p: P): { at: P; t: number; d: number } {
  if (k.kind === "line") {
    const d = sub(k.b, k.a);
    const L2 = dot(d, d);
    const t = L2 > 0 ? Math.max(0, Math.min(1, dot(sub(p, k.a), d) / L2)) : 0;
    const at = add(k.a, mul(d, t));
    return { at, t, d: dist(at, p) };
  }
  let t = Math.atan2(p[1] - k.c[1], p[0] - k.c[0]);
  if (!onSpan(k.span, t) && k.span) {
    const [a0, a1] = k.span;
    const pa: P = [k.c[0] + k.r * Math.cos(a0), k.c[1] + k.r * Math.sin(a0)];
    const pb: P = [k.c[0] + k.r * Math.cos(a1), k.c[1] + k.r * Math.sin(a1)];
    t = dist(pa, p) <= dist(pb, p) ? a0 : a1;
  }
  const at: P = [k.c[0] + k.r * Math.cos(t), k.c[1] + k.r * Math.sin(t)];
  return { at, t, d: dist(at, p) };
}
