/**
 * The robot an assembly describes, as a kinematic tree: links are rigid
 * groups (or lone parts a joint touches), joints the revolute and slider
 * mates. Forward kinematics, damped-least-squares inverse kinematics within
 * the joint limits, and the reach envelope run here, in plain TypeScript, so
 * dragging the gripper never waits for the mate solver; the solver then
 * drives the mates to the joint values found, which keeps relations (belts,
 * gears) and the committed pose the document's own.
 *
 * Conventions match the URDF export (urdf.ts), so its round-trip check can
 * compare the two directly:
 * - The root link's frame is the assembly origin; every other link's frame
 *   is its joint's frame at the current pose (millimetres, row-major 4×4).
 * - A joint's frame is the mate's connector A′ (offset, angle and flip
 *   applied). When connector A is on the child side, the frame is turned half
 *   a turn about its x axis, so positive motion and the limits keep the mate's
 *   meaning.
 * - Joint values are the mate's: degrees for rotations, mm for slides.
 */
import { invRigid, type M16, type Vec3 } from "./model";

export type ChainJointKind = "revolute" | "slider" | "fixed";

export interface ChainJointInput {
  id: string;
  name: string;
  kind: ChainJointKind;
  /** Link of connector A's side. */
  a: string;
  /** Link of connector B's side. */
  b: string;
  /** Connector A′ in the assembly at the current pose (mm); z is the axis. */
  frame: { origin: Vec3; x: Vec3; z: Vec3 };
  /** The mate's current value (deg or mm). */
  value: number;
  min?: number | null;
  max?: number | null;
}

export interface ChainInput {
  root: string;
  links: readonly string[];
  joints: readonly ChainJointInput[];
}

export interface ChainJoint {
  id: string;
  name: string;
  kind: ChainJointKind;
  parent: string;
  child: string;
  /** The joint frame in its parent link's frame, at q = 0. */
  origin: M16;
  /** The value of the committed pose. */
  value0: number;
  min: number | null;
  max: number | null;
  /** Connector A is on the child side (the frame was turned). */
  swapped: boolean;
}

export interface Chain {
  root: string;
  /** Breadth-first from the root: a joint's parent is placed before it. */
  joints: ChainJoint[];
  /** Each reachable link's frame at the committed pose (world, mm). */
  frame0: Record<string, M16>;
  /** The joint whose child a link is. */
  parentJoint: Record<string, ChainJoint>;
  /** Joints left out (a closed loop, a link the root cannot reach). */
  warnings: string[];
}

export type JointValues = Record<string, number>;

// ---------------------------------------------------------------- matrices

export const I4: M16 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export function mul(a: readonly number[], b: readonly number[]): M16 {
  const o = new Array<number>(16);
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) o[r * 4 + c] = a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + a[r * 4 + 3] * b[12 + c];
  }
  return o;
}

export const apply = (m: readonly number[], p: readonly number[]): Vec3 =>
  [m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3], m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7], m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11]];

const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: readonly number[], b: readonly number[]): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (v: readonly number[]): Vec3 | null => {
  const n = Math.hypot(v[0], v[1], v[2]);
  return n > 1e-12 && Number.isFinite(n) ? [v[0] / n, v[1] / n, v[2] / n] : null;
};

/** Rigid frame from an origin and z / x directions (x re-orthogonalised against z). */
export function frameMatrix(f: { origin: Vec3; x: Vec3; z: Vec3 }): M16 | null {
  const z = unit(f.z);
  if (!z || !f.origin.every(Number.isFinite)) return null;
  let x = unit([f.x[0] - dot(f.x, z) * z[0], f.x[1] - dot(f.x, z) * z[1], f.x[2] - dot(f.x, z) * z[2]]);
  if (!x) x = unit(Math.abs(z[0]) < 0.9 ? cross([1, 0, 0], z) : cross([0, 1, 0], z))!;
  const y = cross(z, x);
  const o = f.origin;
  return [x[0], y[0], z[0], o[0], x[1], y[1], z[1], o[1], x[2], y[2], z[2], o[2], 0, 0, 0, 1];
}

const rotZ = (rad: number): M16 => {
  const c = Math.cos(rad), s = Math.sin(rad);
  return [c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
};
const transZ = (d: number): M16 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, d, 0, 0, 0, 1];
const HALF_TURN_X: M16 = [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1];

/** The motion of a joint at value `v` (deg or mm) about or along its frame's z. */
export const jointMotion = (kind: ChainJointKind, v: number): M16 => (kind === "slider" ? transZ(v) : kind === "fixed" ? I4 : rotZ((v * Math.PI) / 180));

// ---------------------------------------------------------------- the tree

/**
 * The kinematic tree of `input` from its root. URDF is a tree, and so is
 * this: joints are taken in the order given and one that would close a loop
 * is left out, as are links the root cannot reach.
 */
export function buildChain(input: ChainInput): Chain {
  const warnings: string[] = [];
  const links = new Set(input.links);
  const usable: { j: ChainJointInput; frame: M16 }[] = [];
  for (const j of input.joints) {
    if (!links.has(j.a) || !links.has(j.b) || j.a === j.b) continue;
    const frame = frameMatrix(j.frame);
    if (frame) usable.push({ j, frame });
  }
  const group = new Map<string, string>();
  const find = (a: string): string => {
    let r = a;
    while (group.get(r) !== undefined && group.get(r) !== r) r = group.get(r)!;
    group.set(a, r);
    return r;
  };
  const spanning: typeof usable = [];
  for (const u of usable) {
    const a = find(u.j.a), b = find(u.j.b);
    if (a === b) {
      warnings.push(`${u.j.name} closes a loop; it is left out of the robot's tree.`);
      continue;
    }
    group.set(a, b);
    spanning.push(u);
  }
  const frame0: Record<string, M16> = { [input.root]: I4 };
  const parentJoint: Record<string, ChainJoint> = {};
  const joints: ChainJoint[] = [];
  const order = [input.root];
  for (let qi = 0; qi < order.length; qi++) {
    const at = order[qi];
    for (const { j, frame } of spanning) {
      if (j.a !== at && j.b !== at) continue;
      const other = j.a === at ? j.b : j.a;
      if (other in frame0) continue;
      const swapped = j.a !== at;
      const motion = jointMotion(j.kind, j.value);
      const jp = swapped ? mul(mul(frame, motion), HALF_TURN_X) : frame;
      frame0[other] = mul(jp, motion);
      const cj: ChainJoint = {
        id: j.id, name: j.name, kind: j.kind, parent: at, child: other, origin: mul(invRigid(frame0[at]), jp), value0: j.value,
        min: j.min ?? null, max: j.max ?? null, swapped,
      };
      joints.push(cj);
      parentJoint[other] = cj;
      order.push(other);
    }
  }
  for (const l of input.links) if (!(l in frame0)) warnings.push(`${l} is not joined to the base; it stays where it is.`);
  return { root: input.root, joints, frame0, parentJoint, warnings };
}

/** Every link's frame (world, mm) at joint values `q` (the committed value where a joint is not given). */
export function forward(chain: Chain, q: JointValues = {}): Record<string, M16> {
  const out: Record<string, M16> = { [chain.root]: chain.frame0[chain.root] ?? I4 };
  for (const j of chain.joints) {
    const v = q[j.id] ?? j.value0;
    out[j.child] = mul(mul(out[j.parent], j.origin), jointMotion(j.kind, v));
  }
  return out;
}

/** How far each link moved from the committed pose: the transform to put before a part's committed transform. */
export function linkMotion(chain: Chain, q: JointValues): Record<string, M16> {
  const f = forward(chain, q);
  const out: Record<string, M16> = {};
  for (const [l, m] of Object.entries(f)) out[l] = mul(m, invRigid(chain.frame0[l]));
  return out;
}

/** The joints from the root down to `link`, root first. */
export function pathTo(chain: Chain, link: string): ChainJoint[] {
  const out: ChainJoint[] = [];
  for (let l = link, j = chain.parentJoint[l]; j; l = j.parent, j = chain.parentJoint[l]) out.unshift(j);
  return out;
}

/** The range a joint can move through: its limits, else a turn or ±100 mm. */
export function rangeOf(j: Pick<ChainJoint, "kind" | "min" | "max">): [number, number] {
  const [lo, hi] = [j.min ?? (j.kind === "slider" ? -100 : -180), j.max ?? (j.kind === "slider" ? 100 : 180)];
  return lo <= hi ? [lo, hi] : [hi, lo];
}

const clampTo = (j: ChainJoint, v: number) => {
  const [lo, hi] = rangeOf(j);
  return Math.max(lo, Math.min(hi, v));
};

// ---------------------------------------------------------------- inverse kinematics

export interface IkOptions {
  /** Joints IK may move; default every movable joint on the path. */
  movable?: ReadonlySet<string>;
  iterations?: number;
  /** Stop within this distance of the target (mm). */
  tolerance?: number;
}

export interface IkResult {
  q: JointValues;
  /** Distance left to the target (mm): above the tolerance, the target is out of reach. */
  error: number;
  iterations: number;
  /** Joints that ended on one of their limits. */
  atLimit: string[];
}

/**
 * Joint values that bring `point` (in `link`'s frame) to `target` (world,
 * mm), starting from `q0`: damped least squares (Levenberg–Marquardt on the
 * position error), with the joints clamped to their limits after every step
 * and a joint pinned at a limit left out of the next step. The damping grows
 * with the arm's size, so near a singularity (the arm stretched out) the
 * joints slow down instead of spinning. Position only: the gripper's
 * orientation follows; that is how a hand drags a real arm by its tip.
 */
export function solveIk(chain: Chain, q0: JointValues, link: string, point: Vec3, target: Vec3, opts: IkOptions = {}): IkResult {
  const path = pathTo(chain, link).filter((j) => j.kind !== "fixed" && (!opts.movable || opts.movable.has(j.id)));
  const q: JointValues = { ...q0 };
  for (const j of chain.joints) q[j.id] = clampTo(j, q[j.id] ?? j.value0);
  const tol = opts.tolerance ?? 0.01;
  const iterations = opts.iterations ?? 80;
  let best = { q: { ...q }, error: Infinity };
  let it = 0;
  for (; it < iterations; it++) {
    const f = forward(chain, q);
    const p = apply(f[link], point);
    const e: Vec3 = [target[0] - p[0], target[1] - p[1], target[2] - p[2]];
    const err = Math.hypot(...e);
    if (err < best.error) best = { q: { ...q }, error: err };
    if (err <= tol || !path.length) break;
    // Columns: per radian for rotations, per mm for slides.
    const cols: (Vec3 | null)[] = path.map((j) => {
      const w = mul(f[j.parent], j.origin);
      const z: Vec3 = [w[2], w[6], w[10]];
      const v = q[j.id];
      const [lo, hi] = rangeOf(j);
      if (j.kind === "slider") return pinned(v, lo, hi, dot(z, e)) ? null : z;
      const c = cross(z, [p[0] - w[3], p[1] - w[7], p[2] - w[11]]);
      return pinned(v, lo, hi, dot(c, e)) ? null : c;
    });
    // A = J Jᵀ + λ² I (3×3), then Δq = Jᵀ A⁻¹ e.
    let reach = 1;
    for (const j of path) {
      const w = mul(f[j.parent], j.origin);
      reach = Math.max(reach, Math.hypot(p[0] - w[3], p[1] - w[7], p[2] - w[11]));
    }
    const lambda = 0.02 * reach;
    const A = [lambda * lambda, 0, 0, 0, lambda * lambda, 0, 0, 0, lambda * lambda];
    for (const c of cols) if (c) for (let r = 0; r < 3; r++) for (let s = 0; s < 3; s++) A[r * 3 + s] += c[r] * c[s];
    const y = solve3(A, e);
    if (!y) break;
    let dq = cols.map((c) => (c ? dot(c, y) : 0));
    // At most a twentieth of a turn (or 10 mm) per step: the linearisation holds, and nothing swings round.
    const scale = Math.max(1, ...dq.map((d, k) => Math.abs(d) / (path[k].kind === "slider" ? 10 : Math.PI / 10)));
    dq = dq.map((d) => d / scale);
    let moved = false;
    path.forEach((j, k) => {
      const step = j.kind === "slider" ? dq[k] : (dq[k] * 180) / Math.PI;
      const next = clampTo(j, q[j.id] + step);
      if (Math.abs(next - q[j.id]) > 1e-9) moved = true;
      q[j.id] = next;
    });
    if (!moved) break;
  }
  const atLimit = path.filter((j) => {
    const [lo, hi] = rangeOf(j);
    const v = best.q[j.id];
    return (j.min != null || j.max != null) && (Math.abs(v - lo) < 1e-6 || Math.abs(v - hi) < 1e-6);
  }).map((j) => j.id);
  return { q: best.q, error: best.error, iterations: it, atLimit };
}

/** A joint on a limit that the error would push further out. */
function pinned(v: number, lo: number, hi: number, push: number): boolean {
  return (v <= lo + 1e-9 && push < 0) || (v >= hi - 1e-9 && push > 0);
}

function solve3(A: number[], b: readonly number[]): Vec3 | null {
  const [a, bb, c, d, e, f, g, h, i] = A;
  const det = a * (e * i - f * h) - bb * (d * i - f * g) + c * (d * h - e * g);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-300) return null;
  const inv = [e * i - f * h, c * h - bb * i, bb * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, bb * g - a * h, a * e - bb * d].map((v) => v / det);
  return [inv[0] * b[0] + inv[1] * b[1] + inv[2] * b[2], inv[3] * b[0] + inv[4] * b[1] + inv[5] * b[2], inv[6] * b[0] + inv[7] * b[1] + inv[8] * b[2]];
}

// ---------------------------------------------------------------- reach envelope

export interface ReachOptions {
  samples?: number;
  /** Joints that sweep; the rest stay at `q0`. Default: every movable joint on the path. */
  movable?: ReadonlySet<string>;
  seed?: number;
}

export interface Reach {
  /** World points (mm), xyz. */
  points: Float32Array;
  /** Farthest point from the first moving joint's axis origin (mm). */
  maxReach: number;
  min: Vec3;
  max: Vec3;
  /** Joints that swept. */
  joints: string[];
}

/**
 * Where `point` on `link` can go: the joints on its path swept at random
 * through their ranges (a seeded generator, so the same robot gives the same
 * cloud), plus every combination of their limits, which is where the
 * envelope's boundary lies.
 */
export function reachEnvelope(chain: Chain, q0: JointValues, link: string, point: Vec3, opts: ReachOptions = {}): Reach {
  const path = pathTo(chain, link).filter((j) => j.kind !== "fixed" && (!opts.movable || opts.movable.has(j.id)));
  const n = Math.max(1, opts.samples ?? 6000);
  const rand = mulberry32(opts.seed ?? 101);
  const pts = new Float32Array(n * 3);
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  const f0 = forward(chain, q0);
  const first = path[0];
  const base = first ? apply(mul(f0[first.parent], first.origin), [0, 0, 0]) : apply(f0[link] ?? I4, point);
  let maxReach = 0;
  const corners = Math.min(n, path.length <= 10 ? 1 << path.length : 0);
  for (let s = 0; s < n; s++) {
    const q: JointValues = { ...q0 };
    path.forEach((j, k) => {
      const [lo, hi] = rangeOf(j);
      q[j.id] = s < corners ? ((s >> k) & 1 ? hi : lo) : lo + (hi - lo) * rand();
    });
    const p = apply(forward(chain, q)[link], point);
    pts.set(p, s * 3);
    for (let k = 0; k < 3; k++) {
      if (p[k] < min[k]) min[k] = p[k];
      if (p[k] > max[k]) max[k] = p[k];
    }
    maxReach = Math.max(maxReach, Math.hypot(p[0] - base[0], p[1] - base[1], p[2] - base[2]));
  }
  return { points: pts, maxReach, min, max, joints: path.map((j) => j.id) };
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The link a gripper is on, when none is set: the deepest link, and of those
 * the one whose joint is not a gripper's own (by name), so the envelope is
 * the wrist's reach, not the jaw's.
 */
export function defaultTool(chain: Chain): string {
  let best = chain.root, depth = 0;
  for (const j of chain.joints) {
    const d = pathTo(chain, j.child).length;
    if (d > depth) {
      depth = d;
      best = j.child;
    }
  }
  const pj = chain.parentJoint[best];
  if (pj && GRIPPER.test(pj.name) && pj.kind !== "fixed") return pj.parent;
  return best;
}

/** Joint names that open and close a gripper: left out of reach and IK by default. */
export const GRIPPER = /grip|jaw|finger|claw/i;
