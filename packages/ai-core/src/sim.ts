/**
 * Pure-TypeScript physics simulation data model, inertia integrator, binary STL
 * writer, trajectory evaluator, prop geometry builder, and enhanced MuJoCo
 * MJCF compiler for Thrivima `sim` tabs.
 *
 * Zero external runtime dependencies: shared across the web app, in-app AI
 * assistant, and MCP server (Node & browser).
 *
 * Conventions:
 * - Document/CAD coordinates are millimetres (mm), Z-up, row-major 4×4 `M16`.
 * - MuJoCo XML & binary STLs are SI: metres, radians, kg, kg·m², N, N·m.
 * - Inertias are explicit (`inertiafromgeom="false"`) and strictly sanitised
 *   (mass ≥ 1e-4 kg, principal moments ≥ 1e-7 kg·m², triangle-inequality valid)
 *   so MuJoCo never rejects thin, flat, or open CAD meshes.
 */
import {
  applyM,
  assemblyData,
  connectorMatrix,
  cross,
  IDENT,
  invRigid,
  mulM,
  norm,
  orthoX,
  rotateM,
  type AssemblyData,
  type AssemblySolve,
  type Box,
  type Connector,
  type Instance,
  type M16,
  type Mate,
} from "./assembly";
import { findMaterial, MATERIALS } from "./materials";
import { rigidInverse } from "./importPlan";
import { jointCouplings } from "./pathDrive";
import type { Drive } from "./library/drivetrain/kinematics";
import {
  generateTerrainGrid,
  normalizeTerrainConfig,
  presetMetaOf,
  writeMuJoCoHfield,
  type SimTerrainConfig,
} from "./simTerrain";
import type { Document, Feature, PartStudio, Tab, Vec3 } from "./types";

// ------------------------------------------------------------------ constants & collections

export const SIM_COLLECTIONS = {
  config: "config",
  props: "props",
  programs: "programs",
  runs: "runs",
  /** The optional "Try it" scene: one entry, `main`; absent unless someone asked for one. */
  scene: "scene",
} as const;

export const SIM_MIN_MASS_KG = 1e-4;
export const SIM_MIN_INERTIA_KG_M2 = 1e-7;
export const SIM_DEFAULT_DENSITY_G_CM3 = 1.24; // PLA
export const SIM_MAX_TELEMETRY_SAMPLES = 120;
export const SIM_MJCF_MAX_FACES = 200_000;

const DEFAULT_ROTARY_EFFORT = 10; // N·m
const DEFAULT_ROTARY_VELOCITY = 10; // rad/s
const DEFAULT_PRISMATIC_EFFORT = 100; // N
const DEFAULT_PRISMATIC_VELOCITY = 0.5; // m/s
const DEFAULT_PRISMATIC_RANGE = 1.0; // m

// ------------------------------------------------------------------ data types (mirrors @graphicad/protocol)

export type SimCollisionMode = "mesh" | "box" | "auto";
export type SimUnmatedMode = "auto" | "fixed" | "free";
export type SimPropShape = "box" | "cylinder" | "sphere" | "ramp" | "table" | "conveyor" | "bin" | "pallet" | "wall";
export type SimActuatorMode = "position" | "velocity" | "torque";
export type SimProgramUnit = "deg" | "mm" | "rad" | "m" | "deg/s" | "mm/s" | "rad/s" | "m/s" | "nm" | "n";
export type SimDriveKind = "differential" | "skid_steer" | "ackermann" | "mecanum";
export type SimKeyAction = "velocity" | "position_step" | "toggle";
export type SimSensorKind =
  | "accelerometer"
  | "gyro"
  | "velocimeter"
  | "framepos"
  | "framequat"
  | "force"
  | "torque"
  | "touch"
  | "rangefinder"
  | "lidar"
  | "jointpos"
  | "jointvel"
  | "actuatorfrc";

/** Robot-mounted or world-mounted MuJoCo `<camera>` definition. */
export interface SimCamera {
  id: string;
  name: string;
  /** Target body name, instance name, or `"world"` (default: primary robot root body). */
  body?: string;
  /** Local offset in mm on the target body (default `[0, 0, 120]`). */
  pos_mm: [number, number, number];
  /** Euler XYZ orientation in degrees (MuJoCo camera looks down local `-Z`, up is `+Y`; default `[90, 0, -90]` looks along `+X` with `+Z` up). */
  rot_deg?: [number, number, number];
  /** Vertical field of view in degrees (default `60`). */
  fovy?: number;
  /** Optional RGB render resolution `[width, height]` (default `[640, 480]`). */
  resolution?: [number, number];
}

/** MuJoCo `<sensor>` definition (IMU, force/torque, touch, rangefinder, 2D LiDAR fan, frame, joint). */
export interface SimSensor {
  id: string;
  name: string;
  kind: SimSensorKind;
  /** Target body name, instance name, or `"world"` (default: primary robot root body). */
  body?: string;
  /** Target joint/mate name for joint/actuator sensors. */
  joint?: string;
  /** Local site offset in mm on target body (default `[0, 0, 0]`). */
  pos_mm?: [number, number, number];
  /** Local site Euler XYZ orientation in degrees (for rangefinder/lidar, local `+Z` is the ray axis!). */
  rot_deg?: [number, number, number];
  /** For `lidar`: number of rays in the horizontal fan (3..36, default `9`). */
  rays?: number;
  /** For `lidar`: total horizontal field-of-view in degrees (10..360, default `120`). */
  fov_deg?: number;
}

/** Custom mobile base drive binding on ANY assembly (without rebuilding from stock library parts). */
export interface SimMobileDriveConfig {
  kind: SimDriveKind;
  /** Left-side wheel joint names or mate IDs. */
  left_wheels: string[];
  /** Right-side wheel joint names or mate IDs. */
  right_wheels: string[];
  /** Optional Ackermann steering hinge joint names or mate IDs. */
  steer_joints?: string[];
  /** Maximum wheel angular velocity in rad/s (default 8). */
  max_speed?: number;
  /** Turn-rate scale factor 0.1..2.0 (default 0.75) or max steer angle in rad for Ackermann (default 0.5). */
  turn_rate?: number;
  /** Invert W/S forward direction (useful when CAD rover faces -Y or -X). */
  invert_forward?: boolean;
  /** Invert A/D left-right turn direction. */
  invert_turn?: boolean;
}

/** Custom keyboard-to-joint teleoperation binding (arms, grippers, gimbals, lifts, wheels). */
export interface SimKeyBinding {
  id: string;
  /** Joint name or mate ID. */
  joint: string;
  /** KeyboardEvent.code (e.g. "KeyI", "ArrowUp", "Space"). */
  positive_key: string;
  /** Optional negative/reverse KeyboardEvent.code (e.g. "KeyK", "ArrowDown"). */
  negative_key?: string;
  /** "velocity" holds velocity while pressed, "position_step" jogs position target, "toggle" flips between low_value and value. */
  action: SimKeyAction;
  /** Target speed (rad/s or m/s), step size per tick (rad or m), or toggle-on value. */
  value: number;
  /** Optional toggle-off value (default 0). */
  low_value?: number;
  /** Optional UI label (e.g. "Gripper", "Arm Pitch"). */
  label?: string;
}

/** Anchor point on a robot body (or `"world"`) for a MuJoCo cable/tendon. */
export interface SimCableAnchor {
  /** Target body/instance name, or `"world"` (default `"world"`). */
  body?: string;
  /** Local anchor position in mm on target body. */
  pos_mm: [number, number, number];
}

/** MuJoCo flexible cable, tether, hose, or spatial tendon (`<tendon><spatial>` or articulated capsule chain). */
export interface SimCable {
  id: string;
  name: string;
  /** `"tendon"` (fast spatial tendon with slack & elasticity, default) or `"chain"` (physically sagging/colliding capsule chain). */
  mode?: "tendon" | "chain";
  /** Ordered anchor points (at least 2). */
  anchors: SimCableAnchor[];
  /** Cable outer diameter in mm (default `8`). */
  diameter_mm?: number;
  /** Slack multiplier applied to straight-line anchor distance (e.g. `1.15` = 15% slack, default `1.05`). */
  slack_ratio?: number;
  /** Elastic stiffness N/m (default `80`). */
  stiffness?: number;
  /** Damping N·s/m (default `2`). */
  damping?: number;
  /** For `mode: "chain"`: number of physical capsule segments (4..20, default `8`). */
  segments?: number;
  /** Hex colour (default `"#1f2937"`). */
  color?: string;
}

export interface SimConfig {
  /** ID of the linked Assembly tab. */
  assembly_tab: string;
  /** Gravity vector in m/s² (default `[0, 0, -9.81]`). */
  gravity: [number, number, number];
  /** Physics integrator timestep in seconds (default `0.002`, clamped `0.0005..0.02`). */
  timestep: number;
  /** Solver iterations per step (default `50`). */
  iterations: number;
  /** True gives the root link a `<freejoint/>` (auto-true if the assembly has a mobile drive). */
  floating_base: boolean;
  /** Include a ground floor plane at z = 0 (default `true`). */
  floor: boolean;
  /** Floor friction `[sliding, torsional, rolling]` (default `[1.0, 0.005, 0.0001]`). */
  floor_friction: [number, number, number];
  /** Default joint damping (N·m·s/rad or N·s/m, default `0.2`). */
  joint_damping: number;
  /** Default joint armature / rotor inertia (kg·m² or kg, default `0.01`). */
  joint_armature: number;
  /** Collision geometry mode: `"mesh"`, `"box"`, or `"auto"` (default `"auto"`). */
  collision_mode: SimCollisionMode;
  /** How disconnected unmated parts behave: `"auto"` (free up to 24 roots, fixed above), `"fixed"`, or `"free"`. */
  unmated_mode?: SimUnmatedMode;
  /** Default simulation duration in seconds (default `4.0`). */
  duration: number;
  /** Optional custom mobile drive configuration for keyboard & velocity teleop on any assembly. */
  drive_config?: SimMobileDriveConfig | null;
  /** Optional custom keyboard-to-joint teleoperation bindings. */
  keybindings?: SimKeyBinding[];
  /** Optional interactive MuJoCo heightfield terrain (Mars, Lunar, Hills, Ramps, or imported STL/OBJ/DEM). */
  terrain?: SimTerrainConfig | null;
  /** Optional robot-mounted or world cameras (`<camera>` in MJCF + POV switch in Viewport). */
  cameras?: SimCamera[];
  /** Optional MuJoCo sensors (`<sensor>` in MJCF + live `sensordata` readout). */
  sensors?: SimSensor[];
  /** Optional flexible cables, hoses, and spatial tendons (`<tendon>` or articulated capsule chains). */
  cables?: SimCable[];
  /**
   * True leaves joints without a program unpowered, so they turn freely when pushed. By default every joint gets a
   * servo that holds its assembly value, which is right for a robot and wrong for a pull-along toy.
   */
  passive?: boolean;
  /**
   * False lets the assembly's own parts pass through each other (they still touch the floor and the props). Bodies
   * collide as convex hulls, so two meshed gears overlap from the start and would jam.
   */
  self_collision?: boolean;
}

export const SIM_SCENE_THEMES = ["playroom", "workbench", "outdoor", "space", "plain"] as const;
export type SimSceneTheme = (typeof SIM_SCENE_THEMES)[number];

/** The interactive "Try it" view of a simulation: what to look at, how to push it, and where it stands. */
export interface SimScene {
  title: string;
  /** One line for the person trying it, e.g. "Push it and the wings flap". */
  hint?: string;
  theme: SimSceneTheme;
  /** Horizontal direction the model faces in the assembly's frame, `[x, y]` (unit length). */
  forward: [number, number];
  /** Speed a push brings it to, m/s. */
  push_speed: number;
  /** Mate id of the joint that "Watch the gears" turns: a wheel axle, crank or handle. */
  spin_joint?: string;
  /** How fast it is turned, rev/min. */
  spin_rpm?: number;
  /** Instance ids drawn see-through in the mechanism view, so the gears behind them show. */
  see_through?: string[];
}

export interface SimProp {
  id: string;
  name: string;
  shape: SimPropShape;
  /**
   * Full dimensions in mm:
   * - `box` / `ramp` / `table`: `[lx, ly, lz]`
   * - `cylinder`: `[diameter, diameter, height]`
   * - `sphere`: `[diameter, diameter, diameter]`
   */
  size: [number, number, number];
  /** World position in mm (Z-up): center for box/cylinder/sphere; base center (bottom at `pos[2]`) for ramp/table. */
  pos: [number, number, number];
  /** Euler XYZ degrees (default `[0, 0, 0]`). */
  rot_deg?: [number, number, number];
  /** True adds `<freejoint/>` so the prop falls, slides, and can be pushed or grasped. */
  dynamic: boolean;
  /** Mass in kg for dynamic props (default `0.25`). */
  mass_kg?: number;
  /** MuJoCo friction `[sliding, torsional, rolling]` (default `[0.9, 0.005, 0.0001]`). */
  friction?: [number, number, number];
  /** Hex colour string, e.g. `"#e07a5f"`. */
  color?: string;
  /** For `shape: "conveyor"`: belt surface velocity along local +X in m/s (default `0.35`). */
  belt_speed?: number;
}

export interface SimProgramKeyframe {
  t: number;
  value: number;
}

export interface SimProgramSine {
  amp: number;
  freq_hz: number;
  offset?: number;
  phase_deg?: number;
}

export interface SimProgram {
  id: string;
  name: string;
  /** Mate ID or joint name in the linked assembly. */
  joint: string;
  mode: SimActuatorMode;
  /** Unit of `constant`, `keyframes[].value`, and `sine` values; omitted means canonical SI. */
  unit?: SimProgramUnit;
  kp?: number;
  kv?: number;
  force_limit?: number;
  constant?: number;
  keyframes?: SimProgramKeyframe[];
  sine?: SimProgramSine;
}

export interface SimJointPeak {
  joint: string;
  mode: string;
  peak_torque: number;
  peak_speed: number;
  min_pos: number;
  max_pos: number;
  rated_effort?: number;
  saturated: boolean;
}

export interface SimContactEvent {
  geom_a: string;
  geom_b: string;
  count: number;
  peak_force_n: number;
  first_t: number;
  last_t: number;
}

export interface SimPropDisplacement {
  prop: string;
  start_mm: [number, number, number];
  end_mm: [number, number, number];
  delta_mm: [number, number, number];
  max_z_mm: number;
}

export interface SimStability {
  max_base_tilt_deg: number;
  tipped_over: boolean;
  min_com_z_mm: number;
  final_com_mm: [number, number, number];
}

export interface SimJointTelemetry {
  pos: number[];
  torque: number[];
}

export interface SimTelemetry {
  t: number[];
  joints: Record<string, SimJointTelemetry>;
  total_contact_force_n: number[];
  com_z_mm: number[];
}

export interface SimFrame {
  t: number;
  /** Body name -> `[x, y, z, qw, qx, qy, qz]` (metres, unit quaternion wxyz). */
  bodies: Record<string, [number, number, number, number, number, number, number]>;
}

/** Per-link physics feedback mapping MuJoCo body forces and joint torques back to CAD Components. */
export interface SimLinkFeedback {
  body: string;
  part_studio_tab: string;
  part_id: string;
  part_name: string;
  instance_ids: string[];
  mass_kg: number;
  peak_contact_force_n: number;
  contact_count: number;
  adjacent_joints: {
    joint: string;
    peak_torque: number;
    rated_effort?: number;
    saturated: boolean;
  }[];
  warnings: string[];
}

export interface SimRunOutput {
  id?: string;
  timestamp?: number;
  duration: number;
  steps: number;
  diverged: boolean;
  diagnostic?: string;
  joint_peaks: SimJointPeak[];
  contacts: SimContactEvent[];
  prop_displacements: SimPropDisplacement[];
  stability: SimStability;
  final_joints: Record<string, number>;
  /** Final named MuJoCo sensor readings (`sensordata`) at end of run. */
  final_sensors?: Record<string, number[]>;
  telemetry: SimTelemetry;
  frames?: SimFrame[];
}

export interface SimRunSummary {
  id: string;
  timestamp: number;
  duration: number;
  steps: number;
  diverged: boolean;
  diagnostic?: string;
  joint_peaks: SimJointPeak[];
  contacts: SimContactEvent[];
  prop_displacements: SimPropDisplacement[];
  stability: SimStability;
  /** Joint name -> final value in deg (revolute/continuous) or mm (prismatic), ready for `apply_sim_pose`. */
  final_joints: Record<string, number>;
  /** Downsampled (<= 120 samples) time-series telemetry. */
  telemetry: SimTelemetry;
  /** Optional compact keyframes for playback & `capture_sim_view`. */
  frames?: SimFrame[];
  /** Deterministic hash of the CAD document inputs (assembly, components, materials, variables) at run time. */
  cad_hash?: string;
  /** Per-link physics feedback keyed by MuJoCo body name. */
  link_feedback?: Record<string, SimLinkFeedback>;
}

export interface SimParticipant {
  client: number;
  id: string;
  name: string;
  color: string;
  is_bridge: boolean;
  can_edit?: boolean;
}

export interface SimRoleState {
  tab: string;
  controller: SimParticipant | null;
  queue: SimParticipant[];
  spectators: SimParticipant[];
  spectator_count: number;
  max_spectators: number;
  bridge_connected: boolean;
}

export interface SimTabData {
  config: SimConfig;
  props: SimProp[];
  programs: SimProgram[];
  runs: SimRunSummary[];
  /** The "Try it" scene, or null: most simulations have none. */
  scene: SimScene | null;
}

// ------------------------------------------------------------------ defaults & tab reading

export const DEFAULT_SIM_CONFIG: SimConfig = {
  assembly_tab: "",
  gravity: [0, 0, -9.81],
  timestep: 0.002,
  iterations: 50,
  floating_base: false,
  floor: true,
  floor_friction: [1.0, 0.005, 0.0001],
  joint_damping: 0.2,
  joint_armature: 0.01,
  collision_mode: "auto",
  unmated_mode: "auto",
  duration: 4.0,
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function vec3Or(v: unknown, fallback: [number, number, number]): [number, number, number] {
  if (Array.isArray(v) && v.length >= 3 && v.slice(0, 3).every((x) => typeof x === "number" && Number.isFinite(x))) {
    return [Number(v[0]), Number(v[1]), Number(v[2])];
  }
  return [...fallback];
}

function normalizeDriveConfig(raw: unknown): SimMobileDriveConfig | null | undefined {
  if (raw === null) return null;
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const kind: SimDriveKind =
    o.kind === "differential" || o.kind === "skid_steer" || o.kind === "ackermann" || o.kind === "mecanum"
      ? o.kind
      : "skid_steer";
  const strList = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((s) => s.trim()) : []);
  const left_wheels = strList(o.left_wheels);
  const right_wheels = strList(o.right_wheels);
  if (!left_wheels.length && !right_wheels.length) return null;
  const steer_joints = strList(o.steer_joints);
  return {
    kind,
    left_wheels,
    right_wheels,
    ...(steer_joints.length ? { steer_joints } : {}),
    max_speed: typeof o.max_speed === "number" && Number.isFinite(o.max_speed) ? clamp(o.max_speed, 0.2, 100) : 8,
    turn_rate: typeof o.turn_rate === "number" && Number.isFinite(o.turn_rate) ? clamp(o.turn_rate, 0.1, 2.0) : 0.75,
    invert_forward: Boolean(o.invert_forward),
    invert_turn: Boolean(o.invert_turn),
  };
}

function normalizeKeybindings(raw: unknown): SimKeyBinding[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: SimKeyBinding[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const joint = typeof o.joint === "string" ? o.joint.trim() : "";
    const positive_key = typeof o.positive_key === "string" ? o.positive_key.trim() : "";
    if (!joint || !positive_key) continue;
    const action: SimKeyAction = o.action === "velocity" || o.action === "position_step" || o.action === "toggle" ? o.action : "velocity";
    const value = typeof o.value === "number" && Number.isFinite(o.value) ? o.value : action === "position_step" ? 0.1 : 3;
    out.push({
      id: typeof o.id === "string" && o.id.trim() ? o.id.trim() : `kb_${i + 1}`,
      joint,
      positive_key,
      ...(typeof o.negative_key === "string" && o.negative_key.trim() ? { negative_key: o.negative_key.trim() } : {}),
      action,
      value,
      ...(typeof o.low_value === "number" && Number.isFinite(o.low_value) ? { low_value: o.low_value } : {}),
      ...(typeof o.label === "string" && o.label.trim() ? { label: o.label.trim() } : {}),
    });
  }
  return out;
}

const VALID_SENSOR_KINDS = new Set<SimSensorKind>([
  "accelerometer", "gyro", "velocimeter", "framepos", "framequat",
  "force", "torque", "touch", "rangefinder", "lidar",
  "jointpos", "jointvel", "actuatorfrc",
]);

function normalizeCameras(raw: unknown): SimCamera[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: SimCamera[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const name = typeof o.name === "string" && o.name.trim() ? o.name.trim() : `Camera ${i + 1}`;
    const id = typeof o.id === "string" && o.id.trim() ? o.id.trim() : `cam_${mjcfName(name, "cam")}_${i + 1}`;
    const fovy = typeof o.fovy === "number" && Number.isFinite(o.fovy) ? clamp(o.fovy, 10, 150) : 60;
    const res = Array.isArray(o.resolution) && o.resolution.length >= 2
      ? ([Math.round(clamp(Number(o.resolution[0]) || 640, 32, 2048)), Math.round(clamp(Number(o.resolution[1]) || 480, 32, 2048))] as [number, number])
      : undefined;
    out.push({
      id,
      name,
      ...(typeof o.body === "string" && o.body.trim() ? { body: o.body.trim() } : {}),
      pos_mm: vec3Or(o.pos_mm, [0, 0, 120]),
      ...(o.rot_deg ? { rot_deg: vec3Or(o.rot_deg, [90, 0, -90]) } : {}),
      fovy,
      ...(res ? { resolution: res } : {}),
    });
  }
  return out;
}

function normalizeSensors(raw: unknown): SimSensor[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: SimSensor[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const kind = typeof o.kind === "string" && VALID_SENSOR_KINDS.has(o.kind as SimSensorKind) ? (o.kind as SimSensorKind) : "accelerometer";
    const name = typeof o.name === "string" && o.name.trim() ? o.name.trim() : `${kind}_${i + 1}`;
    const id = typeof o.id === "string" && o.id.trim() ? o.id.trim() : `sen_${mjcfName(name, "s")}_${i + 1}`;
    out.push({
      id,
      name,
      kind,
      ...(typeof o.body === "string" && o.body.trim() ? { body: o.body.trim() } : {}),
      ...(typeof o.joint === "string" && o.joint.trim() ? { joint: o.joint.trim() } : {}),
      ...(o.pos_mm ? { pos_mm: vec3Or(o.pos_mm, [0, 0, 0]) } : {}),
      ...(o.rot_deg ? { rot_deg: vec3Or(o.rot_deg, [0, 0, 0]) } : {}),
      ...(kind === "lidar" ? {
        rays: typeof o.rays === "number" && Number.isFinite(o.rays) ? Math.round(clamp(o.rays, 3, 36)) : 9,
        fov_deg: typeof o.fov_deg === "number" && Number.isFinite(o.fov_deg) ? clamp(o.fov_deg, 10, 360) : 120,
      } : {}),
    });
  }
  return out;
}

function normalizeCables(raw: unknown): SimCable[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: SimCable[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const rawAnchors = Array.isArray(o.anchors) ? o.anchors : [];
    const anchors: SimCableAnchor[] = [];
    for (const a of rawAnchors) {
      if (!a || typeof a !== "object") continue;
      const ao = a as Record<string, unknown>;
      anchors.push({
        ...(typeof ao.body === "string" && ao.body.trim() ? { body: ao.body.trim() } : {}),
        pos_mm: vec3Or(ao.pos_mm, [0, 0, 0]),
      });
    }
    if (anchors.length < 2) continue;
    const name = typeof o.name === "string" && o.name.trim() ? o.name.trim() : `Cable ${i + 1}`;
    const id = typeof o.id === "string" && o.id.trim() ? o.id.trim() : `cab_${mjcfName(name, "c")}_${i + 1}`;
    out.push({
      id,
      name,
      mode: o.mode === "chain" ? "chain" : "tendon",
      anchors,
      diameter_mm: typeof o.diameter_mm === "number" && Number.isFinite(o.diameter_mm) ? clamp(o.diameter_mm, 1, 100) : 8,
      slack_ratio: typeof o.slack_ratio === "number" && Number.isFinite(o.slack_ratio) ? clamp(o.slack_ratio, 0.5, 3.0) : 1.05,
      stiffness: typeof o.stiffness === "number" && Number.isFinite(o.stiffness) ? clamp(o.stiffness, 0, 50_000) : 80,
      damping: typeof o.damping === "number" && Number.isFinite(o.damping) ? clamp(o.damping, 0, 500) : 2,
      ...(o.mode === "chain" ? { segments: typeof o.segments === "number" && Number.isFinite(o.segments) ? Math.round(clamp(o.segments, 4, 20)) : 8 } : {}),
      color: typeof o.color === "string" && o.color.trim() ? o.color.trim() : "#1f2937",
    });
  }
  return out;
}

/** Normalize and clamp a partial `SimConfig` over `base` (defaults to `DEFAULT_SIM_CONFIG`). */
export function normalizeSimConfig(raw?: Partial<SimConfig> | null, base: SimConfig = DEFAULT_SIM_CONFIG): SimConfig {
  const r = raw ?? {};
  const ts = typeof r.timestep === "number" && Number.isFinite(r.timestep) ? clamp(r.timestep, 0.0005, 0.02) : base.timestep;
  const iters = typeof r.iterations === "number" && Number.isFinite(r.iterations) ? Math.round(clamp(r.iterations, 1, 500)) : base.iterations;
  const dur = typeof r.duration === "number" && Number.isFinite(r.duration) ? clamp(r.duration, 0.05, 300) : base.duration;
  const damping = typeof r.joint_damping === "number" && Number.isFinite(r.joint_damping) ? Math.max(0, r.joint_damping) : base.joint_damping;
  const armature = typeof r.joint_armature === "number" && Number.isFinite(r.joint_armature) ? Math.max(0, r.joint_armature) : base.joint_armature;
  const colMode: SimCollisionMode = r.collision_mode === "mesh" || r.collision_mode === "box" || r.collision_mode === "auto" ? r.collision_mode : base.collision_mode;
  const unmatedMode: SimUnmatedMode =
    r.unmated_mode === "auto" || r.unmated_mode === "fixed" || r.unmated_mode === "free"
      ? r.unmated_mode
      : (base.unmated_mode ?? "auto");
  const ff = vec3Or(r.floor_friction, base.floor_friction);
  const drive_config = r.drive_config !== undefined ? normalizeDriveConfig(r.drive_config) : base.drive_config;
  const keybindings = r.keybindings !== undefined ? normalizeKeybindings(r.keybindings) : base.keybindings;
  const terrain = r.terrain !== undefined ? normalizeTerrainConfig(r.terrain) : base.terrain;
  const cameras = r.cameras !== undefined ? normalizeCameras(r.cameras) : base.cameras;
  const sensors = r.sensors !== undefined ? normalizeSensors(r.sensors) : base.sensors;
  const cables = r.cables !== undefined ? normalizeCables(r.cables) : base.cables;
  return {
    assembly_tab: typeof r.assembly_tab === "string" ? r.assembly_tab : base.assembly_tab,
    gravity: vec3Or(r.gravity, base.gravity),
    timestep: ts,
    iterations: iters,
    floating_base: typeof r.floating_base === "boolean" ? r.floating_base : base.floating_base,
    floor: typeof r.floor === "boolean" ? r.floor : base.floor,
    floor_friction: [Math.max(0, ff[0]), Math.max(0, ff[1]), Math.max(0, ff[2])],
    joint_damping: damping,
    joint_armature: armature,
    collision_mode: colMode,
    unmated_mode: unmatedMode,
    duration: dur,
    ...(drive_config !== undefined ? { drive_config } : {}),
    ...(keybindings !== undefined ? { keybindings } : {}),
    ...(terrain !== undefined ? { terrain } : {}),
    ...(cameras !== undefined ? { cameras } : {}),
    ...(sensors !== undefined ? { sensors } : {}),
    ...(cables !== undefined ? { cables } : {}),
    // Only written when set, so simulations that never asked for them keep the config they had.
    ...optionalFlag("passive", r.passive ?? base.passive, false),
    ...optionalFlag("self_collision", r.self_collision ?? base.self_collision, true),
  };
}

function optionalFlag<K extends string>(key: K, value: unknown, standard: boolean): Partial<Record<K, boolean>> {
  return typeof value === "boolean" && value !== standard ? ({ [key]: value } as Partial<Record<K, boolean>>) : {};
}

/** A stored scene with every field in range, or null when there is none. */
export function normalizeSimScene(raw: unknown): SimScene | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<Record<keyof SimScene, unknown>>;
  const finite = (v: unknown, fallback: number, lo: number, hi: number) =>
    typeof v === "number" && Number.isFinite(v) ? clamp(v, lo, hi) : fallback;
  const f = Array.isArray(r.forward) ? r.forward.map(Number) : [];
  const len = Math.hypot(f[0] ?? 0, f[1] ?? 0);
  const see = Array.isArray(r.see_through) ? r.see_through.filter((x): x is string => typeof x === "string" && !!x) : [];
  return {
    title: typeof r.title === "string" && r.title.trim() ? r.title.trim().slice(0, 80) : "Try it",
    ...(typeof r.hint === "string" && r.hint.trim() ? { hint: r.hint.trim().slice(0, 160) } : {}),
    theme: SIM_SCENE_THEMES.includes(r.theme as SimSceneTheme) ? (r.theme as SimSceneTheme) : "playroom",
    forward: Number.isFinite(len) && len > 1e-6 ? [f[0] / len, f[1] / len] : [1, 0],
    push_speed: finite(r.push_speed, 0.6, 0.05, 10),
    ...(typeof r.spin_joint === "string" && r.spin_joint ? { spin_joint: r.spin_joint } : {}),
    spin_rpm: finite(r.spin_rpm, 40, 1, 600),
    ...(see.length ? { see_through: see } : {}),
  };
}

/** Read a `sim` tab's collections into typed `{ config, props, programs, runs }` with clean defaults. */
export function readSimTab(
  tab: Tab | { kind?: { type?: string; collections?: Record<string, Record<string, unknown>> } } | Record<string, Record<string, unknown>> | null | undefined,
): SimTabData {
  let c: Record<string, Record<string, unknown>> = {};
  if (tab && typeof tab === "object") {
    if ("kind" in tab && tab.kind && typeof tab.kind === "object" && "collections" in tab.kind && tab.kind.collections) {
      c = tab.kind.collections as Record<string, Record<string, unknown>>;
    } else if (!("kind" in tab)) {
      c = tab as Record<string, Record<string, unknown>>;
    }
  }
  const rawConfig = (c[SIM_COLLECTIONS.config]?.main ?? {}) as Partial<SimConfig>;
  const config = normalizeSimConfig(rawConfig);

  const props = Object.entries(c[SIM_COLLECTIONS.props] ?? {})
    .filter(([, v]) => v && typeof v === "object")
    .map(([id, v]) => {
      const p = v as Partial<SimProp>;
      return {
        ...p,
        id: typeof p.id === "string" && p.id ? p.id : id,
        name: typeof p.name === "string" && p.name ? p.name : id,
        shape: (p.shape ?? "box") as SimPropShape,
        size: vec3Or(p.size, [50, 50, 50]),
        pos: vec3Or(p.pos, [0, 0, 25]),
        dynamic: Boolean(p.dynamic),
      } as SimProp;
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

  const programs = Object.entries(c[SIM_COLLECTIONS.programs] ?? {})
    .filter(([, v]) => v && typeof v === "object")
    .map(([id, v]) => {
      const pr = v as Partial<SimProgram>;
      return {
        ...pr,
        id: typeof pr.id === "string" && pr.id ? pr.id : id,
        name: typeof pr.name === "string" && pr.name ? pr.name : id,
        joint: typeof pr.joint === "string" ? pr.joint : "",
        mode: (pr.mode === "velocity" || pr.mode === "torque" ? pr.mode : "position") as SimActuatorMode,
      } as SimProgram;
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

  const runs = Object.entries(c[SIM_COLLECTIONS.runs] ?? {})
    .filter(([, v]) => v && typeof v === "object")
    .map(([id, v]) => {
      const r = v as SimRunSummary;
      return { ...r, id: typeof r.id === "string" && r.id ? r.id : id };
    })
    .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0) || b.id.localeCompare(a.id));

  return { config, props, programs, runs, scene: normalizeSimScene(c[SIM_COLLECTIONS.scene]?.main) };
}

/** Downsample telemetry arrays to at most `maxSamples` points (preserving first and last sample). */
export function downsampleTelemetry(telemetry: SimTelemetry, maxSamples = SIM_MAX_TELEMETRY_SAMPLES): SimTelemetry {
  const n = telemetry.t.length;
  if (n <= maxSamples || maxSamples < 2) return telemetry;
  const pick: number[] = [];
  for (let i = 0; i < maxSamples; i++) {
    pick.push(Math.round((i * (n - 1)) / (maxSamples - 1)));
  }
  const sample = (arr: readonly number[]) => pick.map((idx) => arr[Math.min(idx, arr.length - 1)] ?? 0);
  const joints: Record<string, SimJointTelemetry> = {};
  for (const [k, v] of Object.entries(telemetry.joints)) {
    joints[k] = { pos: sample(v.pos), torque: sample(v.torque) };
  }
  return {
    t: sample(telemetry.t),
    joints,
    total_contact_force_n: sample(telemetry.total_contact_force_n),
    com_z_mm: sample(telemetry.com_z_mm),
  };
}

// ------------------------------------------------------------------ program evaluation & unit conversion

/** Scale factor converting a `SimProgramUnit` value into canonical SI (rad, m, rad/s, m/s, N·m, N). */
export function programUnitScale(unit?: SimProgramUnit): number {
  switch (unit) {
    case "deg":
    case "deg/s":
      return Math.PI / 180;
    case "mm":
    case "mm/s":
      return 0.001;
    default:
      return 1;
  }
}

export function programUnitToSi(value: number, unit?: SimProgramUnit): number {
  return value * programUnitScale(unit);
}

export function siToProgramUnit(siValue: number, unit?: SimProgramUnit): number {
  const s = programUnitScale(unit);
  return s === 0 ? siValue : siValue / s;
}

/** Default user-friendly unit for a joint kind + actuator mode. */
export function defaultProgramUnit(jointKind: string, mode: SimActuatorMode): SimProgramUnit {
  const isLinear = jointKind === "slider" || jointKind === "prismatic";
  if (mode === "position") return isLinear ? "mm" : "deg";
  if (mode === "velocity") return isLinear ? "m/s" : "rad/s";
  return isLinear ? "n" : "nm";
}

/** Evaluate a `SimProgram` at time `t` (seconds) in the program's own stored unit. */
export function evalProgramRaw(program: Pick<SimProgram, "constant" | "keyframes" | "sine">, t: number): number {
  if (program.keyframes && program.keyframes.length > 0) {
    const ks = program.keyframes.length === 1
      ? program.keyframes
      : [...program.keyframes].sort((a, b) => a.t - b.t);
    if (t <= ks[0].t) return ks[0].value;
    const last = ks[ks.length - 1];
    if (t >= last.t) return last.value;
    for (let i = 0; i < ks.length - 1; i++) {
      const a = ks[i], b = ks[i + 1];
      if (t >= a.t && t <= b.t) {
        const dt = b.t - a.t;
        if (dt <= 0) return b.value;
        return a.value + ((t - a.t) / dt) * (b.value - a.value);
      }
    }
    return last.value;
  }
  if (program.sine) {
    const { amp, freq_hz, offset = 0, phase_deg = 0 } = program.sine;
    return offset + amp * Math.sin(2 * Math.PI * freq_hz * t + (phase_deg * Math.PI) / 180);
  }
  if (typeof program.constant === "number" && Number.isFinite(program.constant)) {
    return program.constant;
  }
  return 0;
}

/** Evaluate a `SimProgram` at time `t` (seconds), returning canonical SI actuator control target. */
export function evalProgram(program: Pick<SimProgram, "constant" | "keyframes" | "sine" | "unit">, t: number): number {
  return evalProgramRaw(program, t) * programUnitScale(program.unit);
}

// ------------------------------------------------------------------ binary STL writer (pure TS)

const triCountOf = (positions: ArrayLike<number>, indices?: ArrayLike<number> | null) =>
  Math.floor((indices ? indices.length : Math.floor(positions.length / 3)) / 3);

/** Write a single mesh as a standard little-endian binary STL, scaling vertex coordinates by `scale` (default 0.001 for mm → m). */
export function writeBinaryStl(
  positions: ArrayLike<number>,
  indices?: ArrayLike<number> | null,
  scale = 0.001,
): Uint8Array {
  return writeMultiMeshBinaryStl([{ positions, indices: indices ?? null }], scale);
}

/** Write multiple meshes into one little-endian binary STL, scaling vertices by `scale`. */
export function writeMultiMeshBinaryStl(
  meshes: readonly { positions: ArrayLike<number>; indices?: ArrayLike<number> | null }[],
  scale = 1,
): Uint8Array {
  let totalTris = 0;
  for (const m of meshes) totalTris += triCountOf(m.positions, m.indices);
  const buf = new ArrayBuffer(84 + totalTris * 50);
  const dv = new DataView(buf);
  const header = "Thrivima binary STL";
  for (let i = 0; i < header.length; i++) dv.setUint8(i, header.charCodeAt(i));
  dv.setUint32(80, totalTris, true);
  let off = 84;
  for (const m of meshes) {
    const P = m.positions;
    const I = m.indices;
    const n = triCountOf(P, I) * 3;
    for (let t = 0; t < n; t += 3) {
      const ia = (I ? I[t] : t) * 3;
      const ib = (I ? I[t + 1] : t + 1) * 3;
      const ic = (I ? I[t + 2] : t + 2) * 3;
      const ax = P[ia] * scale, ay = P[ia + 1] * scale, az = P[ia + 2] * scale;
      const bx = P[ib] * scale, by = P[ib + 1] * scale, bz = P[ib + 2] * scale;
      const cx = P[ic] * scale, cy = P[ic + 1] * scale, cz = P[ic + 2] * scale;
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);
      if (len > 1e-18) {
        nx /= len; ny /= len; nz /= len;
      } else {
        nx = 0; ny = 0; nz = 1;
      }
      dv.setFloat32(off, nx, true); dv.setFloat32(off + 4, ny, true); dv.setFloat32(off + 8, nz, true);
      off += 12;
      dv.setFloat32(off, ax, true); dv.setFloat32(off + 4, ay, true); dv.setFloat32(off + 8, az, true);
      off += 12;
      dv.setFloat32(off, bx, true); dv.setFloat32(off + 4, by, true); dv.setFloat32(off + 8, bz, true);
      off += 12;
      dv.setFloat32(off, cx, true); dv.setFloat32(off + 4, cy, true); dv.setFloat32(off + 8, cz, true);
      off += 12;
      dv.setUint16(off, 0, true);
      off += 2;
    }
  }
  return new Uint8Array(buf);
}

// ------------------------------------------------------------------ 3D convex hull & mesh deduplication (pure TS)

export interface ConvexHull3D {
  positionsM: Float32Array;
  indices: Uint32Array;
  triangles: number;
  vertices: number;
}

const SUPPORT_DIR_CACHE = new Map<number, Float64Array>();

/** Unit directions on S²: all 26 axis/edge/corner extremes + N Fibonacci-sphere points. */
function supportDirections(fibCount: number): Float64Array {
  const cached = SUPPORT_DIR_CACHE.get(fibCount);
  if (cached) return cached;
  const dirs: number[] = [];
  // 6 cardinal axes (±X, ±Y, ±Z), 12 edge diagonals, 8 octant corners -> guarantees exact AABB & bevels.
  for (let x = -1; x <= 1; x++) {
    for (let y = -1; y <= 1; y++) {
      for (let z = -1; z <= 1; z++) {
        if (x === 0 && y === 0 && z === 0) continue;
        const len = Math.hypot(x, y, z);
        dirs.push(x / len, y / len, z / len);
      }
    }
  }
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < fibCount; i++) {
    const y = 1 - (2 * (i + 0.5)) / fibCount;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const th = golden * i;
    dirs.push(Math.cos(th) * r, y, Math.sin(th) * r);
  }
  const out = Float64Array.from(dirs);
  SUPPORT_DIR_CACHE.set(fibCount, out);
  return out;
}

/**
 * Compute a watertight, outward-oriented 3D convex hull of a CAD triangle mesh.
 *
 * - For meshes with ≤ `maxExactVerts` unique vertices (boxes, brackets, prisms),
 *   returns the 100% lossless exact convex hull.
 * - For densely tessellated curved CAD parts (fillets, wheels, gears, threads),
 *   extracts real CAD support vertices along 26 cardinal/diagonal/corner axes plus
 *   `fibDirs` Fibonacci-sphere directions (zero outer-dimension shrinkage, < 0.5%
 *   curved chord error) and builds the exact watertight 3D hull over those vertices.
 * - Returns `null` for degenerate, flat, or coplanar meshes so callers fall back
 *   cleanly to an exact oriented bounding box `<geom type="box"/>`.
 */
export function computeConvexHull3D(
  positions: ArrayLike<number>,
  scale = 0.001,
  options: { maxExactVerts?: number; fibDirs?: number } = {},
): ConvexHull3D | null {
  const nv = Math.floor(positions.length / 3);
  if (nv < 4) return null;

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < nv; i++) {
    const x = positions[i * 3] * scale;
    const y = positions[i * 3 + 1] * scale;
    const z = positions[i * 3 + 2] * scale;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) return null;
  const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
  if (diag < 1e-6) return null;

  // Deduplicate vertices on a fine 1e-4*diag grid to collapse CAD seam duplicates.
  const cell = diag * 1e-4;
  const invCell = 1 / cell;
  const seen = new Map<string, number>();
  const uniq: number[] = [];
  for (let i = 0; i < nv; i++) {
    const x = positions[i * 3] * scale;
    const y = positions[i * 3 + 1] * scale;
    const z = positions[i * 3 + 2] * scale;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    const k = `${Math.round((x - minX) * invCell)},${Math.round((y - minY) * invCell)},${Math.round((z - minZ) * invCell)}`;
    if (!seen.has(k)) {
      seen.set(k, uniq.length / 3);
      uniq.push(x, y, z);
    }
  }
  const nUniq = uniq.length / 3;
  if (nUniq < 4) return null;

  const maxExactVerts = options.maxExactVerts ?? 256;
  const fibDirs = options.fibDirs ?? 256;
  let pts: Float64Array;
  if (nUniq <= maxExactVerts) {
    pts = Float64Array.from(uniq);
  } else {
    const dirs = supportDirections(fibDirs);
    const nDirs = dirs.length / 3;
    const picked = new Set<number>();
    for (let d = 0; d < nDirs; d++) {
      const dx = dirs[d * 3], dy = dirs[d * 3 + 1], dz = dirs[d * 3 + 2];
      let bestI = 0;
      let bestDot = -Infinity;
      for (let i = 0; i < nUniq; i++) {
        const dot = uniq[i * 3] * dx + uniq[i * 3 + 1] * dy + uniq[i * 3 + 2] * dz;
        if (dot > bestDot) {
          bestDot = dot;
          bestI = i;
        }
      }
      picked.add(bestI);
    }
    const sel: number[] = [];
    for (const idx of picked) sel.push(uniq[idx * 3], uniq[idx * 3 + 1], uniq[idx * 3 + 2]);
    pts = Float64Array.from(sel);
  }

  const nPts = pts.length / 3;
  if (nPts < 4) return null;
  const eps = diag * 1e-5;
  const areaEps = eps * eps;

  // 1. Seed non-degenerate tetrahedron (maximally separated points).
  let i0 = 0, i1 = 0;
  for (let i = 1; i < nPts; i++) {
    if (pts[i * 3] < pts[i0 * 3]) i0 = i;
    if (pts[i * 3] > pts[i1 * 3]) i1 = i;
  }
  const distSq = (a: number, b: number) => {
    const dx = pts[a * 3] - pts[b * 3], dy = pts[a * 3 + 1] - pts[b * 3 + 1], dz = pts[a * 3 + 2] - pts[b * 3 + 2];
    return dx * dx + dy * dy + dz * dz;
  };
  if (i0 === i1 || distSq(i0, i1) < areaEps) {
    let bestD = -1;
    for (let i = 0; i < nPts; i++) {
      const d = distSq(i0, i);
      if (d > bestD) { bestD = d; i1 = i; }
    }
    if (bestD < areaEps) return null;
  }

  // i2: farthest from line (i0, i1)
  const lx = pts[i1 * 3] - pts[i0 * 3], ly = pts[i1 * 3 + 1] - pts[i0 * 3 + 1], lz = pts[i1 * 3 + 2] - pts[i0 * 3 + 2];
  const lLen = Math.hypot(lx, ly, lz);
  if (lLen < eps) return null;
  let i2 = -1, bestLineD = -1;
  for (let i = 0; i < nPts; i++) {
    if (i === i0 || i === i1) continue;
    const vx = pts[i * 3] - pts[i0 * 3], vy = pts[i * 3 + 1] - pts[i0 * 3 + 1], vz = pts[i * 3 + 2] - pts[i0 * 3 + 2];
    const cx = ly * vz - lz * vy, cy = lz * vx - lx * vz, cz = lx * vy - ly * vx;
    const d = Math.hypot(cx, cy, cz) / lLen;
    if (d > bestLineD) { bestLineD = d; i2 = i; }
  }
  if (i2 < 0 || bestLineD < eps) return null;

  // i3: farthest from plane (i0, i1, i2)
  const ax = pts[i0 * 3], ay = pts[i0 * 3 + 1], az = pts[i0 * 3 + 2];
  const ux = pts[i1 * 3] - ax, uy = pts[i1 * 3 + 1] - ay, uz = pts[i1 * 3 + 2] - az;
  const wx = pts[i2 * 3] - ax, wy = pts[i2 * 3 + 1] - ay, wz = pts[i2 * 3 + 2] - az;
  const pnx = uy * wz - uz * wy, pny = uz * wx - ux * wz, pnz = ux * wy - uy * wx;
  const pnLen = Math.hypot(pnx, pny, pnz);
  if (pnLen < areaEps) return null;
  let i3 = -1, bestPlaneD = -1;
  for (let i = 0; i < nPts; i++) {
    if (i === i0 || i === i1 || i === i2) continue;
    const d = Math.abs((pts[i * 3] - ax) * pnx + (pts[i * 3 + 1] - ay) * pny + (pts[i * 3 + 2] - az) * pnz) / pnLen;
    if (d > bestPlaneD) { bestPlaneD = d; i3 = i; }
  }
  if (i3 < 0 || bestPlaneD < eps) return null;

  // Strictly interior point (invariant: remains inside convex hull at every insertion).
  const cx = (pts[i0 * 3] + pts[i1 * 3] + pts[i2 * 3] + pts[i3 * 3]) * 0.25;
  const cy = (pts[i0 * 3 + 1] + pts[i1 * 3 + 1] + pts[i2 * 3 + 1] + pts[i3 * 3 + 1]) * 0.25;
  const cz = (pts[i0 * 3 + 2] + pts[i1 * 3 + 2] + pts[i2 * 3 + 2] + pts[i3 * 3 + 2]) * 0.25;

  interface HullFace {
    a: number;
    b: number;
    c: number;
    nx: number;
    ny: number;
    nz: number;
  }

  const makeOutwardFace = (a: number, b: number, c: number, allowFlip: boolean): HullFace | null => {
    const x0 = pts[a * 3], y0 = pts[a * 3 + 1], z0 = pts[a * 3 + 2];
    const ex = pts[b * 3] - x0, ey = pts[b * 3 + 1] - y0, ez = pts[b * 3 + 2] - z0;
    const fx = pts[c * 3] - x0, fy = pts[c * 3 + 1] - y0, fz = pts[c * 3 + 2] - z0;
    let nx = ey * fz - ez * fy, ny = ez * fx - ex * fz, nz = ex * fy - ey * fx;
    const len = Math.hypot(nx, ny, nz);
    if (len < areaEps) return null;
    nx /= len; ny /= len; nz /= len;
    const dotC = nx * (cx - x0) + ny * (cy - y0) + nz * (cz - z0);
    if (dotC > 0) {
      if (!allowFlip) return null;
      return { a, b: c, c: b, nx: -nx, ny: -ny, nz: -nz };
    }
    return { a, b, c, nx, ny, nz };
  };

  let faces: HullFace[] = [];
  for (const [a, b, c] of [[i0, i1, i2], [i0, i1, i3], [i1, i2, i3], [i2, i0, i3]] as const) {
    const f = makeOutwardFace(a, b, c, true);
    if (!f) return null;
    faces.push(f);
  }

  // 2. Incremental insertion with strict simple-cycle horizon invariant (manifold-preserving).
  const seedSet = new Set([i0, i1, i2, i3]);
  // Order remaining vertices farthest from centroid first so outer envelope settles early.
  const order: number[] = [];
  for (let i = 0; i < nPts; i++) if (!seedSet.has(i)) order.push(i);
  order.sort((a, b) => {
    const da = (pts[a * 3] - cx) ** 2 + (pts[a * 3 + 1] - cy) ** 2 + (pts[a * 3 + 2] - cz) ** 2;
    const db = (pts[b * 3] - cx) ** 2 + (pts[b * 3 + 1] - cy) ** 2 + (pts[b * 3 + 2] - cz) ** 2;
    return db - da;
  });

  const edgeKey = (u: number, v: number) => u * 65536 + v;

  for (const p of order) {
    const px = pts[p * 3], py = pts[p * 3 + 1], pz = pts[p * 3 + 2];
    const visible: HullFace[] = [];
    const kept: HullFace[] = [];
    for (const f of faces) {
      const dist = f.nx * (px - pts[f.a * 3]) + f.ny * (py - pts[f.a * 3 + 1]) + f.nz * (pz - pts[f.a * 3 + 2]);
      if (dist > eps) visible.push(f);
      else kept.push(f);
    }
    if (!visible.length || !kept.length) continue;

    // Collect directed edges of visible faces; interior edges cancel with their reverse.
    const visEdges = new Set<number>();
    for (const f of visible) {
      visEdges.add(edgeKey(f.a, f.b));
      visEdges.add(edgeKey(f.b, f.c));
      visEdges.add(edgeKey(f.c, f.a));
    }
    const nextOf = new Map<number, number>();
    const inCount = new Map<number, number>();
    let validHorizon = true;
    let hCount = 0;
    const horizon: [number, number][] = [];
    for (const f of visible) {
      const triEdges: [number, number][] = [[f.a, f.b], [f.b, f.c], [f.c, f.a]];
      for (const [u, v] of triEdges) {
        if (!visEdges.has(edgeKey(v, u))) {
          if (nextOf.has(u)) { validHorizon = false; break; }
          nextOf.set(u, v);
          inCount.set(v, (inCount.get(v) ?? 0) + 1);
          horizon.push([u, v]);
          hCount++;
        }
      }
      if (!validHorizon) break;
    }
    if (!validHorizon || hCount < 3) continue;

    // Verify horizon is a single closed cycle (every vertex has in-degree 1 and one loop visits all edges).
    for (const c of inCount.values()) {
      if (c !== 1) { validHorizon = false; break; }
    }
    if (!validHorizon) continue;
    let walked = 0;
    let cur = horizon[0][0];
    while (walked < hCount) {
      const nxt = nextOf.get(cur);
      if (nxt === undefined) { validHorizon = false; break; }
      cur = nxt;
      walked++;
    }
    if (!validHorizon || cur !== horizon[0][0]) continue;

    const added: HullFace[] = [];
    for (const [u, v] of horizon) {
      const nf = makeOutwardFace(u, v, p, false);
      if (!nf) { validHorizon = false; break; }
      added.push(nf);
    }
    if (!validHorizon) continue;
    faces = kept.concat(added);
  }

  if (faces.length < 4) return null;

  // 3. Compact referenced hull vertices and verify positive volume.
  const remap = new Map<number, number>();
  const outPos: number[] = [];
  const outIdx = new Uint32Array(faces.length * 3);
  let vol6 = 0;
  const idxOf = (v: number): number => {
    let r = remap.get(v);
    if (r === undefined) {
      r = outPos.length / 3;
      remap.set(v, r);
      outPos.push(pts[v * 3], pts[v * 3 + 1], pts[v * 3 + 2]);
    }
    return r;
  };
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i];
    outIdx[i * 3] = idxOf(f.a);
    outIdx[i * 3 + 1] = idxOf(f.b);
    outIdx[i * 3 + 2] = idxOf(f.c);
    const ax0 = pts[f.a * 3] - cx, ay0 = pts[f.a * 3 + 1] - cy, az0 = pts[f.a * 3 + 2] - cz;
    const bx0 = pts[f.b * 3] - cx, by0 = pts[f.b * 3 + 1] - cy, bz0 = pts[f.b * 3 + 2] - cz;
    const cx0 = pts[f.c * 3] - cx, cy0 = pts[f.c * 3 + 1] - cy, cz0 = pts[f.c * 3 + 2] - cz;
    vol6 += ax0 * (by0 * cz0 - bz0 * cy0) + ay0 * (bz0 * cx0 - bx0 * cz0) + az0 * (bx0 * cy0 - by0 * cx0);
  }
  if (!(vol6 > 1e-12)) return null;

  return {
    positionsM: Float32Array.from(outPos),
    indices: outIdx,
    triangles: faces.length,
    vertices: outPos.length / 3,
  };
}

// ------------------------------------------------------------------ symmetric 3×3 eigen & mesh inertia (pure TS)

export type T9 = [number, number, number, number, number, number, number, number, number];

/** Cyclic Jacobi eigen-decomposition of a symmetric 3×3 row-major matrix, ascending eigenvalues. */
export function symEigen3(m: readonly number[]): { values: [number, number, number]; vectors: [Vec3, Vec3, Vec3] } {
  const a = [
    [m[0], (m[1] + m[3]) / 2, (m[2] + m[6]) / 2],
    [(m[1] + m[3]) / 2, m[4], (m[5] + m[7]) / 2],
    [(m[2] + m[6]) / 2, (m[5] + m[7]) / 2, m[8]],
  ];
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = a[0][1] * a[0][1] + a[0][2] * a[0][2] + a[1][2] * a[1][2];
    const diag = a[0][0] * a[0][0] + a[1][1] * a[1][1] + a[2][2] * a[2][2];
    if (off === 0 || off <= 1e-30 * (diag || 1)) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]] as const) {
      if (a[p][q] === 0) continue;
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1);
      const s = t * c;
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
  const order = [0, 1, 2].sort((x, y) => a[x][x] - a[y][y]);
  const values = order.map((k) => a[k][k]) as [number, number, number];
  const vectors = order.map((k) => [v[0][k], v[1][k], v[2][k]] as Vec3) as [Vec3, Vec3, Vec3];
  return { values, vectors };
}

function rotateTensor3(I: readonly number[], R: readonly number[]): T9 {
  const out: T9 = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      let s = 0;
      for (let k = 0; k < 3; k++) for (let l = 0; l < 3; l++) s += R[i * 3 + k] * I[k * 3 + l] * R[j * 3 + l];
      out[i * 3 + j] = s;
    }
  }
  return out;
}

function shiftTensor3(I: readonly number[], mass: number, d: readonly number[]): T9 {
  const dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
  return I.map((v, k) => {
    const i = Math.floor(k / 3), j = k % 3;
    return v + mass * ((i === j ? dd : 0) - d[i] * d[j]);
  }) as T9;
}

export interface SanitizedInertia {
  mass: number;
  inertia: T9;
  /** MuJoCo `fullinertia` ordering: `[ixx, iyy, izz, ixy, ixz, iyz]`. */
  fullinertia: [number, number, number, number, number, number];
  principal: [number, number, number];
  clamped: boolean;
}

/**
 * Guarantee MuJoCo-safe inertia:
 * - `mass >= SIM_MIN_MASS_KG` (1e-4 kg)
 * - symmetric, finite 3×3 tensor
 * - all principal moments `>= SIM_MIN_INERTIA_KG_M2` (1e-7 kg·m²)
 * - triangle inequality `I0 + I1 >= I2` satisfied
 */
export function sanitizeInertia(mass: number, inertia: readonly number[]): SanitizedInertia {
  let clamped = false;
  let m = mass;
  if (!Number.isFinite(m) || m < SIM_MIN_MASS_KG) {
    m = SIM_MIN_MASS_KG;
    clamped = true;
  }
  let I: T9;
  if (inertia.length !== 9 || !inertia.every(Number.isFinite)) {
    clamped = true;
    I = [SIM_MIN_INERTIA_KG_M2, 0, 0, 0, SIM_MIN_INERTIA_KG_M2, 0, 0, 0, SIM_MIN_INERTIA_KG_M2];
  } else {
    I = [
      inertia[0], (inertia[1] + inertia[3]) / 2, (inertia[2] + inertia[6]) / 2,
      (inertia[1] + inertia[3]) / 2, inertia[4], (inertia[5] + inertia[7]) / 2,
      (inertia[2] + inertia[6]) / 2, (inertia[5] + inertia[7]) / 2, inertia[8],
    ];
  }

  const eig = symEigen3(I);
  let [e0, e1, e2] = eig.values;
  let modified = false;
  if (e0 < SIM_MIN_INERTIA_KG_M2) { e0 = SIM_MIN_INERTIA_KG_M2; modified = true; }
  if (e1 < SIM_MIN_INERTIA_KG_M2) { e1 = SIM_MIN_INERTIA_KG_M2; modified = true; }
  if (e2 < SIM_MIN_INERTIA_KG_M2) { e2 = SIM_MIN_INERTIA_KG_M2; modified = true; }
  if (e0 + e1 < e2 * (1 + 1e-6)) {
    const deficit = e2 * (1 + 1e-4) - (e0 + e1);
    e0 += deficit / 2;
    e1 += deficit / 2;
    modified = true;
  }

  if (modified) {
    clamped = true;
    const [v0, v1, v2] = eig.vectors;
    const vals = [e0, e1, e2];
    const vecs = [v0, v1, v2];
    const rebuilt: T9 = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        rebuilt[i * 3 + j] =
          vals[0] * vecs[0][i] * vecs[0][j] +
          vals[1] * vecs[1][i] * vecs[1][j] +
          vals[2] * vecs[2][i] * vecs[2][j];
      }
    }
    rebuilt[1] = rebuilt[3] = (rebuilt[1] + rebuilt[3]) / 2;
    rebuilt[2] = rebuilt[6] = (rebuilt[2] + rebuilt[6]) / 2;
    rebuilt[5] = rebuilt[7] = (rebuilt[5] + rebuilt[7]) / 2;
    I = rebuilt;
  }

  return {
    mass: m,
    inertia: I,
    fullinertia: [I[0], I[4], I[8], I[1], I[2], I[5]],
    principal: [e0, e1, e2],
    clamped,
  };
}

export interface MeshInertiaResult {
  /** Safe mass in kg (`>= 1e-4`). */
  mass: number;
  /** Raw geometric volume in mm³ (0 if degenerate/open). */
  volume_mm3: number;
  /** Centre of mass in metres (in the frame of `positions` after `transform`). */
  com: [number, number, number];
  /** Safe 3×3 row-major inertia tensor in kg·m² about `com`. */
  inertia: T9;
  /** MuJoCo `fullinertia`: `[ixx, iyy, izz, ixy, ixz, iyz]` in kg·m². */
  fullinertia: [number, number, number, number, number, number];
  /** Principal moments ascending `[I1, I2, I3]` in kg·m² (`>= 1e-7`). */
  principal: [number, number, number];
  triangles: number;
  openMesh: boolean;
  clamped: boolean;
}

const weldKey = (x: number, y: number, z: number) =>
  `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;

/**
 * Signed-tetrahedron volume, COM, and inertia integral of a triangle mesh (mm)
 * at `densityGCm3` g/cm³, with guaranteed MuJoCo-safe mass & inertia clamping.
 */
export function computeMeshInertia(
  positions: ArrayLike<number>,
  indices?: ArrayLike<number> | null,
  densityGCm3 = SIM_DEFAULT_DENSITY_G_CM3,
  transform?: M16,
  massOverrideKg?: number | null,
): MeshInertiaResult {
  const rho = Number.isFinite(densityGCm3) && densityGCm3 > 0 ? densityGCm3 : SIM_DEFAULT_DENSITY_G_CM3;
  const nv = Math.floor(positions.length / 3);
  const P = new Float64Array(nv * 3);
  const m = transform;
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < nv; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    const px = m ? m[0] * x + m[1] * y + m[2] * z + m[3] : x;
    const py = m ? m[4] * x + m[5] * y + m[6] * z + m[7] : y;
    const pz = m ? m[8] * x + m[9] * y + m[10] * z + m[11] : z;
    P[i * 3] = px; P[i * 3 + 1] = py; P[i * 3 + 2] = pz;
    if (px < lo[0]) lo[0] = px;
    if (py < lo[1]) lo[1] = py;
    if (pz < lo[2]) lo[2] = pz;
    if (px > hi[0]) hi[0] = px;
    if (py > hi[1]) hi[1] = py;
    if (pz > hi[2]) hi[2] = pz;
  }
  const o: Vec3 = nv > 0 && Number.isFinite(lo[0]) ? [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2] : [0, 0, 0];
  const corners = indices ? indices.length : nv;
  const triangles = Math.floor(corners / 3);
  const checkEdgeManifold = triangles > 0 && triangles <= 25_000;

  let nw = 1;
  let weld: Uint32Array | null = null;
  let edges: Map<number, number> | null = null;
  if (checkEdgeManifold) {
    const ids = new Map<string, number>();
    weld = new Uint32Array(nv);
    for (let i = 0; i < nv; i++) {
      const k = weldKey(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
      let id = ids.get(k);
      if (id === undefined) { id = ids.size; ids.set(k, id); }
      weld[i] = id;
    }
    nw = ids.size || 1;
    edges = new Map<number, number>();
  }
  const addEdge = (a: number, b: number) => {
    const key = a * nw + b;
    edges!.set(key, (edges!.get(key) ?? 0) + 1);
  };

  let V = 0;
  const s1 = [0, 0, 0];
  const s2 = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let t = 0; t < triangles; t++) {
    const ia = indices ? indices[t * 3] : t * 3;
    const ib = indices ? indices[t * 3 + 1] : t * 3 + 1;
    const ic = indices ? indices[t * 3 + 2] : t * 3 + 2;
    if (ia >= nv || ib >= nv || ic >= nv) continue;
    if (weld && edges) {
      const wa = weld[ia], wb = weld[ib], wc = weld[ic];
      if (wa !== wb && wb !== wc && wa !== wc) {
        addEdge(wa, wb); addEdge(wb, wc); addEdge(wc, wa);
      }
    }
    const a = [P[ia * 3] - o[0], P[ia * 3 + 1] - o[1], P[ia * 3 + 2] - o[2]];
    const b = [P[ib * 3] - o[0], P[ib * 3 + 1] - o[1], P[ib * 3 + 2] - o[2]];
    const c = [P[ic * 3] - o[0], P[ic * 3 + 1] - o[1], P[ic * 3 + 2] - o[2]];
    const d = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    V += d / 6;
    const s = [a[0] + b[0] + c[0], a[1] + b[1] + c[1], a[2] + b[2] + c[2]];
    for (let i = 0; i < 3; i++) {
      s1[i] += (d / 24) * s[i];
      for (let j = i; j < 3; j++) {
        s2[i * 3 + j] += (d / 120) * (a[i] * a[j] + b[i] * b[j] + c[i] * c[j] + s[i] * s[j]);
      }
    }
  }

  let openMesh = triangles === 0;
  if (!openMesh && edges) {
    for (const [key, cnt] of edges) {
      const a = Math.floor(key / nw), b = key - a * nw;
      if ((edges.get(b * nw + a) ?? 0) !== cnt) { openMesh = true; break; }
    }
  }
  const sign = V < 0 ? -1 : 1;
  if (V < 0) openMesh = true;
  V *= sign;
  for (let i = 0; i < 3; i++) {
    s1[i] *= sign;
    for (let j = i; j < 3; j++) {
      s2[i * 3 + j] *= sign;
      s2[j * 3 + i] = s2[i * 3 + j];
    }
  }

  if (!(V > 1e-12) || !Number.isFinite(V)) {
    // Degenerate, flat, or empty mesh: estimate from bbox if available, then clamp safely.
    const lx = nv > 0 ? Math.max(1e-3, (hi[0] - lo[0]) / 1000) : 0.01;
    const ly = nv > 0 ? Math.max(1e-3, (hi[1] - lo[1]) / 1000) : 0.01;
    const lz = nv > 0 ? Math.max(1e-3, (hi[2] - lo[2]) / 1000) : 0.01;
    const fallbackMass = massOverrideKg != null && massOverrideKg > 0 ? massOverrideKg : Math.max(SIM_MIN_MASS_KG, lx * ly * lz * rho * 1000);
    const boxI: T9 = [
      (fallbackMass * (ly * ly + lz * lz)) / 12, 0, 0,
      0, (fallbackMass * (lx * lx + lz * lz)) / 12, 0,
      0, 0, (fallbackMass * (lx * lx + ly * ly)) / 12,
    ];
    const safe = sanitizeInertia(fallbackMass, boxI);
    return {
      mass: safe.mass,
      volume_mm3: 0,
      com: [o[0] / 1000, o[1] / 1000, o[2] / 1000],
      inertia: safe.inertia,
      fullinertia: safe.fullinertia,
      principal: safe.principal,
      triangles,
      openMesh: true,
      clamped: true,
    };
  }

  const c: Vec3 = [s1[0] / V, s1[1] / V, s1[2] / V];
  const C = s2.map((val, k) => val - V * c[Math.floor(k / 3)] * c[k % 3]);
  const tr = C[0] + C[4] + C[8];
  const unitInertia = C.map((val, k) => (k % 4 === 0 ? tr : 0) - val);
  const effRho = massOverrideKg != null && massOverrideKg > 0 ? (massOverrideKg * 1e6) / V : rho;
  const rawMass = V * effRho * 1e-6;
  const rawInertia = unitInertia.map((val) => val * effRho * 1e-12);
  const safe = sanitizeInertia(rawMass, rawInertia);
  return {
    mass: safe.mass,
    volume_mm3: V,
    com: [(c[0] + o[0]) / 1000, (c[1] + o[1]) / 1000, (c[2] + o[2]) / 1000],
    inertia: safe.inertia,
    fullinertia: safe.fullinertia,
    principal: safe.principal,
    triangles,
    openMesh,
    clamped: safe.clamped,
  };
}

/** Analytical solid-box mass & inertia (mm box, density g/cm³, optional rigid `transform` mm). */
export function computeBoxInertia(
  box: Box,
  densityGCm3 = SIM_DEFAULT_DENSITY_G_CM3,
  transform?: M16,
  massOverrideKg?: number | null,
): MeshInertiaResult {
  const rho = Number.isFinite(densityGCm3) && densityGCm3 > 0 ? densityGCm3 : SIM_DEFAULT_DENSITY_G_CM3;
  const lx = Math.max(0, box.max[0] - box.min[0]);
  const ly = Math.max(0, box.max[1] - box.min[1]);
  const lz = Math.max(0, box.max[2] - box.min[2]);
  const volMm3 = lx * ly * lz;
  const rawMass = massOverrideKg != null && massOverrideKg > 0 ? massOverrideKg : volMm3 * rho * 1e-6;
  const cx = (box.min[0] + box.max[0]) / 2;
  const cy = (box.min[1] + box.max[1]) / 2;
  const cz = (box.min[2] + box.max[2]) / 2;
  const comMm = transform ? applyM(transform, [cx, cy, cz]) : ([cx, cy, cz] as Vec3);
  const a = lx / 1000, b = ly / 1000, c = lz / 1000;
  let rawI: T9 = [
    (rawMass * (b * b + c * c)) / 12, 0, 0,
    0, (rawMass * (a * a + c * c)) / 12, 0,
    0, 0, (rawMass * (a * a + b * b)) / 12,
  ];
  if (transform) {
    const R = [
      transform[0], transform[1], transform[2],
      transform[4], transform[5], transform[6],
      transform[8], transform[9], transform[10],
    ];
    rawI = rotateTensor3(rawI, R);
  }
  const safe = sanitizeInertia(rawMass, rawI);
  return {
    mass: safe.mass,
    volume_mm3: volMm3,
    com: [comMm[0] / 1000, comMm[1] / 1000, comMm[2] / 1000],
    inertia: safe.inertia,
    fullinertia: safe.fullinertia,
    principal: safe.principal,
    triangles: 0,
    openMesh: false,
    clamped: safe.clamped,
  };
}

/** Combine rigid bodies (SI mass/com/inertia) into one body expressed in `frameMm` (row-major 4×4, mm). */
export function combineBodyInertias(
  bodies: readonly { mass: number; com: [number, number, number]; inertia: readonly number[] }[],
  frameMm?: M16,
): SanitizedInertia & { com: [number, number, number] } {
  const valid = bodies.filter((b) => b.mass > 0 && Number.isFinite(b.mass));
  if (!valid.length) {
    const safe = sanitizeInertia(SIM_MIN_MASS_KG, [SIM_MIN_INERTIA_KG_M2, 0, 0, 0, SIM_MIN_INERTIA_KG_M2, 0, 0, 0, SIM_MIN_INERTIA_KG_M2]);
    return { ...safe, com: [0, 0, 0] };
  }
  let M = 0;
  const comW: [number, number, number] = [0, 0, 0];
  for (const b of valid) M += b.mass;
  for (const b of valid) {
    comW[0] += (b.mass * b.com[0]) / M;
    comW[1] += (b.mass * b.com[1]) / M;
    comW[2] += (b.mass * b.com[2]) / M;
  }
  let I: T9 = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const b of valid) {
    const s = shiftTensor3(b.inertia, b.mass, [b.com[0] - comW[0], b.com[1] - comW[1], b.com[2] - comW[2]]);
    for (let k = 0; k < 9; k++) I[k] += s[k];
  }
  if (!frameMm) {
    const safe = sanitizeInertia(M, I);
    return { ...safe, com: comW };
  }
  const Rt = [
    frameMm[0], frameMm[4], frameMm[8],
    frameMm[1], frameMm[5], frameMm[9],
    frameMm[2], frameMm[6], frameMm[10],
  ];
  const t = [frameMm[3] / 1000, frameMm[7] / 1000, frameMm[11] / 1000];
  const r = [comW[0] - t[0], comW[1] - t[1], comW[2] - t[2]];
  const comLocal: [number, number, number] = [
    Rt[0] * r[0] + Rt[1] * r[1] + Rt[2] * r[2],
    Rt[3] * r[0] + Rt[4] * r[1] + Rt[5] * r[2],
    Rt[6] * r[0] + Rt[7] * r[1] + Rt[8] * r[2],
  ];
  const safe = sanitizeInertia(M, rotateTensor3(I, Rt));
  return { ...safe, com: comLocal };
}

// ------------------------------------------------------------------ rotation, quaternion & colour helpers

/** Unit quaternion `[w, x, y, z]` (`w >= 0`) of a row-major 4×4 rigid transform. */
export function quatOfMatrix(m: readonly number[]): [number, number, number, number] {
  const m00 = m[0], m01 = m[1], m02 = m[2];
  const m10 = m[4], m11 = m[5], m12 = m[6];
  const m20 = m[8], m21 = m[9], m22 = m[10];
  const tr = m00 + m11 + m22;
  let w: number, x: number, y: number, z: number;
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
  const n = Math.hypot(w, x, y, z) || 1;
  const k = w < 0 ? -1 / n : 1 / n;
  return [w * k, x * k, y * k, z * k];
}

export function quatMul(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
): [number, number, number, number] {
  const [aw, ax, ay, az] = a;
  const [bw, bx, by, bz] = b;
  return [
    aw * bw - ax * bx - ay * by - az * bz,
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
  ];
}

/** Euler XYZ (intrinsic, matching Three.js `Euler(x, y, z, "XYZ")`) in degrees → unit quaternion `[w, x, y, z]`. */
export function eulerXyzDegToQuat(rotDeg?: readonly [number, number, number]): [number, number, number, number] {
  if (!rotDeg || (rotDeg[0] === 0 && rotDeg[1] === 0 && rotDeg[2] === 0)) return [1, 0, 0, 0];
  const rx = ((rotDeg[0] || 0) * Math.PI) / 360;
  const ry = ((rotDeg[1] || 0) * Math.PI) / 360;
  const rz = ((rotDeg[2] || 0) * Math.PI) / 360;
  const qx: [number, number, number, number] = [Math.cos(rx), Math.sin(rx), 0, 0];
  const qy: [number, number, number, number] = [Math.cos(ry), 0, Math.sin(ry), 0];
  const qz: [number, number, number, number] = [Math.cos(rz), 0, 0, Math.sin(rz)];
  const q = quatMul(quatMul(qx, qy), qz);
  const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  const k = q[0] < 0 ? -1 / n : 1 / n;
  return [q[0] * k, q[1] * k, q[2] * k, q[3] * k];
}

/** Unit quaternion `[w, x, y, z]` + translation `pos` → row-major 4×4 rigid transform. */
export function matrixFromQuatPos(
  q: readonly [number, number, number, number],
  pos: readonly [number, number, number] = [0, 0, 0],
): M16 {
  const [w, x, y, z] = q;
  const xx = x * x, yy = y * y, zz = z * z;
  const xy = x * y, xz = x * z, yz = y * z;
  const wx = w * x, wy = w * y, wz = w * z;
  return [
    1 - 2 * (yy + zz), 2 * (xy - wz), 2 * (xz + wy), pos[0],
    2 * (xy + wz), 1 - 2 * (xx + zz), 2 * (yz - wx), pos[1],
    2 * (xz - wy), 2 * (yz + wx), 1 - 2 * (xx + yy), pos[2],
    0, 0, 0, 1,
  ];
}

/** Parse hex string `"#rrggbb"` / `"#rgb"` or sRGB 0..1 triple into `[r, g, b, a]` in `0..1`. */
export function colorToRgba(
  color?: string | readonly [number, number, number] | null,
  fallback: [number, number, number, number] = [0.68, 0.72, 0.78, 1],
): [number, number, number, number] {
  if (Array.isArray(color)) {
    const arr = color as readonly unknown[];
    if (arr.length >= 3 && arr.slice(0, 3).every((v): v is number => typeof v === "number" && Number.isFinite(v))) {
      return [clamp(arr[0] as number, 0, 1), clamp(arr[1] as number, 0, 1), clamp(arr[2] as number, 0, 1), 1];
    }
  }
  if (typeof color === "string") {
    const s = color.trim().replace(/^#/, "");
    if (/^[0-9a-f]{3}$/i.test(s)) {
      return [parseInt(s[0] + s[0], 16) / 255, parseInt(s[1] + s[1], 16) / 255, parseInt(s[2] + s[2], 16) / 255, 1];
    }
    if (/^[0-9a-f]{6}$/i.test(s)) {
      return [parseInt(s.slice(0, 2), 16) / 255, parseInt(s.slice(2, 4), 16) / 255, parseInt(s.slice(4, 6), 16) / 255, 1];
    }
    if (/^[0-9a-f]{8}$/i.test(s)) {
      return [
        parseInt(s.slice(0, 2), 16) / 255,
        parseInt(s.slice(2, 4), 16) / 255,
        parseInt(s.slice(4, 6), 16) / 255,
        parseInt(s.slice(6, 8), 16) / 255,
      ];
    }
  }
  return [...fallback];
}

// ------------------------------------------------------------------ name & XML formatting

const fmt = (v: number) => (Math.abs(v) < 1e-12 ? "0" : String(Number(v.toPrecision(9))));
const vecStr = (v: readonly number[]) => v.map(fmt).join(" ");
const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const xmlComment = (s: string) => `<!-- ${s.replace(/-{2,}/g, (m) => m.split("").join(" ")).replace(/-$/, "- ")} -->`;

/** Sanitize a CAD label into a MuJoCo/URDF-safe identifier. */
export function mjcfName(raw: string, fallback: string): string {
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

// ------------------------------------------------------------------ prop geometry (shared by MuJoCo & Three.js / viewRender)

interface PropGeomSpec {
  suffix: string;
  kind: "box" | "cylinder" | "sphere";
  localPosMm: [number, number, number];
  localQuat: [number, number, number, number];
  /** Full size in mm: box [lx, ly, lz]; cylinder [diameter, diameter, height]; sphere [diameter, diameter, diameter]. */
  sizeMm: [number, number, number];
}

const DEFAULT_PROP_COLORS: Record<SimPropShape, string> = {
  box: "#e07a5f",
  cylinder: "#3d85c6",
  sphere: "#e6b450",
  ramp: "#7a9e7e",
  table: "#8d7b68",
  conveyor: "#3f4b5b",
  bin: "#2c6e91",
  pallet: "#b0895a",
  wall: "#6c7585",
};

export function propGeomSpecs(prop: SimProp): PropGeomSpec[] {
  const lx = Math.max(1, Math.abs(prop.size[0]));
  const ly = Math.max(1, Math.abs(prop.size[1]));
  const lz = Math.max(1, Math.abs(prop.size[2]));

  if (prop.shape === "cylinder") {
    return [{ suffix: "geom", kind: "cylinder", localPosMm: [0, 0, 0], localQuat: [1, 0, 0, 0], sizeMm: [lx, lx, lz] }];
  }
  if (prop.shape === "sphere") {
    return [{ suffix: "geom", kind: "sphere", localPosMm: [0, 0, 0], localQuat: [1, 0, 0, 0], sizeMm: [lx, lx, lx] }];
  }
  if (prop.shape === "conveyor") {
    // Factory belt conveyor: top moving belt bed (suffix "belt"), raised side rails, and 4 support legs.
    const beltThick = Math.min(60, Math.max(20, lz * 0.14));
    const railH = Math.min(45, Math.max(15, lz * 0.06));
    const railW = Math.min(25, Math.max(10, ly * 0.05));
    const legH = Math.max(0, lz - beltThick);
    const specs: PropGeomSpec[] = [
      { suffix: "belt", kind: "box", localPosMm: [0, 0, lz - beltThick / 2], localQuat: [1, 0, 0, 0], sizeMm: [lx, Math.max(20, ly - railW * 2), beltThick] },
      { suffix: "rail_l", kind: "box", localPosMm: [0, ly / 2 - railW / 2, lz + railH / 2 - beltThick * 0.3], localQuat: [1, 0, 0, 0], sizeMm: [lx, railW, railH + beltThick * 0.3] },
      { suffix: "rail_r", kind: "box", localPosMm: [0, -ly / 2 + railW / 2, lz + railH / 2 - beltThick * 0.3], localQuat: [1, 0, 0, 0], sizeMm: [lx, railW, railH + beltThick * 0.3] },
    ];
    if (legH > 10) {
      const legW = Math.min(45, Math.max(16, ly * 0.08));
      const ox = Math.max(0, lx / 2 - legW * 1.5);
      const oy = Math.max(0, ly / 2 - legW * 0.8);
      for (const [suf, x, y] of [["leg_fl", ox, oy], ["leg_fr", ox, -oy], ["leg_bl", -ox, oy], ["leg_br", -ox, -oy]] as const) {
        specs.push({ suffix: suf, kind: "box", localPosMm: [x, y, legH / 2], localQuat: [1, 0, 0, 0], sizeMm: [legW, legW, legH] });
      }
    }
    return specs;
  }
  if (prop.shape === "bin") {
    // Open-top hollow industrial tote/bin (floor + 4 walls) so grippers can drop & pick parts inside.
    const wall = Math.min(20, Math.max(6, Math.min(lx, ly, lz) * 0.08));
    const sideH = Math.max(1, lz - wall);
    return [
      { suffix: "bottom", kind: "box", localPosMm: [0, 0, wall / 2], localQuat: [1, 0, 0, 0], sizeMm: [lx, ly, wall] },
      { suffix: "wall_px", kind: "box", localPosMm: [lx / 2 - wall / 2, 0, wall + sideH / 2], localQuat: [1, 0, 0, 0], sizeMm: [wall, ly, sideH] },
      { suffix: "wall_nx", kind: "box", localPosMm: [-lx / 2 + wall / 2, 0, wall + sideH / 2], localQuat: [1, 0, 0, 0], sizeMm: [wall, ly, sideH] },
      { suffix: "wall_py", kind: "box", localPosMm: [0, ly / 2 - wall / 2, wall + sideH / 2], localQuat: [1, 0, 0, 0], sizeMm: [Math.max(1, lx - wall * 2), wall, sideH] },
      { suffix: "wall_ny", kind: "box", localPosMm: [0, -ly / 2 + wall / 2, wall + sideH / 2], localQuat: [1, 0, 0, 0], sizeMm: [Math.max(1, lx - wall * 2), wall, sideH] },
    ];
  }
  if (prop.shape === "pallet") {
    // EUR-style factory pallet: top deck + 3 bottom runners.
    const deckH = Math.max(12, lz * 0.25);
    const runH = Math.max(10, lz - deckH);
    const runW = Math.max(25, ly * 0.12);
    const oy = Math.max(0, ly / 2 - runW / 2);
    return [
      { suffix: "deck", kind: "box", localPosMm: [0, 0, lz - deckH / 2], localQuat: [1, 0, 0, 0], sizeMm: [lx, ly, deckH] },
      { suffix: "run_l", kind: "box", localPosMm: [0, oy, runH / 2], localQuat: [1, 0, 0, 0], sizeMm: [lx, runW, runH] },
      { suffix: "run_c", kind: "box", localPosMm: [0, 0, runH / 2], localQuat: [1, 0, 0, 0], sizeMm: [lx, runW, runH] },
      { suffix: "run_r", kind: "box", localPosMm: [0, -oy, runH / 2], localQuat: [1, 0, 0, 0], sizeMm: [lx, runW, runH] },
    ];
  }
  if (prop.shape === "wall") {
    return [{ suffix: "wall", kind: "box", localPosMm: [0, 0, lz / 2], localQuat: [1, 0, 0, 0], sizeMm: [lx, ly, lz] }];
  }
  if (prop.shape === "ramp") {
    // Tilted slab whose top surface rises smoothly from (-lx/2, z=0) to (+lx/2, z=lz).
    const theta = Math.atan2(lz, lx);
    const slopeLen = Math.hypot(lx, lz);
    const thick = Math.min(40, Math.max(8, lz * 0.25));
    const cx = (thick / 2) * Math.sin(theta);
    const cz = lz / 2 - (thick / 2) * Math.cos(theta);
    // Rotate by -theta about +Y so +X tilts UP toward +Z.
    const half = -theta / 2;
    const localQuat: [number, number, number, number] = [Math.cos(half), 0, Math.sin(half), 0];
    return [{
      suffix: "slope",
      kind: "box",
      localPosMm: [cx, 0, cz],
      localQuat,
      sizeMm: [slopeLen, ly, thick],
    }];
  }
  if (prop.shape === "table") {
    const topThick = Math.min(40, Math.max(10, Math.min(lz * 0.5, lz * 0.1)));
    const legH = lz - topThick;
    const specs: PropGeomSpec[] = [{
      suffix: "top",
      kind: "box",
      localPosMm: [0, 0, lz - topThick / 2],
      localQuat: [1, 0, 0, 0],
      sizeMm: [lx, ly, topThick],
    }];
    if (legH > 1) {
      const legW = Math.min(50, Math.max(12, Math.min(lx, ly) * 0.08));
      const insetX = Math.min(lx / 2 - legW / 2, legW / 2 + Math.min(20, lx * 0.04));
      const insetY = Math.min(ly / 2 - legW / 2, legW / 2 + Math.min(20, ly * 0.04));
      const ox = Math.max(0, lx / 2 - insetX);
      const oy = Math.max(0, ly / 2 - insetY);
      const corners: [string, number, number][] = [
        ["leg_fl", ox, oy],
        ["leg_fr", ox, -oy],
        ["leg_bl", -ox, oy],
        ["leg_br", -ox, -oy],
      ];
      for (const [suffix, x, y] of corners) {
        specs.push({
          suffix,
          kind: "box",
          localPosMm: [x, y, legH / 2],
          localQuat: [1, 0, 0, 0],
          sizeMm: [legW, legW, legH],
        });
      }
    }
    return specs;
  }
  // Default: box
  return [{ suffix: "geom", kind: "box", localPosMm: [0, 0, 0], localQuat: [1, 0, 0, 0], sizeMm: [lx, ly, lz] }];
}

export function propInertial(prop: SimProp): { mass: number; comM: [number, number, number]; diagM2: [number, number, number] } {
  const m = Math.max(SIM_MIN_MASS_KG, prop.mass_kg != null && Number.isFinite(prop.mass_kg) && prop.mass_kg > 0 ? prop.mass_kg : 0.25);
  const lx = Math.max(0.001, Math.abs(prop.size[0]) / 1000);
  const ly = Math.max(0.001, Math.abs(prop.size[1]) / 1000);
  const lz = Math.max(0.001, Math.abs(prop.size[2]) / 1000);
  let comM: [number, number, number] = [0, 0, 0];
  let ix: number, iy: number, iz: number;
  if (prop.shape === "cylinder") {
    const r = lx / 2;
    ix = iy = (m * (3 * r * r + lz * lz)) / 12;
    iz = (m * r * r) / 2;
  } else if (prop.shape === "sphere") {
    const r = lx / 2;
    ix = iy = iz = (2 / 5) * m * r * r;
  } else {
    if (prop.shape === "ramp") comM = [0, 0, lz * 0.4];
    else if (prop.shape === "table") comM = [0, 0, lz * 0.7];
    ix = (m * (ly * ly + lz * lz)) / 12;
    iy = (m * (lx * lx + lz * lz)) / 12;
    iz = (m * (lx * lx + ly * ly)) / 12;
  }
  const safe = sanitizeInertia(m, [ix, 0, 0, 0, iy, 0, 0, 0, iz]);
  return { mass: safe.mass, comM, diagM2: [safe.inertia[0], safe.inertia[4], safe.inertia[8]] };
}

function transformMeshLocal(
  positions: Float32Array,
  normals: Float32Array,
  localPos: [number, number, number],
  localQuat: [number, number, number, number],
): { positions: Float32Array; normals: Float32Array } {
  const m = matrixFromQuatPos(localQuat, localPos);
  const outP = new Float32Array(positions.length);
  const outN = new Float32Array(normals.length);
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    outP[i] = m[0] * x + m[1] * y + m[2] * z + m[3];
    outP[i + 1] = m[4] * x + m[5] * y + m[6] * z + m[7];
    outP[i + 2] = m[8] * x + m[9] * y + m[10] * z + m[11];
    const nx = normals[i], ny = normals[i + 1], nz = normals[i + 2];
    outN[i] = m[0] * nx + m[1] * ny + m[2] * nz;
    outN[i + 1] = m[4] * nx + m[5] * ny + m[6] * nz;
    outN[i + 2] = m[8] * nx + m[9] * ny + m[10] * nz;
  }
  return { positions: outP, normals: outN };
}

function buildBoxMesh(lx: number, ly: number, lz: number): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } {
  const hx = lx / 2, hy = ly / 2, hz = lz / 2;
  const faces: { n: [number, number, number]; v: [number, number, number][] }[] = [
    { n: [1, 0, 0], v: [[hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz], [hx, -hy, hz]] },
    { n: [-1, 0, 0], v: [[-hx, hy, -hz], [-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz]] },
    { n: [0, 1, 0], v: [[hx, hy, -hz], [-hx, hy, -hz], [-hx, hy, hz], [hx, hy, hz]] },
    { n: [0, -1, 0], v: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]] },
    { n: [0, 0, 1], v: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]] },
    { n: [0, 0, -1], v: [[-hx, hy, -hz], [hx, hy, -hz], [hx, -hy, -hz], [-hx, -hy, -hz]] },
  ];
  const positions = new Float32Array(24 * 3);
  const normals = new Float32Array(24 * 3);
  const indices = new Uint32Array(12 * 3);
  let vi = 0, ii = 0;
  for (const f of faces) {
    const base = vi;
    for (const p of f.v) {
      positions[vi * 3] = p[0]; positions[vi * 3 + 1] = p[1]; positions[vi * 3 + 2] = p[2];
      normals[vi * 3] = f.n[0]; normals[vi * 3 + 1] = f.n[1]; normals[vi * 3 + 2] = f.n[2];
      vi++;
    }
    indices[ii++] = base; indices[ii++] = base + 1; indices[ii++] = base + 2;
    indices[ii++] = base; indices[ii++] = base + 2; indices[ii++] = base + 3;
  }
  return { positions, normals, indices };
}

function buildCylinderMesh(diameter: number, height: number, segs = 24): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } {
  const r = diameter / 2, hz = height / 2;
  const pos: number[] = [];
  const nor: number[] = [];
  const idx: number[] = [];
  // Side ring
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * 2 * Math.PI;
    const ca = Math.cos(a), sa = Math.sin(a);
    pos.push(r * ca, r * sa, -hz, r * ca, r * sa, hz);
    nor.push(ca, sa, 0, ca, sa, 0);
  }
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % segs;
    const b0 = i * 2, t0 = i * 2 + 1, b1 = j * 2, t1 = j * 2 + 1;
    idx.push(b0, b1, t1, b0, t1, t0);
  }
  // Top cap (+Z)
  const topCenter = pos.length / 3;
  pos.push(0, 0, hz); nor.push(0, 0, 1);
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * 2 * Math.PI;
    pos.push(r * Math.cos(a), r * Math.sin(a), hz);
    nor.push(0, 0, 1);
  }
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % segs;
    idx.push(topCenter, topCenter + 1 + i, topCenter + 1 + j);
  }
  // Bottom cap (-Z)
  const botCenter = pos.length / 3;
  pos.push(0, 0, -hz); nor.push(0, 0, -1);
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * 2 * Math.PI;
    pos.push(r * Math.cos(a), r * Math.sin(a), -hz);
    nor.push(0, 0, -1);
  }
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % segs;
    idx.push(botCenter, botCenter + 1 + j, botCenter + 1 + i);
  }
  return { positions: Float32Array.from(pos), normals: Float32Array.from(nor), indices: Uint32Array.from(idx) };
}

function buildSphereMesh(diameter: number, slices = 18, stacks = 12): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } {
  const r = diameter / 2;
  const pos: number[] = [];
  const nor: number[] = [];
  const idx: number[] = [];
  for (let st = 0; st <= stacks; st++) {
    const phi = (st / stacks) * Math.PI;
    const sp = Math.sin(phi), cp = Math.cos(phi);
    for (let sl = 0; sl <= slices; sl++) {
      const th = (sl / slices) * 2 * Math.PI;
      const nx = sp * Math.cos(th), ny = sp * Math.sin(th), nz = cp;
      pos.push(r * nx, r * ny, r * nz);
      nor.push(nx, ny, nz);
    }
  }
  const stride = slices + 1;
  for (let st = 0; st < stacks; st++) {
    for (let sl = 0; sl < slices; sl++) {
      const a = st * stride + sl;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      if (st > 0) idx.push(a, c, b);
      if (st < stacks - 1) idx.push(b, c, d);
    }
  }
  return { positions: Float32Array.from(pos), normals: Float32Array.from(nor), indices: Uint32Array.from(idx) };
}

export interface SimPropGeomPrimitive {
  name: string;
  kind: "box" | "cylinder" | "sphere";
  /** Local position inside prop body (mm). */
  localPosMm: [number, number, number];
  /** Local unit quaternion `[w, x, y, z]` inside prop body. */
  localQuat: [number, number, number, number];
  /** Full size in mm (`[lx, ly, lz]` for box; `[diameter, diameter, height]` for cylinder; `[diameter, diameter, diameter]` for sphere). */
  sizeMm: [number, number, number];
  /** Triangulated mesh in prop-body-local mm (ready for Three.js & `viewRender.ts`). */
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
}

export interface SimPropRenderData {
  propId: string;
  name: string;
  bodyName: string;
  shape: SimPropShape;
  dynamic: boolean;
  posMm: [number, number, number];
  quat: [number, number, number, number];
  /** Row-major 4×4 world transform in mm. */
  transformMm: M16;
  color: string;
  rgba: [number, number, number, number];
  geoms: SimPropGeomPrimitive[];
}

/**
 * Produce Three.js and `viewRender.ts` geometry descriptors for `SimProp[]` that
 * match the MuJoCo prop geometry (`box`, `cylinder`, `sphere`, `ramp`, `table`)
 * identically down to local offsets, tilt angles, and colours.
 */
export function writeScenePropsThreeData(props: readonly SimProp[]): SimPropRenderData[] {
  const nameBody = uniqueNamer();
  return props.map((prop) => {
    const bodyName = nameBody(`prop_${mjcfName(prop.name, "prop")}`);
    const quat = eulerXyzDegToQuat(prop.rot_deg);
    const transformMm = matrixFromQuatPos(quat, prop.pos);
    const color = prop.color || DEFAULT_PROP_COLORS[prop.shape] || "#e07a5f";
    const rgba = colorToRgba(color, colorToRgba(DEFAULT_PROP_COLORS[prop.shape]));
    const geoms: SimPropGeomPrimitive[] = propGeomSpecs(prop).map((spec) => {
      const baseMesh =
        spec.kind === "cylinder"
          ? buildCylinderMesh(spec.sizeMm[0], spec.sizeMm[2])
          : spec.kind === "sphere"
            ? buildSphereMesh(spec.sizeMm[0])
            : buildBoxMesh(spec.sizeMm[0], spec.sizeMm[1], spec.sizeMm[2]);
      const placed = transformMeshLocal(baseMesh.positions, baseMesh.normals, spec.localPosMm, spec.localQuat);
      return {
        name: `${bodyName}_${spec.suffix}`,
        kind: spec.kind,
        localPosMm: spec.localPosMm,
        localQuat: spec.localQuat,
        sizeMm: spec.sizeMm,
        positions: placed.positions,
        normals: placed.normals,
        indices: baseMesh.indices,
      };
    });
    return {
      propId: prop.id,
      name: prop.name,
      bodyName,
      shape: prop.shape,
      dynamic: prop.dynamic,
      posMm: [...prop.pos],
      quat,
      transformMm,
      color,
      rgba,
      geoms,
    };
  });
}

// ------------------------------------------------------------------ MJCF compiler

export interface SimPartMesh {
  /** Vertex positions in part-local mm (xyz triples). */
  positions: ArrayLike<number>;
  /** Triangle indices (`null`/`undefined` for triangle soup). */
  indices?: ArrayLike<number> | null;
  /** Hex string or sRGB 0..1 triple. */
  color?: string | readonly [number, number, number] | null;
  /** Material density in g/cm³ (default `1.24` PLA). */
  density?: number | null;
  /** Optional explicit mass override in kg. */
  mass_kg?: number | null;
  /** Part-local bounding box in mm (used in `"box"` collision mode or when mesh has no triangles). */
  box?: Box | null;
  /** Display name of the part. */
  name?: string;
  material?: string;
}

export interface SimCompileOptions {
  robotName?: string;
  solve?: AssemblySolve | null;
  drives?: Record<string, Drive> | readonly Drive[];
  couplings?: readonly { joint: string; leader: string; multiplier: number; offset?: number }[];
  defaultDensity?: number;
  /**
   * When `false`, skips serializing full-resolution visual export STLs (`meshFiles` / `meshes`)
   * while still compiling exact inertias, `runnableXml`, and `workerMeshFiles` (3D convex hulls).
   * Ideal for interactive browser simulation; keep `true` (default) for `.mjz` / MuJoCo Live export.
   */
  includeExportMeshes?: boolean;
}

export interface SimBodyMapEntry {
  bodyName: string;
  linkId: string;
  instanceIds: string[];
  /** Instance-to-body local rigid transform (row-major 4×4, mm). */
  localTransforms: Record<string, M16>;
  /** Body's initial world frame (row-major 4×4, mm) at assembly pose. */
  initialFrame: M16;
  mass_kg: number;
  com_m: [number, number, number];
  isProp: boolean;
  propId?: string;
  floating?: boolean;
}

export interface SimJointMapEntry {
  jointName: string;
  mateId: string;
  mateName: string;
  parentBody?: string;
  childBody?: string;
  kind: "revolute" | "continuous" | "prismatic" | "fixed";
  axis: [number, number, number];
  /** SI limits `[lower, upper]` (rad or m), or `null` for continuous/fixed. */
  range: [number, number] | null;
  effort: number;
  velocity: number;
  actuatorName: string | null;
  /** 0-based index into MuJoCo `ctrl`, or `-1` if unactuated. */
  actuatorIndex: number;
  actuatorMode?: SimActuatorMode;
  unit: "deg" | "mm";
  initialValueSi: number;
  initialValueCad: number;
  mimic?: { leaderJoint: string; multiplier: number; offset: number };
}

export interface SimPropMapEntry {
  propId: string;
  name: string;
  bodyName: string;
  geomNames: string[];
  shape: SimPropShape;
  dynamic: boolean;
  start_mm: [number, number, number];
}

export interface SimMeshAsset {
  filename: string;
  path: string;
  data: Uint8Array;
  triangles: number;
  bodyName: string;
}

export interface SimCompileStats {
  /** Number of unique deduplicated STL assets emitted for `.mjz` / MuJoCo Live export. */
  uniqueExportMeshes: number;
  /** Number of unique deduplicated convex-hull STL assets emitted for the in-browser/MCP physics worker. */
  uniqueWorkerMeshes: number;
  /** Total source CAD triangles across all live assembly instances before deduplication/hulling. */
  rawTriangles: number;
  /** Total triangles across unique worker physics STL assets. */
  workerTriangles: number;
  /** Number of fastened-mate pairs fused into single rigid links. */
  fastenedMergedCount: number;
  /** Number of disconnected unmated parts kept fixed to prevent solver explosion. */
  unmatedFixedCount: number;
}

export interface SimCameraMapEntry {
  id: string;
  name: string;
  mjcfName: string;
  bodyName: string;
  posMm: [number, number, number];
  quat: [number, number, number, number];
  fovy: number;
  resolution: [number, number];
}

export interface SimSensorMapEntry {
  id: string;
  name: string;
  mjcfNames: string[];
  kind: SimSensorKind;
  bodyName?: string;
  jointName?: string;
}

export interface SimConveyorMapEntry {
  propId: string;
  name: string;
  geomName: string;
  speedMps: number;
  dirWorld: [number, number, number];
}

export interface SimCableMapEntry {
  id: string;
  name: string;
  mjcfName: string;
  mode: "tendon" | "chain";
  diameterMm: number;
  color: string;
  anchors: { bodyName: string; posMm: [number, number, number] }[];
  chainBodyNames?: string[];
}

export interface SimCompileOutput {
  robotXml: string;
  sceneXml: string;
  /** Single self-contained MuJoCo XML (no `<include>`), lean and optimized for in-memory WASM runners. */
  runnableXml: string;
  /** Deduplicated binary STL bytes for `.mjz` export & external viewers, keyed by filename. */
  meshFiles: Record<string, Uint8Array>;
  /** Lean deduplicated 3D convex-hull STLs for `runnableXml` (empty in `"box"` mode). */
  workerMeshFiles: Record<string, Uint8Array>;
  meshes: SimMeshAsset[];
  bodyMap: SimBodyMapEntry[];
  jointMap: SimJointMapEntry[];
  propMap: SimPropMapEntry[];
  cameraMap: SimCameraMapEntry[];
  sensorMap: SimSensorMapEntry[];
  conveyorMap: SimConveyorMapEntry[];
  cableMap: SimCableMapEntry[];
  config: SimConfig;
  groundOffsetM: number;
  hasMobileDrive: boolean;
  warnings: string[];
  checks: { name: string; ok: boolean; detail: string }[];
  stats: SimCompileStats;
}

const HALF_TURN_X: M16 = [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1];
const rotZM = (rad: number): M16 => {
  const c = Math.cos(rad), s = Math.sin(rad);
  return [c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
};
const transZM = (d: number): M16 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, d, 0, 0, 0, 1];

const JOINT_MATE_KINDS = new Set(["revolute", "slider", "cylindrical", "pin_slot", "fastened"]);
const PRIMARY_DOF: Record<string, string> = { revolute: "rz", slider: "tz", cylindrical: "tz", pin_slot: "rz" };

function mateWorldFrameA(m: Pick<Mate, "kind" | "offset" | "angle_offset" | "rotation_offset" | "flip">, c: Connector, ta: M16): M16 {
  const z0 = norm(c.z_axis);
  const x0 = orthoX(z0, c.x_axis);
  const y0 = cross(z0, x0);
  const o: Vec3 = [
    c.origin[0] + x0[0] * m.offset[0] + y0[0] * m.offset[1] + z0[0] * m.offset[2],
    c.origin[1] + x0[1] * m.offset[0] + y0[1] * m.offset[1] + z0[1] * m.offset[2],
    c.origin[2] + x0[2] * m.offset[0] + y0[2] * m.offset[1] + z0[2] * m.offset[2],
  ];
  const rx = ((m.rotation_offset?.[0] ?? 0) * Math.PI) / 180;
  const ry = ((m.rotation_offset?.[1] ?? 0) * Math.PI) / 180;
  const rz = (((m.kind === "angle" ? 0 : m.angle_offset ?? 0) + (m.rotation_offset?.[2] ?? 0)) * Math.PI) / 180;
  const rotL = (v: Vec3): Vec3 => {
    let [x, y, z] = v;
    if (rz) { const s = Math.sin(rz), c = Math.cos(rz); [x, y] = [c * x - s * y, s * x + c * y]; }
    if (ry) { const s = Math.sin(ry), c = Math.cos(ry); [x, z] = [c * x + s * z, -s * x + c * z]; }
    if (rx) { const s = Math.sin(rx), c = Math.cos(rx); [y, z] = [c * y - s * z, s * y + c * z]; }
    return [x, y, z];
  };
  const xl = rotL([1, 0, 0]);
  const zl = rotL(m.flip ? [0, 0, -1] : [0, 0, 1]);
  const x1: Vec3 = [0, 1, 2].map((k) => x0[k] * xl[0] + y0[k] * xl[1] + z0[k] * xl[2]) as Vec3;
  const z1: Vec3 = [0, 1, 2].map((k) => x0[k] * zl[0] + y0[k] * zl[1] + z0[k] * zl[2]) as Vec3;
  const origin = applyM(ta, o);
  const z = norm(rotateM(ta, z1));
  const x = orthoX(z, rotateM(ta, x1));
  const y = cross(z, x);
  return [
    x[0], y[0], z[0], origin[0],
    x[1], y[1], z[1], origin[1],
    x[2], y[2], z[2], origin[2],
    0, 0, 0, 1,
  ];
}

function analyticMateValue(m: Mate, ca: Connector, ta: M16, cb: Connector, tb: M16): number {
  if (m.kind === "fastened") return 0;
  const fa = mateWorldFrameA(m, ca, ta);
  const fb = mulM(tb, connectorMatrix(cb));
  const rel = mulM(invRigid(fa), fb);
  if (m.kind === "slider") return rel[11];
  return (Math.atan2(rel[4], rel[0]) * 180) / Math.PI;
}

interface LinkDef {
  id: string;
  name: string;
  instances: Instance[];
  fixed: boolean;
}

interface RawJoint {
  mate: Mate;
  parent: string;
  child: string;
  frameA: M16;
  valueCad: number;
  limitMin?: number;
  limitMax?: number;
}

/**
 * The order in which joints join the tree. A joint that closes a loop becomes a pivot constraint, which only a rotary
 * joint can be, so where a loop would leave a slider out, sliders go first (a slider-crank keeps its slide).
 */
function treeOrder<T extends { parent: string; child: string; mate: Mate }>(joints: readonly T[]): { tree: T[]; closing: T[] } {
  const split = (list: readonly T[]) => {
    const up = new Map<string, string>();
    const find = (x: string): string => {
      let r = x;
      while (up.has(r)) r = up.get(r)!;
      if (r !== x) up.set(x, r);
      return r;
    };
    const tree: T[] = [], closing: T[] = [];
    for (const j of list) {
      const a = find(j.parent), b = find(j.child);
      if (a === b) closing.push(j);
      else {
        up.set(a, b);
        tree.push(j);
      }
    }
    return { tree, closing };
  };
  const first = split(joints);
  const slides = (j: T) => j.mate.kind === "slider" || j.mate.kind === "fastened";
  if (!first.closing.some(slides)) return first;
  return split([...joints.filter(slides), ...joints.filter((j) => !slides(j))]);
}

interface TreeEdge {
  joint: RawJoint;
  parent: string;
  child: string;
  swapped: boolean;
}

interface PlacedMeshM {
  positions: Float32Array;
  indices: Uint32Array | null;
  triangles: number;
}

function splitMeshChunks(meshes: readonly PlacedMeshM[], maxTris = SIM_MJCF_MAX_FACES): PlacedMeshM[][] {
  const chunks: PlacedMeshM[][] = [];
  let cur: PlacedMeshM[] = [];
  let count = 0;
  const flush = () => {
    if (cur.length) chunks.push(cur);
    cur = [];
    count = 0;
  };
  for (const m of meshes) {
    if (m.triangles > maxTris) {
      flush();
      for (let start = 0; start < m.triangles; start += maxTris) {
        const take = Math.min(maxTris, m.triangles - start);
        const tri = new Float32Array(take * 9);
        for (let k = 0; k < take; k++) {
          for (let c = 0; c < 3; c++) {
            const v = m.indices ? m.indices[(start + k) * 3 + c] : (start + k) * 3 + c;
            tri[k * 9 + c * 3] = m.positions[v * 3];
            tri[k * 9 + c * 3 + 1] = m.positions[v * 3 + 1];
            tri[k * 9 + c * 3 + 2] = m.positions[v * 3 + 2];
          }
        }
        chunks.push([{ positions: tri, indices: null, triangles: take }]);
      }
      continue;
    }
    if (count + m.triangles > maxTris) flush();
    cur.push(m);
    count += m.triangles;
  }
  flush();
  return chunks;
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

const SIM_AUTO_UNMATED_FREE_LIMIT = 24;

function det3(m: M16): number {
  return (
    m[0] * (m[5] * m[10] - m[6] * m[9]) -
    m[1] * (m[4] * m[10] - m[6] * m[8]) +
    m[2] * (m[4] * m[9] - m[5] * m[8])
  );
}

/** Deterministic part-geometry deduplication key (canonical CAD source + fast vertex fingerprint). */
function meshDedupKey(inst: Instance, pm: SimPartMesh): string {
  const P = pm.positions;
  const I = pm.indices;
  const nv = Math.floor(P.length / 3);
  const ni = I ? I.length : 0;
  let h = 2166136261 >>> 0;
  const mix = (n: number) => {
    const q = Number.isFinite(n) ? Math.round(n * 100) : 0;
    h ^= q & 0xff; h = Math.imul(h, 16777619) >>> 0;
    h ^= (q >>> 8) & 0xff; h = Math.imul(h, 16777619) >>> 0;
    h ^= (q >>> 16) & 0xff; h = Math.imul(h, 16777619) >>> 0;
  };
  const step = Math.max(1, Math.floor(nv / 16));
  for (let i = 0; i < nv; i += step) {
    mix(P[i * 3]); mix(P[i * 3 + 1]); mix(P[i * 3 + 2]);
  }
  if (nv > 0) {
    const last = (nv - 1) * 3;
    mix(P[last]); mix(P[last + 1]); mix(P[last + 2]);
  }
  const src = inst.source;
  return `${src.document ?? ""}|${src.version ?? ""}|${src.tab}|${src.part}|${src.configuration ?? ""}|${nv}|${ni}|${h.toString(16)}`;
}

/**
 * Group live assembly instances into true rigid links:
 * 1. Explicit rigid groups (`assembly.groups`),
 * 2. Solo instances,
 * 3. Fastened-mate fusion (parts connected by non-suppressed `fastened` mates have 0 relative DoFs
 *    and behave as one rigid body — eliminating redundant bodies & spurious sibling fastener contacts
 *    while preserving per-part collision geoms and exact combined parallel-axis inertia).
 */
function buildRigidLinks(assembly: AssemblyData): {
  liveInstances: Instance[];
  linkOf: Map<string, string>;
  linksMap: Map<string, LinkDef>;
  linkOrder: string[];
  fastenedMergedCount: number;
} {
  const liveInstances = Object.values(assembly.instances).filter((i) => !i.suppressed);
  const baseLinkOf = new Map<string, string>();
  const baseLinks = new Map<string, LinkDef>();
  const baseOrder: string[] = [];

  type RawGroup = { id: string; name?: string; instances?: string[]; suppressed?: boolean };
  for (const g of Object.values(assembly.groups ?? {}) as RawGroup[]) {
    if (!g || g.suppressed || !Array.isArray(g.instances)) continue;
    const members = liveInstances.filter((i) => g.instances!.includes(i.id) && !baseLinkOf.has(i.id));
    if (!members.length) continue;
    for (const inst of members) baseLinkOf.set(inst.id, g.id);
    baseLinks.set(g.id, {
      id: g.id,
      name: g.name || members[0].name,
      instances: members,
      fixed: members.some((i) => i.fixed),
    });
    baseOrder.push(g.id);
  }
  for (const inst of liveInstances) {
    if (baseLinkOf.has(inst.id)) continue;
    const lid = `solo:${inst.id}`;
    baseLinkOf.set(inst.id, lid);
    baseLinks.set(lid, {
      id: lid,
      name: inst.name.replace(/ <(\d+)>$/, " ($1)"),
      instances: [inst],
      fixed: inst.fixed,
    });
    baseOrder.push(lid);
  }

  // Merge links connected by non-suppressed `fastened` mates into single rigid links.
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    let c = x;
    while (c !== r) {
      const n = parent.get(c) ?? r;
      parent.set(c, r);
      c = n;
    }
    return r;
  };
  const rankIdx = new Map<string, number>(baseOrder.map((id, idx) => [id, idx]));
  let fastenedMergedCount = 0;

  for (const m of Object.values(assembly.mates ?? {})) {
    if (m.suppressed || m.kind !== "fastened") continue;
    const ca = assembly.connectors[m.a];
    const cb = assembly.connectors[m.b];
    if (!ca || !cb) continue;
    const la = baseLinkOf.get(ca.instance);
    const lb = baseLinkOf.get(cb.instance);
    if (!la || !lb) continue;
    const ra = find(la), rb = find(lb);
    if (ra === rb) continue;
    // Prefer fixed link as canonical representative, then earlier linkOrder for deterministic naming.
    const fa = baseLinks.get(ra)!.fixed;
    const fb = baseLinks.get(rb)!.fixed;
    const keepA = fa !== fb ? fa : (rankIdx.get(ra) ?? 0) <= (rankIdx.get(rb) ?? 0);
    if (keepA) parent.set(rb, ra);
    else parent.set(ra, rb);
    fastenedMergedCount++;
  }

  if (fastenedMergedCount === 0) {
    return { liveInstances, linkOf: baseLinkOf, linksMap: baseLinks, linkOrder: baseOrder, fastenedMergedCount: 0 };
  }

  const linkOf = new Map<string, string>();
  const linksMap = new Map<string, LinkDef>();
  const linkOrder: string[] = [];
  for (const id of baseOrder) {
    const rep = find(id);
    const src = baseLinks.get(id)!;
    let dst = linksMap.get(rep);
    if (!dst) {
      const repDef = baseLinks.get(rep)!;
      dst = { id: rep, name: repDef.name, instances: [], fixed: repDef.fixed };
      linksMap.set(rep, dst);
      linkOrder.push(rep);
    }
    dst.fixed = dst.fixed || src.fixed;
    for (const inst of src.instances) {
      dst.instances.push(inst);
      linkOf.set(inst.id, rep);
    }
  }

  return { liveInstances, linkOf, linksMap, linkOrder, fastenedMergedCount };
}

/**
 * Compile an assembly, its part meshes, simulation configuration, scene props,
 * and joint programs into MuJoCo MJCF (`robot.xml`, `scene.xml`, self-contained
 * `runnableXml`) plus binary STL meshes and body/joint/prop metadata maps.
 */
export function compileAssemblyToMjcf(
  assembly: AssemblyData,
  partMeshes: ReadonlyMap<string, SimPartMesh>,
  rawConfig: Partial<SimConfig>,
  props: readonly SimProp[] = [],
  programs: readonly SimProgram[] = [],
  options: SimCompileOptions = {},
): SimCompileOutput {
  const warnings: string[] = [];
  const defaultDensity = options.defaultDensity && options.defaultDensity > 0 ? options.defaultDensity : SIM_DEFAULT_DENSITY_G_CM3;

  // Detect mobile drives from options, assembly collections, custom `drive_config`, or >=2 wheel mates.
  const rawDrives = options.drives ?? (assembly as AssemblyData & { drives?: Record<string, Drive> }).drives;
  const driveList: Drive[] = rawDrives
    ? Array.isArray(rawDrives) ? [...rawDrives] : Object.values(rawDrives)
    : [];
  const liveDrive = driveList.find((d) => d && !d.suppressed);
  const baseCfg = normalizeSimConfig(rawConfig);
  const customDrive = baseCfg.drive_config ?? null;
  const customWheelKeys = new Set<string>(
    [...(customDrive?.left_wheels ?? []), ...(customDrive?.right_wheels ?? [])].map((s) => s.trim().toLowerCase()),
  );
  const customSteerKeys = new Set<string>(
    (customDrive?.steer_joints ?? []).map((s) => s.trim().toLowerCase()),
  );
  const matchesKeySet = (m: Mate, keys: ReadonlySet<string>): boolean => {
    if (!keys.size) return false;
    return (
      keys.has(m.id.toLowerCase()) ||
      keys.has(m.name.toLowerCase()) ||
      keys.has(mjcfName(m.name, "joint").toLowerCase())
    );
  };
  const wheelByMate = new Map((liveDrive?.wheels ?? []).map((w) => [w.mate, w]));
  const steerByMate = new Map((liveDrive?.wheels ?? []).filter((w) => w.steer_mate).map((w) => [w.steer_mate!, w]));
  const isWheelMate = (m: Mate): boolean => {
    if (wheelByMate.has(m.id) || matchesKeySet(m, customWheelKeys)) return true;
    const isUnlimitedRotary = m.kind === "revolute" && !(m.limits?.some((l) => l.dof === "rz" && l.min != null && l.max != null));
    return isUnlimitedRotary && /wheel|tire|tyre|roller|drive_wheel|track/i.test(m.name);
  };
  const autoWheelMateCount = Object.values(assembly.mates ?? {}).filter((m) => !m.suppressed && isWheelMate(m)).length;
  const hasMobileDrive = !!liveDrive || !!customDrive || autoWheelMateCount >= 2;

  const config: SimConfig = {
    ...baseCfg,
    floating_base: rawConfig.floating_base !== undefined ? Boolean(rawConfig.floating_base) : (baseCfg.floating_base || hasMobileDrive),
  };

  // 1. Group live instances into rigid links (rigid groups + fastened-mate fusion + solo instances).
  const { liveInstances, linkOf, linksMap, linkOrder, fastenedMergedCount } = buildRigidLinks(assembly);

  // 2. Collect usable joints from mates.
  const solveValues = new Map<string, number>();
  if (options.solve) {
    for (const mr of options.solve.mates) {
      if (mr.values?.[0]) solveValues.set(mr.id, mr.values[0].value);
    }
  }
  const usableJoints: RawJoint[] = [];
  for (const m of Object.values(assembly.mates ?? {})) {
    if (m.suppressed || !JOINT_MATE_KINDS.has(m.kind)) continue;
    const ca = assembly.connectors[m.a];
    const cb = assembly.connectors[m.b];
    if (!ca || !cb) continue;
    const la = linkOf.get(ca.instance);
    const lb = linkOf.get(cb.instance);
    if (!la || !lb) continue;
    if (la === lb) {
      if (m.kind !== "fastened") warnings.push(`Mate "${m.name}" connects "${linksMap.get(la)?.name ?? la}" to itself; ignored.`);
      continue;
    }
    const ta = assembly.instances[ca.instance]?.transform ?? IDENT;
    const tb = assembly.instances[cb.instance]?.transform ?? IDENT;
    const frameA = mateWorldFrameA(m, ca, ta);
    const primary = PRIMARY_DOF[m.kind];
    const lim = primary ? m.limits?.find((l) => l.dof === primary) : undefined;
    const valueCad = solveValues.has(m.id) ? solveValues.get(m.id)! : analyticMateValue(m, ca, ta, cb, tb);
    usableJoints.push({
      mate: m,
      parent: la,
      child: lb,
      frameA,
      valueCad,
      limitMin: lim?.min,
      limitMax: lim?.max,
    });
  }

  // 3. Spanning forest (union-find), supporting both single-root trees and multiple free roots.
  const uf = new Map<string, string>();
  const ufFind = (x: string): string => {
    let r = x;
    while (uf.has(r) && uf.get(r) !== r) r = uf.get(r)!;
    uf.set(x, r);
    return r;
  };
  const { tree: spanning, closing } = treeOrder(usableJoints);
  for (const j of spanning) uf.set(ufFind(j.parent), ufFind(j.child));
  const loopJoints: RawJoint[] = [];
  for (const j of closing) {
    if (j.mate.kind === "slider" || j.mate.kind === "fastened") {
      warnings.push(`Mate "${j.mate.name}" closes a kinematic loop and was dropped from the MJCF tree.`);
    } else {
      loopJoints.push(j);
      if (j.mate.kind === "pin_slot") warnings.push(`Pin-slot mate "${j.mate.name}" closes a loop, where its pin is held in one place of the slot.`);
    }
  }

  // Choose primary root: mobile drive chassis > first fixed link > first link.
  const driveBaseLink = liveDrive ? linkOf.get(liveDrive.base) : undefined;
  const firstFixed = linkOrder.find((id) => linksMap.get(id)!.fixed);
  const primaryRoot = driveBaseLink ?? firstFixed ?? linkOrder[0];

  interface ComponentTree {
    root: string;
    floating: boolean;
    fixedByAssembly: boolean;
    edges: TreeEdge[];
    nodes: string[];
  }
  const components: ComponentTree[] = [];
  const visited = new Set<string>();

  const bfsComponent = (rootId: string, isPrimary: boolean) => {
    visited.add(rootId);
    const nodes = [rootId];
    const edges: TreeEdge[] = [];
    for (let qi = 0; qi < nodes.length; qi++) {
      const cur = nodes[qi];
      for (const j of spanning) {
        if (j.parent !== cur && j.child !== cur) continue;
        const other = j.parent === cur ? j.child : j.parent;
        if (visited.has(other)) continue;
        visited.add(other);
        nodes.push(other);
        edges.push({ joint: j, parent: cur, child: other, swapped: j.parent !== cur });
      }
    }
    const compFixed = nodes.some((id) => linksMap.get(id)!.fixed);
    const floating = isPrimary
      ? config.floating_base
      : !compFixed || config.floating_base;
    components.push({ root: rootId, floating, fixedByAssembly: compFixed, edges, nodes });
  };

  if (primaryRoot) bfsComponent(primaryRoot, true);
  // Any disconnected links become additional independent roots (fixed if anchored, floating if loose).
  for (const id of linkOrder) {
    if (!visited.has(id)) {
      // Prefer a fixed member of this component as its root if one exists.
      const cid = ufFind(id);
      const compFixedRoot = linkOrder.find((x) => !visited.has(x) && ufFind(x) === cid && linksMap.get(x)!.fixed);
      bfsComponent(compFixedRoot ?? id, false);
    }
  }

  // Guard large imported assemblies with dozens/hundreds of unmated parts from spawning
  // hundreds of 6-DOF freejoints (O(nv²) solver RAM + initial overlap explosion).
  const unmatedMode: SimUnmatedMode = config.unmated_mode ?? "auto";
  const looseSecondary = components.filter((c, idx) => idx > 0 && c.edges.length === 0 && !c.fixedByAssembly);
  let unmatedFixedCount = 0;
  const fixLooseUnmated =
    unmatedMode === "fixed" ||
    (unmatedMode === "auto" && looseSecondary.length > SIM_AUTO_UNMATED_FREE_LIMIT);
  if (fixLooseUnmated) {
    for (const c of looseSecondary) {
      if (c.floating) {
        c.floating = false;
        unmatedFixedCount++;
      }
    }
    if (unmatedMode === "auto" && unmatedFixedCount > 0) {
      warnings.push(
        `${unmatedFixedCount} unmated parts were kept fixed to prevent solver explosion (${unmatedFixedCount * 6} loose DoFs). Mate moving parts or switch Unmated parts → Dynamic in Physics world.`,
      );
    }
  }

  // 4. Compute lowest world Z across all links for floating-base floor placement.
  let minWorldZMm = Infinity;
  for (const inst of liveInstances) {
    const pm = partMeshes.get(inst.id);
    const t = inst.transform;
    if (pm && pm.positions.length >= 3) {
      const P = pm.positions;
      for (let i = 0; i + 2 < P.length; i += 3) {
        const z = t[8] * P[i] + t[9] * P[i + 1] + t[10] * P[i + 2] + t[11];
        if (z < minWorldZMm) minWorldZMm = z;
      }
    } else if (pm?.box) {
      for (const x of [pm.box.min[0], pm.box.max[0]]) {
        for (const y of [pm.box.min[1], pm.box.max[1]]) {
          for (const z of [pm.box.min[2], pm.box.max[2]]) {
            const wz = t[8] * x + t[9] * y + t[10] * z + t[11];
            if (wz < minWorldZMm) minWorldZMm = wz;
          }
        }
      }
    } else {
      if (t[11] < minWorldZMm) minWorldZMm = t[11];
    }
  }
  const groundZM = Number.isFinite(minWorldZMm) ? minWorldZMm / 1000 : 0;
  const groundOffsetM = config.floating_base && config.floor ? -groundZM : 0;

  // 5. Assign unique body & joint names, compute link frames (mm).
  const nameBody = uniqueNamer();
  const nameJoint = uniqueNamer();
  const bodyNameOf = new Map<string, string>();
  const linkFrame = new Map<string, M16>();
  const edgeParentFrame = new Map<TreeEdge, M16>();

  for (let ci = 0; ci < components.length; ci++) {
    const comp = components[ci];
    const rootLink = linksMap.get(comp.root)!;
    // Primary root sits at assembly origin I4 (lifted by groundOffsetM in MuJoCo XML when floating);
    // secondary floating roots sit at their first instance's translation for clean freejoint conditioning.
    let rootFrame: M16 = [...IDENT];
    if (ci > 0 && comp.floating && rootLink.instances[0]) {
      const t0 = rootLink.instances[0].transform;
      rootFrame = [1, 0, 0, t0[3], 0, 1, 0, t0[7], 0, 0, 1, t0[11], 0, 0, 0, 1];
    }
    linkFrame.set(comp.root, rootFrame);
    for (const id of comp.nodes) {
      bodyNameOf.set(id, nameBody(mjcfName(linksMap.get(id)!.name, "link")));
    }
    for (const e of comp.edges) {
      const m = e.joint.mate;
      const v = e.joint.valueCad;
      const motion = m.kind === "slider" ? transZM(v) : m.kind === "fastened" ? IDENT : rotZM((v * Math.PI) / 180);
      const jp = e.swapped ? mulM(mulM(e.joint.frameA, motion), HALF_TURN_X) : e.joint.frameA;
      edgeParentFrame.set(e, jp);
      linkFrame.set(e.child, mulM(jp, motion));
    }
  }

  // 6. Build per-link exact inertia, deduplicated part meshes (for export) & lean 3D convex-hull
  //    worker collision meshes (for runnableXml / WASM worker), and bodyMap.
  const meshAssets: SimMeshAsset[] = [];
  const meshFiles: Record<string, Uint8Array> = {};
  const assetXmlLines: string[] = [];
  const seenExportAssets = new Set<string>();
  const nameExportAsset = uniqueNamer();

  const workerMeshFiles: Record<string, Uint8Array> = {};
  const workerAssetXmlLines: string[] = [];
  const seenWorkerAssets = new Set<string>();
  const nameWorkerAsset = uniqueNamer();
  let rawTriangles = 0;
  let workerTriangles = 0;

  // Estimate unique source part count to select adaptive convex-hull direction budget
  // (keeps full high-fidelity 282-dir hulls up to 80 unique parts, 154-dir hulls for 81+ unique parts).
  const uniquePartKeys = new Set<string>();
  for (const inst of liveInstances) {
    const pm = partMeshes.get(inst.id);
    if (pm && triCountOf(pm.positions, pm.indices) > 0) uniquePartKeys.add(meshDedupKey(inst, pm));
  }
  const hullFibDirs = uniquePartKeys.size > 80 ? 128 : 256;

  const registerExportMeshAsset = (baseName: string, data: Uint8Array, triangles: number, bodyName: string): string => {
    const meshName = nameExportAsset(mjcfName(baseName, "mesh"));
    const filename = `${meshName}.stl`;
    if (!seenExportAssets.has(meshName)) {
      seenExportAssets.add(meshName);
      meshFiles[filename] = data;
      meshAssets.push({ filename, path: `meshes/${filename}`, data, triangles, bodyName });
      assetXmlLines.push(`    <mesh name="${attr(meshName)}" file="${attr(filename)}" inertia="convex"/>`);
    }
    return meshName;
  };

  const registerWorkerMeshAsset = (baseName: string, data: Uint8Array, triangles: number): string => {
    const meshName = nameWorkerAsset(mjcfName(baseName, "hull"));
    const filename = `${meshName}.stl`;
    if (!seenWorkerAssets.has(meshName)) {
      seenWorkerAssets.add(meshName);
      workerMeshFiles[filename] = data;
      workerTriangles += triangles;
      workerAssetXmlLines.push(`    <mesh name="${attr(meshName)}" file="${attr(filename)}" maxhullvert="128"/>`);
    }
    return meshName;
  };

  // Deduplication caches keyed by `meshDedupKey(inst, pm)` (part-local metres, reused across identical instances).
  const includeExportMeshes = options.includeExportMeshes !== false;
  const exportPartCache = new Map<string, string[]>();
  const workerPartCache = new Map<string, string | null>();
  const localInertiaCache = new Map<string, MeshInertiaResult>();

  const getOrCreateExportPartMeshes = (key: string, pm: SimPartMesh, hintName: string, bodyName: string): string[] => {
    if (!includeExportMeshes) return [];
    const hit = exportPartCache.get(key);
    if (hit) return hit;
    const nv = Math.floor(pm.positions.length / 3);
    const posM = new Float32Array(nv * 3);
    for (let i = 0; i < nv * 3; i++) posM[i] = pm.positions[i] * 0.001;
    const idxArr = pm.indices ? (pm.indices instanceof Uint32Array ? pm.indices : Uint32Array.from(pm.indices)) : null;
    const tris = triCountOf(pm.positions, pm.indices);
    const chunks = splitMeshChunks([{ positions: posM, indices: idxArr, triangles: tris }], SIM_MJCF_MAX_FACES);
    const names = chunks.map((chunk, idx) => {
      const cTris = chunk.reduce((s, m) => s + m.triangles, 0);
      const base = chunks.length === 1 ? hintName : `${hintName}_p${idx}`;
      return registerExportMeshAsset(base, writeMultiMeshBinaryStl(chunk, 1), cTris, bodyName);
    });
    exportPartCache.set(key, names);
    return names;
  };

  const getOrCreateWorkerHullMesh = (key: string, pm: SimPartMesh, hintName: string): string | null => {
    if (workerPartCache.has(key)) return workerPartCache.get(key)!;
    const hull = computeConvexHull3D(pm.positions, 0.001, { maxExactVerts: 256, fibDirs: hullFibDirs });
    if (!hull) {
      workerPartCache.set(key, null);
      return null;
    }
    const stl = writeBinaryStl(hull.positionsM, hull.indices, 1);
    const name = registerWorkerMeshAsset(hintName, stl, hull.triangles);
    workerPartCache.set(key, name);
    return name;
  };

  const partLocalBboxMm = (pm: SimPartMesh): { min: Vec3; max: Vec3 } | null => {
    const nv = Math.floor(pm.positions.length / 3);
    if (nv > 0) {
      let lo0 = Infinity, lo1 = Infinity, lo2 = Infinity;
      let hi0 = -Infinity, hi1 = -Infinity, hi2 = -Infinity;
      for (let i = 0; i < nv; i++) {
        const x = pm.positions[i * 3], y = pm.positions[i * 3 + 1], z = pm.positions[i * 3 + 2];
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
        if (x < lo0) lo0 = x; if (y < lo1) lo1 = y; if (z < lo2) lo2 = z;
        if (x > hi0) hi0 = x; if (y > hi1) hi1 = y; if (z > hi2) hi2 = z;
      }
      if (Number.isFinite(lo0)) return { min: [lo0, lo1, lo2], max: [hi0, hi1, hi2] };
    }
    if (pm.box) {
      return {
        min: [pm.box.min[0], pm.box.min[1], pm.box.min[2]],
        max: [pm.box.max[0], pm.box.max[1], pm.box.max[2]],
      };
    }
    return null;
  };

  const poseAttrs = (posM: [number, number, number], quat: [number, number, number, number]): string => {
    const hasPos = Math.abs(posM[0]) > 1e-9 || Math.abs(posM[1]) > 1e-9 || Math.abs(posM[2]) > 1e-9;
    const hasQuat = Math.abs(quat[0] - 1) > 1e-7 || Math.abs(quat[1]) > 1e-7 || Math.abs(quat[2]) > 1e-7 || Math.abs(quat[3]) > 1e-7;
    return `${hasPos ? ` pos="${vecStr(posM)}"` : ""}${hasQuat ? ` quat="${vecStr(quat)}"` : ""}`;
  };

  interface CompiledLink {
    linkId: string;
    bodyName: string;
    mass: number;
    comM: [number, number, number];
    fullinertia: [number, number, number, number, number, number];
    geomLines: string[];
    workerGeomLines: string[];
    usesCollisionClass: boolean;
    clampedInertia: boolean;
    openMesh: boolean;
  }
  const compiledLinks = new Map<string, CompiledLink>();
  const bodyMap: SimBodyMapEntry[] = [];
  const clampedLinks: string[] = [];

  for (let ci = 0; ci < components.length; ci++) {
    const comp = components[ci];
    const liftMm = ci === 0 ? groundOffsetM * 1000 : 0;
    const parentEdgeByChild = new Map<string, TreeEdge>();
    for (const e of comp.edges) parentEdgeByChild.set(e.child, e);

    for (const lid of comp.nodes) {
      const link = linksMap.get(lid)!;
      const bName = bodyNameOf.get(lid)!;
      const F = linkFrame.get(lid)!;
      const toLink = invRigid(F);
      const parentEdge = parentEdgeByChild.get(lid);
      const isWheelLink =
        !!parentEdge &&
        (isWheelMate(parentEdge.joint.mate) ||
          (parentEdge.joint.mate.kind === "revolute" &&
            /wheel|tire|tyre|roller/i.test(`${link.name} ${link.instances.map((i) => i.name).join(" ")}`)));
      const localTransforms: Record<string, M16> = {};
      const partInertias: { mass: number; com: [number, number, number]; inertia: readonly number[] }[] = [];
      let primaryRgba: [number, number, number, number] | null = null;
      let linkOpen = false;
      let linkClamped = false;

      const exportVisualGeoms: string[] = [];
      const exportCollisionGeoms: string[] = [];
      const workerCollisionGeoms: string[] = [];
      let usesCollisionClass = config.collision_mode === "box" || isWheelLink;
      let hadAnyPartGeom = false;
      let colIdx = 0;

      // For wheel links, accumulate exact link-frame radial & axial bounds around the hinge Z axis
      // so we emit an analytical smooth MuJoCo `<geom type="cylinder"/>` collider (never square boxes!).
      let wheelMaxR = 0;
      let wheelMinZ = Infinity;
      let wheelMaxZ = -Infinity;
      let wheelSumX = 0;
      let wheelSumY = 0;
      let wheelCount = 0;
      const sampleWheelPt = (xMm: number, yMm: number, zMm: number) => {
        const xm = xMm / 1000, ym = yMm / 1000, zm = zMm / 1000;
        const r = Math.hypot(xm, ym);
        if (r > wheelMaxR) wheelMaxR = r;
        if (zm < wheelMinZ) wheelMinZ = zm;
        if (zm > wheelMaxZ) wheelMaxZ = zm;
        wheelSumX += xm;
        wheelSumY += ym;
        wheelCount++;
      };

      for (const inst of link.instances) {
        const localM = mulM(toLink, inst.transform);
        localTransforms[inst.id] = localM;
        const pm = partMeshes.get(inst.id);
        const rgba = colorToRgba(pm?.color);
        if (!primaryRgba && pm?.color) primaryRgba = rgba;
        const rgbaStr = vecStr(rgba);
        const rho = pm?.density != null && pm.density > 0 ? pm.density : defaultDensity;
        const triCount = pm ? triCountOf(pm.positions, pm.indices) : 0;
        rawTriangles += triCount;

        const rigid = det3(localM) > 0.5;
        const localPosM: [number, number, number] = [localM[3] / 1000, localM[7] / 1000, localM[11] / 1000];
        const localQuat = quatOfMatrix(localM);

        // Compute exact OBB (rigid transform) or link-frame AABB (mirrored) for box mode & flat-mesh fallback.
        const computePartBox = (): { posM: [number, number, number]; quat: [number, number, number, number]; halfSizeM: [number, number, number] } | null => {
          if (!pm) return null;
          const lb = partLocalBboxMm(pm);
          if (!lb) return null;
          if (rigid) {
            const cMm: Vec3 = [(lb.min[0] + lb.max[0]) * 0.5, (lb.min[1] + lb.max[1]) * 0.5, (lb.min[2] + lb.max[2]) * 0.5];
            const cLink = applyM(localM, cMm);
            return {
              posM: [cLink[0] / 1000, cLink[1] / 1000, cLink[2] / 1000],
              quat: localQuat,
              halfSizeM: [
                Math.max(0.001, (lb.max[0] - lb.min[0]) / 2000),
                Math.max(0.001, (lb.max[1] - lb.min[1]) / 2000),
                Math.max(0.001, (lb.max[2] - lb.min[2]) / 2000),
              ],
            };
          }
          const corners: Vec3[] = [];
          for (const x of [lb.min[0], lb.max[0]]) {
            for (const y of [lb.min[1], lb.max[1]]) {
              for (const z of [lb.min[2], lb.max[2]]) corners.push(applyM(localM, [x, y, z]));
            }
          }
          const lo = [0, 1, 2].map((k) => Math.min(...corners.map((c) => c[k])) / 1000);
          const hi = [0, 1, 2].map((k) => Math.max(...corners.map((c) => c[k])) / 1000);
          return {
            posM: [(lo[0] + hi[0]) * 0.5, (lo[1] + hi[1]) * 0.5, (lo[2] + hi[2]) * 0.5],
            quat: [1, 0, 0, 0],
            halfSizeM: [Math.max(0.001, (hi[0] - lo[0]) * 0.5), Math.max(0.001, (hi[1] - lo[1]) * 0.5), Math.max(0.001, (hi[2] - lo[2]) * 0.5)],
          };
        };

        if (pm && triCount > 0) {
          if (isWheelLink) {
            const P = pm.positions;
            const nv = Math.floor(P.length / 3);
            const stride = Math.max(1, Math.floor(nv / 2000));
            for (let i = 0; i < nv; i += stride) {
              const pL = applyM(localM, [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]);
              sampleWheelPt(pL[0], pL[1], pL[2]);
            }
          }
          // ALWAYS compute exact mass, COM, and 3×3 inertia from the ORIGINAL full-resolution CAD mesh!
          // Cache part-local exact inertia per unique (mesh, density, massOverride) for rigid transforms (O(1) rotation/shift).
          const dKey = meshDedupKey(inst, pm);
          const worldRigid = det3(inst.transform) > 0.5;
          let mi: { mass: number; com: [number, number, number]; inertia: readonly number[]; openMesh: boolean; clamped: boolean };
          if (worldRigid) {
            const iKey = `${dKey}|${rho}|${pm.mass_kg ?? ""}`;
            let loc = localInertiaCache.get(iKey);
            if (!loc) {
              loc = computeMeshInertia(pm.positions, pm.indices, rho, undefined, pm.mass_kg);
              localInertiaCache.set(iKey, loc);
            }
            const t = inst.transform;
            const R = [t[0], t[1], t[2], t[4], t[5], t[6], t[8], t[9], t[10]];
            const comW: [number, number, number] = [
              R[0] * loc.com[0] + R[1] * loc.com[1] + R[2] * loc.com[2] + t[3] / 1000,
              R[3] * loc.com[0] + R[4] * loc.com[1] + R[5] * loc.com[2] + t[7] / 1000,
              R[6] * loc.com[0] + R[7] * loc.com[1] + R[8] * loc.com[2] + t[11] / 1000,
            ];
            mi = {
              mass: loc.mass,
              com: comW,
              inertia: rotateTensor3(loc.inertia, R),
              openMesh: loc.openMesh,
              clamped: loc.clamped,
            };
          } else {
            mi = computeMeshInertia(pm.positions, pm.indices, rho, inst.transform, pm.mass_kg);
          }
          partInertias.push({ mass: mi.mass, com: mi.com, inertia: mi.inertia });
          if (mi.openMesh) linkOpen = true;
          if (mi.clamped) linkClamped = true;
          hadAnyPartGeom = true;

          const partHint = link.instances.length === 1 ? bName : mjcfName(pm.name || inst.name, bName);
          let expMeshNames: string[];
          let wrkMeshName: string | null = null;
          let gPoseAttr = "";

          if (rigid) {
            expMeshNames = getOrCreateExportPartMeshes(dKey, pm, partHint, bName);
            if (config.collision_mode !== "box") {
              wrkMeshName = getOrCreateWorkerHullMesh(dKey, pm, partHint);
            }
            gPoseAttr = poseAttrs(localPosM, localQuat);
          } else {
            // Mirrored/scaled instance: bake transform into link-frame mesh (flip winding when det < 0).
            const nv = Math.floor(pm.positions.length / 3);
            const posM = new Float32Array(nv * 3);
            for (let i = 0; i < nv; i++) {
              const x = pm.positions[i * 3], y = pm.positions[i * 3 + 1], z = pm.positions[i * 3 + 2];
              posM[i * 3] = (localM[0] * x + localM[1] * y + localM[2] * z + localM[3]) / 1000;
              posM[i * 3 + 1] = (localM[4] * x + localM[5] * y + localM[6] * z + localM[7]) / 1000;
              posM[i * 3 + 2] = (localM[8] * x + localM[9] * y + localM[10] * z + localM[11]) / 1000;
            }
            let idxArr = pm.indices ? (pm.indices instanceof Uint32Array ? pm.indices.slice() : Uint32Array.from(pm.indices)) : null;
            if (det3(localM) < 0) {
              if (idxArr) {
                for (let t = 0; t + 2 < idxArr.length; t += 3) {
                  const tmp = idxArr[t + 1]; idxArr[t + 1] = idxArr[t + 2]; idxArr[t + 2] = tmp;
                }
              } else {
                for (let t = 0; t + 8 < posM.length; t += 9) {
                  for (let k = 0; k < 3; k++) {
                    const tmp = posM[t + 3 + k]; posM[t + 3 + k] = posM[t + 6 + k]; posM[t + 6 + k] = tmp;
                  }
                }
              }
            }
            if (includeExportMeshes) {
              const chunks = splitMeshChunks([{ positions: posM, indices: idxArr, triangles: triCount }], SIM_MJCF_MAX_FACES);
              expMeshNames = chunks.map((chunk, idx) => {
                const cTris = chunk.reduce((s, m) => s + m.triangles, 0);
                const base = chunks.length === 1 ? `${partHint}_mir` : `${partHint}_mir_p${idx}`;
                return registerExportMeshAsset(base, writeMultiMeshBinaryStl(chunk, 1), cTris, bName);
              });
            } else {
              expMeshNames = [];
            }
            if (config.collision_mode !== "box") {
              const hull = computeConvexHull3D(posM, 1, { maxExactVerts: 256, fibDirs: hullFibDirs });
              if (hull) {
                wrkMeshName = registerWorkerMeshAsset(`${partHint}_mir`, writeBinaryStl(hull.positionsM, hull.indices, 1), hull.triangles);
              }
            }
          }

          if (isWheelLink) {
            // Visual stays the detailed CAD wheel mesh; analytical cylinder collider is emitted once below.
            for (const mn of expMeshNames) {
              exportVisualGeoms.push(`<geom class="visual" mesh="${attr(mn)}"${gPoseAttr} rgba="${rgbaStr}"/>`);
            }
          } else if (config.collision_mode === "box") {
            for (const mn of expMeshNames) {
              exportVisualGeoms.push(`<geom class="visual" mesh="${attr(mn)}"${gPoseAttr} rgba="${rgbaStr}"/>`);
            }
            const box = computePartBox();
            if (box) {
              const bLine = `<geom name="${attr(bName)}_col_${colIdx}" class="collision" type="box"${poseAttrs(box.posM, box.quat)} size="${vecStr(box.halfSizeM)}" rgba="${rgbaStr}"/>`;
              exportCollisionGeoms.push(bLine);
              workerCollisionGeoms.push(bLine);
              colIdx++;
            }
          } else {
            for (const mn of expMeshNames) {
              const gName = `${bName}_geom_${colIdx}`;
              exportCollisionGeoms.push(`<geom name="${attr(gName)}" class="visual_collision" mesh="${attr(mn)}"${gPoseAttr} rgba="${rgbaStr}"/>`);
              colIdx++;
            }
            if (wrkMeshName) {
              const wName = `${bName}_geom_${workerCollisionGeoms.length}`;
              workerCollisionGeoms.push(`<geom name="${attr(wName)}" class="visual_collision" mesh="${attr(wrkMeshName)}"${gPoseAttr} rgba="${rgbaStr}"/>`);
            } else {
              const box = computePartBox();
              if (box) {
                const wName = `${bName}_geom_${workerCollisionGeoms.length}`;
                workerCollisionGeoms.push(`<geom name="${attr(wName)}" class="visual_collision" type="box"${poseAttrs(box.posM, box.quat)} size="${vecStr(box.halfSizeM)}" rgba="${rgbaStr}"/>`);
              }
            }
          }
        } else if (pm?.box) {
          if (isWheelLink) {
            for (const x of [pm.box.min[0], pm.box.max[0]]) {
              for (const y of [pm.box.min[1], pm.box.max[1]]) {
                for (const z of [pm.box.min[2], pm.box.max[2]]) {
                  const pL = applyM(localM, [x, y, z]);
                  sampleWheelPt(pL[0], pL[1], pL[2]);
                }
              }
            }
          }
          const bi = computeBoxInertia(pm.box, rho, inst.transform, pm.mass_kg);
          partInertias.push({ mass: bi.mass, com: bi.com, inertia: bi.inertia });
          if (bi.clamped) linkClamped = true;
          hadAnyPartGeom = true;
          if (config.collision_mode === "mesh") {
            warnings.push(`Link "${bName}" has no triangle mesh for mesh collision mode; falling back to box primitives.`);
          }
          if (!isWheelLink) {
            const box = computePartBox();
            if (box) {
              const cls = config.collision_mode === "box" ? "collision" : "visual_collision";
              const gName = config.collision_mode === "box" ? `${bName}_col_${colIdx}` : `${bName}_geom_${colIdx}`;
              const line = `<geom name="${attr(gName)}" class="${cls}" type="box"${poseAttrs(box.posM, box.quat)} size="${vecStr(box.halfSizeM)}" rgba="${rgbaStr}"/>`;
              exportCollisionGeoms.push(line);
              workerCollisionGeoms.push(line);
              colIdx++;
            }
          }
        } else {
          warnings.push(`Instance "${inst.name}" in link "${bName}" has no mesh or bounding box; placeholder mass/box used.`);
          linkClamped = true;
        }
      }

      const combined = combineBodyInertias(partInertias, F);
      if (combined.clamped) linkClamped = true;
      if (linkClamped) clampedLinks.push(bName);

      const rgbaFallback = vecStr(primaryRgba ?? [0.68, 0.72, 0.78, 1]);
      // Emit smooth analytical cylinder collider for wheels (aligned to hinge Z axis [0, 0, 1])
      // with high rubber-like rolling traction so wheels never turn into square blocks!
      if (isWheelLink && wheelCount > 0 && wheelMaxR > 0.004 && Number.isFinite(wheelMinZ)) {
        const cx = wheelSumX / wheelCount;
        const cy = wheelSumY / wheelCount;
        const cz = (wheelMinZ + wheelMaxZ) * 0.5;
        const halfW = Math.max(0.002, (wheelMaxZ - wheelMinZ) * 0.5);
        // When bbox corners were sampled (no mesh), max corner hypot is sqrt(2)*R -> use radius = maxR / sqrt(2) only if pure box.
        const posM: [number, number, number] = [Math.abs(cx) < wheelMaxR * 0.25 ? cx : 0, Math.abs(cy) < wheelMaxR * 0.25 ? cy : 0, cz];
        const cylLine = `<geom name="${attr(bName)}_wheel_col" class="collision" type="cylinder"${poseAttrs(posM, [1, 0, 0, 0])} size="${fmt(wheelMaxR)} ${fmt(halfW)}" friction="1.2 0.01 0.002" rgba="${rgbaFallback}"/>`;
        exportCollisionGeoms.push(cylLine);
        workerCollisionGeoms.push(cylLine);
      }
      // Keep clean `${bName}_geom` name when a link has exactly 1 collision geom (matches existing conventions & tests).
      if (exportCollisionGeoms.length === 1 && !usesCollisionClass) {
        exportCollisionGeoms[0] = exportCollisionGeoms[0].replace(`name="${attr(bName)}_geom_0"`, `name="${attr(bName)}_geom"`);
      }
      if (workerCollisionGeoms.length === 1 && !usesCollisionClass) {
        workerCollisionGeoms[0] = workerCollisionGeoms[0].replace(`name="${attr(bName)}_geom_0"`, `name="${attr(bName)}_geom"`);
      }

      let geomLines: string[];
      let workerGeomLines: string[];
      if (hadAnyPartGeom && (exportCollisionGeoms.length > 0 || workerCollisionGeoms.length > 0)) {
        geomLines = [...exportVisualGeoms, ...exportCollisionGeoms];
        workerGeomLines = workerCollisionGeoms.length > 0 ? workerCollisionGeoms : exportCollisionGeoms;
      } else {
        usesCollisionClass = false;
        const placeholder = `<geom name="${attr(bName)}_geom" class="visual_collision" type="box" size="0.005 0.005 0.005" rgba="${rgbaFallback}"/>`;
        geomLines = [placeholder];
        workerGeomLines = [placeholder];
      }

      compiledLinks.set(lid, {
        linkId: lid,
        bodyName: bName,
        mass: combined.mass,
        comM: combined.com,
        fullinertia: combined.fullinertia,
        geomLines,
        workerGeomLines,
        usesCollisionClass,
        clampedInertia: linkClamped,
        openMesh: linkOpen,
      });

      const initialFrame: M16 = [...F];
      initialFrame[11] += liftMm;
      bodyMap.push({
        bodyName: bName,
        linkId: lid,
        instanceIds: link.instances.map((i) => i.id),
        localTransforms,
        initialFrame,
        mass_kg: combined.mass,
        com_m: combined.com,
        isProp: false,
        floating: lid === comp.root ? comp.floating : false,
      });
    }
  }

  // 7. Compile joints, equalities (mimic), actuators, sensors, and keyframe order.
  interface CompiledJoint {
    edge: TreeEdge;
    jointName: string;
    mateId: string;
    mateName: string;
    parentBody: string;
    childBody: string;
    originM: [number, number, number];
    quat: [number, number, number, number];
    kind: "revolute" | "continuous" | "prismatic" | "fixed";
    range: [number, number] | null;
    effort: number;
    velocity: number;
    valueSi: number;
    valueCad: number;
    unit: "deg" | "mm";
    isWheel: boolean;
    mimic?: { leaderJoint: string; multiplier: number; offset: number };
    actuatorName: string | null;
    actuatorIndex: number;
    actuatorMode?: SimActuatorMode;
    program?: SimProgram;
  }

  const compiledJoints: CompiledJoint[] = [];
  const childEdgesByParent = new Map<string, CompiledJoint[]>();
  const jointByMateId = new Map<string, CompiledJoint>();

  for (const comp of components) {
    for (const e of comp.edges) {
      const m = e.joint.mate;
      const jName = nameJoint(mjcfName(m.name, "joint"));
      const jp = edgeParentFrame.get(e)!;
      const parentF = linkFrame.get(e.parent)!;
      const rel = mulM(invRigid(parentF), jp);
      const originM: [number, number, number] = [rel[3] / 1000, rel[7] / 1000, rel[11] / 1000];
      const quat = quatOfMatrix(rel);
      const finite = (v: number | undefined): v is number => v != null && Number.isFinite(v);

      let kind: CompiledJoint["kind"];
      let range: [number, number] | null = null;
      let effort = DEFAULT_ROTARY_EFFORT;
      let velocity = DEFAULT_ROTARY_VELOCITY;
      let isWheel = false;

      if (m.kind === "fastened") {
        kind = "fixed";
      } else if (m.kind === "slider") {
        kind = "prismatic";
        effort = DEFAULT_PRISMATIC_EFFORT;
        velocity = DEFAULT_PRISMATIC_VELOCITY;
        let lo = finite(e.joint.limitMin) ? e.joint.limitMin / 1000 : -DEFAULT_PRISMATIC_RANGE;
        let hi = finite(e.joint.limitMax) ? e.joint.limitMax / 1000 : DEFAULT_PRISMATIC_RANGE;
        if (lo > hi) [lo, hi] = [hi, lo];
        range = [lo, hi];
      } else if (wheelByMate.has(m.id) || steerByMate.has(m.id) || matchesKeySet(m, customWheelKeys) || matchesKeySet(m, customSteerKeys)) {
        kind = "continuous";
        const w = wheelByMate.get(m.id);
        if (w || matchesKeySet(m, customWheelKeys)) {
          isWheel = true;
          if (w?.motor?.stall_torque) effort = w.motor.stall_torque;
          if (w?.motor?.no_load_rpm) velocity = (w.motor.no_load_rpm * 2 * Math.PI) / 60;
          if (customDrive?.max_speed) velocity = Math.max(velocity, customDrive.max_speed);
        } else if (matchesKeySet(m, customSteerKeys)) {
          kind = "revolute";
          const lo = finite(e.joint.limitMin) ? (e.joint.limitMin * Math.PI) / 180 : -0.7;
          const hi = finite(e.joint.limitMax) ? (e.joint.limitMax * Math.PI) / 180 : 0.7;
          range = lo <= hi ? [lo, hi] : [hi, lo];
        }
      } else {
        if (m.kind === "cylindrical") {
          warnings.push(`Cylindrical mate "${m.name}" compiled as a rotary hinge (slide DOF omitted).`);
        }
        if (finite(e.joint.limitMin) && finite(e.joint.limitMax)) {
          kind = "revolute";
          let lo = (e.joint.limitMin * Math.PI) / 180;
          let hi = (e.joint.limitMax * Math.PI) / 180;
          if (lo > hi) [lo, hi] = [hi, lo];
          range = [lo, hi];
        } else {
          kind = "continuous";
          if (config.floating_base && /wheel|drive|tire|tyre|roller|track/i.test(m.name)) {
            isWheel = true;
          }
        }
      }

      const program = findProgramForJoint(programs, m.id, m.name, jName);
      if (program?.force_limit != null && program.force_limit > 0) {
        effort = program.force_limit;
      }

      const unit: "deg" | "mm" = kind === "prismatic" ? "mm" : "deg";
      const valueSi = kind === "fixed" ? 0 : kind === "prismatic" ? e.joint.valueCad / 1000 : (e.joint.valueCad * Math.PI) / 180;

      const cj: CompiledJoint = {
        edge: e,
        jointName: jName,
        mateId: m.id,
        mateName: m.name,
        parentBody: bodyNameOf.get(e.parent)!,
        childBody: bodyNameOf.get(e.child)!,
        originM,
        quat,
        kind,
        range,
        effort,
        velocity,
        valueSi,
        valueCad: e.joint.valueCad,
        unit,
        isWheel,
        actuatorName: null,
        actuatorIndex: -1,
        program,
      };
      compiledJoints.push(cj);
      jointByMateId.set(m.id, cj);
      const list = childEdgesByParent.get(e.parent) ?? [];
      list.push(cj);
      childEdgesByParent.set(e.parent, list);
    }
  }

  // Resolve couplings (equalities) from explicit options, solved path_drives/relations, or raw relations.
  const rawCouplings: { joint: string; leader: string; multiplier: number; offset: number }[] = [];
  if (options.couplings) {
    for (const c of options.couplings) rawCouplings.push({ joint: c.joint, leader: c.leader, multiplier: c.multiplier, offset: c.offset ?? 0 });
  } else if (options.solve) {
    rawCouplings.push(...jointCouplings(assembly, options.solve));
  } else {
    for (const rel of Object.values(assembly.relations ?? {})) {
      if (rel.suppressed || !rel.mate_b) continue;
      if (rel.kind.type !== "gear" && rel.kind.type !== "belt" && rel.kind.type !== "linear") continue;
      const f = jointByMateId.get(rel.mate_b);
      const l = jointByMateId.get(rel.mate_a);
      if (!f || !l) continue;
      const k = (rel.reverse ? -1 : 1) * (rel.kind.ratio ?? 1);
      rawCouplings.push({ joint: rel.mate_b, leader: rel.mate_a, multiplier: k, offset: f.valueSi - k * l.valueSi });
    }
  }
  const couplingOf = new Map<string, (typeof rawCouplings)[number]>();
  for (const c of rawCouplings) if (!couplingOf.has(c.joint)) couplingOf.set(c.joint, c);
  for (const c of couplingOf.values()) {
    const f = jointByMateId.get(c.joint);
    // A gear train follows its first wheel: a chain of couplings becomes one to the joint at its head.
    let { leader, multiplier, offset } = c;
    const seen = new Set([c.joint]);
    for (let up = couplingOf.get(leader); up && !seen.has(leader); up = couplingOf.get(leader)) {
      seen.add(leader);
      offset += multiplier * up.offset;
      multiplier *= up.multiplier;
      leader = up.leader;
    }
    const l = jointByMateId.get(leader);
    if (!f || !l || seen.has(leader) || f.kind === "fixed" || l.kind === "fixed") continue;
    if ((f.kind === "prismatic") !== (l.kind === "prismatic")) continue;
    f.mimic = { leaderJoint: l.jointName, multiplier, offset };
  }

  // The pivots that close loops, and which joints a powered loop has to leave free: a linkage follows its crank, and
  // a servo holding its other joints would fight it.
  const siteLines = new Map<string, string[]>();
  const loopLines: string[] = [];
  const freeInLoop = new Set<CompiledJoint>();
  const jointAbove = new Map(compiledJoints.map((j) => [j.edge.child, j]));
  const chainTo = (link: string) => {
    const out: CompiledJoint[] = [];
    for (let j = jointAbove.get(link); j; j = jointAbove.get(j.edge.parent)) out.push(j);
    return out;
  };
  loopJoints.forEach((j, i) => {
    const name = mjcfName(j.mate.name, "loop");
    const sites = [j.parent, j.child].map((link, side) => {
      const at = applyM(rigidInverse(linkFrame.get(link)!), [j.frameA[3], j.frameA[7], j.frameA[11]]);
      const site = `${name}_${i}${side ? "b" : "a"}`;
      siteLines.set(link, [...(siteLines.get(link) ?? []), `<site name="${attr(site)}" pos="${vecStr(at.map((v) => v / 1000))}" size="0.001" group="4"/>`]);
      return site;
    });
    // Sites rather than an anchor: an anchor is placed at every joint's zero, where a linkage need not be closed.
    loopLines.push(`    <connect name="${attr(`${name}_${i}`)}" site1="${attr(sites[0])}" site2="${attr(sites[1])}" solref="${fmt(Math.max(0.004, 2 * config.timestep))} 1"/>`);
    const a = chainTo(j.parent), b = chainTo(j.child);
    const inLoop = [...a.filter((x) => !b.includes(x)), ...b.filter((x) => !a.includes(x))];
    if (inLoop.some((x) => x.program)) for (const x of inLoop) if (!x.program) freeInLoop.add(x);
  });

  // Assign actuators & indices (for every non-fixed, non-mimic joint).
  const actuatorLines: string[] = [];
  const actuatorCtrlInit: number[] = [];
  let actIndex = 0;
  for (const j of compiledJoints) {
    if (j.kind === "fixed" || j.mimic || (config.passive && !j.program) || freeInLoop.has(j)) continue;
    const mode: SimActuatorMode = j.program?.mode ?? (j.isWheel ? "velocity" : "position");
    const actName = `${j.jointName}_act`;
    j.actuatorName = actName;
    j.actuatorIndex = actIndex++;
    j.actuatorMode = mode;
    const frc = j.program?.force_limit != null && j.program.force_limit > 0 ? j.program.force_limit : j.effort;
    if (mode === "velocity") {
      const kv = j.program?.kv != null && j.program.kv > 0 ? j.program.kv : Math.max(0.5, frc / Math.max(j.velocity, 1e-6));
      actuatorLines.push(
        `    <velocity name="${attr(actName)}" joint="${attr(j.jointName)}" kv="${fmt(kv)}" ctrlrange="${fmt(-j.velocity)} ${fmt(j.velocity)}" forcerange="${fmt(-frc)} ${fmt(frc)}"/>`,
      );
      actuatorCtrlInit.push(j.program ? evalProgram(j.program, 0) : 0);
    } else if (mode === "torque") {
      actuatorLines.push(
        `    <motor name="${attr(actName)}" joint="${attr(j.jointName)}" gear="1" ctrlrange="${fmt(-frc)} ${fmt(frc)}" forcerange="${fmt(-frc)} ${fmt(frc)}"/>`,
      );
      actuatorCtrlInit.push(j.program ? evalProgram(j.program, 0) : 0);
    } else {
      const kp = j.program?.kp != null && j.program.kp > 0 ? j.program.kp : (j.kind === "prismatic" ? 1000 : 25);
      const kvAttr = j.program?.kv != null && j.program.kv >= 0 ? ` kv="${fmt(j.program.kv)}"` : "";
      const rangeAttr = j.range ? ` ctrlrange="${fmt(j.range[0])} ${fmt(j.range[1])}"` : "";
      actuatorLines.push(
        `    <position name="${attr(actName)}" joint="${attr(j.jointName)}" kp="${fmt(kp)}"${kvAttr}${rangeAttr} forcerange="${fmt(-frc)} ${fmt(frc)}"/>`,
      );
      actuatorCtrlInit.push(j.valueSi);
    }
  }

  // 8. Resolve user-configured cameras & sensors onto target bodies/world before emitting body trees.
  const primaryRootName = primaryRoot ? bodyNameOf.get(primaryRoot) : undefined;
  const bodyExtraLines = new Map<string, string[]>(); // bodyName (or "world") -> <camera>/<site> lines
  const pushBodyExtra = (targetBody: string, line: string) => {
    const list = bodyExtraLines.get(targetBody) ?? [];
    list.push(line);
    bodyExtraLines.set(targetBody, list);
  };
  const resolveTargetBodyName = (ref: string | undefined): string => {
    if (!ref || !ref.trim()) return primaryRootName ?? "world";
    const t = ref.trim();
    if (t.toLowerCase() === "world") return "world";
    const tl = t.toLowerCase();
    for (const b of bodyMap) {
      if (b.bodyName === t || b.bodyName.toLowerCase() === tl) return b.bodyName;
      for (const iid of b.instanceIds) {
        const inst = assembly.instances[iid];
        if (iid === t || inst?.name.toLowerCase() === tl) return b.bodyName;
      }
    }
    return primaryRootName ?? "world";
  };

  const cameraMap: SimCameraMapEntry[] = [];
  const nameCam = uniqueNamer();
  for (const cam of config.cameras ?? []) {
    const camMjcf = nameCam(mjcfName(cam.name, "cam"));
    const targetBody = resolveTargetBodyName(cam.body);
    const posM: [number, number, number] = [cam.pos_mm[0] / 1000, cam.pos_mm[1] / 1000, cam.pos_mm[2] / 1000];
    // Default [90, 0, -90] points MuJoCo's camera (-Z view, +Y up) straight along body +X with +Z up.
    const quat = eulerXyzDegToQuat(cam.rot_deg ?? [90, 0, -90]);
    const fovy = cam.fovy ?? 60;
    const resolution: [number, number] = cam.resolution ?? [640, 480];
    pushBodyExtra(
      targetBody,
      `<camera name="${attr(camMjcf)}" pos="${vecStr(posM)}" quat="${vecStr(quat)}" fovy="${fmt(fovy)}"/>`,
    );
    cameraMap.push({
      id: cam.id,
      name: cam.name,
      mjcfName: camMjcf,
      bodyName: targetBody,
      posMm: [...cam.pos_mm],
      quat,
      fovy,
      resolution,
    });
  }

  const sensorMap: SimSensorMapEntry[] = [];
  const customSensorLines: string[] = [];
  const nameSensor = uniqueNamer();
  const nameSite = uniqueNamer();
  for (const sen of config.sensors ?? []) {
    const sMjcf = nameSensor(mjcfName(sen.name, "sensor"));
    const targetBody = resolveTargetBodyName(sen.body);
    const posMm: [number, number, number] = sen.pos_mm ?? [0, 0, 0];
    const posM: [number, number, number] = [posMm[0] / 1000, posMm[1] / 1000, posMm[2] / 1000];

    if (sen.kind === "framepos" || sen.kind === "framequat") {
      if (targetBody !== "world") {
        customSensorLines.push(`    <${sen.kind} name="${attr(sMjcf)}" objtype="body" objname="${attr(targetBody)}"/>`);
        sensorMap.push({ id: sen.id, name: sen.name, mjcfNames: [sMjcf], kind: sen.kind, bodyName: targetBody });
      }
    } else if (sen.kind === "jointpos" || sen.kind === "jointvel" || sen.kind === "actuatorfrc") {
      const targetJ = compiledJoints.find(
        (j) =>
          j.mateId === sen.joint ||
          j.jointName === sen.joint ||
          j.mateName.toLowerCase() === (sen.joint ?? "").toLowerCase(),
      );
      if (targetJ && targetJ.kind !== "fixed") {
        if (sen.kind === "actuatorfrc") {
          if (targetJ.actuatorName) {
            customSensorLines.push(`    <actuatorfrc name="${attr(sMjcf)}" actuator="${attr(targetJ.actuatorName)}"/>`);
            sensorMap.push({ id: sen.id, name: sen.name, mjcfNames: [sMjcf], kind: sen.kind, jointName: targetJ.jointName });
          }
        } else {
          customSensorLines.push(`    <${sen.kind} name="${attr(sMjcf)}" joint="${attr(targetJ.jointName)}"/>`);
          sensorMap.push({ id: sen.id, name: sen.name, mjcfNames: [sMjcf], kind: sen.kind, jointName: targetJ.jointName });
        }
      }
    } else if (sen.kind === "lidar") {
      const rays = Math.round(clamp(sen.rays ?? 9, 3, 36));
      const fovDeg = clamp(sen.fov_deg ?? 120, 10, 360);
      const baseRot = sen.rot_deg ?? [0, 0, 0];
      const rayNames: string[] = [];
      for (let ri = 0; ri < rays; ri++) {
        const frac = rays > 1 ? ri / (rays - 1) - 0.5 : 0;
        const yawDeg = baseRot[2] + frac * fovDeg;
        // MuJoCo rangefinder shoots along site +Z. Rotate local +Z into the horizontal XY plane along +X rotated by yawDeg.
        const yawRad = (yawDeg * Math.PI) / 180;
        const pitchRad = ((baseRot[1] || 0) * Math.PI) / 180;
        const dx = Math.cos(pitchRad) * Math.cos(yawRad);
        const dy = Math.cos(pitchRad) * Math.sin(yawRad);
        const dz = -Math.sin(pitchRad);
        // Build orthonormal site frame with zaxis = (dx, dy, dz) -> quat from [0,0,1] to d.
        const siteName = nameSite(`${sMjcf}_r${ri}_site`);
        const rName = nameSensor(`${sMjcf}_r${ri}`);
        // Use zaxis attribute (natively supported by MuJoCo <site zaxis="x y z"/>!)
        pushBodyExtra(
          targetBody,
          `<site name="${attr(siteName)}" pos="${vecStr(posM)}" zaxis="${fmt(dx)} ${fmt(dy)} ${fmt(dz)}" size="0.004" rgba="0.1 0.9 0.4 0.5"/>`,
        );
        customSensorLines.push(`    <rangefinder name="${attr(rName)}" site="${attr(siteName)}"/>`);
        rayNames.push(rName);
      }
      sensorMap.push({ id: sen.id, name: sen.name, mjcfNames: rayNames, kind: "lidar", bodyName: targetBody });
    } else {
      // Site-attached sensors: accelerometer, gyro, velocimeter, force, torque, touch, rangefinder
      const siteName = nameSite(`${sMjcf}_site`);
      const rot = sen.rot_deg ?? (sen.kind === "rangefinder" ? [0, 90, 0] : [0, 0, 0]);
      const quat = eulerXyzDegToQuat(rot);
      const sizeAttr = sen.kind === "touch" ? `type="sphere" size="0.015"` : `size="0.005"`;
      pushBodyExtra(
        targetBody,
        `<site name="${attr(siteName)}" pos="${vecStr(posM)}" quat="${vecStr(quat)}" ${sizeAttr} rgba="0.2 0.7 1 0.6"/>`,
      );
      customSensorLines.push(`    <${sen.kind} name="${attr(sMjcf)}" site="${attr(siteName)}"/>`);
      sensorMap.push({ id: sen.id, name: sen.name, mjcfNames: [sMjcf], kind: sen.kind, bodyName: targetBody });
    }
  }

  // Flexible cables, hoses, and spatial tendons (<tendon><spatial> or articulated capsule chains).
  const tendonLines: string[] = [];
  const cableEqualityLines: string[] = [];
  const cableMap: SimCableMapEntry[] = [];
  const chainQposInit: number[] = [];
  const nameCable = uniqueNamer();

  const worldAnchorPosM = (bodyName: string, posMm: [number, number, number]): [number, number, number] => {
    if (bodyName === "world") return [posMm[0] / 1000, posMm[1] / 1000, posMm[2] / 1000];
    const b = bodyMap.find((x) => x.bodyName === bodyName);
    if (!b) return [posMm[0] / 1000, posMm[1] / 1000, posMm[2] / 1000];
    const wMm = applyM(b.initialFrame, posMm);
    return [wMm[0] / 1000, wMm[1] / 1000, wMm[2] / 1000 + groundOffsetM];
  };

  for (const cab of config.cables ?? []) {
    if (cab.anchors.length < 2) continue;
    const cMjcf = nameCable(mjcfName(cab.name, "cable"));
    const mode = cab.mode === "chain" ? "chain" : "tendon";
    const diaMm = cab.diameter_mm ?? 8;
    const radM = Math.max(0.001, diaMm / 2000);
    const rgba = colorToRgba(cab.color, [0.12, 0.16, 0.22, 1]);
    const resolvedAnchors = cab.anchors.map((a) => ({
      bodyName: a.body ? resolveTargetBodyName(a.body) : "world",
      posMm: [...a.pos_mm] as [number, number, number],
    }));

    if (mode === "tendon") {
      const siteNames: string[] = [];
      let totalSpanM = 0;
      let prevW: [number, number, number] | null = null;
      for (let ai = 0; ai < resolvedAnchors.length; ai++) {
        const ra = resolvedAnchors[ai];
        const sName = nameSite(`${cMjcf}_a${ai}`);
        const posM: [number, number, number] = [ra.posMm[0] / 1000, ra.posMm[1] / 1000, ra.posMm[2] / 1000];
        pushBodyExtra(
          ra.bodyName,
          `<site name="${attr(sName)}" pos="${vecStr(posM)}" size="${fmt(Math.max(0.003, radM))}" rgba="${vecStr(rgba)}"/>`,
        );
        siteNames.push(sName);
        const w = worldAnchorPosM(ra.bodyName, ra.posMm);
        if (prevW) totalSpanM += Math.hypot(w[0] - prevW[0], w[1] - prevW[1], w[2] - prevW[2]);
        prevW = w;
      }
      const slackRatio = cab.slack_ratio ?? 1.05;
      const restLenM = Math.max(0.01, totalSpanM * slackRatio);
      const stiff = cab.stiffness ?? 80;
      const damp = cab.damping ?? 2;
      tendonLines.push(
        `    <spatial name="${attr(cMjcf)}" width="${fmt(radM)}" stiffness="${fmt(stiff)}" damping="${fmt(damp)}" springlength="0 ${fmt(restLenM)}" rgba="${vecStr(rgba)}">`,
        ...siteNames.map((sn) => `      <site site="${attr(sn)}"/>`),
        `    </spatial>`,
      );
      customSensorLines.push(`    <tendonpos name="${attr(cMjcf)}_len" tendon="${attr(cMjcf)}"/>`);
      cableMap.push({
        id: cab.id,
        name: cab.name,
        mjcfName: cMjcf,
        mode: "tendon",
        diameterMm: diaMm,
        color: cab.color ?? "#1f2937",
        anchors: resolvedAnchors,
      });
    } else {
      // Articulated N-segment physical capsule chain: sags under gravity, bends, and collides!
      const nSeg = Math.round(clamp(cab.segments ?? 8, 4, 20));
      const a0 = resolvedAnchors[0];
      const a1 = resolvedAnchors[resolvedAnchors.length - 1];
      const p0W = worldAnchorPosM(a0.bodyName, a0.posMm);
      const p1W = worldAnchorPosM(a1.bodyName, a1.posMm);
      const dx = p1W[0] - p0W[0];
      const dy = p1W[1] - p0W[1];
      const dz = p1W[2] - p0W[2];
      const straightDist = Math.max(0.02, Math.hypot(dx, dy, dz));
      const totalLen = straightDist * Math.max(1.0, cab.slack_ratio ?? 1.15);
      const segLen = totalLen / nSeg;
      const ux = dx / straightDist, uy = dy / straightDist, uz = dz / straightDist;
      const segMass = Math.max(0.005, Math.PI * radM * radM * segLen * 1600);
      const jDamp = Math.max(0.002, (cab.damping ?? 2) * 0.01);
      const chainBodyNames: string[] = [];

      // Build nested ball-joint capsule chain starting at a0's local frame on a0.bodyName!
      const a0LocalM: [number, number, number] = [a0.posMm[0] / 1000, a0.posMm[1] / 1000, a0.posMm[2] / 1000];
      const chainLines: string[] = [];
      for (let s = 0; s < nSeg; s++) {
        const bName = `${cMjcf}_seg${s}`;
        chainBodyNames.push(bName);
        const pad = "  ".repeat(s);
        const pos = s === 0 ? a0LocalM : [ux * segLen, uy * segLen, uz * segLen] as [number, number, number];
        chainLines.push(`${pad}<body name="${attr(bName)}" pos="${vecStr(pos)}">`);
        chainLines.push(`${pad}  <joint name="${attr(bName)}_ball" type="ball" damping="${fmt(jDamp)}"/>`);
        // Ball joint adds a unit quaternion [1, 0, 0, 0] to qpos (inserted inside body tree)
        chainQposInit.push(1, 0, 0, 0);
        const ix = Math.max(SIM_MIN_INERTIA_KG_M2, (segMass * segLen * segLen) / 12);
        chainLines.push(`${pad}  <inertial pos="${vecStr([ux * segLen * 0.5, uy * segLen * 0.5, uz * segLen * 0.5])}" mass="${fmt(segMass)}" diaginertia="${fmt(ix)} ${fmt(ix)} ${fmt(ix)}"/>`);
        chainLines.push(`${pad}  <geom name="${attr(bName)}_cap" type="capsule" fromto="0 0 0 ${vecStr([ux * segLen, uy * segLen, uz * segLen])}" size="${fmt(radM)}" rgba="${vecStr(rgba)}" contype="1" conaffinity="1"/>`);
      }
      for (let s = nSeg - 1; s >= 0; s--) {
        chainLines.push(`${"  ".repeat(s)}</body>`);
      }
      // Attach chain onto anchor 0's body (or world)
      for (const cl of chainLines) pushBodyExtra(a0.bodyName, cl);

      // Connect the chain's tip to anchor 1's body via MuJoCo <equality><connect/>!
      const tipBody = chainBodyNames[chainBodyNames.length - 1];
      const anchorOnTip: [number, number, number] = [ux * segLen, uy * segLen, uz * segLen];
      if (a1.bodyName === "world") {
        cableEqualityLines.push(
          `    <connect name="${attr(cMjcf)}_end" body1="${attr(tipBody)}" anchor="${vecStr(anchorOnTip)}"/>`,
        );
      } else {
        cableEqualityLines.push(
          `    <connect name="${attr(cMjcf)}_end" body1="${attr(tipBody)}" body2="${attr(a1.bodyName)}" anchor="${vecStr(anchorOnTip)}"/>`,
        );
      }
      cableMap.push({
        id: cab.id,
        name: cab.name,
        mjcfName: cMjcf,
        mode: "chain",
        diameterMm: diaMm,
        color: cab.color ?? "#1f2937",
        anchors: resolvedAnchors,
        chainBodyNames,
      });
    }
  }

  // Emit robot XML body tree in depth-first order (tracking exact MuJoCo qpos order!).
  const robotQposInit: number[] = [];
  const contactExcludeLines: string[] = [];

  const emitBodyTree = (
    linkId: string,
    depth: number,
    incoming: CompiledJoint | null,
    compFloating: boolean,
    rootLiftM: number,
    forWorker: boolean,
  ): string[] => {
    const cl = compiledLinks.get(linkId)!;
    const pad = "  ".repeat(depth);
    const out: string[] = [];
    if (incoming) {
      out.push(`${pad}<body name="${attr(cl.bodyName)}" pos="${vecStr(incoming.originM)}" quat="${vecStr(incoming.quat)}">`);
      if (incoming.kind === "revolute" || incoming.kind === "continuous") {
        const limAttr = incoming.kind === "revolute" && incoming.range ? ` limited="true" range="${fmt(incoming.range[0])} ${fmt(incoming.range[1])}"` : ` limited="false"`;
        out.push(`${pad}  <joint name="${attr(incoming.jointName)}" type="hinge" axis="0 0 1"${limAttr} actuatorfrcrange="${fmt(-incoming.effort)} ${fmt(incoming.effort)}"/>`);
        if (!forWorker) robotQposInit.push(incoming.valueSi);
      } else if (incoming.kind === "prismatic" && incoming.range) {
        out.push(`${pad}  <joint name="${attr(incoming.jointName)}" type="slide" axis="0 0 1" limited="true" range="${fmt(incoming.range[0])} ${fmt(incoming.range[1])}" actuatorfrcrange="${fmt(-incoming.effort)} ${fmt(incoming.effort)}"/>`);
        if (!forWorker) robotQposInit.push(incoming.valueSi);
      }
      if (!forWorker && cl.usesCollisionClass) {
        contactExcludeLines.push(`    <exclude body1="${attr(incoming.parentBody)}" body2="${attr(cl.bodyName)}"/>`);
      }
    } else {
      const F = linkFrame.get(linkId)!;
      const rx = F[3] / 1000, ry = F[7] / 1000, rz = F[11] / 1000 + rootLiftM;
      const hasOffset = Math.abs(rx) > 1e-12 || Math.abs(ry) > 1e-12 || Math.abs(rz) > 1e-12;
      out.push(hasOffset ? `${pad}<body name="${attr(cl.bodyName)}" pos="${vecStr([rx, ry, rz])}">` : `${pad}<body name="${attr(cl.bodyName)}">`);
      if (compFloating) {
        out.push(`${pad}  <freejoint name="${attr(cl.bodyName)}_free"/>`);
        if (!forWorker) robotQposInit.push(rx, ry, rz, 1, 0, 0, 0);
      }
    }
    out.push(`${pad}  <inertial pos="${vecStr(cl.comM)}" mass="${fmt(cl.mass)}" fullinertia="${vecStr(cl.fullinertia)}"/>`);
    for (const gl of forWorker ? cl.workerGeomLines : cl.geomLines) out.push(`${pad}  ${gl}`);
    for (const extra of bodyExtraLines.get(cl.bodyName) ?? []) out.push(`${pad}  ${extra}`);
    for (const line of siteLines.get(linkId) ?? []) out.push(`${pad}  ${line}`);
    for (const childEdge of childEdgesByParent.get(linkId) ?? []) {
      out.push(...emitBodyTree(childEdge.edge.child, depth + 1, childEdge, false, 0, forWorker));
    }
    out.push(`${pad}</body>`);
    return out;
  };

  const robotBodyLines: string[] = [];
  const workerRobotBodyLines: string[] = [];
  for (let ci = 0; ci < components.length; ci++) {
    const comp = components[ci];
    robotBodyLines.push(...emitBodyTree(comp.root, 2, null, comp.floating, ci === 0 ? groundOffsetM : 0, false));
    workerRobotBodyLines.push(...emitBodyTree(comp.root, 2, null, comp.floating, ci === 0 ? groundOffsetM : 0, true));
  }

  // 9. Build scene props XML & propMap (and track dynamic prop qpos & active conveyors!).
  const propBodyLines: string[] = [];
  const propMap: SimPropMapEntry[] = [];
  const conveyorMap: SimConveyorMapEntry[] = [];
  const propFreeQpos: number[] = [];
  const namePropBody = uniqueNamer();

  for (const prop of props) {
    const bodyName = namePropBody(`prop_${mjcfName(prop.name, "prop")}`);
    const posM: [number, number, number] = [prop.pos[0] / 1000, prop.pos[1] / 1000, prop.pos[2] / 1000];
    const quat = eulerXyzDegToQuat(prop.rot_deg);
    const fric = prop.friction ?? [0.9, 0.005, 0.0001];
    const rgba = colorToRgba(prop.color, colorToRgba(DEFAULT_PROP_COLORS[prop.shape]));
    const specs = propGeomSpecs(prop);
    const geomNames: string[] = [];

    propBodyLines.push(`    <body name="${attr(bodyName)}" pos="${vecStr(posM)}" quat="${vecStr(quat)}">`);
    if (prop.dynamic) {
      propBodyLines.push(`      <freejoint name="${attr(bodyName)}_free"/>`);
      const inert = propInertial(prop);
      propBodyLines.push(`      <inertial pos="${vecStr(inert.comM)}" mass="${fmt(inert.mass)}" diaginertia="${vecStr(inert.diagM2)}"/>`);
      propFreeQpos.push(posM[0], posM[1], posM[2], quat[0], quat[1], quat[2], quat[3]);
    }
    for (const spec of specs) {
      const gName = `${bodyName}_${spec.suffix}`;
      geomNames.push(gName);
      const lPosM: [number, number, number] = [spec.localPosMm[0] / 1000, spec.localPosMm[1] / 1000, spec.localPosMm[2] / 1000];
      const posAttr = lPosM.some((v) => Math.abs(v) > 1e-12) ? ` pos="${vecStr(lPosM)}"` : "";
      const quatAttr = Math.abs(spec.localQuat[0] - 1) > 1e-9 ? ` quat="${vecStr(spec.localQuat)}"` : "";
      let sizeStr: string;
      if (spec.kind === "cylinder") {
        sizeStr = vecStr([spec.sizeMm[0] / 2000, spec.sizeMm[2] / 2000]);
      } else if (spec.kind === "sphere") {
        sizeStr = fmt(spec.sizeMm[0] / 2000);
      } else {
        sizeStr = vecStr([spec.sizeMm[0] / 2000, spec.sizeMm[1] / 2000, spec.sizeMm[2] / 2000]);
      }
      const isBelt = prop.shape === "conveyor" && spec.suffix === "belt";
      const beltFric = isBelt ? [0.06, 0.005, 0.0001] : fric;
      const prioAttr = isBelt ? ` priority="1"` : "";
      propBodyLines.push(
        `      <geom name="${attr(gName)}" class="prop" type="${spec.kind}"${posAttr}${quatAttr} size="${sizeStr}"${prioAttr} friction="${vecStr(beltFric)}" rgba="${vecStr(rgba)}"/>`,
      );
    }
    propBodyLines.push(`    </body>`);

    propMap.push({
      propId: prop.id,
      name: prop.name,
      bodyName,
      geomNames,
      shape: prop.shape,
      dynamic: prop.dynamic,
      start_mm: [...prop.pos],
    });
    if (prop.shape === "conveyor") {
      const speedMps = typeof prop.belt_speed === "number" && Number.isFinite(prop.belt_speed) ? prop.belt_speed : 0.35;
      // Rotate local +X by prop's world orientation quaternion.
      const [qw, qx, qy, qz] = quat;
      const dx = 1 - 2 * (qy * qy + qz * qz);
      const dy = 2 * (qx * qy + qw * qz);
      const dz = 2 * (qx * qz - qw * qy);
      conveyorMap.push({
        propId: prop.id,
        name: prop.name,
        geomName: `${bodyName}_belt`,
        speedMps,
        dirWorld: [dx, dy, dz],
      });
    }

    bodyMap.push({
      bodyName,
      linkId: `prop:${prop.id}`,
      instanceIds: [],
      localTransforms: {},
      initialFrame: matrixFromQuatPos(quat, prop.pos),
      mass_kg: prop.dynamic ? propInertial(prop).mass : 0,
      com_m: prop.dynamic ? propInertial(prop).comM : [0, 0, 0],
      isProp: true,
      propId: prop.id,
      floating: prop.dynamic,
    });
  }

  // 10. Equalities, tendons, sensors, keyframes, and custom drive metadata.
  const equalityLines = [
    ...loopLines,
    ...compiledJoints
      .filter((j) => j.mimic)
      .map((j) => `    <joint joint1="${attr(j.jointName)}" joint2="${attr(j.mimic!.leaderJoint)}" polycoef="${fmt(j.mimic!.offset)} ${fmt(j.mimic!.multiplier)} 0 0 0"/>`),
    ...cableEqualityLines,
  ];

  const sensorLines: string[] = [];
  for (const j of compiledJoints) {
    if (j.kind === "fixed") continue;
    sensorLines.push(`    <jointpos name="${attr(j.jointName)}_pos" joint="${attr(j.jointName)}"/>`);
    sensorLines.push(`    <jointvel name="${attr(j.jointName)}_vel" joint="${attr(j.jointName)}"/>`);
    if (j.actuatorName) {
      sensorLines.push(`    <actuatorfrc name="${attr(j.actuatorName)}_frc" actuator="${attr(j.actuatorName)}"/>`);
    }
  }
  if (primaryRootName) {
    sensorLines.push(`    <subtreecom name="${attr(primaryRootName)}_com" body="${attr(primaryRootName)}"/>`);
    sensorLines.push(`    <framequat name="${attr(primaryRootName)}_quat" objtype="body" objname="${attr(primaryRootName)}"/>`);
  }
  sensorLines.push(...customSensorLines);
  const worldExtraLines = (bodyExtraLines.get("world") ?? []).map((l) => `    ${l}`);

  const robotHasKeyframe = robotQposInit.length > 0 && propFreeQpos.length === 0 && chainQposInit.length === 0;
  // Note: chain cables insert ball joints into bodies whose tree order may vary; omit keyframe qpos when chain cables exist so MuJoCo never mismatches nq!
  const fullQposInit = chainQposInit.length === 0 ? [...robotQposInit, ...propFreeQpos] : [];
  const keyframeBlock = (qpos: number[]) =>
    qpos.length
      ? [
        "  <keyframe>",
        `    <key name="assembly" qpos="${qpos.map(fmt).join(" ")}"${actuatorCtrlInit.length ? ` ctrl="${actuatorCtrlInit.map(fmt).join(" ")}"` : ""}/>`,
        "  </keyframe>",
      ]
      : [];

  const customLines = liveDrive && primaryRootName
    ? [
      "  <custom>",
      `    <text name="drive_type" data="${attr(liveDrive.kind)}"/>`,
      `    <text name="drive_base_body" data="${attr(primaryRootName)}"/>`,
      ...liveDrive.wheels
        .map((w) => {
          const j = jointByMateId.get(w.mate);
          return j ? `    <text name="drive_wheel_${attr(j.jointName)}" data="${attr(w.name ?? j.jointName)}"/>` : null;
        })
        .filter((x): x is string => x !== null),
      "  </custom>",
    ]
    : [];

  const modelName = mjcfName(options.robotName || "robot", "robot");
  const optionLine = `  <option timestep="${fmt(config.timestep)}" iterations="${config.iterations}" gravity="${vecStr(config.gravity)}"/>`;
  const defaultBlock = [
    "  <default>",
    `    <joint damping="${fmt(config.joint_damping)}" armature="${fmt(config.joint_armature)}"/>`,
    `    <default class="visual"><geom type="mesh" contype="0" conaffinity="0" group="2"/></default>`,
    // Type 2 meets the floor and the props (type 1), never another part of the assembly.
    `    <default class="collision"><geom group="3" contype="${config.self_collision === false ? 2 : 1}" conaffinity="1"/></default>`,
    `    <default class="visual_collision"><geom type="mesh" group="2" contype="2" conaffinity="1"/></default>`,
    `    <default class="prop"><geom group="1" contype="1" conaffinity="1"/></default>`,
    "  </default>",
  ];

  // Standalone robot.xml
  const robotXml = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    xmlComment("Generated by Thrivima Physics Simulation compiler (MJCF for MuJoCo)."),
    xmlComment("Units: metres, radians, kg, kg m^2. Inertias are explicit and positive-definite."),
    `<mujoco model="${attr(modelName)}">`,
    `  <compiler angle="radian" meshdir="meshes" inertiafromgeom="false" autolimits="true"/>`,
    optionLine,
    ...defaultBlock,
    ...(assetXmlLines.length ? ["  <asset>", ...assetXmlLines, "  </asset>"] : []),
    "  <worldbody>",
    ...worldExtraLines,
    ...robotBodyLines,
    "  </worldbody>",
    ...(contactExcludeLines.length ? ["  <contact>", ...contactExcludeLines, "  </contact>"] : []),
    ...(equalityLines.length ? ["  <equality>", ...equalityLines, "  </equality>"] : []),
    ...(tendonLines.length ? ["  <tendon>", ...tendonLines, "  </tendon>"] : []),
    ...(actuatorLines.length ? ["  <actuator>", ...actuatorLines, "  </actuator>"] : []),
    ...(sensorLines.length ? ["  <sensor>", ...sensorLines, "  </sensor>"] : []),
    ...(robotHasKeyframe ? keyframeBlock(robotQposInit) : []),
    ...customLines,
    `</mujoco>`,
    "",
  ].join("\n");

  // Optional interactive MuJoCo heightfield terrain (Mars, Lunar, Hills, Ramps, or imported STL/OBJ/DEM).
  let terrainAssetLine: string | null = null;
  let terrainGeomLine: string | null = null;
  if (config.terrain) {
    const tCfg = config.terrain;
    const grid = generateTerrainGrid(tCfg);
    const hfieldBytes = writeMuJoCoHfield(grid.nrow, grid.ncol, grid.data);
    meshFiles["terrain.hfield"] = hfieldBytes;
    workerMeshFiles["terrain.hfield"] = hfieldBytes;
    const rx = Math.max(0.25, tCfg.size_x_mm / 2000);
    const ry = Math.max(0.25, tCfg.size_y_mm / 2000);
    const zTop = Math.max(0.01, tCfg.max_height_mm / 1000);
    const zBase = Math.max(0.1, zTop * 0.25);
    const meta = presetMetaOf(tCfg.preset);
    const fric = tCfg.friction ?? meta.defaultFriction;
    const rgba = colorToRgba(tCfg.color ?? meta.defaultColor, [0.72, 0.36, 0.23, 1]);
    // MuJoCo 4.x resolves <hfield file="..."> relative to meshdir="meshes".
    terrainAssetLine = `    <hfield name="sim_terrain" file="terrain.hfield" size="${fmt(rx)} ${fmt(ry)} ${fmt(zTop)} ${fmt(zBase)}"/>`;
    terrainGeomLine = `    <geom name="sim_terrain_geom" type="hfield" hfield="sim_terrain" pos="0 0 ${fmt(-grid.centerZMm / 1000)}" friction="${vecStr(fric)}" rgba="${vecStr(rgba)}" group="1"/>`;
  }

  const floorGeomLine = terrainGeomLine
    ? terrainGeomLine
    : config.floor
      ? `    <geom name="floor" type="plane" size="0 0 0.05" friction="${vecStr(config.floor_friction)}" material="groundplane" group="1"/>`
      : null;
  const workerFloorGeomLine = terrainGeomLine
    ? terrainGeomLine
    : config.floor
      ? `    <geom name="floor" type="plane" size="0 0 0.05" friction="${vecStr(config.floor_friction)}" rgba="0.2 0.22 0.25 1" group="1"/>`
      : null;
  const sceneVisualAssetLines = [
    `    <texture name="skybox" type="skybox" builtin="gradient" rgb1="0.35 0.4 0.48" rgb2="0.08 0.09 0.11" width="512" height="3072"/>`,
    `    <texture name="groundplane" type="2d" builtin="checker" mark="edge" rgb1="0.2 0.22 0.25" rgb2="0.16 0.18 0.21" markrgb="0.5 0.5 0.5" width="300" height="300"/>`,
    `    <material name="groundplane" texture="groundplane" texuniform="true" texrepeat="5 5" reflectance="0.1"/>`,
    ...(terrainAssetLine ? [terrainAssetLine] : []),
  ];
  const runnableAssetLines = [...workerAssetXmlLines, ...(terrainAssetLine ? [terrainAssetLine] : [])];

  // scene.xml (includes robot.xml + lighting + floor/terrain + props)
  const sceneXml = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    xmlComment("Generated by Thrivima Physics Simulation scene. Run with: python -m mujoco.viewer --mjcf scene.xml"),
    `<mujoco model="${attr(modelName)}_scene">`,
    `  <include file="robot.xml"/>`,
    `  <statistic center="0 0 ${fmt(Math.max(0.05, Math.abs(groundOffsetM) / 2))}" extent="${fmt(Math.max(0.4, Math.abs(groundOffsetM) * 4))}"/>`,
    "  <visual>",
    `    <headlight diffuse="0.6 0.6 0.6" ambient="0.3 0.3 0.3" specular="0 0 0"/>`,
    `    <global azimuth="135" elevation="-20" offwidth="1280" offheight="720"/>`,
    "  </visual>",
    "  <asset>",
    ...sceneVisualAssetLines,
    "  </asset>",
    "  <worldbody>",
    `    <light pos="0 0 3" dir="0 0 -1" directional="true"/>`,
    ...(floorGeomLine ? [floorGeomLine] : []),
    ...propBodyLines,
    "  </worldbody>",
    ...(!robotHasKeyframe && fullQposInit.length ? keyframeBlock(fullQposInit) : []),
    `</mujoco>`,
    "",
  ].join("\n");

  // Single self-contained runnableXml (no <include>, no visual textures/meshes — optimized for headless MuJoCo WASM)
  const runnableXml = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    xmlComment("Generated by Thrivima Physics Simulation (lean self-contained runnable MJCF for WASM)."),
    `<mujoco model="${attr(modelName)}_sim">`,
    `  <compiler angle="radian" meshdir="meshes" inertiafromgeom="false" autolimits="true"/>`,
    optionLine,
    ...defaultBlock,
    ...(runnableAssetLines.length ? ["  <asset>", ...runnableAssetLines, "  </asset>"] : []),
    "  <worldbody>",
    ...(workerFloorGeomLine ? [workerFloorGeomLine] : []),
    ...worldExtraLines,
    ...workerRobotBodyLines,
    ...propBodyLines,
    "  </worldbody>",
    ...(contactExcludeLines.length ? ["  <contact>", ...contactExcludeLines, "  </contact>"] : []),
    ...(equalityLines.length ? ["  <equality>", ...equalityLines, "  </equality>"] : []),
    ...(tendonLines.length ? ["  <tendon>", ...tendonLines, "  </tendon>"] : []),
    ...(actuatorLines.length ? ["  <actuator>", ...actuatorLines, "  </actuator>"] : []),
    ...(sensorLines.length ? ["  <sensor>", ...sensorLines, "  </sensor>"] : []),
    ...keyframeBlock(fullQposInit),
    ...customLines,
    `</mujoco>`,
    "",
  ].join("\n");

  const jointMap: SimJointMapEntry[] = compiledJoints.map((j) => ({
    jointName: j.jointName,
    mateId: j.mateId,
    mateName: j.mateName,
    parentBody: j.parentBody,
    childBody: j.childBody,
    kind: j.kind,
    axis: [0, 0, 1],
    range: j.range,
    effort: j.effort,
    velocity: j.velocity,
    actuatorName: j.actuatorName,
    actuatorIndex: j.actuatorIndex,
    ...(j.actuatorMode ? { actuatorMode: j.actuatorMode } : {}),
    unit: j.unit,
    initialValueSi: j.valueSi,
    initialValueCad: j.valueCad,
    ...(j.mimic ? { mimic: j.mimic } : {}),
  }));

  const maxMeshFaces = meshAssets.reduce((mx, a) => Math.max(mx, a.triangles), 0);
  const robotBodyCount = bodyMap.filter((b) => !b.isProp).length;
  const checks: { name: string; ok: boolean; detail: string }[] = [
    {
      name: "bodies",
      ok: robotBodyCount > 0,
      detail: robotBodyCount > 0 ? `${robotBodyCount} robot link${robotBodyCount === 1 ? "" : "s"}, ${propMap.length} prop${propMap.length === 1 ? "" : "s"}` : "No robot bodies in assembly",
    },
    {
      name: "inertias",
      ok: true,
      detail: clampedLinks.length
        ? `All inertias positive-definite (${clampedLinks.length} regularised: ${clampedLinks.join(", ")})`
        : "All link inertias exact, positive-definite, and triangle-valid",
    },
    {
      name: "stl_face_limit",
      ok: maxMeshFaces <= SIM_MJCF_MAX_FACES,
      detail: meshAssets.length
        ? `${meshAssets.length} STL asset${meshAssets.length === 1 ? "" : "s"}, largest has ${maxMeshFaces} triangles (limit ${SIM_MJCF_MAX_FACES})`
        : Object.keys(workerMeshFiles).length
          ? `${Object.keys(workerMeshFiles).length} deduplicated 3D convex-hull collision mesh${Object.keys(workerMeshFiles).length === 1 ? "" : "es"} (${workerTriangles} total tris)`
          : "Using analytical primitive collision geoms (no STL assets)",
    },
    {
      name: "actuators",
      ok: true,
      detail: `${actuatorLines.length} actuator${actuatorLines.length === 1 ? "" : "s"}, ${equalityLines.length} equality coupling${equalityLines.length === 1 ? "" : "s"}`,
    },
  ];

  const stats: SimCompileStats = {
    uniqueExportMeshes: meshAssets.length,
    uniqueWorkerMeshes: Object.keys(workerMeshFiles).length,
    rawTriangles,
    workerTriangles,
    fastenedMergedCount,
    unmatedFixedCount,
  };

  return {
    robotXml,
    sceneXml,
    runnableXml,
    meshFiles,
    workerMeshFiles,
    meshes: meshAssets,
    bodyMap,
    jointMap,
    propMap,
    cameraMap,
    sensorMap,
    conveyorMap,
    cableMap,
    config,
    groundOffsetM,
    hasMobileDrive,
    warnings,
    checks,
    stats,
  };
}

// ------------------------------------------------------------------ closed-loop CAD <-> Assembly <-> Simulation feedback

export const SIM_HIGH_CONTACT_FORCE_N = 50;

export interface SimComponentFeedback {
  simTabId: string;
  simTabName: string;
  assemblyTabId: string;
  assemblyTabName: string;
  runId: string | null;
  timestamp: number | null;
  stale: boolean;
  diverged: boolean;
  tippedOver: boolean;
  links: SimLinkFeedback[];
  maxContactForceN: number;
  maxJointTorqueNm: number;
  saturatedJoints: string[];
}

export interface SimAssemblyFeedback {
  simTabId: string;
  simTabName: string;
  runId: string | null;
  timestamp: number | null;
  stale: boolean;
  diverged: boolean;
  tippedOver: boolean;
  jointPeaks: SimJointPeak[];
  maxContactForceN: number;
  contactCount: number;
}

export interface SimCadLinkEntry {
  bodyName: string;
  instanceIds: string[];
  partStudioTabId: string;
  partStudioName: string;
  partId: string;
  partName: string;
  material: string;
  density: number | null;
  variables: { name: string; expr: string }[];
  joints: string[];
  feedback: SimLinkFeedback | null;
}

export interface SimCadLinks {
  simTabId: string;
  assemblyTabId: string;
  assemblyTabName: string;
  cadHash: string;
  latestRunId: string | null;
  stale: boolean;
  docVariables: { name: string; expr: string }[];
  links: SimCadLinkEntry[];
}

export interface SimDocFeedback {
  forComponent(partStudioTabId: string): SimComponentFeedback[];
  forAssembly(assemblyTabId: string): SimAssemblyFeedback[];
  cadLinks(simTabId: string): SimCadLinks;
}

const r3Sim = (v: number) => Math.round(v * 1000) / 1000;
const r4Sim = (v: number) => Math.round(v * 1e4) / 1e4;
const r6Sim = (v: number) => Math.round(v * 1e6) / 1e6;

function tabCollections(tab: Tab | undefined): Record<string, Record<string, unknown>> {
  if (!tab || !("collections" in tab.kind) || !tab.kind.collections) return {};
  return tab.kind.collections;
}

function orderedDocTabs(doc: Document): Tab[] {
  return Object.values(doc.tabs).sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : a.id.localeCompare(b.id)));
}

/** Canonical key-sorted JSON serialization for deterministic hashing across JS object key orders. */
function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  const t = typeof value;
  if (t === "boolean") return value ? "true" : "false";
  if (t === "number") return Number.isFinite(value as number) ? String(value) : "null";
  if (t === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((x) => (x === undefined ? "null" : canonicalJson(x))).join(",")}]`;
  }
  if (t === "object") {
    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec).sort();
    const parts: string[] = [];
    for (const k of keys) {
      if (rec[k] === undefined) continue;
      parts.push(`${JSON.stringify(k)}:${canonicalJson(rec[k])}`);
    }
    return `{${parts.join(",")}}`;
  }
  return "null";
}

/** Fast pure-TS 64-bit FNV-1a hash formatted as a 16-character lowercase hex string. */
function fnv1a64Hex(input: string): string {
  let h = 0xcbf29ce484222325n;
  const PRIME = 0x100000001b3n;
  const MASK = 0xffffffffffffffffn;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h = ((h ^ BigInt(c & 0xff)) * PRIME) & MASK;
    if (c > 0xff) {
      h = ((h ^ BigInt((c >>> 8) & 0xff)) * PRIME) & MASK;
    }
  }
  return h.toString(16).padStart(16, "0");
}

function collectReferencedTabs(
  doc: Document,
  rootAsmTabId: string,
): { assemblyIds: string[]; partStudioIds: Set<string>; partKeys: Set<string> } {
  const assemblyIds: string[] = [];
  const visitedAsms = new Set<string>();
  const partStudioIds = new Set<string>();
  const partKeys = new Set<string>();
  const queue: string[] = [rootAsmTabId];

  while (queue.length > 0) {
    const aid = queue.shift()!;
    if (visitedAsms.has(aid)) continue;
    const tab = doc.tabs[aid];
    if (!tab || tab.kind.type !== "assembly") continue;
    visitedAsms.add(aid);
    assemblyIds.push(aid);

    const col = tabCollections(tab);
    const instances = (col.instances ?? {}) as Record<string, Instance>;
    for (const inst of Object.values(instances)) {
      if (!inst || !inst.source?.tab) continue;
      const isForeign = inst.source.version !== undefined && !!inst.source.document && inst.source.document !== doc.id;
      if (isForeign) continue;
      const srcTab = doc.tabs[inst.source.tab];
      if (!srcTab) continue;
      if (inst.kind === "assembly" && srcTab.kind.type === "assembly") {
        if (!visitedAsms.has(srcTab.id)) queue.push(srcTab.id);
      } else if (srcTab.kind.type === "part_studio") {
        partStudioIds.add(srcTab.id);
        if (inst.source.part) partKeys.add(`${srcTab.id}:${inst.source.part}`);
      }
    }
  }

  assemblyIds.sort();
  return { assemblyIds, partStudioIds, partKeys };
}

/**
 * Deterministically hash all CAD inputs that affect a Simulation tab's physics:
 * - Linked Assembly (and any local subassemblies): instances, mates, connectors, relations, groups, drives, path_drives
 * - Every referenced Component (`part_studio`): variables, features (id/kind/params/suppressed/order), configurations,
 *   and `collections.parts` (material/density/mass/color)
 * - Document-level `variables` and `units`
 * - Any BOM tab `properties` overrides for referenced parts
 *
 * Non-physics Component collections (such as `fea` loads or `pmi`) are intentionally excluded
 * so transferring simulation loads to FEA does not mark the simulation stale.
 */
export function computeSimCadHash(doc: Document, simTabId: string): string {
  const simTab = doc.tabs[simTabId];
  if (!simTab || simTab.kind.type !== "sim") {
    return fnv1a64Hex(canonicalJson({ missing_sim: simTabId }));
  }
  const simData = readSimTab(simTab);
  const asmTabId = simData.config.assembly_tab;
  const asmTab = asmTabId ? doc.tabs[asmTabId] : undefined;
  if (!asmTab || asmTab.kind.type !== "assembly") {
    return fnv1a64Hex(
      canonicalJson({
        sim_tab: simTabId,
        missing_assembly: asmTabId,
        units: doc.units ?? "mm",
        doc_variables: doc.variables ?? {},
      }),
    );
  }

  const { assemblyIds, partStudioIds, partKeys } = collectReferencedTabs(doc, asmTab.id);

  const assemblies: Record<string, unknown> = {};
  for (const aid of assemblyIds) {
    const col = tabCollections(doc.tabs[aid]);
    assemblies[aid] = {
      instances: col.instances ?? {},
      mates: col.mates ?? {},
      connectors: col.connectors ?? {},
      relations: col.relations ?? {},
      groups: col.groups ?? {},
      drives: col.drives ?? {},
      ...(col.path_drives && Object.keys(col.path_drives).length ? { path_drives: col.path_drives } : {}),
    };
  }

  const partStudios: Record<string, unknown> = {};
  for (const psId of [...partStudioIds].sort()) {
    const psTab = doc.tabs[psId];
    if (!psTab || psTab.kind.type !== "part_studio") continue;
    const ps = psTab.kind as PartStudio;
    const features = Object.values(ps.features ?? {})
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((f: Feature) => ({
        id: f.id,
        kind: f.kind,
        params: f.params,
        suppressed: Boolean(f.suppressed),
        order: f.order,
      }));
    const rawParts = (ps.collections?.parts ?? {}) as Record<string, Record<string, unknown>>;
    const parts: Record<string, unknown> = {};
    for (const pid of Object.keys(rawParts).sort()) {
      const p = rawParts[pid];
      if (!p || typeof p !== "object") continue;
      const entry: Record<string, unknown> = {};
      if (p.material !== undefined) entry.material = p.material;
      if (p.density !== undefined) entry.density = p.density;
      if (p.mass !== undefined) entry.mass = p.mass;
      if (p.color !== undefined) entry.color = p.color;
      if (Object.keys(entry).length > 0) parts[pid] = entry;
    }
    partStudios[psId] = {
      variables: ps.variables ?? {},
      features,
      configurations: ps.configurations ?? {},
      parts,
    };
  }

  const bomOverrides: Record<string, Record<string, unknown>> = {};
  for (const tab of orderedDocTabs(doc)) {
    if (tab.kind.type !== "bom") continue;
    const props = tabCollections(tab).properties ?? {};
    const picked: Record<string, unknown> = {};
    for (const key of Object.keys(props).sort()) {
      if (partKeys.has(key)) picked[key] = props[key];
    }
    if (Object.keys(picked).length > 0) bomOverrides[tab.id] = picked;
  }

  return fnv1a64Hex(
    canonicalJson({
      v: 1,
      assembly_tab: asmTab.id,
      units: doc.units ?? "mm",
      doc_variables: doc.variables ?? {},
      assemblies,
      part_studios: partStudios,
      bom_overrides: bomOverrides,
    }),
  );
}

function resolvePartDisplayName(doc: Document, partStudioTabId: string, partId: string, fallbackInstName?: string, fallbackBodyName?: string): string {
  const psTab = partStudioTabId ? doc.tabs[partStudioTabId] : undefined;
  if (psTab && psTab.kind.type === "part_studio") {
    const partMeta = (psTab.kind.collections?.parts?.[partId] ?? null) as { name?: string } | null;
    if (partMeta?.name && typeof partMeta.name === "string" && partMeta.name.trim()) return partMeta.name.trim();
    const featName = psTab.kind.features?.[partId]?.name;
    if (fallbackInstName && fallbackInstName.trim()) return fallbackInstName.trim();
    if (featName && featName.trim()) return featName.trim();
  }
  return (fallbackInstName && fallbackInstName.trim()) || fallbackBodyName || partId || "Part";
}

function resolveMaterialAndDensity(
  doc: Document,
  bomProps: Record<string, Record<string, unknown>>,
  partStudioTabId: string,
  partId: string,
): { material: string; density: number | null } {
  const psTab = partStudioTabId ? doc.tabs[partStudioTabId] : undefined;
  const studioMeta = psTab?.kind.type === "part_studio"
    ? ((psTab.kind.collections?.parts?.[partId] ?? {}) as { material?: string; density?: number })
    : {};
  const bomMeta = bomProps[`${partStudioTabId}:${partId}`] ?? {};
  const material = studioMeta.material || (typeof bomMeta.material === "string" ? bomMeta.material : "");
  const canonicalMat = material ? (MATERIALS[material] != null ? material : findMaterial(material)) : null;
  const density = (typeof studioMeta.density === "number" && Number.isFinite(studioMeta.density) && studioMeta.density > 0 ? studioMeta.density : undefined)
    ?? (typeof bomMeta.density === "number" && Number.isFinite(bomMeta.density) && bomMeta.density > 0 ? bomMeta.density : undefined)
    ?? (canonicalMat ? MATERIALS[canonicalMat] ?? null : null);
  return { material, density };
}

/** Resolve which compiled body name a MuJoCo geom name belongs to (collision-safe for prefixes like `arm` vs `arm_2`). */
function buildGeomOwnerMatcher(bodyMap: readonly SimBodyMapEntry[]): (geomName: string) => string | null {
  const allBodies = bodyMap.map((b) => b.bodyName);
  const bodySet = new Set(allBodies);
  // Longest body names first for fallback prefix matching
  const sortedByLen = [...allBodies].sort((a, b) => b.length - a.length);

  return (geomName: string): string | null => {
    if (!geomName) return null;
    if (bodySet.has(geomName)) return geomName;
    for (const bn of sortedByLen) {
      if (geomName === `${bn}_geom`) return bn;
      if (geomName.startsWith(`${bn}_geom_`) && /^\d+$/.test(geomName.slice(bn.length + 6))) return bn;
      if (geomName.startsWith(`${bn}_col_`) && /^\d+$/.test(geomName.slice(bn.length + 5))) return bn;
    }
    for (const bn of sortedByLen) {
      if (geomName.startsWith(`${bn}_`)) return bn;
    }
    return null;
  };
}

/**
 * Build per-link physics feedback (`SimLinkFeedback`) keyed by MuJoCo body name,
 * mapping contact forces, adjacent joint torques, and saturation/impact warnings
 * back to the originating CAD Component (`part_studio`) and part IDs.
 */
export function buildLinkFeedback(
  compiled: SimCompileOutput,
  run: Pick<SimRunSummary, "joint_peaks" | "contacts">,
  doc: Document,
  asmData: AssemblyData,
): Record<string, SimLinkFeedback> {
  const out: Record<string, SimLinkFeedback> = {};
  const bodyByInstance = new Map<string, string>();
  for (const b of compiled.bodyMap) {
    if (b.isProp) continue;
    for (const iid of b.instanceIds) bodyByInstance.set(iid, b.bodyName);
  }

  const ownerOfGeom = buildGeomOwnerMatcher(compiled.bodyMap);
  const peakForceByBody = new Map<string, number>();
  const contactCountByBody = new Map<string, number>();
  for (const c of run.contacts ?? []) {
    const ba = ownerOfGeom(c.geom_a);
    const bb = ownerOfGeom(c.geom_b);
    const force = Number.isFinite(c.peak_force_n) ? c.peak_force_n : 0;
    const cnt = Number.isFinite(c.count) ? c.count : 0;
    const touched = new Set<string>();
    if (ba) touched.add(ba);
    if (bb) touched.add(bb);
    for (const bn of touched) {
      peakForceByBody.set(bn, Math.max(peakForceByBody.get(bn) ?? 0, force));
      contactCountByBody.set(bn, (contactCountByBody.get(bn) ?? 0) + cnt);
    }
  }

  const peaks = run.joint_peaks ?? [];
  const findJointPeak = (jm: SimJointMapEntry): SimJointPeak | undefined => {
    const mn = jm.mateName.toLowerCase();
    const jn = jm.jointName.toLowerCase();
    return (
      peaks.find((p) => p.joint === jm.mateName) ??
      peaks.find((p) => p.joint === jm.jointName) ??
      peaks.find((p) => p.joint === jm.mateId) ??
      peaks.find((p) => p.joint.toLowerCase() === mn || p.joint.toLowerCase() === jn) ??
      peaks.find((p) => mjcfName(p.joint, "joint") === jm.jointName)
    );
  };

  // Map each joint entry to its parent & child robot body names.
  const jointEndpoints: { jm: SimJointMapEntry; parentBody: string | null; childBody: string | null; peak?: SimJointPeak }[] = [];
  for (const jm of compiled.jointMap) {
    const peak = findJointPeak(jm);
    if (jm.kind === "fixed" && !peak) continue;
    let parentBody = jm.parentBody ?? null;
    let childBody = jm.childBody ?? null;
    if (!parentBody || !childBody) {
      const mate = asmData.mates[jm.mateId];
      if (mate) {
        const ca = asmData.connectors[mate.a];
        const cb = asmData.connectors[mate.b];
        if (!parentBody && ca) parentBody = bodyByInstance.get(ca.instance) ?? null;
        if (!childBody && cb) childBody = bodyByInstance.get(cb.instance) ?? null;
      }
    }
    jointEndpoints.push({ jm, parentBody, childBody, peak });
  }

  for (const entry of compiled.bodyMap) {
    if (entry.isProp) continue;
    const insts = entry.instanceIds
      .map((id) => asmData.instances[id])
      .filter((x): x is Instance => Boolean(x));
    const primaryInst = insts.find((i) => doc.tabs[i.source.tab]?.kind.type === "part_studio") ?? insts[0];
    const partStudioTab = primaryInst?.source?.tab ?? "";
    const partId = primaryInst?.source?.part ?? "";
    const partName = resolvePartDisplayName(doc, partStudioTab, partId, primaryInst?.name, entry.bodyName);

    const peakContactForceN = r3Sim(peakForceByBody.get(entry.bodyName) ?? 0);
    const contactCount = contactCountByBody.get(entry.bodyName) ?? 0;

    const adjacentJoints: SimLinkFeedback["adjacent_joints"] = [];
    const seenJoints = new Set<string>();
    for (const je of jointEndpoints) {
      if (je.parentBody !== entry.bodyName && je.childBody !== entry.bodyName) continue;
      const jLabel = je.peak?.joint ?? je.jm.mateName;
      if (seenJoints.has(jLabel)) continue;
      seenJoints.add(jLabel);
      const rated = je.peak?.rated_effort ?? (Number.isFinite(je.jm.effort) ? je.jm.effort : undefined);
      adjacentJoints.push({
        joint: jLabel,
        peak_torque: r4Sim(je.peak?.peak_torque ?? 0),
        ...(rated != null ? { rated_effort: rated } : {}),
        saturated: Boolean(je.peak?.saturated),
      });
    }

    const warnings: string[] = [];
    for (const aj of adjacentJoints) {
      if (aj.saturated) {
        warnings.push(
          `Joint ${aj.joint} saturated (${r3Sim(aj.peak_torque)} N·m${aj.rated_effort != null ? ` / ${r3Sim(aj.rated_effort)} N·m` : ""})`,
        );
      } else if (aj.rated_effort != null && aj.rated_effort > 0 && aj.peak_torque >= 0.85 * aj.rated_effort) {
        warnings.push(`Joint ${aj.joint} near effort limit (${Math.round((aj.peak_torque / aj.rated_effort) * 100)}%)`);
      }
    }
    if (peakContactForceN >= SIM_HIGH_CONTACT_FORCE_N) {
      warnings.push(`High contact impact (${r3Sim(peakContactForceN)} N)`);
    }

    out[entry.bodyName] = {
      body: entry.bodyName,
      part_studio_tab: partStudioTab,
      part_id: partId,
      part_name: partName,
      instance_ids: [...entry.instanceIds],
      mass_kg: r6Sim(entry.mass_kg),
      peak_contact_force_n: peakContactForceN,
      contact_count: contactCount,
      adjacent_joints: adjacentJoints,
      warnings,
    };
  }

  return out;
}

/**
 * Derive link grouping and deterministic MuJoCo body names directly from an Assembly's
 * document data (matching `compileAssemblyToMjcf`'s link/component ordering without needing meshes).
 */
function deriveAssemblyLinkNodes(
  asmData: AssemblyData,
  drives?: Record<string, Drive>,
): { linkId: string; bodyName: string; instances: Instance[]; joints: string[] }[] {
  const driveList = drives ? Object.values(drives) : [];
  const liveDrive = driveList.find((d) => d && !d.suppressed);

  const { linkOf, linksMap, linkOrder } = buildRigidLinks(asmData);

  // Spanning forest & BFS order matching compileAssemblyToMjcf
  const edgesRaw: { parent: string; child: string; mate: Mate }[] = [];
  const jointsByLink = new Map<string, Set<string>>();
  for (const m of Object.values(asmData.mates ?? {})) {
    if (m.suppressed || !JOINT_MATE_KINDS.has(m.kind)) continue;
    const ca = asmData.connectors[m.a];
    const cb = asmData.connectors[m.b];
    if (!ca || !cb) continue;
    const la = linkOf.get(ca.instance);
    const lb = linkOf.get(cb.instance);
    if (!la || !lb || la === lb) continue;
    edgesRaw.push({ parent: la, child: lb, mate: m });
    if (m.kind !== "fastened") {
      if (!jointsByLink.has(la)) jointsByLink.set(la, new Set());
      if (!jointsByLink.has(lb)) jointsByLink.set(lb, new Set());
      jointsByLink.get(la)!.add(m.name);
      jointsByLink.get(lb)!.add(m.name);
    }
  }

  const uf = new Map<string, string>();
  const ufFind = (x: string): string => {
    let r = x;
    while (uf.has(r) && uf.get(r) !== r) r = uf.get(r)!;
    uf.set(x, r);
    return r;
  };
  const { tree: spanning } = treeOrder(edgesRaw);
  for (const e of spanning) uf.set(ufFind(e.parent), ufFind(e.child));

  const driveBaseLink = liveDrive ? linkOf.get(liveDrive.base) : undefined;
  const firstFixed = linkOrder.find((id) => linksMap.get(id)!.fixed);
  const primaryRoot = driveBaseLink ?? firstFixed ?? linkOrder[0];

  const visited = new Set<string>();
  const orderedNodes: string[] = [];
  const bfs = (rootId: string) => {
    visited.add(rootId);
    const nodes = [rootId];
    for (let qi = 0; qi < nodes.length; qi++) {
      const cur = nodes[qi];
      for (const e of spanning) {
        if (e.parent !== cur && e.child !== cur) continue;
        const other = e.parent === cur ? e.child : e.parent;
        if (visited.has(other)) continue;
        visited.add(other);
        nodes.push(other);
      }
    }
    orderedNodes.push(...nodes);
  };
  if (primaryRoot) bfs(primaryRoot);
  for (const id of linkOrder) {
    if (!visited.has(id)) {
      const cid = ufFind(id);
      const compFixedRoot = linkOrder.find((x) => !visited.has(x) && ufFind(x) === cid && linksMap.get(x)!.fixed);
      bfs(compFixedRoot ?? id);
    }
  }

  const nameBody = uniqueNamer();
  return orderedNodes.map((lid) => {
    const link = linksMap.get(lid)!;
    const bodyName = nameBody(mjcfName(link.name, "link"));
    return {
      linkId: lid,
      bodyName,
      instances: link.instances,
      joints: [...(jointsByLink.get(lid) ?? [])],
    };
  });
}

/**
 * Inspect bidirectional Component ↔ Assembly ↔ Simulation relationships and
 * physics feedback across an entire document. Pure-TS, zero-dependency, suitable
 * for UI badges/inspectors, AI tools, and MCP.
 */
export function collectSimFeedbackForDoc(doc: Document): SimDocFeedback {
  const simTabs = orderedDocTabs(doc).filter((t) => t.kind.type === "sim");
  const bomProps: Record<string, Record<string, unknown>> = {};
  for (const t of orderedDocTabs(doc)) {
    if (t.kind.type === "bom") Object.assign(bomProps, tabCollections(t).properties ?? {});
  }

  const hashCache = new Map<string, string>();
  const getHash = (simTabId: string): string => {
    let h = hashCache.get(simTabId);
    if (h === undefined) {
      h = computeSimCadHash(doc, simTabId);
      hashCache.set(simTabId, h);
    }
    return h;
  };

  const forComponent = (partStudioTabId: string): SimComponentFeedback[] => {
    const results: SimComponentFeedback[] = [];
    for (const simTab of simTabs) {
      const simData = readSimTab(simTab);
      const asmTabId = simData.config.assembly_tab;
      const asmTab = asmTabId ? doc.tabs[asmTabId] : undefined;
      if (!asmTab || asmTab.kind.type !== "assembly") continue;

      const refs = collectReferencedTabs(doc, asmTab.id);
      const latest = simData.runs[0] ?? null;
      const asmData = assemblyData(tabCollections(asmTab));
      const feedbackLinks = Object.values(latest?.link_feedback ?? {}).filter(
        (lf) =>
          lf.part_studio_tab === partStudioTabId ||
          lf.instance_ids.some((iid) => asmData.instances[iid]?.source?.tab === partStudioTabId),
      );
      if (!refs.partStudioIds.has(partStudioTabId) && feedbackLinks.length === 0) continue;

      const currentHash = getHash(simTab.id);
      const stale = latest != null && latest.cad_hash != null && latest.cad_hash !== currentHash;
      let maxContactForceN = 0;
      let maxJointTorqueNm = 0;
      const satSet = new Set<string>();
      for (const lf of feedbackLinks) {
        if (lf.peak_contact_force_n > maxContactForceN) maxContactForceN = lf.peak_contact_force_n;
        for (const aj of lf.adjacent_joints) {
          if (aj.peak_torque > maxJointTorqueNm) maxJointTorqueNm = aj.peak_torque;
          if (aj.saturated) satSet.add(aj.joint);
        }
      }

      results.push({
        simTabId: simTab.id,
        simTabName: simTab.name,
        assemblyTabId: asmTab.id,
        assemblyTabName: asmTab.name,
        runId: latest?.id ?? null,
        timestamp: latest?.timestamp ?? null,
        stale,
        diverged: Boolean(latest?.diverged),
        tippedOver: Boolean(latest?.stability?.tipped_over),
        links: feedbackLinks,
        maxContactForceN: r3Sim(maxContactForceN),
        maxJointTorqueNm: r4Sim(maxJointTorqueNm),
        saturatedJoints: [...satSet],
      });
    }
    return results;
  };

  const forAssembly = (assemblyTabId: string): SimAssemblyFeedback[] => {
    const results: SimAssemblyFeedback[] = [];
    for (const simTab of simTabs) {
      const simData = readSimTab(simTab);
      if (simData.config.assembly_tab !== assemblyTabId) continue;
      const latest = simData.runs[0] ?? null;
      const currentHash = getHash(simTab.id);
      const stale = latest != null && latest.cad_hash != null && latest.cad_hash !== currentHash;
      const contacts = latest?.contacts ?? [];
      const maxContactForceN = contacts.length ? Math.max(0, ...contacts.map((c) => c.peak_force_n || 0)) : 0;
      const contactCount = contacts.reduce((s, c) => s + (c.count || 0), 0);
      results.push({
        simTabId: simTab.id,
        simTabName: simTab.name,
        runId: latest?.id ?? null,
        timestamp: latest?.timestamp ?? null,
        stale,
        diverged: Boolean(latest?.diverged),
        tippedOver: Boolean(latest?.stability?.tipped_over),
        jointPeaks: latest?.joint_peaks ?? [],
        maxContactForceN: r3Sim(maxContactForceN),
        contactCount,
      });
    }
    return results;
  };

  const cadLinks = (simTabId: string): SimCadLinks => {
    const simTab = doc.tabs[simTabId];
    const cadHash = getHash(simTabId);
    const docVariables = Object.entries(doc.variables ?? {})
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, expr]) => ({ name, expr }));

    if (!simTab || simTab.kind.type !== "sim") {
      return {
        simTabId,
        assemblyTabId: "",
        assemblyTabName: "",
        cadHash,
        latestRunId: null,
        stale: false,
        docVariables,
        links: [],
      };
    }

    const simData = readSimTab(simTab);
    const asmTabId = simData.config.assembly_tab;
    const asmTab = asmTabId ? doc.tabs[asmTabId] : undefined;
    const latest = simData.runs[0] ?? null;
    const stale = latest != null && latest.cad_hash != null && latest.cad_hash !== cadHash;

    if (!asmTab || asmTab.kind.type !== "assembly") {
      return {
        simTabId: simTab.id,
        assemblyTabId: asmTabId,
        assemblyTabName: "",
        cadHash,
        latestRunId: latest?.id ?? null,
        stale,
        docVariables,
        links: [],
      };
    }

    const asmCol = tabCollections(asmTab);
    const asmData = assemblyData(asmCol);
    const drives = asmCol.drives as Record<string, Drive> | undefined;
    const linkNodes = deriveAssemblyLinkNodes(asmData, drives);
    const runFeedback = latest?.link_feedback ?? {};
    const allFeedbackVals = Object.values(runFeedback);

    const links: SimCadLinkEntry[] = linkNodes.map((node) => {
      const primaryInst = node.instances.find((i) => doc.tabs[i.source.tab]?.kind.type === "part_studio") ?? node.instances[0];
      const partStudioTabId = primaryInst?.source?.tab ?? "";
      const psTab = partStudioTabId ? doc.tabs[partStudioTabId] : undefined;
      const partStudioName = psTab?.name ?? "";
      const partId = primaryInst?.source?.part ?? "";
      const partName = resolvePartDisplayName(doc, partStudioTabId, partId, primaryInst?.name, node.bodyName);
      const { material, density } = resolveMaterialAndDensity(doc, bomProps, partStudioTabId, partId);
      const variables = psTab && psTab.kind.type === "part_studio"
        ? Object.entries(psTab.kind.variables ?? {})
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([name, expr]) => ({ name, expr }))
        : [];
      const instanceIds = node.instances.map((i) => i.id);
      const instSet = new Set(instanceIds);
      const feedback =
        runFeedback[node.bodyName] ??
        allFeedbackVals.find((lf) => lf.instance_ids.some((id) => instSet.has(id))) ??
        null;

      return {
        bodyName: node.bodyName,
        instanceIds,
        partStudioTabId,
        partStudioName,
        partId,
        partName,
        material,
        density,
        variables,
        joints: node.joints,
        feedback,
      };
    });

    return {
      simTabId: simTab.id,
      assemblyTabId: asmTab.id,
      assemblyTabName: asmTab.name,
      cadHash,
      latestRunId: latest?.id ?? null,
      stale,
      docVariables,
      links,
    };
  };

  return { forComponent, forAssembly, cadLinks };
}
