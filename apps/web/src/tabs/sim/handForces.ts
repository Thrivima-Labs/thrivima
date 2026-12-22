/**
 * The forces of a hand on a running MuJoCo model: a push from behind, a crank being turned, and a pull at the point
 * where a part was taken hold of. Applied before every step by the simulation worker.
 *
 * Each force is scaled by the mass or inertia it acts on, so the same gesture suits a 50 g toy and a 200 kg rover,
 * and the integrator stays stable at the lightest parts.
 */
import type { MjData, MjModel } from "@mujoco/mujoco";
import type { SimJointMapEntry } from "@graphicad/ai-core/src/sim";

type V3 = [number, number, number];

/** Pushes a body along its own heading until it reaches `speed`; it never holds the body back. */
export interface SimPush {
  bodyIndex: number;
  /** Heading in the body's frame. */
  forward: V3;
  /** m/s */
  speed: number;
}

/** Turns a joint at `speed` (rad/s or m/s) together with the joints geared to it. */
export interface SimSpin {
  dofAdr: number;
  /** The geared joints: they share the load, so the torque has to cover them too. */
  followers: { dofAdr: number; ratio: number }[];
  speed: number;
}

export interface GrabState {
  bodyIndex: number;
  /** Where the body is held, in its own frame (m). */
  local: V3;
}

export interface HandForces {
  push: SimPush | null;
  spin: SimSpin | null;
  grab: { state: GrabState; target: V3 } | null;
}

/** How quickly a push or a turn reaches its speed, s. */
const PUSH_TIME = 0.15;
const SPIN_TIME = 0.05;
/** Natural frequency of the pull's spring, rad/s: firm, and far below what a 2 ms step can follow. */
const GRAB_RATE = 30;
/** A held part may be geared to others that its own inertia knows nothing of, so the hand is this much stronger. */
const GRAB_BOOST = 3;

const f64 = (a: unknown) => a as Float64Array;
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const at = (a: Float64Array, i: number): V3 => [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]];
const rotate = (m: Float64Array, o: number, v: V3): V3 => [
  m[o] * v[0] + m[o + 1] * v[1] + m[o + 2] * v[2],
  m[o + 3] * v[0] + m[o + 4] * v[1] + m[o + 5] * v[2],
  m[o + 6] * v[0] + m[o + 7] * v[1] + m[o + 8] * v[2],
];
const unrotate = (m: Float64Array, o: number, v: V3): V3 => [
  m[o] * v[0] + m[o + 3] * v[1] + m[o + 6] * v[2],
  m[o + 1] * v[0] + m[o + 4] * v[1] + m[o + 7] * v[2],
  m[o + 2] * v[0] + m[o + 5] * v[1] + m[o + 8] * v[2],
];

/** Velocity of the point `p` of body `b`. MuJoCo stores a body's velocity about its tree's centre of mass. */
function pointVelocity(model: MjModel, data: MjData, b: number, p: V3): V3 {
  const cvel = f64(data.cvel);
  const o = b * 6;
  const w: V3 = [cvel[o], cvel[o + 1], cvel[o + 2]];
  const root = (model.body_rootid as Int32Array)[b];
  const turn = cross(w, sub(p, at(f64(data.subtree_com), root)));
  return [cvel[o + 3] + turn[0], cvel[o + 4] + turn[1], cvel[o + 5] + turn[2]];
}

/** Takes hold of body `b` at a world point. */
export function grabAt(data: MjData, bodyIndex: number, worldM: V3): GrabState {
  return { bodyIndex, local: unrotate(f64(data.xmat), bodyIndex * 9, sub(worldM, at(f64(data.xpos), bodyIndex))) };
}

/** Clears both force arrays of whatever the previous step's hand left there. */
export function clearHandForces(data: MjData): void {
  f64(data.xfrc_applied).fill(0);
  f64(data.qfrc_applied).fill(0);
}

export function applyHandForces(model: MjModel, data: MjData, hand: HandForces): void {
  clearHandForces(data);
  if (hand.push) applyPush(model, data, hand.push);
  if (hand.spin) applySpin(model, data, hand.spin);
  if (hand.grab) applyGrab(model, data, hand.grab.state, hand.grab.target);
}

function applyPush(model: MjModel, data: MjData, push: SimPush): void {
  const b = push.bodyIndex;
  if (b < 1 || b >= model.nbody) return;
  const heading = rotate(f64(data.xmat), b * 9, push.forward);
  // A hand pushes along the floor even while the model's nose is up on a ramp.
  const len = Math.hypot(heading[0], heading[1]);
  if (len < 1e-3) return;
  const dir: V3 = [heading[0] / len, heading[1] / len, 0];
  const v = pointVelocity(model, data, b, at(f64(data.xipos), b));
  const mass = f64(model.body_subtreemass)[b];
  const behind = push.speed - (v[0] * dir[0] + v[1] * dir[1]);
  const force = Math.min(mass * 8, Math.max(0, (mass * behind) / PUSH_TIME));
  const xfrc = f64(data.xfrc_applied);
  for (let i = 0; i < 3; i++) xfrc[b * 6 + i] += force * dir[i];
}

function applySpin(model: MjModel, data: MjData, spin: SimSpin): void {
  if (spin.dofAdr < 0 || spin.dofAdr >= model.nv) return;
  const inertiaOf = f64(model.dof_M0);
  const dampingOf = f64(model.dof_damping);
  let inertia = inertiaOf[spin.dofAdr];
  let damping = dampingOf[spin.dofAdr];
  for (const f of spin.followers) {
    inertia += f.ratio * f.ratio * inertiaOf[f.dofAdr];
    damping += f.ratio * f.ratio * dampingOf[f.dofAdr];
  }
  const speed = f64(data.qvel)[spin.dofAdr];
  f64(data.qfrc_applied)[spin.dofAdr] += (inertia * (spin.speed - speed)) / SPIN_TIME + damping * spin.speed;
}

function applyGrab(model: MjModel, data: MjData, state: GrabState, target: V3): void {
  const b = state.bodyIndex;
  if (b < 1 || b >= model.nbody) return;
  const arm = rotate(f64(data.xmat), b * 9, state.local);
  const origin = at(f64(data.xpos), b);
  const p: V3 = [origin[0] + arm[0], origin[1] + arm[1], origin[2] + arm[2]];
  const r = sub(p, at(f64(data.xipos), b));
  const inverse = f64(model.body_invweight0);
  const lightness = inverse[b * 2] + (r[0] ** 2 + r[1] ** 2 + r[2] ** 2) * inverse[b * 2 + 1];
  // A body bolted to the world gives nothing to pull against.
  if (!(lightness > 0)) return;
  const mass = GRAB_BOOST / lightness;
  const v = pointVelocity(model, data, b, p);
  const pull = sub(target, p);
  const f: V3 = [0, 1, 2].map((i) => mass * (GRAB_RATE * GRAB_RATE * pull[i] - 2 * GRAB_RATE * v[i])) as V3;
  const size = Math.hypot(...f);
  const most = mass * 120;
  const scale = size > most ? most / size : 1;
  const force: V3 = [f[0] * scale, f[1] * scale, f[2] * scale];
  const torque = cross(r, force);
  const xfrc = f64(data.xfrc_applied);
  for (let i = 0; i < 3; i++) {
    xfrc[b * 6 + i] += force[i];
    xfrc[b * 6 + 3 + i] += torque[i];
  }
}

/** The spin that turns the joint of `mateId`, with everything geared to it. Null when that joint does not move. */
export function spinFor(
  jointMap: readonly SimJointMapEntry[],
  joints: readonly { name: string; dofAdr: number }[],
  mateId: string,
  speed: number,
): SimSpin | null {
  const dofOf = new Map(joints.map((j) => [j.name, j.dofAdr]));
  let joint = jointMap.find((j) => j.mateId === mateId);
  if (!joint || joint.kind === "fixed") return null;
  // A geared joint only follows: turn the one it follows, at the speed that gives this one the speed asked for.
  if (joint.mimic) {
    const { leaderJoint, multiplier } = joint.mimic;
    const leader = jointMap.find((j) => j.jointName === leaderJoint);
    if (!leader || !multiplier) return null;
    joint = leader;
    speed /= multiplier;
  }
  const dofAdr = dofOf.get(joint.jointName);
  if (dofAdr === undefined) return null;
  const followers = jointMap.flatMap((j) => {
    const dof = j.mimic?.leaderJoint === joint.jointName ? dofOf.get(j.jointName) : undefined;
    return dof === undefined ? [] : [{ dofAdr: dof, ratio: j.mimic!.multiplier }];
  });
  return { dofAdr, followers, speed };
}
