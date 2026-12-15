/**
 * 2D geometry for the manufacturing hand-off: flat outlines as exact
 * segments (lines, arcs, circles) and as polylines, rotation, areas and the
 * polygon tests nesting needs. Pure; millimetres and degrees throughout.
 */
import type { FlatSeg } from "../sheetMetal";

export type P2 = [number, number];
export type { FlatSeg };

export interface BBox { min: P2; max: P2 }

export const r3 = (v: number) => Math.round(v * 1e3) / 1e3;
export const r1 = (v: number) => Math.round(v * 10) / 10;

export function bboxOf(pts: readonly P2[]): BBox {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return { min: [x0, y0], max: [x1, y1] };
}

/** Signed area (positive counter-clockwise). */
export function signedArea(pts: readonly P2[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}
export const area = (pts: readonly P2[]) => Math.abs(signedArea(pts));

export function rotatePt(p: P2, deg: number): P2 {
  const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  return [p[0] * c - p[1] * s, p[0] * s + p[1] * c];
}
export const rotatePts = (pts: readonly P2[], deg: number): P2[] => (deg % 360 === 0 ? pts.map((p) => [p[0], p[1]] as P2) : pts.map((p) => rotatePt(p, deg)));
export const shiftPts = (pts: readonly P2[], dx: number, dy: number): P2[] => pts.map((p) => [p[0] + dx, p[1] + dy] as P2);

/** Points of an arc from `start` to `end` degrees, counter-clockwise, with chord error at most `tol` mm. */
export function arcPoints(c: P2, r: number, startDeg: number, endDeg: number, tol = 0.05): P2[] {
  let sweep = endDeg - startDeg;
  while (sweep <= 0) sweep += 360;
  const step = r > tol ? 2 * Math.acos(Math.max(0, 1 - tol / r)) : Math.PI / 2;
  const n = Math.max(2, Math.ceil((sweep * Math.PI) / 180 / Math.max(step, 0.02)));
  const out: P2[] = [];
  for (let i = 0; i <= n; i++) {
    const a = ((startDeg + (sweep * i) / n) * Math.PI) / 180;
    out.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]);
  }
  return out;
}

/** A closed loop's segments as one polygon (no repeated closing point). */
export function loopPolygon(edges: readonly FlatSeg[], tol = 0.05): P2[] {
  const pts: P2[] = [];
  const push = (p: P2) => {
    const l = pts[pts.length - 1];
    if (!l || Math.hypot(l[0] - p[0], l[1] - p[1]) > 1e-9) pts.push(p);
  };
  for (const e of edges) {
    if (e.type === "line") {
      push(e.a);
      push(e.b);
    } else if (e.type === "arc") arcPoints(e.center, e.radius, e.start_deg, e.end_deg, tol).forEach(push);
    else if (e.type === "circle") arcPoints(e.center, e.radius, 0, 360, tol).slice(0, -1).forEach(push);
    else e.points.forEach(push);
  }
  if (pts.length > 1 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 1e-6) pts.pop();
  return pts;
}

/** The segment moved: rotated about the origin by `deg`, then shifted. Arcs keep their direction (no mirroring). */
export function moveSeg(s: FlatSeg, deg: number, dx: number, dy: number): FlatSeg {
  const m = (p: P2): P2 => {
    const q = rotatePt(p, deg);
    return [q[0] + dx, q[1] + dy];
  };
  if (s.type === "line") return { type: "line", a: m(s.a), b: m(s.b) };
  if (s.type === "circle") return { type: "circle", center: m(s.center), radius: s.radius };
  if (s.type === "arc") return { type: "arc", center: m(s.center), radius: s.radius, start_deg: s.start_deg + deg, end_deg: s.end_deg + deg };
  return { type: "polyline", points: s.points.map(m) };
}

// ------------------------------------------------------------------ polygon tests (nesting)

const EPS = 1e-7;

function cross(o: P2, a: P2, b: P2) {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

/** True when the segments cross at a point inside both (touching ends and shared lines do not count). */
function properCross(a: P2, b: P2, c: P2, d: P2): boolean {
  const d1 = cross(a, b, c), d2 = cross(a, b, d), d3 = cross(c, d, a), d4 = cross(c, d, b);
  return ((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS)) && ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS));
}

function pointSegDist2(p: P2, a: P2, b: P2): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  const x = a[0] + t * dx - p[0], y = a[1] + t * dy - p[1];
  return x * x + y * y;
}

function segDist2(a: P2, b: P2, c: P2, d: P2): number {
  if (properCross(a, b, c, d)) return 0;
  return Math.min(pointSegDist2(a, c, d), pointSegDist2(b, c, d), pointSegDist2(c, a, b), pointSegDist2(d, a, b));
}

export function pointInPolygon(p: P2, poly: readonly P2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/**
 * Sample points of the polygon: the middle of the widest stretch of four horizontal scan lines, and every edge's
 * middle. Tested for being strictly inside the other polygon they catch what crossings and corners cannot: outlines
 * on top of each other, or overlapping with their edges lying along each other.
 */
export function samplePoints(poly: readonly P2[]): P2[] {
  const b = bboxOf(poly);
  const out: P2[] = [];
  for (const f of [0.2113, 0.4142, 0.6180, 0.7886]) {
    const y = b.min[1] + (b.max[1] - b.min[1]) * f;
    const xs: number[] = [];
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const p = poly[i], q = poly[j];
      if (p[1] > y !== q[1] > y) xs.push(p[0] + ((y - p[1]) * (q[0] - p[0])) / (q[1] - p[1]));
    }
    xs.sort((m, n) => m - n);
    let best = -1, at = 0;
    for (let k = 0; k + 1 < xs.length; k += 2) if (xs[k + 1] - xs[k] > best) (best = xs[k + 1] - xs[k]), (at = (xs[k] + xs[k + 1]) / 2);
    if (best > 1e-6) out.push([at, y]);
  }
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    out.push([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]);
  }
  return out;
}

function strictlyInside(p: P2, poly: readonly P2[]): boolean {
  if (!pointInPolygon(p, poly)) return false;
  for (let i = 0; i < poly.length; i++) if (pointSegDist2(p, poly[i], poly[(i + 1) % poly.length]) < 1e-10) return false;
  return true;
}

/** Whether two outlines' edges cross or come closer than `gap` (containment is not looked at). */
export function edgesClose(a: readonly P2[], b: readonly P2[], gap: number): boolean {
  const g2 = gap > EPS ? (gap - 1e-6) * (gap - 1e-6) : -1;
  for (let i = 0; i < a.length; i++) {
    const p = a[i], q = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j++) {
      const r = b[j], s = b[(j + 1) % b.length];
      if (properCross(p, q, r, s)) return true;
      if (g2 > 0 && segDist2(p, q, r, s) < g2) return true;
    }
  }
  return false;
}

/** Whether `inner` sits inside `outer` with at least `gap` between their edges. */
export function insideWithGap(inner: readonly P2[], outer: readonly P2[], gap: number): boolean {
  return inner.length > 0 && pointInPolygon(inner[0], outer) && samplePoints(inner).every((p) => pointInPolygon(p, outer)) && !edgesClose(inner, outer, gap);
}

/**
 * Whether two polygons overlap or come closer than `gap` (touching at a gap of 0 is allowed). Edges are compared
 * pairwise after the caller's bounding-box check, then containment either way.
 */
export function polygonsConflict(a: readonly P2[], b: readonly P2[], gap: number): boolean {
  const g2 = gap > EPS ? (gap - 1e-6) * (gap - 1e-6) : -1;
  for (let i = 0; i < a.length; i++) {
    const p = a[i], q = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j++) {
      const r = b[j], s = b[(j + 1) % b.length];
      if (properCross(p, q, r, s)) return true;
      if (g2 > 0 && segDist2(p, q, r, s) < g2) return true;
    }
  }
  return a.some((p) => strictlyInside(p, b)) || b.some((p) => strictlyInside(p, a)) || samplePoints(a).some((p) => strictlyInside(p, b)) || samplePoints(b).some((p) => strictlyInside(p, a));
}

/** Collinear and duplicate points removed (a mesh outline carries one per triangle edge). */
export function simplifyLoop(pts: readonly P2[], tol = 1e-4): P2[] {
  let out = pts.map((p) => [p[0], p[1]] as P2);
  let changed = true;
  while (changed && out.length > 3) {
    changed = false;
    for (let i = 0; i < out.length; i++) {
      const p = out[(i + out.length - 1) % out.length], q = out[i], r = out[(i + 1) % out.length];
      if (Math.hypot(q[0] - p[0], q[1] - p[1]) < tol || pointSegDist2(q, p, r) < tol * tol) {
        out.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return out;
}

/** A circle when the loop is one: many points, all at one distance from the centre. */
export function asCircle(pts: readonly P2[]): { center: P2; radius: number } | null {
  if (pts.length < 10) return null;
  const c: P2 = [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
  const rs = pts.map((p) => Math.hypot(p[0] - c[0], p[1] - c[1]));
  const r = rs.reduce((s, v) => s + v, 0) / rs.length;
  if (r < 1e-6) return null;
  return rs.every((v) => Math.abs(v - r) < r * 0.01 + 0.005) ? { center: c, radius: r } : null;
}
