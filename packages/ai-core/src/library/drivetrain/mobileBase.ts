/**
 * The mobile base configurator's plan: drive type, wheel, wheelbase, track
 * width and gearmotor in; one batch of document ops out (one undo step) that
 * builds the base in an assembly from library parts — base plate, gearmotor
 * L-brackets, gearmotors, shaft support bearings, hub adapters, wheels (or
 * track sprockets and links), swerve turntables and steering motors, and
 * every cap screw — with:
 *
 * - rigid groups as the robot's links: the chassis (plate, brackets, motors,
 *   bearings, their screws), one per wheel (wheel, hub, hub screws) and one
 *   per swerve module, so the URDF/MJCF export sees base_link and wheels;
 * - a revolute mate per wheel (motor shaft → wheel) and per swerve module
 *   (plate → turntable), the joints the drive turns;
 * - a Drive entity in the assembly's `drives` collection whose ground frame
 *   sits under the plate's centre (crates/gc-assembly/src/drive.rs reads
 *   everything else from the instance transforms).
 *
 * Coordinates: assembly millimetres, x forward, y left, z up, the ground at
 * z = 0. Each wheel's stack is laid out along its outward axis u from the
 * wheel centre (s = 0) inwards: hub face, hub, support bearing, bracket face
 * plate, motor face, motor body.
 */
import type { Document, Op } from "../../types";
import { allPicks, familyById } from "../catalog";
import {
  bracketFor, bracketItem, gearmotorSpec, mecanumRollerAngle, plateItem, sprocketPitchRadius, SUPPORT_BEARING, turntableItem, WHEEL_SCREW_SEAT,
  type GearmotorSpec,
} from "../families/drivetrain";
import { shaftItem } from "../families/structure";
import { instanceName, planAssemblyInsert, withPlanned, type PlanContext } from "../plan";
import type { LibraryItem, LibraryPick, MotorCurve } from "../types";
import { DRIVE_KINDS, type Drive, type DriveKind, type DriveWheel, type M16 } from "./kinematics";

export type WheelType = "traction" | "omni" | "mecanum" | "pneumatic";
export type MotorKey = "pg28" | "pg36" | "pg42" | "bldc57";

export interface BaseParams {
  kind: DriveKind;
  /** Ignored for mecanum (mecanum), omni (omni) and tank (sprockets). */
  wheel?: WheelType;
  /** Wanted wheel diameter (mm); the nearest stocked size is used. Tank: the sprocket's teeth come from it. */
  wheelDiameter: number;
  /** Between front and rear axles (mm); tank: between the sprockets. 3-wheel omni: unused. */
  wheelbase: number;
  /** Between left and right wheel centres (mm); 3-wheel omni: the wheel circle's diameter. */
  trackWidth: number;
  /** Omni: 3 (at 120°) or 4 (at the corners, axes radial). */
  omniWheels?: 3 | 4;
  motor: MotorKey;
  /** Gear ratio; the nearest the gearmotor offers. */
  ratio: number;
  plateThickness?: number;
  /** Tank: track pitch (20, 25 or 32 mm). */
  trackPitch?: number;
  /** Instance name prefix, so two bases in one assembly stay apart. */
  name?: string;
}

export const DEFAULT_BASE: BaseParams = { kind: "mecanum", wheelDiameter: 100, wheelbase: 400, trackWidth: 450, motor: "pg36", ratio: 19.2, plateThickness: 5 };

export const WHEEL_TYPES: { id: WheelType; label: string; family: string }[] = [
  { id: "traction", label: "Traction", family: "traction-wheel" },
  { id: "omni", label: "Omni", family: "omni-wheel" },
  { id: "mecanum", label: "Mecanum", family: "mecanum-wheel" },
  { id: "pneumatic", label: "Pneumatic", family: "pneumatic-wheel" },
];

/** The wheel types a drive can use. */
export function wheelTypesFor(kind: DriveKind): WheelType[] {
  switch (kind) {
    case "mecanum": return ["mecanum"];
    case "omni": return ["omni"];
    case "tank": return [];
    default: return ["traction", "pneumatic"];
  }
}

export interface BasePlan {
  ops: Op[];
  tabId: string;
  driveId: string;
  drive: Drive;
  /** Instance ids by role: plate, wheels (in drive order), motors, … */
  instances: Record<string, string[]>;
  /** What was built, in numbers. */
  summary: BaseSummary;
  /** Sizes that were snapped or adjusted. */
  notes: string[];
}

export interface BaseSummary {
  kind: DriveKind;
  wheel: string;
  motor: string;
  curve: MotorCurve;
  wheels: number;
  wheelDiameter: number;
  wheelbase: number;
  trackWidth: number;
  /** Top speed on the motors' no-load speed (m/s). */
  topSpeed: number;
  /** Pushing force at stall, all wheels (N). */
  stallThrust: number;
  /** Peak output power of all drive motors (W). */
  peakPower: number;
  instances: number;
  mates: number;
}

type V3 = [number, number, number];
const add = (...v: V3[]): V3 => v.reduce((a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], [0, 0, 0]);
const sc = (k: number, v: V3): V3 => [k * v[0], k * v[1], k * v[2]];
const crs = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const Z: V3 = [0, 0, 1];
/** Row-major transform with columns x, y, z at `o`. */
const tf = (x: V3, y: V3, z: V3, o: V3): M16 => [x[0], y[0], z[0], o[0], x[1], y[1], z[1], o[1], x[2], y[2], z[2], o[2], 0, 0, 0, 1];
const mulT = (a: M16, b: M16): M16 => {
  const o = new Array<number>(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) o[r * 4 + c] += a[r * 4 + k] * b[k * 4 + c];
  return o;
};
/** A world direction in a transform's local coordinates. */
const localDir = (m: M16, v: V3): V3 => [0, 1, 2].map((j) => m[j] * v[0] + m[4 + j] * v[1] + m[8 + j] * v[2]) as V3;
const r1 = (n: number) => Math.round(n * 10) / 10;

/** A wheel position with its outward axis (horizontal unit). */
interface Mount { name: string; x: number; y: number; u: V3; hand?: "left" | "right" }
/** The frame of a stack: Z outward, Y up, X = Y × Z. */
const mountFrame = (m: Mount, zAx: number, s = 0): M16 => tf(crs(Z, m.u), Z, m.u, [m.x + s * m.u[0], m.y + s * m.u[1], zAx]);

function pickOf(family: string, match: (i: LibraryItem) => boolean, what: string): LibraryPick {
  const f = familyById(family);
  const p = f && allPicks(f).find((x) => match(x.item));
  if (!p) throw new Error(`The library has no ${what}`);
  return p;
}
const custom = (family: string, variant: string, item: LibraryItem): LibraryPick => {
  const f = familyById(family)!;
  return { family: f, variant: f.variants.find((v) => v.key === variant) ?? f.variants[0], item };
};
const screw = (size: string, length: number) => pickOf("iso4762", (i) => i.config === `${size}×${length}`, `ISO 4762 ${size}×${length}`);
const vnum = (i: LibraryItem, v: Record<string, string>, k: string) => parseFloat(i.vars[k] ?? v[k]);

/** The nearest wheel of `type` to `diameter`, with its dimensions. */
function wheelPick(type: WheelType, diameter: number, hand: "left" | "right" = "left") {
  const fam = familyById(WHEEL_TYPES.find((w) => w.id === type)!.family)!;
  const picks = allPicks(fam).filter((p) => type !== "mecanum" || p.variant.key === hand);
  const d = (p: LibraryPick) => vnum(p.item, p.variant.variables, "d");
  const best = picks.reduce((a, b) => (Math.abs(d(b) - diameter) < Math.abs(d(a) - diameter) ? b : a));
  const v = { ...best.variant.variables, ...best.item.vars };
  const n = (k: string) => parseFloat(v[k]);
  // The stack's width: the hub that bolts to the adapter (a pneumatic wheel's hub is longer than its tyre).
  return { pick: best, d: n("d"), stackW: type === "pneumatic" ? n("hub_l") : n("w"), bc: n("bc"), bolt: n("bolt_d") > 4 ? "M4" : "M3", bore: n("bore") };
}

/** The hub adapter for a shaft and a wheel's bolt circle. */
function hubPick(shaftD: number, bc: number) {
  const fam = familyById("wheel-hub")!;
  const picks = allPicks(fam);
  const v = (p: LibraryPick) => ({ ...p.variant.variables, ...p.item.vars });
  const exact = picks.find((p) => parseFloat(v(p).bore) === shaftD && parseFloat(v(p).bc) === bc);
  const best = exact ?? picks.filter((p) => parseFloat(v(p).bore) === shaftD).sort((a, b) => Math.abs(parseFloat(v(a).bc) - bc) - Math.abs(parseFloat(v(b).bc) - bc))[0];
  if (!best) throw new Error(`No hub adapter for a ${shaftD} mm shaft`);
  return { pick: best, bossL: parseFloat(v(best).boss_l), flangeT: parseFloat(v(best).flange_t), bc: parseFloat(v(best).bc) };
}

function motorPick(g: GearmotorSpec, ratio: number) {
  const fam = familyById("gearmotor")!;
  const picks = allPicks(fam).filter((p) => p.variant.key === g.key);
  const best = picks.reduce((a, b) => (Math.abs((b.item.motor?.gearRatio ?? 0) - ratio) < Math.abs((a.item.motor?.gearRatio ?? 0) - ratio) ? b : a));
  const v = { ...best.variant.variables, ...best.item.vars };
  return { pick: best, curve: best.item.motor!, length: parseFloat(v.gb_l) + parseFloat(v.can_l) + 8 };
}

/**
 * Plans the base into assembly `assemblyTab` (null: a new "Mobile base" tab).
 * Throws with a reason the user can act on (a track too narrow for the motors).
 */
export function planMobileBase(ctx: PlanContext, assemblyTab: string | null, params: BaseParams): BasePlan {
  const p: BaseParams = { ...DEFAULT_BASE, ...params };
  if (!DRIVE_KINDS.some((k) => k.id === p.kind)) throw new Error(`Unknown drive type "${p.kind}": ${DRIVE_KINDS.map((k) => k.id).join(", ")}`);
  const g = gearmotorSpec(p.motor);
  if (!g) throw new Error(`Unknown gearmotor "${p.motor}": pg28, pg36, pg42 or bldc57`);
  const notes: string[] = [];
  const ops: Op[] = [];
  let doc: Document = ctx.doc;
  const sub: PlanContext = { ...ctx, get doc() { return doc; } };

  let tabId = assemblyTab;
  if (!tabId) {
    tabId = ctx.newId("t");
    const last = Object.values(doc.tabs).reduce<string | null>((m, t) => (m == null || t.order > m ? t.order : m), null);
    const taken = new Set(Object.values(doc.tabs).map((t) => t.name));
    let name = "Mobile base";
    for (let k = 2; taken.has(name); k++) name = `Mobile base ${k}`;
    const op: Op = { op: "create_tab", tab: { id: tabId, name, order: ctx.between(last, null), kind: { type: "assembly", collections: {} } } } as Op;
    ops.push(op);
    doc = withPlanned(doc, [op]);
  }
  const asmTab = doc.tabs[tabId];
  if (asmTab?.kind.type !== "assembly") throw new Error(`${asmTab?.name ?? tabId} is not an assembly`);
  const existingNames = Object.values(((asmTab.kind as { collections?: Record<string, Record<string, { name?: string }>> }).collections?.instances ?? {})).map((i) => i.name ?? "");
  const prefix = p.name ? `${p.name} ` : "";

  const roles: Record<string, string[]> = {};
  const groups: { name: string; members: string[] }[] = [];
  const connectors: Record<string, unknown>[] = [];
  const mates: Record<string, unknown>[] = [];
  let instanceCount = 0;

  /** Inserts `pick` at each transform, names the instances, and returns their ids. */
  function place(pick: LibraryPick, transforms: M16[], names: string[], role: string, fixed = false): string[] {
    const plan = planAssemblyInsert(sub, tabId!, pick, transforms);
    const ids: string[] = [];
    plan.ops.forEach((op) => {
      if (op.op === "set_entry" && op.collection === "instances") {
        const k = ids.length;
        const name = instanceName(`${prefix}${names[k] ?? names[0]}`, existingNames);
        existingNames.push(name);
        ids.push(op.id);
        ops.push({ ...op, value: { ...(op.value as Record<string, unknown>), name, fixed: fixed && k === 0 } } as Op);
      } else ops.push(op);
    });
    doc = withPlanned(doc, plan.ops.filter((op) => op.op !== "set_entry" || op.collection !== "instances"));
    (roles[role] ??= []).push(...ids);
    instanceCount += ids.length;
    return ids;
  }
  const connector = (instance: string, origin: V3, x: V3, z: V3): string => {
    const id = ctx.newId("c");
    connectors.push({ id, instance, origin, x_axis: x, z_axis: z });
    return id;
  };
  const revolute = (name: string, a: string, b: string, offset: V3 = [0, 0, 0]): string => {
    const id = ctx.newId("m");
    mates.push({ id, name: `${prefix}${name}`, kind: "revolute", a, b, offset, angle_offset: 0, flip: false, limits: [], suppressed: false });
    return id;
  };

  // ---------------------------------------------------------------- layout
  const tank = p.kind === "tank";
  const swerve = p.kind === "swerve";
  const wheelType: WheelType = p.kind === "mecanum" ? "mecanum" : p.kind === "omni" ? "omni" : (p.wheel && wheelTypesFor(p.kind).includes(p.wheel) ? p.wheel : "traction");
  if (p.wheel && !tank && p.wheel !== wheelType) notes.push(`A ${p.kind} base uses ${wheelType} wheels, not ${p.wheel}.`);
  const nOmni = p.kind === "omni" ? (p.omniWheels === 3 ? 3 : 4) : 0;

  const motor = motorPick(g, p.ratio);
  if (Math.abs(motor.curve.gearRatio - p.ratio) > 1e-9) notes.push(`The ${g.label} comes in ${motor.curve.gearRatio}:1, the ratio nearest ${p.ratio}:1.`);
  const [bearingName, shaftD] = SUPPORT_BEARING[g.key];

  // The wheel (or sprocket) and its numbers.
  let wheel: { pick: LibraryPick; d: number; stackW: number; bc: number; bolt: string; bore: number };
  let rp = 0, link: LibraryPick | null = null, linkT = 0, linkG = 0, pitch = 0;
  if (tank) {
    pitch = [20, 25, 32].reduce((a, b) => (Math.abs(b - (p.trackPitch ?? 25)) < Math.abs(a - (p.trackPitch ?? 25)) ? b : a));
    const fam = familyById("track-sprocket")!;
    const sprockets = allPicks(fam).filter((x) => parseFloat(x.item.vars.pitch) === pitch);
    const pd = (x: LibraryPick) => 2 * sprocketPitchRadius(pitch, parseFloat(x.item.vars.teeth));
    const best = sprockets.reduce((a, b) => (Math.abs(pd(b) - p.wheelDiameter) < Math.abs(pd(a) - p.wheelDiameter) ? b : a));
    const v = { ...best.variant.variables, ...best.item.vars };
    rp = sprocketPitchRadius(pitch, parseFloat(v.teeth));
    wheel = { pick: best, d: 2 * rp, stackW: parseFloat(v.hub_l), bc: parseFloat(v.bc), bolt: parseFloat(v.bolt_d) > 4 ? "M4" : "M3", bore: parseFloat(v.bore) };
    link = pickOf("track-link", (i) => parseFloat(i.vars.pitch) === pitch, `track link of ${pitch} mm pitch`);
    linkT = parseFloat(link.item.vars.t);
    linkG = parseFloat(link.item.vars.grouser);
  } else {
    wheel = wheelPick(wheelType, p.wheelDiameter);
  }
  if (!tank && Math.abs(wheel.d - p.wheelDiameter) > 0.5) notes.push(`Wheel Ø${wheel.d} mm: the stocked ${wheelType} size nearest Ø${p.wheelDiameter}.`);
  const R = wheel.d / 2;
  const zAx = tank ? rp + linkT / 2 + linkG : R;
  const hub = hubPick(shaftD, wheel.bc);

  // Stack offsets along u (see the header), from the wheel centre.
  const sHubFace = -wheel.stackW / 2;
  const sHub0 = sHubFace - hub.flangeT - hub.bossL;
  const sBo = sHub0 - (SUPPORT_BEARING[g.key][3] - 2) - 1;
  const sMf = sBo - 4;
  const b0 = bracketFor(g);
  // A swerve module's bracket hangs from a turntable above the wheel: raise it clear of the tyre.
  const bracket = swerve ? bracketFor(g, R + 8) : b0;
  const bracketPick = custom("gearmotor-bracket", "bracket", bracketItem(g, swerve ? R + 8 : undefined));
  const sH = sMf + bracket.t - bracket.flangeL / 2;
  const reach = -sMf + motor.length; // wheel centre to the motor's back

  // Mounts.
  let mounts: Mount[];
  let wheelbase = p.wheelbase, track = p.trackWidth;
  if (nOmni === 3) {
    const rad = p.trackWidth / 2;
    mounts = [90, 210, 330].map((d, k) => {
      const a = (d * Math.PI) / 180, u: V3 = [Math.cos(a), Math.sin(a), 0];
      return { name: ["Left", "Rear right", "Front right"][k], x: rad * u[0], y: rad * u[1], u };
    });
    // Neighbouring motors meet at 60° from each axis: their backs must stay apart.
    const need = reach + 30;
    if (rad < need) throw new Error(`A 3-wheel omni base with the ${g.label} needs a wheel circle of at least Ø${Math.ceil(2 * need)} mm (track width); it is Ø${p.trackWidth}.`);
  } else {
    if (nOmni === 4) {
      const rho = Math.hypot(p.wheelbase / 2, p.trackWidth / 2);
      if (rho < reach + 30) throw new Error(`A 4-wheel omni base with the ${g.label} needs its wheels at least ${Math.ceil(reach + 30)} mm from the centre; they are ${Math.round(rho)} mm (wheelbase and track width).`);
    } else if (track / 2 < reach + 8) throw new Error(`The track width must be at least ${Math.ceil(2 * (reach + 8))} mm for the ${g.label} ${motor.curve.gearRatio}:1 (${Math.round(motor.length)} mm long) and Ø${wheel.d} wheels; it is ${p.trackWidth}.`);
    if (tank) {
      // A whole number of links round the loop: adjust the sprocket centres.
      const loop = 2 * p.wheelbase + 2 * Math.PI * rp;
      const n = Math.max(8, Math.round(loop / pitch));
      wheelbase = (n * pitch - 2 * Math.PI * rp) / 2;
      if (Math.abs(wheelbase - p.wheelbase) > 0.05) notes.push(`Sprocket centres ${r1(wheelbase)} mm (not ${p.wheelbase}) so ${n} links close each track.`);
    }
    if (!tank && wheelbase < 2 * R + 10 && !swerve) throw new Error(`The wheelbase must be at least ${Math.ceil(2 * R + 10)} mm for Ø${wheel.d} wheels; it is ${p.wheelbase}.`);
    if (swerve && wheelbase < 2 * Math.max(R, -sH + 25) + 20) throw new Error(`A swerve base with Ø${wheel.d} wheels and the ${g.label} needs a wheelbase of at least ${Math.ceil(2 * Math.max(R, -sH + 25) + 20)} mm.`);
    const corner = (name: string, sx: number, sy: number, hand?: "left" | "right"): Mount => {
      const x = (sx * wheelbase) / 2, y = (sy * track) / 2;
      const u: V3 = nOmni === 4 ? (() => { const n = Math.hypot(x, y); return [x / n, y / n, 0] as V3; })() : [0, sy, 0];
      return { name, x, y, u, ...(hand ? { hand } : {}) };
    };
    mounts = tank
      ? [corner("Left drive", -1, 1), corner("Left idler", 1, 1), corner("Right drive", -1, -1), corner("Right idler", 1, -1)]
      : [corner("FL", 1, 1, "left"), corner("FR", 1, -1, "right"), corner("RL", -1, 1, "right"), corner("RR", -1, -1, "left")];
  }

  // ---------------------------------------------------------------- the plate
  const plateT = p.plateThickness ?? 5;
  const steerG = gearmotorSpec("pg28")!;
  const steerMotor = swerve ? motorPick(steerG, 51) : null;
  const ttTop = swerve ? bracket.axisH + R + 5 : 0; // z of the turntables' top faces
  const bearing6806 = swerve ? pickOf("ball-bearing", (i) => i.config === "6806", "6806 bearing") : null;
  const zPb = swerve ? ttTop + 0.5 + 7 : zAx + bracket.axisH; // the plate's underside
  let plate: LibraryItem;
  if (nOmni) {
    const reachIn = Math.min(...mounts.map((m) => Math.hypot(m.x, m.y))) - wheel.stackW / 2 - 6;
    const dia = Math.floor(2 * reachIn);
    plate = plateItem({ length: dia, width: dia, t: plateT, layout: nOmni === 3 ? 1 : 2, hx: nOmni === 3 ? p.trackWidth / 2 : wheelbase / 2, hy: track / 2, hr: r1(sH), hs: bracket.holeS, holeD: 4.5 });
  } else if (swerve) {
    const width = track + 2 * R, length = wheelbase + 2 * R;
    plate = plateItem({ length: r1(length), width: r1(width), t: plateT, layout: 3, hx: wheelbase / 2, hy: track / 2, hr: 0, hs: 0, holeD: 3.4, axisD: steerG.pilotD + 1, axisBc: steerG.faceBc });
  } else {
    const width = track - wheel.stackW - 12;
    const length = wheelbase + (tank ? 2 * rp : R) + 20;
    plate = plateItem({ length: r1(length), width: r1(width), t: plateT, layout: 0, hx: r1(wheelbase / 2), hy: r1(track / 2 + sH), hr: 0, hs: bracket.holeS, holeD: 4.5 });
  }
  const plateTf: M16 = tf([1, 0, 0], [0, 1, 0], Z, [0, 0, zPb]);
  const [plateId] = place(custom("base-plate", "plate", plate), [plateTf], ["Base plate"], "plate", true);
  const chassis: string[] = [plateId];

  // ---------------------------------------------------------------- stacks
  const wheelsOut: DriveWheel[] = [];
  const curveSpec = { no_load_rpm: motor.curve.noLoadRpm, stall_torque: motor.curve.stallTorque, gear_ratio: motor.curve.gearRatio, rated_voltage: motor.curve.ratedVoltage };
  const screwM4x8 = screw("M4", 8);

  mounts.forEach((m) => {
    const idler = tank && m.name.endsWith("idler");
    // Swerve: the module's parts are placed at zero steer, in the same frame as any other stack.
    const frame = (s: number) => mountFrame(m, zAx, s);
    const stackOwner: string[] = []; // the module or chassis group these join
    const link0 = swerve ? stackOwner : chassis;

    const [bracketId] = place(bracketPick, [frame(sMf)], [`${m.name} bracket`], "brackets");
    link0.push(bracketId);
    let driverId: string; // what the wheel's revolute is on
    if (idler) {
      driverId = bracketId;
    } else {
      [driverId] = place(motor.pick, [frame(sMf)], [`${m.name} motor`], "motors");
      link0.push(driverId);
      const face = place(screw(g.faceThread, 8), [0, 1, 2, 3].map((q) => {
        const a = Math.PI / 4 + (q * Math.PI) / 2;
        return mulT(frame(sBo), tf([1, 0, 0], [0, 1, 0], Z, [(g.faceBc / 2) * Math.cos(a), (g.faceBc / 2) * Math.sin(a), 0]));
      }), [`${m.name} motor screw`], "screws");
      link0.push(...face);
    }
    const [bearingId] = place(pickOf("ball-bearing", (i) => i.config === bearingName, `${bearingName} bearing`), [frame(sBo - 2)], [`${m.name} bearing`], "bearings");
    link0.push(bearingId);

    // Where the bracket's flange screws go: into the plate's holes, or the turntable's.
    const X = crs(Z, m.u);
    const rowAt = (sgn: number): V3 => add([m.x, m.y, 0], sc(sH, m.u), sc((sgn * bracket.holeS) / 2, X));
    const flangeTop = swerve ? ttTop : zPb + plateT;
    const flange = place(screwM4x8, [1, -1].map((sgn) => tf([1, 0, 0], [0, 1, 0], Z, add(rowAt(sgn), [0, 0, flangeTop]))), [`${m.name} bracket screw`], "screws");
    link0.push(...flange);

    // The turning side: hub, wheel (or sprocket), hub screws, and an idler's shaft.
    const turning: string[] = [];
    const [hubId] = place(hub.pick, [frame(sHub0)], [`${m.name} hub`], "hubs");
    turning.push(hubId);
    const hand = wheelType === "mecanum" ? m.hand ?? "left" : undefined;
    const wPick = tank ? wheel.pick : wheelPick(wheelType, wheel.d, hand).pick;
    const label = tank ? "sprocket" : "wheel";
    const [wheelId] = place(wPick, [frame(0)], [`${m.name} ${label}`], "wheels");
    turning.push(wheelId);
    const hubScrews = place(screw(wheel.bolt, 12), [0, 1, 2, 3].map((q) => {
      const a = Math.PI / 4 + (q * Math.PI) / 2;
      return mulT(frame(0), tf([1, 0, 0], [0, 1, 0], Z, [(wheel.bc / 2) * Math.cos(a), (wheel.bc / 2) * Math.sin(a), sHubFace + WHEEL_SCREW_SEAT]));
    }), [`${m.name} hub screw`], "screws");
    turning.push(...hubScrews);
    if (idler) {
      const len = Math.round(sHubFace - (sMf - 2));
      const [shaftId] = place(custom("linear-shaft", "shaft", shaftItem(shaftD, len)), [frame(sMf - 2)], [`${m.name} shaft`], "shafts");
      turning.push(shaftId);
    }

    // The spin joint: on the motor's (or bracket's) axis at its face, moved out to the wheel centre.
    const ca = connector(driverId, [0, 0, 0], [1, 0, 0], [0, 0, 1]);
    const cb = connector(wheelId, [0, 0, 0], [1, 0, 0], [0, 0, 1]);
    const spin = revolute(`${m.name} ${label} spin`, ca, cb, [0, 0, -sMf]);
    groups.push({ name: `${m.name} ${label}`, members: turning });

    const w: DriveWheel = {
      name: m.name, instance: wheelId, mate: spin,
      ...(wheelType === "mecanum" && hand ? { roller_angle: mecanumRollerAngle(hand) } : {}),
      ...(wheelType === "omni" ? { roller_angle: 90 } : {}),
      ...(tank ? { radius: Math.round(rp * 1000) / 1000 } : {}),
      motor: curveSpec,
    };

    if (swerve) {
      // Turntable over the wheel, a 6806 between it and the plate, the steering motor on top.
      const ttFrame = tf(crs(m.u, Z), m.u, Z, [m.x, m.y, ttTop]);
      const tt = turntableItem({ d: Math.ceil(2 * (Math.hypot(sH, bracket.holeS / 2) + 10)), bore: steerG.shaftD, hy: r1(sH), hs: bracket.holeS });
      const [ttId] = place(custom("swerve-turntable", "turntable", tt), [ttFrame], [`${m.name} turntable`], "turntables");
      stackOwner.unshift(ttId);
      const [brgId] = place(bearing6806!, [tf([1, 0, 0], [0, -1, 0], [0, 0, -1], [m.x, m.y, zPb])], [`${m.name} steering bearing`], "bearings");
      chassis.push(brgId);
      const [smId] = place(steerMotor!.pick, [tf([1, 0, 0], [0, -1, 0], [0, 0, -1], [m.x, m.y, zPb + plateT])], [`${m.name} steering motor`], "motors");
      chassis.push(smId);
      const sScrews = place(screw(steerG.faceThread, 8), [0, 1, 2, 3].map((q) => {
        const a = Math.PI / 4 + (q * Math.PI) / 2;
        return tf([1, 0, 0], [0, -1, 0], [0, 0, -1], [m.x + (steerG.faceBc / 2) * Math.cos(a), m.y + (steerG.faceBc / 2) * Math.sin(a), zPb]);
      }), [`${m.name} steering motor screw`], "screws");
      chassis.push(...sScrews);
      const pc = connector(plateId, [m.x, m.y, ttTop - zPb], [1, 0, 0], [0, 0, 1]);
      const tc = connector(ttId, [0, 0, 0], localDir(ttFrame, [1, 0, 0]), [0, 0, 1]);
      w.steer_mate = revolute(`${m.name} steering`, pc, tc);
      groups.push({ name: `${m.name} module`, members: stackOwner });
    }
    wheelsOut.push(w);
  });

  // ---------------------------------------------------------------- tank tracks
  if (tank && link) {
    for (const sy of [1, -1]) {
      const yc = (sy * track) / 2;
      const c = wheelbase;
      const loop = 2 * c + 2 * Math.PI * rp;
      const n = Math.round(loop / pitch);
      const step = loop / n;
      // The pitch line: bottom run forwards, round the front sprocket, top run back, round the rear.
      const pathAt = (s: number): [number, number] => {
        s = ((s % loop) + loop) % loop;
        if (s < c) return [-c / 2 + s, zAx - rp];
        s -= c;
        if (s < Math.PI * rp) { const a = -Math.PI / 2 + s / rp; return [c / 2 + rp * Math.cos(a), zAx + rp * Math.sin(a)]; }
        s -= Math.PI * rp;
        if (s < c) return [c / 2 - s, zAx + rp];
        s -= c;
        const a = Math.PI / 2 + s / rp;
        return [-c / 2 + rp * Math.cos(a), zAx + rp * Math.sin(a)];
      };
      const tfs: M16[] = [];
      for (let q = 0; q < n; q++) {
        const [x0, z0] = pathAt(q * step), [x1, z1] = pathAt((q + 1) * step);
        const l = Math.hypot(x1 - x0, z1 - z0);
        const X: V3 = [(x1 - x0) / l, 0, (z1 - z0) / l];
        const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
        const out = Math.abs(mx) <= c / 2 ? [0, Math.sign(mz - zAx)] : (() => { const cx = Math.sign(mx) * c / 2, d = Math.hypot(mx - cx, mz - zAx); return [(mx - cx) / d, (mz - zAx) / d]; })();
        const Y: V3 = [-out[0], 0, -out[1]];
        tfs.push(tf(X, Y, crs(X, Y), [x0, yc, z0]));
      }
      const ids = place(link, tfs, [`${sy > 0 ? "Left" : "Right"} track link`], "links");
      chassis.push(...ids);
    }
  }

  groups.unshift({ name: "Chassis", members: chassis });

  // ---------------------------------------------------------------- entries
  for (const c of connectors) ops.push({ op: "set_entry", tab: tabId, collection: "connectors", id: c.id as string, value: c } as Op);
  for (const m of mates) ops.push({ op: "set_entry", tab: tabId, collection: "mates", id: m.id as string, value: m } as Op);
  for (const gr of groups) {
    const id = ctx.newId("g");
    ops.push({ op: "set_entry", tab: tabId, collection: "groups", id, value: { id, name: `${prefix}${gr.name}`, instances: gr.members, suppressed: false } } as Op);
  }
  const driveId = ctx.newId("d");
  const kindLabel = DRIVE_KINDS.find((x) => x.id === p.kind)!.label;
  const drive: Drive = {
    id: driveId, name: `${prefix}${kindLabel} base`.trim(), kind: p.kind, base: plateId,
    frame: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -zPb, 0, 0, 0, 1],
    wheels: wheelsOut,
    params: { ...p, wheel: tank ? "sprocket" : wheelType, wheelDiameter: wheel.d, wheelbase: r1(wheelbase), trackWidth: track, ratio: motor.curve.gearRatio },
    state: { pose: { x: 0, y: 0, theta: 0 }, twist: { vx: 0, vy: 0, omega: 0 }, wheel_speeds: wheelsOut.map(() => 0), time: 0 },
  };
  ops.push({ op: "set_entry", tab: tabId, collection: "drives", id: driveId, value: drive } as Op);

  const driven = tank ? 2 : wheelsOut.length;
  const rolling = tank ? rp : R;
  const curve = motor.curve;
  return {
    ops, tabId, driveId, drive, instances: roles, notes,
    summary: {
      kind: p.kind, wheel: tank ? `${wheel.pick.item.designation} + ${link!.item.designation}` : wheelPick(wheelType, wheel.d).pick.item.designation.replace(/, (left|right) hand$/, ""),
      motor: motor.pick.item.designation, curve, wheels: wheelsOut.length, wheelDiameter: wheel.d, wheelbase: r1(wheelbase), trackWidth: track,
      topSpeed: Math.round(((curve.noLoadRpm * 2 * Math.PI) / 60) * (rolling / 1000) * 1000) / 1000,
      stallThrust: Math.round((driven * curve.stallTorque) / (rolling / 1000)),
      peakPower: Math.round(driven * (curve.stallTorque * curve.noLoadRpm * 2 * Math.PI / 60 / 4)),
      instances: instanceCount, mates: mates.length,
    },
  };
}
