/**
 * Agent tools for mobile bases: `create_mobile_base`, `set_drive_velocity`
 * and `read_odometry`. Hosts give the same small host as the library tools;
 * the plan is the configurator's (mobileBase.ts) and the motion the drive
 * panel's (kinematics.ts `DriveSim`), so an agent and a user get the same base
 * and the same odometry for the same commands.
 *
 * Agents speak SI at this boundary (m/s, rad/s, s); the document stays in
 * millimetres. Driving commits the moved robot and the drive's odometry
 * state as one undoable change.
 */
import type { ToolDef, ToolResult } from "../../engine";
import type { JsonSchema } from "../../schema";
import type { Document, Op } from "../../types";
import { gearmotorSpec, GEARMOTOR_SPECS, peakPower, rpmAt, torqueAt } from "../families/drivetrain";
import type { PlanContext } from "../plan";
import type { LibraryToolHost } from "../tools";
import type { MotorCurve } from "../types";
import { DriveSim, driveGeometry, driveRig, DRIVE_KINDS, rpm, type BodyTwist, type Drive, type DriveAssembly, type DriveKind, type M16, type Pose2 } from "./kinematics";
import { planMobileBase, WHEEL_TYPES, type BaseParams, type MotorKey, type WheelType } from "./mobileBase";

export type DriveToolHost = LibraryToolHost;

type Collections = Record<string, Record<string, unknown>>;
const collectionsOf = (doc: Document, tab: string): Collections => ((doc.tabs[tab]?.kind as { collections?: Collections }).collections ?? {});

/** The assembly's collections as the kinematics read them. */
export function driveAssemblyOf(doc: Document, tab: string): DriveAssembly {
  const c = collectionsOf(doc, tab);
  const list = <T>(k: string) => Object.values(c[k] ?? {}) as T[];
  return { instances: list("instances"), connectors: list("connectors"), mates: list("mates"), groups: list("groups"), drives: list("drives") };
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const deg = (r: number) => (r * 180) / Math.PI;

/** An assembly tab by id or name; without one, the only assembly with a drive (or the only assembly). */
function findAssembly(doc: Document, ref: unknown): { id: string } | { error: string } {
  const asms = Object.values(doc.tabs).filter((t) => t.kind.type === "assembly");
  if (typeof ref === "string" && ref.trim()) {
    const k = ref.trim().toLowerCase();
    const t = asms.find((x) => x.id === ref) ?? asms.find((x) => x.name.toLowerCase() === k);
    return t ? { id: t.id } : { error: `There is no assembly ${JSON.stringify(ref)}. Assemblies: ${asms.map((x) => x.name).join(", ") || "none"}.` };
  }
  const withDrive = asms.filter((t) => Object.keys(collectionsOf(doc, t.id).drives ?? {}).length);
  if (withDrive.length === 1) return { id: withDrive[0].id };
  if (asms.length === 1) return { id: asms[0].id };
  return { error: `Name the assembly: ${(withDrive.length ? withDrive : asms).map((x) => x.name).join(", ") || "there is none"}.` };
}

/** A drive by id or name; without one, the assembly's only drive. */
function findDrive(asm: DriveAssembly, ref: unknown): Drive | { error: string } {
  if (typeof ref === "string" && ref.trim()) {
    const k = ref.trim().toLowerCase();
    const d = asm.drives.find((x) => x.id === ref) ?? asm.drives.find((x) => (x.name ?? "").toLowerCase() === k);
    return d ?? { error: `There is no drive ${JSON.stringify(ref)}. Drives: ${asm.drives.map((x) => x.name || x.id).join(", ") || "none (create_mobile_base makes one)"}.` };
  }
  if (asm.drives.length === 1) return asm.drives[0];
  return { error: asm.drives.length ? `Name the drive: ${asm.drives.map((x) => x.name || x.id).join(", ")}.` : "This assembly has no drive: create_mobile_base makes a base with one." };
}

/** `a` then `b` (b in a's frame). */
const compose = (a: Pose2, b: Pose2): Pose2 => ({
  x: a.x + Math.cos(a.theta) * b.x - Math.sin(a.theta) * b.y,
  y: a.y + Math.sin(a.theta) * b.x + Math.cos(a.theta) * b.y,
  theta: a.theta + b.theta,
});

const curveOf = (d: Drive): MotorCurve | null => {
  const m = d.wheels[0]?.motor;
  return m ? { noLoadRpm: m.no_load_rpm, stallTorque: m.stall_torque, gearRatio: m.gear_ratio ?? 1, ratedVoltage: m.rated_voltage ?? 0 } : null;
};

/** What a drive looks like to an agent: its geometry, motor curve and last odometry. */
export function describeDrive(asm: DriveAssembly, d: Drive): Record<string, unknown> {
  const g = driveGeometry(asm, d.id);
  const curve = curveOf(d);
  const s = d.state;
  return {
    drive: { id: d.id, name: d.name, kind: d.kind, holonomic: DRIVE_KINDS.find((k) => k.id === d.kind)?.holonomic ?? false },
    geometry: {
      wheelbase_mm: r3(g.wheelbase), track_width_mm: r3(g.track_width),
      wheels: g.wheels.map((w) => ({
        name: w.name, position_mm: w.position.map(r3), radius_mm: r3(w.radius), spin_axis: w.axis.map(r3), rolling_direction: w.rolling.map(r3),
        ...(w.roller_angle != null ? { roller_angle_deg: w.roller_angle } : {}), ...(w.steer ? { steering_deg: r3(deg(w.heading)) } : {}),
      })),
    },
    ...(curve ? { motor: { no_load_rpm: curve.noLoadRpm, stall_torque_nm: curve.stallTorque, gear_ratio: curve.gearRatio, rated_voltage: curve.ratedVoltage, peak_power_w: r3(peakPower(curve)) } } : {}),
    odometry: s
      ? {
          x_m: r3(s.pose.x / 1000), y_m: r3(s.pose.y / 1000), theta_rad: r3(s.pose.theta), theta_deg: r3(deg(s.pose.theta)), time_s: r3(s.time),
          twist: { vx_m_s: r3(s.twist.vx / 1000), vy_m_s: r3(s.twist.vy / 1000), omega_rad_s: r3(s.twist.omega) },
          wheel_speeds: g.wheels.map((w, k) => ({ name: w.name, rad_s: r3(s.wheel_speeds[k] ?? 0), rpm: r3(rpm(s.wheel_speeds[k] ?? 0)), ...(curve ? { torque_available_nm: r3(torqueAt(curve, rpm(s.wheel_speeds[k] ?? 0))) } : {}) })),
        }
      : { x_m: 0, y_m: 0, theta_rad: 0, time_s: 0 },
  };
}

/** Drives `d` at `twist` (mm/s, rad/s) for `duration` s from the parts' current poses; the ops commit the result. */
export function planDriveMotion(tab: string, asm: DriveAssembly, d: Drive, twist: BodyTwist, duration: number, step = 0.01, reset = false) {
  const rig = driveRig(asm, d.id);
  const sim = new DriveSim(rig);
  const n = Math.max(1, Math.ceil(duration / step - 1e-9));
  for (let k = 0; k < n; k++) sim.step(twist, duration / n);
  const moved = sim.transforms();
  const before = reset || !d.state ? { x: 0, y: 0, theta: 0 } : d.state.pose;
  const state = { ...sim.state(), pose: compose(before, sim.pose), time: (reset ? 0 : d.state?.time ?? 0) + sim.time };
  const ops: Op[] = [];
  const insts = collectionsOfAsm(asm);
  for (const [id, t] of Object.entries(moved)) {
    const inst = insts.get(id);
    if (inst) ops.push({ op: "set_entry", tab, collection: "instances", id, value: { ...inst, transform: t } } as Op);
  }
  ops.push({ op: "set_entry", tab, collection: "drives", id: d.id, value: { ...d, state } } as Op);
  return { ops, sim, state };
}
const collectionsOfAsm = (asm: DriveAssembly) => new Map(asm.instances.map((i) => [i.id, i as unknown as Record<string, unknown> & { transform: M16 }]));

const ASSEMBLY: JsonSchema = { type: "string", description: "Assembly tab name or id. create_mobile_base: omit to make a new \"Mobile base\" assembly. Others: omit when one assembly has a drive." };
const DRIVE: JsonSchema = { type: "string", description: "Drive name or id; omit when the assembly has one" };

export function drivetrainTools(host: DriveToolHost): ToolDef[] {
  const ctx = (): PlanContext => ({ doc: host.doc(), newId: host.newId, between: host.between });
  const refuse = (): ToolResult | null => {
    const why = host.readOnlyReason?.();
    return why ? { ok: false, error: why } : null;
  };
  return [
    {
      name: "create_mobile_base",
      mutates: true,
      description:
        "Builds a robot mobile base in an assembly from library parts, as the app's Mobile base command does: base plate, gearmotor L-brackets, gearmotors, support bearings, hub adapters, wheels (or track sprockets and links), swerve turntables and steering motors, and cap screws, with rigid groups as links, revolute mates as wheel/steering joints, and a Drive entity for set_drive_velocity and read_odometry. Sizes snap to stock (notes say how). Returns the drive, its geometry read back from the parts, the motor curve, top speed and stall thrust.",
      parameters: {
        type: "object",
        properties: {
          assembly: ASSEMBLY,
          kind: { type: "string", enum: DRIVE_KINDS.map((k) => k.id), description: "differential (4-wheel skid steer), mecanum, omni (3 or 4 wheels), swerve or tank" },
          wheel: { type: "string", enum: WHEEL_TYPES.map((w) => w.id), description: "differential and swerve: traction (default) or pneumatic; mecanum and omni use their own; tank uses sprockets" },
          wheel_diameter_mm: { type: "number", minimum: 40, maximum: 300, description: "Wanted wheel diameter; tank: sprocket pitch diameter. Default 100" },
          wheelbase_mm: { type: "number", minimum: 100, maximum: 3000, description: "Front to rear axle; tank: sprocket centres. Default 400" },
          track_width_mm: { type: "number", minimum: 100, maximum: 3000, description: "Left to right wheel centres; 3-wheel omni: the wheel circle's diameter. Default 450" },
          omni_wheels: { type: "integer", enum: [3, 4], description: "omni: 3 (kiwi, 120°) or 4 (corners, axes radial). Default 4" },
          motor: { type: "string", enum: GEARMOTOR_SPECS.map((g) => g.key), description: `Gearmotor: ${GEARMOTOR_SPECS.map((g) => `${g.key} = ${g.label} ${g.voltage} V (${g.ratios.join(", ")}:1)`).join("; ")}. Default pg36` },
          ratio: { type: "number", minimum: 1, maximum: 500, description: "Gear ratio; the nearest the motor offers. Default 19.2" },
          track_pitch_mm: { type: "number", enum: [20, 25, 32], description: "tank: track link pitch. Default 25" },
          plate_thickness_mm: { type: "number", minimum: 2, maximum: 20 },
          name: { type: "string", description: "Prefix for instance names (two bases in one assembly)" },
        },
        required: ["kind"],
      },
      async run(args) {
        const r = refuse();
        if (r) return r;
        const doc = host.doc();
        let tab: string | null = null;
        if (typeof args.assembly === "string" && args.assembly.trim()) {
          const a = findAssembly(doc, args.assembly);
          if ("error" in a) return { ok: false, error: a.error };
          tab = a.id;
        }
        const params: BaseParams = {
          kind: args.kind as DriveKind,
          ...(args.wheel ? { wheel: args.wheel as WheelType } : {}),
          wheelDiameter: (args.wheel_diameter_mm as number) ?? 100,
          wheelbase: (args.wheelbase_mm as number) ?? 400,
          trackWidth: (args.track_width_mm as number) ?? 450,
          ...(args.omni_wheels ? { omniWheels: args.omni_wheels as 3 | 4 } : {}),
          motor: ((args.motor as string) ?? "pg36") as MotorKey,
          ratio: (args.ratio as number) ?? gearmotorSpec((args.motor as string) ?? "pg36")?.ratios[2] ?? 19.2,
          ...(args.track_pitch_mm ? { trackPitch: args.track_pitch_mm as number } : {}),
          ...(args.plate_thickness_mm ? { plateThickness: args.plate_thickness_mm as number } : {}),
          ...(typeof args.name === "string" && args.name.trim() ? { name: args.name.trim() } : {}),
        };
        let plan;
        try {
          plan = planMobileBase(ctx(), tab, params);
        } catch (e) {
          return { ok: false, error: e instanceof Error ? e.message : String(e) };
        }
        const label = `Mobile base: ${plan.drive.name}`;
        const out = await host.apply({ op: "batch", ops: plan.ops }, label, { tab: plan.tabId, configuration: null });
        if (!out.ok) return { ok: false, error: out.error };
        const after = host.doc();
        const asm = driveAssemblyOf(after, plan.tabId);
        const d = asm.drives.find((x) => x.id === plan.driveId) ?? plan.drive;
        const s = plan.summary;
        return {
          ok: true, summary: label, assembly: { id: plan.tabId, name: after.tabs[plan.tabId]?.name },
          built: {
            wheel: s.wheel, motor: s.motor, wheels: s.wheels, wheel_diameter_mm: s.wheelDiameter, wheelbase_mm: s.wheelbase, track_width_mm: s.trackWidth,
            top_speed_m_s: s.topSpeed, stall_thrust_n: s.stallThrust, peak_power_w: s.peakPower, instances: s.instances, joints: s.mates,
          },
          ...(plan.notes.length ? { notes: plan.notes } : {}),
          ...describeDrive(asm, d),
          ...(out.extra ?? {}),
        };
      },
    },
    {
      name: "set_drive_velocity",
      mutates: true,
      description:
        "Drives a mobile base: body velocity vx (forward), vy (left) in m/s and omega (counter-clockwise from above) in rad/s, held for duration_s. Wheel speeds come from the drive's inverse kinematics (scaled to the motors' no-load speed if needed; a differential or tank cannot move sideways), the motion from forward kinematics, integrated exactly. The robot's parts move and the wheels turn in the assembly, and the odometry is stored on the drive (one undoable change). Returns the new odometry and each wheel's speed and available torque.",
      parameters: {
        type: "object",
        properties: {
          assembly: ASSEMBLY, drive: DRIVE,
          vx: { type: "number", description: "m/s forward" },
          vy: { type: "number", description: "m/s to the left" },
          omega: { type: "number", description: "rad/s counter-clockwise" },
          duration_s: { type: "number", minimum: 0, maximum: 120, description: "Seconds to hold it. Default 1" },
          reset_odometry: { type: "boolean", description: "Zero the odometry first (the parts stay where they are)" },
        },
      },
      async run(args) {
        const r = refuse();
        if (r) return r;
        const doc = host.doc();
        const a = findAssembly(doc, args.assembly);
        if ("error" in a) return { ok: false, error: a.error };
        const asm = driveAssemblyOf(doc, a.id);
        const d = findDrive(asm, args.drive);
        if ("error" in d) return { ok: false, error: d.error };
        const twist: BodyTwist = { vx: ((args.vx as number) ?? 0) * 1000, vy: ((args.vy as number) ?? 0) * 1000, omega: (args.omega as number) ?? 0 };
        const duration = (args.duration_s as number) ?? 1;
        let motion;
        try {
          motion = planDriveMotion(a.id, asm, d, twist, duration, 0.01, args.reset_odometry === true);
        } catch (e) {
          return { ok: false, error: e instanceof Error ? e.message : String(e) };
        }
        const label = `Drive ${d.name || d.id}: ${r3(twist.vx / 1000)}, ${r3(twist.vy / 1000)} m/s, ${r3(twist.omega)} rad/s for ${r3(duration)} s`;
        const out = await host.apply({ op: "batch", ops: motion.ops }, label, { tab: a.id, configuration: null });
        if (!out.ok) return { ok: false, error: out.error };
        const after = driveAssemblyOf(host.doc(), a.id);
        const now = after.drives.find((x) => x.id === d.id) ?? { ...d, state: motion.state };
        const curve = curveOf(d);
        return {
          ok: true, summary: label,
          ...(motion.sim.scale < 1 ? { limited: `The wheels' motors top out: the base moves at ${r3(motion.sim.scale * 100)}% of the command.` } : {}),
          ...(!DRIVE_KINDS.find((k) => k.id === d.kind)!.holonomic && Math.abs(twist.vy) > 1e-9 ? { note: `A ${d.kind} base cannot move sideways: vy was dropped.` } : {}),
          ...describeDrive(after, now),
          ...(curve ? { load_check: { rpm_at_half_stall_torque: r3(rpmAt(curve, curve.stallTorque / 2)) } } : {}),
          ...(out.extra ?? {}),
        };
      },
    },
    {
      name: "read_odometry",
      description: "Reads a mobile base's odometry (x, y in m and theta from where it was last reset), last body velocity and wheel speeds, its geometry as the drive reads it from the parts (wheelbase, track width, each wheel's position, radius, spin axis and rolling direction, swerve steering) and its motor curve.",
      parameters: { type: "object", properties: { assembly: ASSEMBLY, drive: DRIVE } },
      async run(args) {
        const doc = host.doc();
        const a = findAssembly(doc, args.assembly);
        if ("error" in a) return { ok: false, error: a.error };
        const asm = driveAssemblyOf(doc, a.id);
        const d = findDrive(asm, args.drive);
        if ("error" in d) return { ok: false, error: d.error };
        try {
          return { ok: true, assembly: { id: a.id, name: doc.tabs[a.id].name }, ...describeDrive(asm, d) };
        } catch (e) {
          return { ok: false, error: e instanceof Error ? e.message : String(e) };
        }
      },
    },
  ];
}
