/**
 * Path drives (conveyor belts, chains on rails): the route a belt or chain
 * takes round its nodes, its length, wrap angles and whole-link count, and the
 * frame at any point along it. The TypeScript twin of gc-assembly `path.rs`
 * (keep the two in step): the solver couples the joints and carries attached
 * parts with the Rust one; this one draws the belt, fills the BOM and checks
 * MCP arguments without a kernel.
 *
 * Each node is a circle in the path plane with a side σ (+1 left of the
 * direction of travel, −1 right). Consecutive circles are joined by the
 * tangent that leaves one and reaches the next; each node is wrapped by the
 * arc between the tangent arriving and the one leaving. Length = Σ tangents +
 * Σ r·wrap. Inextensible: every node turns at ω = σ·v / r.
 */
import { applyM, rotateM, type M16 } from "./assembly";
import type { Vec3 } from "./types";

// ------------------------------------------------------------------ the entity (collection "path_drives")

export type PathDriveKind = "belt" | "chain";
export type PathNodeKind = "pulley" | "sprocket" | "idler" | "tensioner" | "rail";

export interface PathNode {
  id: string;
  kind: PathNodeKind;
  /** The part it is; `center`/`end` are in that part's frame. */
  instance?: string;
  /** The joint it turns on (a mate with a rotation). */
  mate?: string;
  center: Vec3;
  /** Rails: the far end of the straight run. */
  end?: Vec3;
  /** Outer radius (mm); a rail's half height. */
  radius: number;
  /** Chain sprockets: pitch radius = teeth · pitch / 2π. */
  teeth?: number;
  /** Absent: outside the loop. */
  side?: "left" | "right";
  /** Tensioners: the world direction it moves to take up slack. */
  travel?: Vec3;
}

export interface PathAttachment { instance: string; offset?: Vec3 }

export interface PathDrive {
  id: string;
  name: string;
  kind: PathDriveKind;
  closed: boolean;
  nodes: PathNode[];
  /** Chain link pitch (mm). */
  pitch: number;
  width: number;
  thickness: number;
  cleats?: { spacing: number; height: number } | null;
  tread?: "flat" | "ribbed" | "chevron" | null;
  tensioner?: string | null;
  driver?: string | null;
  /** Belt travel (mm) of the pattern with the driving joint at zero. */
  phase: number;
  attached: PathAttachment[];
  normal?: Vec3 | null;
  suppressed?: boolean;
}

/** gc-assembly `PathDriveResult` (SolveResult.path_drives). */
export interface PathDriveResult {
  id: string;
  status: string;
  residual: number;
  message?: string;
  length: number;
  path_length: number;
  links?: number;
  slack: number;
  tensioner_travel: number;
  travel: number;
  phase: number;
  travel_per_rad?: number;
  nodes: { id: string; radius: number; wrap: number; ratio?: number }[];
  warnings?: string[];
}

/** Bicycle and ISO 606 08B roller chain: ½ inch. */
export const CHAIN_PITCH = 12.7;
export const MIN_WRAP_DRIVER_DEG = 120;
export const MIN_WRAP_DRIVEN_DEG = 90;

export const pitchRadius = (teeth: number, pitch: number) => (teeth * pitch) / (2 * Math.PI);

// ------------------------------------------------------------------ plane geometry

export type P2 = [number, number];
export interface Circle { c: P2; r: number; side: number }
export type Seg =
  | { kind: "line"; p0: P2; p1: P2; len: number; side: number }
  | { kind: "arc"; c: P2; r: number; a0: number; sweep: number; len: number };
export interface Path2 { segs: Seg[]; starts: number[]; length: number; closed: boolean; wraps: number[] }
export interface Station { p: P2; t: P2; n: P2 }

const TAU = 2 * Math.PI;
const sub2 = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
const left = (v: P2): P2 => [-v[1], v[0]];
const norm2 = (v: P2) => Math.hypot(v[0], v[1]);
const ang = (v: P2) => Math.atan2(v[1], v[0]);
const mod = (a: number, m: number) => ((a % m) + m) % m;

function tangent(a: Circle, b: Circle): { p: P2; q: P2; len: number; t: P2 } | null {
  const d = sub2(b.c, a.c);
  const l2 = d[0] * d[0] + d[1] * d[1];
  // d = λ·t + ρ·left(t): the offsets of the two contact points across the line.
  const rho = b.side * b.r - a.side * a.r;
  const h = l2 - rho * rho;
  if (l2 < 1e-18 || h <= 1e-12) return null;
  const lambda = Math.sqrt(h);
  const ld = left(d);
  const t: P2 = [(lambda * d[0] - rho * ld[0]) / l2, (lambda * d[1] - rho * ld[1]) / l2];
  const n = left(t);
  return { p: [a.c[0] - a.side * a.r * n[0], a.c[1] - a.side * a.r * n[1]], q: [b.c[0] - b.side * b.r * n[0], b.c[1] - b.side * b.r * n[1]], len: lambda, t };
}

function turn(tIn: P2, tOut: P2, side: number): number {
  const w = mod(side * (ang(tOut) - ang(tIn)), TAU);
  return w > TAU - 1e-9 ? 0 : w;
}

/** +1 when the centres go round counter-clockwise, else −1: the side that puts every node outside the loop. */
export function orientation(centres: readonly P2[]): number {
  let a = 0;
  for (let i = 0; i < centres.length; i++) {
    const p = centres[i], q = centres[(i + 1) % centres.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a < -1e-9 ? -1 : 1;
}

// Plain fields, not parameter properties: the MCP server runs these sources with Node's type stripping.
export class PathError extends Error {
  readonly a: number;
  readonly b: number;
  constructor(a: number, b: number, message: string) {
    super(message);
    this.a = a;
    this.b = b;
  }
}

/** The path round `circles` in order; throws a PathError when two of them overlap. */
export function buildPath(circles: readonly Circle[], closed: boolean): Path2 {
  const n = circles.length;
  if (n < 2) throw new PathError(0, 0, "a path needs at least two nodes");
  const edges = closed ? n : n - 1;
  const tans = [];
  for (let k = 0; k < edges; k++) {
    const t = tangent(circles[k], circles[(k + 1) % n]);
    if (!t) throw new PathError(k, (k + 1) % n, `nodes ${k} and ${(k + 1) % n} overlap`);
    tans.push(t);
  }
  const wraps = new Array<number>(n).fill(0);
  const segs: Seg[] = [];
  for (let k = 0; k < edges; k++) {
    const { p, q, len } = tans[k];
    segs.push({ kind: "line", p0: p, p1: q, len, side: circles[k].side });
    const j = (k + 1) % n;
    if (closed || k + 1 < edges) {
      const c = circles[j], tin = tans[k], tout = tans[(k + 1) % edges];
      const w = turn(tin.t, tout.t, c.side);
      wraps[j] = w;
      segs.push({ kind: "arc", c: c.c, r: c.r, a0: ang(sub2(tin.q, c.c)), sweep: c.side * w, len: c.r * w });
    }
  }
  const starts: number[] = [];
  let acc = 0;
  for (const s of segs) {
    starts.push(acc);
    acc += s.len;
  }
  return { segs, starts, length: acc, closed, wraps };
}

export function normS(p: Path2, s: number): number {
  if (p.length <= 0) return 0;
  return p.closed ? mod(s, p.length) : Math.min(p.length, Math.max(0, s));
}

/** Position, direction of travel and outward normal (away from the nodes) at arc length `s`. */
export function stationAt(p: Path2, s0: number): Station {
  const s = normS(p, s0);
  let i = 0;
  for (let k = 0; k < p.segs.length; k++) {
    if (p.segs[k].len <= 0) continue;
    i = k;
    if (s <= p.starts[k] + p.segs[k].len) break;
  }
  const g = p.segs[i];
  const l = s - p.starts[i];
  if (g.kind === "line") {
    const u = g.len > 0 ? Math.min(1, Math.max(0, l / g.len)) : 0;
    const d = sub2(g.p1, g.p0);
    const t: P2 = g.len > 0 ? [d[0] / g.len, d[1] / g.len] : [1, 0];
    return { p: [g.p0[0] + d[0] * u, g.p0[1] + d[1] * u], t, n: [g.side * t[1], -g.side * t[0]] };
  }
  const a = g.a0 + (g.len > 0 ? g.sweep * Math.min(1, Math.max(0, l / g.len)) : 0);
  const sn = Math.sin(a), cs = Math.cos(a), side = Math.sign(g.sweep) || 1;
  return { p: [g.c[0] + g.r * cs, g.c[1] + g.r * sn], t: [-side * sn, side * cs], n: [cs, sn] };
}

/** Arc length of the point on the path nearest `q`. */
export function closestS(p: Path2, q: P2): number {
  let best = Infinity, at = 0;
  p.segs.forEach((g, i) => {
    if (g.len <= 0) return;
    let u: number, pt: P2;
    if (g.kind === "line") {
      const d = sub2(g.p1, g.p0);
      u = Math.min(1, Math.max(0, ((q[0] - g.p0[0]) * d[0] + (q[1] - g.p0[1]) * d[1]) / (g.len * g.len)));
      pt = [g.p0[0] + d[0] * u, g.p0[1] + d[1] * u];
    } else {
      const side = Math.sign(g.sweep) || 1;
      const rel = mod(side * (ang(sub2(q, g.c)) - g.a0), TAU);
      const pos = (k: number): P2 => [g.c[0] + g.r * Math.cos(g.a0 + g.sweep * k), g.c[1] + g.r * Math.sin(g.a0 + g.sweep * k)];
      u = rel <= Math.abs(g.sweep) ? rel / Math.abs(g.sweep) : norm2(sub2(q, pos(0))) <= norm2(sub2(q, pos(1))) ? 0 : 1;
      pt = pos(u);
    }
    const dist = norm2(sub2(q, pt));
    if (dist < best - 1e-12) {
      best = dist;
      at = p.starts[i] + u * g.len;
    }
  });
  return at;
}

/**
 * Whole links for a chain `length` long: ceil(length / pitch), even on a closed loop because standard roller chain
 * alternates inner and outer links (an odd count needs a half link).
 */
export function linkCount(length: number, pitch: number, closed: boolean): number {
  if (pitch <= 0 || length <= 0) return 0;
  const n = Math.max(1, Math.ceil(length / pitch - 1e-7));
  return closed && n % 2 === 1 ? n + 1 : n;
}

/** How far circle `idx` moves along unit `dir` for the path to be `target` long; null when it cannot. */
export function takeUp(circles: readonly Circle[], closed: boolean, idx: number, dir: P2, target: number, limit: number): number | null {
  const lenAt = (d: number): number | null => {
    const cs = circles.map((c, i) => (i === idx ? { ...c, c: [c.c[0] + dir[0] * d, c.c[1] + dir[1] * d] as P2 } : c));
    try {
      return buildPath(cs, closed).length;
    } catch {
      return null;
    }
  };
  const l0 = lenAt(0);
  if (l0 == null) return null;
  const f0 = l0 - target;
  if (Math.abs(f0) < 1e-9) return 0;
  const sgn = f0 < 0 ? 1 : -1;
  let lo = 0, hi = 0, step = Math.max(1e-3, Math.abs(f0));
  for (;;) {
    hi += step;
    if (hi > limit) return null;
    const l = lenAt(sgn * hi);
    if (l == null) return null;
    if ((l - target) * f0 <= 0) break;
    lo = hi;
    step *= 2;
  }
  for (let k = 0; k < 80; k++) {
    const mid = (lo + hi) / 2;
    const l = lenAt(sgn * mid);
    if (l != null && (l - target) * f0 > 0) lo = mid;
    else hi = mid;
  }
  return sgn * (lo + hi) / 2;
}

// ------------------------------------------------------------------ in the assembly

export interface Plane { o: Vec3; u: Vec3; v: Vec3; n: Vec3 }
const dot3 = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a: readonly number[], b: readonly number[]): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit3 = (a: readonly number[]): Vec3 | null => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l > 1e-12 && Number.isFinite(l) ? [a[0] / l, a[1] / l, a[2] / l] : null;
};
export const to2 = (pl: Plane, p: readonly number[]): P2 => {
  const d = [p[0] - pl.o[0], p[1] - pl.o[1], p[2] - pl.o[2]];
  return [dot3(d, pl.u), dot3(d, pl.v)];
};
export const to3 = (pl: Plane, p: P2): Vec3 => [0, 1, 2].map((k) => pl.o[k] + pl.u[k] * p[0] + pl.v[k] * p[1]) as Vec3;
export const dir3 = (pl: Plane, d: P2): Vec3 => [0, 1, 2].map((k) => pl.u[k] * d[0] + pl.v[k] * d[1]) as Vec3;

export interface Resolved {
  plane: Plane;
  circles: Circle[];
  /** The node each circle belongs to (a rail has two). */
  owner: number[];
  /** Effective radius per node. */
  radius: number[];
  side: number[];
  /** The route as placed, before the tensioner moves. */
  pathLength: number;
  /** The route with the tensioner moved to take up the slack. */
  path: Path2;
  links: number | null;
  slack: number;
  tensionerTravel: number;
  /** The tensioner's move as a world vector (mm). */
  tensionerShift: Vec3;
  warnings: string[];
}

/** Effective radius: pitch radius for a chain sprocket, rim + half the belt for a belt. */
export function nodeRadius(d: Pick<PathDrive, "kind" | "pitch" | "thickness">, n: Pick<PathNode, "teeth" | "radius">): number {
  if (d.kind === "chain") return n.teeth && n.teeth > 0 ? pitchRadius(n.teeth, d.pitch) : Math.max(0, n.radius);
  return Math.max(0, n.radius) + Math.max(0, d.thickness) / 2;
}

/** The driving node: `driver`, else the first node with a joint; -1 without one. */
export function driverIndex(d: Pick<PathDrive, "driver" | "nodes">): number {
  const i = d.driver ? d.nodes.findIndex((n) => n.id === d.driver) : -1;
  return i >= 0 ? i : d.nodes.findIndex((n) => !!n.mate);
}

/** The drive resolved at the instance poses `pose(id)`; `name(i)` names node i in messages. Throws with a message. */
export function resolvePath(d: PathDrive, pose: (id: string) => M16 | null | undefined, name: (i: number) => string): Resolved {
  if (d.nodes.length < 2 && !(d.nodes.length === 1 && d.nodes[0].kind === "rail")) throw new Error("a path needs at least two nodes");
  const world = d.nodes.map((n, i) => {
    let t: M16 | null = null;
    if (n.instance) {
      t = pose(n.instance) ?? null;
      if (!t) throw new Error(`${name(i)}: its part is not in the assembly`);
    }
    const w = (p: Vec3): Vec3 => (t ? applyM(t, p) : [...p] as Vec3);
    return { c: w(n.center), e: n.end ? w(n.end) : null };
  });
  const t0 = d.nodes[0].instance ? pose(d.nodes[0].instance) : null;
  const nrm = (d.normal && unit3(d.normal)) || (t0 && unit3(rotateM(t0, [0, 0, 1]))) || ([0, 0, 1] as Vec3);
  const o = world[0].c;
  const off = (p: Vec3): Vec3 => {
    const dd = [p[0] - o[0], p[1] - o[1], p[2] - o[2]];
    const k = dot3(dd, nrm);
    return [dd[0] - nrm[0] * k, dd[1] - nrm[1] * k, dd[2] - nrm[2] * k];
  };
  const towards = world.flatMap((w) => (w.e ? [w.c, w.e] : [w.c])).map(off).find((v) => dot3(v, v) > 1e-12);
  const u = (towards && unit3(towards)) || unit3(cross3(Math.abs(nrm[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], nrm))!;
  const plane: Plane = { o, u, v: cross3(nrm, u), n: nrm };
  const centres: P2[] = [];
  const owner: number[] = [];
  world.forEach((w, i) => {
    centres.push(to2(plane, w.c));
    owner.push(i);
    if (d.nodes[i].kind === "rail" && w.e) {
      centres.push(to2(plane, w.e));
      owner.push(i);
    }
  });
  const outside = orientation(centres);
  const radius = d.nodes.map((n) => nodeRadius(d, n));
  const side = d.nodes.map((n) => (n.side === "left" ? 1 : n.side === "right" ? -1 : outside));
  const circles: Circle[] = centres.map((c, k) => ({ c, r: radius[owner[k]], side: side[owner[k]] }));
  let placed: Path2;
  try {
    placed = buildPath(circles, d.closed);
  } catch (e) {
    if (e instanceof PathError && e.message !== "a path needs at least two nodes") throw new Error(`${name(owner[e.a])} and ${name(owner[e.b])} overlap: no straight run joins them`);
    throw e;
  }
  const warnings: string[] = [];
  let links: number | null = null, slack = 0, travel = 0, path = placed;
  let shift: Vec3 = [0, 0, 0];
  if (d.kind === "chain") {
    links = linkCount(placed.length, d.pitch, d.closed);
    const chain = links * d.pitch;
    slack = chain - placed.length;
    const ti = d.tensioner ? d.nodes.findIndex((n) => n.id === d.tensioner) : -1;
    if (ti >= 0 && slack > 1e-9) {
      const ci = owner.indexOf(ti);
      const m = circles.length;
      let dir: P2 | null = null;
      const tv = d.nodes[ti].travel && unit3(d.nodes[ti].travel!);
      if (tv) {
        const t2: P2 = [dot3(tv, plane.u), dot3(tv, plane.v)];
        if (norm2(t2) > 1e-9) dir = [t2[0] / norm2(t2), t2[1] / norm2(t2)];
      }
      if (!dir) {
        const a = circles[(ci + m - 1) % m].c, b = circles[(ci + 1) % m].c;
        const away = sub2(circles[ci].c, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
        dir = norm2(away) > 1e-9 ? [away[0] / norm2(away), away[1] / norm2(away)] : [0, 1];
      }
      const delta = takeUp(circles, d.closed, ci, dir, chain, 10 * Math.max(1, chain));
      if (delta == null) warnings.push(`${name(ti)} cannot move far enough to take up ${slack.toFixed(1)} mm of slack.`);
      else {
        travel = delta;
        shift = dir3(plane, [dir[0] * delta, dir[1] * delta]);
        circles[ci] = { ...circles[ci], c: [circles[ci].c[0] + dir[0] * delta, circles[ci].c[1] + dir[1] * delta] };
        path = buildPath(circles, d.closed);
      }
    } else if (ti < 0 && slack > d.pitch / 2) {
      warnings.push(`${links} links are ${slack.toFixed(1)} mm longer than the path, with no tensioner to take it up: add one or move a sprocket.`);
    }
  }
  const drv = driverIndex(d);
  const res: Resolved = { plane, circles, owner, radius, side, pathLength: placed.length, path, links, slack, tensionerTravel: travel, tensionerShift: shift, warnings };
  d.nodes.forEach((n, i) => {
    const ends = !d.closed && (i === 0 || i === d.nodes.length - 1);
    if (ends || n.kind === "idler" || n.kind === "tensioner" || n.kind === "rail") return;
    const wrap = wrapDeg(res, i);
    const what = d.kind === "chain" ? "chain" : "belt";
    if (i === drv && wrap < MIN_WRAP_DRIVER_DEG) {
      warnings.push(`${name(i)} (driving) has ${Math.round(wrap)}° of wrap, under the ${MIN_WRAP_DRIVER_DEG}° a driving pulley needs: the ${what} may slip. Add an idler to wrap it further.`);
    } else if (i !== drv && wrap < MIN_WRAP_DRIVEN_DEG) {
      warnings.push(`${name(i)} has ${Math.round(wrap)}° of wrap, under ${MIN_WRAP_DRIVEN_DEG}°: too little ${what} carries it.`);
    }
  });
  return res;
}

/** Degrees the path wraps round node `i` (a rail's two ends together). */
export function wrapDeg(r: Resolved, i: number): number {
  let w = 0;
  r.owner.forEach((o, k) => {
    if (o === i) w += r.path.wraps[k];
  });
  return (w * 180) / Math.PI;
}

/** The path frame at `s` (row-major): x along the travel, y outward, z = x × y. */
export function frameAt(r: Resolved, s: number): M16 {
  const st = stationAt(r.path, s);
  const x = dir3(r.plane, st.t), y = dir3(r.plane, st.n), z = cross3(x, y), o = to3(r.plane, st.p);
  return [x[0], y[0], z[0], o[0], x[1], y[1], z[1], o[1], x[2], y[2], z[2], o[2], 0, 0, 0, 1];
}

/**
 * `count` frames spaced `spacing` apart from `s0`, written into `out` (16 numbers each, row-major) so a renderer can
 * reuse one buffer every frame. Chain links sit on the chord from s to s + pitch, as rigid links do round a sprocket.
 */
export function framesAlong(r: Resolved, s0: number, spacing: number, count: number, out: Float64Array, chord = false): Float64Array {
  for (let k = 0; k < count; k++) {
    const s = s0 + k * spacing;
    const f = frameAt(r, s);
    if (chord) {
      const g = frameAt(r, s + spacing);
      const dx = g[3] - f[3], dy = g[7] - f[7], dz = g[11] - f[11];
      const len = Math.hypot(dx, dy, dz) || 1;
      const x = [dx / len, dy / len, dz / len];
      const z = [f[2], f[6], f[10]];
      const y = cross3(z, x);
      out.set([x[0], y[0], z[0], (f[3] + g[3]) / 2, x[1], y[1], z[1], (f[7] + g[7]) / 2, x[2], y[2], z[2], (f[11] + g[11]) / 2, 0, 0, 0, 1], k * 16);
    } else out.set(f, k * 16);
  }
  return out;
}

// ------------------------------------------------------------------ documents

/** The path drives of an assembly tab's collections. */
export const pathDrivesOf = (collections: Record<string, Record<string, unknown>> | undefined): PathDrive[] =>
  Object.values((collections?.path_drives ?? {}) as Record<string, PathDrive>).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

/**
 * The joints each path drive ties together, as [driving joint, node joint] pairs, so "hold every other joint" logic
 * (the Joints panel, set_joints) lets them follow the way it lets a belt relation's partner follow.
 */
export function pathCouplings(drives: readonly PathDrive[]): [string, string][] {
  const out: [string, string][] = [];
  for (const d of drives) {
    if (d.suppressed) continue;
    const di = driverIndex(d);
    const dm = di >= 0 ? d.nodes[di].mate : undefined;
    if (!dm) continue;
    for (const n of d.nodes) if (n.mate && n.mate !== dm) out.push([dm, n.mate]);
  }
  return out;
}

/**
 * Joints that follow another for a robot export: each path drive's jointed nodes follow its driving joint by the
 * ratio the solver couples them with, and gear and belt relations' second joint follows the first. q_joint =
 * multiplier·q_leader + offset (radians), the offset keeping the pose the assembly is in.
 */
export function jointCouplings(
  d: { mates: Record<string, unknown>; relations: Record<string, { mate_a: string; mate_b?: string; reverse?: boolean; suppressed?: boolean; kind: { type: string; ratio?: number } }>; path_drives?: Record<string, PathDrive> },
  r: { mates: { id: string; values?: { value: number }[] }[]; path_drives?: PathDriveResult[] },
): { joint: string; leader: string; multiplier: number; offset: number }[] {
  const rad = (id: string) => ((r.mates.find((m) => m.id === id)?.values?.[0]?.value ?? 0) * Math.PI) / 180;
  const out = new Map<string, { joint: string; leader: string; multiplier: number; offset: number }>();
  const add = (joint: string, leader: string, k: number) => {
    if (!joint || !leader || joint === leader || out.has(joint) || !Number.isFinite(k)) return;
    out.set(joint, { joint, leader, multiplier: k, offset: rad(joint) - k * rad(leader) });
  };
  for (const pd of Object.values(d.path_drives ?? {})) {
    if (pd.suppressed) continue;
    const res = r.path_drives?.find((x) => x.id === pd.id);
    const di = driverIndex(pd);
    const leader = di >= 0 ? pd.nodes[di].mate : undefined;
    if (!res || !leader) continue;
    pd.nodes.forEach((n, i) => {
      const k = res.nodes[i]?.ratio;
      if (n.mate && k != null) add(n.mate, leader, k);
    });
  }
  for (const rel of Object.values(d.relations)) {
    if (rel.suppressed || (rel.kind.type !== "gear" && rel.kind.type !== "belt") || !rel.mate_b) continue;
    add(rel.mate_b, rel.mate_a, (rel.reverse ? -1 : 1) * (rel.kind.ratio ?? 1));
  }
  return [...out.values()];
}

/**
 * A part that is not from the library, as a node: its largest round face about its own Z axis gives the rim (a
 * tessellated box would read a facet short) and the axis, its box the middle of the running section.
 */
export function rimOf(
  faces: readonly { type?: string; radius?: number | null; axis?: { origin: readonly number[]; dir: readonly number[] } | null }[] | undefined,
  box: { min: readonly number[]; max: readonly number[] } | null | undefined,
): { radius: number; center: Vec3 } | null {
  const midZ = box ? (box.min[2] + box.max[2]) / 2 : 0;
  let best: { radius: number; center: Vec3 } | null = null;
  for (const f of faces ?? []) {
    if (f.type !== "cylinder" || !f.radius || !f.axis || Math.abs(f.axis.dir[2]) < 0.99) continue;
    if (!best || f.radius > best.radius) best = { radius: f.radius, center: [f.axis.origin[0], f.axis.origin[1], midZ] };
  }
  if (best) return best;
  if (!box) return null;
  return { radius: Math.max(box.max[0] - box.min[0], box.max[1] - box.min[1]) / 2, center: [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, midZ] };
}

/** A path drive with the defaults the solver assumes filled in (old or hand-written entities). */
export function normalizePathDrive(v: Partial<PathDrive> & { id: string }): PathDrive {
  return {
    name: v.id, kind: "belt", closed: true, nodes: [], pitch: CHAIN_PITCH, width: 0, thickness: 0, phase: 0, attached: [], ...v,
  } as PathDrive;
}

const f1 = (n: number) => String(Math.round(n * 10) / 10);

/** The BOM line a path drive adds: a belt by its size and length, a chain by its pitch and whole links. */
export function pathBomLine(d: PathDrive, r: Pick<Resolved, "path" | "links" | "slack"> | null): { name: string; description: string; length: number; links: number | null } {
  const length = r?.path.length ?? 0;
  if (d.kind === "chain") {
    const links = r?.links ?? linkCount(length, d.pitch, d.closed);
    const inch = Math.abs(d.pitch - CHAIN_PITCH) < 1e-6 ? '½"' : `${f1(d.pitch)} mm`;
    return {
      name: `Roller chain ${inch} pitch × ${links} links`,
      description: `${d.name}: ${links} links (${f1(links * d.pitch)} mm${r?.slack ? `, ${f1(r.slack)} mm taken up by the tensioner` : ""})${d.closed ? ", joined with a connecting link" : ""}`,
      length: links * d.pitch, links,
    };
  }
  const cleats = d.cleats ? `, cleats ${f1(d.cleats.height)} mm every ${f1(d.cleats.spacing)} mm` : "";
  const tread = d.tread && d.tread !== "flat" ? `, ${d.tread} tread` : "";
  return {
    name: `${d.closed ? "Endless" : "Open"} conveyor belt ${f1(d.width)} × ${f1(d.thickness)} mm, ${f1(length)} mm long`,
    description: `${d.name}: ${f1(length)} mm${d.closed ? " closed loop" : ""}${tread}${cleats}`,
    length, links: null,
  };
}
