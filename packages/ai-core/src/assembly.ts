/**
 * Assembly data as gc-assembly reads it, and the geometry an agent needs to
 * build one: mate kinds with the freedom each leaves (gc-assembly
 * `MateKind::free_dofs` / `measurable_dofs`, the same table the Assembly tab
 * shows), connectors on faces and edges (the app's implicit connectors,
 * apps/web/src/tabs/assembly/model.ts), and rigid transforms. Pure: no kernel.
 */
import type { ConnectorAttach } from "./connectorAttach";
import type { PathDrive, PathDriveResult } from "./pathDrive";
import type { FaceInfo, Vec3 } from "./types";

export type M16 = number[];
export const IDENT: M16 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export type Dof = "tx" | "ty" | "tz" | "rx" | "ry" | "rz";

export interface Instance {
  id: string;
  name: string;
  kind: "part" | "assembly";
  /**
   * `version` is present only on a part linked from another document: a version id (pinned), `branch:<name>`,
   * or null (that document's main branch). `document_name` is its name when linked, for messages.
   */
  source: { document: string; tab: string; part: string; configuration?: string | null; version?: string | null; document_name?: string };
  transform: M16;
  fixed: boolean;
  suppressed: boolean;
  hidden: boolean;
  /** Display only (appearance.ts): absent is opaque. */
  appearance?: { opacity: number };
  /** The list folder it sits in (an imported sub-assembly); the solver ignores it. */
  folder?: string;
}
/** A list folder: an imported sub-assembly, nested by `parent`. */
export interface AsmFolder { id: string; name: string; parent?: string | null }
/**
 * `ref` and `attach` record what the connector was made from, so it can be found again after a design change: the web
 * app and the agents re-resolve `attach` against the part's faces at every rebuild with one shared resolver
 * (connectorAttach.ts, F22): `offset` along the connector's own axes, `x` the X reference, `flip` reversing Z.
 * `origin`/`x_axis`/`z_axis` are the last frame found.
 */
export type { ConnectorAttach };
export interface Connector { id: string; instance: string; origin: Vec3; x_axis: Vec3; z_axis: Vec3; ref?: string; attach?: ConnectorAttach }
export interface MateLimit { dof: Dof; min?: number; max?: number }
export interface Mate {
  id: string;
  name: string;
  kind: string;
  a: string;
  b: string;
  c?: string;
  offset: Vec3;
  angle_offset: number;
  /** Extra Euler rotation of A' in a's frame: [rx, ry, rz] (deg), applied as Rx*Ry*Rz before flip. */
  rotation_offset?: Vec3;
  flip: boolean;
  limits: MateLimit[];
  suppressed: boolean;
}
export interface Relation {
  id: string;
  name: string;
  kind: {
    type: string;
    ratio?: number;
    distance_per_rev?: number;
    pitch?: number;
    slots?: number;
    crank_ratio?: number;
    phase?: number;
    offset?: number;
    a?: number[];
    b?: number[];
    period?: number;
    cycle_step?: number;
  };
  mate_a: string;
  mate_b: string;
  reverse: boolean;
  suppressed: boolean;
}
export interface ExplodeStep { id: string; instances: string[]; translate: Vec3; order?: string }

export interface AssemblyData {
  instances: Record<string, Instance>;
  connectors: Record<string, Connector>;
  mates: Record<string, Mate>;
  relations: Record<string, Relation>;
  explode_steps: Record<string, ExplodeStep>;
  groups: Record<string, unknown>;
  /** Conveyor belts and chains (pathDrive.ts); one entity each. */
  path_drives: Record<string, PathDrive>;
  folders?: Record<string, AsmFolder>;
}

export interface MateResult { id: string; status: string; values?: { dof: Dof; value: number }[]; message?: string }
export interface AssemblySolve {
  status: string;
  dof: number;
  transforms: Record<string, M16>;
  instance_dof?: Record<string, number>;
  mates: MateResult[];
  relations?: { id: string; status: string; message?: string }[];
  path_drives?: PathDriveResult[];
  warnings?: string[];
}

export interface MateKindInfo {
  id: string;
  label: string;
  description: string;
  /** What the mate leaves free between its two connectors. */
  free: Dof[];
  /** The DOF that can be limited, driven and coupled by relations; the first is the primary one. */
  measurable: Dof[];
}

export const MATE_KINDS: readonly MateKindInfo[] = [
  { id: "fastened", label: "Fastened", description: "holds the parts together; nothing moves", free: [], measurable: [] },
  { id: "revolute", label: "Revolute", description: "turns about the connectors' Z axis, like a hinge", free: ["rz"], measurable: ["rz"] },
  { id: "slider", label: "Slider", description: "slides along Z", free: ["tz"], measurable: ["tz"] },
  { id: "cylindrical", label: "Cylindrical", description: "turns about Z and slides along it", free: ["tz", "rz"], measurable: ["tz", "rz"] },
  { id: "pin_slot", label: "Pin slot", description: "turns about Z and slides along X", free: ["rz", "tx"], measurable: ["rz", "tx"] },
  { id: "planar", label: "Planar", description: "slides in the XY plane and turns about Z", free: ["tx", "ty", "rz"], measurable: ["tx", "ty", "rz"] },
  { id: "ball", label: "Ball", description: "turns any way about the common origin", free: ["rx", "ry", "rz"], measurable: [] },
  { id: "parallel", label: "Parallel", description: "keeps the Z axes parallel", free: ["tx", "ty", "tz", "rz"], measurable: ["tx", "ty", "tz", "rz"] },
  { id: "universal", label: "Universal", description: "turns about two crossed axes (a cardan joint)", free: ["rx", "ry"], measurable: [] },
  { id: "tangent", label: "Tangent", description: "b's origin stays on a's XY plane", free: ["tx", "ty", "rx", "ry", "rz"], measurable: ["tx", "ty"] },
  { id: "coincident", label: "Coincident", description: "the origins stay together", free: ["rx", "ry", "rz"], measurable: [] },
  { id: "concentric", label: "Concentric", description: "the Z axes stay in line", free: ["tz", "rz"], measurable: ["tz", "rz"] },
  { id: "distance", label: "Distance", description: "b's origin at offset (Z) along a's normal", free: ["tx", "ty", "rx", "ry", "rz"], measurable: [] },
  { id: "angle", label: "Angle", description: "holds angle between the Z axes", free: ["tx", "ty", "tz", "ry", "rz"], measurable: [] },
  { id: "perpendicular", label: "Perpendicular", description: "keeps the Z axes at right angles", free: ["tx", "ty", "tz", "ry", "rz"], measurable: [] },
  { id: "width", label: "Width", description: "centres a between b and c along b's Z", free: ["tx", "ty", "rx", "ry", "rz"], measurable: [] },
];

export const RELATION_KINDS = ["gear", "rack_pinion", "screw", "linear", "geneva"] as const;

/**
 * External Geneva wheel output angle (degrees) for a given driver crank angle (degrees).
 * Continuous across all revolutions: advances `360 / slots` degrees per turn during
 * `|φ| <= acos(crankRatio)` and dwells elsewhere.
 */
export function genevaAngleDeg(slots: number, crankRatio: number, phaseDeg: number, driverDeg: number): number {
  const n = Math.max(3, Math.round(slots));
  const alpha = Math.PI / n;
  const r = Math.min(1 - 1e-6, Math.max(1e-6, crankRatio));
  const phiE = Math.acos(r);
  const gain = alpha / Math.asin(r);
  const u = ((driverDeg + phaseDeg) * Math.PI) / 180;
  const k = Math.floor((u + Math.PI) / (2 * Math.PI));
  const phi = u - k * 2 * Math.PI;
  const local = Math.abs(phi) <= phiE ? Math.atan2(r * Math.sin(phi), 1 - r * Math.cos(phi)) * gain : phi < 0 ? -alpha : alpha;
  return ((k * 2 * alpha + local) * 180) / Math.PI;
}

/** Follower offset (degrees) so adding a Geneva relation at `(driverDeg, followerDeg)` never snaps. */
export function genevaOffsetDeg(
  slots: number,
  crankRatio: number | undefined,
  phaseDeg: number,
  driverDeg: number,
  followerDeg: number,
  reverse: boolean,
): number {
  const n = Math.max(3, Math.round(slots));
  const r = crankRatio ?? Math.sin(Math.PI / n);
  const sign = reverse ? -1 : 1;
  return Math.round((followerDeg - sign * genevaAngleDeg(n, r, phaseDeg, driverDeg)) * 1e6) / 1e6;
}

export const mateKind = (id: string) => MATE_KINDS.find((k) => k.id === id);

/** The assembly tab's collections as maps, with every collection present. */
export function assemblyData(collections: Record<string, Record<string, unknown>> | undefined): AssemblyData {
  const c = collections ?? {};
  return {
    instances: (c.instances ?? {}) as Record<string, Instance>,
    connectors: (c.connectors ?? {}) as Record<string, Connector>,
    mates: (c.mates ?? {}) as Record<string, Mate>,
    relations: (c.relations ?? {}) as Record<string, Relation>,
    explode_steps: (c.explode_steps ?? {}) as Record<string, ExplodeStep>,
    groups: (c.groups ?? {}) as Record<string, unknown>,
    path_drives: (c.path_drives ?? {}) as Record<string, PathDrive>,
    folders: (c.folders ?? {}) as Record<string, AsmFolder>,
  };
}

/** gc-assembly's `Assembly` JSON (lists, explode steps in play order), as the Assembly tab builds it. */
export function solverInput(d: AssemblyData, over: { transforms?: Record<string, M16>; connectors?: Connector[]; mates?: Mate[]; relations?: Relation[]; path_drives?: PathDrive[] } = {}): Record<string, unknown> {
  const steps = Object.values(d.explode_steps).sort((a, b) => ((a.order ?? a.id) < (b.order ?? b.id) ? -1 : (a.order ?? a.id) > (b.order ?? b.id) ? 1 : 0));
  return {
    instances: Object.values(d.instances).map((i) => ({ ...i, transform: over.transforms?.[i.id] ?? i.transform })),
    connectors: over.connectors ?? Object.values(d.connectors),
    mates: over.mates ?? Object.values(d.mates),
    relations: over.relations ?? Object.values(d.relations),
    groups: Object.values(d.groups),
    explode_steps: steps,
    path_drives: over.path_drives ?? Object.values(d.path_drives ?? {}),
  };
}

// ------------------------------------------------------------------ vectors and transforms

export const sub = (a: readonly number[], b: readonly number[]): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: readonly number[], b: readonly number[]): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export function norm(v: readonly number[]): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
const r6 = (n: number) => Math.round(n * 1e6) / 1e6;
export const round3 = (v: readonly number[]): Vec3 => [r6(v[0]), r6(v[1]), r6(v[2])];

export const applyM = (m: M16, p: readonly number[]): Vec3 => [0, 1, 2].map((i) => m[i * 4] * p[0] + m[i * 4 + 1] * p[1] + m[i * 4 + 2] * p[2] + m[i * 4 + 3]) as Vec3;
export const rotateM = (m: M16, v: readonly number[]): Vec3 => [0, 1, 2].map((i) => m[i * 4] * v[0] + m[i * 4 + 1] * v[1] + m[i * 4 + 2] * v[2]) as Vec3;

export function invRigid(m: M16): M16 {
  const r = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];
  const t = [m[3], m[7], m[11]];
  const ti = [0, 1, 2].map((i) => -(r[i * 3] * t[0] + r[i * 3 + 1] * t[1] + r[i * 3 + 2] * t[2]));
  return [r[0], r[1], r[2], ti[0], r[3], r[4], r[5], ti[1], r[6], r[7], r[8], ti[2], 0, 0, 0, 1];
}

export function mulM(a: M16, b: M16): M16 {
  const out = new Array(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) out[r * 4 + c] += a[r * 4 + k] * b[k * 4 + c];
  return out;
}

/** Rotation of `deg` about a unit axis through the origin (Rodrigues), row-major. */
export function rotationM(axis: readonly number[], deg: number): M16 {
  const [x, y, z] = norm(axis);
  const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t), k = 1 - c;
  return [
    c + x * x * k, x * y * k - z * s, x * z * k + y * s, 0,
    y * x * k + z * s, c + y * y * k, y * z * k - x * s, 0,
    z * x * k - y * s, z * y * k + x * s, c + z * z * k, 0,
    0, 0, 0, 1,
  ];
}

/** A pose from the world directions of the part's X and Z axes and where its origin goes. */
export function poseFromAxes(x: readonly number[], z: readonly number[], at: readonly number[]): M16 {
  const zz = norm(z);
  const xx = norm(sub(x, zz.map((v) => v * dot(x, zz))));
  const yy = cross(zz, xx);
  return [xx[0], yy[0], zz[0], at[0], xx[1], yy[1], zz[1], at[1], xx[2], yy[2], zz[2], at[2], 0, 0, 0, 1];
}

/** A connector's frame as a row-major rigid transform (columns X, Y = Z × X, Z, origin) in its part's coordinates. */
export function connectorMatrix(c: { origin: readonly number[]; x_axis: readonly number[]; z_axis: readonly number[] }): M16 {
  const z = norm(c.z_axis);
  const x = orthoX(z, c.x_axis);
  const y = cross(z, x);
  return [x[0], y[0], z[0], c.origin[0], x[1], y[1], z[1], c.origin[1], x[2], y[2], z[2], c.origin[2], 0, 0, 0, 1];
}

/**
 * The pose that puts connector `b` on connector `a` as the mate's frame A'
 * (offset, then the turn about Z, then the flip), the way gc-assembly lays
 * A' out. Starting the solver there keeps the mate's free motion at zero
 * instead of wherever a least-squares step happens to leave it.
 */
export function poseOnto(ta: M16, a: Connector, b: Connector, mate: Pick<Mate, "kind" | "offset" | "angle_offset" | "rotation_offset" | "flip">): M16 {
  let off: M16 = [1, 0, 0, mate.offset[0], 0, 1, 0, mate.offset[1], 0, 0, 1, mate.offset[2], 0, 0, 0, 1];
  const rx = mate.rotation_offset?.[0] ?? 0;
  const ry = mate.rotation_offset?.[1] ?? 0;
  const rz = (mate.kind === "angle" ? 0 : mate.angle_offset ?? 0) + (mate.rotation_offset?.[2] ?? 0);
  if (rx) off = mulM(off, rotationM([1, 0, 0], rx));
  if (ry) off = mulM(off, rotationM([0, 1, 0], ry));
  if (rz) off = mulM(off, rotationM([0, 0, 1], rz));
  if (mate.flip) off = mulM(off, rotationM([1, 0, 0], 180));
  return mulM(mulM(mulM(ta, connectorMatrix(a)), off), invRigid(connectorMatrix(b)));
}

export const sameTransform = (a: M16, b: M16, eps = 1e-7) => a.length === b.length && a.every((v, k) => Math.abs(v - b[k]) <= eps);

export interface Box { min: Vec3; max: Vec3 }

/** The box `b` (part coordinates) moved by `m`, as an axis-aligned world box. */
export function boxMoved(b: Box, m: M16): Box {
  const corners: Vec3[] = [];
  for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) corners.push(applyM(m, [x, y, z]));
  const min = [0, 1, 2].map((k) => Math.min(...corners.map((c) => c[k]))) as Vec3;
  const max = [0, 1, 2].map((k) => Math.max(...corners.map((c) => c[k]))) as Vec3;
  return { min, max };
}

export function unionBox(a: Box | null, b: Box | null): Box | null {
  if (!a) return b;
  if (!b) return a;
  return { min: [0, 1, 2].map((k) => Math.min(a.min[k], b.min[k])) as Vec3, max: [0, 1, 2].map((k) => Math.max(a.max[k], b.max[k])) as Vec3 };
}

export const boxesOverlap = (a: Box, b: Box, eps = 1e-6) => [0, 1, 2].every((k) => a.min[k] < b.max[k] - eps && b.min[k] < a.max[k] - eps);

/** Where a new instance goes when no position is given: beside what is there along +X (the Assembly tab's rule). */
export function besidePlacement(own: Box | null, all: Box | null): M16 {
  const t = [...IDENT];
  if (!own || !all) return t;
  const size = Math.max(own.max[0] - own.min[0], own.max[1] - own.min[1], own.max[2] - own.min[2]);
  t[3] = all.max[0] - own.min[0] + Math.max(5, size * 0.1);
  t[7] = all.min[1] - own.min[1];
  t[11] = all.min[2] - own.min[2];
  return t;
}

// ------------------------------------------------------------------ connectors

export interface Frame3 { origin: Vec3; x: Vec3; z: Vec3 }

/** A connector on a face, in part coordinates: its centroid and outward normal, or on the axis of a round face. */
export function frameOnFace(fi: FaceInfo): Frame3 {
  let origin: Vec3 = fi.origin ? [...fi.origin] : [0, 0, 0];
  let z: Vec3 = fi.normal ? [...fi.normal] : [0, 0, 1];
  if (fi.axis) {
    const d = norm(fi.axis.dir);
    const t = dot(sub(origin, fi.axis.origin), d);
    origin = [fi.axis.origin[0] + d[0] * t, fi.axis.origin[1] + d[1] * t, fi.axis.origin[2] + d[2] * t];
    z = d;
  }
  z = norm(z);
  const ref: Vec3 = Math.abs(z[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  return { origin, x: norm(cross(ref, z)), z };
}

/** A connector on an edge, in part coordinates: a circle's centre and axis, else a straight edge's middle pointing along it. */
export function frameOnEdge(points: ArrayLike<number>): (Frame3 & { circular: boolean }) | null {
  const n = Math.floor(points.length / 3);
  if (n < 2) return null;
  const at = (i: number): Vec3 => [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]];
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
      const c: Vec3 = [p0[0] + t1[0] * k1 + t2[0] * k2, p0[1] + t1[1] * k1 + t2[1] * k2, p0[2] + t1[2] * k1 + t2[2] * k2];
      const r = Math.hypot(...sub(p0, c));
      let round = r > 0;
      for (let i = 0; i < n && round; i++) round = Math.abs(Math.hypot(...sub(at(i), c)) - r) <= Math.max(1e-6, r * 0.02);
      if (round) return { origin: c, z: norm(axb), x: norm(sub(p0, c)), circular: true };
    }
  }
  const d = sub(last, first);
  if (Math.hypot(...d) < 1e-9) return null;
  const z = norm(d);
  const ref: Vec3 = Math.abs(z[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  return { origin: [(first[0] + last[0]) / 2, (first[1] + last[1]) / 2, (first[2] + last[2]) / 2], z, x: norm(cross(ref, z)), circular: false };
}

/** An X axis at right angles to `z`, as close to `hint` as possible. */
export function orthoX(z: readonly number[], hint?: readonly number[]): Vec3 {
  const zz = norm(z);
  const h = hint ?? (Math.abs(zz[2]) < 0.9 ? cross([0, 0, 1], zz) : cross([1, 0, 0], zz));
  const x = sub(h, zz.map((v) => v * dot(h, zz)));
  return Math.hypot(...x) < 1e-9 ? orthoX(zz) : norm(x);
}

/** "Under-defined, 6 DOF" and the like, for results. */
export function solveWords(r: AssemblySolve): string {
  switch (r.status) {
    case "fully_constrained": return "Fully defined: nothing can move";
    case "under_constrained": return `Under-defined: ${r.dof} degree${r.dof === 1 ? "" : "s"} of freedom left`;
    case "over_constrained": return "Over-defined: some mates repeat others";
    case "conflicting": return "Conflicting: some mates cannot all be met";
    default: return r.status;
  }
}
