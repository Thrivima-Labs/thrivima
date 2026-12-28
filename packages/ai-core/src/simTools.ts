/**
 * AI & MCP tools for physics simulation (`sim` tabs):
 *   1. create_sim             — create a Simulation tab bound to an Assembly
 *   2. configure_sim          — update gravity, timestep, floor, floating_base, damping, duration…
 *   3. add_sim_prop           — add/update a box, cylinder, sphere, ramp, or table prop
 *   4. remove_sim_prop        — remove a prop by id or name
 *   5. set_sim_program        — set a joint actuator program (constant, keyframes, sine)
 *   6. run_physics_sim        — compile MJCF, run via `host.simRunner`, save summary, cad_hash & link_feedback
 *   7. read_sim_results       — list or inspect saved simulation runs, staleness & link_feedback
 *   8. apply_sim_pose         — drive & commit the linked Assembly to a run's final joint pose
 *   9. export_mjcf            — compile & inspect `robot.xml`, `scene.xml`, mesh stats & checks
 *  10. capture_sim_view       — render a PNG snapshot of a simulation run at a timestamp
 *  11. get_sim_cad_links      — inspect the bidirectional Component <-> Assembly <-> Simulation graph
 *  12. sim_tune_cad_variable  — single-call closed-loop CAD edit -> re-sim -> Before/After delta (& optional revert)
 *  13. sync_sim_load_to_fea   — transfer MuJoCo peak contact/joint reaction load to Component FEA setup
 *  14. build_play_scene       — the optional "Try it" scene, only when the user asks to play with the model
 */
import { assemblyData, type AssemblyData, type Dof, type Mate } from "./assembly";
import { driveJoints, jointMates, type AsmToolContext } from "./assemblyTools";
import type { ChangeInfo, ToolDef } from "./engine";
import { VARIABLE_NAME } from "./expr";
import { describeFeaItem, FEA_COLLECTION, feaSetupOf, type FeaEntry } from "./fea";
import type { Drive } from "./library/drivetrain/kinematics";
import { findMaterial, MATERIALS } from "./materials";
import { didYouMean, show, type JsonSchema } from "./schema";
import {
  buildLinkFeedback,
  collectSimFeedbackForDoc,
  compileAssemblyToMjcf,
  computeSimCadHash,
  DEFAULT_SIM_CONFIG,
  defaultProgramUnit,
  downsampleTelemetry,
  mjcfName,
  normalizeSimConfig,
  normalizeSimScene,
  readSimTab,
  SIM_COLLECTIONS,
  SIM_MAX_TELEMETRY_SAMPLES,
  SIM_SCENE_THEMES,
  type SimActuatorMode,
  type SimCable,
  type SimCableAnchor,
  type SimCamera,
  type SimCollisionMode,
  type SimCompileOutput,
  type SimConfig,
  type SimDriveKind,
  type SimKeyAction,
  type SimKeyBinding,
  type SimLinkFeedback,
  type SimMobileDriveConfig,
  type SimPartMesh,
  type SimProgram,
  type SimProgramKeyframe,
  type SimProgramSine,
  type SimProgramUnit,
  type SimProp,
  type SimPropShape,
  type SimRunOutput,
  type SimRunSummary,
  type SimSensor,
  type SimSensorKind,
  type SimUnmatedMode,
} from "./sim";
import {
  normalizeTerrainConfig,
  presetMetaOf,
  TERRAIN_PRESETS,
  type SimTerrainPreset,
} from "./simTerrain";
import { encodeU8Base64 } from "./simTerrain";
import { compileAssemblyToUsd, extractSimReadyRefs } from "./usdExport";
import { generateRlBundle } from "./rlExport";
import { freeJoint, guessForward, guessSpinJoint, pushReport, sceneryFor, type ModelExtent } from "./simScene";
import type { Document, Op, RegenView, Tab } from "./types";

// ------------------------------------------------------------------ host runner contract

export type { SimRunOutput } from "./sim";

export interface SimSessionObs {
  session_id: string;
  time: number;
  steps_taken: number;
  diverged: boolean;
  diagnostic?: string;
  qpos: number[];
  qvel: number[];
  ctrl: number[];
  sensors: Record<string, number[]>;
  body_poses: Record<string, [number, number, number, number, number, number, number]>;
  contact_count: number;
  contacts: { geom_a: string; geom_b: string; force_n: number }[];
}

export interface SimSessionRandomize {
  mass_scale?: [number, number];
  friction_scale?: [number, number];
  gravity_jitter?: number;
  qpos_noise?: number;
  seed?: number;
}

export interface SimRunner {
  run(
    input: SimCompileOutput & { duration: number; programs: SimProgram[]; capture_times?: number[] },
  ): Promise<SimRunOutput>;
  renderView?(input: {
    doc: Document;
    simTab: Tab;
    run: SimRunSummary;
    time?: number;
    view?: string;
  }): Promise<{ pngBase64: string; width: number; height: number } | null>;
  startSession?(input: SimCompileOutput): Promise<{
    session_id: string;
    actuators: { index: number; name: string; ctrlrange: [number, number] | null }[];
    sensors: string[];
    obs: SimSessionObs;
  }>;
  stepSession?(input: {
    session_id: string;
    ctrl?: number[];
    actions?: Record<string, number>;
    steps?: number;
  }): Promise<SimSessionObs>;
  resetSession?(input: {
    session_id: string;
    randomize?: SimSessionRandomize;
  }): Promise<SimSessionObs>;
  closeSession?(session_id: string): Promise<{ ok: true }>;
}

export interface SimToolContext extends AsmToolContext {
  host: AsmToolContext["host"] & {
    apply(op: Op, change: ChangeInfo): Promise<{ ok: true } | { ok: false; error: string }>;
    regenTab(tab: string, configuration?: string | null): Promise<RegenView | null>;
    simRunner?: SimRunner;
  };
  findTab(doc: Document, key: unknown, type?: string | string[]): { tab?: Tab; error?: string };
}

export const SIM_TOOL_NAMES = [
  "create_sim",
  "configure_sim",
  "configure_mobile_drive",
  "set_sim_keybindings",
  "set_sim_terrain",
  "add_sim_camera",
  "add_sim_sensor",
  "remove_sim_sensor",
  "add_sim_cable",
  "remove_sim_cable",
  "add_sim_prop",
  "remove_sim_prop",
  "create_factory_cell",
  "set_sim_program",
  "run_physics_sim",
  "sim_session_start",
  "sim_step",
  "sim_reset",
  "read_sim_results",
  "apply_sim_pose",
  "export_mjcf",
  "export_usd",
  "export_rl_bundle",
  "capture_sim_view",
  "get_sim_cad_links",
  "sim_tune_cad_variable",
  "sync_sim_load_to_fea",
  "build_play_scene",
] as const;

// ------------------------------------------------------------------ schema & local helpers

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const str = (description: string): JsonSchema => ({ type: "string", minLength: 1, description });
const num = (description: string): JsonSchema => ({ type: "number", description });
const vec3 = (description: string): JsonSchema => ({ type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description });
const SIM_TAB: JsonSchema = str("Simulation tab id or name (default the only Simulation tab)");
const entry = (tab: string, collection: string, id: string, value: unknown): Op => ({ op: "set_entry", tab, collection, id, value });
const batch = (ops: Op[]): Op => (ops.length === 1 ? ops[0] : { op: "batch", ops });
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;

const PROP_SHAPES: readonly SimPropShape[] = ["box", "cylinder", "sphere", "ramp", "table", "conveyor", "bin", "pallet", "wall"];
const ACTUATOR_MODES: readonly SimActuatorMode[] = ["position", "velocity", "torque"];
const PROGRAM_UNITS: readonly SimProgramUnit[] = ["deg", "mm", "rad", "m", "deg/s", "mm/s", "rad/s", "m/s", "nm", "n"];
const COLLISION_MODES: readonly SimCollisionMode[] = ["auto", "mesh", "box"];
const UNMATED_MODES: readonly SimUnmatedMode[] = ["auto", "fixed", "free"];
const VIEWS = ["iso", "front", "back", "top", "bottom", "left", "right"] as const;
const PRIMARY_DOF: Record<string, Dof> = { revolute: "rz", slider: "tz", cylindrical: "tz", pin_slot: "rz" };

function collectionsOf(t: Tab): Record<string, Record<string, unknown>> {
  return ("collections" in t.kind ? (t.kind.collections ?? {}) : {}) as Record<string, Record<string, unknown>>;
}

function orderedTabs(doc: Document): Tab[] {
  return Object.values(doc.tabs).sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : a.id.localeCompare(b.id)));
}

function nextName(label: string, taken: readonly string[]): string {
  const re = new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} (\\d+)$`);
  let n = 0;
  for (const t of taken) {
    const m = re.exec(t);
    if (m) n = Math.max(n, Number(m[1]));
  }
  return `${label} ${n + 1}`;
}

function hasLiveDrive(asmTab: Tab): boolean {
  const drives = collectionsOf(asmTab).drives ?? {};
  return Object.values(drives).some((d) => d && typeof d === "object" && !(d as { suppressed?: boolean }).suppressed);
}

function resolveJointMate(d: AssemblyData, key: string): { mate?: Mate; error?: string } {
  const joints = jointMates(d);
  const k = key.trim();
  const byId = joints.find((m) => m.id === k);
  if (byId) return { mate: byId };
  const kl = k.toLowerCase();
  const byName = joints.find((m) => m.name.toLowerCase() === kl);
  if (byName) return { mate: byName };
  const km = mjcfName(k, "joint");
  const byMjcf = joints.find((m) => mjcfName(m.name, "joint") === km);
  if (byMjcf) return { mate: byMjcf };
  const hint = didYouMean(k, joints.map((m) => m.name));
  return {
    error: `No joint ${show(key)} in the assembly${hint ? `; did you mean ${show(hint)}?` : ""}. Available joints: ${joints.map((m) => `${m.name} (${m.kind})`).join(", ") || "none"}.`,
  };
}

/** Gather part meshes, solver pose, and drives for an assembly tab. */
async function gatherSimInputs(
  ctx: SimToolContext,
  asmTab: Tab,
  asmData: AssemblyData,
): Promise<{
  partMeshes: Map<string, SimPartMesh>;
  solve: import("./assembly").AssemblySolve | null;
  drives: Record<string, Drive> | undefined;
}> {
  const doc = ctx.host.doc();
  const bomProps: Record<string, Record<string, unknown>> = {};
  for (const t of Object.values(doc.tabs)) {
    if (t.kind.type === "bom") Object.assign(bomProps, collectionsOf(t).properties ?? {});
  }

  const partMeshes = new Map<string, SimPartMesh>();
  for (const inst of Object.values(asmData.instances)) {
    if (inst.suppressed) continue;
    const { body } = await ctx.partBody(inst);
    if (body?.kind === "surface" && !(body.mesh?.positions.length) && !body.bbox) continue;
    const key = `${inst.source.tab}:${inst.source.part}`;
    const srcTab = doc.tabs[inst.source.tab];
    const studioMeta = srcTab?.kind.type === "part_studio"
      ? ((srcTab.kind.collections?.parts?.[inst.source.part] ?? {}) as { material?: string; density?: number; color?: [number, number, number]; mass?: number })
      : {};
    const bomMeta = bomProps[key] ?? {};
    const material = studioMeta.material || (typeof bomMeta.material === "string" ? bomMeta.material : "");
    const resolvedMat = material ? (MATERIALS[material] != null ? material : findMaterial(material)) : null;
    const density = studioMeta.density
      ?? (typeof bomMeta.density === "number" ? bomMeta.density : undefined)
      ?? (resolvedMat ? MATERIALS[resolvedMat] ?? null : null);
    const massKg = typeof studioMeta.mass === "number" && studioMeta.mass > 0
      ? studioMeta.mass
      : typeof bomMeta.mass === "number" && bomMeta.mass > 0
        ? bomMeta.mass
        : null;
    partMeshes.set(inst.id, {
      positions: body?.mesh?.positions ?? [],
      indices: body?.mesh?.indices ?? null,
      color: body?.color ?? studioMeta.color ?? null,
      density,
      mass_kg: massKg,
      box: body?.bbox ?? null,
      name: inst.name,
      ...(material ? { material } : {}),
    });
  }

  const solveRes = ctx.host.assembly ? ctx.solve(asmData) : { error: "no solver" };
  const solve = "error" in solveRes ? null : solveRes;
  const drives = collectionsOf(asmTab).drives as Record<string, Drive> | undefined;
  return { partMeshes, solve, drives };
}

/** Gather meshes, boxes, materials, densities, and drives for an assembly tab and compile it to MJCF. */
async function compileAssemblyForSim(
  ctx: SimToolContext,
  asmTab: Tab,
  asmData: AssemblyData,
  config: SimConfig,
  props: readonly SimProp[],
  programs: readonly SimProgram[],
): Promise<SimCompileOutput> {
  const { partMeshes, solve, drives } = await gatherSimInputs(ctx, asmTab, asmData);
  return compileAssemblyToMjcf(asmData, partMeshes, config, props, programs, {
    robotName: asmTab.name,
    solve,
    drives,
  });
}

// ------------------------------------------------------------------ tools

export function simTools(ctx: SimToolContext): ToolDef[] {
  const { host } = ctx;

  function findSimTab(key: unknown): { tab?: Tab; error?: string } {
    return ctx.findTab(host.doc(), key, "sim");
  }

  async function linkedAssembly(simTab: Tab): Promise<{ asmTab?: Tab; asmData?: AssemblyData; config: SimConfig; error?: string }> {
    const data = readSimTab(simTab);
    if (!data.config.assembly_tab) {
      return { config: data.config, error: `${simTab.name} is not linked to an Assembly tab; set one with configure_sim.` };
    }
    const res = await ctx.liveAsm(data.config.assembly_tab);
    if (!res.tab || !res.data) {
      return { config: data.config, error: `Linked assembly ${show(data.config.assembly_tab)}: ${res.error}` };
    }
    return { asmTab: res.tab, asmData: res.data, config: data.config };
  }

  function pickRun(simTab: Tab, runId: unknown): { run?: SimRunSummary; error?: string } {
    const { runs } = readSimTab(simTab);
    if (!runs.length) return { error: `${simTab.name} has no saved simulation runs yet; call run_physics_sim first.` };
    if (typeof runId === "string" && runId.trim()) {
      const k = runId.trim();
      const hit = runs.find((r) => r.id === k);
      if (!hit) return { error: `No simulation run ${show(k)} in ${simTab.name}. Saved runs: ${runs.map((r) => r.id).join(", ")}.` };
      return { run: hit };
    }
    return { run: runs[0] };
  }

  interface ExecutedSimRun {
    runSummary: SimRunSummary;
    compiled: SimCompileOutput;
    asmTab: Tab;
    asmData: AssemblyData;
    saved: boolean;
    readOnlyReason: string | null;
  }

  async function executeSimRun(
    simTabId: string,
    opts: { duration?: number; captureTimes?: unknown; persist?: boolean } = {},
  ): Promise<{ ok: true; data: ExecutedSimRun } | { ok: false; error: string }> {
    if (!host.simRunner) {
      return { ok: false, error: "Physics simulation runner (MuJoCo) is not available in this environment." };
    }
    const tab = host.doc().tabs[simTabId];
    if (!tab || tab.kind.type !== "sim") {
      return { ok: false, error: `Simulation tab ${show(simTabId)} no longer exists.` };
    }
    const simData = readSimTab(tab);
    const linked = await linkedAssembly(tab);
    if (!linked.asmTab || !linked.asmData) return { ok: false, error: linked.error! };

    const duration = typeof opts.duration === "number" && Number.isFinite(opts.duration) ? opts.duration : simData.config.duration;
    const compiled = await compileAssemblyForSim(ctx, linked.asmTab, linked.asmData, simData.config, simData.props, simData.programs);
    if (!compiled.bodyMap.some((b) => !b.isProp)) {
      return { ok: false, error: `${linked.asmTab.name} has no solid instances to simulate.` };
    }

    const captureTimes = Array.isArray(opts.captureTimes)
      ? (opts.captureTimes as number[]).filter((t) => Number.isFinite(t) && t >= 0 && t <= duration)
      : undefined;

    let out: SimRunOutput;
    try {
      out = await host.simRunner.run({
        ...compiled,
        duration,
        programs: simData.programs,
        ...(captureTimes?.length ? { capture_times: captureTimes } : {}),
      });
    } catch (e) {
      return { ok: false, error: `Physics simulation failed: ${e instanceof Error ? e.message : String(e)}` };
    }

    const freshDoc = host.doc();
    const cadHash = computeSimCadHash(freshDoc, tab.id);
    const linkFeedback = buildLinkFeedback(compiled, out, freshDoc, linked.asmData);
    const prevLatestTs = simData.runs[0]?.timestamp ?? 0;
    const rawTs = out.timestamp ?? Date.now();
    const timestamp = rawTs <= prevLatestTs ? prevLatestTs + 1 : rawTs;

    const runSummary: SimRunSummary = {
      id: out.id || host.newId("run"),
      timestamp,
      duration: out.duration,
      steps: out.steps,
      diverged: Boolean(out.diverged),
      ...(out.diagnostic ? { diagnostic: out.diagnostic } : {}),
      joint_peaks: out.joint_peaks ?? [],
      contacts: out.contacts ?? [],
      prop_displacements: out.prop_displacements ?? [],
      stability: out.stability ?? { max_base_tilt_deg: 0, tipped_over: false, min_com_z_mm: 0, final_com_mm: [0, 0, 0] },
      final_joints: out.final_joints ?? {},
      telemetry: downsampleTelemetry(
        out.telemetry ?? { t: [], joints: {}, total_contact_force_n: [], com_z_mm: [] },
        SIM_MAX_TELEMETRY_SAMPLES,
      ),
      ...(out.frames?.length ? { frames: out.frames } : {}),
      cad_hash: cadHash,
      link_feedback: linkFeedback,
    };

    const ro = host.readOnlyReason?.() ?? null;
    let saved = false;
    if (opts.persist !== false && !ro) {
      const applied = await host.apply(
        entry(tab.id, SIM_COLLECTIONS.runs, runSummary.id, runSummary),
        { kind: "other", label: `Simulated ${linked.asmTab.name} (${r3(runSummary.duration)} s)` },
      );
      saved = applied.ok;
    }

    return {
      ok: true,
      data: {
        runSummary,
        compiled,
        asmTab: linked.asmTab,
        asmData: linked.asmData,
        saved,
        readOnlyReason: ro,
      },
    };
  }

  const CONFIG_PROPS: Record<string, JsonSchema> = {
    gravity: vec3("Gravity vector [gx, gy, gz] in m/s² (default [0, 0, -9.81])"),
    floating_base: { type: "boolean", description: "Give the root link a 6-DOF freejoint (auto-true for assemblies with a mobile drive)" },
    timestep: { type: "number", minimum: 0.0005, maximum: 0.02, description: "Physics timestep in seconds (default 0.002)" },
    iterations: { type: "integer", minimum: 1, maximum: 500, description: "Constraint solver iterations per step (default 50)" },
    floor: { type: "boolean", description: "Include a ground floor plane at z = 0 (default true)" },
    floor_friction: vec3("Floor friction [sliding, torsional, rolling] (default [1.0, 0.005, 0.0001])"),
    joint_damping: { type: "number", minimum: 0, description: "Default joint damping (default 0.2)" },
    joint_armature: { type: "number", minimum: 0, description: "Default joint armature / rotor inertia (default 0.01)" },
    collision_mode: { type: "string", enum: [...COLLISION_MODES], description: 'Collision geometry: "auto" (default), "mesh", or "box"' },
    unmated_mode: { type: "string", enum: [...UNMATED_MODES], description: 'Disconnected unmated parts: "auto" (free up to 24 roots, fixed above), "fixed", or "free"' },
    duration: { type: "number", minimum: 0.05, maximum: 300, description: "Default simulation duration in seconds (default 4.0)" },
  };

  const tools: ToolDef[] = [
    // 1. create_sim
    {
      name: "create_sim",
      description:
        "Create a Physics Simulation (MuJoCo) tab linked to an Assembly tab (auto-selects the sole assembly when omitted). Configures gravity, floor, floating_base (auto-enabled if the assembly has a mobile drive), timestep, damping, and duration. One undoable change.",
      parameters: obj({
        assembly: str("Assembly tab id or name (default the only Assembly tab)"),
        name: str('Simulation tab name (default "Simulation 1", …)'),
        ...CONFIG_PROPS,
      }),
      mutates: true,
      async run(args) {
        const doc = host.doc();
        const { tab: asm, error } = ctx.findTab(doc, args.assembly, "assembly");
        if (!asm) return { ok: false, error: `assembly: ${error}` };
        const tabs = orderedTabs(doc);
        const name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : nextName("Simulation", tabs.map((t) => t.name));
        if (tabs.some((t) => t.name.toLowerCase() === name.toLowerCase())) {
          return { ok: false, error: `There is already a tab named ${show(name)}; pick another name or configure that tab.` };
        }
        const mobileDrive = hasLiveDrive(asm);
        const config = normalizeSimConfig({
          assembly_tab: asm.id,
          ...(Array.isArray(args.gravity) ? { gravity: args.gravity as [number, number, number] } : {}),
          ...(typeof args.timestep === "number" ? { timestep: args.timestep } : {}),
          ...(typeof args.iterations === "number" ? { iterations: args.iterations } : {}),
          floating_base: typeof args.floating_base === "boolean" ? args.floating_base : mobileDrive,
          ...(typeof args.floor === "boolean" ? { floor: args.floor } : {}),
          ...(Array.isArray(args.floor_friction) ? { floor_friction: args.floor_friction as [number, number, number] } : {}),
          ...(typeof args.joint_damping === "number" ? { joint_damping: args.joint_damping } : {}),
          ...(typeof args.joint_armature === "number" ? { joint_armature: args.joint_armature } : {}),
          ...(typeof args.collision_mode === "string" ? { collision_mode: args.collision_mode as SimCollisionMode } : {}),
          ...(typeof args.unmated_mode === "string" ? { unmated_mode: args.unmated_mode as SimUnmatedMode } : {}),
          ...(typeof args.duration === "number" ? { duration: args.duration } : {}),
        });
        const id = host.newId("sim");
        const order = host.orderKeyBetween(tabs.at(-1)?.order ?? null, null);
        const tab: Tab = {
          id,
          name,
          order,
          kind: {
            type: "sim",
            collections: { [SIM_COLLECTIONS.config]: { main: config } },
          },
        };
        const asmData = assemblyData(collectionsOf(asm));
        const joints = jointMates(asmData).map((m) => ({
          id: m.id,
          name: m.name,
          kind: m.kind,
          unit: defaultProgramUnit(m.kind, "position"),
        }));
        return ctx.commit({ op: "create_tab", tab }, `Created simulation ${name} for ${asm.name}`, {
          tab: { id, name, type: "sim" },
          assembly: { id: asm.id, name: asm.name },
          config,
          joints,
          ...(mobileDrive ? { mobile_drive_detected: true } : {}),
        });
      },
    },

    // 2. configure_sim
    {
      name: "configure_sim",
      description: "Update simulation configuration (gravity, timestep, iterations, floating_base, floor, floor_friction, joint_damping, joint_armature, collision_mode, duration, or linked assembly) on a Simulation tab.",
      parameters: obj({
        tab: SIM_TAB,
        assembly: str("Rebind to another Assembly tab id or name"),
        ...CONFIG_PROPS,
      }),
      mutates: true,
      async run(args) {
        const { tab, error } = findSimTab(args.tab);
        if (!tab) return { ok: false, error: error! };
        const current = readSimTab(tab).config;
        let assemblyTabId = current.assembly_tab;
        if (typeof args.assembly === "string") {
          const found = ctx.findTab(host.doc(), args.assembly, "assembly");
          if (!found.tab) return { ok: false, error: `assembly: ${found.error}` };
          assemblyTabId = found.tab.id;
        }
        const patch: Partial<SimConfig> = {
          assembly_tab: assemblyTabId,
          ...(Array.isArray(args.gravity) ? { gravity: args.gravity as [number, number, number] } : {}),
          ...(typeof args.timestep === "number" ? { timestep: args.timestep } : {}),
          ...(typeof args.iterations === "number" ? { iterations: args.iterations } : {}),
          ...(typeof args.floating_base === "boolean" ? { floating_base: args.floating_base } : {}),
          ...(typeof args.floor === "boolean" ? { floor: args.floor } : {}),
          ...(Array.isArray(args.floor_friction) ? { floor_friction: args.floor_friction as [number, number, number] } : {}),
          ...(typeof args.joint_damping === "number" ? { joint_damping: args.joint_damping } : {}),
          ...(typeof args.joint_armature === "number" ? { joint_armature: args.joint_armature } : {}),
          ...(typeof args.collision_mode === "string" ? { collision_mode: args.collision_mode as SimCollisionMode } : {}),
          ...(typeof args.unmated_mode === "string" ? { unmated_mode: args.unmated_mode as SimUnmatedMode } : {}),
          ...(typeof args.duration === "number" ? { duration: args.duration } : {}),
        };
        const next = normalizeSimConfig(patch, current);
        return ctx.commit(
          entry(tab.id, SIM_COLLECTIONS.config, "main", next),
          `Updated configuration of ${tab.name}`,
          { tab: { id: tab.id, name: tab.name }, config: next },
        );
      },
    },

    // 3. add_sim_prop
    {
      name: "add_sim_prop",
      description:
        "Add or update a prop in the simulation scene (box, cylinder, sphere, ramp, or table). Dimensions `size` and world position `pos` are in mm (Z-up): for box/cylinder/sphere `pos` is the center; for ramp/table `pos` is the base center so feet/entry rest at `pos[2]`. Set `dynamic: true` so the prop falls, slides, and can be pushed or grasped.",
      parameters: obj({
        tab: SIM_TAB,
        name: str('Prop name, e.g. "Payload Cube", "Workbench", "Ramp 1" (replaces an existing prop with the same name)'),
        shape: { type: "string", enum: [...PROP_SHAPES], description: "Prop shape: box, cylinder, sphere, ramp, table, conveyor, bin, pallet, or wall" },
        size: vec3("Full dimensions in mm: [lx, ly, lz] for box/ramp/table/conveyor/bin/pallet/wall; [diameter, diameter, height] for cylinder; [diameter, diameter, diameter] for sphere"),
        pos: vec3("World position [x, y, z] in mm (Z-up)"),
        rot_deg: vec3("Euler XYZ rotation in degrees (default [0, 0, 0])"),
        dynamic: { type: "boolean", description: "True adds a freejoint so the prop moves under gravity and contact (default false)" },
        mass_kg: { type: "number", exclusiveMinimum: 0, description: "Mass in kg for dynamic props (default 0.25)" },
        friction: vec3("MuJoCo friction [sliding, torsional, rolling] (default [0.9, 0.005, 0.0001])"),
        color: str('Hex colour string, e.g. "#e07a5f"'),
        belt_speed: num("For shape 'conveyor': belt velocity in m/s along local +X (default 0.35)"),
      }, ["shape", "size", "pos"]),
      mutates: true,
      async run(args) {
        const { tab, error } = findSimTab(args.tab);
        if (!tab) return { ok: false, error: error! };
        const size = args.size as [number, number, number];
        if (!size.every((v) => Number.isFinite(v) && v > 0)) {
          return { ok: false, error: `size: all three dimensions must be positive numbers in mm; got ${show(size)}` };
        }
        const pos = args.pos as [number, number, number];
        if (!pos.every((v) => Number.isFinite(v))) {
          return { ok: false, error: `pos: coordinates must be finite numbers in mm; got ${show(pos)}` };
        }
        const shape = args.shape as SimPropShape;
        const { props } = readSimTab(tab);
        const shapeLabel = shape[0].toUpperCase() + shape.slice(1);
        const rawName = typeof args.name === "string" && args.name.trim() ? args.name.trim() : nextName(shapeLabel, props.map((p) => p.name));
        const existing = props.find((p) => p.name.toLowerCase() === rawName.toLowerCase());
        const id = existing?.id ?? host.newId("prop");
        const dynamic = typeof args.dynamic === "boolean" ? args.dynamic : false;
        const prop: SimProp = {
          id,
          name: existing?.name ?? rawName,
          shape,
          size: [size[0], size[1], size[2]],
          pos: [pos[0], pos[1], pos[2]],
          ...(Array.isArray(args.rot_deg) ? { rot_deg: args.rot_deg as [number, number, number] } : {}),
          dynamic,
          ...(typeof args.mass_kg === "number" ? { mass_kg: args.mass_kg } : dynamic ? { mass_kg: 0.25 } : {}),
          ...(Array.isArray(args.friction) ? { friction: args.friction as [number, number, number] } : {}),
          ...(typeof args.color === "string" && args.color.trim() ? { color: args.color.trim() } : {}),
          ...(typeof args.belt_speed === "number" && Number.isFinite(args.belt_speed) ? { belt_speed: args.belt_speed } : {}),
        };
        return ctx.commit(
          entry(tab.id, SIM_COLLECTIONS.props, id, prop),
          `${existing ? "Updated" : "Added"} ${dynamic ? "dynamic" : "static"} ${shape} prop ${prop.name}`,
          { prop },
        );
      },
    },

    // 4. remove_sim_prop
    {
      name: "remove_sim_prop",
      description: "Remove a prop from a Simulation tab by its id or name.",
      parameters: obj({
        tab: SIM_TAB,
        prop: str("Prop id or name"),
      }, ["prop"]),
      mutates: true,
      async run(args) {
        const { tab, error } = findSimTab(args.tab);
        if (!tab) return { ok: false, error: error! };
        const { props } = readSimTab(tab);
        const map = Object.fromEntries(props.map((p) => [p.id, p]));
        const { item: found, error: e2 } = ctx.byIdOrName(map, args.prop, "prop");
        if (!found) return { ok: false, error: e2! };
        return ctx.commit(
          entry(tab.id, SIM_COLLECTIONS.props, found.id, null),
          `Removed prop ${found.name} from ${tab.name}`,
          { removed: { id: found.id, name: found.name } },
        );
      },
    },

    // 5. set_sim_program
    {
      name: "set_sim_program",
      description:
        "Create or update a joint actuator program on a Simulation tab. Validates that the joint exists in the linked assembly. Accepts user-friendly units by default: degrees for revolute position, mm for prismatic position, rad/s for rotary velocity, m/s for linear velocity, N·m / N for torque (override with `unit`). Supply `constant`, `keyframes` ([{t, value}]), or `sine` ({amp, freq_hz, offset?, phase_deg?}).",
      parameters: obj({
        tab: SIM_TAB,
        joint: str("Joint (mate) id or name in the linked assembly"),
        name: str("Program display name (default the joint's name)"),
        mode: { type: "string", enum: [...ACTUATOR_MODES], description: 'Actuator control mode: "position" (default), "velocity", or "torque"' },
        unit: { type: "string", enum: [...PROGRAM_UNITS], description: "Explicit unit for target values (default inferred from joint kind & mode)" },
        constant: num("Constant target setpoint"),
        keyframes: {
          type: "array",
          minItems: 1,
          items: obj({
            t: { type: "number", minimum: 0, description: "Time in seconds" },
            value: num("Target value at time t"),
          }, ["t", "value"]),
          description: "Piecewise-linear trajectory keyframes sorted by time t (holds endpoints outside range)",
        },
        sine: obj({
          amp: num("Sine amplitude"),
          freq_hz: { type: "number", exclusiveMinimum: 0, description: "Frequency in Hz" },
          offset: num("DC offset (default 0)"),
          phase_deg: num("Phase shift in degrees (default 0)"),
        }, ["amp", "freq_hz"]),
        kp: { type: "number", exclusiveMinimum: 0, description: "Position proportional gain" },
        kv: { type: "number", minimum: 0, description: "Velocity / derivative damping gain" },
        force_limit: { type: "number", exclusiveMinimum: 0, description: "Maximum actuator force/torque (N or N·m)" },
      }, ["joint"]),
      mutates: true,
      async run(args) {
        const { tab, error } = findSimTab(args.tab);
        if (!tab) return { ok: false, error: error! };
        const linked = await linkedAssembly(tab);
        if (!linked.asmData) return { ok: false, error: linked.error! };
        const { mate, error: je } = resolveJointMate(linked.asmData, String(args.joint));
        if (!mate) return { ok: false, error: je! };

        const { programs } = readSimTab(tab);
        const existing = programs.find(
          (p) => p.joint === mate.id || p.joint.toLowerCase() === mate.name.toLowerCase() || mjcfName(p.joint, "joint") === mjcfName(mate.name, "joint"),
        );
        const mode: SimActuatorMode = (args.mode as SimActuatorMode | undefined) ?? existing?.mode ?? "position";
        const unit: SimProgramUnit = (args.unit as SimProgramUnit | undefined) ?? defaultProgramUnit(mate.kind, mode);

        const hasConstant = typeof args.constant === "number" && Number.isFinite(args.constant);
        const hasKeyframes = Array.isArray(args.keyframes) && args.keyframes.length > 0;
        const hasSine = args.sine != null && typeof args.sine === "object";
        if (!hasConstant && !hasKeyframes && !hasSine && !existing) {
          return { ok: false, error: "Give constant, keyframes, or sine to define the joint trajectory." };
        }

        let keyframes: SimProgramKeyframe[] | undefined;
        if (hasKeyframes) {
          keyframes = (args.keyframes as SimProgramKeyframe[])
            .map((k) => ({ t: Number(k.t), value: Number(k.value) }))
            .sort((a, b) => a.t - b.t);
          if (keyframes.some((k) => !Number.isFinite(k.t) || k.t < 0 || !Number.isFinite(k.value))) {
            return { ok: false, error: "keyframes: each entry must have finite t >= 0 and finite value." };
          }
        }
        let sine: SimProgramSine | undefined;
        if (hasSine) {
          const s = args.sine as SimProgramSine;
          if (!Number.isFinite(s.amp) || !Number.isFinite(s.freq_hz) || s.freq_hz <= 0) {
            return { ok: false, error: "sine: amp must be finite and freq_hz must be > 0." };
          }
          sine = {
            amp: s.amp,
            freq_hz: s.freq_hz,
            ...(typeof s.offset === "number" && Number.isFinite(s.offset) ? { offset: s.offset } : {}),
            ...(typeof s.phase_deg === "number" && Number.isFinite(s.phase_deg) ? { phase_deg: s.phase_deg } : {}),
          };
        }

        const id = existing?.id ?? host.newId("prog");
        const name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : (existing?.name ?? mate.name);
        const keepOldWave = !hasConstant && !hasKeyframes && !hasSine && existing;
        const program: SimProgram = {
          id,
          name,
          joint: mate.id,
          mode,
          unit,
          ...(typeof args.kp === "number" ? { kp: args.kp } : existing?.kp != null ? { kp: existing.kp } : {}),
          ...(typeof args.kv === "number" ? { kv: args.kv } : existing?.kv != null ? { kv: existing.kv } : {}),
          ...(typeof args.force_limit === "number" ? { force_limit: args.force_limit } : existing?.force_limit != null ? { force_limit: existing.force_limit } : {}),
          ...(hasConstant ? { constant: args.constant as number } : keepOldWave && existing.constant != null ? { constant: existing.constant } : {}),
          ...(keyframes ? { keyframes } : keepOldWave && existing.keyframes ? { keyframes: existing.keyframes } : {}),
          ...(sine ? { sine } : keepOldWave && existing.sine ? { sine: existing.sine } : {}),
        };
        return ctx.commit(
          entry(tab.id, SIM_COLLECTIONS.programs, id, program),
          `${existing ? "Updated" : "Set"} ${mode} program for ${mate.name} (${unit})`,
          {
            program,
            joint: { id: mate.id, name: mate.name, kind: mate.kind, unit },
          },
        );
      },
    },

    // 6. run_physics_sim
    {
      name: "run_physics_sim",
      description:
        "Compile the linked assembly and scene props to MuJoCo MJCF, execute physics simulation via the host's MuJoCo runner, save the run summary, cad_hash, link_feedback & downsampled telemetry into the Simulation tab, and return joint peaks, contacts, prop displacements, stability/tip-over, per-link feedback, and divergence diagnostics.",
      parameters: obj({
        tab: SIM_TAB,
        duration: { type: "number", minimum: 0.05, maximum: 300, description: "Simulation duration in seconds (default the tab's configured duration)" },
        capture_times: {
          type: "array",
          items: { type: "number", minimum: 0 },
          description: "Optional timestamps (seconds) at which to capture body-pose keyframes for capture_sim_view",
        },
      }),
      mutates: true,
      async run(args) {
        if (!host.simRunner) {
          return { ok: false, error: "Physics simulation runner (MuJoCo) is not available in this environment." };
        }
        const { tab, error } = findSimTab(args.tab);
        if (!tab) return { ok: false, error: error! };

        const executed = await executeSimRun(tab.id, {
          duration: typeof args.duration === "number" ? args.duration : undefined,
          captureTimes: args.capture_times,
          persist: true,
        });
        if (!executed.ok) return { ok: false, error: executed.error };
        const { runSummary, compiled, asmTab, saved, readOnlyReason: ro } = executed.data;

        const saturated = runSummary.joint_peaks.filter((j) => j.saturated).map((j) => j.joint);
        const statusHeadline = runSummary.diverged
          ? `DIVERGED (${runSummary.diagnostic || "numerical instability"})`
          : runSummary.stability.tipped_over
            ? `TIPPED OVER (max tilt ${r3(runSummary.stability.max_base_tilt_deg)}°)`
            : `stable, ${runSummary.contacts.length} contact pair${runSummary.contacts.length === 1 ? "" : "s"}`;

        return {
          ok: true,
          summary: `Simulated ${asmTab.name} for ${r3(runSummary.duration)} s (${runSummary.steps} steps) — ${statusHeadline}`,
          run_id: runSummary.id,
          saved,
          ...(ro ? { note: `Read-only (${ro}): run summary was not persisted.` } : {}),
          cad_hash: runSummary.cad_hash,
          duration: runSummary.duration,
          steps: runSummary.steps,
          diverged: runSummary.diverged,
          ...(runSummary.diagnostic ? { diagnostic: runSummary.diagnostic } : {}),
          joint_peaks: runSummary.joint_peaks,
          ...(saturated.length ? { saturated_joints: saturated } : {}),
          contacts: runSummary.contacts,
          prop_displacements: runSummary.prop_displacements,
          stability: runSummary.stability,
          final_joints: runSummary.final_joints,
          link_feedback: runSummary.link_feedback,
          frames_captured: runSummary.frames?.length ?? 0,
          ...(compiled.warnings.length ? { warnings: compiled.warnings } : {}),
        };
      },
    },

    // 7. read_sim_results
    {
      name: "read_sim_results",
      description: "List saved simulation runs on a Simulation tab or inspect a specific run's joint peaks, contacts, prop displacements, stability, final joints, staleness against current CAD, per-link CAD feedback, and optional time-series telemetry. Read-only.",
      parameters: obj({
        tab: SIM_TAB,
        run_id: str("Run id to inspect (default the latest run)"),
        list: { type: "boolean", description: "Return a summary list of all saved runs instead of one run's details" },
        include_telemetry: { type: "boolean", description: "Include downsampled time-series telemetry arrays (default false)" },
      }),
      async run(args) {
        const { tab, error } = findSimTab(args.tab);
        if (!tab) return { ok: false, error: error! };
        const simData = readSimTab(tab);
        const currentHash = computeSimCadHash(host.doc(), tab.id);
        if (args.list === true) {
          return {
            ok: true,
            tab: { id: tab.id, name: tab.name },
            cad_hash: currentHash,
            config: simData.config,
            props: simData.props.map((p) => ({ id: p.id, name: p.name, shape: p.shape, dynamic: p.dynamic, pos: p.pos, size: p.size })),
            programs: simData.programs.map((p) => ({ id: p.id, name: p.name, joint: p.joint, mode: p.mode, unit: p.unit })),
            runs: simData.runs.map((r) => ({
              id: r.id,
              timestamp: r.timestamp,
              duration: r.duration,
              steps: r.steps,
              diverged: r.diverged,
              tipped_over: r.stability?.tipped_over ?? false,
              contacts: r.contacts?.length ?? 0,
              joints: r.joint_peaks?.length ?? 0,
              frames: r.frames?.length ?? 0,
              cad_hash: r.cad_hash ?? null,
              stale: r.cad_hash != null && r.cad_hash !== currentHash,
            })),
          };
        }
        const { run, error: e2 } = pickRun(tab, args.run_id);
        if (!run) return { ok: false, error: e2! };
        const stale = run.cad_hash != null && run.cad_hash !== currentHash;
        return {
          ok: true,
          tab: { id: tab.id, name: tab.name },
          run_id: run.id,
          timestamp: run.timestamp,
          cad_hash: run.cad_hash ?? null,
          current_cad_hash: currentHash,
          stale,
          duration: run.duration,
          steps: run.steps,
          diverged: run.diverged,
          ...(run.diagnostic ? { diagnostic: run.diagnostic } : {}),
          joint_peaks: run.joint_peaks,
          contacts: run.contacts,
          prop_displacements: run.prop_displacements,
          stability: run.stability,
          final_joints: run.final_joints,
          link_feedback: run.link_feedback ?? {},
          frames_captured: run.frames?.length ?? 0,
          ...(args.include_telemetry === true ? { telemetry: run.telemetry } : { telemetry_samples: run.telemetry?.t?.length ?? 0 }),
        };
      },
    },

    // 8. apply_sim_pose
    {
      name: "apply_sim_pose",
      description:
        "Drive and commit the linked Assembly tab's joints to the settled final joint values from a saved simulation run as one undoable change, turning a physics result back into the CAD assembly pose.",
      parameters: obj({
        tab: SIM_TAB,
        run_id: str("Saved simulation run id (default the latest run)"),
        joints: {
          type: "array",
          items: { type: "string", minLength: 1 },
          minItems: 1,
          description: "Optional subset of joint names/ids to apply (default all joints in final_joints)",
        },
        clamp_to_limits: { type: "boolean", description: "Clamp tiny physics overshoot to each mate's CAD limits before solving (default true)" },
      }),
      mutates: true,
      async run(args) {
        const { tab, error } = findSimTab(args.tab);
        if (!tab) return { ok: false, error: error! };
        const { run, error: e2 } = pickRun(tab, args.run_id);
        if (!run) return { ok: false, error: e2! };
        const linked = await linkedAssembly(tab);
        if (!linked.asmTab || !linked.asmData) return { ok: false, error: linked.error! };

        const finalJoints = run.final_joints ?? {};
        const entries = Object.entries(finalJoints);
        if (!entries.length) {
          return { ok: false, error: `Run ${run.id} recorded no final_joints to apply.` };
        }

        const filterSet = Array.isArray(args.joints)
          ? new Set((args.joints as string[]).map((s) => s.trim().toLowerCase()))
          : null;
        const clampLimits = args.clamp_to_limits !== false;

        const targets: Record<string, number> = {};
        const clamped: { joint: string; from: number; to: number }[] = [];
        const unmatched: string[] = [];

        for (const [key, rawVal] of entries) {
          if (typeof rawVal !== "number" || !Number.isFinite(rawVal)) continue;
          const resolved = resolveJointMate(linked.asmData, key);
          if (!resolved.mate) {
            unmatched.push(key);
            continue;
          }
          const mate = resolved.mate;
          if (filterSet && !filterSet.has(mate.id.toLowerCase()) && !filterSet.has(mate.name.toLowerCase()) && !filterSet.has(key.toLowerCase())) {
            continue;
          }
          let v = rawVal;
          if (clampLimits) {
            const lim = mate.limits?.find((l) => l.dof === PRIMARY_DOF[mate.kind]);
            if (lim) {
              if (lim.min != null && v < lim.min) {
                clamped.push({ joint: mate.name, from: r6(v), to: lim.min });
                v = lim.min;
              } else if (lim.max != null && v > lim.max) {
                clamped.push({ joint: mate.name, from: r6(v), to: lim.max });
                v = lim.max;
              }
            }
          }
          targets[mate.id] = v;
        }

        if (!Object.keys(targets).length) {
          return {
            ok: false,
            error: `None of the run's final_joints (${Object.keys(finalJoints).join(", ")}) matched joints in ${linked.asmTab.name}.`,
          };
        }

        const outcome = driveJoints(ctx, linked.asmData, targets);
        if (outcome.error) {
          return { ok: false, error: `Could not apply simulated pose to ${linked.asmTab.name}: ${outcome.error}` };
        }
        const moved = ctx.movedOps(linked.asmTab.id, linked.asmData, outcome.result!);
        const appliedJoints = Object.fromEntries(
          Object.entries(targets).map(([id, target]) => [
            linked.asmData!.mates[id]?.name ?? id,
            { target: r6(target), solved: r6(outcome.after[id] ?? target) },
          ]),
        );
        const worstError = Math.max(0, ...Object.entries(targets).map(([id, v]) => Math.abs((outcome.after[id] ?? v) - v)));
        const extra = {
          assembly: { id: linked.asmTab.id, name: linked.asmTab.name },
          run_id: run.id,
          applied_joints: appliedJoints,
          moved: moved.names,
          worst_error: r6(worstError),
          ...(clamped.length ? { clamped } : {}),
          ...(unmatched.length ? { unmatched } : {}),
        };
        if (!moved.ops.length) {
          return { ok: true, summary: `${linked.asmTab.name} is already at the simulated pose`, ...extra };
        }
        return ctx.commit(batch(moved.ops), `Applied simulated pose (${run.id}) to ${linked.asmTab.name}`, extra);
      },
    },

    // 9. export_mjcf
    {
      name: "export_mjcf",
      description:
        "Compile a Simulation tab (or directly an Assembly tab) to MuJoCo MJCF and return `robot.xml`, `scene.xml`, binary STL mesh stats, body/joint/prop maps, and validation checks. Read-only.",
      parameters: obj({
        tab: SIM_TAB,
        assembly: str("Optional Assembly tab id or name to compile directly without a Simulation tab"),
        include_xml: { type: "boolean", description: "Include robot_xml and scene_xml text in the result (default true)" },
        include_runnable_xml: { type: "boolean", description: "Also include single self-contained runnable_xml (default false)" },
      }),
      async run(args) {
        let asmTab: Tab;
        let asmData: AssemblyData;
        let config: SimConfig;
        let props: SimProp[] = [];
        let programs: SimProgram[] = [];

        if (typeof args.assembly === "string" && !args.tab) {
          const res = await ctx.liveAsm(args.assembly);
          if (!res.tab || !res.data) return { ok: false, error: res.error! };
          asmTab = res.tab;
          asmData = res.data;
          config = normalizeSimConfig({ assembly_tab: asmTab.id, floating_base: hasLiveDrive(asmTab) }, DEFAULT_SIM_CONFIG);
        } else {
          const { tab, error } = findSimTab(args.tab);
          if (!tab) return { ok: false, error: error! };
          const simData = readSimTab(tab);
          const linked = await linkedAssembly(tab);
          if (!linked.asmTab || !linked.asmData) return { ok: false, error: linked.error! };
          asmTab = linked.asmTab;
          asmData = linked.asmData;
          config = simData.config;
          props = simData.props;
          programs = simData.programs;
        }

        const compiled = await compileAssemblyForSim(ctx, asmTab, asmData, config, props, programs);
        const totalMeshBytes = compiled.meshes.reduce((s, m) => s + m.data.byteLength, 0);
        const totalTriangles = compiled.meshes.reduce((s, m) => s + m.triangles, 0);
        const robotBodies = compiled.bodyMap.filter((b) => !b.isProp);

        return {
          ok: true,
          summary: `Compiled ${asmTab.name} to MJCF: ${robotBodies.length} link${robotBodies.length === 1 ? "" : "s"}, ${compiled.jointMap.length} joint${compiled.jointMap.length === 1 ? "" : "s"}, ${compiled.propMap.length} prop${compiled.propMap.length === 1 ? "" : "s"}, ${compiled.meshes.length} STL mesh${compiled.meshes.length === 1 ? "" : "es"} (${totalMeshBytes} bytes)`,
          ...(args.include_xml !== false ? { robot_xml: compiled.robotXml, scene_xml: compiled.sceneXml } : {}),
          ...(args.include_runnable_xml === true ? { runnable_xml: compiled.runnableXml } : {}),
          meshes: compiled.meshes.map((m) => ({
            filename: m.filename,
            path: m.path,
            body: m.bodyName,
            triangles: m.triangles,
            bytes: m.data.byteLength,
          })),
          total_mesh_bytes: totalMeshBytes,
          total_triangles: totalTriangles,
          bodies: compiled.bodyMap.map((b) => ({
            bodyName: b.bodyName,
            linkId: b.linkId,
            instances: b.instanceIds.length,
            mass_kg: r6(b.mass_kg),
            isProp: b.isProp,
            ...(b.floating ? { floating: true } : {}),
          })),
          joints: compiled.jointMap,
          props: compiled.propMap,
          has_mobile_drive: compiled.hasMobileDrive,
          floating_base: compiled.config.floating_base,
          ground_offset_m: r6(compiled.groundOffsetM),
          checks: compiled.checks,
          ...(compiled.warnings.length ? { warnings: compiled.warnings } : {}),
        };
      },
    },

    // 10. capture_sim_view
    {
      name: "capture_sim_view",
      description:
        'Render a visual PNG snapshot of a saved simulation run at `time` ("start", "mid", "end", or seconds) from a standard camera view ("iso", "front", "back", "top", "bottom", "left", "right"). Read-only.',
      parameters: obj({
        tab: SIM_TAB,
        run_id: str("Saved simulation run id (default the latest run)"),
        time: {
          anyOf: [
            { type: "string", enum: ["start", "mid", "end"] },
            { type: "number", minimum: 0 },
          ],
          description: 'Timestamp to render: "start", "mid", "end" (default), or seconds',
        },
        view: { type: "string", enum: [...VIEWS], description: 'Camera angle (default "iso")' },
      }),
      async run(args) {
        if (!host.simRunner?.renderView) {
          return { ok: false, error: "Simulation view rendering is not available in this environment." };
        }
        const { tab, error } = findSimTab(args.tab);
        if (!tab) return { ok: false, error: error! };
        const { run, error: e2 } = pickRun(tab, args.run_id);
        if (!run) return { ok: false, error: e2! };

        let resolvedTime: number;
        if (args.time === "start") resolvedTime = 0;
        else if (args.time === "mid") resolvedTime = run.duration / 2;
        else if (typeof args.time === "number" && Number.isFinite(args.time)) resolvedTime = Math.min(run.duration, Math.max(0, args.time));
        else resolvedTime = run.duration;

        const view = typeof args.view === "string" ? args.view : "iso";
        const rendered = await host.simRunner.renderView({
          doc: host.doc(),
          simTab: tab,
          run,
          time: resolvedTime,
          view,
        });
        if (!rendered || !rendered.pngBase64) {
          return { ok: false, error: "Could not render simulation view (no frames or geometry available)." };
        }
        return {
          ok: true,
          summary: `Captured ${tab.name} (${run.id}) at t = ${r3(resolvedTime)} s (${view}, ${rendered.width}×${rendered.height})`,
          run_id: run.id,
          time_s: r3(resolvedTime),
          view,
          width: rendered.width,
          height: rendered.height,
          image: { media_type: "image/png", data: rendered.pngBase64 },
        };
      },
    },

    // 11. get_sim_cad_links
    {
      name: "get_sim_cad_links",
      description:
        "Inspect the complete bidirectional Component <-> Assembly <-> Simulation dependency graph for a Simulation tab: staleness against current CAD, editable Component & Document variables, link materials & densities, joints & CAD limits, and per-link MuJoCo physics feedback. Read-only.",
      parameters: obj({
        tab: SIM_TAB,
      }),
      async run(args) {
        const { tab, error } = findSimTab(args.tab);
        if (!tab) return { ok: false, error: error! };
        const doc = host.doc();
        const info = collectSimFeedbackForDoc(doc).cadLinks(tab.id);
        const asmTab = info.assemblyTabId ? doc.tabs[info.assemblyTabId] : undefined;
        const asmData = asmTab && asmTab.kind.type === "assembly" ? assemblyData(collectionsOf(asmTab)) : null;
        const joints = asmData
          ? jointMates(asmData).map((m) => {
              const dof = PRIMARY_DOF[m.kind] ?? "rz";
              const lim = m.limits?.find((l) => l.dof === dof);
              return {
                id: m.id,
                name: m.name,
                kind: m.kind,
                unit: defaultProgramUnit(m.kind, "position"),
                limits: { min: lim?.min ?? null, max: lim?.max ?? null },
              };
            })
          : [];
        const statusWord = !info.latestRunId
          ? "no simulation runs yet"
          : info.stale
            ? `STALE (CAD changed since ${info.latestRunId})`
            : `up to date (${info.latestRunId})`;
        return {
          ok: true,
          summary: `${info.assemblyTabName || tab.name}: ${info.links.length} link${info.links.length === 1 ? "" : "s"}, ${joints.length} joint${joints.length === 1 ? "" : "s"} — ${statusWord}`,
          ...info,
          joints,
        };
      },
    },

    // 12. sim_tune_cad_variable
    {
      name: "sim_tune_cad_variable",
      description:
        "Single-call closed-loop CAD-to-Sim iteration: captures a non-stale baseline simulation (reusing latest or running one automatically), applies a parametric CAD edit (Component or document variable, link material/density, or assembly joint limit), rebuilds & re-simulates in MuJoCo, and returns a Before vs. After Delta Report (per-joint torque deltas, contact force delta, mass delta, stability delta). Set `revert_if_worse: true` to automatically roll back edits that worsen torque, saturation, stability, or cause divergence.",
      parameters: obj({
        tab: SIM_TAB,
        target_tab: str('Component tab id or name, or "document" for a document-level variable (default auto-inferred from variable/part)'),
        variable: str("Component or document variable name to update"),
        expr: str('New variable value expression, e.g. "240 mm", "12 deg", "3.5"'),
        part: str("Part id, part name, body name, or instance name whose material/density to change"),
        material: str(`New material name (${Object.keys(MATERIALS).join(", ")})`),
        density: { type: "number", exclusiveMinimum: 0, description: "New density in g/cm³ (overrides material density)" },
        joint: str("Joint (mate) id or name on the linked assembly whose limits to update"),
        limit_min: num("New lower joint limit (deg for rotary, mm for prismatic)"),
        limit_max: num("New upper joint limit (deg for rotary, mm for prismatic)"),
        duration: { type: "number", minimum: 0.05, maximum: 300, description: "Optional simulation duration override in seconds" },
        revert_if_worse: { type: "boolean", description: "Automatically revert the CAD edit if physics worsens (divergence, tip-over, more saturated joints, or higher peak torque/impact)" },
      }),
      mutates: true,
      async run(args) {
        if (!host.simRunner) {
          return { ok: false, error: "Physics simulation runner (MuJoCo) is not available in this environment." };
        }
        const ro = host.readOnlyReason?.();
        if (ro) return { ok: false, error: ro };

        const { tab, error } = findSimTab(args.tab);
        if (!tab) return { ok: false, error: error! };
        const linked = await linkedAssembly(tab);
        if (!linked.asmTab || !linked.asmData) return { ok: false, error: linked.error! };

        const hasVar = typeof args.variable === "string" && args.variable.trim().length > 0;
        const hasExpr = typeof args.expr === "string" && args.expr.trim().length > 0;
        if (hasVar !== hasExpr) {
          return { ok: false, error: "Both `variable` and `expr` must be provided together to edit a variable." };
        }
        const hasPart = typeof args.part === "string" && args.part.trim().length > 0;
        const hasMat = typeof args.material === "string" && args.material.trim().length > 0;
        const hasDens = typeof args.density === "number" && Number.isFinite(args.density);
        if (hasPart && !hasMat && !hasDens) {
          return { ok: false, error: "Give `material` and/or `density` when specifying `part`." };
        }
        if (!hasPart && (hasMat || hasDens)) {
          return { ok: false, error: "Specify `part` (part id, name, body name, or instance name) to change its material or density." };
        }
        const hasJoint = typeof args.joint === "string" && args.joint.trim().length > 0;
        const hasLimMin = typeof args.limit_min === "number" && Number.isFinite(args.limit_min);
        const hasLimMax = typeof args.limit_max === "number" && Number.isFinite(args.limit_max);
        if (hasJoint && !hasLimMin && !hasLimMax) {
          return { ok: false, error: "Give `limit_min` and/or `limit_max` when specifying `joint`." };
        }
        if (!hasJoint && (hasLimMin || hasLimMax)) {
          return { ok: false, error: "Specify `joint` (mate id or name) to update joint limits." };
        }
        if (!hasVar && !hasPart && !hasJoint) {
          return { ok: false, error: "Specify at least one CAD edit: (variable + expr), (part + material/density), or (joint + limit_min/limit_max)." };
        }

        const doc = host.doc();
        const cadInfo = collectSimFeedbackForDoc(doc).cadLinks(tab.id);
        const referencedPsIds = [...new Set(cadInfo.links.map((l) => l.partStudioTabId).filter(Boolean))];
        const forwardOps: Op[] = [];
        const inverseOps: Op[] = [];
        const editsApplied: Record<string, unknown>[] = [];
        const editLabels: string[] = [];

        // A. Plan variable edit (Component or document-level)
        if (hasVar && hasExpr) {
          const varName = String(args.variable).trim();
          const newExpr = String(args.expr).trim();
          if (!VARIABLE_NAME.test(varName)) {
            return { ok: false, error: `Invalid variable name ${show(varName)}: use letters, digits, and underscores starting with a letter or underscore.` };
          }
          const targetArg = typeof args.target_tab === "string" && args.target_tab.trim() ? args.target_tab.trim() : null;
          let isDocVar = targetArg?.toLowerCase() === "document";
          let psTab: Tab | undefined;
          if (!isDocVar) {
            if (targetArg) {
              const found = ctx.findTab(doc, targetArg, "part_studio");
              if (!found.tab) return { ok: false, error: `target_tab: ${found.error}` };
              psTab = found.tab;
            } else {
              // Auto-infer: find a referenced Component that already defines this variable, else check doc.variables, else sole referenced Component.
              const ownerPs = referencedPsIds
                .map((id) => doc.tabs[id])
                .find((t) => t?.kind.type === "part_studio" && varName in t.kind.variables);
              if (ownerPs) {
                psTab = ownerPs;
              } else if (doc.variables && varName in doc.variables) {
                isDocVar = true;
              } else if (referencedPsIds.length === 1 && doc.tabs[referencedPsIds[0]]?.kind.type === "part_studio") {
                psTab = doc.tabs[referencedPsIds[0]];
              } else {
                const found = ctx.findTab(doc, undefined, "part_studio");
                if (!found.tab) return { ok: false, error: `target_tab: ${found.error}` };
                psTab = found.tab;
              }
            }
          }

          if (isDocVar) {
            const prevExpr = doc.variables?.[varName] ?? null;
            forwardOps.push({ op: "set_doc_variable", name: varName, expr: newExpr });
            inverseOps.push({ op: "set_doc_variable", name: varName, expr: prevExpr });
            editsApplied.push({ kind: "doc_variable", name: varName, before: prevExpr, after: newExpr });
            editLabels.push(`doc.${varName}=${newExpr}`);
          } else {
            const prevExpr = psTab!.kind.type === "part_studio" ? (psTab!.kind.variables[varName] ?? null) : null;
            forwardOps.push({ op: "set_variable", tab: psTab!.id, name: varName, expr: newExpr });
            inverseOps.push({ op: "set_variable", tab: psTab!.id, name: varName, expr: prevExpr });
            editsApplied.push({ kind: "variable", tab: psTab!.id, tab_name: psTab!.name, name: varName, before: prevExpr, after: newExpr });
            editLabels.push(`${psTab!.name}.${varName}=${newExpr}`);
          }
        }

        // B. Plan part material / density edit
        if (hasPart) {
          const rawKey = String(args.part).trim();
          const cleanKey = rawKey.replace(/^body:/, "");
          const kl = cleanKey.toLowerCase();
          const km = mjcfName(cleanKey, "link");
          const targetArg = typeof args.target_tab === "string" && args.target_tab.trim() && args.target_tab.trim().toLowerCase() !== "document"
            ? args.target_tab.trim()
            : null;

          let resolvedPsTab: Tab | undefined;
          let resolvedPartId: string | null = null;

          if (targetArg) {
            const found = ctx.findTab(doc, targetArg, "part_studio");
            if (!found.tab) return { ok: false, error: `target_tab: ${found.error}` };
            resolvedPsTab = found.tab;
          }

          // 1. Match against cadLinks (handles part_id, part_name, body_name, instance_name)
          const linkHit = cadInfo.links.find((l) => {
            if (resolvedPsTab && l.partStudioTabId !== resolvedPsTab.id) return false;
            if (l.partId === cleanKey || l.partName.toLowerCase() === kl || l.bodyName.toLowerCase() === kl || l.bodyName === km) return true;
            return l.instanceIds.some((iid) => iid === rawKey || linked.asmData!.instances[iid]?.name.toLowerCase() === kl);
          });
          if (linkHit && linkHit.partStudioTabId && linkHit.partId) {
            const t = doc.tabs[linkHit.partStudioTabId];
            if (t?.kind.type === "part_studio") {
              resolvedPsTab = t;
              resolvedPartId = linkHit.partId;
            }
          }

          // 2. Fallback: search candidate part_studio tabs' collections.parts, features, and regen bodies
          if (!resolvedPartId) {
            const candidateTabs: Tab[] = resolvedPsTab
              ? [resolvedPsTab]
              : [
                  ...referencedPsIds.map((id) => doc.tabs[id]).filter((t): t is Tab => t?.kind.type === "part_studio"),
                  ...orderedTabs(doc).filter((t) => t.kind.type === "part_studio" && !referencedPsIds.includes(t.id)),
                ];
            for (const cand of candidateTabs) {
              if (cand.kind.type !== "part_studio") continue;
              const known = (cand.kind.collections?.parts ?? {}) as Record<string, { name?: string }>;
              if (known[cleanKey]) {
                resolvedPsTab = cand;
                resolvedPartId = cleanKey;
                break;
              }
              const byPartName = Object.entries(known).find(([, v]) => v?.name?.toLowerCase() === kl);
              if (byPartName) {
                resolvedPsTab = cand;
                resolvedPartId = byPartName[0];
                break;
              }
              if (cand.kind.features[cleanKey]) {
                resolvedPsTab = cand;
                resolvedPartId = cleanKey;
                break;
              }
              const byFeatName = Object.values(cand.kind.features).find((f) => f.name.toLowerCase() === kl);
              if (byFeatName) {
                resolvedPsTab = cand;
                resolvedPartId = byFeatName.id;
                break;
              }
              const regen = await host.regenTab(cand.id).catch(() => null);
              const byBody = regen?.bodies.find((b) => b.id === cleanKey || b.name?.toLowerCase() === kl);
              if (byBody) {
                resolvedPsTab = cand;
                resolvedPartId = byBody.id;
                break;
              }
            }
          }

          if (!resolvedPsTab || resolvedPsTab.kind.type !== "part_studio" || !resolvedPartId) {
            const avail = cadInfo.links.map((l) => `${l.partName} (body: ${l.bodyName}, part: ${l.partId})`).join(", ");
            return { ok: false, error: `No part ${show(args.part)} found in linked Components. Available links: ${avail || "none"}.` };
          }

          const known = (resolvedPsTab.kind.collections?.parts ?? {}) as Record<string, Record<string, unknown>>;
          const prevEntry = known[resolvedPartId] ? structuredClone(known[resolvedPartId]) : null;
          const nextEntry: Record<string, unknown> = { ...(prevEntry ?? {}) };

          if (hasMat) {
            const rawMat = String(args.material).trim();
            const canonical = findMaterial(rawMat);
            const customDensity = hasDens && (args.density as number) > 0;
            if (!canonical && !customDensity) {
              return {
                ok: false,
                error: `Unknown material ${show(rawMat)}; materials: ${Object.keys(MATERIALS).join(", ")}. Give density for any other material.`,
              };
            }
            nextEntry.material = canonical ?? rawMat;
            if (canonical && !hasDens) delete nextEntry.density;
          }
          if (hasDens) {
            const dVal = args.density as number;
            if (dVal <= 0) return { ok: false, error: `density must be > 0 g/cm³; got ${dVal}.` };
            nextEntry.density = dVal;
          }

          forwardOps.push(entry(resolvedPsTab.id, "parts", resolvedPartId, nextEntry));
          inverseOps.push(entry(resolvedPsTab.id, "parts", resolvedPartId, prevEntry));
          editsApplied.push({
            kind: "part",
            tab: resolvedPsTab.id,
            tab_name: resolvedPsTab.name,
            part: resolvedPartId,
            before: prevEntry,
            after: nextEntry,
          });
          const matDesc = [nextEntry.material, nextEntry.density != null ? `${nextEntry.density} g/cm³` : null].filter(Boolean).join(" / ");
          editLabels.push(`${resolvedPartId} (${matDesc})`);
        }

        // C. Plan joint limit edit on the linked assembly
        if (hasJoint) {
          const { mate, error: je } = resolveJointMate(linked.asmData, String(args.joint));
          if (!mate) return { ok: false, error: je! };
          const dof = PRIMARY_DOF[mate.kind] ?? "rz";
          const prevMate = structuredClone(mate);
          const prevLimits = [...(mate.limits ?? [])];
          const prevIdx = prevLimits.findIndex((l) => l.dof === dof);
          const prevLim = prevIdx >= 0 ? prevLimits[prevIdx] : undefined;
          const nextLim: { dof: Dof; min?: number; max?: number } = {
            dof,
            ...(hasLimMin ? { min: args.limit_min as number } : prevLim?.min != null ? { min: prevLim.min } : {}),
            ...(hasLimMax ? { max: args.limit_max as number } : prevLim?.max != null ? { max: prevLim.max } : {}),
          };
          if (nextLim.min != null && nextLim.max != null && nextLim.min > nextLim.max) {
            return { ok: false, error: `Joint ${mate.name}: limit_min (${nextLim.min}) cannot exceed limit_max (${nextLim.max}).` };
          }
          const nextLimits = prevIdx >= 0
            ? prevLimits.map((l, i) => (i === prevIdx ? nextLim : l))
            : [...prevLimits, nextLim];
          const nextMate: Mate = { ...prevMate, limits: nextLimits };
          forwardOps.push(entry(linked.asmTab.id, "mates", mate.id, nextMate));
          inverseOps.push(entry(linked.asmTab.id, "mates", mate.id, prevMate));
          editsApplied.push({
            kind: "joint_limit",
            assembly_tab: linked.asmTab.id,
            joint: mate.name,
            mate_id: mate.id,
            dof,
            before: prevLim ?? null,
            after: nextLim,
          });
          editLabels.push(`${mate.name} limits [${nextLim.min ?? "-∞"}, ${nextLim.max ?? "+∞"}]`);
        }

        const durationOverride = typeof args.duration === "number" && Number.isFinite(args.duration) ? args.duration : undefined;
        const revertIfWorse = args.revert_if_worse === true;
        const editDesc = editLabels.join(", ");

        // 1. Capture baseline (reuse latest non-stale run if available, else run baseline now)
        const latestRun = readSimTab(tab).runs[0];
        const currentHashBefore = computeSimCadHash(host.doc(), tab.id);
        const canReuseBaseline =
          latestRun != null &&
          latestRun.cad_hash != null &&
          latestRun.cad_hash === currentHashBefore &&
          latestRun.link_feedback != null &&
          (durationOverride == null || Math.abs(latestRun.duration - durationOverride) < 1e-6);

        let baselineRun: SimRunSummary;
        let baselineReused = false;
        if (canReuseBaseline) {
          baselineRun = latestRun;
          baselineReused = true;
        } else {
          const baseRes = await executeSimRun(tab.id, { duration: durationOverride, persist: true });
          if (!baseRes.ok) return { ok: false, error: `Baseline simulation failed: ${baseRes.error}` };
          baselineRun = baseRes.data.runSummary;
        }

        // 2. Apply CAD edit
        const appliedEdit = await host.apply(batch(forwardOps), {
          kind: "other",
          label: `Tune CAD for ${tab.name}: ${editDesc}`,
        });
        if (!appliedEdit.ok) return { ok: false, error: `Could not apply CAD edit: ${appliedEdit.error}` };

        // 3. Re-simulate modified CAD (defer persisting candidate run until revert decision if revert_if_worse)
        const afterRes = await executeSimRun(tab.id, {
          duration: durationOverride ?? baselineRun.duration,
          persist: !revertIfWorse,
        });
        if (!afterRes.ok) {
          let reverted = false;
          if (revertIfWorse) {
            const rev = await host.apply(batch(inverseOps), {
              kind: "other",
              label: `Reverted ${editDesc} (re-simulation failed)`,
            });
            reverted = rev.ok;
          }
          return {
            ok: false,
            error: `Re-simulation after editing ${editDesc} failed: ${afterRes.error}`,
            ...(revertIfWorse ? { reverted } : {}),
          };
        }
        const afterRun = afterRes.data.runSummary;

        // 4. Compute Before vs. After Delta Report
        const beforePeakMap = new Map(baselineRun.joint_peaks.map((j) => [j.joint, j]));
        const afterPeakMap = new Map(afterRun.joint_peaks.map((j) => [j.joint, j]));
        const jointNames = [...new Set([...beforePeakMap.keys(), ...afterPeakMap.keys()])];
        const jointDeltas = jointNames.map((joint) => {
          const bp = beforePeakMap.get(joint);
          const ap = afterPeakMap.get(joint);
          const bT = bp?.peak_torque ?? 0;
          const aT = ap?.peak_torque ?? 0;
          return {
            joint,
            before_nm: r4(bT),
            after_nm: r4(aT),
            delta_nm: r4(aT - bT),
            delta_pct: bT > 1e-9 ? r3(((aT - bT) / bT) * 100) : null,
            before_saturated: Boolean(bp?.saturated),
            after_saturated: Boolean(ap?.saturated),
          };
        });

        const maxTorqueBefore = jointDeltas.length ? Math.max(0, ...jointDeltas.map((j) => j.before_nm)) : 0;
        const maxTorqueAfter = jointDeltas.length ? Math.max(0, ...jointDeltas.map((j) => j.after_nm)) : 0;
        const maxTorqueDelta = r4(maxTorqueAfter - maxTorqueBefore);
        const maxTorquePct = maxTorqueBefore > 1e-9 ? r3(((maxTorqueAfter - maxTorqueBefore) / maxTorqueBefore) * 100) : null;

        const contactBefore = baselineRun.contacts.length ? Math.max(0, ...baselineRun.contacts.map((c) => c.peak_force_n || 0)) : 0;
        const contactAfter = afterRun.contacts.length ? Math.max(0, ...afterRun.contacts.map((c) => c.peak_force_n || 0)) : 0;
        const contactDelta = r3(contactAfter - contactBefore);
        const contactPct = contactBefore > 1e-9 ? r3(((contactAfter - contactBefore) / contactBefore) * 100) : null;

        const massBefore = Object.values(baselineRun.link_feedback ?? {}).reduce((s, lf) => s + (lf.mass_kg || 0), 0);
        const massAfter = Object.values(afterRun.link_feedback ?? {}).reduce((s, lf) => s + (lf.mass_kg || 0), 0);
        const massDelta = r6(massAfter - massBefore);
        const massPct = massBefore > 1e-9 ? r3(((massAfter - massBefore) / massBefore) * 100) : null;

        const satBefore = baselineRun.joint_peaks.filter((j) => j.saturated).length;
        const satAfter = afterRun.joint_peaks.filter((j) => j.saturated).length;
        const tiltBefore = baselineRun.stability?.max_base_tilt_deg ?? 0;
        const tiltAfter = afterRun.stability?.max_base_tilt_deg ?? 0;
        const tiltDelta = r3(tiltAfter - tiltBefore);

        let worse = false;
        let revertReason: string | undefined;
        if (!baselineRun.diverged && afterRun.diverged) {
          worse = true;
          revertReason = `Simulation diverged (${afterRun.diagnostic || "numerical instability"})`;
        } else if (!baselineRun.stability?.tipped_over && afterRun.stability?.tipped_over) {
          worse = true;
          revertReason = `Robot tipped over (max tilt ${r3(tiltAfter)}°)`;
        } else if (satAfter > satBefore) {
          worse = true;
          revertReason = `More joints saturated (${satBefore} → ${satAfter})`;
        } else if (
          baselineRun.diverged === afterRun.diverged &&
          Boolean(baselineRun.stability?.tipped_over) === Boolean(afterRun.stability?.tipped_over) &&
          satAfter === satBefore
        ) {
          if (jointDeltas.length > 0 && maxTorqueAfter > maxTorqueBefore + 1e-6) {
            worse = true;
            revertReason = `Peak joint torque increased (${r4(maxTorqueBefore)} → ${r4(maxTorqueAfter)} N·m)`;
          } else if (jointDeltas.length === 0 && (contactAfter > contactBefore + 1e-3 || tiltAfter > tiltBefore + 0.5)) {
            worse = true;
            revertReason = `Peak contact force or tilt increased`;
          }
        }

        const improved =
          !worse &&
          ((baselineRun.diverged && !afterRun.diverged) ||
            (Boolean(baselineRun.stability?.tipped_over) && !afterRun.stability?.tipped_over) ||
            satAfter < satBefore ||
            (jointDeltas.length > 0 && maxTorqueAfter < maxTorqueBefore - 1e-6) ||
            (maxTorqueAfter <= maxTorqueBefore + 1e-6 &&
              (contactAfter < contactBefore - 1e-3 || tiltAfter < tiltBefore - 0.1 || massAfter < massBefore - 1e-5)));

        // 5. Revert if requested & worse; otherwise persist the candidate run if deferred
        let reverted = false;
        let savedAfterRun = afterRes.data.saved;
        if (revertIfWorse && worse) {
          const rev = await host.apply(batch(inverseOps), {
            kind: "other",
            label: `Reverted ${editDesc} (${revertReason || "simulation worsened"})`,
          });
          reverted = rev.ok;
        } else if (revertIfWorse) {
          const persistRes = await host.apply(
            entry(tab.id, SIM_COLLECTIONS.runs, afterRun.id, afterRun),
            { kind: "other", label: `Saved tuned simulation ${afterRun.id} (${editDesc})` },
          );
          savedAfterRun = persistRes.ok;
        }

        const outcomeWord = reverted
          ? `REVERTED (${revertReason})`
          : improved
            ? "IMPROVED"
            : worse
              ? `WORSE (${revertReason})`
              : "UNCHANGED";

        return {
          ok: true,
          summary: `Tuned ${editDesc} — ${outcomeWord} (peak torque ${r4(maxTorqueBefore)} → ${r4(maxTorqueAfter)} N·m, mass ${r4(massBefore)} → ${r4(massAfter)} kg)`,
          edits: editsApplied,
          baseline_run_id: baselineRun.id,
          baseline_reused: baselineReused,
          after_run_id: afterRun.id,
          after_run_saved: savedAfterRun,
          cad_hash_before: baselineRun.cad_hash ?? currentHashBefore,
          cad_hash_after: afterRun.cad_hash ?? null,
          improved,
          worse,
          reverted,
          ...(reverted && revertReason ? { revert_reason: revertReason } : {}),
          joint_deltas: jointDeltas,
          max_joint_torque: {
            before_nm: r4(maxTorqueBefore),
            after_nm: r4(maxTorqueAfter),
            delta_nm: maxTorqueDelta,
            delta_pct: maxTorquePct,
          },
          max_contact_force: {
            before_n: r3(contactBefore),
            after_n: r3(contactAfter),
            delta_n: contactDelta,
            delta_pct: contactPct,
          },
          total_mass: {
            before_kg: r6(massBefore),
            after_kg: r6(massAfter),
            delta_kg: massDelta,
            delta_pct: massPct,
          },
          stability: {
            before_diverged: baselineRun.diverged,
            after_diverged: afterRun.diverged,
            before_tipped_over: Boolean(baselineRun.stability?.tipped_over),
            after_tipped_over: Boolean(afterRun.stability?.tipped_over),
            before_max_tilt_deg: r3(tiltBefore),
            after_max_tilt_deg: r3(tiltAfter),
            tilt_delta_deg: tiltDelta,
            before_saturated_joints: satBefore,
            after_saturated_joints: satAfter,
          },
          link_feedback: afterRun.link_feedback ?? {},
        };
      },
    },

    // 13. sync_sim_load_to_fea
    {
      name: "sync_sim_load_to_fea",
      description:
        "Transfer a MuJoCo physics load (peak contact force or equivalent joint reaction force in Newtons) from a saved simulation run's link_feedback directly onto the originating Component tab's FEA setup (`fea` collection) as one undoable change, ready for structural stress analysis (`run_fea`).",
      parameters: obj({
        tab: SIM_TAB,
        run_id: str("Saved simulation run id (default the latest run)"),
        link: str("MuJoCo body name, assembly instance name, or part id/name (default the link with highest contact/joint load)"),
        part: str("Alternative to `link`: part id or name"),
        faces: {
          description: 'Optional face ref(s) ("face:…") on the target part to apply the load to (default auto-selected from rebuilt faces)',
          anyOf: [str("Single face ref"), { type: "array", items: str("Face ref"), minItems: 1 }],
        } as JsonSchema,
        direction: {
          description: 'Load direction in the part frame: an axis ("-z", "+x", …) or [x, y, z] (default "-z")',
          anyOf: [str('Axis such as "-z", "+x"'), vec3("Direction vector [dx, dy, dz]")],
        } as JsonSchema,
        load_id: str("Optional FEA load entry id (default deterministic per link so re-syncing updates in place)"),
        safety_multiplier: { type: "number", exclusiveMinimum: 0, description: "Optional dynamic load factor multiplier (default 1.0)" },
        name: str('Optional load display name (default "Sim load: <link> (<N> N)")'),
      }),
      mutates: true,
      async run(args) {
        const ro = host.readOnlyReason?.();
        if (ro) return { ok: false, error: ro };

        const { tab, error } = findSimTab(args.tab);
        if (!tab) return { ok: false, error: error! };
        const { run, error: e2 } = pickRun(tab, args.run_id);
        if (!run) return { ok: false, error: e2! };

        const feedbackMap = run.link_feedback ?? {};
        const entries = Object.values(feedbackMap);
        if (!entries.length) {
          return { ok: false, error: `Run ${run.id} has no link_feedback recorded; re-run run_physics_sim to capture per-link loads.` };
        }

        const doc = host.doc();
        const simData = readSimTab(tab);
        const asmTab = simData.config.assembly_tab ? doc.tabs[simData.config.assembly_tab] : undefined;
        const asmData = asmTab?.kind.type === "assembly" ? assemblyData(collectionsOf(asmTab)) : null;

        // Resolve target link feedback (explicit `link`/`part`, or highest-loaded link)
        const keyRaw = typeof args.link === "string" && args.link.trim()
          ? args.link.trim()
          : typeof args.part === "string" && args.part.trim()
            ? args.part.trim()
            : null;

        let target: SimLinkFeedback | undefined;
        if (keyRaw) {
          const clean = keyRaw.replace(/^body:/, "");
          const kl = clean.toLowerCase();
          const km = mjcfName(clean, "link");
          target = entries.find(
            (lf) =>
              lf.body === clean ||
              lf.body.toLowerCase() === kl ||
              lf.body === km ||
              lf.part_id === clean ||
              lf.part_name.toLowerCase() === kl ||
              lf.instance_ids.some((iid) => iid === keyRaw || asmData?.instances[iid]?.name.toLowerCase() === kl),
          );
          if (!target) {
            return {
              ok: false,
              error: `No link ${show(keyRaw)} in run ${run.id}'s link_feedback. Available links: ${entries.map((l) => `${l.part_name} (${l.body})`).join(", ")}.`,
            };
          }
        } else {
          // Pick link with highest contact force, falling back to highest adjacent joint torque, then heaviest link
          target = [...entries].sort((a, b) => {
            if (b.peak_contact_force_n !== a.peak_contact_force_n) return b.peak_contact_force_n - a.peak_contact_force_n;
            const ta = a.adjacent_joints.reduce((mx, j) => Math.max(mx, j.peak_torque), 0);
            const tb = b.adjacent_joints.reduce((mx, j) => Math.max(mx, j.peak_torque), 0);
            if (tb !== ta) return tb - ta;
            return b.mass_kg - a.mass_kg;
          })[0];
        }

        if (!target.part_studio_tab) {
          return { ok: false, error: `Link ${target.body} is not backed by a local Component (part_studio) tab.` };
        }
        const psTab = doc.tabs[target.part_studio_tab];
        if (!psTab || psTab.kind.type !== "part_studio") {
          return { ok: false, error: `Component tab ${show(target.part_studio_tab)} for link ${target.body} was not found.` };
        }

        // Inspect regenerated body for face selection and lever arm calculation
        const regen = await host.regenTab(psTab.id).catch(() => null);
        const body = regen?.bodies.find((b) => b.id === target!.part_id)
          ?? regen?.bodies.find((b) => b.name?.toLowerCase() === target!.part_name.toLowerCase());

        let leverArmM = 0.1; // 100 mm default characteristic arm
        if (body?.bbox) {
          const spanMm = Math.max(
            Math.abs(body.bbox.max[0] - body.bbox.min[0]),
            Math.abs(body.bbox.max[1] - body.bbox.min[1]),
            Math.abs(body.bbox.max[2] - body.bbox.min[2]),
          );
          if (spanMm > 0) leverArmM = Math.min(2.0, Math.max(0.01, (spanMm / 2) / 1000));
        }

        const peakJointTorqueNm = target.adjacent_joints.reduce((mx, j) => Math.max(mx, j.peak_torque || 0), 0);
        let rawForceN: number;
        let forceSource: "peak_contact_force" | "joint_torque_reaction" | "gravity_weight";
        if (target.peak_contact_force_n > 0) {
          rawForceN = target.peak_contact_force_n;
          forceSource = "peak_contact_force";
        } else if (peakJointTorqueNm > 0) {
          rawForceN = peakJointTorqueNm / leverArmM;
          forceSource = "joint_torque_reaction";
        } else {
          rawForceN = Math.max(0.01, target.mass_kg * 9.81);
          forceSource = "gravity_weight";
        }

        const mult = typeof args.safety_multiplier === "number" && Number.isFinite(args.safety_multiplier) && args.safety_multiplier > 0
          ? args.safety_multiplier
          : 1.0;
        const forceN = Math.max(0.001, r3(rawForceN * mult));

        // Resolve target faces
        let faces: string[] = [];
        if (typeof args.faces === "string" && args.faces.trim()) {
          faces = [args.faces.trim()];
        } else if (Array.isArray(args.faces) && args.faces.length > 0) {
          faces = (args.faces as string[]).map((s) => String(s).trim()).filter(Boolean);
        } else if (body && body.faces.length > 0) {
          const planar = body.faces.filter((f) => f.type === "plane");
          const pool = planar.length > 0 ? planar : body.faces;
          const best = [...pool].sort((a, b) => {
            const za = a.origin?.[2] ?? -Infinity;
            const zb = b.origin?.[2] ?? -Infinity;
            if (Math.abs(zb - za) > 1e-6) return zb - za;
            return (b.area ?? 0) - (a.area ?? 0);
          })[0];
          if (best?.ref) faces = [best.ref];
        }

        const direction: string | [number, number, number] =
          typeof args.direction === "string" && args.direction.trim()
            ? args.direction.trim()
            : Array.isArray(args.direction) && args.direction.length === 3
              ? [Number(args.direction[0]), Number(args.direction[1]), Number(args.direction[2])]
              : "-z";

        const loadId = typeof args.load_id === "string" && args.load_id.trim()
          ? args.load_id.trim()
          : `sim_load_${mjcfName(target.body, "link")}`;
        const loadName = typeof args.name === "string" && args.name.trim()
          ? args.name.trim()
          : `Sim load: ${target.part_name || target.body} (${forceN} N)`;

        const feaLoad: FeaEntry = {
          kind: "load",
          type: "force",
          name: loadName,
          faces,
          force_n: forceN,
          direction,
          sim_source: {
            sim_tab: tab.id,
            run_id: run.id,
            body: target.body,
            part_id: target.part_id,
            source: forceSource,
            peak_contact_force_n: target.peak_contact_force_n,
            peak_joint_torque_nm: r4(peakJointTorqueNm),
            ...(forceSource === "joint_torque_reaction" ? { lever_arm_m: r4(leverArmM) } : {}),
            ...(mult !== 1 ? { safety_multiplier: mult } : {}),
          },
        };

        const existingSetup = feaSetupOf(psTab);
        const updatedExisting = Boolean(existingSetup[loadId]);
        const hasStudy = Object.values(existingSetup).some((e) => e.kind === "study");
        const hasFixture = Object.values(existingSetup).some((e) => e.kind === "fixture");
        const currentHash = computeSimCadHash(doc, tab.id);
        const stale = run.cad_hash != null && run.cad_hash !== currentHash;

        const nextSteps: string[] = [];
        if (!hasStudy) nextSteps.push(`fea_material on ${psTab.name}`);
        if (!hasFixture) nextSteps.push(`add_fea_fixture on held faces of ${psTab.name}`);
        if (!faces.length) nextSteps.push(`attach target face refs (find_faces) to load ${loadId}`);
        const next = nextSteps.length
          ? `Next: configure ${nextSteps.join(", ")}, then call run_fea on ${psTab.name} to check structural safety factor.`
          : `Ready: call run_fea on ${psTab.name} to verify structural safety factor under this ${forceN} N MuJoCo load.`;

        return ctx.commit(
          entry(psTab.id, FEA_COLLECTION, loadId, feaLoad),
          `${updatedExisting ? "Updated" : "Synced"} FEA load on ${psTab.name} (${describeFeaItem(feaLoad)})`,
          {
            component_tab: { id: psTab.id, name: psTab.name },
            part_id: target.part_id,
            part_name: target.part_name,
            body: target.body,
            load_id: loadId,
            updated_existing: updatedExisting,
            force_n: forceN,
            force_source: forceSource,
            ...(forceSource === "joint_torque_reaction" ? { peak_joint_torque_nm: r4(peakJointTorqueNm), lever_arm_m: r4(leverArmM) } : {}),
            direction,
            faces,
            load: feaLoad,
            run_id: run.id,
            stale,
            next,
          },
        );
      },
    },

    // 14. configure_mobile_drive — attach WASD/Arrow keyboard & velocity drive to ANY custom robot assembly
    {
      name: "configure_mobile_drive",
      mutates: true,
      description:
        "Configure keyboard (W/A/S/D & Arrow keys) and velocity driving for ANY custom wheeled robot/rover/UGV assembly in a Simulation tab — no stock mobile base required. Automatically sets wheel joints to velocity actuators, emits smooth round analytical cylinder wheel colliders, and enables floating_base.",
      parameters: obj(
        {
          tab: SIM_TAB,
          kind: { type: "string", enum: ["differential", "skid_steer", "ackermann", "mecanum"], description: "Drive kinematics (default skid_steer)" },
          left_wheels: { type: "array", items: str("Left wheel joint/mate name or id"), description: "Left-side wheel joint names or mate IDs" },
          right_wheels: { type: "array", items: str("Right wheel joint/mate name or id"), description: "Right-side wheel joint names or mate IDs" },
          steer_joints: { type: "array", items: str("Steering hinge joint/mate name or id"), description: "Optional Ackermann steering hinge joint names or mate IDs" },
          max_speed: num("Max wheel angular speed in rad/s (default 8)"),
          turn_rate: num("Turn scale (0.1..2.0, default 0.75) or Ackermann max steer rad (default 0.5)"),
          invert_forward: { type: "boolean", description: "Invert W/S forward sign (e.g. if rover faces -Y)" },
          invert_turn: { type: "boolean", description: "Invert A/D turn sign" },
          clear: { type: "boolean", description: "Set true to clear custom drive_config" },
        },
        [],
      ),
      async run(args) {
        const found = findSimTab(args.tab);
        if (!found.tab) return { ok: false, error: found.error };
        const simTab = found.tab;
        const { asmData, config, error } = await linkedAssembly(simTab);
        if (error || !asmData) return { ok: false, error };

        if (args.clear === true) {
          const next = normalizeSimConfig({ ...config, drive_config: null });
          return ctx.commit(entry(simTab.id, SIM_COLLECTIONS.config, "main", next), `Cleared custom mobile drive on ${simTab.name}`, {
            tab: { id: simTab.id, name: simTab.name },
            config: next,
          });
        }

        const resolveList = (raw: unknown): { ids: string[]; names: string[]; error?: string } => {
          if (!Array.isArray(raw)) return { ids: [], names: [] };
          const ids: string[] = [];
          const names: string[] = [];
          for (const item of raw) {
            if (typeof item !== "string" || !item.trim()) continue;
            const r = resolveJointMate(asmData, item);
            if (!r.mate) return { ids: [], names: [], error: r.error };
            ids.push(r.mate.id);
            names.push(r.mate.name);
          }
          return { ids, names };
        };

        const left = resolveList(args.left_wheels);
        if (left.error) return { ok: false, error: `left_wheels: ${left.error}` };
        const right = resolveList(args.right_wheels);
        if (right.error) return { ok: false, error: `right_wheels: ${right.error}` };
        const steer = resolveList(args.steer_joints);
        if (steer.error) return { ok: false, error: `steer_joints: ${steer.error}` };
        if (!left.ids.length && !right.ids.length) {
          return { ok: false, error: "Provide at least one wheel joint in left_wheels or right_wheels." };
        }

        const driveConfig: SimMobileDriveConfig = {
          kind: (typeof args.kind === "string" ? args.kind : "skid_steer") as SimDriveKind,
          left_wheels: left.names,
          right_wheels: right.names,
          ...(steer.names.length ? { steer_joints: steer.names } : {}),
          ...(typeof args.max_speed === "number" ? { max_speed: args.max_speed } : {}),
          ...(typeof args.turn_rate === "number" ? { turn_rate: args.turn_rate } : {}),
          ...(typeof args.invert_forward === "boolean" ? { invert_forward: args.invert_forward } : {}),
          ...(typeof args.invert_turn === "boolean" ? { invert_turn: args.invert_turn } : {}),
        };
        const next = normalizeSimConfig({ ...config, floating_base: true, drive_config: driveConfig });
        return ctx.commit(
          entry(simTab.id, SIM_COLLECTIONS.config, "main", next),
          `Configured ${driveConfig.kind} keyboard drive on ${simTab.name}`,
          {
            tab: { id: simTab.id, name: simTab.name },
            drive_config: next.drive_config,
            floating_base: next.floating_base,
            controls: "Click the Simulation viewport and use W/A/S/D or Arrow keys (Shift = boost, Alt = slow, P = play/pause, R = reset).",
          },
        );
      },
    },

    // 15. set_sim_keybindings — bind custom keyboard keys to any joint (arms, grippers, masts, gimbals)
    {
      name: "set_sim_keybindings",
      mutates: true,
      description:
        "Configure custom keyboard-to-joint teleoperation bindings on a Simulation tab (for robotic arms, grippers, pan/tilt cameras, lifts, or custom joints). Keys use standard KeyboardEvent.code values such as KeyI, KeyK, KeyJ, KeyL, KeyU, KeyO, Space, ArrowUp, ArrowDown.",
      parameters: obj(
        {
          tab: SIM_TAB,
          bindings: {
            type: "array",
            description: "Keybindings list (replaces existing bindings unless merge: true)",
            items: obj(
              {
                id: str("Optional binding id"),
                joint: str("Joint/mate name or id"),
                positive_key: str("KeyboardEvent.code to drive positive (e.g. KeyI, Space)"),
                negative_key: str("Optional KeyboardEvent.code to drive negative (e.g. KeyK)"),
                action: { type: "string", enum: ["velocity", "position_step", "toggle"], description: "velocity (hold), position_step (jog), or toggle (flip between low_value and value)" },
                value: num("Speed (rad/s or m/s), step size per tick (rad or m), or toggle-on value"),
                low_value: num("Optional toggle-off value (default 0)"),
                label: str("Optional friendly label (e.g. Gripper, Arm Lift)"),
              },
              ["joint", "positive_key", "action", "value"],
            ),
          },
          merge: { type: "boolean", description: "If true, merge into existing bindings by id/joint instead of replacing" },
        },
        ["bindings"],
      ),
      async run(args) {
        const found = findSimTab(args.tab);
        if (!found.tab) return { ok: false, error: found.error };
        const simTab = found.tab;
        const { asmData, config, error } = await linkedAssembly(simTab);
        if (error || !asmData) return { ok: false, error };

        const incoming = Array.isArray(args.bindings) ? (args.bindings as Record<string, unknown>[]) : [];
        const validated: SimKeyBinding[] = [];
        for (let i = 0; i < incoming.length; i++) {
          const b = incoming[i];
          const res = resolveJointMate(asmData, String(b.joint ?? ""));
          if (!res.mate) return { ok: false, error: `bindings[${i}]: ${res.error}` };
          validated.push({
            id: typeof b.id === "string" && b.id.trim() ? b.id.trim() : `kb_${mjcfName(res.mate.name, "j")}_${i + 1}`,
            joint: res.mate.name,
            positive_key: String(b.positive_key).trim(),
            ...(typeof b.negative_key === "string" && b.negative_key.trim() ? { negative_key: b.negative_key.trim() } : {}),
            action: (b.action === "velocity" || b.action === "position_step" || b.action === "toggle" ? b.action : "position_step") as SimKeyAction,
            value: Number(b.value),
            ...(typeof b.low_value === "number" ? { low_value: b.low_value } : {}),
            ...(typeof b.label === "string" && b.label.trim() ? { label: b.label.trim() } : {}),
          });
        }
        const merged = args.merge === true
          ? [
              ...(config.keybindings ?? []).filter((ex) => !validated.some((v) => v.id === ex.id || v.joint === ex.joint)),
              ...validated,
            ]
          : validated;
        const next = normalizeSimConfig({ ...config, keybindings: merged });
        return ctx.commit(
          entry(simTab.id, SIM_COLLECTIONS.config, "main", next),
          `Updated ${merged.length} keyboard binding${merged.length === 1 ? "" : "s"} on ${simTab.name}`,
          { tab: { id: simTab.id, name: simTab.name }, keybindings: next.keybindings ?? [] },
        );
      },
    },

    // 16. set_sim_terrain — configure interactive MuJoCo heightfield terrain (Mars, Lunar, Hills, Ramps, custom DEM)
    {
      name: "set_sim_terrain",
      mutates: true,
      description:
        "Attach an interactive MuJoCo <hfield> terrain to a Simulation tab so wheels, legs, and robots physically interact with craters, dunes, slopes, rocks, or custom heightmaps. Supports presets ('mars', 'lunar', 'hills', 'bumpy_track', 'ramps') and custom base64 heightmaps. Optionally applies planetary gravity (Mars -3.721 m/s², Moon -1.62 m/s²). Pass clear: true to return to a flat floor.",
      parameters: obj({
        tab: SIM_TAB,
        preset: {
          type: "string",
          enum: ["mars", "lunar", "hills", "bumpy_track", "ramps", "custom"],
          description: "Terrain preset ('mars', 'lunar', 'hills', 'bumpy_track', 'ramps', or 'custom')",
        },
        size_x_mm: num("Terrain X span in mm (default 20000 = 20 m)"),
        size_y_mm: num("Terrain Y span in mm (default 20000 = 20 m)"),
        max_height_mm: num("Maximum vertical relief in mm (default depends on preset, e.g. 650 for Mars)"),
        grid: num("Heightfield grid resolution per side 16..128 (default 64)"),
        seed: num("Deterministic procedural seed (default 42)"),
        friction: vec3("Contact friction [sliding, torsional, rolling]"),
        color: str("Hex colour string, e.g. '#b85d3b'"),
        apply_gravity: { type: "boolean", description: "Apply the preset's planetary gravity (default true; e.g. Mars -3.721 m/s², Moon -1.62 m/s²)" },
        heights_u8_b64: str("For preset 'custom': base64-encoded Uint8Array (grid*grid, row-major 0..255)"),
        source_name: str("Optional source filename label for custom terrain"),
        clear: { type: "boolean", description: "Remove terrain and return to flat floor" },
      }),
      async run(args) {
        const found = findSimTab(args.tab);
        if (!found.tab) return { ok: false, error: found.error };
        const simTab = found.tab;
        const { config } = readSimTab(simTab);

        if (args.clear === true) {
          const next = normalizeSimConfig({ ...config, terrain: null, floor: true });
          return ctx.commit(entry(simTab.id, SIM_COLLECTIONS.config, "main", next), `Cleared terrain on ${simTab.name}`, {
            tab: { id: simTab.id, name: simTab.name },
            terrain: null,
            gravity: next.gravity,
          });
        }

        const preset = (typeof args.preset === "string" ? args.preset : "mars") as SimTerrainPreset;
        const meta = presetMetaOf(preset);
        const terrain = normalizeTerrainConfig({
          preset,
          size_x_mm: args.size_x_mm ?? 20_000,
          size_y_mm: args.size_y_mm ?? 20_000,
          max_height_mm: args.max_height_mm ?? meta.defaultMaxHeightMm,
          grid: args.grid ?? 64,
          seed: args.seed ?? 42,
          friction: args.friction ?? meta.defaultFriction,
          color: args.color ?? meta.defaultColor,
          heights_u8_b64: args.heights_u8_b64,
          source_name: args.source_name,
        });
        const applyGravity = args.apply_gravity !== false && preset !== "custom";
        const gravity: [number, number, number] = applyGravity ? [0, 0, meta.defaultGravityZ] : config.gravity;
        const next = normalizeSimConfig({ ...config, terrain, gravity, floor: true });
        return ctx.commit(
          entry(simTab.id, SIM_COLLECTIONS.config, "main", next),
          `Set ${meta.label} terrain on ${simTab.name}`,
          {
            tab: { id: simTab.id, name: simTab.name },
            terrain: next.terrain,
            gravity: next.gravity,
            available_presets: TERRAIN_PRESETS.map((p) => p.preset),
          },
        );
      },
    },

    // 17. add_sim_camera — attach a MuJoCo <camera> to a robot link or world
    {
      name: "add_sim_camera",
      mutates: true,
      description:
        "Add or update a MuJoCo <camera> mounted on a robot body (e.g. rover mast, wrist, chassis) or in the world. Cameras are compiled into MJCF and OpenUSD and can be selected live as POV views in the Simulation viewport.",
      parameters: obj(
        {
          tab: SIM_TAB,
          id: str("Optional camera id to update"),
          name: str("Camera name (e.g. 'Front Mast Cam', 'Wrist RGB')"),
          body: str("Body or instance name to mount onto, or 'world' (default: primary robot root body)"),
          pos_mm: vec3("Local position [x, y, z] in mm on the target body (default [0, 0, 120])"),
          rot_deg: vec3("Euler XYZ orientation in degrees (default [90, 0, -90] looks along +X with +Z up)"),
          fovy: num("Vertical field of view in degrees (default 60)"),
          resolution: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2, description: "Optional [width, height] pixels (default [640, 480])" },
        },
        ["name"],
      ),
      async run(args) {
        const found = findSimTab(args.tab);
        if (!found.tab) return { ok: false, error: found.error };
        const simTab = found.tab;
        const { config } = readSimTab(simTab);
        const name = String(args.name).trim();
        const id = typeof args.id === "string" && args.id.trim() ? args.id.trim() : `cam_${mjcfName(name, "cam")}`;
        const cam: SimCamera = {
          id,
          name,
          ...(typeof args.body === "string" && args.body.trim() ? { body: args.body.trim() } : {}),
          pos_mm: Array.isArray(args.pos_mm) && args.pos_mm.length === 3 ? (args.pos_mm as [number, number, number]) : [0, 0, 120],
          ...(Array.isArray(args.rot_deg) && args.rot_deg.length === 3 ? { rot_deg: args.rot_deg as [number, number, number] } : {}),
          ...(typeof args.fovy === "number" ? { fovy: args.fovy } : {}),
          ...(Array.isArray(args.resolution) && args.resolution.length === 2 ? { resolution: args.resolution as [number, number] } : {}),
        };
        const list = [...(config.cameras ?? []).filter((c) => c.id !== id && c.name.toLowerCase() !== name.toLowerCase()), cam];
        const next = normalizeSimConfig({ ...config, cameras: list });
        return ctx.commit(entry(simTab.id, SIM_COLLECTIONS.config, "main", next), `Added camera ${name} on ${simTab.name}`, {
          tab: { id: simTab.id, name: simTab.name },
          camera: next.cameras?.find((c) => c.id === id) ?? cam,
          cameras: next.cameras ?? [],
        });
      },
    },

    // 18. add_sim_sensor — attach MuJoCo <sensor> (IMU, force/torque, touch, rangefinder, 2D LiDAR fan, frame, joint)
    {
      name: "add_sim_sensor",
      mutates: true,
      description:
        "Add or update a MuJoCo <sensor> on a robot body or joint: accelerometer, gyro, velocimeter, framepos, framequat, force, torque, touch, rangefinder (laser distance), lidar (2D multi-ray fan), jointpos, jointvel, or actuatorfrc. Sensor data streams live in SimStudio and returns in run_physics_sim / sim_step.",
      parameters: obj(
        {
          tab: SIM_TAB,
          id: str("Optional sensor id to update"),
          name: str("Sensor name (e.g. 'Chassis IMU', 'Front LiDAR', 'Gripper Touch')"),
          kind: {
            type: "string",
            enum: [
              "accelerometer", "gyro", "velocimeter", "framepos", "framequat",
              "force", "torque", "touch", "rangefinder", "lidar",
              "jointpos", "jointvel", "actuatorfrc",
            ],
            description: "MuJoCo sensor type",
          },
          body: str("Body or instance name to attach the sensor site onto (default: primary robot root body)"),
          joint: str("Joint/mate name for jointpos, jointvel, or actuatorfrc sensors"),
          pos_mm: vec3("Local site position [x, y, z] in mm on the target body"),
          rot_deg: vec3("Local site Euler XYZ orientation in degrees"),
          rays: num("For lidar: number of rays in the 2D fan (3..36, default 9)"),
          fov_deg: num("For lidar: horizontal field of view in degrees (10..360, default 120)"),
        },
        ["name", "kind"],
      ),
      async run(args) {
        const found = findSimTab(args.tab);
        if (!found.tab) return { ok: false, error: found.error };
        const simTab = found.tab;
        const { config } = readSimTab(simTab);
        const name = String(args.name).trim();
        const kind = String(args.kind) as SimSensorKind;
        const id = typeof args.id === "string" && args.id.trim() ? args.id.trim() : `sen_${mjcfName(name, "s")}`;
        const sen: SimSensor = {
          id,
          name,
          kind,
          ...(typeof args.body === "string" && args.body.trim() ? { body: args.body.trim() } : {}),
          ...(typeof args.joint === "string" && args.joint.trim() ? { joint: args.joint.trim() } : {}),
          ...(Array.isArray(args.pos_mm) && args.pos_mm.length === 3 ? { pos_mm: args.pos_mm as [number, number, number] } : {}),
          ...(Array.isArray(args.rot_deg) && args.rot_deg.length === 3 ? { rot_deg: args.rot_deg as [number, number, number] } : {}),
          ...(typeof args.rays === "number" ? { rays: args.rays } : {}),
          ...(typeof args.fov_deg === "number" ? { fov_deg: args.fov_deg } : {}),
        };
        const list = [...(config.sensors ?? []).filter((s) => s.id !== id && s.name.toLowerCase() !== name.toLowerCase()), sen];
        const next = normalizeSimConfig({ ...config, sensors: list });
        return ctx.commit(entry(simTab.id, SIM_COLLECTIONS.config, "main", next), `Added ${kind} sensor ${name} on ${simTab.name}`, {
          tab: { id: simTab.id, name: simTab.name },
          sensor: next.sensors?.find((s) => s.id === id) ?? sen,
          sensors: next.sensors ?? [],
        });
      },
    },

    // 19. remove_sim_sensor — remove a configured sensor or camera by id or name
    {
      name: "remove_sim_sensor",
      mutates: true,
      description: "Remove a configured sensor or camera from a Simulation tab by id or name.",
      parameters: obj(
        {
          tab: SIM_TAB,
          target: str("Sensor or camera id or name to remove"),
          kind: { type: "string", enum: ["sensor", "camera", "any"], description: "Restrict removal to 'sensor', 'camera', or 'any' (default)" },
        },
        ["target"],
      ),
      async run(args) {
        const found = findSimTab(args.tab);
        if (!found.tab) return { ok: false, error: found.error };
        const simTab = found.tab;
        const { config } = readSimTab(simTab);
        const key = String(args.target).trim().toLowerCase();
        const k = args.kind ?? "any";
        const prevS = config.sensors ?? [];
        const prevC = config.cameras ?? [];
        const sensors = k === "camera" ? prevS : prevS.filter((s) => s.id.toLowerCase() !== key && s.name.toLowerCase() !== key);
        const cameras = k === "sensor" ? prevC : prevC.filter((c) => c.id.toLowerCase() !== key && c.name.toLowerCase() !== key);
        if (sensors.length === prevS.length && cameras.length === prevC.length) {
          return { ok: false, error: `No sensor or camera matching ${show(args.target)} on ${simTab.name}.` };
        }
        const next = normalizeSimConfig({ ...config, sensors, cameras });
        return ctx.commit(entry(simTab.id, SIM_COLLECTIONS.config, "main", next), `Removed ${args.target} from ${simTab.name}`, {
          tab: { id: simTab.id, name: simTab.name },
          sensors: next.sensors ?? [],
          cameras: next.cameras ?? [],
        });
      },
    },

    // 20. export_usd — export OpenUSD (.usda / .usdz) with UsdPhysics & ArticulationRoot for NVIDIA Isaac Sim / Isaac Lab
    {
      name: "export_usd",
      mutates: false,
      description:
        "Compile a Simulation tab (robot articulation, rigid bodies, mass/inertia, joints, drives, cameras, scene props, and heightfield terrain) into standards-compliant OpenUSD (.usda or 64-byte-aligned .usdz) ready for NVIDIA Isaac Sim, Isaac Lab, and Omniverse.",
      parameters: obj({
        tab: SIM_TAB,
        format: { type: "string", enum: ["usda", "usdz"], description: "Return format: 'usda' (ASCII text, default) or 'usdz' (base64 64-byte-aligned package)" },
        include_content: { type: "boolean", description: "Include full .usda text or base64 .usdz payload in response (default true)" },
      }),
      async run(args) {
        const found = findSimTab(args.tab);
        if (!found.tab) return { ok: false, error: found.error };
        const simTab = found.tab;
        const { asmTab, asmData, config, error } = await linkedAssembly(simTab);
        if (error || !asmTab || !asmData) return { ok: false, error };
        const { props, programs } = readSimTab(simTab);

        const { partMeshes, solve, drives } = await gatherSimInputs(ctx, asmTab, asmData);
        const usd = compileAssemblyToUsd(asmData, partMeshes, config, props, programs, {
          robotName: asmTab.name,
          solve: solve ?? undefined,
          drives,
          simreadyRefs: extractSimReadyRefs(host.doc(), asmData),
        });
        const format = args.format === "usdz" ? "usdz" : "usda";
        const includeContent = args.include_content !== false;
        return {
          ok: true,
          tab: { id: simTab.id, name: simTab.name },
          format,
          filename: `${usd.stem}.${format}`,
          stats: usd.stats,
          ...(includeContent && format === "usda" ? { usda: usd.usda } : {}),
          ...(includeContent && format === "usdz" ? { usdz_base64: encodeU8Base64(usd.usdz) } : {}),
        };
      },
    },

    // 21. create_factory_cell — 1-call industrial pick-and-place workcell preset (conveyor, bin, pallet, workpieces)
    {
      name: "create_factory_cell",
      mutates: true,
      description:
        "Populate a Simulation tab with a ready-to-run industrial factory cell: motorized infeed conveyor belt (with real tangential belt physics), hollow outfeed parts bin, EUR pallet, worktable, and dynamic workpieces.",
      parameters: obj({
        tab: SIM_TAB,
        belt_speed: num("Conveyor belt speed in m/s along +X (default 0.35)"),
        workpiece_count: num("Number of dynamic workpiece boxes placed on the conveyor (1..6, default 3)"),
        clear_existing_props: { type: "boolean", description: "Remove existing props first (default false)" },
      }),
      async run(args) {
        const found = findSimTab(args.tab);
        if (!found.tab) return { ok: false, error: found.error };
        const simTab = found.tab;
        const { props: existingProps } = readSimTab(simTab);
        const beltSpeed = typeof args.belt_speed === "number" && Number.isFinite(args.belt_speed) ? args.belt_speed : 0.35;
        const wpCount = Math.max(1, Math.min(6, Math.round(typeof args.workpiece_count === "number" ? args.workpiece_count : 3)));
        const ops: Op[] = [];
        if (args.clear_existing_props === true) {
          for (const p of existingProps) {
            ops.push(entry(simTab.id, SIM_COLLECTIONS.props, p.id, null));
          }
        }
        const factoryProps: SimProp[] = [
          { id: "fc_conveyor", name: "Infeed Conveyor", shape: "conveyor", size: [1600, 420, 650], pos: [-300, 520, 0], dynamic: false, belt_speed: beltSpeed, color: "#3f4b5b" },
          { id: "fc_bin", name: "Outfeed Bin", shape: "bin", size: [420, 340, 220], pos: [520, -420, 0], dynamic: false, color: "#2c6e91" },
          { id: "fc_pallet", name: "Staging Pallet", shape: "pallet", size: [800, 600, 140], pos: [-650, -520, 0], dynamic: false, color: "#b0895a" },
          { id: "fc_wall_back", name: "Cell Guard Wall", shape: "wall", size: [2600, 60, 1400], pos: [0, 950, 0], dynamic: false, color: "#5c6675" },
        ];
        for (let i = 0; i < wpCount; i++) {
          factoryProps.push({
            id: `fc_part_${i + 1}`,
            name: `Workpiece ${i + 1}`,
            shape: "box",
            size: [80, 80, 80],
            pos: [-850 + i * 260, 520, 650 + 42],
            dynamic: true,
            mass_kg: 0.35,
            color: i % 2 === 0 ? "#e07a5f" : "#e6b450",
          });
        }
        for (const p of factoryProps) {
          ops.push(entry(simTab.id, SIM_COLLECTIONS.props, p.id, p));
        }
        return ctx.commit(batch(ops), `Created factory cell on ${simTab.name}`, {
          tab: { id: simTab.id, name: simTab.name },
          props_added: factoryProps.map((p) => ({ id: p.id, name: p.name, shape: p.shape, dynamic: p.dynamic })),
          belt_speed_mps: beltSpeed,
        });
      },
    },

    // 22. export_rl_bundle — generate Gymnasium + Stable-Baselines3 PPO + JAX MJX RL experiment files
    {
      name: "export_rl_bundle",
      mutates: false,
      description:
        "Generate a complete Reinforcement Learning (RL) experiment bundle for a Simulation tab: Gymnasium Env (`env.py` with domain randomization), Stable-Baselines3 PPO trainer (`train_ppo.py`), GPU-parallel MuJoCo MJX/JAX starter (`train_mjx.py`), `README.md`, and MJCF model.",
      parameters: obj({
        tab: SIM_TAB,
        task_hint: { type: "string", enum: ["locomotion", "manipulation"], description: "Reward template focus ('locomotion' or 'manipulation'; auto-detected if omitted)" },
        include_files: { type: "boolean", description: "Include generated Python/Markdown file contents in response (default true)" },
      }),
      async run(args) {
        const found = findSimTab(args.tab);
        if (!found.tab) return { ok: false, error: found.error };
        const simTab = found.tab;
        const { asmTab, asmData, config, error } = await linkedAssembly(simTab);
        if (error || !asmTab || !asmData) return { ok: false, error };
        const { props, programs } = readSimTab(simTab);
        const compiled = await compileAssemblyForSim(ctx, asmTab, asmData, config, props, programs);
        const bundle = generateRlBundle(compiled, {
          robotName: asmTab.name,
          taskHint: typeof args.task_hint === "string" ? args.task_hint : undefined,
        });
        return {
          ok: true,
          tab: { id: simTab.id, name: simTab.name },
          stem: bundle.stem,
          summary: bundle.summary,
          files: Object.keys(bundle.textFiles),
          mesh_count: Object.keys(bundle.binaryFiles).length,
          ...(args.include_files !== false
            ? {
                env_py: bundle.textFiles["env.py"],
                train_ppo_py: bundle.textFiles["train_ppo.py"],
                train_mjx_py: bundle.textFiles["train_mjx.py"],
                readme_md: bundle.textFiles["README.md"],
              }
            : {}),
        };
      },
    },

    // 23. sim_session_start — start a stateful closed-loop MuJoCo RL / control session
    {
      name: "sim_session_start",
      mutates: false,
      description:
        "Start a live stateful MuJoCo physics session for closed-loop control, RL policy evaluation, or interactive stepping via `sim_step` and `sim_reset`. Returns `session_id`, actuator metadata, sensor names, and initial observation.",
      parameters: obj({
        tab: SIM_TAB,
      }),
      async run(args) {
        if (!ctx.host.simRunner?.startSession) {
          return { ok: false, error: "Stateful simulation sessions are not enabled on this host (available via the Thrivima MCP server)." };
        }
        const found = findSimTab(args.tab);
        if (!found.tab) return { ok: false, error: found.error };
        const simTab = found.tab;
        const { asmTab, asmData, config, error } = await linkedAssembly(simTab);
        if (error || !asmTab || !asmData) return { ok: false, error };
        const { props, programs } = readSimTab(simTab);
        const compiled = await compileAssemblyForSim(ctx, asmTab, asmData, config, props, programs);
        const started = await ctx.host.simRunner.startSession(compiled);
        return { ok: true, tab: { id: simTab.id, name: simTab.name }, ...started };
      },
    },

    // 24. sim_step — step a live MuJoCo session with actuator commands and return observation
    {
      name: "sim_step",
      mutates: false,
      description:
        "Step a live MuJoCo session started by `sim_session_start`. Provide either `ctrl` (full actuator vector) or `actions` (named `{ actuator_or_joint: value }` map) and `steps` (default 10). Returns updated `qpos`, `qvel`, named `sensors`, `body_poses`, and contacts.",
      parameters: obj(
        {
          session_id: str("Session ID returned by sim_session_start"),
          ctrl: { type: "array", items: { type: "number" }, description: "Full actuator control vector (SI)" },
          actions: { type: "object", additionalProperties: { type: "number" }, description: "Named actuator or joint -> control value map" },
          steps: num("Number of MuJoCo physics substeps to execute (1..1000, default 10)"),
        },
        ["session_id"],
      ),
      async run(args) {
        if (!ctx.host.simRunner?.stepSession) {
          return { ok: false, error: "Stateful simulation stepping is not enabled on this host." };
        }
        const obs = await ctx.host.simRunner.stepSession({
          session_id: String(args.session_id),
          ...(Array.isArray(args.ctrl) ? { ctrl: args.ctrl as number[] } : {}),
          ...(args.actions && typeof args.actions === "object" ? { actions: args.actions as Record<string, number> } : {}),
          ...(typeof args.steps === "number" ? { steps: args.steps } : {}),
        });
        return { ok: true, ...obs };
      },
    },

    // 25. sim_reset — reset a live MuJoCo session with optional domain randomization
    {
      name: "sim_reset",
      mutates: false,
      description:
        "Reset a live MuJoCo session to keyframe 0, optionally applying RL domain randomization (`mass_scale`, `friction_scale`, `gravity_jitter`, `qpos_noise`, `seed`). Pass `close: true` to free the session.",
      parameters: obj(
        {
          session_id: str("Session ID returned by sim_session_start"),
          mass_scale: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2, description: "Optional [min, max] body mass multiplier (e.g. [0.85, 1.15])" },
          friction_scale: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2, description: "Optional [min, max] geom friction multiplier (e.g. [0.75, 1.25])" },
          gravity_jitter: num("Optional +/- m/s^2 gravity perturbation"),
          qpos_noise: num("Optional Gaussian/uniform initial qpos jitter magnitude"),
          seed: num("Optional deterministic RNG seed"),
          close: { type: "boolean", description: "Close and free this session instead of resetting" },
        },
        ["session_id"],
      ),
      async run(args) {
        if (args.close === true) {
          if (!ctx.host.simRunner?.closeSession) return { ok: false, error: "Stateful sessions unavailable." };
          await ctx.host.simRunner.closeSession(String(args.session_id));
          return { ok: true, session_id: String(args.session_id), closed: true };
        }
        if (!ctx.host.simRunner?.resetSession) {
          return { ok: false, error: "Stateful simulation reset is not enabled on this host." };
        }
        const randomize: SimSessionRandomize = {};
        if (Array.isArray(args.mass_scale) && args.mass_scale.length === 2) randomize.mass_scale = [Number(args.mass_scale[0]), Number(args.mass_scale[1])];
        if (Array.isArray(args.friction_scale) && args.friction_scale.length === 2) randomize.friction_scale = [Number(args.friction_scale[0]), Number(args.friction_scale[1])];
        if (typeof args.gravity_jitter === "number") randomize.gravity_jitter = args.gravity_jitter;
        if (typeof args.qpos_noise === "number") randomize.qpos_noise = args.qpos_noise;
        if (typeof args.seed === "number") randomize.seed = args.seed;
        const hasRand = Object.keys(randomize).length > 0;
        const obs = await ctx.host.simRunner.resetSession({
          session_id: String(args.session_id),
          ...(hasRand ? { randomize } : {}),
        });
        return { ok: true, randomized: hasRand, ...obs };
      },
    },

    // 26. add_sim_cable — add a flexible MuJoCo cable/hose/tendon (<tendon><spatial> or physical capsule chain)
    {
      name: "add_sim_cable",
      mutates: true,
      description:
        "Add a flexible cable, wire harness, tether, or hose to a MuJoCo Simulation tab. Supports 'tendon' mode (fast elastic/slack spatial tendon between robot bodies or world anchors) and 'chain' mode (multi-segment articulated capsule chain that physically sags under gravity, swings, and collides).",
      parameters: obj(
        {
          tab: SIM_TAB,
          id: str("Optional cable id to update"),
          name: str("Cable name (e.g. 'Power Tether', 'Arm Umbilical Hose')"),
          mode: { type: "string", enum: ["tendon", "chain"], description: "'tendon' (default) or 'chain' (sagging physical capsule segments)" },
          anchors: {
            type: "array",
            minItems: 2,
            description: "Ordered anchor points on robot bodies or 'world'",
            items: obj(
              {
                body: str("Body or instance name, or 'world' (default 'world')"),
                pos_mm: vec3("Local anchor coordinates [x, y, z] in mm"),
              },
              ["pos_mm"],
            ),
          },
          diameter_mm: num("Cable outer diameter in mm (default 8)"),
          slack_ratio: num("Rest length / straight-line distance multiplier (default 1.05 for tendon, 1.15 for chain)"),
          stiffness: num("Elastic stiffness N/m (default 80)"),
          damping: num("Damping N·s/m (default 2)"),
          segments: num("For mode 'chain': number of capsule segments 4..20 (default 8)"),
          color: str("Hex colour (default '#1f2937')"),
        },
        ["name", "anchors"],
      ),
      async run(args) {
        const found = findSimTab(args.tab);
        if (!found.tab) return { ok: false, error: found.error };
        const simTab = found.tab;
        const { config } = readSimTab(simTab);
        const name = String(args.name).trim();
        const id = typeof args.id === "string" && args.id.trim() ? args.id.trim() : `cab_${mjcfName(name, "c")}`;
        const anchors = (args.anchors as SimCableAnchor[]).map((a) => ({
          ...(a.body ? { body: String(a.body).trim() } : {}),
          pos_mm: [Number(a.pos_mm[0]), Number(a.pos_mm[1]), Number(a.pos_mm[2])] as [number, number, number],
        }));
        const cab: SimCable = {
          id,
          name,
          mode: args.mode === "chain" ? "chain" : "tendon",
          anchors,
          ...(typeof args.diameter_mm === "number" ? { diameter_mm: args.diameter_mm } : {}),
          ...(typeof args.slack_ratio === "number" ? { slack_ratio: args.slack_ratio } : {}),
          ...(typeof args.stiffness === "number" ? { stiffness: args.stiffness } : {}),
          ...(typeof args.damping === "number" ? { damping: args.damping } : {}),
          ...(typeof args.segments === "number" ? { segments: args.segments } : {}),
          ...(typeof args.color === "string" && args.color.trim() ? { color: args.color.trim() } : {}),
        };
        const list = [...(config.cables ?? []).filter((c) => c.id !== id && c.name.toLowerCase() !== name.toLowerCase()), cab];
        const next = normalizeSimConfig({ ...config, cables: list });
        return ctx.commit(entry(simTab.id, SIM_COLLECTIONS.config, "main", next), `Added ${cab.mode} cable ${name} on ${simTab.name}`, {
          tab: { id: simTab.id, name: simTab.name },
          cable: next.cables?.find((c) => c.id === id) ?? cab,
          cables: next.cables ?? [],
        });
      },
    },

    // 27. remove_sim_cable — remove a simulation cable/tendon by id or name
    {
      name: "remove_sim_cable",
      mutates: true,
      description: "Remove a flexible cable or spatial tendon from a Simulation tab by id or name.",
      parameters: obj({ tab: SIM_TAB, target: str("Cable id or name to remove") }, ["target"]),
      async run(args) {
        const found = findSimTab(args.tab);
        if (!found.tab) return { ok: false, error: found.error };
        const simTab = found.tab;
        const { config } = readSimTab(simTab);
        const key = String(args.target).trim().toLowerCase();
        const prev = config.cables ?? [];
        const cables = prev.filter((c) => c.id.toLowerCase() !== key && c.name.toLowerCase() !== key);
        if (cables.length === prev.length) {
          return { ok: false, error: `No cable matching ${show(args.target)} on ${simTab.name}.` };
        }
        const next = normalizeSimConfig({ ...config, cables });
        return ctx.commit(entry(simTab.id, SIM_COLLECTIONS.config, "main", next), `Removed cable ${args.target} from ${simTab.name}`, {
          tab: { id: simTab.id, name: simTab.name },
          cables: next.cables ?? [],
        });
      },
    },

    // 28. build_play_scene
    {
      name: "build_play_scene",
      description:
        "Build the optional interactive \"Try it\" scene of an assembly: a furnished room with real MuJoCo physics where the user pushes the model along, turns it to watch the gears, and drags parts. ONLY when the user asks to play with, push, try or show off the model. One call does it all: makes or updates the Simulation tab, leaves the joints free (no motors), sizes the scenery to the model, then rolls it down a gentle slope to check that it moves, and reports what moved. The model needs revolute mates, and gear/belt/linear relations for what turns together. To flap or walk, use a crank pin and rod joined by revolute mates: closed linkages are simulated.",
      parameters: obj({
        assembly: str("Assembly tab id or name (default the only Assembly tab)"),
        tab: str("Simulation tab to turn into a scene (default this assembly's own, else a new one)"),
        title: str('Shown over the scene, e.g. "Winged unicorn"'),
        hint: str('One short line for the user, e.g. "Push it and the wings flap"'),
        theme: { type: "string", enum: [...SIM_SCENE_THEMES], description: 'Room and scenery (default "playroom")' },
        forward: { type: "string", enum: Object.keys(FORWARD), description: "Way the model faces (default square to its wheel axles)" },
        push_speed: { type: "number", minimum: 0.05, maximum: 10, description: "Speed a push brings it to, m/s (default 0.6)" },
        spin_joint: str("Joint that turns to show the gears: a wheel axle or crank mate (default the one that drives the most)"),
        spin_rpm: { type: "number", minimum: 1, maximum: 600, description: "Its speed (default 40)" },
        see_through: { type: "array", items: { type: "string" }, description: "Instances drawn see-through while the gears are shown, e.g. the body shell" },
        motors: { type: "boolean", description: "True keeps a servo on every joint. Default false: only joints with a program are powered" },
        props: {
          type: "array",
          maxItems: 24,
          description: "Scenery for this request, replacing the tab's props (default the theme's own). mm, Z-up, floor at z = 0; the model stands at its assembly position",
          items: obj({
            name: str("Name"),
            shape: { type: "string", enum: [...PROP_SHAPES] },
            size: vec3("[lx, ly, lz]; cylinder [d, d, h]; sphere [d, d, d]"),
            pos: vec3("Centre; for ramp and table the middle of the base"),
            rot_deg: vec3("Euler XYZ"),
            dynamic: { type: "boolean", description: "Can be knocked about" },
            mass_kg: { type: "number", exclusiveMinimum: 0 },
            color: str("Hex"),
          }, ["shape", "size", "pos"]),
        },
      }),
      mutates: true,
      async run(args) {
        const doc = host.doc();
        const text = (k: string) => (typeof args[k] === "string" && (args[k] as string).trim() ? (args[k] as string).trim() : undefined);

        // The tab: the one named, else the assembly's own simulation, else a new one.
        let simTab: Tab | undefined;
        if (text("tab")) {
          const found = findSimTab(args.tab);
          if (!found.tab) return { ok: false, error: found.error! };
          simTab = found.tab;
        }
        const linkedId = simTab ? readSimTab(simTab).config.assembly_tab : "";
        const { tab: asm, error } = ctx.findTab(doc, args.assembly ?? (linkedId || undefined), "assembly");
        if (!asm) return { ok: false, error: `assembly: ${error}` };
        simTab ??= orderedTabs(doc).find((t) => t.kind.type === "sim" && readSimTab(t).config.assembly_tab === asm.id);
        const { data: asmData, error: asmError } = await ctx.liveAsm(asm.id);
        if (!asmData) return { ok: false, error: `assembly: ${asmError}` };
        const before = readSimTab(simTab);
        const was = before.scene;

        // A first compile, to learn the model's mass, size and joints.
        const motors = args.motors === true;
        const base = normalizeSimConfig(
          { assembly_tab: asm.id, floating_base: true, floor: true, unmated_mode: "fixed", passive: !motors, self_collision: false },
          simTab ? before.config : undefined,
        );
        const probe = await compileAssemblyForSim(ctx, asm, asmData, base, [], before.programs);
        const model = probe.bodyMap.filter((b) => !b.isProp);
        if (!model.length) return { ok: false, error: `${asm.name} has no solid parts to put in a scene.` };
        const moving = probe.jointMap.filter((j) => j.kind !== "fixed");
        if (!moving.length) {
          return { ok: false, error: `Nothing in ${asm.name} can move: give it revolute mates (wheels, cranks) with add_mate, and gear or linear relations with add_relation for what moves together, then build the scene.` };
        }
        const extent = await assemblyExtent(ctx, asmData);
        const mass = model.reduce((sum, b) => sum + b.mass_kg, 0);

        const forward = typeof args.forward === "string" ? FORWARD[args.forward] : (was?.forward ?? guessForward(probe, extent));
        let spin = was?.spin_joint && moving.some((j) => j.mateId === was.spin_joint) ? was.spin_joint : guessSpinJoint(probe.jointMap)?.mateId;
        if (text("spin_joint")) {
          const r = resolveJointMate(asmData, text("spin_joint")!);
          if (!r.mate) return { ok: false, error: `spin_joint: ${r.error}` };
          if (!moving.some((j) => j.mateId === r.mate!.id)) return { ok: false, error: `spin_joint: ${r.mate.name} does not move in the simulation.` };
          spin = r.mate.id;
        }
        let seeThrough = was?.see_through;
        if (Array.isArray(args.see_through)) {
          seeThrough = [];
          for (const key of args.see_through) {
            const { item, error: e } = ctx.byIdOrName(asmData.instances, key, "instance");
            if (!item) return { ok: false, error: `see_through: ${e}` };
            seeThrough.push(item.id);
          }
        }
        const scene = normalizeSimScene({
          title: text("title") ?? was?.title ?? asm.name,
          hint: text("hint") ?? was?.hint,
          theme: args.theme ?? was?.theme,
          forward,
          push_speed: args.push_speed ?? was?.push_speed,
          spin_joint: spin,
          spin_rpm: args.spin_rpm ?? was?.spin_rpm,
          see_through: seeThrough,
        })!;

        // A new theme brings its own scenery; otherwise what is already in the scene stays.
        const given = Array.isArray(args.props) ? (args.props as Partial<SimProp>[]) : null;
        const bad = given?.findIndex((p) => !p.size?.every((v) => Number.isFinite(v) && v > 0) || !p.pos?.every(Number.isFinite)) ?? -1;
        if (bad >= 0) return { ok: false, error: `props[${bad}]: size must be three positive numbers and pos three numbers, in mm.` };
        const redo = !!given || !was || (args.theme !== undefined && args.theme !== was.theme);
        const props: SimProp[] = redo
          ? (given ?? sceneryFor(scene.theme, extent, scene.forward, mass)).map((p, i) => ({
              ...(p as SimProp),
              id: host.newId("prop"),
              name: p.name?.trim() || `Prop ${i + 1}`,
              dynamic: Boolean(p.dynamic),
            }))
          : before.props;

        const config = normalizeSimConfig(motors ? {} : freeJoint(mass, extent), base);
        const compiled = await compileAssemblyForSim(ctx, asm, asmData, config, props, before.programs);

        const ops: Op[] = [];
        const tabs = orderedTabs(doc);
        const id = simTab?.id ?? host.newId("sim");
        let name = simTab?.name;
        if (!simTab) {
          const taken = new Set(tabs.map((t) => t.name.toLowerCase()));
          name = `Try ${scene.title}`;
          for (let n = 2; taken.has(name.toLowerCase()); n++) name = `Try ${scene.title} ${n}`;
          ops.push({
            op: "create_tab",
            tab: {
              id, name, order: host.orderKeyBetween(tabs.at(-1)?.order ?? null, null),
              kind: {
                type: "sim",
                collections: {
                  [SIM_COLLECTIONS.config]: { main: config },
                  [SIM_COLLECTIONS.scene]: { main: scene },
                  [SIM_COLLECTIONS.props]: Object.fromEntries(props.map((p) => [p.id, p])),
                },
              },
            },
          });
        } else {
          ops.push(entry(id, SIM_COLLECTIONS.config, "main", config), entry(id, SIM_COLLECTIONS.scene, "main", scene));
          if (redo) {
            ops.push(...before.props.map((p) => entry(id, SIM_COLLECTIONS.props, p.id, null)));
            ops.push(...props.map((p) => entry(id, SIM_COLLECTIONS.props, p.id, p)));
          }
        }

        // Rolling down a slight slope is a push by gravity: it needs no new kind of run, and shows a jammed train at once.
        let test: Record<string, unknown> | undefined;
        if (host.simRunner) {
          const slope = (6 * Math.PI) / 180;
          const g = Math.hypot(...config.gravity) || 9.81;
          const tilted = { ...config, gravity: [g * Math.sin(slope) * scene.forward[0], g * Math.sin(slope) * scene.forward[1], -g * Math.cos(slope)] as [number, number, number] };
          try {
            const rolling = await compileAssemblyForSim(ctx, asm, asmData, tilted, [], before.programs);
            const out = await host.simRunner.run({ ...rolling, duration: 1.5, programs: before.programs });
            const report = pushReport(out, rolling, scene.forward);
            test = {
              ...report,
              ...(out.diverged ? { unstable: out.diagnostic ?? true } : {}),
              ...(report.tipped_over
                ? { fix: "It falls over when pushed: widen the wheelbase or lower the weight." }
                : report.rolled_mm < 20
                  ? { fix: "It hardly rolls: check that the wheels are the lowest parts, turn on revolute mates without limits, and that forward is right." }
                  : report.still_joints.length
                    ? { fix: `These joints stay still when it rolls: ${report.still_joints.join(", ")}. Couple them to the wheels with add_relation if they should move.` }
                    : {}),
            };
          } catch (e) {
            test = { error: e instanceof Error ? e.message : String(e) };
          }
        }

        return ctx.commit(batch(ops), `Built the Try it scene ${scene.title}`, {
          tab: { id, name, type: "sim" },
          scene: { ...scene, ...(spin ? { spin_joint: moving.find((j) => j.mateId === spin)?.mateName ?? spin } : {}) },
          mass_kg: r3(mass),
          joints: moving.map((j) => ({ name: j.mateName, ...(j.mimic ? { follows: moving.find((o) => o.jointName === j.mimic!.leaderJoint)?.mateName, ratio: r3(j.mimic.multiplier) } : {}) })),
          props: props.length,
          ...(test ? { roll_test: test } : {}),
          ...(compiled.warnings.length ? { warnings: compiled.warnings } : {}),
          next: "The scene opens in the Simulation tab under Try it.",
        });
      },
    },
  ];

  return tools;
}

const FORWARD: Record<string, [number, number]> = { "+x": [1, 0], "-x": [-1, 0], "+y": [0, 1], "-y": [0, -1] };

/** Bounding box of the visible assembly where it is modelled, mm. */
async function assemblyExtent(ctx: SimToolContext, asmData: AssemblyData): Promise<ModelExtent> {
  const solved = ctx.host.assembly ? ctx.solve(asmData) : { error: "no solver" };
  const e: ModelExtent = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (const inst of Object.values(asmData.instances)) {
    if (inst.suppressed) continue;
    const box = (await ctx.partBody(inst)).body?.bbox;
    if (!box) continue;
    const m = ("error" in solved ? null : solved.transforms[inst.id]) ?? inst.transform;
    for (const x of [box.min[0], box.max[0]]) for (const y of [box.min[1], box.max[1]]) for (const z of [box.min[2], box.max[2]]) {
      for (let i = 0; i < 3; i++) {
        const v = m[i * 4] * x + m[i * 4 + 1] * y + m[i * 4 + 2] * z + m[i * 4 + 3];
        e.min[i] = Math.min(e.min[i], v);
        e.max[i] = Math.max(e.max[i], v);
      }
    }
  }
  return Number.isFinite(e.min[0]) ? e : { min: [-50, -50, 0], max: [50, 50, 100] };
}
