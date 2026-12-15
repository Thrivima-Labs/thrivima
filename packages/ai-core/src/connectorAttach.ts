/**
 * Connectors attached to geometry, resolved one way for everyone (F22,
 * R5F-01/02/04). A connector made on a face or edge keeps the recipe it was
 * made from in `connector.attach`; each time its part regenerates, the recipe
 * is followed on the new geometry. The Assembly tab (apps/web
 * tabs/assembly/connectorAttach.ts) and the agents' assembly tools (MCP and
 * the in-app assistant, docEngine.ts) both call `resolveAttach` here, so a
 * connector an agent made lands exactly where the app finds it again.
 *
 * Recipe (`ConnectorAttach`, additive; old documents keep their meaning):
 *   ref    the face or edge ("face:…", "edge:…");
 *   snap   where on a face: centre (default), an edge midpoint, a corner or a
 *          circle's centre, with `edge` and `end` naming which;
 *   offset along the connector's own X, Y, Z (mm), before the flip;
 *   x      reference direction for X, in the part's coordinates: X is this
 *          direction turned into the plane at right angles to Z. Without it X
 *          is the snap's own (an edge's direction, or a fixed rule from Z);
 *   flip   Z reversed (X kept): the second face of a face-to-face mate.
 *
 * Snapping mirrors apps/web tabs/mateFrame.ts `snapAgain` exactly (same
 * targets, same order, same tolerances); the round-trip tests in both
 * packages hold them together. Pure: no kernel, no DOM.
 */
export type V3 = [number, number, number];

export type SnapKind = "center" | "edge" | "vertex" | "circle";

export interface ConnectorAttach {
  ref: string;
  snap?: SnapKind;
  edge?: string;
  end?: 0 | 1;
  flip?: boolean;
  /** Along the connector's own X, Y, Z (mm), before the flip. */
  offset?: V3;
  /** Reference direction for X in part coordinates (R5F-02): X = this, made perpendicular to Z. */
  x?: V3;
}

export interface AttachedLike {
  origin: readonly number[];
  x_axis: readonly number[];
  z_axis: readonly number[];
  ref?: string;
  attach?: ConnectorAttach;
}

/** A face as the regenerate reports it. */
export interface AttachFace {
  ref?: string;
  type?: string;
  origin?: readonly number[];
  normal?: readonly number[];
  axis?: { origin: readonly number[]; dir: readonly number[] } | null;
  radius?: number | null;
}
export interface AttachEdge {
  ref: string;
  points: ArrayLike<number>;
}
/** A part's rebuilt geometry: the app's RegenBody (`faceInfo`) and ai-core's BodyView (`faces`) both fit. */
export interface AttachBody {
  faceInfo?: readonly AttachFace[];
  faces?: readonly AttachFace[];
  edges?: readonly { ref: string; points?: ArrayLike<number> }[];
}

export interface Frame {
  origin: V3;
  x: V3;
  z: V3;
}

export type Resolved = { frame: Frame; state: "ok" } | { state: "lost" } | { state: "unattached" };

// ------------------------------------------------------------------ vectors

const sub = (a: readonly number[], b: readonly number[]): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: readonly number[], b: readonly number[]): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: readonly number[], s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: readonly number[], b: readonly number[]): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dist = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const reject = (v: readonly number[], axis: readonly number[]): V3 => sub(v, scale(axis, dot(v, axis)));

function normalize(v: readonly number[]): V3 | null {
  const n = Math.hypot(v[0], v[1], v[2]);
  if (n < 1e-12) return null;
  return [v[0] / n, v[1] / n, v[2] / n];
}
function norm(v: readonly number[]): V3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/** A unit vector perpendicular to `z`, stable for axis-aligned directions (the app's and the agents' default X). */
function perpendicular(z: readonly number[]): V3 | null {
  const ref: V3 = Math.abs(z[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  return normalize(cross(ref, z));
}

function frameOn(z: readonly number[], origin: V3, xHint?: readonly number[]): Frame | null {
  const zn = normalize(z);
  if (!zn) return null;
  const hinted = xHint ? normalize(reject(xHint, zn)) : null;
  const x = hinted ?? perpendicular(zn);
  if (!x) return null;
  return { origin, x, z: zn };
}

// ------------------------------------------------------------------ edges

/** A circle's or arc's centre with its axis, else a straight edge's middle pointing along it (the app's `connectorOnEdge`). */
export function frameOnEdgePoints(points: ArrayLike<number>): (Frame & { circular: boolean }) | null {
  const n = Math.floor(points.length / 3);
  if (n < 2) return null;
  const at = (i: number): V3 => [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]];
  const first = at(0), last = at(n - 1);
  if (n >= 3) {
    const p0 = at(0), p1 = at(Math.floor(n / 3)), p2 = at(Math.floor((2 * n) / 3));
    const a = sub(p1, p0), b = sub(p2, p0);
    const axb = cross(a, b);
    const l2 = dot(axb, axb);
    const size = Math.max(Math.hypot(...a), Math.hypot(...b));
    if (l2 > 1e-12 * size ** 4) {
      const t1 = cross(axb, a), t2 = cross(b, axb);
      const k1 = dot(b, b) / (2 * l2), k2 = dot(a, a) / (2 * l2);
      const c: V3 = [p0[0] + t1[0] * k1 + t2[0] * k2, p0[1] + t1[1] * k1 + t2[1] * k2, p0[2] + t1[2] * k1 + t2[2] * k2];
      const r = Math.hypot(...sub(p0, c));
      let round = r > 0;
      for (let i = 0; i < n && round; i++) round = Math.abs(Math.hypot(...sub(at(i), c)) - r) <= Math.max(1e-6, r * 0.02);
      if (round) return { origin: c, z: norm(axb), x: norm(sub(p0, c)), circular: true };
    }
  }
  const d = sub(last, first);
  if (Math.hypot(...d) < 1e-9) return null;
  const z = norm(d);
  const ref: V3 = Math.abs(z[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  return { origin: [(first[0] + last[0]) / 2, (first[1] + last[1]) / 2, (first[2] + last[2]) / 2], z, x: norm(cross(ref, z)), circular: false };
}

// ------------------------------------------------------------------ face snaps (mateFrame.ts)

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

function openLoop(pts: V3[]): { pts: V3[]; closed: boolean } {
  if (pts.length >= 2 && dist(pts[0], pts[pts.length - 1]) < 0.05) return { pts: pts.slice(0, -1), closed: true };
  return { pts, closed: false };
}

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

const faceName = (ref: string) => ref.replace(/^face:/, "");
const edgeNames = (ref: string) => ref.replace(/^edge:/, "").replace(/#\d+$/, "").split("|").filter(Boolean);

function boundsFace(face: AttachFace, edge: AttachEdge, pts: V3[], named: boolean): boolean {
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

function snapTargets(face: AttachFace, edges: readonly AttachEdge[]): { all: Target[]; z: V3 } | null {
  const spherical = face.type === "sphere" || face.type === "torus";
  const round = !!face.axis && face.type !== "plane" && !spherical;
  let z: V3;
  let project: (p: readonly number[]) => V3;
  if (spherical && face.axis) {
    z = [...face.axis.dir] as V3;
    const center = [...face.axis.origin] as V3;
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
  return { all: targets, z };
}

/** The spot a stored snap names, found again on the face as it is now; null when that edge or spot is gone. */
export function snapOnFace(face: AttachFace, edges: readonly AttachEdge[], snap: SnapKind | undefined, edge?: string, end?: 0 | 1): Frame | null {
  const t = snapTargets(face, edges.filter((e) => !edge || e.ref === edge));
  if (!t) return null;
  const want = snap ?? "center";
  const hit = t.all.find((u) => u.kind === want && (want === "center" || (u.edge === edge && (want !== "vertex" || u.end === end))));
  if (!hit) return null;
  return frameOn(t.z, hit.at, hit.xHint);
}

// ------------------------------------------------------------------ resolving

/** The recipe a connector carries: its `attach`, or a bare `ref` (older MCP connectors) read with the default rules. */
export const attachOf = (c: AttachedLike): ConnectorAttach | null => c.attach ?? (c.ref ? { ref: c.ref } : null);

/**
 * The connector's frame on `body` as it is now: the face or edge, its snap,
 * the offset, the X reference and the flip, in that order.
 */
export function resolveAttach(c: AttachedLike, body: AttachBody | undefined | null): Resolved {
  const attach = attachOf(c);
  if (!attach) return { state: "unattached" };
  if (!body) return { state: "lost" };
  let frame: Frame | null = null;
  const edges = (body.edges ?? []).filter((e): e is AttachEdge => !!e.points);
  if (attach.ref.startsWith("edge:") || attach.ref.startsWith("thread:")) {
    const e = edges.find((x) => x.ref === attach.ref);
    const ce = e ? frameOnEdgePoints(e.points) : null;
    if (ce) frame = { origin: ce.origin, x: ce.x, z: ce.z };
  } else {
    const face = (body.faceInfo ?? body.faces ?? []).find((f) => f.ref === attach.ref);
    frame = face ? snapOnFace(face, edges, attach.snap, attach.edge, attach.end) : null;
  }
  if (!frame) return { state: "lost" };
  const o = c.attach?.offset;
  if (o && (o[0] || o[1] || o[2])) {
    const { x, z } = frame;
    const y = cross(z, x);
    const f0 = frame;
    frame = { ...frame, origin: [0, 1, 2].map((k) => f0.origin[k] + x[k] * o[0] + y[k] * o[1] + z[k] * o[2]) as V3 };
  }
  const hint = c.attach?.x;
  if (hint) {
    const x = normalize(reject(hint, frame.z));
    if (x) frame = { ...frame, x };
  }
  // A bare ref keeps whichever way the stored Z points.
  const flip = c.attach ? !!attach.flip : dot(frame.z, c.z_axis) < 0;
  if (flip) frame = { origin: frame.origin, x: frame.x, z: [-frame.z[0], -frame.z[1], -frame.z[2]] };
  return { frame, state: "ok" };
}

/** Whether a found frame differs from the stored one by more than rounding. */
export function frameDiffers(c: Pick<AttachedLike, "origin" | "x_axis" | "z_axis">, f: Frame, eps = 1e-6): boolean {
  const d = (a: readonly number[], b: readonly number[]) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
  return d(c.origin, f.origin) > eps * 100 || d(c.x_axis, f.x) > eps || d(c.z_axis, f.z) > eps;
}

/**
 * The recipe completed so it reproduces the stored orientation, for
 * connectors whose recipe lost it (documents an older MCP `add_mate` wrote,
 * R5F-01/02): when the found Z lies on the stored Z's line but points the
 * other way, the flip is recorded; when Z agrees but X does not, the stored X
 * becomes the X reference. Null when the recipe already agrees, or when the
 * geometry turned (Z off the stored line), which is a real design change.
 */
export function repairedAttach(c: AttachedLike, found: Frame): ConnectorAttach | null {
  const attach = attachOf(c);
  if (!attach) return null;
  const zs = norm(c.z_axis);
  const along = dot(found.z, zs);
  if (Math.abs(along) < 1 - 1e-6) return null;
  let next: ConnectorAttach | null = null;
  if (along < 0) next = { ...attach, flip: !attach.flip };
  const z = along < 0 ? scale(found.z, -1) : found.z;
  const xs = normalize(reject(c.x_axis, z));
  if (xs && dist(xs, found.x) > 1e-6) next = { ...(next ?? attach), x: round6(xs) };
  if (next && !next.flip) delete next.flip;
  return next;
}

const r6 = (n: number) => Math.round(n * 1e6) / 1e6;
const round6 = (v: readonly number[]): V3 => [r6(v[0]), r6(v[1]), r6(v[2])];

export interface ConnectorChange<C> {
  connector: C;
  /** moved: the geometry moved or turned it; repaired: only the recipe was completed (orientation kept); lost: its face or edge is gone. */
  kind: "moved" | "repaired" | "lost";
  /** The recipe was completed to keep the stored orientation. */
  repaired?: boolean;
  /** How far the origin moved, mm. */
  moved_mm?: number;
}

/**
 * Every attached connector of an assembly followed onto its part as rebuilt
 * now (what the Assembly tab does each time a part regenerates), with
 * incomplete recipes repaired first. `bodyOf(instance)` gives the part's
 * geometry, undefined while it is not known (the connector is then left as
 * stored). Returns the connectors that change.
 */
export function followConnectors<C extends AttachedLike & { id: string; instance: string }>(
  connectors: Record<string, C>,
  bodyOf: (instance: string) => AttachBody | undefined | null,
  opts: { repair?: boolean } = {},
): ConnectorChange<C>[] {
  const out: ConnectorChange<C>[] = [];
  for (const c of Object.values(connectors)) {
    if (!attachOf(c)) continue;
    const body = bodyOf(c.instance);
    if (body === undefined) continue;
    let cur = c;
    let r = resolveAttach(cur, body);
    if (r.state === "lost") {
      out.push({ connector: c, kind: "lost" });
      continue;
    }
    if (r.state !== "ok") continue;
    let repaired = false;
    if (opts.repair !== false) {
      const fixed = repairedAttach(cur, r.frame);
      if (fixed) {
        cur = { ...cur, attach: fixed };
        const again = resolveAttach(cur, body);
        if (again.state === "ok") {
          r = again;
          repaired = true;
        } else cur = c;
      }
    }
    if (!repaired && !frameDiffers(c, r.frame)) continue;
    // The resolver's numbers as they are: the app compares against them unrounded, so it finds nothing to write back.
    const next = { ...cur, origin: r.frame.origin, x_axis: r.frame.x, z_axis: r.frame.z };
    const moved = dist(c.origin, next.origin);
    const turned = !repaired && (dist(c.x_axis, next.x_axis) > 1e-6 || dist(c.z_axis, next.z_axis) > 1e-6);
    out.push({ connector: next, kind: repaired && moved < 1e-4 && !turned ? "repaired" : "moved", ...(repaired ? { repaired } : {}), moved_mm: Math.round(moved * 1000) / 1000 });
  }
  return out;
}
