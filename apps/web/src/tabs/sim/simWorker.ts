/// <reference lib="webworker" />
/**
 * Dedicated single-threaded MuJoCo 4.1 Web Worker for Thrivima Simulation tabs.
 *
 * Uses the default single-threaded `@mujoco/mujoco` WASM build (zero COOP/COEP
 * headers needed; runs in Chrome, Firefox, Safari, iOS, Electron, and plain HTTP).
 *
 * Every Embind C++ handle (`MjModel`, `MjData`, `DoubleBuffer`, `MjContactVec`,
 * `MjContact`) is explicitly `.delete()`d before reload or on error; parent
 * calls `worker.terminate()` on unmount for 100% OS RAM reclamation.
 */
import loadMujoco, { type DoubleBuffer, type MainModule, type MjData, type MjModel } from "@mujoco/mujoco";
import mujocoWasmUrl from "@mujoco/mujoco/mujoco.wasm?url";
import {
  downsampleTelemetry,
  evalProgram,
  mjcfName,
  SIM_MAX_TELEMETRY_SAMPLES,
  type SimBodyMapEntry,
  type SimContactEvent,
  type SimFrame,
  type SimJointMapEntry,
  type SimJointPeak,
  type SimProgram,
  type SimPropDisplacement,
  type SimPropMapEntry,
  type SimTelemetry,
} from "@graphicad/ai-core/src/sim";
import { applyHandForces, clearHandForces, grabAt, type GrabState, type SimPush, type SimSpin } from "./handForces";
import type { SimRunOutput } from "@graphicad/ai-core/src/simTools";

declare const self: DedicatedWorkerGlobalScope;

// ------------------------------------------------------------------ protocol types

export interface SimLiveContact {
  pos: [number, number, number];
  normal: [number, number, number];
  force: number;
  geomA: string;
  geomB: string;
}

export interface SimWorkerJointInfo {
  id: number;
  name: string;
  mateId?: string;
  mateName?: string;
  kind: "free" | "ball" | "slide" | "hinge";
  qposAdr: number;
  dofAdr: number;
  range: [number, number] | null;
  actuatorIndex: number;
  actuatorName: string | null;
  actuatorMode?: "position" | "velocity" | "torque";
  ctrlRange: [number, number] | null;
  effort: number;
  unit: "deg" | "mm";
}

export interface SimModelMeta {
  nbody: number;
  njnt: number;
  nu: number;
  nq: number;
  nv: number;
  nkey: number;
  timestep: number;
  bodyNames: string[];
  geomNames: string[];
  joints: SimWorkerJointInfo[];
}

export interface SimLiveFrame {
  bodyPoses: Float32Array;
  qpos: Float32Array;
  qvel: Float32Array;
  qfrc: Float32Array;
  ctrl: Float32Array;
  com: [number, number, number];
  contacts: SimLiveContact[];
  /** Named MuJoCo `sensordata` readings mapped from `model.sensor_adr` / `model.sensor_dim`. */
  sensors?: Record<string, number[]>;
  simTime: number;
  rtf: number;
  playing: boolean;
  historyLen: number;
  historyIdx: number;
  diverged: boolean;
  diagnostic?: string;
}

export interface SimPerturbTarget {
  bodyIndex: number;
  targetWorldM: [number, number, number];
  stiffness?: number;
  damping?: number;
  /**
   * Where the body was taken hold of, world metres at that moment. The pull then acts at that point of the body, so
   * dragging a wheel's rim or a crank turns it; without it the pull acts on the centre of mass and cannot.
   */
  grabWorldM?: [number, number, number];
}

export type SimWorkerRequest =
  | {
      type: "load";
      id: number;
      runnableXml: string;
      meshFiles: Record<string, Uint8Array>;
      programs: SimProgram[];
      jointMap: SimJointMapEntry[];
      propMap: SimPropMapEntry[];
      bodyMap: SimBodyMapEntry[];
    }
  | { type: "play" }
  | { type: "pause" }
  | { type: "step"; count?: number }
  | { type: "reset" }
  | { type: "setSpeed"; rate: number }
  | { type: "setPrograms"; programs: SimProgram[] }
  | { type: "setCtrl"; index: number; value: number }
  | { type: "setAllCtrl"; values: number[] }
  | { type: "clearManualCtrl" }
  | { type: "seek"; historyIndex: number }
  | { type: "setPerturb"; perturb: SimPerturbTarget | null }
  | { type: "setPush"; push: SimPush | null }
  | { type: "setSpin"; spin: SimSpin | null }
  | {
      type: "runBatch";
      id: number;
      duration: number;
      captureTimes?: number[];
      programs?: SimProgram[];
    };

export type SimWorkerResponse =
  | { type: "loaded"; id: number; meta: SimModelMeta; frame: SimLiveFrame }
  | { type: "frame"; frame: SimLiveFrame }
  | { type: "batchResult"; id: number; result: SimRunOutput }
  | { type: "error"; id?: number; error: string };

// ------------------------------------------------------------------ worker state

const HISTORY_CAPACITY = 1800; // up to 30 s at 60 Hz
const HISTORY_MAX_BYTES = 24 * 1024 * 1024; // cap ring buffer RAM on large high-DOF models
const TICK_MS = 16;
const MAX_STEPS_PER_TICK = 40;
const MAX_LIVE_CONTACTS = 64;
const SIM_DIR = "/sim";
const MESH_DIR = "/sim/meshes";

interface HistorySnapshot {
  time: number;
  qpos: Float64Array;
  qvel: Float64Array;
  ctrl: Float64Array;
}

let mjPromise: Promise<MainModule> | null = null;
let mj: MainModule | null = null;
let model: MjModel | null = null;
let data: MjData | null = null;
let contactForceBuf: DoubleBuffer | null = null;

let bodyNames: string[] = [];
let geomNames: string[] = [];
let sensorDefs: { name: string; adr: number; dim: number }[] = [];
let primaryRobotBodyId = 1;
let compiledJointMap: SimJointMapEntry[] = [];
let compiledPropMap: SimPropMapEntry[] = [];
let compiledBodyMap: SimBodyMapEntry[] = [];
let activePrograms: SimProgram[] = [];
let actuatorPrograms = new Map<number, SimProgram>();
let manualCtrl = new Map<number, number>();
let perturb: SimPerturbTarget | null = null;
let xfrcDirty = false;
let grab: GrabState | null = null;
let push: SimPush | null = null;
let spin: SimSpin | null = null;
let handActive = false;

let playing = false;
let speed = 1.0;
let diverged = false;
let diagnostic: string | undefined;
let rtf = 0;
let stepBudget = 0;
let lastTickMs = 0;
let timer: ReturnType<typeof setInterval> | null = null;

let history: HistorySnapshot[] = [];
let historyIdx = -1;

// ------------------------------------------------------------------ helpers

function enumVal(e: unknown): number {
  if (typeof e === "number") return e;
  if (e && typeof e === "object" && "value" in e) return Number((e as { value: number }).value);
  return 0;
}

function getMujoco(): Promise<MainModule> {
  if (!mjPromise) {
    mjPromise = loadMujoco({
      locateFile: (path: string) => (path.endsWith(".wasm") ? mujocoWasmUrl : path),
    }).then((mod) => {
      mj = mod;
      return mod;
    });
  }
  return mjPromise;
}

function ensureDir(mod: MainModule, dir: string): void {
  try {
    mod.FS.mkdir(dir);
  } catch {
    // Already exists
  }
}

function clearDirFiles(mod: MainModule, dir: string): void {
  try {
    const entries = mod.FS.readdir(dir) as string[];
    for (const name of entries) {
      if (name === "." || name === "..") continue;
      try {
        mod.FS.unlink(`${dir}/${name}`);
      } catch {
        // Ignore subdirectories or locked files
      }
    }
  } catch {
    // Directory doesn't exist yet
  }
}

function disposeModel(): void {
  stopLoop();
  if (contactForceBuf) {
    contactForceBuf.delete();
    contactForceBuf = null;
  }
  if (data) {
    data.delete();
    data = null;
  }
  if (model) {
    model.delete();
    model = null;
  }
  bodyNames = [];
  geomNames = [];
  history = [];
  historyIdx = -1;
  manualCtrl.clear();
  perturb = null;
  xfrcDirty = false;
  grab = null;
  push = null;
  spin = null;
  handActive = false;
  diverged = false;
  diagnostic = undefined;
  rtf = 0;
}

function rebuildActuatorProgramMap(): void {
  actuatorPrograms = new Map();
  if (!model) return;
  for (const j of compiledJointMap) {
    if (j.actuatorIndex < 0 || j.actuatorIndex >= model.nu) continue;
    const jn = j.jointName.toLowerCase();
    const mn = j.mateName.toLowerCase();
    const match =
      activePrograms.find((p) => p.joint === j.mateId) ??
      activePrograms.find((p) => p.joint.toLowerCase() === jn) ??
      activePrograms.find((p) => p.joint.toLowerCase() === mn) ??
      activePrograms.find((p) => mjcfName(p.joint, "") === jn);
    if (match) actuatorPrograms.set(j.actuatorIndex, match);
  }
}

function resetToInitialState(): void {
  if (!mj || !model || !data) return;
  if (model.nkey > 0) {
    mj.mj_resetDataKeyframe(model, data, 0);
  } else {
    mj.mj_resetData(model, data);
  }
  clearHandForces(data);
  handActive = false;
  xfrcDirty = false;
  mj.mj_forward(model, data);
  diverged = false;
  diagnostic = undefined;
  stepBudget = 0;
  history = [];
  historyIdx = -1;
  pushHistory();
}

function pushHistory(): void {
  if (!data) return;
  // If user stepped/played after scrubbing backwards, trim future frames.
  if (historyIdx >= 0 && historyIdx < history.length - 1) {
    history = history.slice(0, historyIdx + 1);
  }
  const snap: HistorySnapshot = {
    time: data.time,
    qpos: new Float64Array(data.qpos as Float64Array),
    qvel: new Float64Array(data.qvel as Float64Array),
    ctrl: new Float64Array(data.ctrl as Float64Array),
  };
  const bytesPerSnap = Math.max(64, (snap.qpos.byteLength + snap.qvel.byteLength + snap.ctrl.byteLength) + 64);
  const cap = Math.max(60, Math.min(HISTORY_CAPACITY, Math.floor(HISTORY_MAX_BYTES / bytesPerSnap)));
  while (history.length >= cap) {
    history.shift();
  }
  history.push(snap);
  historyIdx = history.length - 1;
}

function applyControlsAndPerturb(t: number): void {
  if (!model || !data) return;
  const ctrl = data.ctrl as Float64Array;
  for (const [actIdx, prog] of actuatorPrograms) {
    if (!manualCtrl.has(actIdx) && actIdx >= 0 && actIdx < ctrl.length) {
      ctrl[actIdx] = evalProgram(prog, t);
    }
  }
  for (const [actIdx, val] of manualCtrl) {
    if (actIdx >= 0 && actIdx < ctrl.length) {
      ctrl[actIdx] = val;
    }
  }

  if (push || spin || grab) {
    applyHandForces(model, data, { push, spin, grab: grab && perturb ? { state: grab, target: perturb.targetWorldM } : null });
    handActive = true;
    return;
  }
  if (handActive) {
    clearHandForces(data);
    handActive = false;
  }

  if (perturb && perturb.bodyIndex >= 1 && perturb.bodyIndex < model.nbody) {
    const xfrc = data.xfrc_applied as Float64Array;
    xfrc.fill(0);
    xfrcDirty = true;
    const b = perturb.bodyIndex;
    const xipos = data.xipos as Float64Array;
    const cvel = data.cvel as Float64Array;
    const massArr = model.body_subtreemass as Float64Array;
    const mass = Math.max(0.05, massArr[b] || (model.body_mass as Float64Array)[b] || 0.25);
    const k = perturb.stiffness ?? Math.max(40, mass * 140);
    const c = perturb.damping ?? Math.max(5, 2 * Math.sqrt(k * mass));

    const dx = perturb.targetWorldM[0] - xipos[b * 3];
    const dy = perturb.targetWorldM[1] - xipos[b * 3 + 1];
    const dz = perturb.targetWorldM[2] - xipos[b * 3 + 2];
    // MuJoCo data.cvel is 6D spatial velocity [ang_x, ang_y, ang_z, lin_x, lin_y, lin_z] per body.
    const vx = cvel[b * 6 + 3] || 0;
    const vy = cvel[b * 6 + 4] || 0;
    const vz = cvel[b * 6 + 5] || 0;

    let fx = k * dx - c * vx;
    let fy = k * dy - c * vy;
    let fz = k * dz - c * vz;
    const maxF = Math.max(60, mass * 500);
    const mag = Math.hypot(fx, fy, fz);
    if (mag > maxF && mag > 1e-9) {
      const s = maxF / mag;
      fx *= s;
      fy *= s;
      fz *= s;
    }
    const base = b * 6;
    xfrc[base] = fx;
    xfrc[base + 1] = fy;
    xfrc[base + 2] = fz;
  } else if (xfrcDirty) {
    (data.xfrc_applied as Float64Array).fill(0);
    xfrcDirty = false;
  }
}

function checkDivergence(): string | null {
  if (!data) return null;
  const qpos = data.qpos as Float64Array;
  const qvel = data.qvel as Float64Array;
  for (let i = 0; i < qpos.length; i++) {
    if (!Number.isFinite(qpos[i]) || Math.abs(qpos[i]) > 1e5) {
      return `Numerical instability detected in qpos[${i}] at t = ${data.time.toFixed(3)} s. Try reducing timestep or joint stiffness.`;
    }
  }
  for (let i = 0; i < qvel.length; i++) {
    if (!Number.isFinite(qvel[i]) || Math.abs(qvel[i]) > 1e5) {
      return `Numerical instability detected in qvel[${i}] at t = ${data.time.toFixed(3)} s. Try reducing timestep or increasing damping.`;
    }
  }
  return null;
}

function extractContacts(maxCount = MAX_LIVE_CONTACTS): SimLiveContact[] {
  if (!mj || !model || !data || !contactForceBuf || data.ncon <= 0) return [];
  const vec = data.contact;
  const out: SimLiveContact[] = [];
  try {
    const n = Math.min(data.ncon, vec.size(), maxCount);
    for (let i = 0; i < n; i++) {
      const c = vec.get(i);
      if (!c) continue;
      try {
        mj.mj_contactForce(model, data, i, contactForceBuf);
        const fView = contactForceBuf.GetView() as Float64Array;
        const force = Number.isFinite(fView[0]) ? Math.max(0, fView[0]) : 0;
        const p = c.pos as Float64Array;
        const fr = c.frame as Float64Array;
        const g1 = typeof c.geom1 === "number" ? c.geom1 : -1;
        const g2 = typeof c.geom2 === "number" ? c.geom2 : -1;
        out.push({
          pos: [p[0] || 0, p[1] || 0, p[2] || 0],
          normal: [fr[0] || 0, fr[1] || 0, fr[2] || 1],
          force,
          geomA: geomNames[g1] ?? `geom_${g1}`,
          geomB: geomNames[g2] ?? `geom_${g2}`,
        });
      } finally {
        c.delete();
      }
    }
  } finally {
    vec.delete();
  }
  return out;
}

function readComM(): [number, number, number] {
  if (!model || !data) return [0, 0, 0];
  const sc = data.subtree_com as Float64Array;
  const b = primaryRobotBodyId < model.nbody ? primaryRobotBodyId : 0;
  const off = b * 3;
  if (off + 2 < sc.length && Number.isFinite(sc[off])) {
    return [sc[off], sc[off + 1], sc[off + 2]];
  }
  return [sc[0] || 0, sc[1] || 0, sc[2] || 0];
}

function extractSensors(): Record<string, number[]> {
  if (!data || sensorDefs.length === 0) return {};
  const sd = data.sensordata as Float64Array | undefined;
  if (!sd || sd.length === 0) return {};
  const out: Record<string, number[]> = {};
  for (const s of sensorDefs) {
    const vals: number[] = [];
    for (let k = 0; k < s.dim; k++) {
      const v = sd[s.adr + k];
      vals.push(Number.isFinite(v) ? Math.round(v * 1e4) / 1e4 : 0);
    }
    out[s.name] = vals;
  }
  return out;
}

function packFrame(): { frame: SimLiveFrame; transfer: Transferable[] } {
  if (!model || !data) {
    const empty = new Float32Array(0);
    return {
      frame: {
        bodyPoses: empty,
        qpos: new Float32Array(0),
        qvel: new Float32Array(0),
        qfrc: new Float32Array(0),
        ctrl: new Float32Array(0),
        com: [0, 0, 0],
        contacts: [],
        simTime: 0,
        rtf: 0,
        playing,
        historyLen: history.length,
        historyIdx,
        diverged,
        diagnostic,
      },
      transfer: [],
    };
  }
  const nbody = model.nbody;
  const xpos = data.xpos as Float64Array;
  const xquat = data.xquat as Float64Array;
  const bodyPoses = new Float32Array(nbody * 7);
  for (let b = 0; b < nbody; b++) {
    const p3 = b * 3;
    const q4 = b * 4;
    const o = b * 7;
    bodyPoses[o] = xpos[p3];
    bodyPoses[o + 1] = xpos[p3 + 1];
    bodyPoses[o + 2] = xpos[p3 + 2];
    bodyPoses[o + 3] = xquat[q4];
    bodyPoses[o + 4] = xquat[q4 + 1];
    bodyPoses[o + 5] = xquat[q4 + 2];
    bodyPoses[o + 6] = xquat[q4 + 3];
  }
  const qpos = new Float32Array(data.qpos as Float64Array);
  const qvel = new Float32Array(data.qvel as Float64Array);
  const qfrc = new Float32Array(data.qfrc_actuator as Float64Array);
  const ctrl = new Float32Array(data.ctrl as Float64Array);
  const frame: SimLiveFrame = {
    bodyPoses,
    qpos,
    qvel,
    qfrc,
    ctrl,
    com: readComM(),
    contacts: extractContacts(),
    sensors: extractSensors(),
    simTime: data.time,
    rtf,
    playing,
    historyLen: history.length,
    historyIdx,
    diverged,
    diagnostic,
  };
  return {
    frame,
    transfer: [bodyPoses.buffer, qpos.buffer, qvel.buffer, qfrc.buffer, ctrl.buffer],
  };
}

function postCurrentFrame(): void {
  const { frame, transfer } = packFrame();
  self.postMessage({ type: "frame", frame } satisfies SimWorkerResponse, transfer);
}

// ------------------------------------------------------------------ playback loop

function stopLoop(): void {
  playing = false;
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
}

function tick(): void {
  if (!playing || !mj || !model || !data) return;
  const now = performance.now();
  const dtWall = Math.min(0.05, Math.max(0.001, (now - lastTickMs) / 1000));
  lastTickMs = now;

  const ts = Math.max(1e-5, model.opt.timestep);
  stepBudget += dtWall * speed;
  const nSteps = Math.min(MAX_STEPS_PER_TICK, Math.floor(stepBudget / ts));
  if (nSteps > 0) {
    stepBudget -= nSteps * ts;
    // Cap leftover budget so pauses/slowdowns don't snowball.
    if (stepBudget > ts * 4) stepBudget = 0;

    let stepsRun = 0;
    for (let s = 0; s < nSteps; s++) {
      applyControlsAndPerturb(data.time);
      mj.mj_step(model, data);
      stepsRun++;
      const err = checkDivergence();
      if (err) {
        diverged = true;
        diagnostic = err;
        stopLoop();
        break;
      }
    }
    const instRtf = (stepsRun * ts) / dtWall;
    rtf = rtf === 0 ? instRtf : rtf * 0.8 + instRtf * 0.2;
    pushHistory();
    postCurrentFrame();
  }
}

function startLoop(): void {
  if (!model || !data || diverged) return;
  if (playing) return;
  playing = true;
  lastTickMs = performance.now();
  stepBudget = 0;
  timer = setInterval(tick, TICK_MS);
  postCurrentFrame();
}

// ------------------------------------------------------------------ metadata builder

function buildModelMeta(mod: MainModule, m: MjModel): SimModelMeta {
  const objBody = enumVal(mod.mjtObj.mjOBJ_BODY);
  const objGeom = enumVal(mod.mjtObj.mjOBJ_GEOM);
  const objJoint = enumVal(mod.mjtObj.mjOBJ_JOINT);
  const objAct = enumVal(mod.mjtObj.mjOBJ_ACTUATOR);
  const objSensor = enumVal(mod.mjtObj.mjOBJ_SENSOR);

  const sDefs: { name: string; adr: number; dim: number }[] = [];
  const nsensor = typeof m.nsensor === "number" ? m.nsensor : 0;
  const sAdr = m.sensor_adr as Int32Array | undefined;
  const sDim = m.sensor_dim as Int32Array | undefined;
  for (let i = 0; i < nsensor; i++) {
    const sName = mod.mj_id2name(m, objSensor, i) || `sensor_${i}`;
    sDefs.push({ name: sName, adr: sAdr?.[i] ?? 0, dim: sDim?.[i] ?? 1 });
  }
  sensorDefs = sDefs;

  const bNames: string[] = [];
  for (let i = 0; i < m.nbody; i++) {
    bNames.push(mod.mj_id2name(m, objBody, i) || (i === 0 ? "world" : `body_${i}`));
  }
  const gNames: string[] = [];
  for (let i = 0; i < m.ngeom; i++) {
    gNames.push(mod.mj_id2name(m, objGeom, i) || `geom_${i}`);
  }
  bodyNames = bNames;
  geomNames = gNames;

  // Pick primary robot link body (first non-prop body in compiledBodyMap, else body 1).
  const firstRobot = compiledBodyMap.find((b) => !b.isProp);
  const foundPrimary = firstRobot ? bNames.indexOf(firstRobot.bodyName) : -1;
  primaryRobotBodyId = foundPrimary >= 1 ? foundPrimary : m.nbody > 1 ? 1 : 0;

  // Map jointId -> actuator index
  const trnid = m.actuator_trnid as Int32Array;
  const ctrlLimited = m.actuator_ctrllimited as Uint8Array;
  const ctrlRangeArr = m.actuator_ctrlrange as Float64Array;
  const forceRangeArr = m.actuator_forcerange as Float64Array;
  const actByJointId = new Map<number, number>();
  for (let a = 0; a < m.nu; a++) {
    actByJointId.set(trnid[a * 2], a);
  }

  const jntTypes = m.jnt_type as Int32Array;
  const jntQposAdr = m.jnt_qposadr as Int32Array;
  const jntDofAdr = m.jnt_dofadr as Int32Array;
  const jntLimited = m.jnt_limited as Uint8Array;
  const jntRange = m.jnt_range as Float64Array;

  const tFree = enumVal(mod.mjtJoint.mjJNT_FREE);
  const tBall = enumVal(mod.mjtJoint.mjJNT_BALL);
  const tSlide = enumVal(mod.mjtJoint.mjJNT_SLIDE);

  const mapByName = new Map(compiledJointMap.map((j) => [j.jointName, j]));
  const joints: SimWorkerJointInfo[] = [];

  for (let j = 0; j < m.njnt; j++) {
    const jt = jntTypes[j];
    const kind: SimWorkerJointInfo["kind"] =
      jt === tFree ? "free" : jt === tBall ? "ball" : jt === tSlide ? "slide" : "hinge";
    if (kind === "free" || kind === "ball") continue;
    const name = mod.mj_id2name(m, objJoint, j) || `joint_${j}`;
    const cm = mapByName.get(name);
    const actIdx = actByJointId.get(j) ?? -1;
    const actName = actIdx >= 0 ? mod.mj_id2name(m, objAct, actIdx) || `act_${actIdx}` : null;
    const range: [number, number] | null = jntLimited[j]
      ? [jntRange[j * 2], jntRange[j * 2 + 1]]
      : cm?.range ?? null;
    const ctrlRange: [number, number] | null =
      actIdx >= 0 && ctrlLimited[actIdx]
        ? [ctrlRangeArr[actIdx * 2], ctrlRangeArr[actIdx * 2 + 1]]
        : range;
    const effort =
      cm?.effort ??
      (actIdx >= 0 ? Math.max(Math.abs(forceRangeArr[actIdx * 2]), Math.abs(forceRangeArr[actIdx * 2 + 1])) || 10 : 10);

    joints.push({
      id: j,
      name,
      mateId: cm?.mateId,
      mateName: cm?.mateName,
      kind,
      qposAdr: jntQposAdr[j],
      dofAdr: jntDofAdr[j],
      range,
      actuatorIndex: actIdx,
      actuatorName: actName,
      actuatorMode: cm?.actuatorMode,
      ctrlRange,
      effort,
      unit: kind === "slide" ? "mm" : "deg",
    });
  }

  return {
    nbody: m.nbody,
    njnt: m.njnt,
    nu: m.nu,
    nq: m.nq,
    nv: m.nv,
    nkey: m.nkey,
    timestep: m.opt.timestep,
    bodyNames: bNames,
    geomNames: gNames,
    joints,
  };
}

// ------------------------------------------------------------------ headless batch runner

function tiltDegFromQuat(_qw: number, qx: number, qy: number, _qz: number): number {
  // Z-component of body's rotated local +Z unit vector.
  const zz = 1 - 2 * (qx * qx + qy * qy);
  const clamped = Math.max(-1, Math.min(1, zz));
  return (Math.acos(clamped) * 180) / Math.PI;
}

function runBatchSimulation(
  duration: number,
  captureTimes?: number[],
  overridePrograms?: SimProgram[],
): SimRunOutput {
  if (!mj || !model || !data) {
    throw new Error("No simulation model loaded.");
  }
  const wasPlaying = playing;
  stopLoop();

  const savedPrograms = activePrograms;
  if (overridePrograms) {
    activePrograms = overridePrograms;
    rebuildActuatorProgramMap();
  }
  const savedManual = new Map(manualCtrl);
  const savedPerturb = perturb;
  manualCtrl.clear();
  perturb = null;
  push = null;
  spin = null;
  grab = null;
  xfrcDirty = false;

  resetToInitialState();

  const ts = Math.max(1e-5, model.opt.timestep);
  const totalSteps = Math.max(1, Math.ceil(duration / ts));
  const sampleInterval = Math.max(1, Math.floor(totalSteps / SIM_MAX_TELEMETRY_SAMPLES));

  // Build joint index lookup for telemetry & peaks.
  const objJoint = enumVal(mj.mjtObj.mjOBJ_JOINT);
  const jntTypes = model.jnt_type as Int32Array;
  const jntQposAdr = model.jnt_qposadr as Int32Array;
  const jntDofAdr = model.jnt_dofadr as Int32Array;
  const tSlide = enumVal(mj.mjtJoint.mjJNT_SLIDE);
  const tHinge = enumVal(mj.mjtJoint.mjJNT_HINGE);
  const cmByName = new Map(compiledJointMap.map((j) => [j.jointName, j]));

  interface TrackedJoint {
    label: string;
    jointName: string;
    mode: string;
    isSlide: boolean;
    qposAdr: number;
    dofAdr: number;
    ratedEffort: number;
    peakTorque: number;
    peakSpeed: number;
    minPos: number;
    maxPos: number;
    posSeries: number[];
    torqueSeries: number[];
  }
  const trackedJoints: TrackedJoint[] = [];
  for (let j = 0; j < model.njnt; j++) {
    const jt = jntTypes[j];
    if (jt !== tSlide && jt !== tHinge) continue;
    const jName = mj.mj_id2name(model, objJoint, j) || `joint_${j}`;
    const cm = cmByName.get(jName);
    trackedJoints.push({
      label: cm?.mateName ?? jName,
      jointName: jName,
      mode: cm?.actuatorMode ?? "position",
      isSlide: jt === tSlide,
      qposAdr: jntQposAdr[j],
      dofAdr: jntDofAdr[j],
      ratedEffort: cm?.effort ?? (jt === tSlide ? 100 : 10),
      peakTorque: 0,
      peakSpeed: 0,
      minPos: Infinity,
      maxPos: -Infinity,
      posSeries: [],
      torqueSeries: [],
    });
  }

  // Track props by MuJoCo body index.
  interface TrackedProp {
    name: string;
    bodyIdx: number;
    startMm: [number, number, number];
    maxZMm: number;
  }
  const trackedProps: TrackedProp[] = [];
  for (const p of compiledPropMap) {
    const bIdx = bodyNames.indexOf(p.bodyName);
    if (bIdx >= 1) {
      const xpos = data.xpos as Float64Array;
      const sx = xpos[bIdx * 3] * 1000;
      const sy = xpos[bIdx * 3 + 1] * 1000;
      const sz = xpos[bIdx * 3 + 2] * 1000;
      trackedProps.push({
        name: p.name,
        bodyIdx: bIdx,
        startMm: [sx, sy, sz],
        maxZMm: sz,
      });
    }
  }

  // Track contact pairs.
  const contactAgg = new Map<string, SimContactEvent>();
  const telT: number[] = [];
  const telContactForce: number[] = [];
  const telComZ: number[] = [];

  // Capture frame targets.
  const targets = (captureTimes?.length
    ? [...captureTimes]
    : Array.from({ length: 11 }, (_, i) => (i * duration) / 10)
  )
    .filter((t) => Number.isFinite(t) && t >= 0)
    .sort((a, b) => a - b);
  let nextCaptureIdx = 0;
  const capturedFrames: SimFrame[] = [];

  const captureFrameNow = () => {
    if (!model || !data) return;
    const bodies: Record<string, [number, number, number, number, number, number, number]> = {};
    const xpos = data.xpos as Float64Array;
    const xquat = data.xquat as Float64Array;
    for (let b = 1; b < model.nbody; b++) {
      bodies[bodyNames[b]] = [
        xpos[b * 3],
        xpos[b * 3 + 1],
        xpos[b * 3 + 2],
        xquat[b * 4],
        xquat[b * 4 + 1],
        xquat[b * 4 + 2],
        xquat[b * 4 + 3],
      ];
    }
    capturedFrames.push({ t: Math.round(data.time * 10000) / 10000, bodies });
  };

  // Stability tracking.
  const initXquat = data.xquat as Float64Array;
  const initTilt =
    primaryRobotBodyId < model.nbody
      ? tiltDegFromQuat(
          initXquat[primaryRobotBodyId * 4],
          initXquat[primaryRobotBodyId * 4 + 1],
          initXquat[primaryRobotBodyId * 4 + 2],
          initXquat[primaryRobotBodyId * 4 + 3],
        )
      : 0;
  let maxBaseTiltDeg = 0;
  let minComZMm = readComM()[2] * 1000;

  let stepsRun = 0;
  let batchDiverged = false;
  let batchDiagnostic: string | undefined;

  // Capture t=0 if requested.
  while (nextCaptureIdx < targets.length && targets[nextCaptureIdx] <= 1e-9) {
    captureFrameNow();
    nextCaptureIdx++;
  }

  const hasProps = trackedProps.length > 0;
  const checkStabilityStride = Math.max(1, Math.min(10, sampleInterval));
  const checkFloatingTilt = primaryRobotBodyId < model.nbody && compiledBodyMap.some((b) => b.floating);

  for (let step = 1; step <= totalSteps; step++) {
    applyControlsAndPerturb(data.time);
    mj.mj_step(model, data);
    stepsRun++;

    const qpos = data.qpos as Float64Array;
    const qvel = data.qvel as Float64Array;
    let err: string | null = null;
    for (let i = 0; i < qpos.length; i++) {
      if (!Number.isFinite(qpos[i]) || Math.abs(qpos[i]) > 1e5) {
        err = `Numerical instability detected in qpos[${i}] at t = ${data.time.toFixed(3)} s. Try reducing timestep or joint stiffness.`;
        break;
      }
    }
    if (!err) {
      for (let i = 0; i < qvel.length; i++) {
        if (!Number.isFinite(qvel[i]) || Math.abs(qvel[i]) > 1e5) {
          err = `Numerical instability detected in qvel[${i}] at t = ${data.time.toFixed(3)} s. Try reducing timestep or increasing damping.`;
          break;
        }
      }
    }
    if (err) {
      batchDiverged = true;
      batchDiagnostic = err;
      break;
    }

    const qfrc = data.qfrc_actuator as Float64Array;
    for (const tj of trackedJoints) {
      const posCad = tj.isSlide ? qpos[tj.qposAdr] * 1000 : (qpos[tj.qposAdr] * 180) / Math.PI;
      const spd = Math.abs(qvel[tj.dofAdr] || 0);
      const trq = Math.abs(qfrc[tj.dofAdr] || 0);
      if (posCad < tj.minPos) tj.minPos = posCad;
      if (posCad > tj.maxPos) tj.maxPos = posCad;
      if (spd > tj.peakSpeed) tj.peakSpeed = spd;
      if (trq > tj.peakTorque) tj.peakTorque = trq;
    }

    const isSample = step === 1 || step === totalSteps || step % sampleInterval === 0;
    const isStabilityStep = isSample || step % checkStabilityStride === 0;

    if (hasProps && isStabilityStep) {
      const xpos = data.xpos as Float64Array;
      for (const tp of trackedProps) {
        const zMm = xpos[tp.bodyIdx * 3 + 2] * 1000;
        if (zMm > tp.maxZMm) tp.maxZMm = zMm;
      }
    }

    let comZMm = minComZMm;
    if (isStabilityStep) {
      const com = readComM();
      comZMm = com[2] * 1000;
      if (comZMm < minComZMm) minComZMm = comZMm;
      if (checkFloatingTilt) {
        const xquat = data.xquat as Float64Array;
        const tilt = Math.abs(
          tiltDegFromQuat(
            xquat[primaryRobotBodyId * 4],
            xquat[primaryRobotBodyId * 4 + 1],
            xquat[primaryRobotBodyId * 4 + 2],
            xquat[primaryRobotBodyId * 4 + 3],
          ) - initTilt,
        );
        if (tilt > maxBaseTiltDeg) maxBaseTiltDeg = tilt;
      }
    }

    // Contacts & telemetry at sample steps.
    if (isSample) {
      let stepContactSum = 0;
      if (data.ncon > 0) {
        const liveC = extractContacts(32);
        for (const c of liveC) {
          stepContactSum += c.force;
          const [ga, gb] = c.geomA <= c.geomB ? [c.geomA, c.geomB] : [c.geomB, c.geomA];
          const key = `${ga}\0${gb}`;
          const prev = contactAgg.get(key);
          if (prev) {
            prev.count += 1;
            if (c.force > prev.peak_force_n) prev.peak_force_n = c.force;
            prev.last_t = data.time;
          } else {
            contactAgg.set(key, {
              geom_a: ga,
              geom_b: gb,
              count: 1,
              peak_force_n: c.force,
              first_t: data.time,
              last_t: data.time,
            });
          }
        }
      }
      telT.push(Math.round(data.time * 10000) / 10000);
      telContactForce.push(Math.round(stepContactSum * 1000) / 1000);
      telComZ.push(Math.round(comZMm * 100) / 100);
      for (const tj of trackedJoints) {
        const posCad = tj.isSlide ? qpos[tj.qposAdr] * 1000 : (qpos[tj.qposAdr] * 180) / Math.PI;
        tj.posSeries.push(Math.round(posCad * 1000) / 1000);
        tj.torqueSeries.push(Math.round((qfrc[tj.dofAdr] || 0) * 1000) / 1000);
      }
    }

    while (nextCaptureIdx < targets.length && data.time + ts * 0.5 >= targets[nextCaptureIdx]) {
      captureFrameNow();
      nextCaptureIdx++;
    }
  }

  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const qposFinal = data.qpos as Float64Array;
  const finalJoints: Record<string, number> = {};
  const jointPeaks: SimJointPeak[] = [];
  const telJoints: SimTelemetry["joints"] = {};

  for (const tj of trackedJoints) {
    const finalCad = tj.isSlide ? qposFinal[tj.qposAdr] * 1000 : (qposFinal[tj.qposAdr] * 180) / Math.PI;
    finalJoints[tj.label] = r3(finalCad);
    jointPeaks.push({
      joint: tj.label,
      mode: tj.mode,
      peak_torque: r3(tj.peakTorque),
      peak_speed: r3(tj.peakSpeed),
      min_pos: Number.isFinite(tj.minPos) ? r3(tj.minPos) : r3(finalCad),
      max_pos: Number.isFinite(tj.maxPos) ? r3(tj.maxPos) : r3(finalCad),
      rated_effort: tj.ratedEffort,
      saturated: tj.ratedEffort > 0 && tj.peakTorque >= tj.ratedEffort * 0.98,
    });
    telJoints[tj.label] = { pos: tj.posSeries, torque: tj.torqueSeries };
  }

  const xposFinal = data.xpos as Float64Array;
  const propDisplacements: SimPropDisplacement[] = trackedProps.map((tp) => {
    const ex = xposFinal[tp.bodyIdx * 3] * 1000;
    const ey = xposFinal[tp.bodyIdx * 3 + 1] * 1000;
    const ez = xposFinal[tp.bodyIdx * 3 + 2] * 1000;
    return {
      prop: tp.name,
      start_mm: [r3(tp.startMm[0]), r3(tp.startMm[1]), r3(tp.startMm[2])],
      end_mm: [r3(ex), r3(ey), r3(ez)],
      delta_mm: [r3(ex - tp.startMm[0]), r3(ey - tp.startMm[1]), r3(ez - tp.startMm[2])],
      max_z_mm: r3(tp.maxZMm),
    };
  });

  const finalCom = readComM();
  const telemetry = downsampleTelemetry(
    {
      t: telT,
      joints: telJoints,
      total_contact_force_n: telContactForce,
      com_z_mm: telComZ,
    },
    SIM_MAX_TELEMETRY_SAMPLES,
  );

  // Restore user overrides and push settled frame to viewer.
  activePrograms = savedPrograms;
  rebuildActuatorProgramMap();
  manualCtrl = savedManual;
  perturb = savedPerturb;
  diverged = batchDiverged;
  diagnostic = batchDiagnostic;
  pushHistory();
  postCurrentFrame();
  if (wasPlaying && !batchDiverged) startLoop();

  return {
    duration: r3(data.time),
    steps: stepsRun,
    diverged: batchDiverged,
    ...(batchDiagnostic ? { diagnostic: batchDiagnostic } : {}),
    joint_peaks: jointPeaks,
    contacts: [...contactAgg.values()]
      .sort((a, b) => b.peak_force_n - a.peak_force_n)
      .slice(0, 32)
      .map((c) => ({
        ...c,
        peak_force_n: r3(c.peak_force_n),
        first_t: r3(c.first_t),
        last_t: r3(c.last_t),
      })),
    prop_displacements: propDisplacements,
    stability: {
      max_base_tilt_deg: r3(maxBaseTiltDeg),
      tipped_over: maxBaseTiltDeg > 60,
      min_com_z_mm: r3(minComZMm),
      final_com_mm: [r3(finalCom[0] * 1000), r3(finalCom[1] * 1000), r3(finalCom[2] * 1000)],
    },
    final_joints: finalJoints,
    telemetry,
    ...(capturedFrames.length ? { frames: capturedFrames } : {}),
  };
}

// ------------------------------------------------------------------ message dispatch

self.onmessage = async (ev: MessageEvent<SimWorkerRequest>) => {
  const msg = ev.data;
  try {
    switch (msg.type) {
      case "load": {
        const mod = await getMujoco();
        disposeModel();
        ensureDir(mod, SIM_DIR);
        ensureDir(mod, MESH_DIR);
        clearDirFiles(mod, MESH_DIR);
        try {
          mod.FS.unlink(`${SIM_DIR}/scene.xml`);
        } catch {
          // Not present yet
        }

        for (const [fname, bytes] of Object.entries(msg.meshFiles)) {
          mod.FS.writeFile(`${MESH_DIR}/${fname}`, bytes);
        }
        mod.FS.writeFile(`${SIM_DIR}/scene.xml`, msg.runnableXml);

        compiledJointMap = msg.jointMap;
        compiledPropMap = msg.propMap;
        compiledBodyMap = msg.bodyMap;
        activePrograms = msg.programs;

        let m: MjModel;
        try {
          m = mod.MjModel.mj_loadXML(`${SIM_DIR}/scene.xml`);
        } finally {
          // Immediately free raw STL & XML buffers from Emscripten MEMFS before allocating MjData!
          clearDirFiles(mod, MESH_DIR);
          try {
            mod.FS.unlink(`${SIM_DIR}/scene.xml`);
          } catch {
            // Ignore
          }
        }
        const d = new mod.MjData(m);
        const buf = new mod.DoubleBuffer(6);
        model = m;
        data = d;
        contactForceBuf = buf;

        const meta = buildModelMeta(mod, m);
        rebuildActuatorProgramMap();
        resetToInitialState();

        const { frame, transfer } = packFrame();
        self.postMessage({ type: "loaded", id: msg.id, meta, frame } satisfies SimWorkerResponse, transfer);
        return;
      }
      case "play":
        startLoop();
        return;
      case "pause":
        stopLoop();
        postCurrentFrame();
        return;
      case "step": {
        if (!mj || !model || !data || diverged) return;
        stopLoop();
        const n = Math.max(1, Math.min(200, Math.round(msg.count ?? 1)));
        for (let i = 0; i < n; i++) {
          applyControlsAndPerturb(data.time);
          mj.mj_step(model, data);
          const err = checkDivergence();
          if (err) {
            diverged = true;
            diagnostic = err;
            break;
          }
        }
        pushHistory();
        postCurrentFrame();
        return;
      }
      case "reset":
        stopLoop();
        manualCtrl.clear();
        perturb = null;
        resetToInitialState();
        postCurrentFrame();
        return;
      case "setSpeed":
        speed = Math.max(0.05, Math.min(4.0, Number(msg.rate) || 1.0));
        return;
      case "setPrograms":
        activePrograms = msg.programs;
        rebuildActuatorProgramMap();
        return;
      case "setCtrl": {
        if (!model || !data) return;
        const idx = msg.index;
        if (idx >= 0 && idx < model.nu && Number.isFinite(msg.value)) {
          manualCtrl.set(idx, msg.value);
          (data.ctrl as Float64Array)[idx] = msg.value;
          if (!playing) postCurrentFrame();
        }
        return;
      }
      case "setAllCtrl": {
        if (!model || !data) return;
        const ctrl = data.ctrl as Float64Array;
        for (let i = 0; i < Math.min(msg.values.length, model.nu); i++) {
          if (Number.isFinite(msg.values[i])) {
            manualCtrl.set(i, msg.values[i]);
            ctrl[i] = msg.values[i];
          }
        }
        if (!playing) postCurrentFrame();
        return;
      }
      case "clearManualCtrl":
        manualCtrl.clear();
        return;
      case "seek": {
        if (!mj || !model || !data || !history.length) return;
        stopLoop();
        const idx = Math.max(0, Math.min(history.length - 1, Math.round(msg.historyIndex)));
        const snap = history[idx];
        data.time = snap.time;
        (data.qpos as Float64Array).set(snap.qpos);
        (data.qvel as Float64Array).set(snap.qvel);
        (data.ctrl as Float64Array).set(snap.ctrl);
        (data.xfrc_applied as Float64Array).fill(0);
  xfrcDirty = false;
        mj.mj_forward(model, data);
        historyIdx = idx;
        diverged = false;
        diagnostic = undefined;
        postCurrentFrame();
        return;
      }
      case "setPerturb":
        if (!msg.perturb?.grabWorldM) grab = null;
        else if (data && (!grab || grab.bodyIndex !== msg.perturb.bodyIndex)) {
          grab = grabAt(data, msg.perturb.bodyIndex, msg.perturb.grabWorldM);
        }
        perturb = msg.perturb;
        return;
      case "setPush":
        push = msg.push;
        return;
      case "setSpin":
        spin = msg.spin;
        return;
      case "runBatch": {
        const result = runBatchSimulation(msg.duration, msg.captureTimes, msg.programs);
        self.postMessage({ type: "batchResult", id: msg.id, result } satisfies SimWorkerResponse);
        return;
      }
    }
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const isOom = /could not allocate memory|cannot enlarge memory|out of memory|\boom\b/i.test(rawMsg);
    const message = isOom
      ? `MuJoCo exceeded browser WebAssembly memory (${compiledBodyMap.length} bodies): ${rawMsg}. Switch Collision mode to Box, set Unmated parts to Fixed, or mate/group rigid sub-parts.`
      : rawMsg;
    const id = "id" in msg ? msg.id : undefined;
    self.postMessage({ type: "error", id, error: message } satisfies SimWorkerResponse);
  }
};
