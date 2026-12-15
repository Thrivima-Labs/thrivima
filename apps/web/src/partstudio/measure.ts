/**
 * Quick measure (plan §4.6 items 9 and 15, addendum UX-E). Numbers come from
 * the kernel's face records and from the edge polylines already on the body,
 * in millimetres. Nothing here asks the kernel again, so a selection can be
 * measured while the pointer is still down, and it works offline.
 *
 * One face: its area (and diameter for a cylinder); one edge: its length (a
 * circle: its diameter); one vertex: where it is; one part: its size
 * L × W × H and volume; two things: the distance or the angle between them. The canvas chip shows the
 * sentence (`text`); the status bar shows the same values as labelled
 * readouts, in the unit the user chose.
 */
import { formatLength, formatVolume as uiFormatVolume, type LengthUnit } from "../ui/format";
import { vertexPoint } from "../viewport/vertices";
import type { FaceInfo, RegenBody } from "./regen";

/** One readout: a label and its value ("Area" · "1840.00 mm²"). */
export interface Readout {
  label: string;
  value: string;
}

export interface MeasureReadout {
  /** Status-bar sentence: "Length 40.00 mm", "Area 12.50 mm²", "Distance 10.00 mm". */
  text: string;
  /** World point (mm) where the canvas label sits. */
  anchor: [number, number, number] | null;
  /** The sentence's parts, label and value apart. */
  readouts: Readout[];
}

type V = [number, number, number];

interface Entity {
  kind: "edge" | "face" | "body" | "vertex";
  anchor: V | null;
  length?: number;
  /** Unit direction of a straight edge. */
  dir?: V;
  samples?: V[];
  area?: number;
  origin?: V;
  normal?: V;
  radius?: number;
  axisOrigin?: V;
  axisDir?: V;
  volume?: number;
  /** A body's axis-aligned size, mm. */
  size?: V;
}

const PARALLEL = Math.cos(Math.PI / 180);

const MM2_PER_IN2 = 25.4 * 25.4;

/** formatLength owns the rounding; only the unit changes, so areas match lengths. */
export function formatArea(mm2: number, units: LengthUnit = "mm"): string {
  return units === "in" ? `${(mm2 / MM2_PER_IN2).toFixed(3)} in²` : formatLength(mm2).replace(/ mm$/, " mm²");
}

/** The app's one volume format (ui/format): a small volume never reads as 0. */
export const formatVolume = (mm3: number, units: LengthUnit = "mm"): string => uiFormatVolume(mm3, units);

/** Angles never take the length unit. */
const formatAngle = (deg: number) => formatLength(deg).replace(/ mm$/, "°");

/** A readout list and the sentence it reads as. */
function out(anchor: V | null, ...readouts: Readout[]): MeasureReadout {
  return { text: readouts.map((r) => `${r.label} ${r.value}`).join(" · "), anchor, readouts };
}

const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V) => Math.hypot(a[0], a[1], a[2]);
const dist = (a: V, b: V) => len(sub(a, b));
const scale = (a: V, s: number): V => [a[0] * s, a[1] * s, a[2] * s];
const add = (a: V, b: V): V => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mid = (a: V, b: V): V => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function unit(a: V): V | null {
  const l = len(a);
  return l < 1e-12 ? null : scale(a, 1 / l);
}

/** Column-major placement. Absent means the body's points are already in world space. */
function transformPoint(m: Float32Array | undefined, x: number, y: number, z: number): V {
  if (!m || m.length < 16) return [x, y, z];
  return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
}

function transformDir(m: Float32Array | undefined, v: V): V | null {
  if (!m || m.length < 16) return unit(v);
  return unit([m[0] * v[0] + m[4] * v[1] + m[8] * v[2], m[1] * v[0] + m[5] * v[1] + m[9] * v[2], m[2] * v[0] + m[6] * v[1] + m[10] * v[2]]);
}

function pointsOf(raw: Float32Array, matrix: Float32Array | undefined): V[] {
  const out: V[] = [];
  for (let i = 0; i + 2 < raw.length; i += 3) out.push(transformPoint(matrix, raw[i], raw[i + 1], raw[i + 2]));
  return out;
}

/** The body a face, edge, vertex or body ref belongs to. */
export function bodyOfRef(bodies: readonly { id: string; faces?: { ref: string }[]; faceInfo?: { ref: string }[]; edges?: { ref: string; points?: ArrayLike<number> }[] }[], ref: string): string | null {
  if (ref.startsWith("body:")) return ref.slice(5);
  if (ref.startsWith("vertex:")) return bodies.find((b) => vertexPoint(b.edges, ref))?.id ?? null;
  for (const b of bodies) {
    if (b.faces?.some((f) => f.ref === ref) || b.faceInfo?.some((f) => f.ref === ref) || b.edges?.some((e) => e.ref === ref)) return b.id;
  }
  return null;
}

/**
 * Parts holding a selected face, edge or vertex (the Parts list's lighter row).
 * `owner` is ai-core refOwner, built once per rebuild, so a pick in a model of
 * thousands of parts costs a lookup per selected ref, not a walk of every face.
 */
export function partsOfSelection(selection: Iterable<string>, owner: (ref: string) => string | undefined): Set<string> {
  const out = new Set<string>();
  for (const ref of selection) {
    if (!/^(face|edge|vertex):/.test(ref)) continue;
    const id = owner(ref);
    if (id) out.add(id);
  }
  return out;
}

function faceRefsOfEdge(ref: string): string[] {
  const base = ref.slice(5).split("#")[0];
  return base.split("|").filter(Boolean).map((name) => `face:${name}`);
}

function polyline(pts: V[]): { length: number; anchor: V; dir: V | null; samples: V[] } | null {
  if (pts.length < 2) return null;
  let length = 0;
  const seg: number[] = [];
  for (let i = 1; i < pts.length; i++) {
    const d = dist(pts[i - 1], pts[i]);
    seg.push(d);
    length += d;
  }
  if (length < 1e-9) return null;
  let remain = length / 2;
  let anchor = pts[pts.length - 1];
  for (let i = 1; i < pts.length; i++) {
    if (remain <= seg[i - 1]) {
      const t = seg[i - 1] === 0 ? 0 : remain / seg[i - 1];
      anchor = add(pts[i - 1], scale(sub(pts[i], pts[i - 1]), t));
      break;
    }
    remain -= seg[i - 1];
  }
  const chord = sub(pts[pts.length - 1], pts[0]);
  const chordLen = len(chord);
  let bow = 0;
  if (chordLen > 1e-9) {
    const u = scale(chord, 1 / chordLen);
    for (const p of pts) {
      const w = sub(p, pts[0]);
      bow = Math.max(bow, len(sub(w, scale(u, dot(w, u)))));
    }
  } else {
    bow = length;
  }
  const straight = bow <= Math.max(0.05, length * 0.002);
  return { length, anchor, dir: straight ? unit(chord) : null, samples: pts };
}

function circleOf(pts: V[], chain: number): { center: V; radius: number } | null {
  if (pts.length < 12) return null;
  const gap = dist(pts[0], pts[pts.length - 1]);
  const steps = pts.length - 1;
  const avg = chain / steps;
  // A closed edge meets itself, or the tessellation leaves one segment unclosed.
  if (!(gap <= avg * 1.5 && gap < chain * 0.25)) return null;
  const loop = gap < 1e-4 ? pts.slice(0, -1) : pts;
  const c: V = [0, 0, 0];
  for (const p of loop) {
    c[0] += p[0];
    c[1] += p[1];
    c[2] += p[2];
  }
  c[0] /= loop.length;
  c[1] /= loop.length;
  c[2] /= loop.length;
  const radii = loop.map((p) => dist(p, c));
  const mean = radii.reduce((s, r) => s + r, 0) / radii.length;
  if (mean < 1e-6) return null;
  const dev = Math.max(...radii.map((r) => Math.abs(r - mean))) / mean;
  return dev <= 0.03 ? { center: c, radius: mean } : null;
}

function entityOf(bodies: readonly RegenBody[], ref: string): Entity | null {
  if (ref.startsWith("body:") || !ref.includes(":")) {
    const id = ref.startsWith("body:") ? ref.slice(5) : ref;
    const b = bodies.find((x) => x.id === id);
    if (!b) return null;
    const com = b.mass?.com;
    const anchor = com ? transformPoint(b.matrix, com[0], com[1], com[2]) : null;
    const box = bodySize(b);
    return { kind: "body", anchor, volume: b.mass?.volume, size: box?.size };
  }
  for (const b of bodies) {
    if (ref.startsWith("vertex:")) {
      const p = vertexPoint(b.edges, ref);
      if (!p) continue;
      const at = transformPoint(b.matrix, p[0], p[1], p[2]);
      return { kind: "vertex", anchor: at, origin: at };
    }
    if (ref.startsWith("edge:")) {
      const edge = b.edges?.find((e) => e.ref === ref);
      if (!edge) continue;
      const pts = pointsOf(edge.points, b.matrix);
      const poly = polyline(pts);
      if (!poly) return null;
      const circle = circleOf(pts, poly.length);
      const faces = faceRefsOfEdge(ref)
        .map((r) => b.faceInfo.find((f) => f.ref === r))
        .filter((f): f is FaceInfo => !!f);
      // A straight seam of a cylinder is not that cylinder's radius.
      const radius = circle
        ? fullCircleRadius(faces, poly.length) ?? circle.radius
        : poly.dir
          ? undefined
          : adjacentRadius(faces);
      return { kind: "edge", anchor: circle?.center ?? poly.anchor, length: poly.length, dir: circle || !poly.dir ? undefined : poly.dir, samples: poly.samples, radius };
    }
    if (ref.startsWith("face:")) {
      const f = b.faceInfo.find((x) => x.ref === ref);
      if (!f) continue;
      const origin = f.origin ? transformPoint(b.matrix, f.origin[0], f.origin[1], f.origin[2]) : undefined;
      const normal = f.normal ? transformDir(b.matrix, f.normal) ?? undefined : undefined;
      const axisOrigin = f.axis?.origin ? transformPoint(b.matrix, f.axis.origin[0], f.axis.origin[1], f.axis.origin[2]) : undefined;
      const axisDir = f.axis?.dir ? transformDir(b.matrix, f.axis.dir) ?? undefined : undefined;
      return { kind: "face", anchor: origin ?? axisOrigin ?? null, area: f.area, origin, normal, radius: f.radius ?? undefined, axisOrigin, axisDir };
    }
  }
  return null;
}

/** A face radius whose full circle matches this edge, otherwise the only radius on a curved edge. */
/** Face radius of a full circular edge (the length matches the circumference), else undefined. */
function fullCircleRadius(faces: FaceInfo[], length: number): number | undefined {
  let closest: { r: number; err: number } | null = null;
  for (const f of faces) {
    const r = f.radius;
    if (r == null || r <= 0) continue;
    const err = Math.abs(length - 2 * Math.PI * r) / (2 * Math.PI * r);
    if (!closest || err < closest.err) closest = { r, err };
  }
  return closest && closest.err < 0.05 ? closest.r : undefined;
}

/** Any adjacent face radius, for an arc that is not a full circle. */
function adjacentRadius(faces: FaceInfo[]): number | undefined {
  for (const f of faces) if (f.radius != null && f.radius > 0) return f.radius;
  return undefined;
}

function measureOne(e: Entity, u: LengthUnit): MeasureReadout | null {
  const L = (mm: number) => formatLength(mm, u);
  if (e.kind === "vertex") {
    const p = e.anchor;
    return p ? out(p, { label: "X", value: L(p[0]) }, { label: "Y", value: L(p[1]) }, { label: "Z", value: L(p[2]) }) : null;
  }
  if (e.kind === "edge") {
    if (e.radius && e.radius > 0 && e.dir == null && e.length != null && Math.abs(e.length - 2 * Math.PI * e.radius) / (2 * Math.PI * e.radius) < 0.05) {
      return out(e.anchor, { label: "Diameter", value: L(e.radius * 2) });
    }
    if (e.length == null) return null;
    return e.radius && e.radius > 0
      ? out(e.anchor, { label: "Length", value: L(e.length) }, { label: "Radius", value: L(e.radius) })
      : out(e.anchor, { label: "Length", value: L(e.length) });
  }
  if (e.kind === "face") {
    const bits: Readout[] = [];
    if (e.area != null && e.area > 0) bits.push({ label: "Area", value: formatArea(e.area, u) });
    if (e.radius != null && e.radius > 0) bits.push({ label: "Diameter", value: L(e.radius * 2) });
    return bits.length ? out(e.anchor, ...bits) : null;
  }
  const bits: Readout[] = [];
  if (e.size) {
    const [x, y, z] = e.size.map((v) => formatLength(v, u).replace(/ \w+$/, ""));
    bits.push({ label: "Size", value: `${x} × ${y} × ${z} ${u}` });
  }
  if (e.volume != null && Number.isFinite(e.volume)) bits.push({ label: "Volume", value: formatVolume(e.volume, u) });
  return bits.length ? out(e.anchor, ...bits) : null;
}

const distance = (anchor: V | null, mm: number, u: LengthUnit) => out(anchor, { label: "Distance", value: formatLength(mm, u) });
const angle = (anchor: V | null, deg: number) => out(anchor, { label: "Angle", value: formatAngle(deg) });

function twoFaces(a: Entity, b: Entity, u: LengthUnit): MeasureReadout | null {
  const anchor = a.anchor && b.anchor ? mid(a.anchor, b.anchor) : a.anchor ?? b.anchor;
  if (a.normal && b.normal && a.origin && b.origin) {
    const n1 = unit(a.normal);
    const n2 = unit(b.normal);
    if (n1 && n2) {
      const align = Math.abs(dot(n1, n2));
      if (align >= PARALLEL) return distance(anchor, Math.abs(dot(n1, sub(b.origin, a.origin))), u);
      return angle(anchor, (Math.acos(clamp(align, -1, 1)) * 180) / Math.PI);
    }
  }
  if (a.axisDir && b.axisDir && a.axisOrigin && b.axisOrigin) {
    const d1 = unit(a.axisDir);
    const d2 = unit(b.axisDir);
    if (d1 && d2) {
      const align = Math.abs(dot(d1, d2));
      if (align >= PARALLEL) return distance(anchor, len(cross(sub(b.axisOrigin, a.axisOrigin), d1)), u);
      return angle(anchor, (Math.acos(clamp(align, -1, 1)) * 180) / Math.PI);
    }
  }
  return a.anchor && b.anchor ? distance(anchor, dist(a.anchor, b.anchor), u) : null;
}

function twoEdges(a: Entity, b: Entity, u: LengthUnit): MeasureReadout | null {
  const anchor = a.anchor && b.anchor ? mid(a.anchor, b.anchor) : a.anchor ?? b.anchor;
  if (a.dir && b.dir && a.anchor && b.anchor) {
    const align = Math.abs(dot(a.dir, b.dir));
    if (align >= PARALLEL) return distance(anchor, len(cross(sub(b.anchor, a.anchor), a.dir)), u);
    const ang = (Math.acos(clamp(align, -1, 1)) * 180) / Math.PI;
    const gap = a.samples && b.samples ? closestPolylines(a.samples, b.samples) : null;
    const at = gap?.at ?? anchor;
    return gap && gap.dist > 0.05
      ? out(at, { label: "Angle", value: formatAngle(ang) }, { label: "Distance", value: formatLength(gap.dist, u) })
      : angle(at, ang);
  }
  if (a.samples && b.samples) {
    const gap = closestPolylines(a.samples, b.samples);
    if (gap) return distance(gap.at, gap.dist, u);
  }
  return null;
}

function edgeFace(edge: Entity, face: Entity, u: LengthUnit): MeasureReadout | null {
  if (!face.normal || !face.origin || !edge.anchor) {
    return edge.anchor && face.anchor ? distance(mid(edge.anchor, face.anchor), dist(edge.anchor, face.anchor), u) : null;
  }
  const n = unit(face.normal);
  if (!n) return null;
  if (edge.dir && Math.abs(dot(edge.dir, n)) < Math.sin(Math.PI / 180)) {
    return distance(edge.anchor, Math.abs(dot(n, sub(edge.anchor, face.origin))), u);
  }
  if (edge.dir) return angle(edge.anchor, (Math.asin(clamp(Math.abs(dot(edge.dir, n)), 0, 1)) * 180) / Math.PI);
  if (!edge.samples) return null;
  let best = Infinity;
  let at = edge.anchor;
  for (const p of edge.samples) {
    const d = Math.abs(dot(n, sub(p, face.origin)));
    if (d < best) {
      best = d;
      at = p;
    }
  }
  return distance(at, best, u);
}

/** Closest points of two polylines, by segments. Edges are short display polylines. */
function closestPolylines(a: V[], b: V[]): { dist: number; at: V } | null {
  if (a.length < 2 || b.length < 2) return null;
  let best = Infinity;
  let at: V = mid(a[0], b[0]);
  for (let i = 1; i < a.length; i++) {
    for (let j = 1; j < b.length; j++) {
      const hit = closestSegments(a[i - 1], a[i], b[j - 1], b[j]);
      if (hit.dist < best) {
        best = hit.dist;
        at = hit.at;
      }
    }
  }
  return { dist: best, at };
}

function closestSegments(p1: V, q1: V, p2: V, q2: V): { dist: number; at: V } {
  const d1 = sub(q1, p1);
  const d2 = sub(q2, p2);
  const r = sub(p1, p2);
  const a = dot(d1, d1);
  const e = dot(d2, d2);
  const f = dot(d2, r);
  let s: number;
  let t: number;
  if (a <= 1e-12 && e <= 1e-12) return { dist: dist(p1, p2), at: mid(p1, p2) };
  if (a <= 1e-12) {
    s = 0;
    t = clamp(f / e, 0, 1);
  } else {
    const c = dot(d1, r);
    if (e <= 1e-12) {
      t = 0;
      s = clamp(-c / a, 0, 1);
    } else {
      const b = dot(d1, d2);
      const denom = a * e - b * b;
      s = denom === 0 ? 0 : clamp((b * f - c * e) / denom, 0, 1);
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
  return { dist: dist(c1, c2), at: mid(c1, c2) };
}

/**
 * From a vertex: to another vertex, the distance and, when it runs across
 * more than one axis, its X, Y and Z parts; to a flat face, the distance
 * along its normal; to a round face, the distance to its axis; to an edge,
 * the closest distance to it.
 */
function fromVertex(v: Entity, other: Entity, u: LengthUnit): MeasureReadout | null {
  const p = v.anchor;
  if (!p) return null;
  if (other.kind === "vertex" && other.anchor) {
    const d = sub(other.anchor, p);
    const at = mid(p, other.anchor);
    const parts = d.filter((x) => Math.abs(x) > 1e-6).length;
    if (parts <= 1) return distance(at, len(d), u);
    return out(at, { label: "Distance", value: formatLength(len(d), u) }, ...(["X", "Y", "Z"] as const).map((axis, i) => ({ label: `Δ${axis}`, value: formatLength(Math.abs(d[i]), u) })));
  }
  if (other.kind === "face") {
    const n = other.normal ? unit(other.normal) : null;
    if (n && other.origin) {
      const h = dot(n, sub(p, other.origin));
      return distance(add(p, scale(n, -h / 2)), Math.abs(h), u);
    }
    if (other.axisDir && other.axisOrigin) {
      const d = unit(other.axisDir);
      if (d) {
        const w = sub(p, other.axisOrigin);
        const foot = add(other.axisOrigin, scale(d, dot(w, d)));
        return distance(mid(p, foot), dist(p, foot), u);
      }
    }
  }
  if (other.kind === "edge" && other.samples) {
    const gap = closestPolylines([p, p], other.samples);
    if (gap) return distance(gap.at, gap.dist, u);
  }
  return other.anchor ? distance(mid(p, other.anchor), dist(p, other.anchor), u) : null;
}

function measureTwo(a: Entity, b: Entity, u: LengthUnit): MeasureReadout | null {
  if (a.kind === "vertex") return fromVertex(a, b, u);
  if (b.kind === "vertex") return fromVertex(b, a, u);
  if (a.kind === "face" && b.kind === "face") return twoFaces(a, b, u);
  if (a.kind === "edge" && b.kind === "edge") return twoEdges(a, b, u);
  if (a.kind === "edge" && b.kind === "face") return edgeFace(a, b, u);
  if (a.kind === "face" && b.kind === "edge") return edgeFace(b, a, u);
  if (a.anchor && b.anchor) return distance(mid(a.anchor, b.anchor), dist(a.anchor, b.anchor), u);
  return null;
}

/**
 * The measurement for the current selection, or null when the selection has
 * no measurable geometry (a plane, a stale ref, an empty set).
 */
export function measureSelection(bodies: readonly RegenBody[], refs: readonly string[], units: LengthUnit = "mm"): MeasureReadout | null {
  const found: Entity[] = [];
  for (const ref of refs) {
    const e = entityOf(bodies, ref);
    if (e) found.push(e);
  }
  if (!found.length) return null;
  if (found.length === 1) return measureOne(found[0], units);
  if (found.length === 2) return measureTwo(found[0], found[1], units);
  if (found.every((e) => e.kind === "edge" && e.length != null)) {
    const length = found.reduce((s, e) => s + (e.length ?? 0), 0);
    return out(found[0].anchor, { label: "Length", value: formatLength(length, units) });
  }
  if (found.every((e) => e.kind === "face" && e.area != null && e.area > 0)) {
    const area = found.reduce((s, e) => s + (e.area ?? 0), 0);
    return out(found[0].anchor, { label: "Area", value: formatArea(area, units) });
  }
  return measureTwo(found[0], found[1], units);
}

/** The selection's readouts for the status bar, or [] when there is nothing to measure. */
export function measure(refs: readonly string[], bodies: readonly RegenBody[], units: LengthUnit = "mm"): Readout[] {
  return measureSelection(bodies, refs, units)?.readouts ?? [];
}

/** Axis-aligned size of a body's tessellation in world space, mm. */
export function bodySize(b: Pick<RegenBody, "positions" | "matrix">): { min: V; max: V; size: V } | null {
  const p = b.positions;
  if (!p?.length) return null;
  const min: V = [Infinity, Infinity, Infinity];
  const max: V = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < p.length; i += 3) {
    const v = transformPoint(b.matrix, p[i], p[i + 1], p[i + 2]);
    for (let k = 0; k < 3; k++) {
      if (v[k] < min[k]) min[k] = v[k];
      if (v[k] > max[k]) max[k] = v[k];
    }
  }
  return { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] };
}

export interface Located {
  body: RegenBody;
  face?: FaceInfo & { start: number; count: number };
  edge?: { ref: string; points: Float32Array };
  /** A vertex, in the body's own coordinates. */
  vertex?: [number, number, number];
}

/** The body, face or edge a ref names, in the body's own coordinates. */
export function locate(ref: string, bodies: readonly RegenBody[]): Located | null {
  if (ref.startsWith("body:")) {
    const body = bodies.find((b) => b.id === ref.slice(5));
    return body ? { body } : null;
  }
  for (const body of bodies) {
    if (ref.startsWith("face:")) {
      const f = body.faces?.find((x) => x.ref === ref);
      const info = body.faceInfo.find((x) => x.ref === ref);
      if (info) return { body, face: { ...info, start: f?.start ?? info.start, count: f?.count ?? info.count } };
      if (f) return { body, face: { ref, type: "", start: f.start, count: f.count } };
    } else if (ref.startsWith("edge:")) {
      const e = body.edges?.find((x) => x.ref === ref);
      if (e) return { body, edge: e };
    } else if (ref.startsWith("vertex:")) {
      const v = vertexPoint(body.edges, ref);
      if (v) return { body, vertex: v };
    }
  }
  return null;
}

/** A face's kind in words: "Planar face", "Cylindrical face". */
export function faceKind(f: FaceInfo | undefined): string {
  if (!f?.type) return "Face";
  const t = f.type.toLowerCase();
  if (t.startsWith("plan")) return "Planar face";
  if (t.startsWith("cyl")) return "Cylindrical face";
  if (t.startsWith("con")) return "Conical face";
  if (t.startsWith("sph")) return "Spherical face";
  if (t.startsWith("tor")) return "Toroidal face";
  return "Face";
}
