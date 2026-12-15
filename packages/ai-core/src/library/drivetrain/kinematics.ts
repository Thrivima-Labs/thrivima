/**
 * Drive kinematics in TypeScript: the same model as the assembly solver's
 * (crates/gc-assembly/src/drive.rs), line for line, so the drive panel can
 * run at frame rate in the browser and the MCP tools can drive a base
 * without a solver round trip. Both read testdata/drive/mecanum_base.json in
 * their tests, so they cannot drift apart.
 *
 * Units and signs: millimetres; the base frame has x forward, y left, z up,
 * its origin on the ground. A twist is vx, vy (mm/s) and omega (rad/s,
 * counter-clockwise from above). A wheel speed is rad/s of its spin mate's
 * value (positive turns the wheel's side positively about connector A′'s z).
 * Odometry is x, y (mm) and theta (rad).
 */

export type M16 = number[];
export type Vec3 = [number, number, number];
export type DriveKind = "differential" | "mecanum" | "omni" | "swerve" | "tank";

export const DRIVE_KINDS: { id: DriveKind; label: string; holonomic: boolean }[] = [
  { id: "differential", label: "Differential (skid steer)", holonomic: false },
  { id: "mecanum", label: "Mecanum", holonomic: true },
  { id: "omni", label: "Omni", holonomic: true },
  { id: "swerve", label: "Swerve", holonomic: true },
  { id: "tank", label: "Tank tracks", holonomic: false },
];

export interface MotorSpec { no_load_rpm: number; stall_torque: number; gear_ratio?: number; rated_voltage?: number }

export interface DriveWheel {
  name?: string;
  /** The wheel instance: its origin, projected onto the spin axis, is the wheel centre. */
  instance: string;
  /** The revolute mate it spins on. */
  mate: string;
  /** Swerve: the revolute mate the module steers on. */
  steer_mate?: string;
  /** Degrees from the spin axis towards the rolling direction of the rollers on the ground: ±45 mecanum, 90 omni. */
  roller_angle?: number;
  /** Rolling radius (mm); default the axle height above the ground. */
  radius?: number;
  motor?: MotorSpec;
}

export interface Pose2 { x: number; y: number; theta: number }
export interface BodyTwist { vx: number; vy: number; omega: number }

export interface DriveState { pose: Pose2; twist: BodyTwist; wheel_speeds: number[]; time: number }

/** A drive entity, as stored in an assembly's `drives` collection. */
export interface Drive {
  id: string;
  name?: string;
  kind: DriveKind;
  /** The chassis instance. */
  base: string;
  /** The base frame in the chassis's coordinates (row-major): origin on the ground, x forward, z up. */
  frame?: M16;
  wheels: DriveWheel[];
  suppressed?: boolean;
  state?: DriveState;
  /** What the configurator was asked for, so it can be shown and rebuilt. */
  params?: Record<string, unknown>;
}

/** The slice of an assembly the kinematics read. */
export interface DriveAssembly {
  instances: { id: string; transform: M16; suppressed?: boolean }[];
  connectors: { id: string; instance: string; origin: number[]; x_axis: number[]; z_axis: number[] }[];
  mates: { id: string; kind: string; a: string; b: string; offset?: number[]; angle_offset?: number; flip?: boolean; suppressed?: boolean }[];
  groups?: { id: string; instances: string[]; suppressed?: boolean }[];
  drives: Drive[];
}

export interface SteerGeometry { mate: string; sign: number }

export interface WheelGeometry {
  name: string;
  instance: string;
  mate: string;
  /** Wheel centre on the ground plane (mm, base frame). */
  position: [number, number];
  height: number;
  radius: number;
  /** Positive spin axis (unit, base frame). */
  axis: Vec3;
  /** Ground direction for positive spin: axis × z. */
  rolling: [number, number];
  heading: number;
  roller_angle?: number;
  steer?: SteerGeometry;
  /** Motor top speed (rad/s). */
  max_speed?: number;
  /** The spin axis through the wheel centre in the assembly, for turning the wheel in the view. */
  world: { origin: Vec3; axis: Vec3 };
  /** Swerve: the steering axis in the assembly (pointing up). */
  steerWorld?: { origin: Vec3; axis: Vec3 };
}

export interface DriveGeometry {
  id: string;
  kind: DriveKind;
  wheels: WheelGeometry[];
  wheelbase: number;
  track_width: number;
  /** The base frame in the assembly (row-major). */
  base_frame: M16;
}

export interface WheelCommand { speed: number; heading?: number; steer_delta?: number }

export class DriveError extends Error {}

// ------------------------------------------------------------------ small rigid-motion helpers (row-major 4×4)

export const IDENT: M16 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
export function mul(a: M16, b: M16): M16 {
  const o = new Array<number>(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) o[r * 4 + c] += a[r * 4 + k] * b[k * 4 + c];
  return o;
}
export function invRigid(m: M16): M16 {
  const r = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];
  const t = [m[3], m[7], m[11]];
  return [r[0], r[1], r[2], -(r[0] * t[0] + r[1] * t[1] + r[2] * t[2]), r[3], r[4], r[5], -(r[3] * t[0] + r[4] * t[1] + r[5] * t[2]), r[6], r[7], r[8], -(r[6] * t[0] + r[7] * t[1] + r[8] * t[2]), 0, 0, 0, 1];
}
export const point = (m: M16, p: readonly number[]): Vec3 => [0, 1, 2].map((i) => m[i * 4] * p[0] + m[i * 4 + 1] * p[1] + m[i * 4 + 2] * p[2] + m[i * 4 + 3]) as Vec3;
export const vector = (m: M16, v: readonly number[]): Vec3 => [0, 1, 2].map((i) => m[i * 4] * v[0] + m[i * 4 + 1] * v[1] + m[i * 4 + 2] * v[2]) as Vec3;
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (v: readonly number[], fb: Vec3 = [0, 0, 1]): Vec3 => {
  const n = Math.hypot(v[0], v[1], v[2]);
  return n > 1e-12 ? [v[0] / n, v[1] / n, v[2] / n] : fb;
};
const crossV = (a: readonly number[], b: readonly number[]): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** The frame (row-major) of an origin, x and z: x made orthogonal to z, as the solver does. */
export function frameOf(origin: readonly number[], x: readonly number[], z: readonly number[]): M16 {
  const zz = unit(z);
  const d = dot(x, zz);
  const fb: Vec3 = Math.abs(zz[0]) < 0.9 ? unit(crossV(zz, [1, 0, 0])) : unit(crossV(zz, [0, 1, 0]));
  const xx = unit([x[0] - zz[0] * d, x[1] - zz[1] * d, x[2] - zz[2] * d], fb);
  const yy = crossV(zz, xx);
  return [xx[0], yy[0], zz[0], origin[0], xx[1], yy[1], zz[1], origin[1], xx[2], yy[2], zz[2], origin[2], 0, 0, 0, 1];
}
/** Rotation by `a` rad about `axis` through `origin`. */
export function rotationAbout(origin: readonly number[], axis: readonly number[], a: number): M16 {
  const [x, y, z] = unit(axis);
  const c = Math.cos(a), s = Math.sin(a), k = 1 - c;
  const r = [c + x * x * k, x * y * k - z * s, x * z * k + y * s, y * x * k + z * s, c + y * y * k, y * z * k - x * s, z * x * k - y * s, z * y * k + x * s, c + z * z * k];
  const o = origin;
  const t = [o[0] - (r[0] * o[0] + r[1] * o[1] + r[2] * o[2]), o[1] - (r[3] * o[0] + r[4] * o[1] + r[5] * o[2]), o[2] - (r[6] * o[0] + r[7] * o[1] + r[8] * o[2])];
  return [r[0], r[1], r[2], t[0], r[3], r[4], r[5], t[1], r[6], r[7], r[8], t[2], 0, 0, 0, 1];
}
export const wrap = (a: number) => {
  const t = (a + Math.PI) % (2 * Math.PI);
  return (t < 0 ? t + 2 * Math.PI : t) - Math.PI;
};

// ------------------------------------------------------------------ geometry

/** Instances joined to `start` through non-suppressed mates and rigid groups, without crossing the mates in `cut`. */
export function cluster(asm: DriveAssembly, start: string, cut: ReadonlySet<string> = new Set()): Set<string> {
  const instOf = new Map(asm.connectors.map((c) => [c.id, c.instance]));
  const adj = new Map<string, string[]>();
  const link = (a: string, b: string) => {
    (adj.get(a) ?? adj.set(a, []).get(a)!).push(b);
    (adj.get(b) ?? adj.set(b, []).get(b)!).push(a);
  };
  for (const m of asm.mates) {
    if (m.suppressed || cut.has(m.id)) continue;
    const a = instOf.get(m.a), b = instOf.get(m.b);
    if (a && b) link(a, b);
  }
  for (const g of asm.groups ?? []) if (!g.suppressed) for (let k = 1; k < g.instances.length; k++) link(g.instances[0], g.instances[k]);
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length) for (const n of adj.get(queue.shift()!) ?? []) if (!seen.has(n)) (seen.add(n), queue.push(n));
  return seen;
}

/** A mate's connector A′ in the assembly, with the instances on its two sides. */
function aprimeWorld(asm: DriveAssembly, mateId: string, poses: Record<string, M16> | null): { f: M16; a: string; b: string } {
  const m = asm.mates.find((x) => x.id === mateId);
  if (!m) throw new DriveError(`unknown mate \`${mateId}\``);
  if (m.kind !== "revolute" && m.kind !== "cylindrical") throw new DriveError(`mate \`${mateId}\` is a ${m.kind} mate; a wheel needs a revolute or cylindrical one`);
  const ca = asm.connectors.find((c) => c.id === m.a), cb = asm.connectors.find((c) => c.id === m.b);
  if (!ca) throw new DriveError(`unknown connector \`${m.a}\``);
  if (!cb) throw new DriveError(`unknown connector \`${m.b}\``);
  const ang = ((m.angle_offset ?? 0) * Math.PI) / 180;
  let off: M16 = [Math.cos(ang), -Math.sin(ang), 0, m.offset?.[0] ?? 0, Math.sin(ang), Math.cos(ang), 0, m.offset?.[1] ?? 0, 0, 0, 1, m.offset?.[2] ?? 0, 0, 0, 0, 1];
  if (m.flip) off = mul(off, [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1]);
  return { f: mul(mul(poseOf(asm, ca.instance, poses), frameOf(ca.origin, ca.x_axis, ca.z_axis)), off), a: ca.instance, b: cb.instance };
}

function poseOf(asm: DriveAssembly, id: string, poses: Record<string, M16> | null): M16 {
  const i = asm.instances.find((x) => x.id === id);
  if (!i) throw new DriveError(`unknown instance \`${id}\``);
  return poses?.[id] ?? i.transform;
}

const sideSign = (a: string, b: string, side: ReadonlySet<string>) => (side.has(b) ? 1 : side.has(a) ? -1 : 1);
const driveMates = (d: Drive) => new Set(d.wheels.flatMap((w) => (w.steer_mate ? [w.mate, w.steer_mate] : [w.mate])));

function rollingOf(a: readonly number[]): { rolling: [number, number]; heading: number } | null {
  const x = a[1], y = -a[0], n = Math.hypot(x, y);
  return n > 1e-6 ? { rolling: [x / n, y / n], heading: Math.atan2(y / n, x / n) } : null;
}

/** A wheel at `position` spinning about `axis` (base frame), for tests and clients that know their layout. */
export function wheelAt(name: string, position: [number, number], axis: readonly number[], radius: number, rollerAngle?: number): WheelGeometry {
  const a = unit(axis);
  const r = rollingOf(a) ?? { rolling: [1, 0] as [number, number], heading: 0 };
  return { name, instance: "", mate: "", position, height: radius, radius, axis: a, rolling: r.rolling, heading: r.heading, ...(rollerAngle != null ? { roller_angle: rollerAngle } : {}), world: { origin: [position[0], position[1], radius], axis: a } };
}

/** The same wheel steered to `heading` (rad): for swerve modules. */
export function steered(w: WheelGeometry, heading: number): WheelGeometry {
  const c = Math.cos(heading), s = Math.sin(heading);
  return { ...w, rolling: [c, s], heading, axis: [-s, c, 0], steer: w.steer ?? { mate: "", sign: 1 } };
}

/** The drive's wheels where `poses` (or the instances' own transforms) put them. */
export function driveGeometry(asm: DriveAssembly, driveId: string, poses: Record<string, M16> | null = null): DriveGeometry {
  const d = asm.drives.find((x) => x.id === driveId);
  if (!d) throw new DriveError(`unknown drive \`${driveId}\``);
  if (d.suppressed) throw new DriveError(`drive \`${driveId}\` is suppressed`);
  if (!d.wheels.length) throw new DriveError(`drive \`${driveId}\` has no wheels`);
  const base = mul(poseOf(asm, d.base, poses), d.frame ?? IDENT);
  const toBase = invRigid(base);
  const all = driveMates(d);
  const wheels = d.wheels.map((w): WheelGeometry => {
    const label = w.name || w.instance;
    const ap = aprimeWorld(asm, w.mate, poses);
    const side = sideSign(ap.a, ap.b, cluster(asm, w.instance, all));
    const axisW: Vec3 = [ap.f[2] * side, ap.f[6] * side, ap.f[10] * side];
    const o: Vec3 = [ap.f[3], ap.f[7], ap.f[11]];
    const p = poseOf(asm, w.instance, poses);
    const along = dot(axisW, [p[3] - o[0], p[7] - o[1], p[11] - o[2]]);
    const centreW: Vec3 = [o[0] + axisW[0] * along, o[1] + axisW[1] * along, o[2] + axisW[2] * along];
    const c = point(toBase, centreW);
    const a = vector(toBase, axisW);
    const r = rollingOf(a);
    if (!r) throw new DriveError(`wheel \`${label}\`: its spin axis is vertical, so it cannot roll on the ground`);
    const radius = w.radius ?? c[2];
    if (!(radius > 1e-6)) throw new DriveError(`wheel \`${label}\`: its axle is ${c[2].toFixed(3)} mm above the ground; set a radius`);
    let steer: SteerGeometry | undefined;
    let steerWorld: WheelGeometry["steerWorld"];
    if (w.steer_mate) {
      const sp = aprimeWorld(asm, w.steer_mate, poses);
      const s2 = sideSign(sp.a, sp.b, cluster(asm, w.instance, new Set([w.steer_mate])));
      const zw: Vec3 = [sp.f[2] * s2, sp.f[6] * s2, sp.f[10] * s2];
      steer = { mate: w.steer_mate, sign: vector(toBase, zw)[2] >= 0 ? 1 : -1 };
      // The sim turns modules counter-clockwise from above: about the base's up axis.
      steerWorld = { origin: [sp.f[3], sp.f[7], sp.f[11]], axis: vector(base, [0, 0, 1]) };
    }
    return {
      name: label, instance: w.instance, mate: w.mate, position: [c[0], c[1]], height: c[2], radius, axis: a, rolling: r.rolling, heading: r.heading,
      ...(w.roller_angle != null ? { roller_angle: w.roller_angle } : {}), ...(steer ? { steer, steerWorld } : {}),
      ...(w.motor ? { max_speed: (w.motor.no_load_rpm * 2 * Math.PI) / 60 } : {}),
      world: { origin: centreW, axis: axisW },
    };
  });
  const span = (k: 0 | 1) => Math.max(...wheels.map((w) => w.position[k])) - Math.min(...wheels.map((w) => w.position[k]));
  return { id: d.id, kind: d.kind, wheels, wheelbase: span(0), track_width: span(1), base_frame: base };
}

// ------------------------------------------------------------------ kinematics

const axle = (w: WheelGeometry): [number, number] => [-w.rolling[1], w.rolling[0]];
/** The ground direction a wheel drives: d + cot γ · a. */
function driven(w: WheelGeometry): [number, number] {
  const g = ((w.roller_angle ?? 0) * Math.PI) / 180;
  if (w.roller_angle == null || Math.abs(Math.sin(g)) <= 1e-9) return w.rolling;
  const k = Math.cos(g) / Math.sin(g), a = axle(w);
  return [w.rolling[0] + k * a[0], w.rolling[1] + k * a[1]];
}

/** Inverse kinematics: wheel speeds (rad/s) and swerve headings for a body twist. */
export function wheelSpeeds(g: DriveGeometry, t: BodyTwist): WheelCommand[] {
  return g.wheels.map((w) => {
    const v = [t.vx - t.omega * w.position[1], t.vy + t.omega * w.position[0]];
    if (w.steer) {
      const speed = Math.hypot(v[0], v[1]);
      if (speed < 1e-9) return { speed: 0, heading: w.heading, steer_delta: 0 };
      let delta = wrap(Math.atan2(v[1], v[0]) - w.heading), sign = 1;
      // Never steer more than a quarter turn: reverse the wheel instead.
      if (Math.abs(delta) > Math.PI / 2 + 1e-12) {
        delta = wrap(delta - Math.PI);
        sign = -1;
      }
      return { speed: (sign * speed) / w.radius, heading: wrap(w.heading + delta), steer_delta: delta * w.steer.sign };
    }
    const e = driven(w);
    return { speed: (v[0] * e[0] + v[1] * e[1]) / w.radius };
  });
}

/** Scales every wheel down alike so none passes its motor's top speed; returns the factor (≤ 1). */
export function limitSpeeds(g: DriveGeometry, cmds: WheelCommand[]): number {
  let k = 1;
  g.wheels.forEach((w, i) => {
    const s = Math.abs(cmds[i]?.speed ?? 0);
    if (w.max_speed && w.max_speed > 0 && s > w.max_speed) k = Math.min(k, w.max_speed / s);
  });
  if (k < 1) for (const c of cmds) c.speed *= k;
  return k;
}

/**
 * Forward kinematics: the twist that best explains wheel `speeds` (least
 * squares; a direction no wheel drives comes back 0). Columns are scaled to
 * unit norm, then the 3×3 normal equations are solved with a pseudo-inverse
 * (eigen-decomposition), which matches the solver's SVD cut-off.
 */
export function bodyTwist(g: DriveGeometry, speeds: readonly number[], headings?: readonly number[]): BodyTwist {
  const rows: [number[], number][] = [];
  g.wheels.forEach((w, k) => {
    const s = (speeds[k] ?? 0) * w.radius;
    const [x, y] = w.position;
    if (w.steer) {
      const h = headings?.[k] ?? w.heading;
      rows.push([[1, 0, -y], s * Math.cos(h)], [[0, 1, x], s * Math.sin(h)]);
    } else {
      const e = driven(w);
      rows.push([[e[0], e[1], x * e[1] - y * e[0]], s]);
    }
  });
  const scale = [0, 1, 2].map((j) => Math.hypot(...rows.map((r) => r[0][j])) || 1);
  const A = rows.map(([r]) => r.map((v, j) => v / scale[j]));
  const N = [0, 1, 2].map((i) => [0, 1, 2].map((j) => A.reduce((s, r) => s + r[i] * r[j], 0)));
  const rhs = [0, 1, 2].map((i) => A.reduce((s, r, k) => s + r[i] * rows[k][1], 0));
  const x = pinvSolve3(N, rhs);
  return { vx: x[0] / scale[0], vy: x[1] / scale[1], omega: x[2] / scale[2] };
}

/** Solves N x = b for symmetric positive semi-definite 3×3 N by Jacobi eigen-decomposition, dropping null directions. */
function pinvSolve3(N: number[][], b: number[]): number[] {
  const a = N.map((r) => [...r]);
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 50; sweep++) {
    let off = 0;
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 3; q++) off += a[p][q] ** 2;
    if (off < 1e-30) break;
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 3; q++) {
      if (Math.abs(a[p][q]) < 1e-300) continue;
      const th = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) {
        const akp = a[k][p], akq = a[k][q];
        a[k][p] = c * akp - s * akq;
        a[k][q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p][k], aqk = a[q][k];
        a[p][k] = c * apk - s * aqk;
        a[q][k] = s * apk + c * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[k][p], vkq = v[k][q];
        v[k][p] = c * vkp - s * vkq;
        v[k][q] = s * vkp + c * vkq;
      }
    }
  }
  const ev = [a[0][0], a[1][1], a[2][2]];
  // Eigenvalues of AᵀA are squared singular values: the solver's cut-off of 1e-9·σmax is 1e-18·λmax.
  const cut = Math.max(...ev) * 1e-18 + 1e-300;
  const x = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    if (ev[k] <= cut) continue;
    const c = (v[0][k] * b[0] + v[1][k] * b[1] + v[2][k] * b[2]) / ev[k];
    for (let i = 0; i < 3; i++) x[i] += c * v[i][k];
  }
  return x;
}

// ------------------------------------------------------------------ odometry

/** The displacement over `dt` of twist `t`, in the base frame at the start (exact SE(2) exponential). */
export function bodyDelta(t: BodyTwist, dt: number): Pose2 {
  const th = t.omega * dt;
  const [a, b] = Math.abs(th) < 1e-6 ? [dt * (1 - (th * th) / 6), (dt * th) / 2] : [Math.sin(th) / t.omega, (1 - Math.cos(th)) / t.omega];
  return { x: a * t.vx - b * t.vy, y: b * t.vx + a * t.vy, theta: th };
}

/** `pose` moved by twist `t` held for `dt` seconds. */
export function integrate(pose: Pose2, t: BodyTwist, dt: number): Pose2 {
  const d = bodyDelta(t, dt);
  const c = Math.cos(pose.theta), s = Math.sin(pose.theta);
  return { x: pose.x + c * d.x - s * d.y, y: pose.y + s * d.x + c * d.y, theta: pose.theta + d.theta };
}

// ------------------------------------------------------------------ moving the robot (display and commits)

/**
 * The instances a drive moves, and how: `robot` is everything joined to the
 * chassis; each wheel's `spin` set is what its spin mate turns (wheel, hub,
 * screws) and each swerve module's `steer` set what its steer mate turns.
 * Worked out once; `poseAt` then places every instance for an odometry pose
 * and the accumulated wheel and steer angles, with no solver call.
 */
export interface DriveRig {
  geometry: DriveGeometry;
  robot: Set<string>;
  spin: Set<string>[];
  steer: (Set<string> | null)[];
  /** Start transforms. */
  start: Record<string, M16>;
}

export function driveRig(asm: DriveAssembly, driveId: string, poses: Record<string, M16> | null = null): DriveRig {
  const d = asm.drives.find((x) => x.id === driveId);
  if (!d) throw new DriveError(`unknown drive \`${driveId}\``);
  const geometry = driveGeometry(asm, driveId, poses);
  const all = driveMates(d);
  const robot = cluster(asm, d.base);
  const spin = d.wheels.map((w) => {
    const s = cluster(asm, w.instance, all);
    // A loop back to the chassis (a mate the drive does not know about) would spin the whole robot: turn the wheel alone.
    return s.has(d.base) ? new Set([w.instance]) : s;
  });
  const steer = d.wheels.map((w) => {
    if (!w.steer_mate) return null;
    const s = cluster(asm, w.instance, new Set([w.steer_mate]));
    return s.has(d.base) ? null : s;
  });
  const start: Record<string, M16> = {};
  for (const i of asm.instances) start[i.id] = poses?.[i.id] ?? i.transform;
  return { geometry, robot, spin, steer, start };
}

/**
 * Every moved instance's transform with the base at odometry `pose` (from
 * where the rig started), wheel k turned `spin[k]` rad about its positive
 * axis and swerve module k turned `steer[k]` rad about the vertical.
 */
export function poseAt(rig: DriveRig, pose: Pose2, spin: readonly number[], steer: readonly number[] = []): Record<string, M16> {
  const f = rig.geometry.base_frame;
  const local: M16 = [Math.cos(pose.theta), -Math.sin(pose.theta), 0, pose.x, Math.sin(pose.theta), Math.cos(pose.theta), 0, pose.y, 0, 0, 1, 0, 0, 0, 0, 1];
  const move = mul(mul(f, local), invRigid(f));
  const out: Record<string, M16> = {};
  const extra = new Map<string, M16>();
  rig.geometry.wheels.forEach((w, k) => {
    // Steer first (about the module's axis), then spin about the wheel's axis carried round by the steering.
    let st: M16 = IDENT;
    const ss = rig.steer[k];
    if (ss && w.steerWorld && steer[k]) {
      st = rotationAbout(w.steerWorld.origin, w.steerWorld.axis, steer[k]);
      for (const id of ss) extra.set(id, st);
    }
    if (spin[k]) {
      const sp = rotationAbout(point(st, w.world.origin), vector(st, w.world.axis), spin[k]);
      for (const id of rig.spin[k]) extra.set(id, mul(sp, extra.get(id) ?? IDENT));
    }
  });
  for (const id of rig.robot) {
    const t = rig.start[id];
    if (!t) continue;
    const e = extra.get(id);
    out[id] = mul(move, e ? mul(e, t) : t);
  }
  return out;
}

/**
 * A running simulation: twist commands in, odometry and wheel angles out.
 * The commanded twist goes through inverse kinematics (and motor limits),
 * the wheels' speeds back through forward kinematics, and the pose is
 * integrated from the twist the wheels achieve — the same path as the
 * solver's `drive_step`, so a differential asked to strafe stays put.
 */
export class DriveSim {
  pose: Pose2 = { x: 0, y: 0, theta: 0 };
  twist: BodyTwist = { vx: 0, vy: 0, omega: 0 };
  commands: WheelCommand[] = [];
  /** Accumulated wheel turns (rad) about each wheel's positive axis. */
  spin: number[];
  /** Accumulated steering (rad, counter-clockwise from above) per swerve module. */
  steer: number[];
  headings: number[];
  time = 0;
  scale = 1;

  readonly rig: DriveRig;

  constructor(rig: DriveRig) {
    this.rig = rig;
    this.spin = rig.geometry.wheels.map(() => 0);
    this.steer = rig.geometry.wheels.map(() => 0);
    this.headings = rig.geometry.wheels.map((w) => w.heading);
  }

  /** The geometry with the modules steered to where the sim has them. */
  geometry(): DriveGeometry {
    const g = this.rig.geometry;
    return { ...g, wheels: g.wheels.map((w, k) => (w.steer ? steered(w, this.headings[k]) : w)) };
  }

  /** Drives at `cmd` for `dt` seconds; returns the new pose. */
  step(cmd: BodyTwist, dt: number): Pose2 {
    const g = this.geometry();
    this.commands = wheelSpeeds(g, cmd);
    this.scale = limitSpeeds(g, this.commands);
    g.wheels.forEach((w, k) => {
      const c = this.commands[k];
      if (w.steer && c.heading != null) {
        this.steer[k] += wrap(c.heading - this.headings[k]);
        this.headings[k] = c.heading;
      }
    });
    const speeds = this.commands.map((c) => c.speed);
    this.twist = bodyTwist(this.geometry(), speeds, this.headings);
    this.pose = integrate(this.pose, this.twist, dt);
    this.spin = this.spin.map((s, k) => s + speeds[k] * dt);
    this.time += dt;
    return this.pose;
  }

  /** Every moved instance's transform now. */
  transforms(): Record<string, M16> {
    return poseAt(this.rig, this.pose, this.spin, this.steer);
  }

  state(): DriveState {
    return { pose: { ...this.pose }, twist: { ...this.twist }, wheel_speeds: this.commands.map((c) => c.speed), time: this.time };
  }
}

/** rad/s → rpm. */
export const rpm = (radPerS: number) => (radPerS * 60) / (2 * Math.PI);
