/**
 * Orthogonal projection of model edges onto a sketch plane: the sketch
 * face's own outline as reference, and a Project tool that turns other
 * faces, edges or bodies into construction geometry.
 *
 * Projected geometry is associative (arm report F5): each piece is linked to
 * its edge or vertex in the sketch's `projections` list, its points are fixed, and the
 * kernel moves them to the edge's exact position at every rebuild
 * (gc-features `regen/project.rs`). The positions here are the mesh's
 * estimate until that rebuild comes back (`applyResolved`).
 */
import type { Feature } from "../../doc/types";
import type { PickHit } from "../../viewport/types";
import type { RegenBody } from "../regen";
import { bodyVertices } from "../../viewport/vertices";
import { nextId, pointMap, type Frame, type SConstraint, type Sketch } from "./sketchModel";

export type SketchRefGeom = {
  edges: { ref: string; pts: [number, number][] }[];
  vertices: { ref: string; at: [number, number] }[];
};

export type ProjectedCurve = (
  | { kind: "line"; a: [number, number]; b: [number, number] }
  | { kind: "circle"; c: [number, number]; r: number }
  /** Counter-clockwise from `a` to `b` about `c`, as sketch arcs run. */
  | { kind: "arc"; c: [number, number]; a: [number, number]; b: [number, number] }
  | { kind: "polyline"; pts: [number, number][] }
) & { /** The model edge it came from: links it (F5). */ ref?: string };

/** One link from sketch geometry to model topology (the kernel's contract, gc-features `regen/project.rs`). */
export type ProjectionLink = { ref: string } & (
  | { line: string }
  | { circle: string }
  | { arc: string }
  | { center: string }
  | { point: string }
  /** The point where the curve crosses the sketch plane (gc-features `pierce`). */
  | { pierce: string }
);

/** The sketch's links to model edges and vertices. */
export function projectionsOf(s: Sketch): ProjectionLink[] {
  const v = (s as { projections?: unknown }).projections;
  return Array.isArray(v) ? (v as ProjectionLink[]).filter((l) => l && typeof l.ref === "string") : [];
}

const linkTarget = (l: ProjectionLink): string => ("line" in l ? l.line : "circle" in l ? l.circle : "arc" in l ? l.arc : "center" in l ? l.center : "pierce" in l ? l.pierce : l.point);

/** `s` with these links (none: the key goes). */
export function withProjections(s: Sketch, links: readonly ProjectionLink[]): Sketch {
  const { projections: _old, ...rest } = s as Sketch & { projections?: unknown };
  void _old;
  return links.length ? ({ ...rest, projections: [...links] } as Sketch) : (rest as Sketch);
}

/** Ids of the points the links hold in place: they are fixed, and drawn as projected. */
export function projectedPointIds(s: Sketch): Set<string> {
  const out = new Set<string>();
  const byId = new Map(s.entities.map((e) => [e.id, e]));
  for (const l of projectionsOf(s)) {
    if ("center" in l) out.add(l.center);
    else if ("point" in l) out.add(l.point);
    else if ("pierce" in l) out.add(l.pierce);
    else {
      const e = byId.get(linkTarget(l));
      if (e?.type === "line") out.add(e.p1).add(e.p2);
      else if (e?.type === "circle") out.add(e.center);
      else if (e?.type === "arc") out.add(e.center).add(e.start).add(e.end);
    }
  }
  return out;
}

/** Entity ids that are projected (their geometry follows the model). */
export function projectedEntityIds(s: Sketch): Set<string> {
  return new Set(projectionsOf(s).filter((l) => "line" in l || "circle" in l || "arc" in l).map(linkTarget));
}

/**
 * Links whose geometry the edit removed go, and the link list follows an
 * edit that rebuilt the sketch without it (`prev`'s list carries over).
 */
export function keepProjections(prev: Sketch, next: Sketch): Sketch {
  const links = "projections" in next ? projectionsOf(next) : projectionsOf(prev);
  if (!links.length) return "projections" in next ? withProjections(next, []) : next;
  const alive = new Set([...next.points.map((p) => p.id), ...next.entities.map((e) => e.id)]);
  const kept = links.filter((l) => alive.has(linkTarget(l)));
  if (kept.length === links.length && "projections" in next) return next;
  return withProjections(next, kept);
}

/**
 * For solving in the browser: a projected circle's radius is the model's,
 * not a free value (the kernel pins it the same way). Appended after the
 * sketch's own constraints, so their indices are unchanged.
 */
export function pinProjected(s: Sketch): Sketch {
  const circles = projectionsOf(s).filter((l): l is { ref: string; circle: string } => "circle" in l).map((l) => l.circle);
  if (!circles.length) return s;
  const sized = new Set(s.constraints.flatMap((c) => (c.type === "radius" || c.type === "diameter" ? [c.circle] : [])));
  const extra: SConstraint[] = [];
  for (const id of circles) {
    const e = s.entities.find((x) => x.id === id);
    if (e?.type === "circle" && !sized.has(id)) extra.push({ type: "radius", circle: id, r: e.r });
  }
  return extra.length ? { ...s, constraints: [...s.constraints, ...extra] } : s;
}

/** The kernel's exact positions for the linked geometry (RegenResult.projections), written in. */
export function applyResolved(s: Sketch, res: { points: Record<string, [number, number]>; radii?: Record<string, number> } | undefined): Sketch {
  if (!res) return s;
  let changed = false;
  const points = s.points.map((p) => {
    const at = res.points[p.id];
    if (!at || (Math.abs(at[0] - p.x) < 1e-9 && Math.abs(at[1] - p.y) < 1e-9 && p.fixed)) return p;
    changed = true;
    return { ...p, x: at[0], y: at[1], fixed: true };
  });
  const entities = s.entities.map((e) => {
    const r = e.type === "circle" ? res.radii?.[e.id] : undefined;
    if (r == null || e.type !== "circle" || Math.abs(e.r - r) < 1e-9) return e;
    changed = true;
    return { ...e, r };
  });
  return changed ? { ...s, points, entities } : s;
}

function xform(m: Float32Array | undefined, x: number, y: number, z: number): [number, number, number] {
  if (!m || m.length < 16) return [x, y, z];
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** Sketch-plane coordinates of a world millimetre point. */
export function projectWorld(frame: Frame, p: readonly [number, number, number]): [number, number] {
  return onto(frame, p[0], p[1], p[2]);
}

function onto(frame: Frame, wx: number, wy: number, wz: number): [number, number] {
  const dx = wx - frame.origin[0], dy = wy - frame.origin[1], dz = wz - frame.origin[2];
  return [
    round3(dx * frame.x[0] + dy * frame.x[1] + dz * frame.x[2]),
    round3(dx * frame.y[0] + dy * frame.y[1] + dz * frame.y[2]),
  ];
}

export function projectPolyline(frame: Frame, points: ArrayLike<number>, matrix?: Float32Array): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i + 2 < points.length; i += 3) {
    const [x, y, z] = xform(matrix, points[i], points[i + 1], points[i + 2]);
    const p = onto(frame, x, y, z);
    const prev = out.at(-1);
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 1e-4) out.push(p);
  }
  return out;
}

function bow(pts: [number, number][]): number {
  if (pts.length < 2) return 0;
  const [a, b] = [pts[0], pts[pts.length - 1]];
  const ux = b[0] - a[0], uy = b[1] - a[1];
  const L = Math.hypot(ux, uy);
  if (L < 1e-9) {
    let m = 0;
    for (const p of pts) m = Math.max(m, Math.hypot(p[0] - a[0], p[1] - a[1]));
    return m;
  }
  let m = 0;
  for (const p of pts) {
    const t = ((p[0] - a[0]) * ux + (p[1] - a[1]) * uy) / (L * L);
    const qx = a[0] + t * ux, qy = a[1] + t * uy;
    m = Math.max(m, Math.hypot(p[0] - qx, p[1] - qy));
  }
  return m;
}

function chainLen(pts: [number, number][]): number {
  let n = 0;
  for (let i = 1; i < pts.length; i++) n += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return n;
}

function circle2d(pts: [number, number][]): { c: [number, number]; r: number } | null {
  if (pts.length < 12) return null;
  const gap = Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]);
  const length = chainLen(pts);
  const avg = length / Math.max(1, pts.length - 1);
  if (!(gap <= avg * 1.5 && gap < length * 0.25)) return null;
  const loop = gap < 1e-3 ? pts.slice(0, -1) : pts;
  let cx = 0, cy = 0;
  for (const p of loop) {
    cx += p[0];
    cy += p[1];
  }
  cx /= loop.length;
  cy /= loop.length;
  const radii = loop.map((p) => Math.hypot(p[0] - cx, p[1] - cy));
  const mean = radii.reduce((s, r) => s + r, 0) / radii.length;
  if (mean < 1e-4) return null;
  const dev = Math.max(...radii.map((r) => Math.abs(r - mean))) / mean;
  return dev <= 0.04 ? { c: [round3(cx), round3(cy)], r: round3(mean) } : null;
}

/** An open polyline that is a piece of a circle: centre, and its ends in counter-clockwise order. */
function arc2d(pts: [number, number][]): Extract<ProjectedCurve, { kind: "arc" }> | null {
  if (pts.length < 3) return null;
  const a = pts[0], m = pts[Math.floor(pts.length / 2)], b = pts[pts.length - 1];
  // Circumcentre of the ends and the middle.
  const d = 2 * (a[0] * (m[1] - b[1]) + m[0] * (b[1] - a[1]) + b[0] * (a[1] - m[1]));
  if (Math.abs(d) < 1e-12) return null;
  const sq = (p: [number, number]) => p[0] * p[0] + p[1] * p[1];
  const cx = (sq(a) * (m[1] - b[1]) + sq(m) * (b[1] - a[1]) + sq(b) * (a[1] - m[1])) / d;
  const cy = (sq(a) * (b[0] - m[0]) + sq(m) * (a[0] - b[0]) + sq(b) * (m[0] - a[0])) / d;
  const r = Math.hypot(a[0] - cx, a[1] - cy);
  if (!(r > 1e-4)) return null;
  const tol = Math.max(0.02, r * 0.01);
  if (pts.some((p) => Math.abs(Math.hypot(p[0] - cx, p[1] - cy) - r) > tol)) return null;
  // Which way the polyline turns about the centre: a sketch arc runs counter-clockwise.
  const turn = (a[0] - cx) * (m[1] - cy) - (a[1] - cy) * (m[0] - cx);
  const c: [number, number] = [round3(cx), round3(cy)];
  return turn >= 0 ? { kind: "arc", c, a, b } : { kind: "arc", c, a: b, b: a };
}

/** Collapse a projected polyline to a line, a circle, an arc, or connected segments. */
export function classifyProjected(pts: [number, number][]): ProjectedCurve | null {
  if (pts.length < 2) return null;
  const length = chainLen(pts);
  if (length < 1e-4) return null;
  const circ = circle2d(pts);
  if (circ) return { kind: "circle", c: circ.c, r: circ.r };
  if (bow(pts) <= Math.max(0.05, length * 0.002)) {
    return { kind: "line", a: pts[0], b: pts[pts.length - 1] };
  }
  const arc = arc2d(pts);
  if (arc) return arc;
  return { kind: "polyline", pts };
}

function faceName(faceRef: string): string | null {
  return faceRef.startsWith("face:") ? faceRef.slice(5) : null;
}

function edgeTouchesFace(edgeRef: string, faceRef: string): boolean {
  const name = faceName(faceRef);
  if (!name) return false;
  return edgeRef.slice(5).split("#")[0].split("|").includes(name);
}

function edgesOf(bodies: readonly RegenBody[], pred: (b: RegenBody, ref: string) => boolean): { ref: string; points: Float32Array; matrix?: Float32Array }[] {
  const out: { ref: string; points: Float32Array; matrix?: Float32Array }[] = [];
  for (const b of bodies) {
    for (const e of b.edges ?? []) {
      if (pred(b, e.ref)) out.push({ ref: e.ref, points: e.points, matrix: b.matrix });
    }
  }
  return out;
}

/** Edges of a face, a body, or a single edge ref. */
export function modelEdgesFor(hit: { kind: string; ref: string; body?: string }, bodies: readonly RegenBody[]): { ref: string; points: Float32Array; matrix?: Float32Array }[] {
  if (hit.kind === "edge" || hit.ref.startsWith("edge:")) {
    return edgesOf(bodies, (_b, ref) => ref === hit.ref);
  }
  if (hit.kind === "face" || hit.ref.startsWith("face:")) {
    return edgesOf(bodies, (_b, ref) => edgeTouchesFace(ref, hit.ref));
  }
  if (hit.kind === "body" || hit.ref.startsWith("body:")) {
    const id = hit.body ?? hit.ref.replace(/^body:/, "");
    return edgesOf(bodies, (b) => b.id === id);
  }
  return [];
}

/** The sketch face's outline, as reference polylines and vertices. */
export function sketchFaceReferences(feature: Feature, bodies: readonly RegenBody[], frame: Frame): SketchRefGeom {
  const plane = feature.params.plane;
  const face = plane?.t === "refs" ? plane.v[0] : undefined;
  const empty: SketchRefGeom = { edges: [], vertices: [] };
  if (!face?.startsWith("face:")) return empty;
  const edges: SketchRefGeom["edges"] = [];
  const vertices: SketchRefGeom["vertices"] = [];
  const seen = new Set<string>();
  // The kernel's vertex names (viewport/vertices.ts), so a corner picked here can be linked (F5).
  const named = new Map<string, string>();
  for (const b of bodies) {
    if (b.matrix || !b.edges?.some((e) => edgeTouchesFace(e.ref, face))) continue;
    for (const v of bodyVertices(b.edges)) {
      const at = onto(frame, v.point[0], v.point[1], v.point[2]);
      named.set(`${at[0].toFixed(2)},${at[1].toFixed(2)}`, v.ref);
    }
  }
  for (const e of modelEdgesFor({ ref: face, kind: "face" }, bodies)) {
    const pts = projectPolyline(frame, e.points, e.matrix);
    if (pts.length < 2) continue;
    edges.push({ ref: e.matrix ? `${e.ref}@moved` : e.ref, pts });
    for (const at of [pts[0], pts[pts.length - 1]]) {
      const key = `${at[0].toFixed(2)},${at[1].toFixed(2)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      vertices.push({ ref: named.get(key) ?? `${e.ref}@${key}`, at });
    }
  }
  return { edges, vertices };
}

function nearPoint(s: Sketch, x: number, y: number, snap = 0.05): string | null {
  let best: { id: string; d: number } | null = null;
  for (const p of s.points) {
    const d = Math.hypot(p.x - x, p.y - y);
    if (d <= snap && (!best || d < best.d)) best = { id: p.id, d };
  }
  return best?.id ?? null;
}

function addPt(s: Sketch, x: number, y: number): { s: Sketch; id: string } {
  const existing = nearPoint(s, x, y);
  if (existing) return { s, id: existing };
  const id = nextId(s, "p");
  return { s: { ...s, points: [...s.points, { id, x, y }] }, id };
}

function addLine(s: Sketch, a: string, b: string): { s: Sketch; id: string | null; created: boolean } {
  if (a === b) return { s, id: null, created: false };
  const dup = s.entities.find((e) => e.type === "line" && ((e.p1 === a && e.p2 === b) || (e.p1 === b && e.p2 === a)));
  if (dup) return { s, id: dup.id, created: false };
  const id = nextId(s, "l");
  return { s: { ...s, entities: [...s.entities, { type: "line", id, p1: a, p2: b }] }, id, created: true };
}

function addCircle(s: Sketch, c: [number, number], r: number): { s: Sketch; id: string | null; created: boolean } {
  if (!(r > 1e-4)) return { s, id: null, created: false };
  const P = pointMap(s);
  const dup = s.entities.find((e) => {
    if (e.type !== "circle" || Math.abs(e.r - r) > 0.05) return false;
    const p = P.get(e.center);
    return !!p && Math.hypot(p.x - c[0], p.y - c[1]) <= 0.05;
  });
  if (dup) return { s, id: dup.id, created: false };
  const ctr = addPt(s, c[0], c[1]);
  const id = nextId(ctr.s, "c");
  return { s: { ...ctr.s, entities: [...ctr.s.entities, { type: "circle", id, center: ctr.id, r }] }, id, created: true };
}

/**
 * Turns projected curves into construction sketch entities. Curves with a
 * `ref` are linked to their edge (F5): fixed, sharing points only with other
 * projected geometry, and followed by the kernel at every rebuild.
 */
export function addProjectedToSketch(
  sketch: Sketch,
  construction: ReadonlySet<string>,
  curves: readonly ProjectedCurve[],
): { sketch: Sketch; construction: Set<string>; added: number } {
  let s = sketch;
  const cons = new Set(construction);
  const links = projectionsOf(sketch);
  const linkedRefs = new Set(links.map((l) => l.ref));
  let added = 0;
  const take = (id: string | null, created: boolean) => {
    if (!id) return;
    const was = cons.has(id);
    cons.add(id);
    if (created || !was) added++;
  };
  for (const c of curves) {
    if (c.ref) {
      if (linkedRefs.has(c.ref)) continue;
      const linked = addLinked(s, c, c.ref);
      if (!linked) continue;
      s = linked.s;
      links.push(linked.link);
      linkedRefs.add(c.ref);
      take(linked.id, true);
      continue;
    }
    if (c.kind === "line") {
      const a = addPt(s, c.a[0], c.a[1]);
      const b = addPt(a.s, c.b[0], c.b[1]);
      const line = addLine(b.s, a.id, b.id);
      s = line.s;
      take(line.id, line.created);
    } else if (c.kind === "circle") {
      const circle = addCircle(s, c.c, c.r);
      s = circle.s;
      take(circle.id, circle.created);
    } else if (c.kind === "arc") {
      const ctr = addPt(s, c.c[0], c.c[1]);
      const a = addPt(ctr.s, c.a[0], c.a[1]);
      const b = addPt(a.s, c.b[0], c.b[1]);
      const id = nextId(b.s, "a");
      s = { ...b.s, entities: [...b.s.entities, { type: "arc", id, center: ctr.id, start: a.id, end: b.id }] };
      take(id, true);
    } else {
      for (let i = 1; i < c.pts.length; i++) {
        const a = addPt(s, c.pts[i - 1][0], c.pts[i - 1][1]);
        const b = addPt(a.s, c.pts[i][0], c.pts[i][1]);
        const line = addLine(b.s, a.id, b.id);
        s = line.s;
        take(line.id, line.created);
      }
    }
  }
  return { sketch: links.length ? withProjections(s, links) : s, construction: cons, added };
}

/** A fixed point for linked geometry: reuses only another projected point already there. */
function linkedPt(s: Sketch, x: number, y: number): { s: Sketch; id: string } {
  const projected = projectedPointIds(s);
  const hit = s.points.find((p) => projected.has(p.id) && Math.hypot(p.x - x, p.y - y) <= 0.05);
  if (hit) return { s, id: hit.id };
  const id = nextId(s, "p");
  return { s: { ...s, points: [...s.points, { id, x: round3(x), y: round3(y), fixed: true }] }, id };
}

/** One curve as linked, fixed construction geometry; null for a polyline (no exact edge to follow). */
function addLinked(s0: Sketch, c: ProjectedCurve, ref: string): { s: Sketch; id: string; link: ProjectionLink } | null {
  // Points made here count as projected for the next curve: register the link as soon as the entity exists.
  const withLink = (s: Sketch, link: ProjectionLink) => withProjections(s, [...projectionsOf(s), link]);
  if (c.kind === "line") {
    const a = linkedPt(s0, c.a[0], c.a[1]);
    const b = linkedPt(a.s, c.b[0], c.b[1]);
    if (a.id === b.id) return null;
    const id = nextId(b.s, "l");
    const link = { ref, line: id };
    return { s: withLink({ ...b.s, entities: [...b.s.entities, { type: "line", id, p1: a.id, p2: b.id }] }, link), id, link };
  }
  if (c.kind === "circle") {
    const ctr = linkedPt(s0, c.c[0], c.c[1]);
    const id = nextId(ctr.s, "c");
    const link = { ref, circle: id };
    return { s: withLink({ ...ctr.s, entities: [...ctr.s.entities, { type: "circle", id, center: ctr.id, r: c.r }] }, link), id, link };
  }
  if (c.kind === "arc") {
    const ctr = linkedPt(s0, c.c[0], c.c[1]);
    const a = linkedPt(ctr.s, c.a[0], c.a[1]);
    const b = linkedPt(a.s, c.b[0], c.b[1]);
    const id = nextId(b.s, "a");
    const link = { ref, arc: id };
    return { s: withLink({ ...b.s, entities: [...b.s.entities, { type: "arc", id, center: ctr.id, start: a.id, end: b.id }] }, link), id, link };
  }
  return null;
}

/** Project a viewport pick onto `frame` as sketch curves. A lone vertex becomes a point-sized skip (no curve). */
export function curvesFromHit(hit: PickHit, bodies: readonly RegenBody[], frame: Frame): ProjectedCurve[] {
  const edges = modelEdgesFor(hit, bodies);
  if (edges.length) {
    const out: ProjectedCurve[] = [];
    for (const e of edges) {
      const pts = projectPolyline(frame, e.points, e.matrix);
      const c = classifyProjected(pts);
      // A moved instance (a matrix) is not where the kernel's edge is: no link.
      if (c) out.push(e.matrix ? c : { ...c, ref: e.ref });
    }
    return out;
  }
  return [];
}

/**
 * A vertex pick: a point at the projected location. With the vertex's `ref`
 * it is linked (fixed, followed by the kernel); `center` links it to the
 * centre of a circular edge instead (a hole on a round edge, F11).
 */
export function addProjectedPoint(sketch: Sketch, at: [number, number], ref?: string, as: "point" | "center" = "point"): { sketch: Sketch; id: string; created: boolean } {
  if (ref) {
    const same = projectionsOf(sketch).find((l) => l.ref === ref && (as === "center" ? "center" in l : "point" in l));
    if (same) return { sketch, id: linkTarget(same), created: false };
    const r = linkedPt(sketch, at[0], at[1]);
    const link: ProjectionLink = as === "center" ? { ref, center: r.id } : { ref, point: r.id };
    return { sketch: withProjections(r.s, [...projectionsOf(r.s), link]), id: r.id, created: true };
  }
  const existing = nearPoint(sketch, at[0], at[1]);
  if (existing) return { sketch, id: existing, created: false };
  const r = addPt(sketch, at[0], at[1]);
  return { sketch: r.s, id: r.id, created: true };
}

/**
 * Where a polyline (world xyz triples) crosses the sketch plane, in plane
 * coordinates: the crossing nearest `near`. The kernel puts the point on the
 * exact curve at the next rebuild; this is where it shows until then.
 */
export function pierceEstimate(frame: Frame, points: ArrayLike<number>, near: [number, number]): [number, number] | null {
  const h = (i: number) => (points[i] - frame.origin[0]) * frame.n[0] + (points[i + 1] - frame.origin[1]) * frame.n[1] + (points[i + 2] - frame.origin[2]) * frame.n[2];
  let best: [number, number] | null = null;
  let bestD = Infinity;
  for (let i = 0; i + 5 < points.length; i += 3) {
    const ha = h(i), hb = h(i + 3);
    if (ha * hb > 0 || ha === hb) continue;
    const t = ha / (ha - hb);
    const at = onto(frame, points[i] + t * (points[i + 3] - points[i]), points[i + 1] + t * (points[i + 4] - points[i + 1]), points[i + 2] + t * (points[i + 5] - points[i + 2]));
    const d = Math.hypot(at[0] - near[0], at[1] - near[1]);
    if (d < bestD) [best, bestD] = [at, d];
  }
  return best;
}

/** A new fixed point linked to where curve `ref` pierces the plane; the same pierce twice reuses its point. */
export function addPiercePoint(sketch: Sketch, at: [number, number], ref: string): { sketch: Sketch; id: string; created: boolean } {
  const same = projectionsOf(sketch).find((l) => l.ref === ref && "pierce" in l);
  if (same) return { sketch, id: linkTarget(same), created: false };
  const id = nextId(sketch, "p");
  const s = { ...sketch, points: [...sketch.points, { id, x: round3(at[0]), y: round3(at[1]), fixed: true }] };
  return { sketch: withProjections(s, [...projectionsOf(s), { ref, pierce: id }]), id, created: true };
}

/** Move a point, keeping a Fix constraint (if any) on the new coordinates so a drag can actually travel. */
export function relocatePoint(s: Sketch, id: string, x: number, y: number): Sketch {
  const px = round3(x), py = round3(y);
  return {
    ...s,
    points: s.points.map((p) => (p.id === id ? { ...p, x: px, y: py } : p)),
    constraints: s.constraints.map((c) => (c.type === "fix" && c.p === id ? { ...c, x: px, y: py } : c)),
  };
}
