/**
 * Connector frames. A connector is a point and two axes on a part:
 * Z is the mate axis (what a revolute spins around, what a slider travels
 * along) and X lines up rotation about that axis. The part stores the frame
 * in its own coordinates; the assembly transform puts it in the world.
 *
 * The second face of a mate is stored with Z reversed. Aligning the two Z
 * axes then puts the faces against each other instead of back to back.
 */
export type V3 = [number, number, number];

export interface ConnectorFrame {
  origin: V3;
  x: V3;
  z: V3;
}

/** What regeneration reports about a face. Enough to invent a connector. */
export interface FaceFrameSource {
  ref?: string;
  /** Kernel surface name: "plane", "cylinder", "sphere", … */
  type?: string;
  origin?: V3;
  normal?: V3;
  axis?: { origin: V3; dir: V3 } | null;
  radius?: number | null;
}

/** A boundary curve of a part, in the part's coordinates. */
export interface SnapEdge {
  ref: string;
  points: ArrayLike<number>;
}

/** Where a connector chose to sit. */
export type SnapKind = "center" | "edge" | "vertex" | "circle";

export const SNAP_LABEL: Record<SnapKind, string> = {
  center: "the face center",
  edge: "an edge midpoint",
  vertex: "a corner",
  circle: "a circle center",
};

/** Short form drawn next to the connector while it is being placed. */
export const SNAP_SHORT: Record<SnapKind, string> = {
  center: "center",
  edge: "edge",
  vertex: "corner",
  circle: "circle",
};

export interface SnappedConnector {
  frame: ConnectorFrame;
  snap: SnapKind;
  /** The edge an edge, corner or circle snap used, and which end for a corner: with the face, enough to find the spot again after a design change (F22). */
  edge?: string;
  end?: 0 | 1;
}

export interface StoredConnector {
  id: string;
  instance: string;
  origin: V3;
  x_axis: V3;
  z_axis: V3;
}

export type TriadRole = "joint" | "a" | "b";

export interface TriadDraw {
  id: string;
  frame: ConnectorFrame;
  role: TriadRole;
  /** Still being chosen: drawn lighter than a mate that is already applied. */
  pending: boolean;
  selected: boolean;
  error: boolean;
  label: string;
  /** How many other markers share this spot; the label steps aside by this many. */
  nudge: number;
}

export interface MateWorld {
  id: string;
  name: string;
  /** World frame. Null when that instance is hidden. */
  a: ConnectorFrame | null;
  b: ConnectorFrame | null;
  suppressed?: boolean;
  status?: string;
  selected?: boolean;
}

export interface PendingMarker {
  id: string;
  frame: ConnectorFrame;
  role: "a" | "b";
  label: string;
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
/** The part of `v` perpendicular to a unit axis. */
const reject = (v: V3, axis: V3): V3 => sub(v, scale(axis, dot(v, axis)));

export function normalize(v: V3): V3 | null {
  const n = Math.hypot(v[0], v[1], v[2]);
  if (n < 1e-12) return null;
  return [v[0] / n, v[1] / n, v[2] / n];
}

/** A unit vector perpendicular to `z`, stable for axis-aligned directions. */
function perpendicular(z: V3): V3 | null {
  const ref: V3 = Math.abs(z[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const c: V3 = [ref[1] * z[2] - ref[2] * z[1], ref[2] * z[0] - ref[0] * z[2], ref[0] * z[1] - ref[1] * z[0]];
  return normalize(c);
}

/** A frame whose Z is `z` and whose X follows `xHint` when that stays on the face. */
function frameOn(z: V3, origin: V3, xHint?: V3): ConnectorFrame | null {
  const zn = normalize(z);
  if (!zn) return null;
  const hinted = xHint ? normalize(reject(xHint, zn)) : null;
  const x = hinted ?? perpendicular(zn);
  if (!x) return null;
  return { origin, x, z: zn };
}

/**
 * Connector for a face, in the part's coordinates. `at` is where the pointer
 * hit, also in part coordinates: a planar connector sits at that point on the
 * face, and a round face keeps the hit's position along its axis. Without a
 * hit, the face's own origin is used.
 */
export function inferConnectorAt(face: FaceFrameSource, at: V3 | null): ConnectorFrame | null {
  let origin: V3;
  let z: V3;
  if (face.axis) {
    const d = normalize(face.axis.dir);
    if (!d) return null;
    const seed = at ?? face.origin ?? face.axis.origin;
    const t = dot(sub(seed, face.axis.origin), d);
    origin = add(face.axis.origin, scale(d, t));
    z = d;
  } else if (face.normal) {
    const n = normalize(face.normal);
    if (!n) return null;
    if (at && face.origin) {
      const v = sub(at, face.origin);
      origin = sub(at, scale(n, dot(v, n)));
    } else origin = at ?? face.origin ?? [0, 0, 0];
    z = n;
  } else return null;
  return frameOn(z, origin);
}

const SNAP_RANK: Record<SnapKind, number> = { circle: 4, vertex: 3, edge: 2, center: 1 };

interface Target {
  kind: SnapKind;
  at: V3;
  xHint?: V3;
  edge?: string;
  end?: 0 | 1;
}

function samplesOf(points: ArrayLike<number>): V3[] {
  const out: V3[] = [];
  for (let i = 0; i + 2 < points.length; i += 3) out.push([points[i], points[i + 1], points[i + 2]]);
  return out;
}

/** Drop the repeated closing sample so a loop still has a real end. */
function openLoop(pts: V3[]): { pts: V3[]; closed: boolean } {
  if (pts.length >= 2 && dist(pts[0], pts[pts.length - 1]) < 0.05) return { pts: pts.slice(0, -1), closed: true };
  return { pts, closed: false };
}

/** Point halfway along the polyline, and the direction of the segment it sits on. */
function arcMid(pts: V3[]): { at: V3; dir: V3 } {
  let total = 0;
  const seg: number[] = [];
  for (let i = 1; i < pts.length; i++) {
    const d = dist(pts[i - 1], pts[i]);
    seg.push(d);
    total += d;
  }
  const end = sub(pts[pts.length - 1], pts[0]);
  if (total < 1e-9) return { at: pts[0], dir: end };
  let half = total / 2;
  for (let i = 0; i < seg.length; i++) {
    if (seg[i] >= half) {
      const t = seg[i] === 0 ? 0 : half / seg[i];
      return { at: add(pts[i], scale(sub(pts[i + 1], pts[i]), t)), dir: sub(pts[i + 1], pts[i]) };
    }
    half -= seg[i];
  }
  return { at: pts[pts.length - 1], dir: end };
}

/** Circle through three points, or null when they are colinear or the radius is absurd. */
function circumcircle(a: V3, b: V3, c: V3): { center: V3; radius: number } | null {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ab2 = dot(ab, ab);
  const ac2 = dot(ac, ac);
  const abac = dot(ab, ac);
  const det = ab2 * ac2 - abac * abac;
  if (Math.abs(det) < 1e-8) return null;
  const x = (ac2 * (ab2 / 2) - abac * (ac2 / 2)) / det;
  const y = (ab2 * (ac2 / 2) - abac * (ab2 / 2)) / det;
  const center = add(a, add(scale(ab, x), scale(ac, y)));
  const radius = dist(center, a);
  if (!Number.isFinite(radius) || radius < 1e-4 || radius > 1e5) return null;
  return { center, radius };
}

function asCircle(pts: V3[]): { center: V3; radius: number } | null {
  if (pts.length < 6) return null;
  const b = pts[Math.floor(pts.length / 3)];
  const c = pts[Math.floor((2 * pts.length) / 3)];
  const circle = circumcircle(pts[0], b, c);
  if (!circle) return null;
  const tol = Math.max(0.05, circle.radius * 0.02);
  for (const p of pts) if (Math.abs(dist(p, circle.center) - circle.radius) > tol) return null;
  return circle;
}

function faceName(ref: string): string {
  return ref.replace(/^face:/, "");
}

function edgeNames(ref: string): string[] {
  return ref.replace(/^edge:/, "").replace(/#\d+$/, "").split("|").filter(Boolean);
}

/** An edge bounds this face when its name says so, or, failing that, when it lies on the surface. */
function boundsFace(face: FaceFrameSource, edge: SnapEdge, pts: V3[], named: boolean): boolean {
  if (edge.ref.startsWith("thread:")) return false;
  if (face.ref && named) return edgeNames(edge.ref).includes(faceName(face.ref));
  if (face.axis && face.radius && face.type !== "plane") {
    const d = normalize(face.axis.dir);
    if (!d) return false;
    const tol = Math.max(0.15, Math.abs(face.radius) * 0.02);
    return pts.every((p) => {
      const radial = reject(sub(p, face.axis!.origin), d);
      return Math.abs(Math.hypot(radial[0], radial[1], radial[2]) - Math.abs(face.radius!)) <= tol;
    });
  }
  if (face.normal && face.origin) {
    const n = normalize(face.normal);
    if (!n) return false;
    return pts.every((p) => Math.abs(dot(sub(p, face.origin!), n)) <= 0.08);
  }
  return false;
}

function dedupe(targets: Target[]): Target[] {
  const out: Target[] = [];
  for (const t of targets) {
    const i = out.findIndex((e) => dist(e.at, t.at) <= 0.25);
    if (i < 0) out.push(t);
    else if (SNAP_RANK[t.kind] > SNAP_RANK[out[i].kind]) out[i] = t;
  }
  return out;
}

/**
 * The connector jumps to the nearest place a mate would actually use: the
 * face center, an edge midpoint, a corner, or the center of a circular edge.
 * Round faces keep that point on their axis. `at` is the pointer hit in part
 * coordinates; without one, the face center is used. An edge, corner or circle
 * wins only when the pointer is within `tol` of it (millimetres), so the
 * middle of a face stays on the center until the cursor comes up to a feature.
 */
export function snapConnector(face: FaceFrameSource, edges: readonly SnapEdge[], at: V3 | null, tol = Infinity): SnappedConnector | null {
  const t = snapTargets(face, edges);
  if (!t) return null;
  const { unique, z, project } = t;
  if (!unique.length) return null;
  const probe = at ? project(at) : null;
  let best = unique.find((u) => u.kind === "center") ?? unique[0];
  if (probe) {
    let bestD = Infinity;
    for (const u of unique) {
      const d = dist(probe, u.at);
      if (d < bestD - 1e-6 || (Math.abs(d - bestD) <= 1e-6 && SNAP_RANK[u.kind] > SNAP_RANK[best.kind])) {
        best = u;
        bestD = d;
      }
    }
    const center = unique.find((u) => u.kind === "center");
    // Far from every feature, the face center is the point a mate would use.
    if (center && best.kind !== "center" && bestD > tol) best = center;
  }
  const frame = frameOn(z, best.at, best.xHint);
  if (!frame) return null;
  return { frame, snap: best.kind, ...(best.edge ? { edge: best.edge } : {}), ...(best.end != null ? { end: best.end } : {}) };
}

/**
 * The connector a stored snap names, found again on the face as it is now
 * (F22): the same kind of spot on the same edge, or null when that edge or
 * spot no longer exists.
 */
export function snapAgain(face: FaceFrameSource, edges: readonly SnapEdge[], snap: SnapKind | undefined, edge?: string, end?: 0 | 1): SnappedConnector | null {
  const t = snapTargets(face, edges.filter((e) => !edge || e.ref === edge));
  if (!t) return null;
  const want = snap ?? "center";
  // Dedupe may have kept a stronger kind at the same spot; any target on that edge at the spot is the same point.
  const hit = t.all.find((u) => u.kind === want && (want === "center" || (u.edge === edge && (want !== "vertex" || u.end === end))));
  if (!hit) return null;
  const frame = frameOn(t.z, hit.at, hit.xHint);
  return frame ? { frame, snap: hit.kind, ...(hit.edge ? { edge: hit.edge } : {}), ...(hit.end != null ? { end: hit.end } : {}) } : null;
}

function snapTargets(face: FaceFrameSource, edges: readonly SnapEdge[]): { all: Target[]; unique: Target[]; z: V3; project: (p: V3) => V3 } | null {
  const spherical = face.type === "sphere" || face.type === "torus";
  const round = !!face.axis && face.type !== "plane" && !spherical;
  let z: V3;
  let project: (p: V3) => V3;
  if (spherical && face.axis) {
    z = face.axis.dir;
    const center = face.axis.origin;
    project = () => center;
  } else if (round && face.axis) {
    const d = normalize(face.axis.dir);
    if (!d) return null;
    z = d;
    const origin = face.axis.origin;
    project = (p) => add(origin, scale(d, dot(sub(p, origin), d)));
  } else if (face.normal) {
    const n = normalize(face.normal);
    if (!n) return null;
    z = n;
    const origin = face.origin ?? [0, 0, 0];
    project = (p) => sub(p, scale(n, dot(sub(p, origin), n)));
  } else return null;

  const named = edges.some((e) => face.ref && !e.ref.startsWith("thread:") && edgeNames(e.ref).includes(faceName(face.ref)));
  const targets: Target[] = [];
  const centerSeed = face.origin ?? face.axis?.origin;
  if (centerSeed) targets.push({ kind: "center", at: project(centerSeed) });

  if (!spherical) {
    for (const edge of edges) {
      const raw = samplesOf(edge.points);
      if (raw.length < 2 || !boundsFace(face, edge, raw, named)) continue;
      const { pts, closed } = openLoop(raw);
      if (pts.length < 2) continue;
      const circle = asCircle(pts);
      const mid = arcMid(pts);
      if (circle) targets.push({ kind: "circle", at: project(circle.center), edge: edge.ref });
      if (!circle || !closed) targets.push({ kind: "edge", at: project(mid.at), xHint: mid.dir, edge: edge.ref });
      if (!closed) {
        targets.push({ kind: "vertex", at: project(pts[0]), xHint: centerSeed ? sub(centerSeed, pts[0]) : undefined, edge: edge.ref, end: 0 });
        targets.push({ kind: "vertex", at: project(pts[pts.length - 1]), xHint: centerSeed ? sub(centerSeed, pts[pts.length - 1]) : undefined, edge: edge.ref, end: 1 });
      }
    }
  }
  return { all: targets, unique: dedupe(targets), z, project };
}

/** Z reversed, X kept. Turns a face-out connector into the side that meets the other face. */
export function flipZ(frame: ConnectorFrame): ConnectorFrame {
  return { origin: frame.origin, x: frame.x, z: [-frame.z[0], -frame.z[1], -frame.z[2]] };
}

/** Row-major rigid transform applied to a point. */
export function transformPoint(m: readonly number[], p: readonly number[]): V3 {
  return [0, 1, 2].map((i) => m[i * 4] * p[0] + m[i * 4 + 1] * p[1] + m[i * 4 + 2] * p[2] + m[i * 4 + 3]) as V3;
}

/** Inverse of a rigid row-major transform. */
export function invertRigid(m: readonly number[]): number[] {
  const r = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];
  const t = [m[3], m[7], m[11]];
  const ti = [0, 1, 2].map((i) => -(r[i * 3] * t[0] + r[i * 3 + 1] * t[1] + r[i * 3 + 2] * t[2]));
  return [r[0], r[1], r[2], ti[0], r[3], r[4], r[5], ti[1], r[6], r[7], r[8], ti[2], 0, 0, 0, 1];
}

/** Direction only: the translation is dropped. */
function transformDir(m: readonly number[], p: V3): V3 | null {
  return normalize([0, 1, 2].map((i) => m[i * 4] * p[0] + m[i * 4 + 1] * p[1] + m[i * 4 + 2] * p[2]) as V3);
}

/** `frame` lives on a part; `rowMajor` is that part's pose in the assembly. */
export function frameToWorld(frame: ConnectorFrame, rowMajor: readonly number[]): ConnectorFrame | null {
  const x = transformDir(rowMajor, frame.x);
  const z = transformDir(rowMajor, frame.z);
  if (!x || !z) return null;
  return { origin: transformPoint(rowMajor, frame.origin), x, z };
}

export function worldToPart(point: V3, rowMajor: readonly number[]): V3 {
  return transformPoint(invertRigid(rowMajor), point);
}

export function storedFromFrame(id: string, instance: string, frame: ConnectorFrame): StoredConnector {
  return { id, instance, origin: frame.origin, x_axis: frame.x, z_axis: frame.z };
}

/** True when two connectors occupy one spot and share a mate axis (either direction). */
export function samePose(a: ConnectorFrame, b: ConnectorFrame, originTol = 0.5): boolean {
  const d = Math.hypot(a.origin[0] - b.origin[0], a.origin[1] - b.origin[1], a.origin[2] - b.origin[2]);
  const za = normalize(a.z);
  const zb = normalize(b.z);
  if (!za || !zb) return false;
  return d <= originTol && Math.abs(dot(za, zb)) > 0.98;
}

export function transformsDiffer(a: readonly number[], b: readonly number[], tol = 1e-4): boolean {
  if (a.length !== b.length) return true;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > tol) return true;
  return false;
}

const FAILED = new Set(["unsatisfied", "invalid"]);

/**
 * Markers to draw. A solved mate whose connectors already meet is one joint;
 * a mate that has not met yet shows both ends, so a conflict is visible.
 * Pending picks and the landing preview are added after, and a preview that
 * lands on a marker already there is left out.
 */
export function collectMateTriads(opts: {
  mates: readonly MateWorld[];
  pending?: readonly PendingMarker[];
  preview?: { a: ConnectorFrame; b: ConnectorFrame } | null;
}): TriadDraw[] {
  const draws: TriadDraw[] = [];
  const push = (d: Omit<TriadDraw, "nudge">, skipIfPresent: boolean) => {
    const present = draws.filter((e) => samePose(e.frame, d.frame)).length;
    if (skipIfPresent && present) return;
    draws.push({ ...d, nudge: present });
  };
  const addPair = (
    id: string,
    name: string,
    a: ConnectorFrame | null,
    b: ConnectorFrame | null,
    flags: { pending: boolean; selected: boolean; error: boolean },
    skipIfPresent: boolean,
  ) => {
    if (a && b && samePose(a, b)) push({ id, frame: a, role: "joint", label: name, ...flags }, skipIfPresent);
    else {
      if (a) push({ id: `${id}:a`, frame: a, role: "a", label: `${name} A`, ...flags }, skipIfPresent);
      if (b) push({ id: `${id}:b`, frame: b, role: "b", label: `${name} B`, ...flags }, skipIfPresent);
    }
  };
  for (const m of opts.mates) {
    if (m.suppressed || (!m.a && !m.b)) continue;
    addPair(m.id, m.name, m.a, m.b, { pending: false, selected: !!m.selected, error: FAILED.has(m.status ?? "") }, false);
  }
  for (const p of opts.pending ?? []) {
    push({ id: p.id, frame: p.frame, role: p.role, label: p.label, pending: true, selected: false, error: false }, false);
  }
  if (opts.preview) addPair("preview", "Preview", opts.preview.a, opts.preview.b, { pending: true, selected: false, error: false }, true);
  return draws;
}
