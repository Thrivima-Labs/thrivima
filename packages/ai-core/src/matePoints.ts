/**
 * Where a Component Mate can act on a part: its "intelligent points".
 *
 * A Mate stores refs, not points; the kernel turns each pick into a connector
 * by one rule (gc-features regen/mate.rs `mate_pick`, the Assembly's
 * connectorAttach.ts defaults): a planar face at its centre along its outward
 * normal, a round face on its axis, a sphere at its centre, a circular edge
 * (a whole circle or an arc) at its centre along its axis, any other edge at
 * its middle along it, a vertex at the point. So mating somewhere else on a
 * face means picking the ref whose connector is there: the rim of a hole for
 * the hole's centre, an edge for its midpoint, a corner for the corner.
 *
 * `connectorAt` is that rule on what a rebuild reports (face descriptors,
 * edge polylines); `facePoints` lists the points a click on one face could
 * mean, for the Component's snap points; `matePoints` lists a whole part's,
 * for the assistants' mate_points. Pure, no kernel.
 */
import { bodyVertices, facesOfEdgeRef, type BodyVertex } from "./vertexNames";

type V3 = [number, number, number];

export type MatePointKind = "centre" | "axis" | "hole" | "circle" | "midpoint" | "corner";

/** Words for people (snap labels) and for the model (mate_points). */
export const MATE_POINT_LABEL: Record<MatePointKind, string> = {
  centre: "Centre",
  axis: "Axis",
  hole: "Hole centre",
  circle: "Circle centre",
  midpoint: "Edge midpoint",
  corner: "Corner",
};

export interface MateConnector {
  kind: MatePointKind;
  /** Where the kernel puts the connector (body space, mm). */
  at: V3;
  /** Its Z, the mate axis (unit): a face's outward normal, an axis, an edge's direction; +Z for a corner. */
  dir: V3;
}

export interface MatePoint extends MateConnector {
  /** The ref to pick: the kernel makes exactly this connector from it. */
  ref: string;
}

/** What a rebuild says about a face; extra fields (area, rec…) are ignored. */
export interface MateFace {
  ref: string;
  type?: string;
  origin?: readonly number[] | null;
  normal?: readonly number[] | null;
  axis?: { origin: readonly number[]; dir: readonly number[] } | null;
  /** Recognition (gc-features recognize.rs): "hole" on a hole's faces. */
  class?: string;
  /** The material is on the axis side: a bore. */
  concave?: boolean;
}

export interface MateEdge {
  ref: string;
  points?: ArrayLike<number>;
}

const sub = (a: readonly number[], b: readonly number[]): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: readonly number[], b: readonly number[]): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: readonly number[], s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: readonly number[], b: readonly number[]): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: readonly number[]) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: readonly number[]): V3 | null => {
  const n = len(a);
  return n > 1e-12 ? [a[0] / n, a[1] / n, a[2] / n] : null;
};
const v3 = (a: readonly number[]): V3 => [a[0], a[1], a[2]];

/** X of a connector frame whose Z is `z`: the kernel's rule (mate.rs `perpendicular`), so a drawn triad turns as the mate will. */
export function connectorX(z: readonly number[]): V3 {
  const r: V3 = Math.abs(z[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  return unit(cross(r, z)) ?? [1, 0, 0];
}

function pointsOf(p: ArrayLike<number> | undefined): V3[] {
  const out: V3[] = [];
  if (!p) return out;
  for (let i = 0; i + 2 < p.length; i += 3) out.push([p[i], p[i + 1], p[i + 2]]);
  return out;
}

/** The circle a polyline follows (a whole circle or an arc), or null: OCCT's `circle` on the edge, read back from its samples. */
function circleOf(pts: V3[]): { center: V3; axis: V3 } | null {
  if (pts.length < 4) return null;
  const closed = len(sub(pts[0], pts[pts.length - 1])) < 1e-4;
  const n = closed ? pts.length - 1 : pts.length;
  const a = pts[0], b = pts[Math.floor(n / 3)], c = pts[Math.floor((2 * n) / 3)];
  const ab = sub(b, a), ac = sub(c, a);
  const nrm = cross(ab, ac);
  const nn = dot(nrm, nrm);
  if (nn < 1e-12) return null;
  const k = 1 / (2 * nn);
  const t1 = cross(nrm, ab), t2 = cross(ac, nrm);
  const off = add(mul(t1, dot(ac, ac) * k), mul(t2, dot(ab, ab) * k));
  const center = add(a, off);
  const r = len(off);
  if (!(r > 1e-3) || r > 1e5) return null;
  const tol = Math.max(0.02, r * 0.02);
  for (const p of pts) if (Math.abs(len(sub(p, center)) - r) > tol) return null;
  return { center, axis: unit(nrm)! };
}

/** The point halfway along a polyline. */
function middle(pts: V3[]): V3 {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += len(sub(pts[i], pts[i - 1]));
  let half = total / 2;
  for (let i = 1; i < pts.length; i++) {
    const d = len(sub(pts[i], pts[i - 1]));
    if (d >= half && d > 0) return add(pts[i - 1], mul(sub(pts[i], pts[i - 1]), half / d));
    half -= d;
  }
  return pts[pts.length - 1];
}

const faceName = (ref: string) => (ref.startsWith("face:") ? ref.slice(5) : ref);
/** Face names of a vertex ref: "vertex:A|B|C#2" → ["A", "B", "C"]. */
const facesOfVertexRef = (ref: string) => ref.slice(7).split("#")[0].split("|").filter(Boolean);
// Recognition's word when there is one (a concave fillet is not a hole); else a concave cylinder is a bore.
const isHoleFace = (f: MateFace) => (f.class ? f.class === "hole" : f.concave === true && f.type === "cylinder");

// Vertex names cost a pass over every edge; a hover asks for them again and again.
const vertexCache = new WeakMap<object, BodyVertex[]>();
function verticesOf(edges: readonly MateEdge[]): BodyVertex[] {
  let v = vertexCache.get(edges);
  if (!v) vertexCache.set(edges, (v = bodyVertices(edges)));
  return v;
}

/**
 * The connector the kernel makes from `ref` on a part with these faces and
 * edges, or null when the ref is not on it (or is not something a connector
 * sits on).
 */
export function connectorAt(ref: string, faces: readonly MateFace[], edges: readonly MateEdge[] = []): MateConnector | null {
  if (ref.startsWith("face:")) {
    const f = faces.find((x) => x.ref === ref);
    if (!f?.origin) return null;
    const ax = f.axis ? unit(f.axis.dir) : null;
    // mate.rs: a plane first (its axis, if any, is not used), then a sphere's centre, then any surface with an axis.
    if (f.type === "plane" || !f.axis || !ax) {
      const n = f.normal ? unit(f.normal) : null;
      return n ? { kind: "centre", at: v3(f.origin), dir: n } : null;
    }
    if (f.type === "sphere") return { kind: "centre", at: v3(f.axis.origin), dir: ax };
    return { kind: "axis", at: add(f.axis.origin, mul(ax, dot(sub(f.origin, f.axis.origin), ax))), dir: ax };
  }
  if (ref.startsWith("edge:")) {
    const e = edges.find((x) => x.ref === ref);
    const pts = pointsOf(e?.points);
    if (pts.length < 2) return null;
    const c = circleOf(pts);
    if (c) {
      const names = new Set(facesOfEdgeRef(ref));
      const hole = faces.some((f) => names.has(faceName(f.ref)) && isHoleFace(f));
      return { kind: hole ? "hole" : "circle", at: c.center, dir: c.axis };
    }
    const dir = unit(sub(pts[pts.length - 1], pts[0]));
    return dir ? { kind: "midpoint", at: middle(pts), dir } : null;
  }
  if (ref.startsWith("vertex:")) {
    const v = verticesOf(edges).find((x) => x.ref === ref);
    return v ? { kind: "corner", at: v3(v.point), dir: [0, 0, 1] } : null;
  }
  return null;
}

/** The order the points of one place are kept in: the face's own pick meets another face face to face, so it wins a tie. */
const RANK: Record<MatePointKind, number> = { centre: 0, axis: 0, hole: 1, circle: 2, corner: 3, midpoint: 4 };

/** One point per place (to 0.01 mm), by a grid key: an imported part can have thousands. */
function dedupe(points: MatePoint[]): MatePoint[] {
  const seen = new Map<string, MatePoint>();
  for (const p of [...points].sort((a, b) => RANK[a.kind] - RANK[b.kind])) {
    const k = p.at.map((c) => Math.round(c * 100)).join(",");
    if (!seen.has(k)) seen.set(k, p);
  }
  return [...seen.values()];
}

/**
 * The points a click on `faceRef` could mean: the face's own connector, the
 * centres of the circles (holes, bosses, arcs) and the middles of the other
 * edges around it, and its corners. One per place.
 */
export function facePoints(faceRef: string, faces: readonly MateFace[], edges: readonly MateEdge[] = []): MatePoint[] {
  const name = faceName(faceRef);
  const out: MatePoint[] = [];
  const push = (ref: string) => {
    const c = connectorAt(ref, faces, edges);
    if (c) out.push({ ...c, ref });
  };
  push(faceRef);
  for (const e of edges) if (e.ref.startsWith("edge:") && facesOfEdgeRef(e.ref).includes(name)) push(e.ref);
  for (const v of verticesOf(edges)) if (facesOfVertexRef(v.ref).includes(name)) out.push({ kind: "corner", ref: v.ref, at: v3(v.point), dir: [0, 0, 1] });
  return dedupe(out);
}

/** Every point of a part: each face's own, each edge's, each corner, one per ref and per place. */
export function matePoints(faces: readonly MateFace[], edges: readonly MateEdge[] = []): MatePoint[] {
  const out: MatePoint[] = [];
  const refs = [...faces.map((f) => f.ref), ...edges.map((e) => e.ref).filter((r) => r.startsWith("edge:")), ...verticesOf(edges).map((v) => v.ref)];
  for (const ref of refs) {
    const c = connectorAt(ref, faces, edges);
    if (c) out.push({ ...c, ref });
  }
  return dedupe(out);
}

/** Faces a point's ref lies on (names as refs): itself for a face, the faces meeting there for an edge or corner. */
export function faceRefsOf(ref: string): string[] {
  if (ref.startsWith("face:")) return [ref];
  if (ref.startsWith("edge:")) return facesOfEdgeRef(ref).map((n) => `face:${n}`);
  if (ref.startsWith("vertex:")) return facesOfVertexRef(ref).map((n) => `face:${n}`);
  return [];
}

/**
 * The point nearest the cursor on screen within `radiusPx`, or null.
 * `project` maps a point to CSS px; points behind the camera are skipped.
 */
export function nearestPoint<T extends { at: readonly number[] }>(
  points: readonly T[],
  project: (p: V3) => { x: number; y: number; visible: boolean },
  at: { x: number; y: number },
  radiusPx: number,
): T | null {
  let best: T | null = null;
  let bestD = radiusPx;
  for (const p of points) {
    const s = project(v3(p.at));
    if (!s.visible) continue;
    const d = Math.hypot(s.x - at.x, s.y - at.y);
    if (d <= bestD) {
      best = p;
      bestD = d;
    }
  }
  return best;
}
