/**
 * Assembly data, transform math and the words the mate tools use. No React
 * and no WebGL here, so the rules are unit-tested in Node.
 *
 * Transforms are row-major 4x4 arrays, as the mate solver (gc-assembly) reads
 * and writes them; the viewport takes column-major matrices (`toViewMatrix`).
 */
import type { FaceInfo, RegenBody } from "../../partstudio/regen";
import type { IconComponent } from "../../ui";
import {
  MateAngle, MateBall, MateCoincident, MateConcentric, MateCylindrical, MateDistance, MateFastened, MateParallel, MatePerpendicular, MatePinSlot, MatePlanar,
  MateRevolute, MateSlider, MateTangent, MateUniversal, MateWidth,
} from "../icons";

export type Vec3 = [number, number, number];
export type M16 = number[];
export const IDENT: M16 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export interface Instance {
  id: string;
  name: string;
  kind: "part" | "assembly";
  /**
   * Where the part comes from. `version` is present only on another document's part (crossDoc.ts): a version id
   * pins it, null follows that document's workspace; `document_name` is that document's name when it was linked.
   */
  source: { document: string; tab: string; part: string; configuration?: string | null; version?: string | null; document_name?: string };
  transform: M16;
  fixed: boolean;
  suppressed: boolean;
  hidden: boolean;
  /** The folder the instance is listed in (imported sub-assemblies); none at the top. */
  folder?: string;
  /** Display only (appearance/opacity.ts): absent is opaque. No export, mass or clash check reads it. */
  appearance?: { opacity: number };
  /**
   * Sub-assemblies (`kind: "assembly"`, `source.tab` an assembly tab, `source.part` empty): children hidden in this use
   * of it, as instance-id paths ("arm/servo"). Display only; solved as one rigid body (subassembly.ts).
   */
  hidden_children?: string[];
}
/** A list folder: an imported sub-assembly. Folders only group the list; the solver ignores them. */
export interface Folder { id: string; name: string; parent?: string }
export interface Connector { id: string; instance: string; origin: Vec3; x_axis: Vec3; z_axis: Vec3 }
export interface MateLimit { dof: Dof; min?: number; max?: number }
export interface Mate {
  id: string;
  name: string;
  kind: MateKind;
  a: string;
  b: string;
  offset: Vec3;
  angle_offset: number;
  /** Extra Euler rotation [rx, ry, rz] (deg) of A' in a's frame, applied as Rx*Ry*Rz before flip. */
  rotation_offset?: Vec3;
  flip: boolean;
  limits: MateLimit[];
  suppressed: boolean;
}
export interface Relation {
  id: string;
  kind: {
    type: string;
    ratio?: number;
    distance_per_rev?: number;
    pitch?: number;
    teeth?: [number, number];
    slots?: number;
    crank_ratio?: number;
    phase?: number;
    offset?: number;
    sun_teeth?: number;
    ring_teeth?: number;
    ring?: string;
    planet_teeth?: number;
    planets?: string[];
    pins?: number;
    lobes?: number;
    disc?: string;
  };
  mate_a: string;
  mate_b?: string;
  reverse?: boolean;
}
export interface ExplodeStepEntry {
  id: string;
  instances: string[];
  translate: Vec3;
  order?: string;
  rotate_axis?: Vec3;
  rotate_angle?: number;
  rotate_origin?: Vec3;
}
export type SolveStatus = "under_constrained" | "fully_constrained" | "over_constrained" | "conflicting" | "solved" | "error";
export interface MateResult { id: string; status: "satisfied" | "unsatisfied" | "redundant" | "suppressed" | "invalid"; values?: { dof: Dof; value: number }[]; at_limit?: Dof[]; message?: string }
export interface SolveResult {
  /** Conveyor belts and chains as solved (gc-assembly `PathDriveResult`). */
  path_drives?: import("@graphicad/ai-core/src/pathDrive").PathDriveResult[];
  status: SolveStatus;
  dof: number;
  transforms: Record<string, M16>;
  /** DOF through the whole chain: a gripper jaw on a 6-joint arm can move 6 ways. */
  instance_dof?: Record<string, number>;
  /** DOF of the instance's own: everything it is mated to held still (F27). */
  instance_local_dof?: Record<string, number>;
  mates: MateResult[];
  warnings?: string[];
  error?: string;
}

// ---------------------------------------------------------------- transforms

export const applyM = (m: M16, p: readonly number[]): Vec3 => [0, 1, 2].map((i) => m[i * 4] * p[0] + m[i * 4 + 1] * p[1] + m[i * 4 + 2] * p[2] + m[i * 4 + 3]) as Vec3;
export const rotateM = (m: M16, v: readonly number[]): Vec3 => [0, 1, 2].map((i) => m[i * 4] * v[0] + m[i * 4 + 1] * v[1] + m[i * 4 + 2] * v[2]) as Vec3;

export const invRigid = (m: M16): M16 => {
  const r = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];
  const t = [m[3], m[7], m[11]];
  const ti = [0, 1, 2].map((i) => -(r[i * 3] * t[0] + r[i * 3 + 1] * t[1] + r[i * 3 + 2] * t[2]));
  return [r[0], r[1], r[2], ti[0], r[3], r[4], r[5], ti[1], r[6], r[7], r[8], ti[2], 0, 0, 0, 1];
};

/** The viewport's column-major placement for a row-major transform (C1 `ViewBody.matrix`). */
export function toViewMatrix(m: M16): Float32Array {
  const out = new Float32Array(16);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) out[c * 4 + r] = m[r * 4 + c];
  return out;
}

export const sameTransform = (a: M16, b: M16, eps = 1e-7) => a.length === b.length && a.every((v, k) => Math.abs(v - b[k]) <= eps);

/** Positions of `positions` moved by the rigid transform `m` (exports bake their meshes). */
export function placed(positions: Float32Array, m: M16): Float32Array {
  const out = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    out[i] = m[0] * x + m[1] * y + m[2] * z + m[3];
    out[i + 1] = m[4] * x + m[5] * y + m[6] * z + m[7];
    out[i + 2] = m[8] * x + m[9] * y + m[10] * z + m[11];
  }
  return out;
}

export interface Box { min: Vec3; max: Vec3 }

/** Bounding box of `positions` moved by `m`, merged into `into`. */
export function boxOf(positions: Float32Array, m: M16, into: Box | null = null): Box | null {
  let box = into ? { min: [...into.min] as Vec3, max: [...into.max] as Vec3 } : null;
  for (let i = 0; i < positions.length; i += 3) {
    const p = applyM(m, [positions[i], positions[i + 1], positions[i + 2]]);
    if (!box) box = { min: [...p] as Vec3, max: [...p] as Vec3 };
    for (let k = 0; k < 3; k++) {
      if (p[k] < box.min[k]) box.min[k] = p[k];
      if (p[k] > box.max[k]) box.max[k] = p[k];
    }
  }
  return box;
}

export const boxSize = (b: Box): Vec3 => [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
export const boxesOverlap = (a: Box, b: Box, eps = 1e-6) => [0, 1, 2].every((k) => a.min[k] < b.max[k] - eps && b.min[k] < a.max[k] - eps);

/**
 * Where a new instance goes (DT-5, acceptance 4.9 #6): beside everything that
 * is already there along +X, a tenth of its size apart, at the height and
 * depth of what is there, so its box never overlaps another instance's box.
 */
export function insertPlacement(own: Box | null, all: Box | null): M16 {
  const t = [...IDENT];
  if (!own) return t;
  if (!all) {
    // The first part goes where its Component put it.
    return t;
  }
  const size = Math.max(...boxSize(own));
  t[3] = all.max[0] - own.min[0] + Math.max(5, size * 0.1);
  t[7] = all.min[1] - own.min[1];
  t[11] = all.min[2] - own.min[2];
  return t;
}

/**
 * The pose a fraction `t` of the way from `a` to `b`: the translation moves
 * straight and the rotation turns about one axis (quaternion slerp), so a
 * preview never shears the part.
 */
export function lerpPose(a: M16, b: M16, t: number): M16 {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const qa = quatOf(a), qb = quatOf(b);
  let dot = qa[0] * qb[0] + qa[1] * qb[1] + qa[2] * qb[2] + qa[3] * qb[3];
  if (dot < 0) {
    for (let i = 0; i < 4; i++) qb[i] = -qb[i];
    dot = -dot;
  }
  let q: number[];
  if (dot > 0.9995) {
    q = qa.map((v, i) => v + (qb[i] - v) * t);
  } else {
    const th = Math.acos(dot), s = Math.sin(th);
    const wa = Math.sin((1 - t) * th) / s, wb = Math.sin(t * th) / s;
    q = qa.map((v, i) => v * wa + qb[i] * wb);
  }
  const n = Math.hypot(...q);
  const [x, y, z, w] = q.map((v) => v / n);
  const r = [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
  ];
  const tr = [0, 1, 2].map((k) => a[k * 4 + 3] + (b[k * 4 + 3] - a[k * 4 + 3]) * t);
  return [r[0], r[1], r[2], tr[0], r[3], r[4], r[5], tr[1], r[6], r[7], r[8], tr[2], 0, 0, 0, 1];
}

/** Unit quaternion [x, y, z, w] of a transform's rotation. */
function quatOf(m: M16): number[] {
  const [m00, m01, m02, m10, m11, m12, m20, m21, m22] = [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]];
  const tr = m00 + m11 + m22;
  let x, y, z, w;
  if (tr > 0) {
    const s = 0.5 / Math.sqrt(tr + 1);
    w = 0.25 / s; x = (m21 - m12) * s; y = (m02 - m20) * s; z = (m10 - m01) * s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    w = (m21 - m12) / s; x = 0.25 * s; y = (m01 + m10) / s; z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    w = (m02 - m20) / s; x = (m01 + m10) / s; y = 0.25 * s; z = (m12 + m21) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = 0.25 * s;
  }
  return [x, y, z, w];
}

// ---------------------------------------------------------------- names

/** "Part 1 (2)": copies are numbered in brackets; documents from before Round 2 say "Part 1 <2>". */
export const displayName = (name: string) => name.replace(/ <(\d+)>$/, " ($1)");

/** The name for another copy of `base` among `existing` names: "Part 1", then "Part 1 (2)". */
export function copyName(base: string, existing: readonly string[]): string {
  const taken = new Set(existing.map(displayName));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base} (${n})`)) return `${base} (${n})`;
}

// ---------------------------------------------------------------- mate kinds

export type MateKind =
  | "fastened" | "revolute" | "slider" | "cylindrical" | "pin_slot" | "planar" | "ball" | "parallel"
  | "universal" | "tangent" | "coincident" | "concentric" | "distance" | "angle" | "perpendicular" | "width" | "lock";
export type Dof = "tx" | "ty" | "tz" | "rx" | "ry" | "rz";

export interface MateKindInfo {
  id: MateKind;
  label: string;
  /** One line, for the type grid and the menus. */
  description: string;
  icon: IconComponent;
  /** What the mate leaves free between the two connectors (gc-assembly `MateKind::free_dofs`). */
  free: Dof[];
  /** Shown in the dialog's first row; the rest sit under "More types". */
  common: boolean;
}

export const MATE_KINDS: readonly MateKindInfo[] = [
  { id: "fastened", label: "Fastened", description: "Holds the parts together; nothing moves", icon: MateFastened, free: [], common: true },
  { id: "revolute", label: "Revolute", description: "Turns about one axis, like a hinge", icon: MateRevolute, free: ["rz"], common: true },
  { id: "slider", label: "Slider", description: "Slides along one axis", icon: MateSlider, free: ["tz"], common: true },
  { id: "cylindrical", label: "Cylindrical", description: "Turns about an axis and slides along it", icon: MateCylindrical, free: ["tz", "rz"], common: true },
  { id: "planar", label: "Planar", description: "Slides on a plane and turns about its normal", icon: MatePlanar, free: ["tx", "ty", "rz"], common: true },
  { id: "ball", label: "Ball", description: "Turns any way about a point", icon: MateBall, free: ["rx", "ry", "rz"], common: true },
  { id: "parallel", label: "Parallel", description: "Keeps the axes pointing the same way", icon: MateParallel, free: ["tx", "ty", "tz", "rz"], common: true },
  { id: "pin_slot", label: "Pin slot", description: "Turns in a slot and slides along it", icon: MatePinSlot, free: ["rz", "tx"], common: true },
  { id: "universal", label: "Universal", description: "Turns about two crossed axes, like a cardan joint", icon: MateUniversal, free: ["rx", "ry"], common: false },
  { id: "tangent", label: "Tangent", description: "A point stays on a face", icon: MateTangent, free: ["tx", "ty", "rx", "ry", "rz"], common: false },
  { id: "coincident", label: "Coincident", description: "Two points stay together", icon: MateCoincident, free: ["rx", "ry", "rz"], common: false },
  { id: "concentric", label: "Concentric", description: "The axes stay in line", icon: MateConcentric, free: ["tz", "rz"], common: false },
  { id: "distance", label: "Distance", description: "Holds a distance along the normal", icon: MateDistance, free: ["tx", "ty", "rx", "ry", "rz"], common: false },
  { id: "angle", label: "Angle", description: "Holds an angle between the axes", icon: MateAngle, free: ["tx", "ty", "tz", "ry", "rz"], common: false },
  { id: "perpendicular", label: "Perpendicular", description: "Keeps the axes at right angles", icon: MatePerpendicular, free: ["tx", "ty", "tz", "ry", "rz"], common: false },
  { id: "width", label: "Width", description: "Centres a part between two faces", icon: MateWidth, free: ["tx", "ty", "rx", "ry", "rz"], common: false },
  { id: "lock", label: "Lock", description: "Locks the parts together where they sit", icon: MateFastened, free: [], common: false },
];

export const mateKindInfo = (id: string): MateKindInfo => MATE_KINDS.find((k) => k.id === id) ?? MATE_KINDS[0];

/** Mates whose value can be driven to animate them (gc-assembly `measurable_dofs`, rotation or slide first). */
export const ANIMATABLE: ReadonlySet<string> = new Set(["revolute", "slider", "cylindrical", "pin_slot", "concentric", "planar", "parallel", "tangent"]);

/** All measurable/limitable DOFs per mate kind (mirrors gc-assembly `MateKind::measurable_dofs`). */
export const MEASURABLE_DOFS: Partial<Record<MateKind, readonly Dof[]>> = {
  revolute: ["rz"],
  slider: ["tz"],
  cylindrical: ["tz", "rz"],
  concentric: ["tz", "rz"],
  pin_slot: ["rz", "tx"],
  planar: ["tx", "ty", "rz"],
  parallel: ["tx", "ty", "tz", "rz"],
  tangent: ["tx", "ty"],
};

/** "1 rotation left", "1 slide and 1 rotation left", "Nothing moves". */
export function freedomText(free: readonly Dof[]): string {
  const r = free.filter((d) => d.startsWith("r")).length;
  const t = free.length - r;
  if (!r && !t) return "Nothing moves";
  const parts = [t ? `${t} ${t === 1 ? "slide" : "slides"}` : "", r ? `${r} ${r === 1 ? "rotation" : "rotations"}` : ""].filter(Boolean);
  return `${parts.join(" and ")} left`;
}

/**
 * An instance's state in words for its badge: "Fixed", "Fully defined", "1 DOF" (F27). `dof` is its own freedom
 * (what its mates leave with their other parts held still); `chain` the freedom it has through the parts it hangs on,
 * which the tooltip explains when it differs.
 */
export function dofBadge(inst: Pick<Instance, "fixed">, dof: number | undefined, chain?: number): { text: string; tone: "neutral" | "success" | "warning"; title: string } {
  if (inst.fixed) return { text: "Fixed", tone: "neutral", title: "Fixed in place: the other parts move to meet its mates" };
  if (dof == null) return { text: "", tone: "neutral", title: "" };
  const through = chain != null && chain !== dof ? ` Through the parts it is mated to it can move ${chain} ${chain === 1 ? "way" : "ways"} in all.` : "";
  if (dof === 0) return { text: "Fully defined", tone: "success", title: `Its mates hold it to its neighbours completely.${through}` };
  const own = dof === 6 ? "Nothing holds it: it can move freely." : `${dof} ${dof === 1 ? "degree" : "degrees"} of freedom of its own: its mates let it ${dof === 1 ? "move one way" : `move ${dof} ways`} relative to the parts it is mated to.`;
  return { text: `${dof} DOF`, tone: "neutral", title: `${own}${through}` };
}

// ---------------------------------------------------------------- faces and connectors

/** "Planar face", "Cylindrical face"…, from the kernel's surface type. */
export function faceKindLabel(type: string | undefined): string {
  switch (type) {
    case "plane": return "Planar face";
    case "cylinder": return "Cylindrical face";
    case "cone": return "Conical face";
    case "sphere": return "Spherical face";
    case "torus": return "Toroidal face";
    default: return "Curved face";
  }
}

/** "Circular edge", "Straight edge". */
export const edgeKindLabel = (circular: boolean) => (circular ? "Circular edge" : "Straight edge");

/** The chip in the mate dialog: "Face of Part 1", "Cylindrical face of Part 1", "Circular edge of Part 1". */
export function pickLabel(type: string | undefined, instanceName: string): string {
  if (type === "circle" || type === "line") return `${edgeKindLabel(type === "circle")} of ${instanceName}`;
  const k = faceKindLabel(type);
  return k === "Planar face" ? `Face of ${instanceName}` : `${k} of ${instanceName}`;
}

/** An implicit connector on a face, in the instance's own coordinates (snap: centroid, or the axis for round faces). */
export function connectorOnFace(fi: FaceInfo): { origin: Vec3; x: Vec3; z: Vec3 } {
  let origin: Vec3 = fi.origin ? [...fi.origin] : [0, 0, 0];
  let z: Vec3 = fi.normal ? [...fi.normal] : [0, 0, 1];
  if (fi.axis) {
    // Round faces: on the axis, level with the face's centroid.
    const d = norm(fi.axis.dir);
    const v = sub(origin, fi.axis.origin);
    const t = dot(v, d);
    origin = [fi.axis.origin[0] + d[0] * t, fi.axis.origin[1] + d[1] * t, fi.axis.origin[2] + d[2] * t];
    z = d;
  }
  z = norm(z);
  const ref: Vec3 = Math.abs(z[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const x = norm(cross(ref, z));
  return { origin, x, z };
}

/** The face of `body` behind a viewport face ref ("<instance>/face:<name>"). */
export function faceOf(body: RegenBody | undefined, faceRef: string): FaceInfo | undefined {
  return body?.faceInfo.find((f) => f.ref === faceRef);
}

/**
 * Which mate the picked faces suggest (UX-C): round faces turn, a ball sits
 * in a socket, flat faces fasten. `strong` marks a guess worth switching the
 * type for: flat faces suit every type, so they only suggest one where nothing
 * else is known (a context menu). `reason` says why, in the dialog's note.
 */
export function guessMateKind(a?: Pick<FaceInfo, "type"> | null, b?: Pick<FaceInfo, "type"> | null): { kind: MateKind; reason: string; strong: boolean } | null {
  const types = [a?.type, b?.type].filter((t): t is string => !!t);
  if (!types.length) return null;
  if (types.includes("sphere")) return { kind: "ball", reason: "A spherical face", strong: true };
  const round = types.filter((t) => t === "cylinder" || t === "cone" || t === "circle").length;
  if (round === 2) return { kind: "revolute", reason: "Two round picks", strong: true };
  if (round === 1) return { kind: "revolute", reason: "A round pick", strong: true };
  if (types.every((t) => t === "plane" || t === "line")) return { kind: "fastened", reason: types.length === 2 ? "Two flat faces" : "A flat face", strong: false };
  return null;
}

/**
 * An implicit connector on an edge, in the instance's own coordinates: a
 * circle's or arc's centre with its axis, else the middle of a straight edge
 * pointing along it (a hinge line). Null when the edge is too short to tell.
 */
export function connectorOnEdge(points: ArrayLike<number>): { origin: Vec3; x: Vec3; z: Vec3; circular: boolean } | null {
  const n = Math.floor(points.length / 3);
  if (n < 2) return null;
  const at = (i: number): Vec3 => [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]];
  const first = at(0), last = at(n - 1);
  if (n >= 3) {
    // Three spread-out points pin down a circle; every other point must sit on it.
    const p0 = at(0), p1 = at(Math.floor(n / 3)), p2 = at(Math.floor((2 * n) / 3));
    const a = sub(p1, p0), b = sub(p2, p0);
    const axb = cross(a, b);
    const l2 = dot(axb, axb);
    const size = Math.max(Math.hypot(...a), Math.hypot(...b));
    if (l2 > 1e-12 * size ** 4) {
      const t1 = cross(axb, a), t2 = cross(b, axb);
      const k1 = dot(b, b) / (2 * l2), k2 = dot(a, a) / (2 * l2);
      const c: Vec3 = [p0[0] + t1[0] * k1 + t2[0] * k2, p0[1] + t1[1] * k1 + t2[1] * k2, p0[2] + t1[2] * k1 + t2[2] * k2];
      const r = Math.hypot(...sub(p0, c));
      let round = r > 0;
      for (let i = 0; i < n && round; i++) round = Math.abs(Math.hypot(...sub(at(i), c)) - r) <= Math.max(1e-6, r * 0.02);
      if (round) {
        const z = norm(axb);
        return { origin: c, z, x: norm(sub(p0, c)), circular: true };
      }
    }
  }
  const d = sub(last, first);
  if (Math.hypot(...d) < 1e-9) return null;
  const z = norm(d);
  const ref: Vec3 = Math.abs(z[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  return { origin: [(first[0] + last[0]) / 2, (first[1] + last[1]) / 2, (first[2] + last[2]) / 2], z, x: norm(cross(ref, z)), circular: false };
}

// ---------------------------------------------------------------- vectors

export const sub = (a: readonly number[], b: readonly number[]): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: readonly number[], b: readonly number[]): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export function norm(v: readonly number[]): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/** Ids that sort by creation and never collide within a session. */
export const newId = (prefix: string) => `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
