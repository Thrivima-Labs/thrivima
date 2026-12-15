/**
 * What a freehand mark on the view points at, read the way CAD area
 * selection and pen-and-speech interfaces read a gesture:
 *
 * - Window semantics, the default of Fusion 360's and SOLIDWORKS' area
 *   selection: a loop selects only what lies (nearly) wholly inside it. A
 *   small loop on a big face does not select the face; it marks a spot on it.
 * - A line selects the edges it is drawn along; a tap, the edge or corner
 *   right under it. Nothing is widened into a bigger selection here.
 * - Whatever else the mark is near is kept as ranked candidates with their
 *   distances, so the spoken command can resolve "this" to the kind of thing
 *   it needs (ai/voice/mark.ts): edges for a fillet, a spot for a hole. That
 *   is the pen-and-speech rule of Put-That-There and QuickSet: the gesture
 *   says where, the words say what.
 *
 * Pure screen-space geometry over the same BoxBody the box selection reads;
 * what needs the scene (the surface under a point, whether a point is
 * hidden) comes in as callbacks, so this is unit-tested without WebGL.
 */
import type { BoxBody } from "./boxSelect";
import type { Ref, Vec3, ViewBody } from "./types";

export type ScreenPoint = readonly [number, number];

export interface MarkEdge {
  ref: Ref;
  /** Share of the edge's on-screen length inside a loop, or within reach of a line or tap (0..1). */
  inside: number;
  /** A line: the share of it that runs nearest to this edge (0..1). */
  along: number;
  /** CSS px from the middle of the mark to the edge. */
  gap: number;
  /** Length in the model (mm). */
  length: number;
  /** Unit direction of a straight edge, model axes; null for a curved one. */
  dir: Vec3 | null;
}

export interface MarkCorner {
  ref: Ref;
  /** Inside the loop, or right under the tap. */
  enclosed: boolean;
  /** CSS px from the middle of the mark. */
  gap: number;
  /** The edges that meet at it. */
  edges: Ref[];
}

export interface MarkPick {
  /** How the mark was read: a closed loop, an open line, or a single tap. */
  shape: "loop" | "line" | "tap";
  /**
   * What the mark selects by itself (window semantics): edges wholly inside a
   * loop or drawn along by a line, corners inside a loop that no selected
   * edge ends at, faces wholly inside a loop, the edge or corner under a tap.
   * Usually empty for a doodle on a face: that marks a spot (`spot`).
   */
  selected: Ref[];
  /** Edges the mark covers or is near, likeliest first. */
  edges: MarkEdge[];
  /** Corners in or near the mark: enclosed first, then nearest. */
  corners: MarkCorner[];
  /** Faces under the mark, most covered first; `share` is the part of the mark on each (0..1). */
  faces: { ref: Ref; share: number }[];
  /**
   * Where on the model the mark is: the surface point under its middle, and
   * how big it was drawn there. "A hole here" goes at this point, not at the
   * centre of the face. Absent when the middle of the mark is over empty space.
   */
  spot?: MarkPlace;
  /**
   * The stroke as drawn, in model space (mm): each point where it lies on the model, or at the depth of
   * the stroke's points that did, where it was drawn over empty space. The drawing follows the view with
   * it when the camera moves, instead of staying where it was on the screen.
   */
  path?: Vec3[];
}

export interface MarkPlace {
  /** The face under the middle of the mark, when the surface there is a B-rep face. */
  face?: Ref;
  /** The surface point under the middle of the mark (model space, mm). */
  point: Vec3;
  normal?: Vec3;
  /** A loop: its diameter on the surface. A line: its length. Absent for a tap. */
  size?: number;
  /** A line: where it starts and ends on the surface. */
  from?: Vec3;
  to?: Vec3;
  /** The drawn line where it lies on the same face as the middle (model space): how far it reaches, each way. */
  outline?: Vec3[];
  /**
   * How thick the material is under the middle of the mark, straight in from the surface (mm): the wall
   * a cut "here" goes through. Absent when the view cannot tell (no normal, an open surface).
   */
  thickness?: number;
}

export interface SurfaceAt {
  face?: Ref;
  point: Vec3;
  normal?: Vec3;
}

export interface StrokeScene {
  /** The front-most surface at a screen point (its face, the point on it), or null over empty space. */
  surfaceAt?(x: number, y: number): SurfaceAt | null;
  /** Whether the body-space point (x, y, z), seen at screen (sx, sy), is behind something opaque. */
  hidden?(body: ViewBody, x: number, y: number, z: number, sx: number, sy: number): boolean;
  /** How far the material goes in from `point` against the outward `normal` before it ends (mm), or null. */
  thicknessAt?(point: Vec3, normal: Vec3): number | null;
}

/** A scribble is never exact: this far from the line still counts (CSS px). */
export const MARK_REACH_PX = 12;
/** How far from the middle of a mark an edge or corner still counts as near it (CSS px). */
export const NEAR_PX = 40;
/** Shorter than this is a tap, not a drawing. */
const TAP_PX = 6;
/** Edge and mark sampling step. */
const STEP_PX = 4;
/** Less of an edge than this under the mark is a brush past it, not a pointer at it. */
const MIN_EDGE_PX = 8;
/** Window selection: this much of an edge's length, or of a face's visible area, inside a loop. */
const WINDOW_EDGE = 0.7;
const WINDOW_FACE = 0.85;
/** A line selects the edges at least this much of it runs along. */
const TRACE = 0.3;
/** A face smaller than this on screen (px²) is too small to judge by area. */
const MIN_FACE_AREA = 150;
/** Two edge ends closer than this (mm) meet at the same corner. */
const SAME_POINT_MM = 1e-3;
const MAX_EDGES = 8, MAX_CORNERS = 6, MAX_FACES = 4, FACE_SAMPLES = 32;

export const EMPTY_MARK: MarkPick = { shape: "tap", selected: [], edges: [], corners: [], faces: [] };

const dist = (a: ScreenPoint, b: ScreenPoint) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const d3 = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;

/** The point of segment a-b nearest to (px, py): its distance and where along the segment it is (0..1). */
function toSegment(px: number, py: number, a: ScreenPoint, b: ScreenPoint): { d: number; t: number } {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / len2)) : 0;
  return { d: Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy)), t };
}

function inPolygon(px: number, py: number, poly: readonly ScreenPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** The mark as a region of the screen. */
export function readStroke(stroke: readonly ScreenPoint[]): {
  shape: MarkPick["shape"];
  /** Inside a loop; within reach of a line or tap. */
  near(x: number, y: number): boolean;
  /** Points to ask "which face is here" at. */
  samples: ScreenPoint[];
  /** The middle of the mark: a loop's centroid, a line's halfway point, the tap. */
  middle: ScreenPoint;
  /** Evenly spaced points of the drawn line itself, in drawing order. */
  outline: ScreenPoint[];
} {
  const pts = stroke.filter((p) => Number.isFinite(p[0] + p[1]));
  let length = 0;
  for (let i = 1; i < pts.length; i++) length += dist(pts[i - 1], pts[i]);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of pts) {
    minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  const inBounds = (x: number, y: number) => x >= minX - MARK_REACH_PX && x <= maxX + MARK_REACH_PX && y >= minY - MARK_REACH_PX && y <= maxY + MARK_REACH_PX;
  const nearLine = (x: number, y: number) => {
    if (pts.length === 1) return dist([x, y], pts[0]) <= MARK_REACH_PX;
    for (let i = 1; i < pts.length; i++) if (toSegment(x, y, pts[i - 1], pts[i]).d <= MARK_REACH_PX) return true;
    return false;
  };
  if (!pts.length) return { shape: "tap", near: () => false, samples: [], middle: [NaN, NaN], outline: [] };
  if (length < TAP_PX) return { shape: "tap", near: (x, y) => inBounds(x, y) && nearLine(x, y), samples: [pts[0]], middle: pts[0], outline: [pts[0]] };
  // A loop comes back to where it started (people rarely close it exactly) and encloses some area.
  // Small ones count (a hole doodled as a 15 px ring), and long thin ones (a loop round one edge);
  // only a line scribbled back over itself, which is flat, is not a loop.
  const w = maxX - minX, h = maxY - minY;
  const loop = length > 30 && dist(pts[0], pts[pts.length - 1]) < Math.max(10, length * 0.25) && Math.min(w, h) > 8 && Math.min(w, h) > 0.1 * Math.max(w, h);
  // Evenly spaced points of the mark.
  const outline: ScreenPoint[] = [pts[0]];
  const every = Math.max(STEP_PX, length / FACE_SAMPLES);
  let carried = 0;
  for (let i = 1; i < pts.length; i++) {
    const seg = dist(pts[i - 1], pts[i]);
    for (let d = every - carried; d <= seg; d += every) outline.push([pts[i - 1][0] + ((pts[i][0] - pts[i - 1][0]) * d) / seg, pts[i - 1][1] + ((pts[i][1] - pts[i - 1][1]) * d) / seg]);
    carried = (carried + seg) % every;
  }
  if (!loop) return { shape: "line", near: (x, y) => inBounds(x, y) && nearLine(x, y), samples: outline, middle: outline[outline.length >> 1], outline };
  // What a loop means is mostly what is inside it: sample towards its middle as well.
  const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length, cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const inner: ScreenPoint[] = [[cx, cy], ...outline.filter((_, i) => i % 2 === 0).map((p): ScreenPoint => [(p[0] + cx) / 2, (p[1] + cy) / 2])];
  return { shape: "loop", near: (x, y) => inBounds(x, y) && inPolygon(x, y, pts), samples: [...inner, ...outline.filter((_, i) => i % 2 === 1)], middle: [cx, cy], outline };
}

interface EdgeCand {
  body: BoxBody;
  ref: Ref;
  /** The edge on screen, with each piece's ends in body space. */
  segs: { a: ScreenPoint; b: ScreenPoint; pa: Vec3; pb: Vec3 }[];
  /** On-screen length, and how much of it the mark covers (CSS px). */
  total: number;
  covered: number;
  /** Covered points, body space: where to ask whether the edge is hidden. */
  hits: Vec3[];
  /** Nearest point to the middle of the mark: distance (CSS px) and where it is (body space). */
  gap: number;
  gapAt: Vec3 | null;
  length: number;
  dir: Vec3 | null;
  along: number;
}

export function strokeSelect(bodies: readonly BoxBody[], stroke: readonly ScreenPoint[], scene: StrokeScene = {}): MarkPick {
  const mark = readStroke(stroke);
  if (!mark.outline.length) return EMPTY_MARK;
  const [mx, my] = mark.middle;
  /** Hidden at every probe: on the far side of the part. One visible probe keeps it (a boss may hide part of an edge). */
  const hiddenAll = (b: BoxBody, probes: readonly Vec3[]) =>
    !!scene.hidden &&
    probes.length > 0 &&
    probes.every((p) => {
      // Ask at the pixel the point really projects to: under perspective, halfway along a piece on
      // screen is not halfway along it in space, and a ray aimed elsewhere finds the edge's own faces.
      const [sx, sy] = b.project(p[0], p[1], p[2]);
      return Number.isNaN(sx + sy) || scene.hidden!(b.body, p[0], p[1], p[2], sx, sy);
    });

  // ---- edges: what the mark covers, and what it is near
  const cands: EdgeCand[] = [];
  for (const b of bodies) {
    for (const e of b.body.edges ?? []) {
      const p = e.points;
      const c: EdgeCand = { body: b, ref: e.ref, segs: [], total: 0, covered: 0, hits: [], gap: Infinity, gapAt: null, length: 0, dir: null, along: 0 };
      let prevQ: ScreenPoint | null = null, prevP: Vec3 | null = null;
      for (let i = 0; i + 2 < p.length; i += 3) {
        const P: Vec3 = [p[i], p[i + 1], p[i + 2]];
        if (prevP) c.length += d3(prevP, P);
        const q = b.project(P[0], P[1], P[2]);
        if (Number.isNaN(q[0] + q[1])) {
          prevQ = null;
          prevP = P;
          continue;
        }
        if (prevQ && prevP) {
          c.segs.push({ a: prevQ, b: q, pa: prevP, pb: P });
          const seg = dist(prevQ, q);
          const steps = Math.min(200, Math.max(1, Math.ceil(seg / STEP_PX)));
          for (let s = 0; s < steps; s++) {
            const t = (s + 0.5) / steps;
            c.total += seg / steps;
            if (!mark.near(prevQ[0] + (q[0] - prevQ[0]) * t, prevQ[1] + (q[1] - prevQ[1]) * t)) continue;
            c.covered += seg / steps;
            c.hits.push(lerp(prevP, P, t));
          }
          const n = toSegment(mx, my, prevQ, q);
          if (n.d < c.gap) {
            c.gap = n.d;
            c.gapAt = lerp(prevP, P, n.t);
          }
        }
        prevQ = q;
        prevP = P;
      }
      if (!c.total || (c.covered < MIN_EDGE_PX && c.gap > NEAR_PX)) continue;
      // A straight edge is as long as the line between its ends.
      const n = Math.floor(p.length / 3);
      if (n >= 2 && c.length > 0) {
        const first: Vec3 = [p[0], p[1], p[2]], last: Vec3 = [p[(n - 1) * 3], p[(n - 1) * 3 + 1], p[(n - 1) * 3 + 2]];
        const chord = d3(first, last);
        if (chord >= c.length * 0.999) c.dir = [(last[0] - first[0]) / chord, (last[1] - first[1]) / chord, (last[2] - first[2]) / chord];
      }
      cands.push(c);
    }
  }
  // Edges the mark covers are checked where it covers them; edges it is only near, nearest first, at their nearest point.
  const visible: EdgeCand[] = [];
  const nearOnly = cands.filter((c) => c.covered < MIN_EDGE_PX).sort((a, b) => a.gap - b.gap);
  for (const c of cands) {
    if (c.covered < MIN_EDGE_PX) continue;
    const probes = [c.hits[c.hits.length >> 2], c.hits[c.hits.length >> 1], c.hits[(c.hits.length * 3) >> 2]];
    if (!hiddenAll(c.body, probes)) visible.push(c);
  }
  let nearKept = 0;
  for (const c of nearOnly) {
    if (nearKept >= MAX_EDGES) break;
    if (c.gapAt && hiddenAll(c.body, [c.gapAt])) continue;
    visible.push(c);
    nearKept++;
  }
  // A line means the edges it runs along: each point of it goes to the nearest edge within reach,
  // so of two edges a few pixels apart (a shell's wall) the one drawn on wins, and a line along a
  // chain of edges counts for each of them.
  if (mark.shape === "line") {
    const counts = new Map<EdgeCand, number>();
    for (const [x, y] of mark.outline) {
      let best: EdgeCand | null = null, bestD = MARK_REACH_PX;
      for (const c of visible) {
        if (c.covered < MIN_EDGE_PX) continue;
        for (const s of c.segs) {
          const d = toSegment(x, y, s.a, s.b).d;
          if (d < bestD) {
            bestD = d;
            best = c;
          }
        }
      }
      if (best) counts.set(best, (counts.get(best) ?? 0) + 1);
    }
    for (const [c, k] of counts) c.along = k / mark.outline.length;
  }
  const order = (a: EdgeCand, b: EdgeCand) =>
    mark.shape === "loop"
      ? b.covered / b.total - a.covered / a.total || a.gap - b.gap
      : mark.shape === "line"
        ? b.along - a.along || a.gap - b.gap
        : a.gap - b.gap;
  visible.sort(order);

  // ---- corners
  const corners: MarkCorner[] = [];
  for (const b of bodies) {
    const ends = new Map<string, Ref[]>();
    const key = (x: number, y: number, z: number) => `${Math.round(x / SAME_POINT_MM)},${Math.round(y / SAME_POINT_MM)},${Math.round(z / SAME_POINT_MM)}`;
    for (const e of b.body.edges ?? []) {
      const p = e.points, n = Math.floor(p.length / 3);
      if (n < 2) continue;
      const l = (n - 1) * 3;
      const k0 = key(p[0], p[1], p[2]), k1 = key(p[l], p[l + 1], p[l + 2]);
      if (k0 === k1) continue; // a closed edge (a hole's rim) has no corner of its own
      for (const k of [k0, k1]) ends.set(k, [...(ends.get(k) ?? []), e.ref]);
    }
    for (const v of b.vertices?.() ?? []) {
      const [x, y] = b.project(v.point[0], v.point[1], v.point[2]);
      if (Number.isNaN(x + y)) continue;
      const gap = Math.hypot(x - mx, y - my);
      const enclosed = mark.shape === "loop" ? mark.near(x, y) : mark.shape === "tap" ? gap <= MARK_REACH_PX : false;
      if (!enclosed && gap > NEAR_PX) continue;
      if (scene.hidden?.(b.body, v.point[0], v.point[1], v.point[2], x, y)) continue;
      corners.push({ ref: v.ref, enclosed, gap: round(gap, 1), edges: ends.get(key(v.point[0], v.point[1], v.point[2])) ?? [] });
    }
  }
  corners.sort((a, b) => Number(b.enclosed) - Number(a.enclosed) || a.gap - b.gap);

  // ---- faces under the mark, and the spot
  const counts = new Map<Ref, number>();
  let spot: MarkPlace | undefined;
  if (scene.surfaceAt) {
    for (const [x, y] of mark.samples) {
      const f = scene.surfaceAt(x, y)?.face;
      if (f) counts.set(f, (counts.get(f) ?? 0) + 1);
    }
    const mid = scene.surfaceAt(mx, my);
    if (mid) {
      spot = { ...(mid.face ? { face: mid.face } : {}), point: mid.point, ...(mid.normal ? { normal: mid.normal } : {}) };
      // The drawn line where it lies on the same surface as its middle: off the part's edge it says nothing about size.
      const on = mark.outline.map(([x, y]) => scene.surfaceAt!(x, y)).filter((s): s is SurfaceAt => !!s && s.face === mid.face).map((s) => s.point);
      if (on.length >= 2) spot.outline = on;
      const t = mid.normal && scene.thicknessAt?.(mid.point, mid.normal);
      if (t && Number.isFinite(t)) spot.thickness = round(t, 2);
      if (mark.shape === "loop" && on.length >= 3) spot.size = (2 * on.reduce((s, p) => s + d3(p, mid.point), 0)) / on.length;
      if (mark.shape === "line" && on.length >= 2) {
        spot.from = on[0];
        spot.to = on[on.length - 1];
        spot.size = d3(spot.from, spot.to);
      }
    }
  }
  const faces = [...counts].map(([ref, n]) => ({ ref, share: round(n / mark.samples.length, 2) })).sort((a, b) => b.share - a.share);

  // ---- what the mark selects by itself
  const selected: Ref[] = [];
  if (mark.shape === "loop") {
    const edges = visible.filter((c) => c.covered >= MIN_EDGE_PX && c.covered / c.total >= WINDOW_EDGE).map((c) => c.ref);
    selected.push(...edges);
    // A corner at the end of a selected edge is part of that edge, not a second thing selected.
    selected.push(...corners.filter((c) => c.enclosed && !c.edges.some((e) => edges.includes(e))).map((c) => c.ref));
    selected.push(...windowFaces(bodies, mark.near, scene));
  } else if (mark.shape === "line") {
    selected.push(...visible.filter((c) => c.along >= TRACE).map((c) => c.ref));
  } else {
    // A tap on a corner means the corner; else the edge right under it; else only the spot.
    const corner = corners.find((c) => c.gap <= MARK_REACH_PX / 2);
    const edge = visible.find((c) => c.gap <= MARK_REACH_PX / 2);
    if (corner) selected.push(corner.ref);
    else if (edge) selected.push(edge.ref);
  }

  return {
    shape: mark.shape,
    selected: [...new Set(selected)],
    edges: visible.slice(0, MAX_EDGES).map((c) => ({
      ref: c.ref,
      inside: round(c.covered / c.total, 2),
      along: round(c.along, 2),
      gap: round(c.gap, 1),
      length: round(c.length, 2),
      dir: c.dir && [round(c.dir[0], 3), round(c.dir[1], 3), round(c.dir[2], 3)],
    })),
    corners: corners.slice(0, MAX_CORNERS),
    faces: faces.slice(0, MAX_FACES),
    ...(spot ? { spot } : {}),
  };
}

/** Faces whose visible area is (nearly) all inside the loop: window selection of faces. */
function windowFaces(bodies: readonly BoxBody[], inside: (x: number, y: number) => boolean, scene: StrokeScene): Ref[] {
  const out: Ref[] = [];
  for (const b of bodies) {
    const idx = b.body.indices;
    const sc = b.screen;
    for (const f of b.body.faces ?? []) {
      let all = 0, inArea = 0, probeArea = 0;
      let probe: ScreenPoint | null = null;
      for (let t = f.start / 3; t < (f.start + f.count) / 3; t++) {
        if (!b.facing(t)) continue;
        const i0 = idx[t * 3] * 2, i1 = idx[t * 3 + 1] * 2, i2 = idx[t * 3 + 2] * 2;
        const ax = sc[i0], ay = sc[i0 + 1], bx = sc[i1], by = sc[i1 + 1], cx = sc[i2], cy = sc[i2 + 1];
        if (Number.isNaN(ax + ay + bx + by + cx + cy)) continue;
        const area = Math.abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)) / 2;
        if (!area) continue;
        all += area;
        const gx = (ax + bx + cx) / 3, gy = (ay + by + cy) / 3;
        if (!inside(gx, gy)) continue;
        inArea += area;
        if (area > probeArea) {
          probeArea = area;
          probe = [gx, gy];
        }
      }
      if (all < MIN_FACE_AREA || inArea / all < WINDOW_FACE) continue;
      // Facing the camera is not the same as in view: another part of the model may be in front of it.
      if (scene.surfaceAt && probe && scene.surfaceAt(probe[0], probe[1])?.face !== f.ref) continue;
      out.push(f.ref);
    }
  }
  return out;
}
