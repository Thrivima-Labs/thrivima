/**
 * Real headless MuJoCo 4.1 WASM physics runner & simulation snapshot renderer
 * for `@graphicad/mcp`.
 *
 * Implements `SimRunner` from `@graphicad/ai-core`:
 * - `run()`: lazily loads `@mujoco/mujoco` once per Node process, writes the
 *   compiled MJCF and binary STLs into an isolated Emscripten MEMFS directory,
 *   steps real MuJoCo physics with programmed actuators, extracts real Newton
 *   contact forces (`mj_contactForce`), per-joint peak torques/speeds/ranges,
 *   dynamic prop displacements, stability/tip-over metrics, downsampled
 *   telemetry (<= 120 samples), and compact body-pose keyframes, then frees
 *   every WASM handle and unlinks all VFS files in `finally`.
 * - `renderView()`: renders any captured simulation frame to a PNG via
 *   `ai-core`'s headless software renderer (`viewRender.ts`), transforming
 *   every assembly part mesh and scene prop (`writeScenePropsThreeData`) by
 *   its simulated MuJoCo body pose plus a subtle floor plane.
 */
import { deflateSync } from "node:zlib";
import type { DoubleBuffer, MainModule, MjData, MjModel } from "@mujoco/mujoco";
import {
  assemblyData,
  compileAssemblyToMjcf,
  downsampleTelemetry,
  encodePng,
  evalProgram,
  IDENT,
  lookIn,
  matrixFromQuatPos,
  mjcfName,
  mulM,
  placeNormals,
  placePositions,
  readSimTab,
  renderView as renderViewBuffer,
  SIM_MAX_TELEMETRY_SAMPLES,
  solverInput,
  writeScenePropsThreeData,
  type AssemblySolve,
  type Box,
  type Document,
  type M16,
  type RegenView,
  type RenderMesh,
  type SimCompileOutput,
  type SimContactEvent,
  type SimFrame,
  type SimJointPeak,
  type SimPartMesh,
  type SimProgram,
  type SimPropDisplacement,
  type SimRunOutput,
  type SimRunner,
  type SimRunSummary,
  type SimTelemetry,
  type Tab,
  type ViewName,
} from "@graphicad/ai-core";
import {
  asmDataIn,
  expandSubassembly,
  isLinkedRef,
  type AsmReader,
  type SourceRef,
} from "@graphicad/ai-core/src/subassembly";

const MAX_SIM_STEPS = 60_000;
const MAX_EVEN_FRAMES = 24;
const DIVERGENCE_QACC_LIMIT = 1e8;
const DIVERGENCE_QVEL_LIMIT = 1e6;
const TIP_OVER_DEG = 60;
const VALID_VIEWS: readonly ViewName[] = ["iso", "front", "back", "top", "bottom", "left", "right"];

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// ------------------------------------------------------------------ lazy MuJoCo WASM loader (cached per Node process)

let mujocoPromise: Promise<MainModule> | null = null;
let vfsRunCounter = 0;

/** Lazily load and cache the `@mujoco/mujoco` WASM module once per Node process. */
export function loadMujoco(): Promise<MainModule> {
  mujocoPromise ??= (async () => {
    const mod = await import("@mujoco/mujoco");
    const factory = (mod.default ?? mod) as unknown as () => Promise<MainModule>;
    return factory();
  })();
  return mujocoPromise;
}

/** Recursively remove a file or directory from Emscripten MEMFS without throwing. */
function rmrfMemfs(mj: MainModule, path: string): void {
  try {
    const st = mj.FS.lstat(path);
    if (mj.FS.isDir(st.mode)) {
      const entries = mj.FS.readdir(path) as string[];
      for (const name of entries) {
        if (name === "." || name === "..") continue;
        rmrfMemfs(mj, `${path}/${name}`);
      }
      mj.FS.rmdir(path);
    } else {
      mj.FS.unlink(path);
    }
  } catch {
    // Already cleaned up or never created.
  }
}

/** Ensure a directory path exists in Emscripten MEMFS. */
function mkdirpMemfs(mj: MainModule, dir: string): void {
  const parts = dir.split("/").filter(Boolean);
  let cur = "";
  for (const part of parts) {
    cur += `/${part}`;
    try {
      const st = mj.FS.lstat(cur);
      if (mj.FS.isDir(st.mode)) continue;
    } catch {
      mj.FS.mkdir(cur);
    }
  }
}

function findProgramForJoint(
  programs: readonly SimProgram[],
  mateId: string,
  mateName: string,
  jointName: string,
): SimProgram | undefined {
  const mn = mateName.toLowerCase();
  const jn = jointName.toLowerCase();
  return (
    programs.find((p) => p.joint === mateId) ??
    programs.find((p) => p.joint.toLowerCase() === jn) ??
    programs.find((p) => p.joint.toLowerCase() === mn) ??
    programs.find((p) => mjcfName(p.joint, "") === jn)
  );
}

function siToUserPos(siVal: number, unit: "deg" | "mm"): number {
  return unit === "mm" ? siVal * 1000 : (siVal * 180) / Math.PI;
}

function baseTiltFromQuatDeg(qw: number, qx: number, qy: number, qz: number): number {
  const norm2 = qw * qw + qx * qx + qy * qy + qz * qz;
  const r22 = norm2 > 1e-12 ? 1 - (2 * (qx * qx + qy * qy)) / norm2 : 1;
  return (Math.acos(clamp(r22, -1, 1)) * 180) / Math.PI;
}

// ------------------------------------------------------------------ simulation runner

async function runMujocoSim(
  input: SimCompileOutput & { duration: number; programs: SimProgram[]; capture_times?: number[] },
): Promise<SimRunOutput> {
  const mj = await loadMujoco();
  const runDir = `/sim_${++vfsRunCounter}`;
  const meshesDir = `${runDir}/meshes`;

  let model: MjModel | null = null;
  let data: MjData | null = null;
  let forceBuf: DoubleBuffer | null = null;

  try {
    mkdirpMemfs(mj, meshesDir);

    // Write lean worker binary STL meshes (deduplicated 3D convex hulls, empty in Box mode) into `${runDir}/meshes/...`
    const filesToLoad = input.workerMeshFiles ?? input.meshFiles ?? {};
    for (const [filename, bytes] of Object.entries(filesToLoad)) {
      const cleanName = filename.replace(/^\/+/, "");
      const targetPath = `${meshesDir}/${cleanName}`;
      const slash = targetPath.lastIndexOf("/");
      if (slash > meshesDir.length) mkdirpMemfs(mj, targetPath.slice(0, slash));
      mj.FS.writeFile(targetPath, bytes);
    }

    // Write self-contained runnable XML (no <include> needed)
    const xmlPath = `${runDir}/runnable.xml`;
    mj.FS.writeFile(xmlPath, input.runnableXml);

    try {
      model = mj.MjModel.mj_loadXML(xmlPath);
    } finally {
      // Immediately release raw STL & XML buffers from Emscripten MEMFS before allocating MjData!
      rmrfMemfs(mj, runDir);
    }
    if (!model) {
      throw new Error("MuJoCo failed to load the compiled MJCF model.");
    }
    data = new mj.MjData(model);

    // Read timestep from model.opt (an interior member view owned by model — do NOT call .delete() on it)
    // and disable MuJoCo's silent auto-reset so numerical divergence is detected immediately with exact DOF diagnostics.
    let timestep = input.config.timestep || 0.002;
    const opt = model.opt;
    if (Number.isFinite(opt.timestep) && opt.timestep > 0) timestep = opt.timestep;
    opt.disableflags = opt.disableflags | mj.mjtDisableBit.mjDSBL_AUTORESET.value;

    // Reset to keyframe 0 (initial CAD assembly pose + dynamic props) if present.
    if (model.nkey > 0) {
      mj.mj_resetDataKeyframe(model, data, 0);
    }

    const OBJ_BODY = mj.mjtObj.mjOBJ_BODY.value;
    const OBJ_JOINT = mj.mjtObj.mjOBJ_JOINT.value;
    const OBJ_GEOM = mj.mjtObj.mjOBJ_GEOM.value;
    const OBJ_ACTUATOR = mj.mjtObj.mjOBJ_ACTUATOR.value;

    // Resolve geom names once.
    const geomNames: string[] = new Array(model.ngeom);
    for (let g = 0; g < model.ngeom; g++) {
      const name = mj.mj_id2name(model, OBJ_GEOM, g);
      geomNames[g] = name || `geom_${g}`;
    }

    // Resolve bodies to capture in frames (all compiled bodies + props).
    const trackedBodies: { bodyName: string; bodyId: number }[] = [];
    const seenBodyNames = new Set<string>();
    for (const b of input.bodyMap) {
      const id = mj.mj_name2id(model, OBJ_BODY, b.bodyName);
      if (id >= 0 && !seenBodyNames.has(b.bodyName)) {
        seenBodyNames.add(b.bodyName);
        trackedBodies.push({ bodyName: b.bodyName, bodyId: id });
      }
    }

    // Primary robot root body for stability & subtree COM.
    const primaryBodyEntry = input.bodyMap.find((b) => !b.isProp);
    let baseBodyId = primaryBodyEntry ? mj.mj_name2id(model, OBJ_BODY, primaryBodyEntry.bodyName) : -1;
    if (baseBodyId < 0 && model.nbody > 1) baseBodyId = 1;

    // Resolve joints, DOFs, actuators, and attached programs.
    const jntQposAdr = model.jnt_qposadr as Int32Array;
    const jntDofAdr = model.jnt_dofadr as Int32Array;
    const dofLabelByIdx = new Map<number, string>();

    interface TrackedJoint {
      mateName: string;
      jointName: string;
      mode: string;
      unit: "deg" | "mm";
      qposAdr: number;
      dofAdr: number;
      actId: number;
      ratedEffort: number;
      initialValueSi: number;
      program?: SimProgram;
      peakTorque: number;
      peakSpeed: number;
      minPos: number;
      maxPos: number;
    }
    const trackedJoints: TrackedJoint[] = [];
    for (const jm of input.jointMap) {
      if (jm.kind === "fixed") continue;
      const jntId = mj.mj_name2id(model, OBJ_JOINT, jm.jointName);
      if (jntId < 0) continue;
      const qposAdr = jntQposAdr[jntId];
      const dofAdr = jntDofAdr[jntId];
      let actId = -1;
      if (jm.actuatorName) {
        actId = mj.mj_name2id(model, OBJ_ACTUATOR, jm.actuatorName);
      } else if (jm.actuatorIndex >= 0 && jm.actuatorIndex < model.nu) {
        actId = jm.actuatorIndex;
      }
      const prog = findProgramForJoint(input.programs ?? [], jm.mateId, jm.mateName, jm.jointName);
      const mode = jm.actuatorMode ?? prog?.mode ?? "passive";
      dofLabelByIdx.set(dofAdr, `joint "${jm.mateName}"`);
      trackedJoints.push({
        mateName: jm.mateName,
        jointName: jm.jointName,
        mode,
        unit: jm.unit,
        qposAdr,
        dofAdr,
        actId,
        ratedEffort: jm.effort,
        initialValueSi: jm.initialValueSi,
        program: prog,
        peakTorque: 0,
        peakSpeed: 0,
        minPos: Infinity,
        maxPos: -Infinity,
      });
    }

    // Map freejoint DOFs to body names for divergence diagnostics.
    for (let j = 0; j < model.njnt; j++) {
      const adr = jntDofAdr[j];
      if (!dofLabelByIdx.has(adr)) {
        const jName = mj.mj_id2name(model, OBJ_JOINT, j) || `joint_${j}`;
        dofLabelByIdx.set(adr, `joint "${jName}"`);
      }
    }

    // Initialize actuator controls at t = 0 before mj_forward.
    const ctrlInit = data.ctrl as Float64Array;
    for (const tj of trackedJoints) {
      if (tj.actId < 0 || tj.actId >= model.nu) continue;
      if (tj.program) {
        const u = evalProgram(tj.program, 0);
        ctrlInit[tj.actId] = Number.isFinite(u) ? u : 0;
      } else if (model.nkey === 0) {
        ctrlInit[tj.actId] = tj.mode === "position" ? tj.initialValueSi : 0;
      }
    }

    mj.mj_forward(model, data);

    // Resolve dynamic props & record starting positions (mm).
    interface TrackedProp {
      name: string;
      bodyId: number;
      startMm: [number, number, number];
      endMm: [number, number, number];
      maxZMm: number;
    }
    const trackedProps: TrackedProp[] = [];
    const xpos0 = data.xpos as Float64Array;
    for (const pm of input.propMap) {
      if (!pm.dynamic) continue;
      const bodyId = mj.mj_name2id(model, OBJ_BODY, pm.bodyName);
      const startMm: [number, number, number] =
        bodyId >= 0
          ? [xpos0[bodyId * 3] * 1000, xpos0[bodyId * 3 + 1] * 1000, xpos0[bodyId * 3 + 2] * 1000]
          : [...pm.start_mm];
      trackedProps.push({
        name: pm.name,
        bodyId,
        startMm,
        endMm: [...startMm],
        maxZMm: startMm[2],
      });
    }

    // Initialize per-joint position ranges from initial state.
    const qpos0 = data.qpos as Float64Array;
    for (const tj of trackedJoints) {
      const posUser = siToUserPos(qpos0[tj.qposAdr] ?? 0, tj.unit);
      if (Number.isFinite(posUser)) {
        tj.minPos = posUser;
        tj.maxPos = posUser;
      }
    }

    const duration = Math.max(timestep, input.duration);
    const totalSteps = Math.max(1, Math.min(MAX_SIM_STEPS, Math.round(duration / timestep)));
    const targetSamples = Math.min(200, Math.max(100, Math.round(duration / 0.01)));
    const sampleEvery = Math.max(1, Math.floor(totalSteps / targetSamples));

    // Build sorted, deduplicated frame capture schedule (up to 24 evenly spaced + explicit capture_times).
    const rawTargets: number[] = [0, duration];
    const evenCount = Math.min(MAX_EVEN_FRAMES, totalSteps + 1);
    for (let i = 1; i < evenCount - 1; i++) {
      rawTargets.push((i / (evenCount - 1)) * duration);
    }
    if (input.capture_times?.length) {
      for (const ct of input.capture_times) {
        if (Number.isFinite(ct) && ct >= 0 && ct <= duration) rawTargets.push(ct);
      }
    }
    rawTargets.sort((a, b) => a - b);
    const captureEps = timestep * 0.5;
    const captureTargets: number[] = [];
    for (const ct of rawTargets) {
      if (!captureTargets.length || ct - captureTargets[captureTargets.length - 1] > captureEps) {
        captureTargets.push(ct);
      }
    }

    const captureFrame = (t: number): SimFrame => {
      const xp = data!.xpos as Float64Array;
      const xq = data!.xquat as Float64Array;
      const bodies: SimFrame["bodies"] = {};
      for (const tb of trackedBodies) {
        const b3 = tb.bodyId * 3;
        const b4 = tb.bodyId * 4;
        bodies[tb.bodyName] = [
          r6(xp[b3]),
          r6(xp[b3 + 1]),
          r6(xp[b3 + 2]),
          r6(xq[b4]),
          r6(xq[b4 + 1]),
          r6(xq[b4 + 2]),
          r6(xq[b4 + 3]),
        ];
      }
      return { t: r4(t), bodies };
    };

    const rawTelemetry: SimTelemetry = {
      t: [],
      joints: Object.fromEntries(trackedJoints.map((tj) => [tj.mateName, { pos: [] as number[], torque: [] as number[] }])),
      total_contact_force_n: [],
      com_z_mm: [],
    };
    const contactMap = new Map<string, SimContactEvent>();
    const frames: SimFrame[] = [captureFrame(0)];
    let nextCaptureIdx = 1;

    let maxBaseTiltDeg = 0;
    let minComZMm = Infinity;
    let finalComMm: [number, number, number] = [0, 0, 0];

    forceBuf = new mj.DoubleBuffer(6);

    const recordSample = (tNow: number, includeContacts: boolean) => {
      // Contacts (real Newton normal forces via mj_contactForce)
      let totalContactForce = 0;
      if (includeContacts && data!.ncon > 0) {
        const contacts = data!.contact;
        try {
          const count = Math.min(data!.ncon, contacts.size());
          const pairForce = new Map<string, { geomA: string; geomB: string; force: number }>();
          for (let ci = 0; ci < count; ci++) {
            const c = contacts.get(ci);
            if (!c) continue;
            let g1 = -1;
            let g2 = -1;
            try {
              g1 = c.geom1;
              g2 = c.geom2;
            } finally {
              c.delete();
            }
            mj.mj_contactForce(model!, data!, ci, forceBuf!);
            const fv = forceBuf!.GetView() as Float64Array;
            const normalN = Math.abs(fv[0] ?? 0);
            if (!Number.isFinite(normalN)) continue;
            totalContactForce += normalN;
            const n1 = geomNames[g1] ?? `geom_${g1}`;
            const n2 = geomNames[g2] ?? `geom_${g2}`;
            const [geomA, geomB] = n1 <= n2 ? [n1, n2] : [n2, n1];
            const key = `${geomA}\u0000${geomB}`;
            const cur = pairForce.get(key);
            if (cur) cur.force += normalN;
            else pairForce.set(key, { geomA, geomB, force: normalN });
          }
          for (const [key, pf] of pairForce) {
            const rec = contactMap.get(key);
            if (rec) {
              rec.count += 1;
              if (pf.force > rec.peak_force_n) rec.peak_force_n = pf.force;
              rec.last_t = tNow;
            } else {
              contactMap.set(key, {
                geom_a: pf.geomA,
                geom_b: pf.geomB,
                count: 1,
                peak_force_n: pf.force,
                first_t: tNow,
                last_t: tNow,
              });
            }
          }
        } finally {
          contacts.delete();
        }
      }

      // Stability (base tilt & subtree COM)
      let comZMm = 0;
      if (baseBodyId >= 0) {
        const xq = data!.xquat as Float64Array;
        const b4 = baseBodyId * 4;
        const tilt = baseTiltFromQuatDeg(xq[b4], xq[b4 + 1], xq[b4 + 2], xq[b4 + 3]);
        if (Number.isFinite(tilt) && tilt > maxBaseTiltDeg) maxBaseTiltDeg = tilt;

        const sc = data!.subtree_com as Float64Array;
        const b3 = baseBodyId * 3;
        const cx = sc[b3] * 1000;
        const cy = sc[b3 + 1] * 1000;
        const cz = sc[b3 + 2] * 1000;
        if (Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(cz)) {
          comZMm = cz;
          if (cz < minComZMm) minComZMm = cz;
          finalComMm = [cx, cy, cz];
        }
      }

      // Dynamic prop positions
      const xp = data!.xpos as Float64Array;
      for (const tp of trackedProps) {
        if (tp.bodyId < 0) continue;
        const b3 = tp.bodyId * 3;
        const px = xp[b3] * 1000;
        const py = xp[b3 + 1] * 1000;
        const pz = xp[b3 + 2] * 1000;
        if (Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz)) {
          tp.endMm = [px, py, pz];
          if (pz > tp.maxZMm) tp.maxZMm = pz;
        }
      }

      // Telemetry row
      const qp = data!.qpos as Float64Array;
      const qfa = data!.qfrc_actuator as Float64Array;
      rawTelemetry.t.push(r4(tNow));
      for (const tj of trackedJoints) {
        const jt = rawTelemetry.joints[tj.mateName];
        jt.pos.push(r3(siToUserPos(qp[tj.qposAdr] ?? 0, tj.unit)));
        jt.torque.push(r4(qfa[tj.dofAdr] ?? 0));
      }
      rawTelemetry.total_contact_force_n.push(r3(totalContactForce));
      rawTelemetry.com_z_mm.push(r3(comZMm));
    };

    // Sample initial state at t = 0 (without counting initial penetration contacts before stepping).
    recordSample(0, false);

    let stepsDone = 0;
    let diverged = false;
    let diagnostic: string | undefined;

    for (let step = 1; step <= totalSteps; step++) {
      // Evaluate programmed joint actuators at current data.time before stepping.
      const ctrl = data.ctrl as Float64Array;
      const tBefore = data.time;
      for (const tj of trackedJoints) {
        if (tj.actId < 0 || tj.actId >= model.nu || !tj.program) continue;
        const u = evalProgram(tj.program, tBefore);
        ctrl[tj.actId] = Number.isFinite(u) ? u : 0;
      }

      mj.mj_step(model, data);
      stepsDone = step;
      const tNow = data.time;

      // Divergence check on qpos, qvel, qacc.
      const qp = data.qpos as Float64Array;
      const qv = data.qvel as Float64Array;
      const qa = data.qacc as Float64Array;
      let badReason: string | null = null;
      for (let i = 0; i < model.nq; i++) {
        if (!Number.isFinite(qp[i])) {
          badReason = `non-finite qpos[${i}]`;
          break;
        }
      }
      if (!badReason) {
        for (let i = 0; i < model.nv; i++) {
          const v = qv[i];
          const a = qa[i];
          if (!Number.isFinite(v) || Math.abs(v) > DIVERGENCE_QVEL_LIMIT) {
            const who = dofLabelByIdx.get(i) ?? `DOF ${i}`;
            badReason = `${who} reached invalid velocity (${v})`;
            break;
          }
          if (!Number.isFinite(a) || Math.abs(a) > DIVERGENCE_QACC_LIMIT) {
            const who = dofLabelByIdx.get(i) ?? `DOF ${i}`;
            badReason = `${who} reached extreme acceleration (${a.toExponential(2)})`;
            break;
          }
        }
      }

      if (badReason) {
        diverged = true;
        diagnostic =
          `Simulation diverged at t = ${r4(tNow)} s (step ${step}): ${badReason}. ` +
          `Likely CAD/physics causes: interpenetrating initial geometry, too-large timestep (${timestep} s), ` +
          `or overly stiff actuator kp/low damping. Try: check initial clearances with check_interference, ` +
          `reduce timestep (e.g. 0.001 s) or increase joint_damping via configure_sim, or lower actuator kp.`;
        break;
      }

      // Per-step joint peak tracking.
      const qfa = data.qfrc_actuator as Float64Array;
      for (const tj of trackedJoints) {
        const torque = Math.abs(qfa[tj.dofAdr] ?? 0);
        const speed = Math.abs(qv[tj.dofAdr] ?? 0);
        const posUser = siToUserPos(qp[tj.qposAdr] ?? 0, tj.unit);
        if (torque > tj.peakTorque) tj.peakTorque = torque;
        if (speed > tj.peakSpeed) tj.peakSpeed = speed;
        if (posUser < tj.minPos) tj.minPos = posUser;
        if (posUser > tj.maxPos) tj.maxPos = posUser;
      }

      // Periodic sampling (contacts, stability, props, telemetry) + always on final step.
      if (step % sampleEvery === 0 || step === totalSteps) {
        recordSample(tNow, true);
      }

      // Compact body-pose keyframe capture.
      if (nextCaptureIdx < captureTargets.length && tNow + captureEps >= captureTargets[nextCaptureIdx]) {
        frames.push(captureFrame(tNow));
        while (nextCaptureIdx < captureTargets.length && tNow + captureEps >= captureTargets[nextCaptureIdx]) {
          nextCaptureIdx++;
        }
      }
    }

    // Always capture the final settled frame if not already recorded at the final timestamp.
    if (!diverged && (frames.length === 0 || Math.abs(data.time - frames[frames.length - 1].t) > captureEps)) {
      frames.push(captureFrame(data.time));
    }

    // Build final_joints (user units: deg / mm) and joint_peaks.
    const qpFinal = data.qpos as Float64Array;
    const finalJoints: Record<string, number> = {};
    const jointPeaks: SimJointPeak[] = trackedJoints.map((tj) => {
      const finalPos = siToUserPos(qpFinal[tj.qposAdr] ?? 0, tj.unit);
      if (Number.isFinite(finalPos)) {
        finalJoints[tj.mateName] = r4(finalPos);
      }
      const minP = Number.isFinite(tj.minPos) ? tj.minPos : 0;
      const maxP = Number.isFinite(tj.maxPos) ? tj.maxPos : 0;
      return {
        joint: tj.mateName,
        mode: tj.mode,
        peak_torque: r4(tj.peakTorque),
        peak_speed: r4(tj.peakSpeed),
        min_pos: r3(minP),
        max_pos: r3(maxP),
        rated_effort: r4(tj.ratedEffort),
        saturated: tj.ratedEffort > 0 && tj.peakTorque >= tj.ratedEffort * 0.99,
      };
    });

    const contacts: SimContactEvent[] = [...contactMap.values()]
      .map((c) => ({
        geom_a: c.geom_a,
        geom_b: c.geom_b,
        count: c.count,
        peak_force_n: r3(c.peak_force_n),
        first_t: r4(c.first_t),
        last_t: r4(c.last_t),
      }))
      .sort((a, b) => b.peak_force_n - a.peak_force_n || a.first_t - b.first_t);

    const propDisplacements: SimPropDisplacement[] = trackedProps.map((tp) => ({
      prop: tp.name,
      start_mm: [r3(tp.startMm[0]), r3(tp.startMm[1]), r3(tp.startMm[2])],
      end_mm: [r3(tp.endMm[0]), r3(tp.endMm[1]), r3(tp.endMm[2])],
      delta_mm: [
        r3(tp.endMm[0] - tp.startMm[0]),
        r3(tp.endMm[1] - tp.startMm[1]),
        r3(tp.endMm[2] - tp.startMm[2]),
      ],
      max_z_mm: r3(tp.maxZMm),
    }));

    const stability = {
      max_base_tilt_deg: r3(maxBaseTiltDeg),
      tipped_over: maxBaseTiltDeg > TIP_OVER_DEG,
      min_com_z_mm: r3(Number.isFinite(minComZMm) ? minComZMm : 0),
      final_com_mm: [r3(finalComMm[0]), r3(finalComMm[1]), r3(finalComMm[2])] as [number, number, number],
    };

    return {
      duration: r4(data.time),
      steps: stepsDone,
      diverged,
      ...(diagnostic ? { diagnostic } : {}),
      joint_peaks: jointPeaks,
      contacts,
      prop_displacements: propDisplacements,
      stability,
      final_joints: finalJoints,
      telemetry: downsampleTelemetry(rawTelemetry, SIM_MAX_TELEMETRY_SAMPLES),
      frames,
    };
  } finally {
    if (forceBuf) {
      try { forceBuf.delete(); } catch { /* ignore */ }
    }
    if (data) {
      try { data.delete(); } catch { /* ignore */ }
    }
    if (model) {
      try { model.delete(); } catch { /* ignore */ }
    }
    rmrfMemfs(mj, runDir);
  }
}

// ------------------------------------------------------------------ headless simulation view renderer

/** Build a shaded 12-triangle box mesh from an axis-aligned mm bounding box (fallback when a mock server provides bbox only). */
function boxMeshFromBbox(box: Box): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } {
  const [x0, y0, z0] = box.min;
  const [x1, y1, z1] = box.max;
  const faces: { n: [number, number, number]; v: [number, number, number][] }[] = [
    { n: [1, 0, 0], v: [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]] },
    { n: [-1, 0, 0], v: [[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]] },
    { n: [0, 1, 0], v: [[x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]] },
    { n: [0, -1, 0], v: [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]] },
    { n: [0, 0, 1], v: [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]] },
    { n: [0, 0, -1], v: [[x0, y1, z0], [x1, y1, z0], [x1, y0, z0], [x0, y0, z0]] },
  ];
  const positions = new Float32Array(24 * 3);
  const normals = new Float32Array(24 * 3);
  const indices = new Uint32Array(12 * 3);
  let vi = 0;
  let ii = 0;
  for (const f of faces) {
    const base = vi;
    for (const p of f.v) {
      positions[vi * 3] = p[0];
      positions[vi * 3 + 1] = p[1];
      positions[vi * 3 + 2] = p[2];
      normals[vi * 3] = f.n[0];
      normals[vi * 3 + 1] = f.n[1];
      normals[vi * 3 + 2] = f.n[2];
      vi++;
    }
    indices[ii++] = base; indices[ii++] = base + 1; indices[ii++] = base + 2;
    indices[ii++] = base; indices[ii++] = base + 2; indices[ii++] = base + 3;
  }
  return { positions, normals, indices };
}

/** Build a subtle flat floor quad at z = 0 spanning [x0..x1] × [y0..y1] in mm. */
function floorMesh(x0: number, y0: number, x1: number, y1: number): RenderMesh {
  const positions = new Float32Array([
    x0, y0, 0,
    x1, y0, 0,
    x1, y1, 0,
    x0, y1, 0,
  ]);
  const normals = new Float32Array([
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
  ]);
  const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);
  return {
    positions,
    normals,
    indices,
    appearance: { rgb: [0.86, 0.88, 0.91], roughness: 0.92, metalness: 0.0 },
  };
}

function pickClosestFrame(run: SimRunSummary, time?: number): SimFrame | null {
  const frames = run.frames ?? [];
  if (!frames.length) return null;
  if (typeof time !== "number" || !Number.isFinite(time)) return frames[frames.length - 1];
  let best = frames[0];
  let bestDiff = Math.abs(best.t - time);
  for (let i = 1; i < frames.length; i++) {
    const d = Math.abs(frames[i].t - time);
    if (d < bestDiff) {
      best = frames[i];
      bestDiff = d;
    }
  }
  return best;
}

export interface SimKernelDeps {
  regenTab?: (tab: string, configuration?: string | null) => Promise<RegenView | null>;
  solveAssembly?: (asm: unknown) => AssemblySolve;
  linkedDoc?: (document: string, version: string | null) => Promise<Document | null>;
}

async function renderSimSnapshot(
  deps: SimKernelDeps | undefined,
  input: { doc: Document; simTab: Tab; run: SimRunSummary; time?: number; view?: string },
): Promise<{ pngBase64: string; width: number; height: number } | null> {
  const { doc, simTab, run, time, view } = input;
  const simData = readSimTab(simTab);
  const frame = pickClosestFrame(run, time);

  const meshes: RenderMesh[] = [];
  const regenCache = new Map<string, Promise<RegenView | null>>();
  const getRegen = (tabId: string, config?: string | null): Promise<RegenView | null> => {
    if (!deps?.regenTab) return Promise.resolve(null);
    const key = `${tabId}\u0001${config ?? ""}`;
    let p = regenCache.get(key);
    if (!p) {
      p = deps.regenTab(tabId, config ?? null).catch(() => null);
      regenCache.set(key, p);
    }
    return p;
  };

  // 1. Assembly parts transformed by their simulated MuJoCo body poses.
  const asmTab = simData.config.assembly_tab ? doc.tabs[simData.config.assembly_tab] : undefined;
  if (asmTab && asmTab.kind.type === "assembly") {
    const collections = ("collections" in asmTab.kind ? (asmTab.kind.collections ?? {}) : {}) as Record<string, Record<string, unknown>>;
    const asmData = assemblyData(collections);
    const look = lookIn(doc as never);

    let solve: AssemblySolve | null = null;
    if (deps?.solveAssembly && Object.keys(asmData.instances).length > 0) {
      try {
        solve = deps.solveAssembly(solverInput(asmData));
      } catch {
        solve = null;
      }
    }

    // Build lightweight box-only partMeshes map so compileAssemblyToMjcf gives the exact bodyMap
    // (bodyName, instanceIds, localTransforms, initialFrame) without re-serializing STLs.
    const boxPartMeshes = new Map<string, SimPartMesh>();
    const partBodies = new Map<string, { positions: ArrayLike<number>; indices: ArrayLike<number>; normals?: ArrayLike<number> | null; bbox?: Box }>();

    const readAsm: AsmReader = async (ref) => {
      if (!isLinkedRef(ref)) return asmDataIn(doc as never, ref.tab);
      const other = deps?.linkedDoc ? await deps.linkedDoc(ref.document, ref.version ?? null).catch(() => null) : null;
      return other ? asmDataIn(other as never, ref.tab) : null;
    };

    for (const inst of Object.values(asmData.instances)) {
      if (inst.suppressed || inst.hidden) continue;
      if (inst.kind === "part") {
        const regen = await getRegen(inst.source.tab, inst.source.configuration ?? null);
        const body = regen?.bodies.find((b) => b.id === inst.source.part);
        if (body) {
          partBodies.set(inst.id, {
            positions: body.mesh?.positions ?? new Float32Array(0),
            indices: body.mesh?.indices ?? new Uint32Array(0),
            normals: body.mesh?.normals ?? null,
            bbox: body.bbox,
          });
        }
        boxPartMeshes.set(inst.id, { positions: [], box: body?.bbox ?? null, name: inst.name });
      } else {
        boxPartMeshes.set(inst.id, { positions: [], box: null, name: inst.name });
      }
    }

    const compiled = compileAssemblyToMjcf(asmData, boxPartMeshes, simData.config, simData.props, simData.programs, {
      robotName: asmTab.name,
      solve,
      drives: collections.drives as never,
    });

    for (const entry of compiled.bodyMap) {
      if (entry.isProp) continue;
      const pose = frame?.bodies[entry.bodyName];
      const bodyWorldMm: M16 = pose
        ? matrixFromQuatPos([pose[3], pose[4], pose[5], pose[6]], [pose[0] * 1000, pose[1] * 1000, pose[2] * 1000])
        : entry.initialFrame;

      for (const instId of entry.instanceIds) {
        const inst = asmData.instances[instId];
        if (!inst || inst.suppressed || inst.hidden) continue;
        const instWorldMm = mulM(bodyWorldMm, entry.localTransforms[instId] ?? IDENT);

        if (inst.kind === "assembly") {
          const exp = await expandSubassembly(inst.source as SourceRef, readAsm);
          if (!exp.ok) continue;
          for (const leaf of exp.leaves) {
            if (isLinkedRef(leaf.source)) continue;
            const regen = await getRegen(leaf.source.tab, leaf.source.configuration ?? null);
            const body = regen?.bodies.find((b) => b.id === leaf.source.part);
            if (!body) continue;
            const leafWorldMm = mulM(instWorldMm, leaf.transform);
            const appearance = look(leaf.source);
            if (body.mesh && body.mesh.indices.length >= 3) {
              meshes.push({
                positions: placePositions(body.mesh.positions, leafWorldMm),
                indices: body.mesh.indices,
                normals: placeNormals(body.mesh.normals, leafWorldMm),
                appearance,
              });
            } else if (body.bbox) {
              const box = boxMeshFromBbox(body.bbox);
              meshes.push({
                positions: placePositions(box.positions, leafWorldMm),
                indices: box.indices,
                normals: placeNormals(box.normals, leafWorldMm),
                appearance,
              });
            }
          }
          continue;
        }

        const pb = partBodies.get(inst.id);
        const appearance = look(inst.source);
        if (pb && pb.indices.length >= 3 && pb.positions.length >= 9) {
          meshes.push({
            positions: placePositions(pb.positions, instWorldMm),
            indices: pb.indices,
            normals: placeNormals(pb.normals, instWorldMm),
            appearance,
          });
        } else if (pb?.bbox) {
          const box = boxMeshFromBbox(pb.bbox);
          meshes.push({
            positions: placePositions(box.positions, instWorldMm),
            indices: box.indices,
            normals: placeNormals(box.normals, instWorldMm),
            appearance,
          });
        }
      }
    }
  }

  // 2. Scene props (transformed by simulated body pose if present in frame, else static transformMm).
  const propRenderList = writeScenePropsThreeData(simData.props);
  for (const pr of propRenderList) {
    const pose = frame?.bodies[pr.bodyName];
    const propWorldMm: M16 = pose
      ? matrixFromQuatPos([pose[3], pose[4], pose[5], pose[6]], [pose[0] * 1000, pose[1] * 1000, pose[2] * 1000])
      : pr.transformMm;
    const appearance = {
      rgb: [pr.rgba[0], pr.rgba[1], pr.rgba[2]] as [number, number, number],
      roughness: 0.65,
      metalness: 0.05,
      ...(pr.rgba[3] < 1 ? { opacity: pr.rgba[3] } : {}),
    };
    for (const g of pr.geoms) {
      meshes.push({
        positions: placePositions(g.positions, propWorldMm),
        indices: g.indices,
        normals: placeNormals(g.normals, propWorldMm),
        appearance,
      });
    }
  }

  if (!meshes.length) return null;

  // Frame the camera strictly around robot links + props (exclude floor from camera fit).
  const foregroundIndices = Array.from({ length: meshes.length }, (_, i) => i);

  // 3. Subtle floor plane at z = 0 when enabled.
  if (simData.config.floor) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const m of meshes) {
      const p = m.positions;
      for (let i = 0; i + 2 < p.length; i += 3) {
        const x = p[i];
        const y = p[i + 1];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    if (Number.isFinite(minX)) {
      const span = Math.max(maxX - minX, maxY - minY, 200);
      const pad = Math.max(150, span * 0.45);
      meshes.push(floorMesh(minX - pad, minY - pad, maxX + pad, maxY + pad));
    }
  }

  const viewName: ViewName = VALID_VIEWS.includes(view as ViewName) ? (view as ViewName) : "iso";
  const pic = renderViewBuffer(meshes, {
    width: 800,
    height: 600,
    view: viewName,
    quality: "standard",
    frame: { meshes: foregroundIndices },
    ...(simData.config.floor ? { ground: 0 } : {}),
  });
  const png = encodePng(pic.rgba, pic.width, pic.height, (raw) => new Uint8Array(deflateSync(raw, { level: 6 })));

  return {
    pngBase64: Buffer.from(png).toString("base64"),
    width: pic.width,
    height: pic.height,
  };
}

/** Create a `SimRunner` backed by real `@mujoco/mujoco` 4.1 WASM and headless `viewRender` PNG snapshots. */
export function createSimKernel(deps?: SimKernelDeps): SimRunner {
  return {
    run: runMujocoSim,
    renderView: (input) => renderSimSnapshot(deps, input),
  };
}
