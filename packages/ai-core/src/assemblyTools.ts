/**
 * The assembly tools an agent needs to do what the Assembly tab does
 * (R5F-03, R5F-05, R5F-06, R5F-24, R5F-27, R5F-28): joints driven the way the
 * Joints panel drives them (every other joint held, in steps, exact), named
 * poses, rigid groups and "Group into links", fixing, smart fasteners, the
 * interference ignore list, connector checks and the URDF export. Each one
 * stores what the app stores, in the same collections, so a document an agent
 * built opens in the app unchanged.
 *
 * docEngine.ts hands in its helpers (`AsmToolContext`); the kernels come from
 * the host (gc-assembly's multi-mate drive, Manifold contacts, the app's URDF
 * builder).
 */
import {
  applyM,
  boxesOverlap,
  boxMoved,
  rotateM,
  solverInput,
  solveWords,
  type AssemblyData,
  type AssemblySolve,
  type Box,
  type Connector,
  type Dof,
  type Instance,
  type M16,
  type Mate,
} from "./assembly";
import { attachOf, followConnectors } from "./connectorAttach";
import { jointCouplings, pathCouplings, type PathDrive } from "./pathDrive";
import { pathDriveTools } from "./pathDriveTools";
import { isHardware } from "./hardware";
import { planFastenerInsert } from "./library/fastenerPlan";
import { holeSites, siblings, suggestFastener, SCREW_TABLES, type FastenerSuggestion, type HoleSite, type ScrewStandard, type SiteBody } from "./library/fasteners";
import { libraryMeta } from "./library/meta";
import { MATERIALS } from "./materials";
import { show, type JsonSchema } from "./schema";
import type { ToolDef, ToolResult } from "./engine";
import type { BodyView, Op, Tab, Vec3 } from "./types";

// ------------------------------------------------------------------ host hooks

/** Two parts within `maxGap` of each other: how close, and whether (and how deep) they overlap. */
export interface PartContact { a: string; b: string; distance: number; overlap: boolean; depth?: number }

export interface ContactMesh { id: string; positions: ArrayLike<number>; indices: ArrayLike<number>; transform: M16 }

/** The app's "Group into links" rules (apps/web tabs/assembly/proposeLinks.ts), handed in by the host. */
export interface LinkProposer {
  (input: {
    parts: { id: string; name: string; hardware: boolean; volume: number; fixed?: boolean }[];
    contacts: PartContact[];
    joints?: [string, string][];
    groups?: { id: string; name: string; instances: string[] }[];
    byContact?: boolean;
  }): LinkProposal | Promise<LinkProposal>;
}
export interface LinkProposal { links: { keep?: string; name: string; instances: string[]; hardware: number; fixed: boolean }[]; loose: string[]; blocked: number }

/** URDF input as the app's builder takes it (apps/web tabs/assembly/urdf.ts `UrdfInput`). */
export interface RobotInput {
  robotName: string;
  root: string;
  links: { id: string; name: string; parts: { name: string; positions: Float32Array; indices: Uint32Array | null; transform: number[]; density: number | null; material?: string; mass?: number | null }[] }[];
  joints: { id: string; name: string; kind: "revolute" | "slider" | "cylindrical" | "fastened"; parent: string; child: string; frame: { origin: Vec3; x: Vec3; z: Vec3 }; limits?: { min?: number; max?: number }; value?: number }[];
  /** Joint `joint` follows `leader`: q = multiplier·q_leader + offset (rad), a URDF mimic / MJCF joint equality. */
  couplings?: { joint: string; leader: string; multiplier: number; offset: number }[];
  formats?: { urdf?: boolean; mjcf?: boolean };
  /** A free root (walking or wheeled robot): the MJCF starts it standing on the floor. */
  floatingBase?: boolean;
}
export interface RobotOutput {
  urdf: string;
  mjcf?: string | null;
  zip: Uint8Array;
  files: { path: string }[];
  warnings: string[];
  links: { id: string; name: string; massKg: number }[];
  joints?: { id: string; name: string; type: string }[];
}

export interface AsmHostHooks {
  /** Several mates' primary DOF held at values in one solve (gc-assembly `animate_mates`, wasm `assembly_drive`). */
  drive?(asm: unknown, drives: { mate: string; dof?: Dof; value: number }[]): AssemblySolve;
  contacts?(meshes: ContactMesh[], pairs: [string, string][], maxGap: number): Promise<PartContact[]>;
  proposeLinks?: LinkProposer;
  robot?: { build(input: RobotInput): Promise<RobotOutput> | RobotOutput; validate?(urdf: string, files: string[]): string[] | Promise<string[]> };
}

/** What docEngine.ts shares with these tools. */
export interface AsmToolContext {
  host: {
    doc(): import("./types").Document;
    newId(prefix: string): string;
    orderKeyBetween(a: string | null, b: string | null): string;
    readOnlyReason?(): string | null;
    writeFile?(path: string, bytes: Uint8Array): string;
    assembly?: { solve(asm: unknown): AssemblySolve; animate(asm: unknown, mate: string, value: number, dof?: Dof): AssemblySolve } & AsmHostHooks;
  } & AsmHostHooks;
  liveAsm(key: unknown): Promise<{ tab?: Tab; data?: AssemblyData; error?: string }>;
  asmTab(key: unknown): { tab?: Tab; data?: AssemblyData; error?: string };
  solve(d: AssemblyData, over?: Parameters<typeof solverInput>[1]): AssemblySolve | { error: string };
  movedOps(tab: string, d: AssemblyData, r: AssemblySolve): { ops: Op[]; names: string[] };
  commit(op: Op, label: string, extra?: Record<string, unknown>): Promise<ToolResult>;
  partBody(inst: Pick<Instance, "source" | "name">): Promise<{ body?: BodyView; error?: string }>;
  byIdOrName<T extends { id: string; name?: string }>(items: Record<string, T>, key: unknown, what: string): { item?: T; error?: string };
  regenHoles(tab: string, configuration: string | null): Promise<NonNullable<import("./types").RegenView["holes"]>>;
}

// ------------------------------------------------------------------ joints

/** Mates the Joints panel shows: what can be driven (AssemblyStudio `ANIMATABLE`). */
export const JOINT_KINDS: ReadonlySet<string> = new Set(["revolute", "slider", "cylindrical", "pin_slot"]);
const PRIMARY: Record<string, Dof> = { revolute: "rz", slider: "tz", cylindrical: "tz", pin_slot: "rz" };
export const jointMates = (d: AssemblyData): Mate[] => Object.values(d.mates).filter((m) => JOINT_KINDS.has(m.kind) && !m.suppressed);
const primaryLimit = (m: Pick<Mate, "kind" | "limits">) => m.limits.find((l) => l.dof === PRIMARY[m.kind]);
const unitOf = (m: Pick<Mate, "kind">) => (PRIMARY[m.kind]?.startsWith("r") ? "°" : " mm");
const r6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** Each joint's value as the Joints panel reads it: the solve's first value of the mate. */
export function jointValues(d: AssemblyData, r: AssemblySolve): Record<string, number> {
  return Object.fromEntries(jointMates(d).map((m) => [m.id, r.mates.find((x) => x.id === m.id)?.values?.[0]?.value ?? 0]));
}

/** The joints a relation (gear, belt…) or a path drive ties to any of `ids`, `ids` included. */
export function coupledWith(d: AssemblyData, ids: Iterable<string>): Set<string> {
  const coupled = new Set(ids);
  const pairs: [string, string][] = [
    ...Object.values(d.relations).filter((r) => !(r as { suppressed?: boolean }).suppressed).map((r): [string, string] => [r.mate_a, r.mate_b ?? ""]),
    ...pathCouplings(Object.values((d.path_drives ?? {}) as Record<string, PathDrive>)),
  ];
  for (let grew = true; grew;) {
    grew = false;
    for (const ends of pairs) {
      if (ends.some((e) => coupled.has(e)) && ends.some((e) => e && !coupled.has(e))) {
        ends.forEach((e) => e && coupled.add(e));
        grew = true;
      }
    }
  }
  return coupled;
}

export interface DriveOutcome {
  result?: AssemblySolve;
  error?: string;
  /** Each joint's value before and after, by mate id. */
  before: Record<string, number>;
  after: Record<string, number>;
  steps: number;
}

/**
 * The joints in `targets` driven to their values with every other joint held
 * where it is (relations aside), as the Joints panel does: one solve per step
 * of at most 10° (or 10 mm) for the joint that moves furthest, each step from
 * the last, so a big move converges and a gear partner never takes the long
 * way round. Limits are checked first; nothing is saved here.
 */
export function driveJoints(ctx: AsmToolContext, d: AssemblyData, targets: Record<string, number>): DriveOutcome {
  const r0 = ctx.solve(d);
  if ("error" in r0) return { error: r0.error, before: {}, after: {}, steps: 0 };
  const before = jointValues(d, r0);
  for (const [id, v] of Object.entries(targets)) {
    const m = d.mates[id];
    const lim = m ? primaryLimit(m) : undefined;
    if (lim && ((lim.min != null && v < lim.min - 1e-9) || (lim.max != null && v > lim.max + 1e-9))) {
      return { error: `${m!.name} is limited to ${lim.min ?? "−∞"}…${lim.max ?? "∞"}${unitOf(m!)}; ${v}${unitOf(m!)} is outside. Change the limits with edit_mate first if that is intended.`, before, after: before, steps: 0 };
    }
  }
  const coupled = coupledWith(d, Object.keys(targets));
  const held = Object.fromEntries(Object.entries(before).filter(([id]) => !coupled.has(id)));
  const want = { ...held, ...targets };
  const span = Math.max(0, ...Object.keys(want).map((id) => Math.abs(want[id] - (before[id] ?? want[id]))));
  const steps = Math.max(1, Math.ceil(span / 10));
  const drive = ctx.host.assembly?.drive ?? ctx.host.drive;
  let t: Record<string, M16> | undefined;
  let r: AssemblySolve | null = null;
  // As reach_pose: a step the solver cannot follow is retried at half the size (down to 1/16) from the last pose that
  // solved, and steps grow back once they go through.
  const full = 1 / steps, least = full / 16;
  let done = 0, dt = full, k = 0;
  while (done < 1 - 1e-12) {
    k++;
    const f = Math.min(1, done + dt);
    const v = Object.fromEntries(Object.keys(want).map((id) => [id, (before[id] ?? want[id]) + (want[id] - (before[id] ?? want[id])) * f]));
    const asm = solverInput(d, { transforms: t });
    try {
      if (drive) r = drive(asm, Object.entries(v).map(([mate, value]) => ({ mate, value })));
      else {
        // A kernel without the multi-mate drive: one mate after another (the others are not held).
        let tt = t;
        for (const [mate, value] of Object.entries(v)) {
          r = ctx.host.assembly!.animate(solverInput(d, { transforms: tt }), mate, value);
          tt = r.transforms;
        }
      }
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e), before, after: before, steps: k };
    }
    if (!r) break;
    if (r.status === "conflicting") {
      if (dt > least * 1.5 && k < steps * 64) {
        dt /= 2;
        continue;
      }
      return { error: `the other mates hold it (${solveWords(r)})`, before, after: before, result: r, steps: k };
    }
    t = r.transforms;
    done = f;
    dt = Math.min(full, dt * 2);
  }
  if (!r) return { error: "nothing to drive", before, after: before, steps };
  // The values the saved pose has: a plain solve from the result, as anyone opening the document gets.
  const placed = { ...d, instances: Object.fromEntries(Object.values(d.instances).map((i) => [i.id, r!.transforms[i.id] ? { ...i, transform: r!.transforms[i.id] } : i])) };
  const check = ctx.solve(placed);
  const after = "error" in check ? jointValues(d, r) : jointValues(d, check);
  return { result: r, before, after, steps };
}

/** "J2: 35° (was 0°)". */
function valueRows(d: AssemblyData, o: DriveOutcome, targets: Record<string, number>) {
  return jointMates(d).map((m) => {
    const was = o.before[m.id] ?? 0, now = o.after[m.id] ?? 0;
    const row: Record<string, unknown> = { joint: m.name, value: r6(now) };
    if (m.id in targets) row.target = targets[m.id];
    if (Math.abs(now - was) > 1e-9) row.was = r6(was);
    return row;
  });
}

// ------------------------------------------------------------------ helpers

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });
const str = (description: string): JsonSchema => ({ type: "string", minLength: 1, description });
const TAB: JsonSchema = str("Assembly tab: its id or name (default the only one)");
const NAMES = (what: string): JsonSchema => ({ type: "array", items: { type: "string" }, minItems: 1, description: `${what}: ids or names` });
const entry = (tab: string, collection: string, id: string, value: unknown): Op => ({ op: "set_entry", tab, collection, id, value });
const batch = (ops: Op[]): Op => (ops.length === 1 ? ops[0] : { op: "batch", ops });
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export interface RigidGroup { id: string; name: string; instances: string[]; suppressed?: boolean }
export interface Pose { id: string; name: string; values: Record<string, number>; order?: string }
/** A trajectory as the Assembly tab's Trajectory panel stores it (apps/web tabs/assembly/trajectory.ts). */
export interface AnimationKeyframe { id: string; values: Record<string, number>; pose?: string; hold?: number; at?: number }
export interface Animation { id: string; name: string; keyframes: AnimationKeyframe[]; speed: number; linear_speed?: number; order?: string; timing?: "sampled" }
export const animationsOf = (t: Tab): Animation[] =>
  Object.values(("collections" in t.kind ? t.kind.collections?.trajectories ?? {} : {}) as Record<string, Animation>).sort((a, b) => ((a.order ?? a.id) < (b.order ?? b.id) ? -1 : 1));
/**
 * How long it plays, as the panel lays it out: each move eases (a cubic peaks at 1.5× its mean speed), so it lasts
 * 1.5·|Δq|/v for its slowest joint; holds add on. A recorded (sampled) one ends at its last keyframe's time.
 */
export function animationSeconds(a: Animation, d: AssemblyData): number {
  if (a.timing === "sampled") return a.keyframes.at(-1)?.at ?? 0;
  let t = 0;
  a.keyframes.forEach((k, i) => {
    t += k.hold ?? 0;
    const prev = a.keyframes[i - 1];
    if (!prev) return;
    let move = 0;
    for (const [id, v] of Object.entries(k.values)) {
      const m = d.mates[id];
      const rot = !m || (PRIMARY[m.kind] ?? "rz").startsWith("r");
      move = Math.max(move, (1.5 * Math.abs(v - (prev.values[id] ?? v))) / (rot ? a.speed : a.linear_speed ?? 50));
    }
    t += move;
  });
  return t;
}
/** The persisted interference ignore list (R6-B's clashPairs.ts `IGNORES`): one entry per pair, keyed a|b. */
export const IGNORES = "interference_ignores";
export const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

const groupsOf = (d: AssemblyData): RigidGroup[] => Object.values(d.groups as Record<string, RigidGroup>);
const posesOf = (_d: AssemblyData, t: Tab): Pose[] => {
  const c = ("collections" in t.kind ? t.kind.collections?.poses ?? {} : {}) as Record<string, Pose>;
  return Object.values(c).sort((a, b) => ((a.order ?? a.id) < (b.order ?? b.id) ? -1 : (a.order ?? a.id) > (b.order ?? b.id) ? 1 : 0));
};
const ignoresOf = (t: Tab): Record<string, { a: string; b: string; note?: string }> => ("collections" in t.kind ? (t.kind.collections?.[IGNORES] ?? {}) : {}) as Record<string, { a: string; b: string; note?: string }>;
const displayName = (name: string) => name.replace(/ <(\d+)>$/, " ($1)");

/** The link (rigid group) each instance is in. */
export function linkOfMap(d: AssemblyData): Map<string, string> {
  const m = new Map<string, string>();
  for (const g of groupsOf(d)) if (!g.suppressed) for (const id of g.instances) if (!m.has(id)) m.set(id, g.id);
  return m;
}

/** Hardware as the Assembly tab reads it (by name, or flagged in a BOM), plus library fasteners. */
export function isHardwareInstance(doc: import("./types").Document, i: Instance): boolean {
  const props: Record<string, unknown> = {};
  for (const t of Object.values(doc.tabs)) {
    if (t.kind.type !== "bom") continue;
    Object.assign(props, ((t.kind.collections?.properties ?? {}) as Record<string, Record<string, unknown>>)[`${i.source.tab}:${i.source.part}`] ?? {});
  }
  if (isHardware(Object.keys(props).length ? props : undefined, displayName(i.name))) return true;
  const fam = libraryMeta(doc, i.source.tab)?.family ?? "";
  return /^(iso|din)\d|nut|washer|insert|screw/i.test(fam);
}

/** Members far from every other member of their group: a rigid group freezes their offset, which is rarely meant. */
async function apartMembers(ctx: AsmToolContext, d: AssemblyData, ids: string[], gap = 1): Promise<string[]> {
  const boxes = new Map<string, Box>();
  for (const id of ids) {
    const i = d.instances[id];
    const { body } = await ctx.partBody(i);
    if (body?.bbox) boxes.set(id, boxMoved(body.bbox, i.transform));
  }
  const grow = (b: Box): Box => ({ min: b.min.map((v) => v - gap) as Vec3, max: b.max.map((v) => v + gap) as Vec3 });
  return ids.filter((id) => {
    const b = boxes.get(id);
    if (!b || boxes.size < 2) return false;
    return ![...boxes.entries()].some(([o, ob]) => o !== id && boxesOverlap(grow(b), ob, 0));
  });
}

// ------------------------------------------------------------------ tools

export function assemblyExtraTools(ctx: AsmToolContext): ToolDef[] {
  const { host } = ctx;
  const ro = () => host.readOnlyReason?.() ?? null;

  /** Drives and saves: the instances the joints moved, as one change. */
  async function driveAndSave(tab: Tab, d: AssemblyData, targets: Record<string, number>, label: string, extra: Record<string, unknown> = {}): Promise<ToolResult> {
    const o = driveJoints(ctx, d, targets);
    if (o.error) {
      const names = Object.keys(targets).map((id) => d.mates[id]?.name ?? id).join(", ");
      return { ok: false, error: o.error.startsWith(d.mates[Object.keys(targets)[0]]?.name ?? "\u0000") ? o.error : `${names} cannot be set: ${o.error}` };
    }
    const moved = ctx.movedOps(tab.id, d, o.result!);
    const worst = Math.max(0, ...Object.entries(targets).map(([id, v]) => Math.abs((o.after[id] ?? v) - v)));
    const drift = Math.max(0, ...Object.keys(o.before).filter((id) => !(id in targets)).map((id) => Math.abs((o.after[id] ?? 0) - (o.before[id] ?? 0))));
    const res = {
      joints: valueRows(d, o, targets),
      worst_error: r6(worst),
      held_drift: r6(drift),
      steps: o.steps,
      ...extra,
    };
    if (!moved.ops.length) return { ok: true, summary: `${label}: already there`, moved: [], ...res };
    return ctx.commit(batch(moved.ops), label, { moved: moved.names, ...res });
  }

  /** Joint name → mate id, with a message for a name that is no joint. */
  function jointTargets(d: AssemblyData, given: Record<string, unknown>): { targets?: Record<string, number>; error?: string } {
    const out: Record<string, number> = {};
    const joints = jointMates(d);
    for (const [k, v] of Object.entries(given)) {
      const { item, error } = ctx.byIdOrName(Object.fromEntries(joints.map((m) => [m.id, m])), k, "joint");
      if (!item) return { error: `joints.${k}: ${error}` };
      if (typeof v !== "number" || !Number.isFinite(v)) return { error: `joints.${k}: a number (degrees or mm); got ${show(v)}` };
      out[item.id] = v;
    }
    return { targets: out };
  }

  const tools: ToolDef[] = [
    // ---------------------------------------------------------- joints and poses
    {
      name: "set_joints",
      description:
        "Set several joints at once, exactly, like the Joints panel: { joints: { J1: 30, J2: -45 } } (degrees for rotations, mm for slides). Every joint you do not name is held where it is (a gear or belt partner follows its relation); big moves go in steps so they converge. Refused outside a joint's limits. Saved as one change; the result lists every joint's value.",
      parameters: obj({ tab: TAB, joints: { type: "object", additionalProperties: { type: "number" }, description: "Joint (mate) name or id → value" } }, ["joints"]),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await ctx.liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const { targets, error: e2 } = jointTargets(d, (args.joints ?? {}) as Record<string, unknown>);
        if (!targets) return { ok: false, error: e2! };
        if (!Object.keys(targets).length) return { ok: false, error: "joints: name at least one joint, e.g. { \"J1\": 30 }" };
        return driveAndSave(tab, d, targets, `Set ${Object.keys(targets).map((id) => `${d.mates[id].name} ${r6(targets[id])}${unitOf(d.mates[id])}`).join(", ")}`);
      },
    },
    {
      name: "save_pose",
      description: "Save the joints' current values as a named pose (the Joints panel's Save pose), or give values to save without moving. A pose of that name is updated.",
      parameters: obj({ tab: TAB, name: str('Pose name, e.g. "Home", "Reach"'), joints: { type: "object", additionalProperties: { type: "number" }, description: "Values to save instead of the current ones (joints not named take their current value)" } }, ["name"]),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await ctx.liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        if (!jointMates(d).length) return { ok: false, error: "This assembly has no joints (revolute, slider, cylindrical or pin-slot mates) to save." };
        const r = ctx.solve(d);
        if ("error" in r) return { ok: false, error: r.error };
        const { targets, error: e2 } = jointTargets(d, (args.joints ?? {}) as Record<string, unknown>);
        if (!targets) return { ok: false, error: e2! };
        const values = { ...jointValues(d, r), ...targets };
        const name = String(args.name).trim();
        const poses = posesOf(d, tab);
        const old = poses.find((p) => p.name.toLowerCase() === name.toLowerCase());
        const id = old?.id ?? host.newId("p");
        const order = old?.order ?? host.orderKeyBetween(poses.length ? poses[poses.length - 1].order ?? null : null, null);
        const pose: Pose = { id, name: old?.name ?? name, values: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, r6(v)])), order };
        return ctx.commit(entry(tab.id, "poses", id, pose), `${old ? "Updated" : "Saved"} pose ${pose.name}`, {
          pose: { name: pose.name, joints: Object.fromEntries(Object.entries(pose.values).map(([k, v]) => [d.mates[k]?.name ?? k, v])) },
        });
      },
    },
    {
      name: "go_to_pose",
      description: "Move the joints to a saved pose (the Joints panel's Go to), exactly; joints the pose does not name are held. Saved as one change.",
      parameters: obj({ tab: TAB, pose: str("Pose name or id") }, ["pose"]),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await ctx.liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const poses = Object.fromEntries(posesOf(d, tab).map((p) => [p.id, p]));
        const { item: pose, error: e2 } = ctx.byIdOrName(poses, args.pose, "pose");
        if (!pose) return { ok: false, error: e2! };
        const live = new Set(jointMates(d).map((m) => m.id));
        const targets = Object.fromEntries(Object.entries(pose.values).filter(([id]) => live.has(id)));
        const missing = Object.keys(pose.values).length - Object.keys(targets).length;
        return driveAndSave(tab, d, targets, `Went to pose ${pose.name}`, missing ? { note: `${plural(missing, "joint", "joints")} the pose names no longer exist.` } : {});
      },
    },
    {
      name: "list_poses",
      description: "The saved poses (name and each joint's value), and every joint's current value and limits. Read-only.",
      parameters: obj({ tab: TAB }),
      async run(args) {
        const { tab, data: d, error } = await ctx.liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const r = ctx.solve(d);
        const now = "error" in r ? {} : jointValues(d, r);
        return {
          ok: true,
          joints: jointMates(d).map((m) => {
            const lim = primaryLimit(m);
            return { name: m.name, kind: m.kind, value: r6(now[m.id] ?? 0), ...(lim ? { min: lim.min, max: lim.max } : {}) };
          }),
          poses: posesOf(d, tab).map((p) => ({ name: p.name, id: p.id, joints: Object.fromEntries(Object.entries(p.values).map(([k, v]) => [d.mates[k]?.name ?? k, v])) })),
        };
      },
    },
    {
      name: "delete_pose",
      description: "Delete a saved pose. Destructive: only when the user asked for it or agreed.",
      parameters: obj({ tab: TAB, pose: str("Pose name or id"), confirmed: { type: "boolean", description: "Set true only after the user agreed to this deletion" } }, ["pose"]),
      mutates: true,
      destructive: true,
      async run(args) {
        const { tab, data: d, error } = ctx.asmTab(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const { item: pose, error: e2 } = ctx.byIdOrName(Object.fromEntries(posesOf(d, tab).map((p) => [p.id, p])), args.pose, "pose");
        if (!pose) return { ok: false, error: e2! };
        return ctx.commit(entry(tab.id, "poses", pose.id, null), `Deleted pose ${pose.name}`);
      },
    },

    // ---------------------------------------------------------- animations (the Trajectory panel's trajectories)
    {
      name: "create_animation",
      description:
        "Make an animation (the Trajectory panel's trajectory): the joints move from step to step, easing in and out, no joint faster than the speed limit. Each step is a saved pose (by name) and/or joint values ({ J1: 30 }); joints a step does not name keep the previous step's value, and the first step starts from where the joints are now. hold_s pauses at a step. An animation of that name is replaced. Play it with play_animation where that tool exists. Saved as one change.",
      parameters: obj({
        tab: TAB,
        name: str('Animation name, e.g. "Wave", "Pick and place"'),
        steps: {
          type: "array",
          minItems: 2,
          maxItems: 200,
          description: "The keyframes in order",
          items: obj({ pose: str("A saved pose's name or id"), joints: { type: "object", additionalProperties: { type: "number" }, description: "Joint (mate) name or id → value (degrees or mm), on top of the pose" }, hold_s: { type: "number", minimum: 0, maximum: 60, description: "Seconds to stay at this step" } }),
        },
        speed_deg_s: { type: "number", exclusiveMinimum: 0, maximum: 3600, description: "Rotation speed limit (default 60°/s)" },
        linear_speed_mm_s: { type: "number", exclusiveMinimum: 0, maximum: 10000, description: "Slide speed limit (default 50 mm/s)" },
      }, ["name", "steps"]),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await ctx.liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const joints = jointMates(d);
        if (!joints.length) return { ok: false, error: "This assembly has no joints (revolute, slider, cylindrical or pin-slot mates) to animate. Add one with add_mate first." };
        const r = ctx.solve(d);
        if ("error" in r) return { ok: false, error: r.error };
        const poses = Object.fromEntries(posesOf(d, tab).map((p) => [p.id, p]));
        let values = jointValues(d, r);
        const keyframes: AnimationKeyframe[] = [];
        const steps = args.steps as { pose?: string; joints?: Record<string, unknown>; hold_s?: number }[];
        for (const [i, st] of steps.entries()) {
          if (st.pose == null && st.joints == null) return { ok: false, error: `steps[${i}]: give a pose, joints, or both` };
          let pose: Pose | undefined;
          if (st.pose != null) {
            const found = ctx.byIdOrName(poses, st.pose, "pose");
            if (!found.item) return { ok: false, error: `steps[${i}].pose: ${found.error}` };
            pose = found.item;
          }
          const { targets, error: e2 } = jointTargets(d, st.joints ?? {});
          if (!targets) return { ok: false, error: `steps[${i}]: ${e2}` };
          const next = { ...values, ...(pose ? Object.fromEntries(Object.entries(pose.values).filter(([id]) => id in values)) : {}), ...targets };
          for (const m of joints) {
            const lim = primaryLimit(m), v = next[m.id];
            if (lim && ((lim.min != null && v < lim.min - 1e-9) || (lim.max != null && v > lim.max + 1e-9))) {
              return { ok: false, error: `steps[${i}]: ${m.name} is limited to ${lim.min ?? "−∞"}…${lim.max ?? "∞"}${unitOf(m)}; the step asks for ${r6(v)}${unitOf(m)}` };
            }
          }
          values = next;
          keyframes.push({ id: host.newId("k"), values: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, r6(v)])), ...(pose ? { pose: pose.id } : {}), ...(st.hold_s ? { hold: st.hold_s } : {}) });
        }
        const name = String(args.name).trim();
        const all = animationsOf(tab);
        const old = all.find((a) => a.name.toLowerCase() === name.toLowerCase());
        const anim: Animation = {
          id: old?.id ?? host.newId("t"),
          name: old?.name ?? name,
          keyframes,
          speed: typeof args.speed_deg_s === "number" ? args.speed_deg_s : old?.speed ?? 60,
          linear_speed: typeof args.linear_speed_mm_s === "number" ? args.linear_speed_mm_s : old?.linear_speed ?? 50,
          order: old?.order ?? host.orderKeyBetween(all.length ? all[all.length - 1].order ?? null : null, null),
        };
        return ctx.commit(entry(tab.id, "trajectories", anim.id, anim), `${old ? "Updated" : "Made"} animation ${anim.name}`, {
          animation: { name: anim.name, steps: keyframes.length, duration_s: r6(animationSeconds(anim, d)) },
        });
      },
    },
    {
      name: "list_animations",
      description: "The animations (trajectories) of the assembly: name, steps and how long each plays. Read-only.",
      parameters: obj({ tab: TAB }),
      async run(args) {
        const { tab, data: d, error } = ctx.asmTab(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const poses = Object.fromEntries(posesOf(d, tab).map((p) => [p.id, p.name]));
        return {
          ok: true,
          animations: animationsOf(tab).map((a) => ({
            name: a.name,
            id: a.id,
            steps: a.keyframes.map((k) => (k.pose && poses[k.pose] ? poses[k.pose] : Object.fromEntries(Object.entries(k.values).map(([id, v]) => [d.mates[id]?.name ?? id, v])))),
            duration_s: r6(animationSeconds(a, d)),
          })),
        };
      },
    },
    {
      name: "delete_animation",
      description: "Delete an animation (trajectory). Destructive: only when the user asked for it or agreed.",
      parameters: obj({ tab: TAB, animation: str("Animation name or id"), confirmed: { type: "boolean", description: "Set true only after the user agreed to this deletion" } }, ["animation"]),
      mutates: true,
      destructive: true,
      async run(args) {
        const { tab, data: d, error } = ctx.asmTab(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const { item, error: e2 } = ctx.byIdOrName(Object.fromEntries(animationsOf(tab).map((a) => [a.id, a])), args.animation, "animation");
        if (!item) return { ok: false, error: e2! };
        return ctx.commit(entry(tab.id, "trajectories", item.id, null), `Deleted animation ${item.name}`);
      },
    },

    // ---------------------------------------------------------- rigid groups (links) and fixing
    {
      name: "create_rigid_group",
      description:
        "Lock instances into one rigid link group: they keep their current relative poses and move as one body. Its parts leave any other group (a group left with one part dissolves). The result lists each member's position and warns about a member that touches no other member, since the group then freezes that gap.",
      parameters: obj({ tab: TAB, instances: NAMES("The instances (at least 2)"), name: str("Group name; default the biggest part's name") }, ["instances"]),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await ctx.liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const ids: string[] = [];
        for (const k of args.instances as string[]) {
          const { item, error: e2 } = ctx.byIdOrName(d.instances, k, "instance");
          if (!item) return { ok: false, error: e2! };
          if (!ids.includes(item.id)) ids.push(item.id);
        }
        if (ids.length < 2) return { ok: false, error: "instances: a rigid group needs at least two instances." };
        const groups = groupsOf(d);
        const set = new Set(ids);
        const ops: Op[] = [];
        const changed: string[] = [];
        for (const g of groups.filter((x) => x.instances.some((m) => set.has(m)))) {
          const rest = g.instances.filter((m) => !set.has(m));
          ops.push(entry(tab.id, "groups", g.id, rest.length >= 2 ? { ...g, instances: rest } : null));
          changed.push(rest.length >= 2 ? `${g.name} lost ${plural(g.instances.length - rest.length, "part", "parts")}` : `${g.name} dissolved`);
        }
        let name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : "";
        if (!name) {
          let best = ids[0], vol = -1;
          for (const id of ids) {
            const { body } = await ctx.partBody(d.instances[id]);
            const v = body?.volume ?? 0;
            if (v > vol) (vol = v), (best = id);
          }
          name = displayName(d.instances[best].name).replace(/ \(\d+\)$/, "");
        }
        if (groups.some((g) => g.name === name && !g.instances.every((m) => set.has(m)))) return { ok: false, error: `There is already a group named ${show(name)}; pick another name or edit it with edit_rigid_group.` };
        const id = host.newId("g");
        ops.push(entry(tab.id, "groups", id, { id, name, instances: ids, suppressed: false } satisfies RigidGroup));
        const apart = await apartMembers(ctx, d, ids);
        return ctx.commit(batch(ops), `Made ${name} rigid · ${plural(ids.length, "part", "parts")}`, {
          group: { id, name, members: ids.map((m) => ({ name: d.instances[m].name, position_mm: [d.instances[m].transform[3], d.instances[m].transform[7], d.instances[m].transform[11]].map(r6) })) },
          ...(changed.length ? { other_groups: changed } : {}),
          ...(apart.length ? { warning: `${apart.map((m) => d.instances[m].name).join(", ")} ${apart.length === 1 ? "touches" : "touch"} no other member: the group keeps ${apart.length === 1 ? "it" : "them"} at that distance. If that is not meant, place ${apart.length === 1 ? "it" : "them"} first (set_instance) and edit the group.` } : {}),
        });
      },
    },
    {
      name: "edit_rigid_group",
      description: "Change a rigid group: rename it, add or remove instances (an added one leaves its old group), or suppress it (its parts then move on their own).",
      parameters: obj({ tab: TAB, group: str("Group name or id"), name: str("New name"), add: NAMES("Instances to add"), remove: NAMES("Instances to take out"), suppressed: { type: "boolean" } }, ["group"]),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await ctx.liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const groups = Object.fromEntries(groupsOf(d).map((g) => [g.id, g]));
        const { item: g, error: e2 } = ctx.byIdOrName(groups, args.group, "group");
        if (!g) return { ok: false, error: e2! };
        const next: RigidGroup = { ...g, instances: [...g.instances] };
        const ops: Op[] = [];
        const what: string[] = [];
        if (typeof args.name === "string" && args.name.trim()) { next.name = args.name.trim(); what.push(`renamed ${next.name}`); }
        for (const k of (args.add ?? []) as string[]) {
          const { item, error: e3 } = ctx.byIdOrName(d.instances, k, "instance");
          if (!item) return { ok: false, error: `add: ${e3}` };
          if (next.instances.includes(item.id)) continue;
          next.instances.push(item.id);
          for (const o of Object.values(groups)) {
            if (o.id === g.id || !o.instances.includes(item.id)) continue;
            const rest = o.instances.filter((m) => m !== item.id);
            ops.push(entry(tab.id, "groups", o.id, rest.length >= 2 ? { ...o, instances: rest } : null));
          }
          what.push(`added ${item.name}`);
        }
        for (const k of (args.remove ?? []) as string[]) {
          const { item, error: e3 } = ctx.byIdOrName(d.instances, k, "instance");
          if (!item) return { ok: false, error: `remove: ${e3}` };
          if (!next.instances.includes(item.id)) return { ok: false, error: `remove: ${item.name} is not in ${g.name}` };
          next.instances = next.instances.filter((m) => m !== item.id);
          what.push(`removed ${item.name}`);
        }
        if (typeof args.suppressed === "boolean" && args.suppressed !== !!g.suppressed) { next.suppressed = args.suppressed; what.push(args.suppressed ? "suppressed" : "unsuppressed"); }
        if (!what.length) return { ok: false, error: "Nothing to change." };
        ops.push(entry(tab.id, "groups", g.id, next.instances.length >= 2 ? next : null));
        const apart = await apartMembers(ctx, d, next.instances);
        return ctx.commit(batch(ops), `${g.name}: ${what.join(", ")}`, {
          group: { name: next.name, members: next.instances.map((m) => d.instances[m]?.name ?? m), ...(next.instances.length < 2 ? { dissolved: true } : {}) },
          ...(apart.length ? { warning: `${apart.map((m) => d.instances[m].name).join(", ")} touch no other member of ${next.name}.` } : {}),
        });
      },
    },
    {
      name: "dissolve_rigid_group",
      description: "Dissolve rigid groups: their parts move on their own again (nothing else changes).",
      parameters: obj({ tab: TAB, groups: NAMES("Groups") }, ["groups"]),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = ctx.asmTab(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const all = Object.fromEntries(groupsOf(d).map((g) => [g.id, g]));
        const list: RigidGroup[] = [];
        for (const k of args.groups as string[]) {
          const { item, error: e2 } = ctx.byIdOrName(all, k, "group");
          if (!item) return { ok: false, error: e2! };
          list.push(item);
        }
        return ctx.commit(batch(list.map((g) => entry(tab.id, "groups", g.id, null))), list.length === 1 ? `Dissolved ${list[0].name}` : `Dissolved ${list.length} groups`);
      },
    },
    {
      name: "group_into_links",
      description:
        "Propose rigid groups (robot links) from what touches, as the Assembly tab's \"Group into links\" does: fasteners join the parts they hold, hardware joins its link, existing groups stay whole, and once joints exist a joint's two sides never share a link. Without apply it only returns the proposal for review (links, members, loose parts); apply: true makes them (or only the links named in `only`).",
      parameters: obj({ tab: TAB, apply: { type: "boolean", description: "Make the proposed groups (default false: review only)" }, only: { type: "array", items: { type: "string" }, description: "With apply: only these proposed links, by name" } }),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await ctx.liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        if (!host.proposeLinks || !host.contacts) return { ok: false, error: "Grouping into links needs the contact check, which is not available here." };
        const live = Object.values(d.instances).filter((i) => !i.suppressed);
        const meshes: ContactMesh[] = [];
        const boxes = new Map<string, Box>();
        const parts: Parameters<LinkProposer>[0]["parts"] = [];
        for (const i of live) {
          const { body } = await ctx.partBody(i);
          if (!body?.mesh || !body.bbox) continue;
          meshes.push({ id: i.id, positions: body.mesh.positions, indices: body.mesh.indices, transform: i.transform });
          boxes.set(i.id, boxMoved(body.bbox, i.transform));
          const s = body.bbox;
          parts.push({ id: i.id, name: displayName(i.name), hardware: isHardwareInstance(host.doc(), i), volume: body.volume ?? (s.max[0] - s.min[0]) * (s.max[1] - s.min[1]) * (s.max[2] - s.min[2]), fixed: i.fixed });
        }
        const CONTACT_MM = 0.2;
        const pairs: [string, string][] = [];
        const grow = (b: Box): Box => ({ min: b.min.map((v) => v - CONTACT_MM) as Vec3, max: b.max.map((v) => v + CONTACT_MM) as Vec3 });
        for (let x = 0; x < meshes.length; x++) for (let y = x + 1; y < meshes.length; y++) {
          if (boxesOverlap(grow(boxes.get(meshes[x].id)!), boxes.get(meshes[y].id)!, 0)) pairs.push([meshes[x].id, meshes[y].id]);
        }
        const contacts = await host.contacts(meshes, pairs, CONTACT_MM);
        const joints = jointMates(d).flatMap((m) => {
          const a = d.connectors[m.a]?.instance, b = d.connectors[m.b]?.instance;
          return a && b ? [[a, b] as [string, string]] : [];
        });
        const groups = groupsOf(d).filter((g) => !g.suppressed);
        const proposal = await host.proposeLinks({ parts, contacts, joints, groups, byContact: joints.length > 0 });
        const review = {
          links: proposal.links.map((l) => ({ name: l.name, parts: l.instances.length, hardware: l.hardware, ...(l.fixed ? { fixed: true } : {}), ...(l.keep ? { keeps_group: groups.find((g) => g.id === l.keep)?.name } : {}), members: l.instances.map((id) => d.instances[id]?.name ?? id) })),
          loose: proposal.loose.map((id) => d.instances[id]?.name ?? id),
          ...(proposal.blocked ? { kept_apart_by_joints: proposal.blocked } : {}),
          contacts_checked: pairs.length,
        };
        if (!args.apply) return { ok: true, summary: `${plural(proposal.links.length, "link", "links")} proposed (nothing changed yet; call again with apply: true)`, ...review };
        if (ro()) return { ok: false, error: ro()! };
        const only = Array.isArray(args.only) ? new Set((args.only as string[]).map((s) => s.toLowerCase())) : null;
        const chosen = proposal.links.filter((l) => !only || only.has(l.name.toLowerCase()));
        if (!chosen.length) return { ok: false, error: `only: none of ${show(args.only)} is a proposed link; proposed: ${proposal.links.map((l) => l.name).join(", ")}` };
        const taken = new Set(chosen.flatMap((l) => l.instances));
        const replaced = groups.filter((g) => !chosen.some((l) => l.keep === g.id) && g.instances.some((id) => taken.has(id)));
        const made = chosen.map((l) => ({ id: l.keep ?? host.newId("g"), name: l.name, instances: l.instances, suppressed: false }));
        return ctx.commit(batch([...replaced.map((g) => entry(tab.id, "groups", g.id, null)), ...made.map((g) => entry(tab.id, "groups", g.id, g))]), `Made ${plural(made.length, "link", "links")} · ${plural(taken.size, "part", "parts")}`, review);
      },
    },
    {
      name: "fix_instances",
      description: "Fix instances in place (the solver moves the others to meet them), or unfix them.",
      parameters: obj({ tab: TAB, instances: NAMES("Instances"), fixed: { type: "boolean", description: "true fixes, false unfixes (default true)" } }, ["instances"]),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await ctx.liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const fixed = args.fixed !== false;
        const list: Instance[] = [];
        for (const k of args.instances as string[]) {
          const { item, error: e2 } = ctx.byIdOrName(d.instances, k, "instance");
          if (!item) return { ok: false, error: e2! };
          if (item.fixed !== fixed) list.push(item);
        }
        if (!list.length) return { ok: true, summary: `Already ${fixed ? "fixed" : "free"}` };
        const d2 = { ...d, instances: { ...d.instances, ...Object.fromEntries(list.map((i) => [i.id, { ...i, fixed }])) } };
        const r = ctx.solve(d2);
        if (!("error" in r) && r.status === "conflicting") return { ok: false, error: `Not changed: the mates can no longer all be met (${solveWords(r)}).` };
        const ops: Op[] = list.map((i) => entry(tab.id, "instances", i.id, { ...i, fixed }));
        if (!("error" in r)) for (const op of ctx.movedOps(tab.id, d2, r).ops) if (!list.some((i) => i.id === (op as { id: string }).id)) ops.push(op);
        return ctx.commit(batch(ops), `${fixed ? "Fixed" : "Unfixed"} ${list.map((i) => i.name).join(", ")}`, !("error" in r) ? { solve: solveWords(r) } : {});
      },
    },

    // ---------------------------------------------------------- interference ignore list
    {
      name: "ignore_interference",
      description: "Set pairs of instances aside as expected overlaps (a press fit, a screw in a tapped hole): check_interference skips them for everyone. Saved in the document, the same list the Assembly tab's Interference panel keeps.",
      parameters: obj({ tab: TAB, pairs: { type: "array", minItems: 1, items: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 2 }, description: "[[a, b], …]: instance ids or names" }, note: str("Why, shown with the pair") }, ["pairs"]),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = ctx.asmTab(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const have = ignoresOf(tab);
        const ops: Op[] = [];
        for (const [x, y] of args.pairs as [string, string][]) {
          const a = ctx.byIdOrName(d.instances, x, "instance"), b = ctx.byIdOrName(d.instances, y, "instance");
          if (!a.item) return { ok: false, error: a.error! };
          if (!b.item) return { ok: false, error: b.error! };
          const k = pairKey(a.item.id, b.item.id);
          if (have[k]) continue;
          ops.push(entry(tab.id, IGNORES, k, { a: a.item.id, b: b.item.id, ...(typeof args.note === "string" ? { note: args.note } : {}) }));
        }
        if (!ops.length) return { ok: true, summary: "Already set aside" };
        return ctx.commit(batch(ops), `Set ${plural(ops.length, "pair", "pairs")} aside`, { ignored_total: Object.keys(have).length + ops.length });
      },
    },
    {
      name: "unignore_interference",
      description: "Bring set-aside pairs back into check_interference: the pairs named, or all of them.",
      parameters: obj({ tab: TAB, pairs: { type: "array", items: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 2 }, description: "[[a, b], …]" }, all: { type: "boolean" } }),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = ctx.asmTab(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const have = ignoresOf(tab);
        let keys: string[] = [];
        if (args.all === true) keys = Object.keys(have);
        else for (const [x, y] of (args.pairs ?? []) as [string, string][]) {
          const a = ctx.byIdOrName(d.instances, x, "instance"), b = ctx.byIdOrName(d.instances, y, "instance");
          if (!a.item || !b.item) return { ok: false, error: (a.error ?? b.error)! };
          if (have[pairKey(a.item.id, b.item.id)]) keys.push(pairKey(a.item.id, b.item.id));
        }
        if (!keys.length) return { ok: true, summary: "Nothing was set aside" };
        return ctx.commit(batch(keys.map((k) => entry(tab.id, IGNORES, k, null))), `Brought back ${plural(keys.length, "ignored pair", "ignored pairs")}`);
      },
    },

    // ---------------------------------------------------------- connectors on geometry
    {
      name: "check_connectors",
      description:
        "Compare every connector that is attached to a face or edge with its part's geometry as rebuilt now: ok, stale (the geometry moved or turned it; the next assembly tool or repair_connectors follows it), lost (its face or edge is gone), or an incomplete recipe from an older MCP mate (repair_connectors completes it). Read-only: nothing is followed or saved.",
      parameters: obj({ tab: TAB }),
      async run(args) {
        const { tab, data: d, error } = ctx.asmTab(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const bodies = new Map<string, BodyView | null>();
        let attached = 0;
        for (const c of Object.values(d.connectors)) {
          if (!attachOf(c)) continue;
          attached++;
          if (bodies.has(c.instance)) continue;
          const i = d.instances[c.instance];
          bodies.set(c.instance, i ? (await ctx.partBody(i)).body ?? null : null);
        }
        const changes = followConnectors(d.connectors, (id) => (bodies.has(id) ? bodies.get(id) : undefined));
        const label = (c: Connector) => {
          const m = Object.values(d.mates).find((x) => x.a === c.id || x.b === c.id);
          return `${m ? `${m.name} ${m.a === c.id ? "A" : "B"}` : c.id} (${d.instances[c.instance]?.name ?? c.instance})`;
        };
        const stale = changes.filter((x) => x.kind === "moved").map((x) => ({ connector: label(x.connector as Connector), moved_mm: x.moved_mm, ...(x.repaired ? { recipe: "incomplete" } : {}) }));
        const recipe = changes.filter((x) => x.kind === "repaired").map((x) => label(x.connector as Connector));
        const lost = changes.filter((x) => x.kind === "lost").map((x) => label(x.connector as Connector));
        const bad = stale.length + recipe.length + lost.length;
        return {
          ok: true,
          summary: bad ? `${plural(bad, "connector needs", "connectors need")} attention of ${attached} attached` : `All ${attached} attached connectors match their geometry`,
          attached, stale, incomplete_recipe: recipe, lost,
        };
      },
    },
    {
      name: "repair_connectors",
      description:
        "Follow every attached connector onto its part's current geometry and complete recipes an older MCP add_mate left incomplete (a face-to-face flip or a copied X it did not record), keeping each connector's orientation, then solve and save. Documents built before this fix open in the app without links flipping or joints jumping half a turn once this has run.",
      parameters: obj({ tab: TAB }),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await ctx.liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        return { ok: true, summary: "Connectors match their geometry" };
      },
    },

    // ---------------------------------------------------------- smart fasteners
    {
      name: "suggest_fasteners",
      description:
        "Auto-fasteners, step 1 (the Assembly tab's \"Insert fasteners in holes\"): every hole group of the instances (Hole features and plain metric bores) with the screw that fits the stack it passes through (size, length rounded to a standard one, a nut where the stack is open, or the tapped hole that takes the thread), and how many are already filled. Read-only.",
      parameters: obj({ tab: TAB, instances: NAMES("Only these instances' holes (default all)"), standard: { type: "string", enum: ["iso4762", "iso7380"], description: "Socket head (ISO 4762, default) or button head (ISO 7380)" } }),
      async run(args) {
        const { tab, data: d, error } = await ctx.liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const s = await holeSurvey(d, args);
        if ("error" in s) return { ok: false, error: s.error };
        const subNote = s.subs.length ? { sub_assemblies: s.subs, note: `Holes in sub-assemblies (${s.subs.join(", ")}) are not listed: fasten them in their own assembly tab.` } : {};
        return { ok: true, summary: `${plural(s.groups.length, "hole group", "hole groups")}`, holes: s.groups.map((g) => g.row), ...subNote };
      },
    },
    {
      name: "insert_fasteners",
      description:
        "Auto-fasteners, step 2: fill hole groups (from suggest_fasteners, by its `hole` key, or every unfilled one of an instance) with library screws (and nuts where the stack is open), each held to its part by a fastened mate on the hole's axis, and added to that part's rigid group so it moves with its link and the robot export keeps it inside the link. One undoable change.",
      parameters: obj({
        tab: TAB,
        holes: { type: "array", items: { type: "string" }, minItems: 1, description: "Hole group keys from suggest_fasteners" },
        instance: str("Or: every unfilled hole group of this instance"),
        standard: { type: "string", enum: ["iso4762", "iso7380"] },
        length: { type: "number", description: "Screw length, mm (default the suggested one)" },
        nuts: { type: "boolean", description: "Nuts where the stack is open (default true)" },
      }),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await ctx.liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const s = await holeSurvey(d, { ...args, instances: typeof args.instance === "string" ? [args.instance] : undefined });
        if ("error" in s) return { ok: false, error: s.error };
        const keys = Array.isArray(args.holes) ? new Set(args.holes as string[]) : null;
        const chosen = s.groups.filter((g) => (keys ? keys.has(g.key) : true));
        if (keys && chosen.length !== keys.size) {
          const known = new Set(s.groups.map((g) => g.key));
          return { ok: false, error: `holes: no hole group ${[...keys].filter((k) => !known.has(k)).map(show).join(", ")}; suggest_fasteners lists them (${s.groups.slice(0, 12).map((g) => g.key).join(", ")})` };
        }
        if (!keys && typeof args.instance !== "string") return { ok: false, error: "Give holes (keys from suggest_fasteners) or instance." };
        const jobs: Parameters<typeof planFastenerInsert>[2][number][] = [];
        for (const g of chosen) for (const site of g.open) {
          const sug = s.suggest(site);
          if ("error" in sug) continue;
          jobs.push({ site, suggestion: sug, partTransform: d.instances[site.instance].transform });
        }
        if (!jobs.length) return { ok: false, error: "Every chosen hole already has a screw, or none takes one (suggest_fasteners says why)." };
        let plan;
        try {
          plan = planFastenerInsert({ doc: host.doc(), newId: host.newId, between: host.orderKeyBetween }, tab.id, jobs, { ...(typeof args.length === "number" ? { length: args.length } : {}), nuts: args.nuts !== false });
        } catch (e) {
          return { ok: false, error: e instanceof Error ? e.message : String(e) };
        }
        // Screws and nuts join their holed part's link, so the link moves them and a URDF keeps them inside it (R5F-24).
        const linkOf = linkOfMap(d);
        const groups = Object.fromEntries(groupsOf(d).map((g) => [g.id, { ...g, instances: [...g.instances] }]));
        const joined: Record<string, number> = {};
        let nut = 0;
        jobs.forEach((j, k) => {
          const hasNut = args.nuts !== false && j.suggestion.into.kind === "nut" && !!j.suggestion.nutAt;
          const add = [plan!.screws[k], ...(hasNut && plan!.nuts[nut] ? [plan!.nuts[nut]] : [])];
          if (hasNut) nut++;
          const gid = linkOf.get(j.site.instance);
          if (!gid) return;
          for (const id of add) if (!groups[gid].instances.includes(id)) groups[gid].instances.push(id);
          joined[groups[gid].name] = (joined[groups[gid].name] ?? 0) + add.length;
        });
        const groupOps = Object.values(groups).filter((g) => Object.keys(joined).includes(g.name)).map((g) => entry(tab.id, "groups", g.id, g));
        return ctx.commit(batch([...plan.ops, ...groupOps]), `Inserted ${plan.summary}`, {
          screws: plan.screws.length, nuts: plan.nuts.length, ...(Object.keys(joined).length ? { added_to_links: joined } : {}),
        });
      },
    },

    // ---------------------------------------------------------- robot export
    {
      name: "export_urdf",
      description:
        "Export the assembly as a robot (the Assembly tab's Export URDF): links from rigid groups (a part in no group that a joint touches is a link of its own; fastened hardware merges into the link it is fastened to), joints from revolute, slider and cylindrical mates with their limits, fastened mates as fixed joints, masses and inertias from materials, one STL per link; written as a zip (robot.urdf, meshes/, examples/ with Python scripts, and with mjcf: true robot.xml + scene.xml for MuJoCo, meshes over MuJoCo's 200k-face limit split losslessly, an assembly keyframe at the current pose). floating_base: true frees the root (legged or wheeled robots) and stands it on the floor. Returns the links, joints and the validator's findings.",
      parameters: obj({ tab: TAB, path: str("Zip file to write"), name: str("Robot name (default the assembly's)"), mjcf: { type: "boolean", description: "Also write MJCF (MuJoCo)" }, floating_base: { type: "boolean", description: "The root link is free, not welded to the world (legged or wheeled robots)" } }, ["path"]),
      async run(args) {
        const { tab, data: d, error } = await ctx.liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        if (!host.robot) return { ok: false, error: "The robot exporter is not available here." };
        if (!host.writeFile) return { ok: false, error: "Files cannot be written here." };
        const name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : tab.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "robot";
        const built = await robotInput(d, name);
        if ("error" in built) return { ok: false, error: built.error };
        if (args.mjcf === true) built.input.formats = { urdf: true, mjcf: true };
        if (args.floating_base === true) built.input.floatingBase = true;
        const out = await host.robot.build(built.input);
        const problems = (await host.robot.validate?.(out.urdf, out.files.map((f) => f.path))) ?? [];
        const path = host.writeFile(String(args.path), out.zip);
        const jointCount = (out.urdf.match(/<joint\b/g) ?? []).length;
        return {
          ok: true,
          summary: `Wrote ${name}: ${plural(out.links.length, "link", "links")}, ${plural(jointCount, "joint", "joints")}`,
          path,
          links: out.links.map((l) => ({ name: l.name, mass_kg: Math.round(l.massKg * 1e4) / 1e4 })),
          joints: [...out.urdf.matchAll(/<joint name="([^"]+)" type="([^"]+)"/g)].map((m) => ({ name: m[1], type: m[2] })),
          ...(args.mjcf === true ? { mjcf: out.mjcf ? "robot.xml written" : "this build's exporter writes URDF only" } : {}),
          ...(built.merged ? { merged_into_links: built.merged } : {}),
          ...(out.warnings.length ? { warnings: out.warnings } : {}),
          ...(problems.length ? { problems } : {}),
        };
      },
    },
  ];

  // ---------------------------------------------------------------- hole survey (smart fasteners)

  async function holeSurvey(d: AssemblyData, args: Record<string, unknown>) {
    const doc = host.doc();
    const only = new Set<string>();
    for (const k of (args.instances ?? []) as string[]) {
      const { item, error } = ctx.byIdOrName(d.instances, k, "instance");
      if (!item) return { error: error! };
      only.add(item.id);
    }
    const standard = (typeof args.standard === "string" ? args.standard : "iso4762") as ScrewStandard;
    const all: HoleSite[] = [];
    const perInst: { inst: Instance; sites: HoleSite[] }[] = [];
    const featureName = (tab: string, f: string) => {
      const t = doc.tabs[tab];
      return t?.kind.type === "part_studio" ? t.kind.features[f]?.name ?? f : f;
    };
    // A sub-assembly's holes are fastened in its own assembly, where its parts are instances a screw can be mated to.
    // Rebuilding its tab as a Component here failed the whole call with the server's bare 500 (jet-engine run).
    const subs: string[] = [];
    for (const inst of Object.values(d.instances)) {
      if (inst.suppressed) continue;
      if (inst.kind === "assembly") {
        subs.push(inst.name);
        continue;
      }
      const { body } = await ctx.partBody(inst);
      if (!body?.mesh) continue;
      const holes = await ctx.regenHoles(inst.source.tab, inst.source.configuration ?? null);
      const site: SiteBody = { positions: body.mesh.positions, normals: body.mesh.normals, indices: body.mesh.indices, faceInfo: body.faces as unknown as SiteBody["faceInfo"] };
      // R8-A: a hole series segment belongs to its own part.
      const sites = holeSites(inst.id, inst.transform, site, holes as never, (f) => featureName(inst.source.tab, f), false, { bodyId: inst.source.part });
      all.push(...sites);
      perInst.push({ inst, sites });
    }
    const suggest = (s: HoleSite) => suggestFastener(s, all.filter((o) => o.instance !== s.instance), { standard });
    // A hole is filled when a library screw already sits on its seat (the dialog's rule).
    const screws = Object.values(d.instances).filter((i) => /^iso(4762|7380)$/.test(libraryMeta(doc, i.source.tab)?.family ?? ""));
    const filled = (g: FastenerSuggestion | { error: string }) => !("error" in g) && screws.some((i) => Math.hypot(i.transform[3] - g.seat[0], i.transform[7] - g.seat[1], i.transform[11] - g.seat[2]) < 0.05);
    const groups: { key: string; open: HoleSite[]; row: Record<string, unknown> }[] = [];
    for (const { inst, sites } of perInst) {
      if (only.size && !only.has(inst.id)) continue;
      const seen = new Set<HoleSite>();
      for (const s of sites) {
        if (seen.has(s)) continue;
        const sib = siblings(s, sites);
        sib.forEach((x) => seen.add(x));
        const g = suggest(sib[0]);
        const done = sib.filter((x) => filled(suggest(x))).length;
        const key = `${inst.name}:${s.feature ? featureName(inst.source.tab, s.feature) : s.label}${s.feature ? "" : `@${sib[0].entry.map((v) => Math.round(v * 10) / 10).join(",")}`}`;
        const usable = !("error" in g);
        groups.push({
          key,
          open: sib.filter((x) => !filled(suggest(x))),
          row: {
            hole: key, instance: inst.name, label: s.label, count: sib.length, filled: done,
            ...(usable ? { screw: `${standard === "iso4762" ? "ISO 4762" : "ISO 7380"} ${g.size}×${g.length}`, lengths: SCREW_TABLES[standard].find((z) => z.size === g.size)?.lengths, into: g.into.kind, ...(g.into.kind === "nut" ? { nut: true } : {}) } : { cannot: g.error }),
          },
        });
      }
    }
    return { groups, suggest, subs };
  }

  // ---------------------------------------------------------------- robot input (mirrors AssemblyStudio's buildRobot)

  async function robotInput(d: AssemblyData, robotName: string): Promise<{ input: RobotInput; merged: number } | { error: string }> {
    const doc = host.doc();
    const r = ctx.solve(d);
    const values = "error" in r ? {} : Object.fromEntries(r.mates.map((m) => [m.id, m.values?.[0]?.value ?? 0]));
    const props: Record<string, Record<string, unknown>> = {};
    for (const t of Object.values(doc.tabs).filter((x) => x.kind.type === "bom")) Object.assign(props, ((t.kind as { collections: Record<string, Record<string, unknown>> }).collections?.properties ?? {}) as Record<string, Record<string, unknown>>);
    const partOf = async (i: Instance): Promise<RobotInput["links"][number]["parts"]> => {
      const { body } = await ctx.partBody(i);
      if (!body?.mesh || body.kind === "surface") return [];
      const key = `${i.source.tab}:${i.source.part}`;
      const t = doc.tabs[i.source.tab];
      const own = t?.kind.type === "part_studio" ? ((t.kind.collections?.parts?.[i.source.part] ?? {}) as { material?: string; density?: number }) : {};
      const material = own.material || (typeof props[key]?.material === "string" ? (props[key].material as string) : "");
      const density = own.density ?? (material ? MATERIALS[material] ?? null : null);
      return [{ name: displayName(i.name), positions: Float32Array.from(body.mesh.positions), indices: Uint32Array.from(body.mesh.indices), transform: i.transform, density, ...(material ? { material } : {}) }];
    };
    const instances = Object.values(d.instances).filter((i) => !i.suppressed);
    const linkOf = new Map<string, string>();
    const links: RobotInput["links"] = [];
    for (const g of groupsOf(d).filter((x) => !x.suppressed)) {
      const members = instances.filter((i) => g.instances.includes(i.id) && !linkOf.has(i.id));
      members.forEach((i) => linkOf.set(i.id, g.id));
      const parts: RobotInput["links"][number]["parts"] = [];
      for (const i of members) parts.push(...(await partOf(i)));
      links.push({ id: g.id, name: g.name, parts });
    }
    const joints: RobotInput["joints"] = [];
    for (const m of Object.values(d.mates).filter((x) => !x.suppressed && (JOINT_KINDS.has(x.kind) || x.kind === "fastened"))) {
      const ca = d.connectors[m.a], cb = d.connectors[m.b];
      if (!ca || !cb) continue;
      for (const id of [ca.instance, cb.instance]) {
        if (linkOf.has(id)) continue;
        const i = d.instances[id];
        if (!i || i.suppressed) continue;
        linkOf.set(id, `solo:${id}`);
        links.push({ id: `solo:${id}`, name: displayName(i.name), parts: await partOf(i) });
      }
      const la = linkOf.get(ca.instance)!, lb = linkOf.get(cb.instance)!;
      if (!la || !lb || la === lb) continue;
      const ta = d.instances[ca.instance]?.transform ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
      const lim = primaryLimit(m);
      joints.push({
        id: m.id, name: m.name, kind: m.kind === "fastened" ? "fastened" : m.kind === "slider" ? "slider" : m.kind === "cylindrical" ? "cylindrical" : "revolute",
        parent: la, child: lb, frame: mateFrameA(m, ca, ta), limits: lim ? { min: lim.min, max: lim.max } : undefined, value: values[m.id] ?? 0,
      });
    }
    const fixedInst = instances.find((i) => i.fixed && linkOf.has(i.id));
    const root = fixedInst ? linkOf.get(fixedInst.id)! : links[0]?.id;
    if (!root) return { error: "No link to start from: fix the base part first (fix_instances)." };
    const merged = links.filter((l) => l.id.startsWith("solo:")).length;
    // Belts, gears and path drives: the follower joints mimic their driver, as the solver couples them.
    const couplings = "error" in r ? [] : jointCouplings(d, r).filter((c) => joints.some((j) => j.id === c.joint) && joints.some((j) => j.id === c.leader));
    return { input: { robotName, root, links, joints, ...(couplings.length ? { couplings } : {}) }, merged };
  }

  return [...tools, ...pathDriveTools(ctx, { driveJoints: (d, targets) => driveJoints(ctx, d, targets) })];
}

/** Rotate a local `[x, y, z]` unit vector by Euler Rx(rx)*Ry(ry)*Rz(rz) (degrees), matching Rust `Mate::offset_frame`. */
function rotVecEuler(v: Vec3, rxDeg: number, ryDeg: number, rzDeg: number): Vec3 {
  let [x, y, z] = v;
  if (rzDeg) {
    const [s, c] = [Math.sin((rzDeg * Math.PI) / 180), Math.cos((rzDeg * Math.PI) / 180)];
    [x, y] = [c * x - s * y, s * x + c * y];
  }
  if (ryDeg) {
    const [s, c] = [Math.sin((ryDeg * Math.PI) / 180), Math.cos((ryDeg * Math.PI) / 180)];
    [x, z] = [c * x + s * z, -s * x + c * z];
  }
  if (rxDeg) {
    const [s, c] = [Math.sin((rxDeg * Math.PI) / 180), Math.cos((rxDeg * Math.PI) / 180)];
    [y, z] = [c * y - s * z, s * y + c * z];
  }
  return [x, y, z];
}

/** A mate's connector A′ (offset, turned by its rotation/angle, flipped) in the assembly: the joint frame (AssemblyStudio `mateFrameA`). */
export function mateFrameA(m: Pick<Mate, "kind" | "offset" | "angle_offset" | "rotation_offset" | "flip">, c: Pick<Connector, "origin" | "x_axis" | "z_axis">, t: M16): { origin: Vec3; x: Vec3; z: Vec3 } {
  const z0 = c.z_axis, x0 = c.x_axis;
  const y0: Vec3 = [z0[1] * x0[2] - z0[2] * x0[1], z0[2] * x0[0] - z0[0] * x0[2], z0[0] * x0[1] - z0[1] * x0[0]];
  const o: Vec3 = [0, 1, 2].map((k) => c.origin[k] + x0[k] * m.offset[0] + y0[k] * m.offset[1] + z0[k] * m.offset[2]) as Vec3;
  const rx = m.rotation_offset?.[0] ?? 0;
  const ry = m.rotation_offset?.[1] ?? 0;
  const rz = (m.kind === "angle" ? 0 : m.angle_offset ?? 0) + (m.rotation_offset?.[2] ?? 0);
  const xl = rotVecEuler([1, 0, 0], rx, ry, rz);
  const zl = rotVecEuler(m.flip ? [0, 0, -1] : [0, 0, 1], rx, ry, rz);
  const x: Vec3 = [0, 1, 2].map((k) => x0[k] * xl[0] + y0[k] * xl[1] + z0[k] * xl[2]) as Vec3;
  const z: Vec3 = [0, 1, 2].map((k) => x0[k] * zl[0] + y0[k] * zl[1] + z0[k] * zl[2]) as Vec3;
  return { origin: applyM(t, o), x: rotateM(t, x), z: rotateM(t, z) };
}
