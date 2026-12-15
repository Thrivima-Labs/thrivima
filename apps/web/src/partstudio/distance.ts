/**
 * Minimum, maximum and centre-to-centre distance between any two picks (a
 * vertex, an edge, a face, a part, an origin or feature plane), each with
 * the two points it runs between, so the view can draw it and the panel can
 * split it into ΔX, ΔY and ΔZ.
 *
 * Everything works on the geometry already in the browser: the display
 * triangles of faces and parts, edge polylines, vertex points, plane frames.
 * Triangles of a flat face are the face, so flat-to-flat results are exact.
 * Round faces and circular edges are tessellated, so a closest pair found on
 * the triangles is then moved onto the true cylinder or circle (from the
 * kernel's face records) and re-converged by alternating closest-point
 * queries: the result is a pair of points on the real surfaces, not chords.
 *
 * Planes are infinite: to a plane, the minimum is along its normal (0 when
 * the other pick crosses it) and the maximum is the farthest point of the
 * other pick from it, also along the normal.
 *
 * The minimum is found with a bounding-volume hierarchy over the primitives
 * of each pick (pairs of boxes nearest first, pruned by the best so far), so
 * whole parts of tens of thousands of triangles measure in milliseconds.
 */
import { vertexPoint } from "../viewport/vertices";
import type { FaceInfo, RegenBody } from "./regen";
import type { Frame } from "./sketch/sketchModel";

export type V = [number, number, number];

/** One distance and the two points it runs between (`a` on the first pick, `b` on the second). */
export interface Span {
  d: number;
  a: V;
  b: V;
}

export interface PairMeasure {
  /** Closest points. */
  min: Span;
  /** Farthest points; for a plane, the farthest point of the other pick from it along the normal. Null for two planes. */
  max: Span | null;
  /** Between the picks' centres (a vertex, an edge's midpoint or circle centre, a face's centroid or axis, a part's centre of mass, a plane's origin). */
  center: Span | null;
  /** Angle between the picks' directions (normals, axes, straight edges), degrees 0..90, when both have one. */
  angle: number | null;
  /** True when a plane is involved: min and max are measured along its normal. */
  normal: boolean;
}

/** Plane frames by ref ("plane:top", "feature:<id>", a face's sketch frame). */
export type PlaneFrames = Readonly<Record<string, Frame>> | undefined | null;

// ------------------------------------------------------------------ vectors

const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V, b: V): V => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: V, s: number): V => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V) => Math.hypot(a[0], a[1], a[2]);
const dist2 = (a: V, b: V) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
function unit(a: V): V | null {
  const l = len(a);
  return l < 1e-12 ? null : [a[0] / l, a[1] / l, a[2] / l];
}

function xf(m: Float32Array | undefined, x: number, y: number, z: number): V {
  if (!m || m.length < 16) return [x, y, z];
  return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
}
function xfDir(m: Float32Array | undefined, v: V): V | null {
  if (!m || m.length < 16) return unit(v);
  return unit([m[0] * v[0] + m[4] * v[1] + m[8] * v[2], m[1] * v[0] + m[5] * v[1] + m[9] * v[2], m[2] * v[0] + m[6] * v[1] + m[10] * v[2]]);
}

// ------------------------------------------------------------------ picks as geometry

/** A true surface or curve a closest point can be moved onto. */
type Exact =
  | { type: "cylinder"; o: V; d: V; r: number }
  | { type: "sphere"; c: V; r: number }
  | { type: "circle"; c: V; n: V; r: number };

/**
 * One pick as primitives in world space: `prims` holds simplices of 1 to 3
 * points (stride 9, unused slots repeat the last point; `arity` 1..3), and
 * `points` every distinct point (the maximum is attained at one of them).
 */
export interface Pick {
  kind: "vertex" | "edge" | "face" | "body" | "plane";
  prims: Float64Array;
  arity: Uint8Array;
  points: Float64Array;
  /** Infinite plane (origin, unit normal). */
  plane?: { o: V; n: V };
  exact?: Exact;
  center: V | null;
  /** Direction for angles: a flat face's or plane's normal, an axis, a straight edge. */
  dir?: { v: V; kind: "normal" | "line" };
  bvh?: Bvh;
}

const STRIDE = 9;

function primsOf(simplices: V[][]): { prims: Float64Array; arity: Uint8Array } {
  const prims = new Float64Array(simplices.length * STRIDE);
  const arity = new Uint8Array(simplices.length);
  simplices.forEach((s, i) => {
    arity[i] = s.length;
    for (let k = 0; k < 3; k++) {
      const p = s[Math.min(k, s.length - 1)];
      prims[i * STRIDE + k * 3] = p[0];
      prims[i * STRIDE + k * 3 + 1] = p[1];
      prims[i * STRIDE + k * 3 + 2] = p[2];
    }
  });
  return { prims, arity };
}

/** Distinct points (to 1e-7 mm) of a primitive set. */
function pointsOf(prims: Float64Array, arity: Uint8Array): Float64Array {
  const seen = new Set<string>();
  const out: number[] = [];
  for (let i = 0; i < arity.length; i++) {
    for (let k = 0; k < arity[i]; k++) {
      const o = i * STRIDE + k * 3;
      const key = `${Math.round(prims[o] * 1e7)},${Math.round(prims[o + 1] * 1e7)},${Math.round(prims[o + 2] * 1e7)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(prims[o], prims[o + 1], prims[o + 2]);
    }
  }
  return Float64Array.from(out);
}

/** World triangles of index range [start, start + count) of a body. */
function trianglesOf(b: RegenBody, start: number, count: number): V[][] {
  const p = b.positions;
  const ix = b.indices;
  const out: V[][] = [];
  const end = Math.min(ix.length, start + count);
  for (let i = start; i + 2 < end; i += 3) {
    const t: V[] = [];
    for (let k = 0; k < 3; k++) {
      const v = ix[i + k] * 3;
      t.push(xf(b.matrix, p[v], p[v + 1], p[v + 2]));
    }
    // Slivers of zero area add nothing a neighbour does not.
    if (len(cross(sub(t[1], t[0]), sub(t[2], t[0]))) > 1e-14) out.push(t);
  }
  return out;
}

function areaCentroid(tris: V[][]): V | null {
  let a = 0;
  const c: V = [0, 0, 0];
  for (const t of tris) {
    const w = len(cross(sub(t[1], t[0]), sub(t[2], t[0]))) / 2;
    a += w;
    for (let k = 0; k < 3; k++) c[k] += (w * (t[0][k] + t[1][k] + t[2][k])) / 3;
  }
  return a > 0 ? scale(c, 1 / a) : null;
}

/** A closed polyline that is a circle: centre, unit normal and radius. */
function circleFit(pts: V[]): { c: V; n: V; r: number } | null {
  if (pts.length < 12) return null;
  let chain = 0;
  for (let i = 1; i < pts.length; i++) chain += Math.sqrt(dist2(pts[i - 1], pts[i]));
  const gap = Math.sqrt(dist2(pts[0], pts[pts.length - 1]));
  if (!(gap <= (chain / (pts.length - 1)) * 1.5 && gap < chain * 0.25)) return null;
  const loop = gap < 1e-4 ? pts.slice(0, -1) : pts;
  const c: V = [0, 0, 0];
  for (const p of loop) for (let k = 0; k < 3; k++) c[k] += p[k] / loop.length;
  const radii = loop.map((p) => Math.sqrt(dist2(p, c)));
  const r = radii.reduce((s, x) => s + x, 0) / radii.length;
  if (r < 1e-6 || Math.max(...radii.map((x) => Math.abs(x - r))) / r > 0.03) return null;
  // Normal: the largest cross product of radius vectors a quarter turn apart.
  const q = Math.max(1, Math.floor(loop.length / 4));
  let n: V = [0, 0, 0];
  for (let i = 0; i < loop.length; i++) {
    const w = cross(sub(loop[i], c), sub(loop[(i + q) % loop.length], c));
    n = add(n, w);
  }
  const u = unit(n);
  return u ? { c, n: u, r } : null;
}

/** Whether a polyline is straight (its points within a hair of its chord); its unit direction if so. */
function straightDir(pts: V[]): V | null {
  if (pts.length < 2) return null;
  const chord = sub(pts[pts.length - 1], pts[0]);
  const l = len(chord);
  const u = unit(chord);
  if (!u) return null;
  let bow = 0;
  for (const p of pts) {
    const w = sub(p, pts[0]);
    bow = Math.max(bow, len(sub(w, scale(u, dot(w, u)))));
  }
  return bow <= Math.max(0.05, l * 0.002) ? u : null;
}

function exactOfFace(b: RegenBody, f: FaceInfo): Exact | undefined {
  const t = f.type.toLowerCase();
  const r = f.radius ?? 0;
  if (!(r > 0)) return undefined;
  if (t.startsWith("cyl") && f.axis?.origin && f.axis.dir) {
    const d = xfDir(b.matrix, f.axis.dir);
    return d ? { type: "cylinder", o: xf(b.matrix, ...f.axis.origin), d, r } : undefined;
  }
  if (t.startsWith("sph") && f.origin) return { type: "sphere", c: xf(b.matrix, ...f.origin), r };
  return undefined;
}

function makePick(kind: Pick["kind"], simplices: V[][], extra: Partial<Pick>): Pick | null {
  if (!simplices.length && kind !== "plane") return null;
  const { prims, arity } = primsOf(simplices);
  return { kind, prims, arity, points: pointsOf(prims, arity), center: null, ...extra };
}

/** Body geometry is reused across picks of the same body and rebuilds (bodies are kept by reference). */
const bodyPicks = new WeakMap<RegenBody, Pick | null>();

/** The pick a ref names, or null when the model does not have it (a stale ref, a sketch entity). */
export function pickOf(bodies: readonly RegenBody[], planes: PlaneFrames, ref: string): Pick | null {
  const frame = planes?.[ref];
  if (frame && (ref.startsWith("plane:") || ref.startsWith("feature:"))) {
    const n = unit(frame.n);
    if (!n) return null;
    return { kind: "plane", prims: new Float64Array(0), arity: new Uint8Array(0), points: new Float64Array(0), plane: { o: frame.origin, n }, center: frame.origin, dir: { v: n, kind: "normal" } };
  }
  if (ref.startsWith("body:") || !ref.includes(":")) {
    const b = bodies.find((x) => x.id === (ref.startsWith("body:") ? ref.slice(5) : ref));
    if (!b) return null;
    if (bodyPicks.has(b)) return bodyPicks.get(b) ?? null;
    const com = b.mass?.com;
    const tris = trianglesOf(b, 0, b.indices.length);
    const p = makePick("body", tris, { center: com ? xf(b.matrix, com[0], com[1], com[2]) : areaCentroid(tris) });
    bodyPicks.set(b, p);
    return p;
  }
  for (const b of bodies) {
    if (ref.startsWith("vertex:")) {
      const v = vertexPoint(b.edges, ref);
      if (!v) continue;
      const at = xf(b.matrix, v[0], v[1], v[2]);
      return makePick("vertex", [[at]], { center: at });
    }
    if (ref.startsWith("edge:")) {
      const e = b.edges?.find((x) => x.ref === ref);
      if (!e) continue;
      const pts: V[] = [];
      for (let i = 0; i + 2 < e.points.length; i += 3) pts.push(xf(b.matrix, e.points[i], e.points[i + 1], e.points[i + 2]));
      if (pts.length === 1) return makePick("edge", [[pts[0]]], { center: pts[0] });
      const segs: V[][] = [];
      for (let i = 1; i < pts.length; i++) if (dist2(pts[i - 1], pts[i]) > 1e-20) segs.push([pts[i - 1], pts[i]]);
      const circle = circleFit(pts);
      const line = circle ? null : straightDir(pts);
      return makePick("edge", segs, {
        center: circle?.c ?? arcMidpoint(pts),
        exact: circle ? { type: "circle", c: circle.c, n: circle.n, r: circle.r } : undefined,
        dir: line ? { v: line, kind: "line" } : circle ? { v: circle.n, kind: "normal" } : undefined,
      });
    }
    if (ref.startsWith("face:")) {
      const info = b.faceInfo.find((x) => x.ref === ref);
      const range = b.faces?.find((x) => x.ref === ref) ?? info;
      if (!range) continue;
      const tris = trianglesOf(b, range.start, range.count);
      const exact = info ? exactOfFace(b, info) : undefined;
      const flat = info?.type.toLowerCase().startsWith("plan") && info.normal ? xfDir(b.matrix, info.normal) : null;
      let center = areaCentroid(tris);
      // A round face's centre is on its axis, level with the middle of the face.
      if (exact?.type === "cylinder" && center) center = add(exact.o, scale(exact.d, dot(sub(center, exact.o), exact.d)));
      if (exact?.type === "sphere") center = exact.c;
      return makePick("face", tris, {
        center,
        exact,
        dir: flat ? { v: flat, kind: "normal" } : exact?.type === "cylinder" ? { v: exact.d, kind: "line" } : undefined,
      });
    }
  }
  return null;
}

function arcMidpoint(pts: V[]): V {
  let total = 0;
  const seg: number[] = [];
  for (let i = 1; i < pts.length; i++) {
    const d = Math.sqrt(dist2(pts[i - 1], pts[i]));
    seg.push(d);
    total += d;
  }
  let remain = total / 2;
  for (let i = 1; i < pts.length; i++) {
    if (remain <= seg[i - 1]) return add(pts[i - 1], scale(sub(pts[i], pts[i - 1]), seg[i - 1] ? remain / seg[i - 1] : 0));
    remain -= seg[i - 1];
  }
  return pts[pts.length - 1];
}

// ------------------------------------------------------------------ closest points between simplices

interface Hit {
  d2: number;
  a: V;
  b: V;
}

function closestPointSegment(p: V, a: V, b: V): V {
  const ab = sub(b, a);
  const l = dot(ab, ab);
  if (l < 1e-30) return a;
  return add(a, scale(ab, clamp(dot(sub(p, a), ab) / l, 0, 1)));
}

/** Closest point of triangle abc to p (Ericson, Real-Time Collision Detection §5.1.5). */
function closestPointTriangle(p: V, a: V, b: V, c: V): V {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = sub(p, a);
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = sub(p, b);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return add(a, scale(ab, d1 / (d1 - d3)));
  const cp = sub(p, c);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return add(a, scale(ac, d2 / (d2 - d6)));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return add(b, scale(sub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6))));
  const denom = 1 / (va + vb + vc);
  return add(a, add(scale(ab, vb * denom), scale(ac, vc * denom)));
}

function closestSegments(p1: V, q1: V, p2: V, q2: V): Hit {
  const d1 = sub(q1, p1);
  const d2 = sub(q2, p2);
  const r = sub(p1, p2);
  const a = dot(d1, d1);
  const e = dot(d2, d2);
  const f = dot(d2, r);
  let s = 0;
  let t = 0;
  if (a <= 1e-30 && e <= 1e-30) return { d2: dist2(p1, p2), a: p1, b: p2 };
  if (a <= 1e-30) t = clamp(f / e, 0, 1);
  else {
    const c = dot(d1, r);
    if (e <= 1e-30) s = clamp(-c / a, 0, 1);
    else {
      const b = dot(d1, d2);
      const denom = a * e - b * b;
      s = denom > 1e-30 ? clamp((b * f - c * e) / denom, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp(-c / a, 0, 1);
      } else if (t > 1) {
        t = 1;
        s = clamp((b - c) / a, 0, 1);
      }
    }
  }
  const c1 = add(p1, scale(d1, s));
  const c2 = add(p2, scale(d2, t));
  return { d2: dist2(c1, c2), a: c1, b: c2 };
}

/** Where segment pq crosses triangle abc, or null (Möller–Trumbore, both ends inclusive). */
function segmentTriangle(p: V, q: V, a: V, b: V, c: V): V | null {
  const dir = sub(q, p);
  const e1 = sub(b, a);
  const e2 = sub(c, a);
  const h = cross(dir, e2);
  const det = dot(e1, h);
  if (Math.abs(det) < 1e-18) return null;
  const inv = 1 / det;
  const s = sub(p, a);
  const u = inv * dot(s, h);
  if (u < -1e-12 || u > 1 + 1e-12) return null;
  const qv = cross(s, e1);
  const v = inv * dot(dir, qv);
  if (v < -1e-12 || u + v > 1 + 1e-12) return null;
  const t = inv * dot(e2, qv);
  if (t < -1e-12 || t > 1 + 1e-12) return null;
  return add(p, scale(dir, t));
}

function vtx(prims: Float64Array, i: number, k: number): V {
  const o = i * STRIDE + k * 3;
  return [prims[o], prims[o + 1], prims[o + 2]];
}

function pointToSimplex(p: V, s: V[]): V {
  if (s.length === 1) return s[0];
  if (s.length === 2) return closestPointSegment(p, s[0], s[1]);
  return closestPointTriangle(p, s[0], s[1], s[2]);
}

const edgesOf = (s: V[]): [V, V][] => (s.length === 2 ? [[s[0], s[1]]] : s.length === 3 ? [[s[0], s[1]], [s[1], s[2]], [s[2], s[0]]] : []);

/** Closest points of two simplices (a point, a segment or a triangle each). */
function simplexDistance(A: V[], B: V[]): Hit {
  // Crossing: a triangle pierced by the other's edge touches it there.
  if (B.length === 3) for (const [p, q] of edgesOf(A)) {
    const x = segmentTriangle(p, q, B[0], B[1], B[2]);
    if (x) return { d2: 0, a: x, b: x };
  }
  if (A.length === 3) for (const [p, q] of edgesOf(B)) {
    const x = segmentTriangle(p, q, A[0], A[1], A[2]);
    if (x) return { d2: 0, a: x, b: x };
  }
  let best: Hit = { d2: Infinity, a: A[0], b: B[0] };
  for (const p of A) {
    const q = pointToSimplex(p, B);
    const d = dist2(p, q);
    if (d < best.d2) best = { d2: d, a: p, b: q };
  }
  for (const q of B) {
    const p = pointToSimplex(q, A);
    const d = dist2(p, q);
    if (d < best.d2) best = { d2: d, a: p, b: q };
  }
  for (const [p1, q1] of edgesOf(A)) for (const [p2, q2] of edgesOf(B)) {
    const h = closestSegments(p1, q1, p2, q2);
    if (h.d2 < best.d2) best = h;
  }
  return best;
}

function simplex(p: Pick, i: number): V[] {
  const out: V[] = [];
  for (let k = 0; k < p.arity[i]; k++) out.push(vtx(p.prims, i, k));
  return out;
}

// ------------------------------------------------------------------ bounding-volume hierarchy

interface Bvh {
  /** Per node: min xyz, max xyz. */
  box: Float64Array;
  /** Per node: left child or -1 for a leaf; for leaves, first index into `order`. */
  left: Int32Array;
  right: Int32Array;
  start: Int32Array;
  count: Int32Array;
  order: Int32Array;
}

const LEAF = 6;

function buildBvh(p: Pick): Bvh {
  const n = p.arity.length;
  const order = new Int32Array(n);
  const cen = new Float64Array(n * 3);
  const pmin = new Float64Array(n * 3);
  const pmax = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) {
    order[i] = i;
    for (let a = 0; a < 3; a++) {
      let lo = Infinity;
      let hi = -Infinity;
      for (let k = 0; k < p.arity[i]; k++) {
        const v = p.prims[i * STRIDE + k * 3 + a];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      pmin[i * 3 + a] = lo;
      pmax[i * 3 + a] = hi;
      cen[i * 3 + a] = (lo + hi) / 2;
    }
  }
  const cap = Math.max(1, 2 * Math.ceil(n / LEAF) * 2);
  const box = new Float64Array(cap * 6);
  const left = new Int32Array(cap).fill(-1);
  const right = new Int32Array(cap).fill(-1);
  const start = new Int32Array(cap);
  const count = new Int32Array(cap);
  let used = 0;
  const build = (s: number, c: number): number => {
    const node = used++;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let j = s; j < s + c; j++) {
      const i = order[j];
      for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a], pmin[i * 3 + a]);
        hi[a] = Math.max(hi[a], pmax[i * 3 + a]);
      }
    }
    box.set([...lo, ...hi], node * 6);
    if (c <= LEAF) {
      start[node] = s;
      count[node] = c;
      return node;
    }
    const axis = [0, 1, 2].reduce((m, a) => (hi[a] - lo[a] > hi[m] - lo[m] ? a : m), 0);
    const slice = Array.from(order.subarray(s, s + c)).sort((x, y) => cen[x * 3 + axis] - cen[y * 3 + axis]);
    order.set(slice, s);
    const half = c >> 1;
    left[node] = build(s, half);
    right[node] = build(s + half, c - half);
    return node;
  };
  if (n) build(0, n);
  return { box, left, right, start, count, order };
}

function bvhOf(p: Pick): Bvh {
  return (p.bvh ??= buildBvh(p));
}

/** Squared gap between node boxes (0 when they overlap). */
function boxGap2(A: Bvh, i: number, B: Bvh, j: number): number {
  let s = 0;
  for (let a = 0; a < 3; a++) {
    const g = Math.max(A.box[i * 6 + a] - B.box[j * 6 + 3 + a], B.box[j * 6 + a] - A.box[i * 6 + 3 + a], 0);
    s += g * g;
  }
  return s;
}

function boxPoint2(A: Bvh, i: number, p: V): number {
  let s = 0;
  for (let a = 0; a < 3; a++) {
    const g = Math.max(A.box[i * 6 + a] - p[a], p[a] - A.box[i * 6 + 3 + a], 0);
    s += g * g;
  }
  return s;
}

/** A small binary min-heap of node pairs by their lower bound. */
class Heap {
  private k: number[] = [];
  private a: number[] = [];
  private b: number[] = [];
  get size() {
    return this.k.length;
  }
  push(key: number, x: number, y: number) {
    const { k, a, b } = this;
    k.push(key);
    a.push(x);
    b.push(y);
    let i = k.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= k[i]) break;
      [k[p], k[i]] = [k[i], k[p]];
      [a[p], a[i]] = [a[i], a[p]];
      [b[p], b[i]] = [b[i], b[p]];
      i = p;
    }
  }
  pop(): [number, number, number] {
    const { k, a, b } = this;
    const top: [number, number, number] = [k[0], a[0], b[0]];
    const lk = k.pop()!;
    const la = a.pop()!;
    const lb = b.pop()!;
    if (k.length) {
      k[0] = lk;
      a[0] = la;
      b[0] = lb;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < k.length && k[l] < k[m]) m = l;
        if (r < k.length && k[r] < k[m]) m = r;
        if (m === i) break;
        [k[m], k[i]] = [k[i], k[m]];
        [a[m], a[i]] = [a[i], a[m]];
        [b[m], b[i]] = [b[i], b[m]];
        i = m;
      }
    }
    return top;
  }
}

/** Closest points of two primitive sets, exactly on their primitives. */
function closestPrims(A: Pick, B: Pick): Hit | null {
  if (!A.arity.length || !B.arity.length) return null;
  const ta = bvhOf(A);
  const tb = bvhOf(B);
  let best: Hit = { d2: Infinity, a: [0, 0, 0], b: [0, 0, 0] };
  const heap = new Heap();
  heap.push(boxGap2(ta, 0, tb, 0), 0, 0);
  while (heap.size) {
    const [lb, i, j] = heap.pop();
    if (lb >= best.d2) break;
    const li = ta.left[i] < 0;
    const lj = tb.left[j] < 0;
    if (li && lj) {
      for (let x = ta.start[i]; x < ta.start[i] + ta.count[i]; x++) {
        const sa = simplex(A, ta.order[x]);
        for (let y = tb.start[j]; y < tb.start[j] + tb.count[j]; y++) {
          const h = simplexDistance(sa, simplex(B, tb.order[y]));
          if (h.d2 < best.d2) best = h;
        }
      }
      if (best.d2 === 0) break;
      continue;
    }
    // Split the bigger box (or the one that can be split).
    const volA = (ta.box[i * 6 + 3] - ta.box[i * 6]) + (ta.box[i * 6 + 4] - ta.box[i * 6 + 1]) + (ta.box[i * 6 + 5] - ta.box[i * 6 + 2]);
    const volB = (tb.box[j * 6 + 3] - tb.box[j * 6]) + (tb.box[j * 6 + 4] - tb.box[j * 6 + 1]) + (tb.box[j * 6 + 5] - tb.box[j * 6 + 2]);
    if (!li && (lj || volA >= volB)) {
      for (const c of [ta.left[i], ta.right[i]]) {
        const g = boxGap2(ta, c, tb, j);
        if (g < best.d2) heap.push(g, c, j);
      }
    } else {
      for (const c of [tb.left[j], tb.right[j]]) {
        const g = boxGap2(ta, i, tb, c);
        if (g < best.d2) heap.push(g, i, c);
      }
    }
  }
  return Number.isFinite(best.d2) ? best : null;
}

/** Closest point of a pick's primitives to p. */
function closestPrimTo(P: Pick, p: V): V | null {
  if (!P.arity.length) return null;
  const t = bvhOf(P);
  let best = Infinity;
  let at: V | null = null;
  const stack = [0];
  while (stack.length) {
    const i = stack.pop()!;
    if (boxPoint2(t, i, p) >= best) continue;
    if (t.left[i] < 0) {
      for (let x = t.start[i]; x < t.start[i] + t.count[i]; x++) {
        const q = pointToSimplex(p, simplex(P, t.order[x]));
        const d = dist2(p, q);
        if (d < best) {
          best = d;
          at = q;
        }
      }
    } else {
      const l = t.left[i];
      const r = t.right[i];
      // Nearer child last, so it pops first.
      if (boxPoint2(t, l, p) < boxPoint2(t, r, p)) stack.push(r, l);
      else stack.push(l, r);
    }
  }
  return at;
}

/** `p` moved onto the pick's true surface or curve, if it has one; otherwise as it is. */
function onExact(P: Pick, p: V): V {
  const e = P.exact;
  if (!e) return p;
  if (e.type === "cylinder") {
    const foot = add(e.o, scale(e.d, dot(sub(p, e.o), e.d)));
    const u = unit(sub(p, foot));
    return u ? add(foot, scale(u, e.r)) : p;
  }
  if (e.type === "sphere") {
    const u = unit(sub(p, e.c));
    return u ? add(e.c, scale(u, e.r)) : p;
  }
  const w = sub(p, e.c);
  const inPlane = sub(w, scale(e.n, dot(w, e.n)));
  const u = unit(inPlane);
  return u ? add(e.c, scale(u, e.r)) : p;
}

/**
 * The closest point of P to p, on P's true surface when it has one: p's own
 * projection onto the cylinder, sphere or circle, kept when the pick reaches
 * there (a partial face may not), otherwise the facets' closest point.
 */
function closestOn(P: Pick, p: V): V | null {
  if (P.plane) return add(p, scale(P.plane.n, -dot(sub(p, P.plane.o), P.plane.n)));
  const q = closestPrimTo(P, p);
  if (!q || !P.exact) return q;
  const tol = Math.max(0.05, P.exact.r * 0.05);
  const s = onExact(P, p);
  const there = closestPrimTo(P, s);
  if (there && dist2(there, s) <= tol * tol) return s;
  const t = onExact(P, q);
  return dist2(t, q) <= tol * tol ? t : q;
}

/** Refines a closest pair onto true surfaces by alternating closest-point queries. */
function refine(A: Pick, B: Pick, h: Hit): Hit {
  if (!A.exact && !B.exact) return h;
  let a = closestOn(A, h.a) ?? h.a;
  let b = closestOn(B, a) ?? h.b;
  for (let k = 0; k < 6; k++) {
    const a2 = closestOn(A, b) ?? a;
    const b2 = closestOn(B, a2) ?? b;
    const moved = dist2(a2, a) + dist2(b2, b);
    a = a2;
    b = b2;
    if (moved < 1e-18) break;
  }
  return { d2: dist2(a, b), a, b };
}

// ------------------------------------------------------------------ minimum, maximum

function minToPlane(P: Pick, plane: { o: V; n: V }): Span | null {
  if (P.plane) {
    const c = Math.abs(dot(P.plane.n, plane.n));
    if (c < 1 - 1e-9) return { d: 0, a: P.plane.o, b: add(P.plane.o, scale(plane.n, -dot(sub(P.plane.o, plane.o), plane.n))) };
    const h = dot(sub(P.plane.o, plane.o), plane.n);
    return { d: Math.abs(h), a: P.plane.o, b: add(P.plane.o, scale(plane.n, -h)) };
  }
  if (!P.arity.length) return null;
  let lo = Infinity;
  let hi = -Infinity;
  let at: V | null = null;
  let atAbs = Infinity;
  let loP: V | null = null;
  let hiP: V | null = null;
  const pts = P.points;
  for (let i = 0; i + 2 < pts.length; i += 3) {
    const p: V = [pts[i], pts[i + 1], pts[i + 2]];
    const s = dot(sub(p, plane.o), plane.n);
    if (s < lo) {
      lo = s;
      loP = p;
    }
    if (s > hi) {
      hi = s;
      hiP = p;
    }
    if (Math.abs(s) < atAbs) {
      atAbs = Math.abs(s);
      at = p;
    }
  }
  if (!at) return null;
  // Crossing the plane: it touches it where an edge of the pick crosses it.
  if (lo < 0 && hi > 0 && loP && hiP) {
    const crossing = crossingPoint(P, plane) ?? at;
    const foot = add(crossing, scale(plane.n, -dot(sub(crossing, plane.o), plane.n)));
    return { d: 0, a: foot, b: foot };
  }
  let p = at;
  // A round face or circle: its true nearest point, not a tessellation vertex.
  if (P.exact) {
    const toward: V = scale(plane.n, dot(sub(at, plane.o), plane.n) > 0 ? -1 : 1);
    const e = extremeOf(P.exact, toward, at);
    const on = e && closestPrimTo(P, e);
    // Kept only where the pick reaches (a partial face may stop short of it).
    if (e && on && dist2(on, e) <= Math.max(0.05, P.exact.r * 0.05) ** 2) p = e;
  }
  const s = dot(sub(p, plane.o), plane.n);
  return { d: Math.abs(s), a: p, b: add(p, scale(plane.n, -s)) };
}

/** The point of an exact surface or curve farthest along `dir`; on a cylinder, in the ring through `near`. */
function extremeOf(e: Exact, dir: V, near: V): V | null {
  if (e.type === "sphere") {
    const u = unit(dir);
    return u ? add(e.c, scale(u, e.r)) : null;
  }
  const axis = e.type === "cylinder" ? e.d : e.n;
  const perp = unit(sub(dir, scale(axis, dot(dir, axis))));
  if (!perp) return null;
  const base = e.type === "cylinder" ? add(e.o, scale(e.d, dot(sub(near, e.o), e.d))) : e.c;
  return add(base, scale(perp, e.r));
}

function crossingPoint(P: Pick, plane: { o: V; n: V }): V | null {
  for (let i = 0; i < P.arity.length; i++) {
    const s = simplex(P, i);
    for (const [p, q] of edgesOf(s)) {
      const sp = dot(sub(p, plane.o), plane.n);
      const sq = dot(sub(q, plane.o), plane.n);
      if ((sp <= 0 && sq >= 0) || (sp >= 0 && sq <= 0)) {
        const t = sp === sq ? 0 : sp / (sp - sq);
        return add(p, scale(sub(q, p), t));
      }
    }
  }
  return null;
}

function maxToPlane(P: Pick, plane: { o: V; n: V }): Span | null {
  if (P.plane) return null;
  let best = -1;
  let at: V | null = null;
  const pts = P.points;
  for (let i = 0; i + 2 < pts.length; i += 3) {
    const p: V = [pts[i], pts[i + 1], pts[i + 2]];
    const s = Math.abs(dot(sub(p, plane.o), plane.n));
    if (s > best) {
      best = s;
      at = p;
    }
  }
  if (!at) return null;
  const s = dot(sub(at, plane.o), plane.n);
  return { d: Math.abs(s), a: at, b: add(at, scale(plane.n, -s)) };
}

/** Pair checks before the maximum settles for the best found (a few tens of ms at worst). */
const MAX_PAIR_BUDGET = 40_000_000;

/**
 * Farthest points of two point sets. Exact by branch and bound: a point p
 * cannot beat the best unless |p − cB| + rB does, so points are tried
 * farthest from the other set's centre first and the loops stop early.
 */
function farthest(A: Float64Array, B: Float64Array): Span | null {
  const na = A.length / 3;
  const nb = B.length / 3;
  if (!na || !nb) return null;
  const centre = (P: Float64Array, n: number): V => {
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], P[i * 3 + k]);
      hi[k] = Math.max(hi[k], P[i * 3 + k]);
    }
    return [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  };
  const cA = centre(A, na);
  const cB = centre(B, nb);
  const dTo = (P: Float64Array, i: number, c: V) => Math.hypot(P[i * 3] - c[0], P[i * 3 + 1] - c[1], P[i * 3 + 2] - c[2]);
  let rA = 0;
  for (let i = 0; i < na; i++) rA = Math.max(rA, dTo(A, i, cA));
  let rB = 0;
  for (let i = 0; i < nb; i++) rB = Math.max(rB, dTo(B, i, cB));
  const oa = Array.from({ length: na }, (_, i) => i).map((i) => ({ i, u: dTo(A, i, cB) })).sort((x, y) => y.u - x.u);
  const ob = Array.from({ length: nb }, (_, i) => i).map((i) => ({ i, u: dTo(B, i, cA) })).sort((x, y) => y.u - x.u);
  let best = -1;
  let ia = 0;
  let ib = 0;
  let budget = MAX_PAIR_BUDGET;
  for (const { i, u } of oa) {
    if (u + rB <= best || budget <= 0) break;
    const px = A[i * 3];
    const py = A[i * 3 + 1];
    const pz = A[i * 3 + 2];
    // |p − q| ≤ |p − cA| + |cA − q|.
    const pa = dTo(A, i, cA);
    for (const { i: j, u: w } of ob) {
      if (w + pa <= best) break;
      budget--;
      const d = Math.hypot(px - B[j * 3], py - B[j * 3 + 1], pz - B[j * 3 + 2]);
      if (d > best) {
        best = d;
        ia = i;
        ib = j;
      }
    }
  }
  if (best < 0) return null;
  return { d: best, a: [A[ia * 3], A[ia * 3 + 1], A[ia * 3 + 2]], b: [B[ib * 3], B[ib * 3 + 1], B[ib * 3 + 2]] };
}

/** The farthest pair moved onto true round surfaces: farther along the radius by the tessellation's sag. */
function refineFar(A: Pick, B: Pick, s: Span): Span {
  if (!A.exact && !B.exact) return s;
  const out = (P: Pick, p: V, from: V): V => {
    if (!P.exact) return p;
    // Farthest point of a circle or cylinder ring (or sphere) through p's height, from `from`.
    const e = P.exact;
    if (e.type === "sphere") {
      const u = unit(sub(e.c, from));
      return u ? add(e.c, scale(u, e.r)) : p;
    }
    const axis = e.type === "cylinder" ? e.d : e.n;
    const base = e.type === "cylinder" ? add(e.o, scale(e.d, dot(sub(p, e.o), e.d))) : e.c;
    const away = sub(base, from);
    const u = unit(sub(away, scale(axis, dot(away, axis))));
    if (!u) return p;
    const q = add(base, scale(u, e.r));
    // Only when the pick reaches that far around (a full circle or cylinder); a partial one keeps its vertex.
    const tol = Math.max(0.05, e.r * 0.05);
    const near = closestPrimTo(P, q);
    return near && dist2(near, q) <= tol * tol ? q : p;
  };
  let a = s.a;
  let b = s.b;
  for (let k = 0; k < 3; k++) {
    a = out(A, a, b);
    b = out(B, b, a);
  }
  const d = Math.sqrt(dist2(a, b));
  return d >= s.d ? { d, a, b } : s;
}

function angleOf(A: Pick, B: Pick): number | null {
  if (!A.dir || !B.dir) return null;
  const c = Math.abs(dot(A.dir.v, B.dir.v));
  // A normal against a line: the line's angle to the plane.
  const deg = (Math.acos(clamp(c, 0, 1)) * 180) / Math.PI;
  return A.dir.kind === B.dir.kind ? deg : 90 - deg;
}

/** Minimum, maximum and centre distance between two picks, or null when either is not in the model. */
export function measurePicks(A: Pick, B: Pick): PairMeasure | null {
  const plane = A.plane ?? B.plane;
  let min: Span | null;
  let max: Span | null;
  if (plane) {
    const aIsPlane = !!A.plane;
    const other = aIsPlane ? B : A;
    const pl = aIsPlane ? A.plane! : B.plane!;
    const m = minToPlane(other, pl);
    const x = maxToPlane(other, pl);
    // Keep a on the first pick.
    min = m && (aIsPlane ? { d: m.d, a: m.b, b: m.a } : m);
    max = x && (aIsPlane ? { d: x.d, a: x.b, b: x.a } : x);
  } else {
    const h = closestPrims(A, B);
    if (!h) return null;
    const r = refine(A, B, h);
    min = { d: Math.sqrt(r.d2), a: r.a, b: r.b };
    const f = farthest(A.points, B.points);
    max = f && refineFar(A, B, f);
  }
  if (!min) return null;
  const center = A.center && B.center ? { d: Math.sqrt(dist2(A.center, B.center)), a: A.center, b: B.center } : null;
  return { min, max, center, angle: angleOf(A, B), normal: !!plane };
}

/** `measurePicks` for two refs. */
export function measurePair(bodies: readonly RegenBody[], planes: PlaneFrames, a: string, b: string): PairMeasure | null {
  const A = pickOf(bodies, planes, a);
  const B = pickOf(bodies, planes, b);
  return A && B ? measurePicks(A, B) : null;
}

/** The parts of a span along X, Y and Z (signed, from a to b). */
export function deltas(s: Span): V {
  return sub(s.b, s.a);
}
