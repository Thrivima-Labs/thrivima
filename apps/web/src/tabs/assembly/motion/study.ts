/**
 * Motor-driven motion studies: motors on joints (revolute or slider mates)
 * with a speed, an acceleration, a start time and a duration, timed against
 * each other, sampled at a fixed rate through the mate solver, with the
 * torque or force each motor needs, the peak speeds, the cycle time and a
 * collision timeline. Pure TypeScript with no DOM: the Assembly tab's Motion
 * study panel and the MCP tools (packages/mcp/src/motionTools.ts) both run
 * it, each handing in its own solver call and interference check.
 *
 * Why the client solver: the per-sample solve is gc-assembly's
 * `animate_mates` (wasm `assembly_drive`), the very call the Joints panel,
 * named poses and trajectories make, and it already propagates relations
 * (gear, belt, rack and pinion, screw, linear). The browser and the MCP
 * process both have it; the server has no assembly motion endpoint, and a
 * round trip per sample would be slower than the solve.
 *
 * Motion profile: trapezoidal. A motor ramps up at its acceleration to its
 * speed, cruises, and ramps down so that it stops `duration` seconds after it
 * started; when the duration is too short to reach the speed the profile is
 * a triangle peaking at a·T/2.
 *
 * Torque: τ = M(q)·q̈ + G(q) in the motors' own coordinates (see
 * `TORQUE_FORMULA`). Joints with no motor are held where they start, except
 * those a relation ties to a motor's joint, which follow it.
 */
import type { M16 } from "../model";
import { pairKey } from "../clashPairs";
import type { Keyframe, Trajectory } from "../trajectory";

export type V3 = [number, number, number];

// ---------------------------------------------------------------- the study

export interface Motor {
  id: string;
  name: string;
  /** The mate (joint) it drives: its primary DOF, rotation for a revolute, travel for a slider. */
  mate: string;
  /** Cruise speed, deg/s or mm/s. */
  speed: number;
  /** Ramp acceleration (and deceleration), deg/s² or mm/s². */
  accel: number;
  /** Seconds from the study's start, or after `after` ends when that is set. */
  start: number;
  /** Seconds the move lasts, ramps included. */
  duration: number;
  /** 1 turns or slides the joint's positive way, -1 the other. */
  direction: 1 | -1;
  /** Another motor of the study: this one starts when it ends (plus `start`). */
  after?: string;
  /** What the motor is rated for: N·m for a revolute, N for a slider. */
  rated?: number;
}

export interface MotionStudy {
  id: string;
  name: string;
  motors: Motor[];
  /** Samples per second (default 60). */
  rate?: number;
  /** Joints a relation ties to a motor's joint follow it (default true); off, relations are left out of the solve. */
  propagate?: boolean;
  /** m/s², assembly axes (default 9.81 down −Z). */
  gravity?: V3;
  order?: string;
  /** The last run's results, without the samples. */
  last_run?: StudySummary;
}

/** The document collection an Assembly tab keeps its studies in. */
export const MOTION_STUDIES = "motion_studies";
export const DEFAULT_RATE = 60;
export const DEFAULT_GRAVITY: V3 = [0, 0, -9.81];
/** Largest step (deg or mm) a solve takes; bigger moves go in steps so rotations never take the long way round. */
const STEP = 10;
/** Finite-difference step for the Jacobian: degrees for rotations, mm for slides. */
const DELTA = 0.05;
/** A motor's joint further than this (deg or mm) from where it was sent is held back (a limit, a jam). */
const HELD_TOL = 0.01;

export const TORQUE_FORMULA =
  "τ = M(q)·q̈ + G(q). M(q)ᵢⱼ = Σ_bodies (m·vᵢ·vⱼ + ωᵢᵀ·I·ωⱼ), where vᵢ and ωᵢ are a body's centre-of-mass velocity and angular velocity per unit rate of motor i " +
  "(found by moving each motor a small step through the mate solver, so gears, belts and linkages count), m its mass and I its inertia about its centre of mass in assembly axes; " +
  "q̈ the commanded accelerations; G(q)ᵢ = −Σ_bodies m·g·vᵢ, the torque that holds the bodies against gravity. " +
  "For one body on one revolute this is τ = (I_cm + m·r²)·α + m·g·r⊥; for a slider, F = m·a + m·g along the axis. " +
  "Coriolis and centrifugal (velocity-product) terms and friction are not included.";

// ---------------------------------------------------------------- profiles

export interface MotorState {
  /** Displacement since the motor started, signed (deg or mm). */
  pos: number;
  vel: number;
  acc: number;
}

export interface Timed {
  motor: Motor;
  /** Absolute start and end (s). */
  t0: number;
  t1: number;
  /** Ramp time (s) and the speed reached. */
  ramp: number;
  peak: number;
  /** Signed travel at the end (deg or mm). */
  travel: number;
}

/** Ramp time and peak speed of a trapezoid (a triangle when the duration is too short to reach the speed). */
export function trapezoid(speed: number, accel: number, duration: number): { ramp: number; peak: number; travel: number } {
  const T = Math.max(0, duration);
  const ramp = accel > 0 ? Math.min(speed / accel, T / 2) : 0;
  const peak = accel > 0 ? accel * ramp : speed;
  // Area of the trapezoid: two half-ramps and the cruise.
  return { ramp, peak, travel: peak * (T - ramp) };
}

/** The motor's displacement, speed and acceleration at absolute time `t`. Zero before it starts; held after it ends. */
export function motorAt(m: Timed, t: number): MotorState {
  const d = m.motor.direction < 0 ? -1 : 1;
  const T = m.t1 - m.t0;
  const a = m.motor.accel;
  const tau = t - m.t0;
  if (tau <= 0 || T <= 0) return { pos: 0, vel: 0, acc: 0 };
  if (tau >= T) return { pos: d * m.travel, vel: 0, acc: 0 };
  const r = m.ramp;
  if (tau < r) return { pos: d * 0.5 * a * tau * tau, vel: d * a * tau, acc: d * a };
  if (tau <= T - r) return { pos: d * (0.5 * m.peak * r + m.peak * (tau - r)), vel: d * m.peak, acc: 0 };
  const left = T - tau;
  return { pos: d * (m.travel - 0.5 * a * left * left), vel: d * a * left, acc: -d * a };
}

/** Each motor's absolute start and end, `after` chains followed. Throws on a loop or an unknown motor. */
export function schedule(motors: readonly Motor[]): Timed[] {
  const byId = new Map(motors.map((m) => [m.id, m]));
  const done = new Map<string, Timed>();
  const visit = (m: Motor, path: string[]): Timed => {
    const hit = done.get(m.id);
    if (hit) return hit;
    // check-ui-allow glyph-icon: "→" chains the motors of the loop in the message text, not an icon
    if (path.includes(m.id)) throw new Error(`${[...path.slice(path.indexOf(m.id)), m.id].map((id) => byId.get(id)?.name ?? id).join(" → ")}: motors cannot wait for each other in a loop`);
    let base = 0;
    if (m.after) {
      const prev = byId.get(m.after);
      if (!prev) throw new Error(`${m.name} starts after a motor that is not in the study (${m.after})`);
      base = visit(prev, [...path, m.id]).t1;
    }
    const t0 = base + Math.max(0, m.start);
    const p = trapezoid(m.speed, m.accel, m.duration);
    const out: Timed = { motor: m, t0, t1: t0 + Math.max(0, m.duration), ramp: p.ramp, peak: p.peak, travel: p.travel };
    done.set(m.id, out);
    return out;
  };
  return motors.map((m) => visit(m, []));
}

/** When the last motor stops (s). */
export const cycleTime = (timed: readonly Timed[]) => Math.max(0, ...timed.map((m) => m.t1));

/**
 * Sample times: every 1/rate s from 0 to the cycle time (the last one exactly at it), plus the middle of every ramp
 * shorter than two steps, so a short hard ramp (where the inertia torque peaks) is never stepped over. The extra
 * times are flagged; exports keep to the fixed rate.
 */
export function sampleTimes(timed: readonly Timed[], rate = DEFAULT_RATE): { t: number; extra: boolean }[] {
  const end = cycleTime(timed);
  const dt = 1 / rate;
  const n = Math.max(1, Math.ceil(end * rate - 1e-9));
  const grid = Array.from({ length: n + 1 }, (_, k) => Math.min(end, k * dt));
  const out = grid.map((t) => ({ t, extra: false }));
  for (const m of timed) {
    if (m.ramp <= 0 || m.ramp >= 2 * dt) continue;
    for (const t of [m.t0 + m.ramp / 2, m.t1 - m.ramp / 2]) if (!grid.some((g) => Math.abs(g - t) < 1e-9)) out.push({ t, extra: true });
  }
  return out.sort((a, b) => a.t - b.t);
}

// ---------------------------------------------------------------- validation

export interface StudyJoint {
  /** Mate id. */
  id: string;
  name: string;
  /** Revolute (degrees) or slider (mm). */
  rotation: boolean;
  min?: number | null;
  max?: number | null;
}

export interface RelationLink { mate_a: string; mate_b?: string; suppressed?: boolean }

/** Joints a relation ties (through any chain of relations) to any of `ids`, `ids` included. */
export function coupledJoints(relations: readonly RelationLink[], ids: Iterable<string>): Set<string> {
  const out = new Set(ids);
  for (let grew = true; grew;) {
    grew = false;
    for (const r of relations) {
      if (r.suppressed) continue;
      const ends = [r.mate_a, r.mate_b ?? ""].filter(Boolean);
      if (ends.some((e) => out.has(e)) && ends.some((e) => !out.has(e))) {
        ends.forEach((e) => out.add(e));
        grew = true;
      }
    }
  }
  return out;
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** What is wrong with a study, as sentences; empty when it can run. */
export function validateStudy(study: Pick<MotionStudy, "motors" | "rate" | "propagate" | "gravity">, joints: readonly StudyJoint[], relations: readonly RelationLink[] = []): string[] {
  const errs: string[] = [];
  const jointOf = new Map(joints.map((j) => [j.id, j]));
  if (!study.motors.length) errs.push("Add a motor first: a study needs at least one.");
  if (study.rate != null && (!finite(study.rate) || study.rate < 1 || study.rate > 1000)) errs.push(`The sample rate must be 1 to 1000 per second; got ${study.rate}.`);
  if (study.gravity != null && (!Array.isArray(study.gravity) || study.gravity.length !== 3 || !study.gravity.every(finite))) errs.push("Gravity must be three numbers (m/s²).");
  const ids = new Set<string>();
  for (const m of study.motors) {
    const who = m.name || m.id;
    if (ids.has(m.id)) errs.push(`Two motors share the id ${m.id}.`);
    ids.add(m.id);
    const j = jointOf.get(m.mate);
    if (!j) errs.push(`${who}: ${m.mate} is not a revolute or slider joint of this assembly.`);
    const u = j?.rotation === false ? "mm" : "°";
    if (!finite(m.speed) || m.speed <= 0) errs.push(`${who}: the speed must be more than 0 ${u}/s; got ${m.speed}.`);
    if (!finite(m.accel) || m.accel <= 0) errs.push(`${who}: the acceleration must be more than 0 ${u}/s²; got ${m.accel}.`);
    if (!finite(m.duration) || m.duration <= 0) errs.push(`${who}: the duration must be more than 0 s; got ${m.duration}.`);
    if (!finite(m.start) || m.start < 0) errs.push(`${who}: the start must be 0 s or later; got ${m.start}.`);
    if (m.direction !== 1 && m.direction !== -1) errs.push(`${who}: the direction must be 1 or -1; got ${String(m.direction)}.`);
    if (m.rated != null && (!finite(m.rated) || m.rated <= 0)) errs.push(`${who}: the rated ${j?.rotation === false ? "force" : "torque"} must be more than 0; got ${m.rated}.`);
    if (m.after === m.id) errs.push(`${who} cannot start after itself.`);
  }
  if (errs.length) return errs;
  let timed: Timed[];
  try {
    timed = schedule(study.motors);
  } catch (e) {
    return [(e as Error).message];
  }
  // Two motors on one joint may take turns, never move it at once.
  for (let i = 0; i < timed.length; i++) {
    for (let k = i + 1; k < timed.length; k++) {
      const a = timed[i], b = timed[k];
      if (a.motor.mate === b.motor.mate && a.t0 < b.t1 - 1e-9 && b.t0 < a.t1 - 1e-9) {
        errs.push(`${a.motor.name} and ${b.motor.name} drive ${jointOf.get(a.motor.mate)?.name ?? a.motor.mate} at the same time (${r3(Math.max(a.t0, b.t0))} to ${r3(Math.min(a.t1, b.t1))} s): start one after the other.`);
      }
    }
  }
  if (study.propagate !== false) {
    // A motor's joint is held to its profile, so a relation between two motors' joints would fight itself.
    const motorJoints = [...new Set(study.motors.map((m) => m.mate))];
    for (const id of motorJoints) {
      const tied = [...coupledJoints(relations, [id])].filter((x) => x !== id && motorJoints.includes(x));
      for (const o of tied) if (id < o) errs.push(`${jointOf.get(id)?.name ?? id} and ${jointOf.get(o)?.name ?? o} are tied by a relation and both have a motor: remove one motor, or turn off "Relations follow".`);
    }
  }
  return errs;
}

// ---------------------------------------------------------------- the run

/** What a solve returns (gc-assembly `SolveResult`, the fields the study reads). */
export interface SolveLike {
  status?: string;
  transforms: Record<string, M16>;
  mates: { id: string; values?: { dof: string; value: number }[] }[];
}

/** One rigid body in SI units, in its part's own frame: kg, centre of mass in m, inertia about it in kg·m². */
export interface BodyMass {
  mass: number;
  com: V3;
  inertia: number[];
}

export interface StudyInput {
  study: MotionStudy;
  /** Every joint the study may name or hold (the assembly's revolute and slider mates). */
  joints: StudyJoint[];
  relations: RelationLink[];
  /** Joint values (deg or mm) and instance transforms where the study starts. */
  start: Record<string, number>;
  startTransforms: Record<string, M16>;
  /** Mass properties by instance id; instances left out (or null) are massless. */
  mass: Record<string, BodyMass | null>;
  /**
   * gc-assembly `animate_mates`: every drive held at its value in one solve, warm-started at `from`, relations
   * included or left out. Null (or a throw) when it fails.
   */
  drive(drives: { mate: string; value: number }[], from: Record<string, M16>, relations: boolean): SolveLike | null;
  /** Compute torques (default true). */
  torque?: boolean;
  /** Called every few samples with the share done (0..1); return false to stop. */
  progress?(done: number): boolean | void;
}

export interface StudySample {
  t: number;
  /** Not on the fixed-rate grid (a ramp's middle), kept for the peaks only. */
  extra?: boolean;
  /** Every joint's value (deg or mm; rotations unwrapped). */
  values: Record<string, number>;
  /** Joint speeds (deg/s or mm/s), from the solved values. */
  velocities: Record<string, number>;
  /** Commanded acceleration of each motor's joint (deg/s² or mm/s²), by motor id. */
  accel: Record<string, number>;
  /** Torque (N·m) or force (N) each motor needs, by motor id; its gravity share alongside. */
  torque: Record<string, number>;
  gravity: Record<string, number>;
  transforms: Record<string, M16>;
  /** The solve failed here: the pose is the last good one. */
  failed?: boolean;
}

export interface MotorResult {
  id: string;
  name: string;
  mate: string;
  joint: string;
  rotation: boolean;
  start: number;
  end: number;
  /** Signed travel (deg or mm). */
  travel: number;
  /** Highest commanded speed, and the highest the joint reached (from the solve), with when. */
  peak_speed: number;
  peak_speed_at: number;
  commanded_speed: number;
  /** Largest |torque| (N·m, revolute) or |force| (N, slider) over the whole run (it holds while others move), signed, with when and its gravity share. */
  peak_torque: number;
  peak_torque_at: number;
  peak_gravity: number;
  /** Largest |torque| while the motor itself moves. */
  peak_moving_torque: number;
  rated: number | null;
  over_rated: boolean;
  /** The joint did not reach where it was sent (a limit, another mate): from, to, and by how much at most. */
  held_back?: { from: number; to: number; error: number };
}

export interface JointResult { id: string; name: string; rotation: boolean; driven: boolean; peak_speed: number; peak_speed_at: number; travel: number }

export interface CollisionEvent {
  a: string;
  b: string;
  /** First and last sample time it was seen (s). */
  from: number;
  to: number;
  /** Deepest penetration (mm), when (s), and the largest overlap volume (mm³). */
  depth: number;
  at: number;
  volume: number;
}

export interface StudySummary {
  study: string;
  name: string;
  cycle_time: number;
  rate: number;
  samples: number;
  motors: MotorResult[];
  joints: JointResult[];
  /** null: not checked. */
  collisions: CollisionEvent[] | null;
  collision_samples?: number;
  /** Instances with no mass (no material): left out of the torques. */
  massless: string[];
  warnings: string[];
  formula: string;
  /** A key of the assembly the run was made on: when it differs from today's, the results are stale. */
  assembly_key?: string;
  ran_at?: string;
}

export interface StudyResult extends StudySummary {
  sampled: StudySample[];
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const wrapDeg = (d: number) => d - 360 * Math.round(d / 360);

/** A joint's measured value in a solve (primary DOF). */
const valueIn = (r: SolveLike, mate: string) => r.mates.find((m) => m.id === mate)?.values?.[0]?.value;

/**
 * Runs the study: one solve per sample (several when a joint moves more than 10° or 10 mm), plus two per motor
 * joint for the Jacobian when torques are on. Synchronous; `runStudyAsync` runs it in slices.
 */
export function runStudy(input: StudyInput): StudyResult {
  const it = studySteps(input);
  for (;;) {
    const n = it.next();
    if (n.done) return n.value;
  }
}

/** `runStudy` in slices of about `sliceMs`, yielding to the page between them; stops early when `signal` aborts. */
export async function runStudyAsync(input: StudyInput, opts: { sliceMs?: number; signal?: AbortSignal } = {}): Promise<StudyResult> {
  const it = studySteps(input, opts.signal);
  const slice = opts.sliceMs ?? 12;
  let start = performance.now();
  for (;;) {
    const n = it.next();
    if (n.done) return n.value;
    if (performance.now() - start > slice) {
      await new Promise((r) => setTimeout(r, 0));
      start = performance.now();
    }
  }
}

/** The run, one sample per step; yields the share done (0..1). */
export function* studySteps(input: StudyInput, signal?: AbortSignal): Generator<number, StudyResult, void> {
  const { study, joints } = input;
  const rate = study.rate ?? DEFAULT_RATE;
  const g = study.gravity ?? DEFAULT_GRAVITY;
  const propagate = study.propagate !== false;
  const timed = schedule(study.motors);
  const end = cycleTime(timed);
  const jointOf = new Map(joints.map((j) => [j.id, j]));
  const motorJoints = [...new Set(study.motors.map((m) => m.mate))];
  const free = propagate ? coupledJoints(input.relations, motorJoints) : new Set(motorJoints);
  // Held: every joint that is neither a motor's nor tied to one.
  const held = joints.filter((j) => !free.has(j.id)).map((j) => j.id);
  const warnings: string[] = [];

  const commanded = (t: number): Record<string, number> => {
    const v: Record<string, number> = {};
    for (const id of motorJoints) v[id] = input.start[id] ?? 0;
    for (const m of timed) v[m.motor.mate] += motorAt(m, t).pos;
    for (const id of held) v[id] = input.start[id] ?? 0;
    return v;
  };
  const accelAt = (t: number): Record<string, number> => {
    const a: Record<string, number> = {};
    for (const m of timed) a[m.motor.id] = motorAt(m, t).acc;
    return a;
  };

  /** Drives to `values` from `fromValues`, in steps of at most STEP, warm-started at `from`. */
  const driveTo = (values: Record<string, number>, fromValues: Record<string, number>, from: Record<string, M16>): SolveLike | null => {
    const ids = Object.keys(values);
    const span = Math.max(0, ...ids.map((id) => Math.abs(values[id] - (fromValues[id] ?? values[id]))));
    const steps = Math.max(1, Math.ceil(span / STEP));
    let r: SolveLike | null = null;
    let t = from;
    for (let k = 1; k <= steps; k++) {
      const v = ids.map((id) => ({ mate: id, value: (fromValues[id] ?? values[id]) + (values[id] - (fromValues[id] ?? values[id])) * (k / steps) }));
      try {
        r = input.drive(v, t, propagate);
      } catch {
        r = null;
      }
      if (!r || r.status === "conflicting" || r.status === "error") return null;
      t = r.transforms;
    }
    return r;
  };

  const times = sampleTimes(timed, rate);
  const sampled: StudySample[] = [];
  let prevValues: Record<string, number> = { ...input.start };
  let prevCmd = commanded(0);
  let prevT = input.startTransforms;
  // Start from the first commanded pose (held joints exactly where they are).
  const masses = Object.entries(input.mass).filter((e): e is [string, BodyMass] => !!e[1] && e[1].mass > 0);
  const massless = Object.keys(input.startTransforms).filter((id) => !input.mass[id] || !(input.mass[id]!.mass > 0));
  const wantTorque = input.torque !== false && masses.length > 0;
  if (input.torque !== false && !masses.length) warnings.push("No part has a mass (set a material): torques are not computed.");

  for (let k = 0; k < times.length; k++) {
    const { t, extra } = times[k];
    const cmd = commanded(t);
    const r = driveTo(cmd, prevCmd, prevT);
    const transforms = r?.transforms ?? prevT;
    const values: Record<string, number> = {};
    for (const j of joints) {
      const raw = r ? valueIn(r, j.id) : undefined;
      const before = prevValues[j.id] ?? input.start[j.id] ?? 0;
      // Rotations are unwrapped against the last sample, so a motor that turns past 180° keeps counting.
      values[j.id] = raw == null ? before : j.rotation ? before + wrapDeg(raw - before) : raw;
    }
    const s: StudySample = { t, values, velocities: {}, accel: accelAt(t), torque: {}, gravity: {}, transforms, ...(extra ? { extra: true } : {}), ...(r ? {} : { failed: true }) };
    if (r && wantTorque) {
      // The study's coordinates are the motors' joints (the rest are held or follow): one Jacobian column each.
      // Several motors on one joint take turns on one actuator, so they share its column and its torque.
      const baseCmd: Record<string, number> = { ...cmd };
      for (const id of motorJoints) if (values[id] != null) baseCmd[id] = values[id];
      const cols = motorJoints.map((id) => {
        const j = jointOf.get(id);
        const q0 = values[id] ?? cmd[id];
        // Central differences (second-order accurate) around the solved/clamped value; one-sided at a limit, stepping away from it.
        const up = !(j?.max != null && q0 + DELTA > j.max);
        const down = !(j?.min != null && q0 - DELTA < j.min);
        const hi = up ? driveTo({ ...baseCmd, [id]: q0 + DELTA }, baseCmd, transforms) : r;
        const lo = down ? driveTo({ ...baseCmd, [id]: q0 - DELTA }, baseCmd, transforms) : r;
        if (!hi || !lo || hi === lo) return null;
        const hiRaw = valueIn(hi, id);
        const loRaw = valueIn(lo, id);
        const qHi = hiRaw == null ? (up ? q0 + DELTA : q0) : j?.rotation === false ? hiRaw : q0 + wrapDeg(hiRaw - q0);
        const qLo = loRaw == null ? (down ? q0 - DELTA : q0) : j?.rotation === false ? loRaw : q0 + wrapDeg(loRaw - q0);
        const span = qHi - qLo;
        if (Math.abs(span) < 1e-9) return null;
        return jacobianColumn(masses, lo.transforms, hi.transforms, j?.rotation === false ? span / 1000 : (span * Math.PI) / 180);
      });
      const acc = motorJoints.map((id) => {
        const a = timed.filter((x) => x.motor.mate === id).reduce((sum, x) => sum + motorAt(x, t).acc, 0);
        return jointOf.get(id)?.rotation === false ? a / 1000 : (a * Math.PI) / 180;
      });
      const f = generalizedForces(masses, cols, acc, g, transforms);
      for (const m of study.motors) {
        const i = motorJoints.indexOf(m.mate);
        s.torque[m.id] = f.total[i];
        s.gravity[m.id] = f.gravity[i];
      }
    }
    sampled.push(s);
    if (r) {
      prevT = r.transforms;
      prevCmd = cmd;
    }
    prevValues = values;
    if ((k % 8 === 0 && input.progress?.(k / times.length) === false) || signal?.aborted) {
      warnings.push(`Stopped at ${r3(t)} s.`);
      break;
    }
    yield (k + 1) / times.length;
  }
  // Speeds from the solved values: central differences on the samples.
  for (let k = 0; k < sampled.length; k++) {
    const a = sampled[Math.max(0, k - 1)], b = sampled[Math.min(sampled.length - 1, k + 1)];
    const dt = b.t - a.t;
    for (const j of joints) sampled[k].velocities[j.id] = dt > 0 ? (b.values[j.id] - a.values[j.id]) / dt : 0;
  }
  const failed = sampled.filter((s) => s.failed);
  if (failed.length) warnings.push(`The mates could not be solved at ${failed.length} of ${sampled.length} samples (first at ${r3(failed[0].t)} s): the pose there is the last one solved.`);

  const motors: MotorResult[] = timed.map((m) => {
    const j = jointOf.get(m.motor.mate)!;
    let ps = 0, pst = 0, pt = 0, ptt = 0, pg = 0, pm = 0;
    let held: MotorResult["held_back"];
    for (const s of sampled) {
      const v = Math.abs(s.velocities[m.motor.mate] ?? 0);
      if (!s.extra && v > ps + 1e-12) {
        ps = v;
        pst = s.t;
      }
      const tq = s.torque[m.motor.id];
      if (tq != null && Math.abs(tq) > Math.abs(pt) + 1e-12) {
        pt = tq;
        ptt = s.t;
        pg = s.gravity[m.motor.id] ?? 0;
      }
      if (tq != null && s.t >= m.t0 - 1e-9 && s.t <= m.t1 + 1e-9) pm = Math.max(pm, Math.abs(tq));
      if (s.failed) continue;
      const want = commanded(s.t)[m.motor.mate];
      const err = Math.abs((s.values[m.motor.mate] ?? want) - want);
      if (err > HELD_TOL && s.t >= m.t0 - 1e-9 && s.t <= m.t1 + 1e-9) {
        held = held ? { from: held.from, to: s.t, error: Math.max(held.error, err) } : { from: s.t, to: s.t, error: err };
      }
    }
    const rated = m.motor.rated ?? null;
    if (held) warnings.push(`${m.motor.name} was held back from ${r3(held.from)} to ${r3(held.to)} s, up to ${r3(held.error)}${j.rotation ? "°" : " mm"} short of where it was sent (a limit or another mate).`);
    return {
      id: m.motor.id, name: m.motor.name, mate: m.motor.mate, joint: j.name, rotation: j.rotation, start: r3(m.t0), end: r3(m.t1),
      travel: m.motor.direction * m.travel, peak_speed: ps, peak_speed_at: pst, commanded_speed: m.peak,
      peak_torque: pt, peak_torque_at: ptt, peak_gravity: pg, peak_moving_torque: pm,
      rated, over_rated: wantTorque && rated != null && Math.abs(pt) > rated,
      ...(held ? { held_back: held } : {}),
    };
  });
  const driven = new Set(motorJoints);
  const jointResults: JointResult[] = joints.filter((j) => free.has(j.id)).map((j) => {
    let ps = 0, pst = 0;
    for (const s of sampled) {
      const v = Math.abs(s.velocities[j.id] ?? 0);
      if (!s.extra && v > ps + 1e-12) {
        ps = v;
        pst = s.t;
      }
    }
    const last = sampled[sampled.length - 1]?.values[j.id] ?? 0;
    return { id: j.id, name: j.name, rotation: j.rotation, driven: driven.has(j.id), peak_speed: ps, peak_speed_at: pst, travel: last - (sampled[0]?.values[j.id] ?? 0) };
  });
  return {
    study: study.id, name: study.name, cycle_time: end, rate, samples: sampled.filter((s) => !s.extra).length,
    motors, joints: jointResults, collisions: null, massless, warnings, formula: TORQUE_FORMULA, sampled,
  };
}

// ---------------------------------------------------------------- torque

/** A body's velocity per unit motor rate: centre of mass (m per rad or m) and angular (rad per rad or m), in assembly axes. */
export interface JacobianColumn { v: Record<string, V3>; w: Record<string, V3> }

const rot = (m: M16) => [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]];
const comWorld = (m: M16, c: V3): V3 => [0, 1, 2].map((i) => (m[i * 4] * c[0] * 1000 + m[i * 4 + 1] * c[1] * 1000 + m[i * 4 + 2] * c[2] * 1000 + m[i * 4 + 3]) / 1000) as V3;

/**
 * One motor's Jacobian column from two solved poses `delta` apart (rad or m): each body's centre-of-mass
 * displacement over delta, and its rotation R'·Rᵀ read as an axis-angle over delta.
 */
export function jacobianColumn(bodies: readonly [string, BodyMass][], before: Record<string, M16>, after: Record<string, M16>, delta: number): JacobianColumn {
  const v: Record<string, V3> = {}, w: Record<string, V3> = {};
  for (const [id, b] of bodies) {
    const A = before[id], B = after[id];
    if (!A || !B) continue;
    const ca = comWorld(A, b.com), cb = comWorld(B, b.com);
    v[id] = [(cb[0] - ca[0]) / delta, (cb[1] - ca[1]) / delta, (cb[2] - ca[2]) / delta];
    // D = Rb·Raᵀ ≈ I + [θ]×; θ from its skew part (exact enough for the small step).
    const Ra = rot(A), Rb = rot(B);
    const D = (i: number, j: number) => Rb[i * 3] * Ra[j * 3] + Rb[i * 3 + 1] * Ra[j * 3 + 1] + Rb[i * 3 + 2] * Ra[j * 3 + 2];
    w[id] = [(D(2, 1) - D(1, 2)) / 2 / delta, (D(0, 2) - D(2, 0)) / 2 / delta, (D(1, 0) - D(0, 1)) / 2 / delta];
  }
  return { v, w };
}

/** A body's inertia in assembly axes at pose `m`: R·I·Rᵀ. */
export function worldInertia(m: M16, I: readonly number[]): number[] {
  const R = rot(m);
  const IR = [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => I[i * 3] * R[j * 3] + I[i * 3 + 1] * R[j * 3 + 1] + I[i * 3 + 2] * R[j * 3 + 2]));
  return [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => R[i * 3] * IR[j] + R[i * 3 + 1] * IR[3 + j] + R[i * 3 + 2] * IR[6 + j]));
}

/**
 * τ = M·q̈ + G for every motor, from the Jacobian columns (null: that motor could not be stepped, its row is 0),
 * the commanded accelerations (rad/s² or m/s²) and gravity (m/s²). Inertias are taken at the pose the columns were
 * measured from (`poses`, defaulting to identity rotations).
 */
export function generalizedForces(
  bodies: readonly [string, BodyMass][],
  cols: readonly (JacobianColumn | null)[],
  acc: readonly number[],
  gravity: V3,
  poses?: Record<string, M16>,
): { total: number[]; gravity: number[]; inertia: number[][] } {
  const n = cols.length;
  const Iw = new Map(bodies.map(([id, b]) => [id, poses?.[id] ? worldInertia(poses[id], b.inertia) : b.inertia]));
  const M = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const G = new Array<number>(n).fill(0);
  for (const [id, b] of bodies) {
    const I = Iw.get(id)!;
    for (let i = 0; i < n; i++) {
      const ci = cols[i];
      const vi = ci?.v[id], wi = ci?.w[id];
      if (!vi || !wi) continue;
      G[i] -= b.mass * (gravity[0] * vi[0] + gravity[1] * vi[1] + gravity[2] * vi[2]);
      for (let j = 0; j < n; j++) {
        const cj = cols[j];
        const vj = cj?.v[id], wj = cj?.w[id];
        if (!vj || !wj) continue;
        const Iwj = [0, 1, 2].map((r) => I[r * 3] * wj[0] + I[r * 3 + 1] * wj[1] + I[r * 3 + 2] * wj[2]);
        M[i][j] += b.mass * (vi[0] * vj[0] + vi[1] * vj[1] + vi[2] * vj[2]) + (wi[0] * Iwj[0] + wi[1] * Iwj[1] + wi[2] * Iwj[2]);
      }
    }
  }
  const total = M.map((row, i) => row.reduce((s, m, j) => s + m * (acc[j] ?? 0), 0) + G[i]);
  return { total, gravity: G, inertia: M };
}

// ---------------------------------------------------------------- collisions

export interface Box { min: V3; max: V3 }

/**
 * Pairs worth checking along the run: not joined by a mate, not in one rigid group, not set aside, and moving
 * relative to each other at some sample (a pair that never moves apart is a static overlap, not a collision).
 */
export function motionPairs(input: {
  instances: readonly { id: string; suppressed?: boolean; hidden?: boolean }[];
  /** Instance pairs a mate joins. */
  mated: readonly [string, string][];
  groups: readonly (readonly string[])[];
  ignored: ReadonlySet<string>;
  sampled: readonly { transforms: Record<string, M16> }[];
}): [string, string][] {
  const live = input.instances.filter((i) => !i.suppressed && !i.hidden).map((i) => i.id).sort();
  const mated = new Set(input.mated.map(([a, b]) => pairKey(a, b)));
  const groupOf = new Map<string, number>();
  input.groups.forEach((g, k) => g.forEach((id) => groupOf.has(id) || groupOf.set(id, k)));
  const first = input.sampled[0]?.transforms ?? {};
  // Relative pose a⁻¹·b changes: compare b in a's frame at each sample with the first.
  const rel = (ta: M16, tb: M16) => {
    const out = new Array<number>(12).fill(0);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 4; j++) {
      let s = 0;
      for (let k = 0; k < 3; k++) s += ta[k * 4 + i] * (tb[k * 4 + j] - (j === 3 ? ta[k * 4 + 3] : 0));
      out[i * 4 + j] = s;
    }
    return out;
  };
  const moved = (a: string, b: string) => {
    const r0 = first[a] && first[b] ? rel(first[a], first[b]) : null;
    if (!r0) return false;
    return input.sampled.some((s) => {
      const ta = s.transforms[a], tb = s.transforms[b];
      if (!ta || !tb) return false;
      const r = rel(ta, tb);
      return r.some((v, k) => Math.abs(v - r0[k]) > (k % 4 === 3 ? 1e-6 : 1e-9));
    });
  };
  const out: [string, string][] = [];
  for (let i = 0; i < live.length; i++) {
    for (let k = i + 1; k < live.length; k++) {
      const a = live[i], b = live[k];
      if (mated.has(pairKey(a, b)) || input.ignored.has(pairKey(a, b))) continue;
      const ga = groupOf.get(a), gb = groupOf.get(b);
      if (ga != null && ga === gb) continue;
      if (moved(a, b)) out.push([a, b]);
    }
  }
  return out;
}

/** World box of a part-space box under a rigid transform. */
export function boxAt(b: Box, m: M16): Box {
  const min: V3 = [Infinity, Infinity, Infinity], max: V3 = [-Infinity, -Infinity, -Infinity];
  for (let c = 0; c < 8; c++) {
    const p = [c & 1 ? b.max[0] : b.min[0], c & 2 ? b.max[1] : b.min[1], c & 4 ? b.max[2] : b.min[2]];
    for (let i = 0; i < 3; i++) {
      const q = m[i * 4] * p[0] + m[i * 4 + 1] * p[1] + m[i * 4 + 2] * p[2] + m[i * 4 + 3];
      if (q < min[i]) min[i] = q;
      if (q > max[i]) max[i] = q;
    }
  }
  return { min, max };
}

const overlaps = (a: Box, b: Box, margin: number) => [0, 1, 2].every((k) => a.min[k] <= b.max[k] + margin && b.min[k] <= a.max[k] + margin);

/** Which fixed-rate samples a collision check visits: all of them up to `max`, else evenly spread (first and last kept). */
export function collisionSampleIndices(sampled: readonly { t: number; extra?: boolean }[], max = 240): number[] {
  const grid = sampled.map((s, k) => (s.extra ? -1 : k)).filter((k) => k >= 0);
  if (grid.length <= max) return grid;
  const n = Math.max(2, max);
  return [...new Set(Array.from({ length: n }, (_, i) => grid[Math.round((i * (grid.length - 1)) / (n - 1))]))];
}

export interface ClashLike { a: string; b: string; penetration_depth: number; volume_estimate: number }

/**
 * The collision timeline: clashes seen at sample times turned into events, one per pair and contiguous run of
 * samples (a pair that clashes, clears and clashes again is two events), each with its deepest point. `checked` must
 * be in time order and list every sample checked, clashing or not.
 */
export function collisionTimeline(checked: readonly { t: number; clashes: readonly ClashLike[] }[]): CollisionEvent[] {
  const open = new Map<string, CollisionEvent>();
  const out: CollisionEvent[] = [];
  for (const s of checked) {
    const seen = new Set<string>();
    for (const c of s.clashes) {
      const k = pairKey(c.a, c.b);
      if (seen.has(k)) continue;
      seen.add(k);
      const e = open.get(k);
      if (!e) {
        const ev: CollisionEvent = { a: c.a < c.b ? c.a : c.b, b: c.a < c.b ? c.b : c.a, from: s.t, to: s.t, depth: c.penetration_depth, at: s.t, volume: c.volume_estimate };
        open.set(k, ev);
        out.push(ev);
      } else {
        e.to = s.t;
        if (c.penetration_depth > e.depth) {
          e.depth = c.penetration_depth;
          e.at = s.t;
        }
        e.volume = Math.max(e.volume, c.volume_estimate);
      }
    }
    // A pair not seen at this sample has cleared: its next clash is a new event.
    for (const k of [...open.keys()]) if (!seen.has(k)) open.delete(k);
  }
  return out.sort((x, y) => x.from - y.from || y.depth - x.depth);
}

/**
 * Checks the run for collisions: at each visited sample, the moving pairs whose boxes touch go to `check` (the
 * host's interference code), and the clashes found become the timeline.
 */
export async function checkCollisions(
  result: Pick<StudyResult, "sampled">,
  opts: {
    pairs: readonly [string, string][];
    /** Part-space boxes by instance (mm). */
    boxes: ReadonlyMap<string, Box>;
    check(transforms: Record<string, M16>, pairs: [string, string][]): Promise<ClashLike[]>;
    maxSamples?: number;
    progress?(done: number, total: number): boolean | void;
  },
): Promise<{ events: CollisionEvent[]; samples: number }> {
  const idx = collisionSampleIndices(result.sampled, opts.maxSamples);
  const checked: { t: number; clashes: ClashLike[] }[] = [];
  for (let n = 0; n < idx.length; n++) {
    const s = result.sampled[idx[n]];
    const world = new Map<string, Box>();
    const at = (id: string) => {
      if (!world.has(id)) {
        const b = opts.boxes.get(id), m = s.transforms[id];
        world.set(id, b && m ? boxAt(b, m) : (null as unknown as Box));
      }
      return world.get(id);
    };
    const pairs = opts.pairs.filter(([a, b]) => {
      const A = at(a), B = at(b);
      return !!A && !!B && overlaps(A, B, 0.05);
    });
    checked.push({ t: s.t, clashes: pairs.length ? await opts.check(s.transforms, pairs) : [] });
    if (opts.progress?.(n + 1, idx.length) === false) break;
  }
  return { events: collisionTimeline(checked), samples: checked.length };
}

// ---------------------------------------------------------------- exports

const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
const cell = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const slug = (s: string) => s.trim().replace(/\s+/g, "_");

/** The CSV header: time, each joint's position and speed, each motor's commanded acceleration and torque (or force). */
export function csvColumns(joints: readonly StudyJoint[], motors: readonly Pick<MotorResult, "name" | "rotation">[]): string[] {
  return [
    "time_s",
    ...joints.flatMap((j) => [`${slug(j.name)}_${j.rotation ? "deg" : "mm"}`, `${slug(j.name)}_${j.rotation ? "deg_s" : "mm_s"}`]),
    ...motors.flatMap((m) => [`${slug(m.name)}_accel_${m.rotation ? "deg_s2" : "mm_s2"}`, `${slug(m.name)}_${m.rotation ? "torque_Nm" : "force_N"}`]),
  ];
}

/**
 * CSV of the sampled run at the fixed rate: one row per sample, the joints the study moves (motors' and followers')
 * first, then the held ones. Torque cells are empty when torques were not computed.
 */
export function studyCsv(result: StudyResult, joints: readonly StudyJoint[]): string {
  const moving = new Set(result.joints.map((j) => j.id));
  const order = [...joints.filter((j) => moving.has(j.id)), ...joints.filter((j) => !moving.has(j.id))];
  const rows = [csvColumns(order, result.motors).map(cell).join(",")];
  for (const s of result.sampled) {
    if (s.extra) continue;
    rows.push([
      r6(s.t),
      ...order.flatMap((j) => [r6(s.values[j.id] ?? 0), r6(s.velocities[j.id] ?? 0)]),
      ...result.motors.flatMap((m) => [r6(s.accel[m.id] ?? 0), s.torque[m.id] != null ? r6(s.torque[m.id]) : ""]),
    ].join(","));
  }
  return `${rows.join("\n")}\n`;
}

/** The study's definition as a file: joints by name too, so it reads on its own; the last results when given. */
export function studyJson(study: MotionStudy, joints: readonly StudyJoint[], summary?: StudySummary | null): string {
  const name = (id: string) => joints.find((j) => j.id === id)?.name ?? id;
  const unit = (id: string) => (joints.find((j) => j.id === id)?.rotation === false ? "mm" : "deg");
  return JSON.stringify({
    format: "thrivima.motion_study",
    version: 1,
    name: study.name,
    rate_hz: study.rate ?? DEFAULT_RATE,
    relations_follow: study.propagate !== false,
    gravity_m_s2: study.gravity ?? DEFAULT_GRAVITY,
    motors: study.motors.map((m) => ({
      id: m.id, name: m.name, joint: name(m.mate), mate: m.mate, unit: unit(m.mate),
      speed: m.speed, acceleration: m.accel, start_s: m.start, duration_s: m.duration, direction: m.direction,
      ...(m.after ? { after: study.motors.find((x) => x.id === m.after)?.name ?? m.after } : {}),
      ...(m.rated != null ? { rated: m.rated, rated_unit: unit(m.mate) === "mm" ? "N" : "N·m" } : {}),
    })),
    ...(summary ? { results: summaryOf(summary) } : {}),
  }, null, 1);
}

/** The results without the samples, numbers rounded: what the document keeps and agents read. */
export function summaryOf(r: StudySummary): StudySummary {
  const n = (v: number) => Math.round(v * 1e4) / 1e4;
  return {
    study: r.study, name: r.name, cycle_time: n(r.cycle_time), rate: r.rate, samples: r.samples,
    motors: r.motors.map((m) => ({
      ...m, travel: n(m.travel), peak_speed: n(m.peak_speed), peak_speed_at: n(m.peak_speed_at), commanded_speed: n(m.commanded_speed),
      peak_torque: n(m.peak_torque), peak_torque_at: n(m.peak_torque_at), peak_gravity: n(m.peak_gravity), peak_moving_torque: n(m.peak_moving_torque),
      ...(m.held_back ? { held_back: { from: n(m.held_back.from), to: n(m.held_back.to), error: n(m.held_back.error) } } : {}),
    })),
    joints: r.joints.map((j) => ({ ...j, peak_speed: n(j.peak_speed), peak_speed_at: n(j.peak_speed_at), travel: n(j.travel) })),
    collisions: r.collisions?.map((c) => ({ ...c, from: n(c.from), to: n(c.to), depth: n(c.depth), at: n(c.at), volume: n(c.volume) })) ?? null,
    ...(r.collision_samples != null ? { collision_samples: r.collision_samples } : {}),
    massless: r.massless, warnings: r.warnings, formula: r.formula,
    ...(r.assembly_key ? { assembly_key: r.assembly_key } : {}),
    ...(r.ran_at ? { ran_at: r.ran_at } : {}),
  };
}

/** A short key of what the run depends on: instances, mates, relations and connectors, and the study itself. */
export function assemblyKey(parts: unknown): string {
  const text = typeof parts === "string" ? parts : JSON.stringify(parts);
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = Math.imul(h2 + c, 2246822519) ^ (h2 >>> 13);
  }
  return `${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
}

/** JSON with sorted keys and rounded numbers, so the browser and an agent key the same data the same way. */
function canon(v: unknown): string {
  if (typeof v === "number") return Number.isFinite(v) ? String(Math.round(v * 1e6) / 1e6) : "null";
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}

/**
 * What a run depends on, from the Assembly tab's stored collections: instance poses, mates, relations, connectors
 * and the study's own definition. Results saved with another key are stale.
 */
export function studyKey(collections: Record<string, Record<string, unknown>> | undefined, study: MotionStudy): string {
  const list = (k: string) => Object.values(collections?.[k] ?? {}).sort((a, b) => (String((a as { id?: string }).id) < String((b as { id?: string }).id) ? -1 : 1));
  const insts = list("instances").map((i) => {
    const x = i as { id: string; transform?: number[]; fixed?: boolean; suppressed?: boolean; source?: unknown };
    return { id: x.id, transform: x.transform, fixed: !!x.fixed, suppressed: !!x.suppressed, source: x.source };
  });
  const conns = list("connectors").map((c) => {
    const x = c as { id: string; instance: string; origin?: number[]; x_axis?: number[]; z_axis?: number[] };
    return { id: x.id, instance: x.instance, origin: x.origin, x_axis: x.x_axis, z_axis: x.z_axis };
  });
  const { motors, rate, propagate, gravity } = study;
  return assemblyKey(canon([insts, list("mates"), list("relations"), list("groups"), list("path_drives"), conns, { motors, rate, propagate: propagate !== false, gravity }]));
}

/** The sample at time `t` (the nearest one at or before it). */
export function sampleIndexAt(sampled: readonly { t: number }[], t: number): number {
  let lo = 0, hi = sampled.length - 1;
  if (hi < 0) return -1;
  if (t <= sampled[0].t) return 0;
  if (t >= sampled[hi].t) return hi;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (sampled[mid].t <= t + 1e-9) lo = mid;
    else hi = mid;
  }
  return lo;
}

// ---------------------------------------------------------------- recording

/**
 * The run as a trajectory (trajectory.ts, `timing: "sampled"`) the Trajectory panel replays, checks and exports:
 * the fixed-rate samples thinned to the keyframes a straight line between them reproduces within `tolerance`
 * (deg or mm) for every joint the study moves. Held joints go in the first keyframe only.
 */
export function recordTrajectory(result: StudyResult, opts: { id: string; name: string; order?: string; tolerance?: number }): Trajectory {
  const tol = opts.tolerance ?? 0.05;
  const grid = result.sampled.filter((s) => !s.extra);
  const moving = result.joints.map((j) => j.id);
  const keep = [0];
  let anchor = 0;
  const fits = (a: number, b: number) => {
    const A = grid[a], B = grid[b];
    for (let k = a + 1; k < b; k++) {
      const u = (grid[k].t - A.t) / (B.t - A.t);
      for (const id of moving) if (Math.abs(A.values[id] + (B.values[id] - A.values[id]) * u - grid[k].values[id]) > tol) return false;
    }
    return true;
  };
  for (let b = 2; b < grid.length; b++) {
    if (!fits(anchor, b)) {
      keep.push(b - 1);
      anchor = b - 1;
    }
  }
  if (grid.length > 1) keep.push(grid.length - 1);
  const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
  const keyframes: Keyframe[] = keep.map((k, i) => ({
    id: `${opts.id}k${i}`,
    at: Math.round(grid[k].t * 1e9) / 1e9,
    values: Object.fromEntries((i === 0 ? Object.keys(grid[k].values) : moving).map((id) => [id, r6(grid[k].values[id])])),
  }));
  return { id: opts.id, name: opts.name, keyframes, speed: 60, timing: "sampled", source: { motion: result.study, name: result.name }, ...(opts.order ? { order: opts.order } : {}) };
}
