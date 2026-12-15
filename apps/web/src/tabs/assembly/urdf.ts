/**
 * URDF export of an assembly: rigid links (groups of parts) joined by mates,
 * written as `robot.urdf` plus one binary STL per link, zipped. Also a
 * structural URDF validator and forward kinematics, so tests (and the
 * export dialog) can check the result without ROS tooling.
 *
 * Conventions of the output:
 * - Units are SI: metres, radians, kg, kg·m². Meshes are written in metres
 *   in their link's frame, so `<mesh>` carries no `scale`.
 * - The root link's frame is the assembly origin. Every other link's frame
 *   is the frame of the joint that attaches it to its parent, so each
 *   joint's axis is `0 0 1`.
 * - A joint's `frame` is the mate's connector A frame (fixed to the side
 *   connector A is on) and `value` the mate's current value. URDF q = 0 is
 *   the mate's zero, so the limits carry over unchanged, and at q = value
 *   the robot reproduces the assembly's current pose.
 * - Joints are oriented away from the root. When the mate's connector A is
 *   on the child side, the joint frame is turned half a turn about its x
 *   axis, which reverses the axis: the child then moves relative to the
 *   parent by the same q as before, so positive motion and the limits keep
 *   their meaning.
 * - URDF is a tree: joints are taken in the order given and one that would
 *   close a loop is left out (with a warning), as are links the root cannot
 *   reach. `fastened` mates become `fixed` joints.
 */
import { strToU8, zipSync } from "fflate";
import { binaryStl } from "../meshFiles";
import { bodyMass, combineMass, inertiaProblem, meshMassProps, type BodyMass } from "./massProps";
import { convexHull, decimate, LOD_RATIO, type MeshLod } from "./meshSimplify";
import { writeMjcf, writeMjcfScene } from "./mjcf";
import { robotExamples } from "./robotExamples";
import { invRigid, type M16 } from "./model";
import { mergeFastenedParts } from "./urdfMerge";

export type V3 = [number, number, number];

export interface UrdfPart {
  name: string;
  /** Part-space millimetres, xyz triples. */
  positions: Float32Array;
  /** null: triangle soup. */
  indices: Uint32Array | null;
  /** Row-major 4×4, part → assembly (mm). */
  transform: number[];
  /** g/cm³; null when unknown. */
  density: number | null;
  material?: string;
  /** kg, entered for a bought part (a servo): its density is then whatever gives this mass. */
  mass?: number | null;
}
export interface UrdfLink { id: string; name: string; parts: UrdfPart[] }
export interface UrdfJoint {
  id: string;
  name: string;
  kind: "revolute" | "slider" | "cylindrical" | "fastened";
  /** Link id of the side the mate's connector A is on. */
  parent: string;
  /** Link id. */
  child: string;
  /** Connector A's frame in assembly coordinates (mm) at the current pose; z is the axis. */
  frame: { origin: V3; x: V3; z: V3 };
  /** Degrees for rotation, mm for slide. */
  limits?: { min?: number; max?: number };
  /** The mate's current value (deg or mm); 0 when absent. */
  value?: number;
}
export interface UrdfInput {
  robotName: string;
  root: string;
  links: UrdfLink[];
  joints: UrdfJoint[];
  /** g/cm³ used for parts without a density; default 1.24 (PLA). */
  defaultDensity?: number;
  /** Joint effort limit written for rotary joints (N·m); default 10. */
  effort?: number;
  /** Joint velocity limit written for rotary joints (rad/s); default 10. */
  velocity?: number;
  /** Level of detail of the visual meshes; default "full". */
  visual?: MeshLod;
  /** Collision geometry; default "visual" (the visual mesh collides). */
  collision?: CollisionMode;
  /** Which robot files go in the zip; default URDF only. */
  formats?: { urdf?: boolean; mjcf?: boolean };
  /**
   * Joints that follow another (by joint id): q = multiplier·q_leader + offset (radians), as belts, gears and path
   * drives couple them in the solver. Written as URDF `<mimic>` and an MJCF joint equality.
   */
  couplings?: { joint: string; leader: string; multiplier: number; offset?: number }[];
  /** A mobile base's drive (base/exportDrive.ts): its wheel and steering joints and kinematics. */
  drive?: UrdfDrive;
  /**
   * The root link is free (a walking or wheeled robot), not welded to the world: the MJCF gets a free joint
   * and starts standing on the floor. A drive implies it.
   */
  floatingBase?: boolean;
}

/** A mobile base's drive as the export writes it (mm and rad/s, the base frame on the ground, x forward). */
export interface UrdfDrive {
  name: string;
  /** differential, mecanum, omni, swerve or tank. */
  kind: string;
  holonomic: boolean;
  /** The base frame in the assembly (row-major, mm): origin on the ground, x forward, z up. */
  baseFrame: number[];
  wheelbase: number;
  trackWidth: number;
  wheels: {
    name: string;
    /** The spin mate's id (the joint it becomes). */
    joint: string;
    /** Swerve: the steering mate's id. */
    steerJoint?: string;
    /** +1 when the steering joint's positive q turns the module counter-clockwise seen from above. */
    steerSign?: number;
    /** Wheel centre on the ground plane (mm, base frame) and rolling radius (mm). */
    position: [number, number];
    radius: number;
    /** Ground direction the centre moves for positive q (base frame, unit). */
    rolling: [number, number];
    /** Rollers on the ground, degrees from the axis towards the rolling direction (mecanum ±45, omni 90). */
    rollerAngle?: number;
    /** Motor output: no-load speed (rad/s) and stall torque (N·m). */
    maxSpeed?: number;
    stallTorque?: number;
  }[];
}
export interface UrdfLinkReport {
  id: string;
  name: string;
  massKg: number;
  densityFlagged: boolean;
  openMesh: boolean;
  triangles: number;
  /** No mass or a non-physical inertia: placeholder values were written. */
  degenerate?: boolean;
  /** Triangles of the decimated visual mesh, when a level of detail was asked for. */
  visualTriangles?: number;
  /** Convex pieces or coarse meshes written for collisions. */
  collisionPieces?: number;
}
export interface UrdfOutput {
  urdf: string;
  /** The MJCF, when it was asked for. */
  mjcf: string | null;
  files: { path: string; data: Uint8Array }[];
  zip: Uint8Array;
  warnings: string[];
  links: UrdfLinkReport[];
  /** Each exported joint: the mate it came from and its name and type in the files. */
  joints: { id: string; name: string; type: string }[];
}

// Effort and velocity are not modelled in the assembly, but URDF requires
// them on every limit. Feetech STS3215 hobby servos (SO-100/101) are about
// 3 N·m and 5 rad/s; the published SO-101 URDF writes 10 and 10, which
// simulators use as caps, not targets, so we match it.
const DEFAULT_EFFORT = 10;
const DEFAULT_VELOCITY = 10;
const PRISMATIC_EFFORT = 100; // N
const PRISMATIC_VELOCITY = 0.5; // m/s
const PRISMATIC_DEFAULT_RANGE = 1; // m each way when the slider has no limits
const PLA = 1.24;
// Simulators reject massless or flat bodies; these are small enough not to
// disturb the dynamics of a real link.
const TINY_MASS = 1e-6;
const TINY_INERTIA = 1e-9;

// ---------------------------------------------------------------- math

const I4: M16 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function mul(a: readonly number[], b: readonly number[]): M16 {
  const o = new Array<number>(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) o[r * 4 + c] = a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + a[r * 4 + 3] * b[12 + c];
  return o;
}

const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: readonly number[], b: readonly number[]): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (v: readonly number[]): V3 | null => {
  const n = Math.hypot(v[0], v[1], v[2]);
  return n > 1e-12 && Number.isFinite(n) ? [v[0] / n, v[1] / n, v[2] / n] : null;
};

/** Rigid frame from an origin and z / x directions (x is re-orthogonalised against z). */
function frameMatrix(f: { origin: V3; x: V3; z: V3 }): M16 | null {
  const z = unit(f.z);
  if (!z || !f.origin.every(Number.isFinite)) return null;
  let x = unit([f.x[0] - dot(f.x, z) * z[0], f.x[1] - dot(f.x, z) * z[1], f.x[2] - dot(f.x, z) * z[2]]);
  // Any perpendicular will do when x is missing or along z: the URDF only
  // needs the axis, and the child's meshes follow whatever frame is chosen.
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

/** URDF rpy (fixed axes: R = Rz(yaw)·Ry(pitch)·Rx(roll)) as a rotation matrix (row-major 4×4). */
export function matrixFromRpy(rpy: readonly number[], xyz: readonly number[] = [0, 0, 0]): M16 {
  const [r, p, y] = rpy;
  const cr = Math.cos(r), sr = Math.sin(r), cp = Math.cos(p), sp = Math.sin(p), cy = Math.cos(y), sy = Math.sin(y);
  return [
    cy * cp, cy * sp * sr - sy * cr, cy * sp * cr + sy * sr, xyz[0],
    sy * cp, sy * sp * sr + cy * cr, sy * sp * cr - cy * sr, xyz[1],
    -sp, cp * sr, cp * cr, xyz[2],
    0, 0, 0, 1,
  ];
}

/**
 * The URDF rpy of a rotation (row-major 4×4). Yaw first, then pitch and roll from the rotation with that yaw
 * taken out (Rz(-yaw)·R = Ry(pitch)·Rx(roll)). Near gimbal lock (pitch ±90°) yaw rests on the two smallest
 * elements and is mostly rounding noise, but roll is solved from elements of order one and absorbs whatever yaw
 * came out as, so the three angles still give back this rotation. (Reading roll and yaw each from their own
 * small elements, as before, put a mate frame tilted 90° off by up to 0.1 rad: 29.6 mm at the SO-101's wrist.)
 */
export function rpyFromMatrix(m: readonly number[]): V3 {
  const yaw = Math.hypot(m[0], m[4]) > 1e-12 ? Math.atan2(m[4], m[0]) : 0;
  const c = Math.cos(yaw), s = Math.sin(yaw);
  // Rows 0 and 1 of Rz(-yaw)·R; row 2 is R's own.
  const n00 = c * m[0] + s * m[4];
  const n11 = -s * m[1] + c * m[5], n12 = -s * m[2] + c * m[6];
  const pitch = Math.atan2(-m[8], n00);
  const roll = Math.atan2(-n12, n11);
  return [roll, pitch, yaw];
}

/** Rotation by `angle` about the unit `axis` through the origin (Rodrigues). */
function axisAngle(axis: V3, angle: number): M16 {
  const [x, y, z] = axis;
  const c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
  return [t * x * x + c, t * x * y - s * z, t * x * z + s * y, 0, t * x * y + s * z, t * y * y + c, t * y * z - s * x, 0, t * x * z - s * y, t * y * z + s * x, t * z * z + c, 0, 0, 0, 0, 1];
}

// ---------------------------------------------------------------- names and text

const fmt = (v: number) => (Math.abs(v) < 1e-12 ? "0" : String(Number(v.toPrecision(9))));
const vec = (v: readonly number[]) => v.map(fmt).join(" ");
const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// "--" may not appear inside an XML comment.
const comment = (s: string) => `<!-- ${s.replace(/-{2,}/g, (m) => m.split("").join(" ")).replace(/-$/, "- ")} -->`;

/** A URDF/ROS-style name: lowercase ASCII letters, digits and underscores, not starting with a digit. */
export function urdfName(raw: string, fallback: string): string {
  let s = raw.normalize("NFKD").toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "");
  if (!s) s = fallback;
  if (/^[0-9]/.test(s)) s = `${fallback}_${s}`;
  return s;
}

function uniqueNamer() {
  const used = new Set<string>();
  return (base: string) => {
    let n = base;
    for (let k = 2; used.has(n); k++) n = `${base}_${k}`;
    used.add(n);
    return n;
  };
}

// ---------------------------------------------------------------- export

interface TreeEdge { joint: UrdfJoint; parent: string; child: string; swapped: boolean; frame: M16 }

/** One collision or visual mesh of a link, in the link's frame (metres). */
export interface LinkMesh { name: string; positions: Float32Array; indices: Uint32Array | null }

/** A link of the robot, ready for a writer: frame, mass properties and meshes. */
export interface ModelLink {
  id: string;
  name: string;
  /** The link frame in the assembly at the current pose (mm). */
  frame: M16;
  mass: number;
  /** m, in the link frame. */
  com: V3;
  /** kg·m² about the centre of mass, link axes, row-major 3×3. */
  inertia: number[];
  visual: LinkMesh[];
  /** Separate convex pieces (hull mode) or one mesh; empty: collide with the visual mesh. */
  collision: LinkMesh[];
  report: UrdfLinkReport;
  /** Some parts' densities were guessed. */
  flagged: boolean;
}

/** A joint of the robot, ready for a writer. */
export interface ModelJoint {
  id: string;
  name: string;
  /** URDF joint type. */
  type: "revolute" | "continuous" | "prismatic" | "fixed";
  parent: string;
  child: string;
  /** Parent link frame → joint frame (mm translation). The child's frame at q = 0. */
  origin: M16;
  /** SI limits (rad or m); null when the joint is continuous or fixed. */
  lower: number | null;
  upper: number | null;
  effort: number;
  velocity: number;
  notes: string[];
  /** This joint follows another: q = multiplier·q_leader + offset. */
  mimic?: { joint: string; multiplier: number; offset: number };
  /** The joint's value at the assembly's current pose (rad or m): the MJCF's "assembly" keyframe. */
  value: number;
}

export interface RobotModel {
  robot: string;
  /** Root first, then breadth-first. */
  links: ModelLink[];
  joints: ModelJoint[];
  warnings: string[];
  flaggedParts: string[];
  defaultDensity: number;
  effort: number;
  velocity: number;
  visual: MeshLod;
  collision: CollisionMode;
  /** The drive, with each wheel's (and swerve module's) exported joint name. */
  drive?: UrdfDrive & { baseLink: string; wheelJoints: string[]; steerJoints: (string | null)[] };
  /** The root moves freely (floatingBase or a drive). */
  floating: boolean;
  /** The lowest point of the robot at the current pose, in the root frame (m): where the floor goes. */
  groundZ: number;
}

/** Collision geometry: the visual mesh itself, convex hulls of the larger parts, or one coarse mesh. */
export type CollisionMode = "visual" | "hull" | "simplified";
/** At most this many hulls per link, the largest parts first. */
const MAX_HULLS = 16;

/** The robot an assembly's links and mates describe: the tree, frames, masses and meshes, before any file format. */
export function robotModel(input: UrdfInput): RobotModel {
  // Fastened hardware folds into its link (R5F-28, urdfMerge.ts).
  input = mergeFastenedParts(input).input;
  const warnings: string[] = [];
  const rho0 = input.defaultDensity != null && input.defaultDensity > 0 ? input.defaultDensity : PLA;
  const effort = input.effort ?? DEFAULT_EFFORT;
  const velocity = input.velocity ?? DEFAULT_VELOCITY;
  const lod: MeshLod = input.visual ?? "full";
  const collisionMode: CollisionMode = input.collision ?? "visual";

  const links = new Map<string, UrdfLink>();
  for (const l of input.links) {
    if (links.has(l.id)) warnings.push(`Link "${l.name}" appears twice; the second copy is ignored.`);
    else links.set(l.id, l);
  }
  let root = input.root;
  if (!links.has(root)) {
    const first = input.links[0];
    if (!first) throw new Error("URDF export needs at least one link");
    warnings.push(`The root link is not among the links; "${first.name}" is used as the root.`);
    root = first.id;
  }
  const label = (id: string) => links.get(id)?.name ?? id;

  // Joints that can take part at all.
  const usable: { joint: UrdfJoint; frame: M16 }[] = [];
  for (const j of input.joints) {
    if (!links.has(j.parent) || !links.has(j.child)) { warnings.push(`Joint "${j.name}" refers to a link that is not exported; it is left out.`); continue; }
    if (j.parent === j.child) { warnings.push(`Joint "${j.name}" joins "${label(j.parent)}" to itself (both sides are in one link); it is left out.`); continue; }
    const frame = frameMatrix(j.frame);
    if (!frame) { warnings.push(`Joint "${j.name}" has no valid axis; it is left out.`); continue; }
    usable.push({ joint: j, frame });
  }

  // URDF is a tree. Joints are taken in the order given and one that would
  // close a loop with those before it is dropped, so the user decides which
  // mate of a closed chain is lost by its place in the list (union-find).
  const group = new Map<string, string>();
  const find = (a: string): string => {
    let r = a;
    while (group.get(r) !== undefined && group.get(r) !== r) r = group.get(r)!;
    group.set(a, r);
    return r;
  };
  const spanning: typeof usable = [];
  for (const u of usable) {
    const a = find(u.joint.parent), b = find(u.joint.child);
    if (a === b) { warnings.push(`Joint "${u.joint.name}" would close a kinematic loop (URDF is a tree); it is left out.`); continue; }
    group.set(a, b);
    spanning.push(u);
  }
  // Breadth-first from the root, so every joint points away from it.
  const reached = new Set([root]);
  const order = [root];
  const tree: TreeEdge[] = [];
  for (let qi = 0; qi < order.length; qi++) {
    const at = order[qi];
    for (const { joint: j, frame } of spanning) {
      if (j.parent !== at && j.child !== at) continue;
      const other = j.parent === at ? j.child : j.parent;
      if (reached.has(other)) continue;
      reached.add(other);
      order.push(other);
      tree.push({ joint: j, parent: at, child: other, swapped: j.parent !== at, frame });
    }
  }
  for (const id of links.keys()) if (!reached.has(id)) warnings.push(`Link "${label(id)}" is not connected to the root "${label(root)}" by any joint; it is left out.`);
  for (const { joint: j } of spanning) if (!reached.has(j.parent)) warnings.push(`Joint "${j.name}" connects only links that are left out; it is left out too.`);

  // Current-pose frame of every link (assembly coordinates, mm).
  const linkFrame = new Map<string, M16>([[root, I4]]);
  const jointParentFrame = new Map<TreeEdge, M16>();
  for (const e of tree) {
    const v = e.joint.value ?? 0;
    const motion = e.joint.kind === "slider" ? transZ(v) : e.joint.kind === "fastened" ? I4 : rotZ((v * Math.PI) / 180);
    // Connector A's frame rides on the child when the joint is reversed;
    // the parent-side frame is then B's (A moved by the joint value),
    // turned so its z points the other way.
    const jp = e.swapped ? mul(mul(e.frame, motion), HALF_TURN_X) : e.frame;
    jointParentFrame.set(e, jp);
    linkFrame.set(e.child, mul(jp, motion));
  }

  // Names.
  const linkName = new Map<string, string>();
  const nameLink = uniqueNamer();
  for (const id of order) linkName.set(id, nameLink(urdfName(links.get(id)!.name, "link")));
  const nameJoint = uniqueNamer();
  const robot = urdfName(input.robotName, "robot");

  // Links: mass properties and meshes.
  const flaggedParts: string[] = [];
  const modelLinks: ModelLink[] = [];
  for (const id of order) {
    const link = links.get(id)!;
    const name = linkName.get(id)!;
    const F = linkFrame.get(id)!;
    const toLink = invRigid(F);
    const bodies: BodyMass[] = [];
    const meshes: (LinkMesh & { size: number })[] = [];
    let triangles = 0, open = false, flagged = false;
    for (const p of link.parts) {
      const props = meshMassProps(p.positions, p.indices, p.transform);
      if (!props.triangles) continue;
      triangles += props.triangles;
      if (props.openMesh) { open = true; warnings.push(`Part "${p.name}" in link "${name}" is not a closed mesh; its mass and inertia are estimates.`); }
      let rho = p.density;
      if (rho == null || !(rho > 0)) {
        rho = rho0;
        flagged = true;
        flaggedParts.push(`${name}/${p.name}`);
      }
      bodies.push(p.mass != null && p.mass > 0 && props.volume > 0 ? bodyMass(props, (p.mass * 1e6) / props.volume) : bodyMass(props, rho));
      const m = mul(toLink, p.transform);
      const P = p.positions;
      const out = new Float32Array(P.length);
      let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i + 2 < P.length; i += 3) {
        const x = P[i], y = P[i + 1], z = P[i + 2];
        out[i] = (m[0] * x + m[1] * y + m[2] * z + m[3]) / 1000;
        out[i + 1] = (m[4] * x + m[5] * y + m[6] * z + m[7]) / 1000;
        out[i + 2] = (m[8] * x + m[9] * y + m[10] * z + m[11]) / 1000;
        for (let k = 0; k < 3; k++) {
          lo[k] = Math.min(lo[k], out[i + k]);
          hi[k] = Math.max(hi[k], out[i + k]);
        }
      }
      if (!P.length) lo = hi = [0, 0, 0];
      meshes.push({ name: p.name, positions: out, indices: p.indices, size: Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) });
    }
    let { mass, com, inertia } = combineMass(bodies, F);
    let degenerate = false;
    if (!(mass > 0) || !Number.isFinite(mass)) {
      degenerate = true;
      mass = TINY_MASS;
      com = [0, 0, 0];
      inertia = [TINY_INERTIA, 0, 0, 0, TINY_INERTIA, 0, 0, 0, TINY_INERTIA];
      warnings.push(`Link "${name}" has no solid geometry; a placeholder mass of ${TINY_MASS} kg is written so simulators load it.`);
    } else if (inertiaProblem(inertia)) {
      degenerate = true;
      const d = Math.max(TINY_INERTIA * 1e-3, 1e-6 * (inertia[0] + inertia[4] + inertia[8]));
      inertia = inertia.map((v, k) => (k % 4 === 0 ? v + d : v));
      if (inertiaProblem(inertia)) inertia = [TINY_INERTIA, 0, 0, 0, TINY_INERTIA, 0, 0, 0, TINY_INERTIA];
      warnings.push(`Link "${name}" has a non-physical inertia (flat or open geometry); it was regularised.`);
    }
    const visual: LinkMesh[] = meshes.map((x) => {
      if (lod === "full") return { name: x.name, positions: x.positions, indices: x.indices };
      const d = decimate(x.positions, x.indices, LOD_RATIO[lod], 24);
      return { name: x.name, positions: d.positions, indices: d.indices };
    });
    let collision: LinkMesh[] = [];
    if (collisionMode === "simplified" && meshes.length) {
      collision = meshes.map((x) => {
        const d = decimate(x.positions, x.indices, LOD_RATIO.low, 12);
        return { name: x.name, positions: d.positions, indices: d.indices };
      });
    } else if (collisionMode === "hull" && meshes.length) {
      // Fasteners and other small parts add nothing a simulator needs: the parts that make up the link's shape get a hull each.
      const biggest = Math.max(...meshes.map((x) => x.size));
      const big = [...meshes].sort((a, b) => b.size - a.size).filter((x) => x.size >= biggest * 0.15).slice(0, MAX_HULLS);
      for (const x of big) {
        const h = convexHull(x.positions);
        if (h) collision.push({ name: x.name, positions: h.positions, indices: h.indices });
      }
      const skipped = meshes.length - collision.length;
      if (skipped > 0) warnings.push(`Link "${name}": ${collision.length} convex hull${collision.length === 1 ? "" : "s"} for collisions; ${skipped} small part${skipped === 1 ? "" : "s"} (fasteners) left out of the collision shape.`);
    }
    const visualTris = visual.reduce((n, x) => n + (x.indices ? x.indices.length / 3 : x.positions.length / 9), 0);
    const report: UrdfLinkReport = { id, name, massKg: mass, densityFlagged: flagged, openMesh: open, triangles, ...(lod !== "full" ? { visualTriangles: Math.round(visualTris) } : {}), ...(collision.length ? { collisionPieces: collision.length } : {}), ...(degenerate ? { degenerate } : {}) };
    modelLinks.push({ id, name, frame: F, mass, com, inertia, visual, collision, report, flagged });
  }
  if (flaggedParts.length) warnings.push(`No density for ${flaggedParts.length} part(s); ${rho0} g/cm³ assumed: ${flaggedParts.join(", ")}.`);

  // Joints. A drive's wheels turn without end at their motors' speed and torque; its steering turns without end too.
  const wheelOf = new Map((input.drive?.wheels ?? []).map((w) => [w.joint, w]));
  const steerOf = new Map((input.drive?.wheels ?? []).filter((w) => w.steerJoint).map((w) => [w.steerJoint!, w]));
  const exported = new Map<string, string>();
  const joints: ModelJoint[] = [];
  for (const e of tree) {
    const j = e.joint;
    const name = nameJoint(urdfName(j.name, "joint"));
    const jp = jointParentFrame.get(e)!;
    const origin = mul(invRigid(linkFrame.get(e.parent)!), jp);
    const lim = j.limits ?? {};
    const finite = (v: number | undefined): v is number => v != null && Number.isFinite(v);
    let type: ModelJoint["type"];
    let lower: number | null = null, upper: number | null = null;
    let eff = effort, vel = velocity;
    const notes: string[] = [];
    if (e.swapped) notes.push("connector A is on the child, so the frame is turned half a turn about x: positive motion and the limits keep the mate's meaning");
    if (j.kind === "fastened") {
      type = "fixed";
    } else if (j.kind === "slider") {
      type = "prismatic";
      eff = PRISMATIC_EFFORT;
      vel = PRISMATIC_VELOCITY;
      lower = finite(lim.min) ? lim.min / 1000 : -PRISMATIC_DEFAULT_RANGE;
      upper = finite(lim.max) ? lim.max / 1000 : PRISMATIC_DEFAULT_RANGE;
      if (!finite(lim.min) || !finite(lim.max)) {
        warnings.push(`Slider "${name}" has no ${!finite(lim.min) && !finite(lim.max) ? "limits" : finite(lim.min) ? "upper limit" : "lower limit"}; URDF needs them, ±${PRISMATIC_DEFAULT_RANGE} m is written.`);
        notes.push(`limits not set in the assembly: ±${PRISMATIC_DEFAULT_RANGE} m written`);
      }
      if (lower > upper) [lower, upper] = [upper, lower];
    } else if (wheelOf.has(j.id) || steerOf.has(j.id)) {
      type = "continuous";
      const w = wheelOf.get(j.id);
      if (w) {
        if (w.stallTorque) eff = w.stallTorque;
        if (w.maxSpeed) vel = w.maxSpeed;
        const how = w.rollerAngle == null ? "" : `, rollers at ${w.rollerAngle} deg`;
        notes.push(`wheel ${w.name} of the ${input.drive!.kind} base: positive q rolls its centre along (${w.rolling.map((v) => fmt(v)).join(", ")}) in the base frame, radius ${fmt(w.radius / 1000)} m${how}`);
      } else {
        const sw = steerOf.get(j.id)!;
        notes.push(`steering of swerve module ${sw.name}: positive q turns it ${sw.steerSign != null && sw.steerSign < 0 ? "clockwise" : "counter-clockwise"} seen from above`);
      }
    } else {
      if (j.kind === "cylindrical") warnings.push(`Cylindrical mate "${name}" is exported as a rotary joint; its slide is dropped (URDF joints have one degree of freedom).`);
      if (finite(lim.min) && finite(lim.max)) {
        type = "revolute";
        lower = (lim.min * Math.PI) / 180;
        upper = (lim.max * Math.PI) / 180;
        if (lower > upper) [lower, upper] = [upper, lower];
      } else {
        type = "continuous";
        warnings.push(`Joint "${name}" has ${finite(lim.min) || finite(lim.max) ? "only one limit" : "no limits"}; it is exported as a continuous joint.`);
      }
    }
    const value = type === "fixed" ? 0 : type === "prismatic" ? (j.value ?? 0) / 1000 : ((j.value ?? 0) * Math.PI) / 180;
    joints.push({ id: j.id, name, type, parent: linkName.get(e.parent)!, child: linkName.get(e.child)!, origin, lower, upper, effort: eff, velocity: vel, notes, value });
    exported.set(j.id, name);
  }
  for (const c of input.couplings ?? []) {
    const f = joints.find((j) => j.id === c.joint), l = joints.find((j) => j.id === c.leader);
    // A follower of a follower is not mimicked (simulators read one level); neither is a fixed joint.
    if (!f || !l || f === l || f.type === "fixed" || l.type === "fixed" || f.mimic || (input.couplings ?? []).some((x) => x.joint === c.leader)) continue;
    if ((f.type === "prismatic") !== (l.type === "prismatic")) continue;
    f.mimic = { joint: l.name, multiplier: c.multiplier, offset: c.offset ?? 0 };
    f.notes.push(`follows ${l.name} (a belt, gear or path drive): q = ${fmt(c.multiplier)}·q(${l.name}) + ${fmt(c.offset ?? 0)}`);
  }
  let drive: RobotModel["drive"];
  if (input.drive) {
    const d = input.drive;
    const missing = d.wheels.filter((w) => !exported.has(w.joint)).map((w) => w.name);
    if (missing.length) warnings.push(`The drive's wheel${missing.length === 1 ? "" : "s"} ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} not on a joint the robot reaches; the drive is written without ${missing.length === 1 ? "it" : "them"}.`);
    drive = {
      ...d, wheels: d.wheels.filter((w) => exported.has(w.joint)), baseLink: linkName.get(root)!,
      wheelJoints: d.wheels.filter((w) => exported.has(w.joint)).map((w) => exported.get(w.joint)!),
      steerJoints: d.wheels.filter((w) => exported.has(w.joint)).map((w) => (w.steerJoint ? exported.get(w.steerJoint) ?? null : null)),
    };
  }
  // The floor: the lowest vertex of any part at the current pose, in the root link's frame (the assembly's, I4).
  let groundZ = Infinity;
  for (const l of input.links) {
    if (!reached.has(l.id)) continue;
    for (const part of l.parts) {
      const t = part.transform, p = part.positions;
      for (let i = 2; i < p.length; i += 3) {
        const z = t[8] * p[i - 2] + t[9] * p[i - 1] + t[10] * p[i] + t[11];
        if (z < groundZ) groundZ = z;
      }
    }
  }
  const floating = !!input.floatingBase || !!drive;
  return {
    robot, links: modelLinks, joints, warnings, flaggedParts, defaultDensity: rho0, effort, velocity, visual: lod, collision: collisionMode,
    ...(drive ? { drive } : {}), floating, groundZ: Number.isFinite(groundZ) ? groundZ / 1000 : 0,
  };
}

/** MuJoCo refuses a mesh of more than this many faces (its STL decoder's limit). */
export const MJCF_MAX_FACES = 200_000;

const triangleCount = (m: LinkMesh) => (m.indices ? m.indices.length : m.positions.length / 3) / 3;

/**
 * A link's visual meshes in pieces of at most `max` triangles, losslessly: whole part meshes first, a part bigger
 * than `max` cut into runs of its own triangles. (Decimating instead tears thin shells apart.)
 */
export function meshChunks(meshes: readonly LinkMesh[], max = MJCF_MAX_FACES): LinkMesh[][] {
  const chunks: LinkMesh[][] = [];
  let cur: LinkMesh[] = [];
  let n = 0;
  const flush = () => {
    if (cur.length) chunks.push(cur);
    cur = [];
    n = 0;
  };
  for (const m of meshes) {
    const t = triangleCount(m);
    if (t > max) {
      flush();
      for (let first = 0; first < t; first += max) {
        const count = Math.min(max, t - first);
        const tri = new Float32Array(count * 9);
        for (let k = 0; k < count; k++) {
          for (let c = 0; c < 3; c++) {
            const v = m.indices ? m.indices[(first + k) * 3 + c] : (first + k) * 3 + c;
            tri.set(m.positions.subarray(v * 3, v * 3 + 3), k * 9 + c * 3);
          }
        }
        chunks.push([{ name: m.name, positions: tri, indices: null }]);
      }
      continue;
    }
    if (n + t > max) flush();
    cur.push(m);
    n += t;
  }
  flush();
  return chunks;
}

/**
 * The files a robot model's meshes go in: one visual STL per link, and its collision pieces. With `mjcf`, a link
 * whose visual mesh is over MuJoCo's face limit also gets lossless pieces (`<link>_part<k>.stl`) for the MJCF;
 * the URDF keeps the single STL.
 */
function meshFiles(model: RobotModel, mjcf = false): { files: { path: string; data: Uint8Array }[]; visual: Map<string, string>; visualParts: Map<string, string[]>; collision: Map<string, string[]> } {
  const files: { path: string; data: Uint8Array }[] = [];
  const visual = new Map<string, string>();
  const visualParts = new Map<string, string[]>();
  const collision = new Map<string, string[]>();
  for (const l of model.links) {
    if (l.visual.length) {
      const path = `meshes/${l.name}.stl`;
      files.push({ path, data: binaryStl(l.visual) });
      visual.set(l.id, path);
      if (mjcf && l.visual.reduce((t, m) => t + triangleCount(m), 0) > MJCF_MAX_FACES) {
        visualParts.set(l.id, meshChunks(l.visual).map((chunk, k) => {
          const piece = `meshes/${l.name}_part${k}.stl`;
          files.push({ path: piece, data: binaryStl(chunk) });
          return piece;
        }));
      }
    }
    if (model.collision === "simplified" && l.collision.length) {
      const path = `meshes/${l.name}_collision.stl`;
      files.push({ path, data: binaryStl(l.collision) });
      collision.set(l.id, [path]);
    } else if (model.collision === "hull" && l.collision.length) {
      const paths = l.collision.map((c, k) => {
        const path = `meshes/${l.name}_hull${k}.stl`;
        files.push({ path, data: binaryStl([c]) });
        return path;
      });
      if (paths.length) collision.set(l.id, paths);
    }
  }
  return { files, visual, visualParts, collision };
}

/** The URDF of a robot model. */
export function writeUrdf(model: RobotModel, mesh: { visual: Map<string, string>; collision: Map<string, string[]> }): string {
  const linkXml: string[] = [];
  for (const l of model.links) {
    const { com, inertia, mass } = l;
    const lines = [`  <link name="${attr(l.name)}">`];
    if (l.flagged) lines.push(`    ${comment(`density unknown for some parts; ${model.defaultDensity} g/cm3 assumed`)}`);
    lines.push(
      "    <inertial>",
      `      <origin xyz="${vec(com)}" rpy="0 0 0"/>`,
      `      <mass value="${fmt(mass)}"/>`,
      `      <inertia ixx="${fmt(inertia[0])}" ixy="${fmt(inertia[1])}" ixz="${fmt(inertia[2])}" iyy="${fmt(inertia[4])}" iyz="${fmt(inertia[5])}" izz="${fmt(inertia[8])}"/>`,
      "    </inertial>",
    );
    const v = mesh.visual.get(l.id);
    const geom = (path: string) => [`      <origin xyz="0 0 0" rpy="0 0 0"/>`, `      <geometry>`, `        <mesh filename="${attr(path)}"/>`, `      </geometry>`];
    if (v) lines.push("    <visual>", ...geom(v), "    </visual>");
    const cList = mesh.collision.get(l.id);
    const cols = cList?.length ? cList : (v ? [v] : []);
    for (const c of cols) lines.push("    <collision>", ...geom(c), "    </collision>");
    lines.push("  </link>");
    linkXml.push(lines.join("\n"));
  }
  const jointXml: string[] = [];
  for (const j of model.joints) {
    const lines = [`  <joint name="${attr(j.name)}" type="${j.type}">`];
    for (const n of j.notes) lines.push(`    ${comment(n)}`);
    const o = j.origin;
    lines.push(
      `    <origin xyz="${vec([o[3] / 1000, o[7] / 1000, o[11] / 1000])}" rpy="${vec(rpyFromMatrix(o))}"/>`,
      `    <parent link="${attr(j.parent)}"/>`,
      `    <child link="${attr(j.child)}"/>`,
    );
    if (j.type !== "fixed") lines.push(`    <axis xyz="0 0 1"/>`);
    if (j.type === "revolute" || j.type === "prismatic") lines.push(`    <limit lower="${fmt(j.lower!)}" upper="${fmt(j.upper!)}" effort="${fmt(j.effort)}" velocity="${fmt(j.velocity)}"/>`);
    else if (j.type === "continuous") lines.push(`    <limit effort="${fmt(j.effort)}" velocity="${fmt(j.velocity)}"/>`);
    if (j.mimic) lines.push(`    <mimic joint="${attr(j.mimic.joint)}" multiplier="${fmt(j.mimic.multiplier)}" offset="${fmt(j.mimic.offset)}"/>`);
    lines.push("  </joint>");
    jointXml.push(lines.join("\n"));
  }
  const head = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    comment("Generated by Thrivima from an assembly."),
    comment("Units: metres, radians, kg, kg m^2. Meshes are binary STL in metres in each link's frame (no scale)."),
    comment("q = 0 is each mate's zero position; at the mates' current values the robot matches the assembly's pose."),
    comment(`Effort and velocity limits are not modelled in the assembly: rotary joints get ${model.effort} N m and ${model.velocity} rad/s, sliders ${PRISMATIC_EFFORT} N and ${PRISMATIC_VELOCITY} m/s.`),
  ];
  if (model.visual !== "full") head.push(comment(`Visual meshes decimated to the "${model.visual}" level of detail.`));
  if (model.collision !== "visual") head.push(comment(model.collision === "hull" ? "Collision geometry: a convex hull per larger part." : "Collision geometry: coarse decimated meshes."));
  if (model.flaggedParts.length) head.push(comment(`Masses assume ${model.defaultDensity} g/cm3 for parts with no density: ${model.flaggedParts.join(", ")}`));
  return [...head, `<robot name="${attr(model.robot)}">`, ...linkXml, ...jointXml, ...driveXml(model), `</robot>`, ""].join("\n");
}

/**
 * The drive as a <mobile_base> element (URDF parsers skip elements they do
 * not know, as they do <gazebo>): the kinematics type, the base link, the
 * ground frame in it, and per wheel its joint, place, radius, rolling
 * direction and rollers. Metres and radians; the same data is in drive.json.
 */
function driveXml(model: RobotModel): string[] {
  const d = model.drive;
  if (!d) return [];
  const root = model.links[0];
  // The base frame in the root link's frame (the root link's frame is the assembly's at export).
  const f = root ? mul(invRigid(root.frame), d.baseFrame) : d.baseFrame;
  const out = [
    `  ${comment(`Mobile base: ${d.kind}${d.holonomic ? " (holonomic)" : ""}. Wheel speeds for a body twist (vx, vy, wz) in the base frame: q_dot = (v_contact . e) / r with v_contact = (vx - wz*y, vy + wz*x) and e = rolling + cot(roller_angle) * axle; swerve modules steer to atan2(vy + wz*x, vx - wz*y).`)}`,
    `  <mobile_base name="${attr(d.name)}" type="${attr(d.kind)}" holonomic="${d.holonomic}" base_link="${attr(d.baseLink)}" wheelbase="${fmt(d.wheelbase / 1000)}" track_width="${fmt(d.trackWidth / 1000)}">`,
    `    <base_frame xyz="${vec([f[3] / 1000, f[7] / 1000, f[11] / 1000])}" rpy="${vec(rpyFromMatrix(f))}"/>`,
  ];
  d.wheels.forEach((w, k) => {
    const attrs = [
      `name="${attr(w.name)}"`, `joint="${attr(d.wheelJoints[k])}"`, `xy="${vec(w.position.map((v) => v / 1000))}"`, `radius="${fmt(w.radius / 1000)}"`, `rolling="${vec(w.rolling)}"`,
      ...(w.rollerAngle != null ? [`roller_angle="${fmt((w.rollerAngle * Math.PI) / 180)}"`] : []),
      ...(d.steerJoints[k] ? [`steer_joint="${attr(d.steerJoints[k]!)}"`, `steer_sign="${w.steerSign ?? 1}"`] : []),
      ...(w.maxSpeed ? [`max_speed="${fmt(w.maxSpeed)}"`] : []), ...(w.stallTorque ? [`stall_torque="${fmt(w.stallTorque)}"`] : []),
    ];
    out.push(`    <wheel ${attrs.join(" ")}/>`);
  });
  out.push("  </mobile_base>");
  return out;
}

/** drive.json: the drive's kinematics for code (SI units, the exported joint names). */
function driveJson(model: RobotModel): string | null {
  const d = model.drive;
  if (!d) return null;
  const root = model.links[0];
  const f = root ? mul(invRigid(root.frame), d.baseFrame) : d.baseFrame;
  return `${JSON.stringify({
    name: d.name, type: d.kind, holonomic: d.holonomic, base_link: d.baseLink,
    base_frame: { xyz: [f[3] / 1000, f[7] / 1000, f[11] / 1000], rpy: rpyFromMatrix(f) },
    wheelbase: d.wheelbase / 1000, track_width: d.trackWidth / 1000,
    units: { length: "m", angle: "rad", speed: "rad/s", torque: "N m" },
    wheels: d.wheels.map((w, k) => ({
      name: w.name, joint: d.wheelJoints[k], xy: w.position.map((v) => v / 1000), radius: w.radius / 1000, rolling: w.rolling,
      ...(w.rollerAngle != null ? { roller_angle: (w.rollerAngle * Math.PI) / 180 } : {}),
      ...(d.steerJoints[k] ? { steer_joint: d.steerJoints[k], steer_sign: w.steerSign ?? 1 } : {}),
      ...(w.maxSpeed ? { max_speed: w.maxSpeed } : {}), ...(w.stallTorque ? { stall_torque: w.stallTorque } : {}),
    })),
  }, null, 1)}\n`;
}

/** The URDF (and, asked for, the MJCF) of an assembly's links and mates, its meshes and the zip of all of them. */
export function buildUrdf(input: UrdfInput): UrdfOutput {
  const model = robotModel(input);
  const formats = input.formats ?? { urdf: true };
  const mesh = meshFiles(model, !!formats.mjcf);
  const urdf = writeUrdf(model, mesh);
  const mjcf = formats.mjcf ? writeMjcf(model, mesh) : null;
  const examples = robotExamples(model, { urdf: formats.urdf !== false, mjcf: !!mjcf });
  const all = [
    ...(formats.urdf !== false ? [{ path: "robot.urdf", data: strToU8(urdf) }] : []),
    ...(mjcf ? [{ path: "robot.xml", data: strToU8(mjcf) }, { path: "scene.xml", data: strToU8(writeMjcfScene(model)) }] : []),
    ...examples.map((f) => ({ path: f.path, data: strToU8(f.text) })),
    ...(model.drive ? [{ path: "drive.json", data: strToU8(driveJson(model)!) }] : []),
    ...mesh.files,
  ];
  const zip = zipSync(Object.fromEntries(all.map((f) => [f.path, f.data])));
  return {
    urdf, mjcf, files: all, zip, warnings: model.warnings, links: model.links.map((l) => l.report),
    joints: model.joints.map((j) => ({ id: j.id, name: j.name, type: j.type })),
  };
}

// ---------------------------------------------------------------- XML

export interface XmlNode { name: string; attrs: Record<string, string>; children: XmlNode[] }

const isNameStart = (c: string) => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_" || c === ":" || c > "\u007f";
const isNameChar = (c: string) => isNameStart(c) || (c >= "0" && c <= "9") || c === "-" || c === ".";
const isSpace = (c: string) => c === " " || c === "\t" || c === "\n" || c === "\r";

function decodeEntities(s: string, at: number): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|lt|gt|amp|quot|apos);|&/g, (m, e: string | undefined) => {
    if (!e) throw new Error(`stray "&" at ${at}`);
    if (e[0] === "#") return String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" }[e] ?? m;
  });
}

/**
 * A small, strict XML parser: elements and attributes only (text, comments,
 * processing instructions and CDATA are skipped). Enough for URDF, and it
 * runs in Node where there is no DOMParser. Throws on malformed input.
 */
export function parseXml(src: string): XmlNode {
  let i = src.charCodeAt(0) === 0xfeff ? 1 : 0;
  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;
  const skipTo = (end: string, what: string) => {
    const k = src.indexOf(end, i);
    if (k < 0) throw new Error(`unterminated ${what} at ${i}`);
    i = k + end.length;
  };
  const readName = () => {
    const s = i;
    if (i >= src.length || !isNameStart(src[i])) throw new Error(`expected a name at ${i}`);
    while (i < src.length && isNameChar(src[i])) i++;
    return src.slice(s, i);
  };
  while (i < src.length) {
    if (src[i] !== "<") {
      const k = src.indexOf("<", i);
      const text = src.slice(i, k < 0 ? src.length : k);
      if (!stack.length && text.trim()) throw new Error(`text outside the root element at ${i}`);
      i = k < 0 ? src.length : k;
      continue;
    }
    if (src.startsWith("<?", i)) { skipTo("?>", "processing instruction"); continue; }
    if (src.startsWith("<!--", i)) { skipTo("-->", "comment"); continue; }
    if (src.startsWith("<![CDATA[", i)) { if (!stack.length) throw new Error(`CDATA outside the root at ${i}`); skipTo("]]>", "CDATA"); continue; }
    if (src.startsWith("<!", i)) { if (stack.length || root) throw new Error(`unexpected declaration at ${i}`); skipTo(">", "declaration"); continue; }
    if (src.startsWith("</", i)) {
      i += 2;
      const name = readName();
      while (i < src.length && isSpace(src[i])) i++;
      if (src[i] !== ">") throw new Error(`expected ">" at ${i}`);
      i++;
      const open = stack.pop();
      if (!open || open.name !== name) throw new Error(`</${name}> does not close <${open?.name ?? "nothing"}>`);
      continue;
    }
    i++;
    const node: XmlNode = { name: readName(), attrs: {}, children: [] };
    for (;;) {
      const s = i;
      while (i < src.length && isSpace(src[i])) i++;
      if (i >= src.length) throw new Error(`unterminated tag <${node.name}>`);
      if (src[i] === ">" || src.startsWith("/>", i)) break;
      if (i === s) throw new Error(`expected a space before an attribute at ${i}`);
      const an = readName();
      while (isSpace(src[i])) i++;
      if (src[i] !== "=") throw new Error(`attribute ${an} has no value at ${i}`);
      i++;
      while (isSpace(src[i])) i++;
      const q = src[i];
      if (q !== '"' && q !== "'") throw new Error(`attribute ${an} is not quoted at ${i}`);
      const end = src.indexOf(q, i + 1);
      if (end < 0) throw new Error(`unterminated attribute ${an}`);
      const raw = src.slice(i + 1, end);
      if (raw.includes("<")) throw new Error(`"<" in attribute ${an}`);
      if (an in node.attrs) throw new Error(`duplicate attribute ${an} on <${node.name}>`);
      node.attrs[an] = decodeEntities(raw, i);
      i = end + 1;
    }
    const selfClosing = src[i] === "/";
    i += selfClosing ? 2 : 1;
    if (stack.length) stack[stack.length - 1].children.push(node);
    else if (root) throw new Error(`second root element <${node.name}>`);
    else root = node;
    if (!selfClosing) stack.push(node);
  }
  if (stack.length) throw new Error(`<${stack[stack.length - 1].name}> is not closed`);
  if (!root) throw new Error("no root element");
  return root;
}

const child = (n: XmlNode, name: string) => n.children.find((c) => c.name === name);
const kids = (n: XmlNode, name: string) => n.children.filter((c) => c.name === name);

/** Three numbers from an attribute, or null when present but malformed; `dflt` when absent. */
function triple(s: string | undefined, dflt: V3): V3 | null {
  if (s == null) return dflt;
  const p = s.trim().split(/\s+/).map(Number);
  return p.length === 3 && p.every(Number.isFinite) ? (p as V3) : null;
}

const JOINT_TYPES = new Set(["revolute", "continuous", "prismatic", "fixed", "floating", "planar"]);

/**
 * Structural problems that would stop a URDF loader (urdfdom, PyBullet,
 * MuJoCo, yourdfpy) or a simulator: [] when none. `files` lists the paths
 * shipped with it; every mesh must be among them.
 */
export function validateUrdf(xml: string, files?: readonly string[]): string[] {
  let doc: XmlNode;
  try { doc = parseXml(xml); } catch (e) { return [`not well-formed XML: ${(e as Error).message}`]; }
  const errs: string[] = [];
  if (doc.name !== "robot") return [`the root element is <${doc.name}>, not <robot>`];
  if (!doc.attrs.name) errs.push("<robot> has no name");
  const fileSet = files ? new Set(files) : null;

  const linkNames = new Set<string>();
  for (const l of kids(doc, "link")) {
    const n = l.attrs.name;
    if (!n) { errs.push("a <link> has no name"); continue; }
    if (linkNames.has(n)) errs.push(`link "${n}" is defined twice`);
    linkNames.add(n);
    const inertial = child(l, "inertial");
    if (inertial) {
      const m = Number(child(inertial, "mass")?.attrs.value);
      if (!(m > 0) || !Number.isFinite(m)) errs.push(`link "${n}": mass must be positive`);
      const t = child(inertial, "inertia");
      const keys = ["ixx", "ixy", "ixz", "iyy", "iyz", "izz"] as const;
      const v = keys.map((k) => Number(t?.attrs[k]));
      if (!t || !v.every(Number.isFinite)) errs.push(`link "${n}": <inertia> needs numeric ${keys.join(", ")}`);
      else {
        const p = inertiaProblem([v[0], v[1], v[2], v[1], v[3], v[4], v[2], v[4], v[5]]);
        if (p) errs.push(`link "${n}": ${p}`);
      }
      const o = child(inertial, "origin");
      if (o && (!triple(o.attrs.xyz, [0, 0, 0]) || !triple(o.attrs.rpy, [0, 0, 0]))) errs.push(`link "${n}": malformed inertial origin`);
    }
    for (const part of [...kids(l, "visual"), ...kids(l, "collision")]) {
      const g = child(part, "geometry");
      if (!g || !g.children.length) { errs.push(`link "${n}": <${part.name}> has no geometry`); continue; }
      const mesh = child(g, "mesh");
      if (mesh) {
        const f = mesh.attrs.filename;
        if (!f) errs.push(`link "${n}": <mesh> has no filename`);
        else if (fileSet && !fileSet.has(f)) errs.push(`link "${n}": mesh "${f}" is not in the package`);
        if (mesh.attrs.scale != null && !triple(mesh.attrs.scale, [1, 1, 1])) errs.push(`link "${n}": malformed mesh scale`);
      }
    }
  }
  if (!linkNames.size) errs.push("the robot has no links");

  const jointNames = new Set<string>();
  const parentOf = new Map<string, string>();
  const childrenOf = new Map<string, string[]>();
  for (const j of kids(doc, "joint")) {
    const n = j.attrs.name;
    if (!n) { errs.push("a <joint> has no name"); continue; }
    if (jointNames.has(n)) errs.push(`joint "${n}" is defined twice`);
    jointNames.add(n);
    const type = j.attrs.type ?? "";
    if (!JOINT_TYPES.has(type)) errs.push(`joint "${n}": unknown type "${type}"`);
    const p = child(j, "parent")?.attrs.link, c = child(j, "child")?.attrs.link;
    if (!p || !c) { errs.push(`joint "${n}" needs <parent link> and <child link>`); continue; }
    if (!linkNames.has(p)) errs.push(`joint "${n}": parent link "${p}" does not exist`);
    if (!linkNames.has(c)) errs.push(`joint "${n}": child link "${c}" does not exist`);
    if (p === c) errs.push(`joint "${n}" joins link "${p}" to itself`);
    if (parentOf.has(c)) errs.push(`link "${c}" is the child of more than one joint`);
    else parentOf.set(c, p);
    childrenOf.set(p, [...(childrenOf.get(p) ?? []), c]);
    const o = child(j, "origin");
    if (o && (!triple(o.attrs.xyz, [0, 0, 0]) || !triple(o.attrs.rpy, [0, 0, 0]))) errs.push(`joint "${n}": malformed origin`);
    if (type !== "fixed" && type !== "floating") {
      const ax = triple(child(j, "axis")?.attrs.xyz, [1, 0, 0]);
      if (!ax || !unit(ax)) errs.push(`joint "${n}": the axis must be three numbers, not all zero`);
    }
    const lim = child(j, "limit");
    if (type === "revolute" || type === "prismatic") {
      if (!lim) errs.push(`joint "${n}": a ${type} joint needs a <limit>`);
      else {
        const lo = Number(lim.attrs.lower), hi = Number(lim.attrs.upper);
        if (lim.attrs.lower == null || lim.attrs.upper == null || !Number.isFinite(lo) || !Number.isFinite(hi)) errs.push(`joint "${n}": <limit> needs numeric lower and upper`);
        else if (lo > hi) errs.push(`joint "${n}": lower limit ${lo} is above the upper ${hi}`);
      }
    }
    if (lim) {
      for (const k of ["effort", "velocity"]) {
        const v = Number(lim.attrs[k]);
        if (lim.attrs[k] == null || !Number.isFinite(v) || v < 0) errs.push(`joint "${n}": <limit> needs a non-negative ${k}`);
      }
    }
  }

  const roots = [...linkNames].filter((l) => !parentOf.has(l));
  if (roots.length !== 1 && linkNames.size) errs.push(roots.length ? `${roots.length} root links (${roots.join(", ")}); a URDF has exactly one` : "no root link: the joints form a cycle");
  if (roots.length === 1) {
    const seen = new Set([roots[0]]);
    const queue = [roots[0]];
    while (queue.length) for (const c of childrenOf.get(queue.pop()!) ?? []) if (!seen.has(c)) { seen.add(c); queue.push(c); }
    const lost = [...linkNames].filter((l) => !seen.has(l));
    if (lost.length) errs.push(`links not reachable from the root "${roots[0]}" (a cycle): ${lost.join(", ")}`);
  }
  return errs;
}

// ---------------------------------------------------------------- forward kinematics

interface FkJoint { name: string; type: string; parent: string; child: string; origin: M16; axis: V3 }

function fkTree(xml: string): { root: string | null; joints: FkJoint[] } {
  const doc = parseXml(xml);
  const joints: FkJoint[] = kids(doc, "joint").map((j) => {
    const o = child(j, "origin");
    const xyz = triple(o?.attrs.xyz, [0, 0, 0]) ?? [0, 0, 0];
    const rpy = triple(o?.attrs.rpy, [0, 0, 0]) ?? [0, 0, 0];
    const type = j.attrs.type ?? "fixed";
    const axis = type === "fixed" || type === "floating" ? null : unit(triple(child(j, "axis")?.attrs.xyz, [1, 0, 0]) ?? [1, 0, 0]);
    return { name: j.attrs.name ?? "", type, parent: child(j, "parent")?.attrs.link ?? "", child: child(j, "child")?.attrs.link ?? "", origin: matrixFromRpy(rpy, xyz), axis: axis ?? [0, 0, 0] };
  });
  const children = new Set(joints.map((j) => j.child));
  const root = kids(doc, "link").map((l) => l.attrs.name ?? "").find((n) => !children.has(n)) ?? null;
  return { root, joints };
}

function walk(xml: string, q: Record<string, number>, visit: (j: FkJoint, atJoint: M16, child: M16) => void): Record<string, M16> {
  const { root, joints } = fkTree(xml);
  const pose: Record<string, M16> = {};
  if (root == null) return pose;
  pose[root] = I4;
  const queue = [root];
  while (queue.length) {
    const at = queue.shift()!;
    for (const j of joints) {
      if (j.parent !== at || j.child in pose) continue;
      const atJoint = mul(pose[at], j.origin);
      const v = q[j.name] ?? 0;
      const motion = j.type === "prismatic" ? [1, 0, 0, j.axis[0] * v, 0, 1, 0, j.axis[1] * v, 0, 0, 1, j.axis[2] * v, 0, 0, 0, 1]
        : j.type === "revolute" || j.type === "continuous" ? axisAngle(j.axis, v) : I4;
      pose[j.child] = mul(atJoint, motion);
      visit(j, atJoint, pose[j.child]);
      queue.push(j.child);
    }
  }
  return pose;
}

/** World pose (row-major 4×4, metres) of every link reachable from the root, at joint values `q` (rad or m; 0 when absent). */
export function urdfLinkPoses(xml: string, q: Record<string, number> = {}): Record<string, M16> {
  return walk(xml, q, () => {});
}

/**
 * Each joint's origin (metres) and unit axis in the world frame at q = 0
 * (or at `q`), by forward kinematics from the root. Fixed joints report a
 * zero axis.
 */
export function urdfJointAxes(xml: string, q: Record<string, number> = {}): Record<string, { origin: V3; axis: V3 }> {
  const out: Record<string, { origin: V3; axis: V3 }> = {};
  walk(xml, q, (j, m) => {
    const a = j.axis;
    out[j.name] = { origin: [m[3], m[7], m[11]], axis: [m[0] * a[0] + m[1] * a[1] + m[2] * a[2], m[4] * a[0] + m[5] * a[1] + m[6] * a[2], m[8] * a[0] + m[9] * a[1] + m[10] * a[2]] };
  });
  return out;
}
