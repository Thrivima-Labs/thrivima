/**
 * The robot an assembly is: links from rigid groups (a part a joint touches
 * that is in no group is a link of its own), joints from the revolute,
 * slider, cylindrical, pin-slot and fastened mates between links, the base
 * from the fixed part. Shared by the URDF/MJCF export, inverse kinematics,
 * the reach envelope and trajectories, so they all see the same robot.
 *
 * Also the mate edits a robot needs: a joint's zero moved to the current
 * pose (the mate's angle or offset absorbs the value, so nothing moves and
 * the limits stay relative to the new zero), and its calibration offset.
 */
import { ANIMATABLE, applyM, displayName, rotateM, type Connector, type Dof, type Instance, type M16, type Mate, type MateKind, type Vec3 } from "./model";
import { buildChain, type Chain, type ChainJointInput, type ChainJointKind } from "./kinematics";
import type { RigidGroup } from "./instanceTree";

/** The DOF a mate's limits, slider and drive act on (gc-assembly `measurable_dofs()[0]`). */
export const PRIMARY: Partial<Record<MateKind, Dof>> = { revolute: "rz", slider: "tz", cylindrical: "tz", pin_slot: "rz" };
export const primaryLimit = (m: Pick<Mate, "kind" | "limits">) => m.limits.find((l) => l.dof === PRIMARY[m.kind]);
/** Whether a mate's primary DOF turns (deg) rather than slides (mm). */
export const turns = (kind: MateKind) => (PRIMARY[kind] ?? "rz").startsWith("r");

/** A mate as a robot joint: its calibration offset rides on the mate record (the solver ignores it). */
export type RobotMate = Mate & {
  /** What the robot's own encoder reads at this joint's zero (deg or mm); added to exported trajectories. */
  calibration?: number;
};

/** A mate's connector A′ (moved by its offset, turned by its rotation/angle, flipped) in the assembly at transform `t`: the joint frame. */
export function mateFrameA(m: Pick<Mate, "kind" | "offset" | "angle_offset" | "rotation_offset" | "flip">, c: Pick<Connector, "origin" | "x_axis" | "z_axis">, t: M16): { origin: Vec3; x: Vec3; z: Vec3 } {
  const z0 = c.z_axis, x0 = c.x_axis;
  const y0: Vec3 = [z0[1] * x0[2] - z0[2] * x0[1], z0[2] * x0[0] - z0[0] * x0[2], z0[0] * x0[1] - z0[1] * x0[0]];
  const o: Vec3 = [0, 1, 2].map((k) => c.origin[k] + x0[k] * m.offset[0] + y0[k] * m.offset[1] + z0[k] * m.offset[2]) as Vec3;
  const rx = ((m.rotation_offset?.[0] ?? 0) * Math.PI) / 180;
  const ry = ((m.rotation_offset?.[1] ?? 0) * Math.PI) / 180;
  const rz = (((m.kind === "angle" ? 0 : m.angle_offset ?? 0) + (m.rotation_offset?.[2] ?? 0)) * Math.PI) / 180;
  const rotL = (v: Vec3): Vec3 => {
    let [x, y, z] = v;
    if (rz) { const s = Math.sin(rz), cc = Math.cos(rz); [x, y] = [cc * x - s * y, s * x + cc * y]; }
    if (ry) { const s = Math.sin(ry), cc = Math.cos(ry); [x, z] = [cc * x + s * z, -s * x + cc * z]; }
    if (rx) { const s = Math.sin(rx), cc = Math.cos(rx); [y, z] = [cc * y - s * z, s * y + cc * z]; }
    return [x, y, z];
  };
  const xl = rotL([1, 0, 0]);
  const zl = rotL(m.flip ? [0, 0, -1] : [0, 0, 1]);
  const x: Vec3 = [0, 1, 2].map((k) => x0[k] * xl[0] + y0[k] * xl[1] + z0[k] * xl[2]) as Vec3;
  const z: Vec3 = [0, 1, 2].map((k) => x0[k] * zl[0] + y0[k] * zl[1] + z0[k] * zl[2]) as Vec3;
  return { origin: applyM(t, o), x: rotateM(t, x), z: rotateM(t, z) };
}

export interface RobotLink { id: string; name: string; instances: string[] }
export interface RobotJoint extends ChainJointInput { mate: RobotMate }

export interface Robot {
  links: RobotLink[];
  /** Instance id → link id. */
  linkOf: Map<string, string>;
  /** The base link: the fixed part's. */
  root: string | null;
  joints: RobotJoint[];
  /** The kinematic tree; null without a base. */
  chain: Chain | null;
}

export const chainKind = (kind: MateKind): ChainJointKind => (kind === "fastened" ? "fixed" : PRIMARY[kind] === "tz" ? "slider" : "revolute");

/**
 * The robot of an assembly at its committed pose. `value` gives each joint
 * mate's current value (the last solve's).
 */
export function robotOf(a: {
  instances: readonly Instance[];
  groups: readonly RigidGroup[];
  mates: readonly RobotMate[];
  connectors: Record<string, Connector>;
  value: (mate: string) => number;
  /**
   * The integration seam for a richer folding of parts into links (R6-G's `linksForExport`: fastened parts and
   * hardware joined to their link). Given, its links replace the rigid groups below; parts it leaves out that a
   * joint touches still become links of their own.
   */
  links?: readonly RobotLink[];
}): Robot {
  const linkOf = new Map<string, string>();
  const links: RobotLink[] = [];
  const live = (i: Instance) => !i.suppressed;
  const byId = new Map(a.instances.map((i) => [i.id, i]));
  const seeds = a.links ?? a.groups.filter((x) => !x.suppressed).map((g) => ({ id: g.id, name: g.name, instances: g.instances }));
  for (const g of seeds) {
    const members = g.instances.filter((id) => byId.get(id) && live(byId.get(id)!) && !linkOf.has(id));
    members.forEach((id) => linkOf.set(id, g.id));
    links.push({ id: g.id, name: g.name, instances: members });
  }
  const joints: RobotJoint[] = [];
  for (const m of a.mates.filter((x) => !x.suppressed && (ANIMATABLE.has(x.kind) || x.kind === "fastened"))) {
    const ca = a.connectors[m.a], cb = a.connectors[m.b];
    if (!ca || !cb) continue;
    for (const id of [ca.instance, cb.instance]) {
      const i = byId.get(id);
      if (linkOf.has(id) || !i || !live(i)) continue;
      linkOf.set(id, `solo:${id}`);
      links.push({ id: `solo:${id}`, name: displayName(i.name), instances: [id] });
    }
    const la = linkOf.get(ca.instance), lb = linkOf.get(cb.instance);
    if (!la || !lb || la === lb) continue;
    const ta = byId.get(ca.instance)?.transform ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const lim = primaryLimit(m);
    joints.push({
      id: m.id, name: m.name, kind: chainKind(m.kind), a: la, b: lb, frame: mateFrameA(m, ca, ta), value: m.kind === "fastened" ? 0 : a.value(m.id),
      min: lim?.min ?? null, max: lim?.max ?? null, mate: m,
    });
  }
  const fixed = a.instances.find((i) => i.fixed && live(i) && linkOf.has(i.id));
  const root = fixed ? linkOf.get(fixed.id)! : links[0]?.id ?? null;
  const chain = root ? buildChain({ root, links: links.map((l) => l.id), joints }) : null;
  return { links, linkOf, root, joints, chain };
}

/**
 * The mate edit that makes the current pose a joint's zero: a rotation's
 * angle offset (or a slide's offset along the axis) takes up the current
 * value, so the joint reads 0 here and nothing moves. The limits keep their
 * numbers, now around the new zero; that is how a robot's calibrated zero
 * and its published limits go together.
 */
export function zeroedMate<M extends Mate>(m: M, value: number): M {
  if (!value || !ANIMATABLE.has(m.kind)) return m;
  // The solver measures B in A′ = A·offset·Rz(angle)·(flip: Rx(π)); a flip turns the measured direction round.
  const shift = m.flip ? -value : value;
  if (PRIMARY[m.kind] === "tz") return { ...m, offset: [m.offset[0], m.offset[1], (m.offset[2] ?? 0) + shift] };
  // Kept within a turn: the joint's angle is measured the short way round, and limits never need more.
  const a = (((m.angle_offset + shift + 180) % 360) + 360) % 360 - 180;
  return { ...m, angle_offset: Math.round(a * 1e9) / 1e9 };
}

/** Poses (and trajectory keyframes) keep the physical pose they name when a joint's zero moves by `shift`. */
export function rebaseValues(values: Record<string, number>, shift: Record<string, number>): Record<string, number> {
  const out = { ...values };
  for (const [id, s] of Object.entries(shift)) if (out[id] != null) out[id] = Math.round((out[id] - s) * 1e9) / 1e9;
  return out;
}
