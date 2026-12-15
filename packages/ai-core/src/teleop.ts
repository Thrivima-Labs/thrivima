/**
 * Leader → follower teleoperation (R7-J): a leader arm's joints drive a
 * follower arm's, joint by joint, as LeRobot's SO-101 teleoperation does:
 * follower = clamp(gain × leader + offset) within the follower joint's limits
 * (gain negative, or `invert`, when the two turn opposite ways), with the
 * clamp reported. Degrees for revolute joints, mm for sliders.
 *
 * The pairing lives in the leader Assembly's `teleop` collection, so every
 * change is one `set_entry` (exact inverse) and documents without it load as
 * before. Calibration (LeRobot's calibrate step) writes the mapping as one
 * change with its provenance: offsets at a matching pose, two matching poses
 * per joint (gain and offset; a gain near −1 means the joint is mirrored), or
 * the leader's limits onto the follower's.
 *
 * `teleopFollow` is the one mapping function: the Assembly tab's Teleop panel
 * and the agent tools (`teleopTools`) both call it, and both drive the
 * follower with `driveJoints`, the Joints panel's drive.
 */
import { assemblyData, solverInput as solverInputOf, type AssemblyData, type AssemblySolve, type Dof, type M16, type Mate } from "./assembly";
import { driveJoints, jointMates, jointValues, type AsmToolContext, type DriveOutcome } from "./assemblyTools";
import { show, type JsonSchema } from "./schema";
import type { ToolDef } from "./engine";
import type { Document, Op, Tab } from "./types";

/** The leader tab's collection that holds its pairings. */
export const TELEOP = "teleop";

export interface TeleopJointMap {
  /** Mate ids. */
  leader_joint: string;
  follower_joint: string;
  gain: number;
  offset: number;
  invert?: boolean;
}
export type TeleopMethod = "default" | "offset_at_pose" | "two_point" | "ranges" | "manual";
export interface TeleopCalibration {
  method: TeleopMethod;
  /** Leader mate ids the calibration set. */
  joints: string[];
  /** ISO date. */
  date: string;
  /** Who calibrated: "ui", "mcp" or an agent's name. */
  by?: string;
  /** The matching poses it used: leader and follower values by mate id, and their names. */
  poses?: { leader: Record<string, number>; follower: Record<string, number>; leader_pose?: string; follower_pose?: string }[];
  /** Joints a two-point calibration left as they were (they did not move between the poses). */
  skipped?: string[];
}
export interface TeleopPairing {
  id: string;
  name: string;
  /** Assembly tab ids. */
  leader: string;
  follower: string;
  enabled: boolean;
  mapping: TeleopJointMap[];
  calibration?: TeleopCalibration;
}

/** A joint as the mapping sees it. */
export interface TeleopJoint { id: string; name: string; rotation: boolean; min: number | null; max: number | null }

const PRIMARY: Record<string, Dof> = { revolute: "rz", slider: "tz", cylindrical: "tz", pin_slot: "rz" };
const r9 = (n: number) => Math.round(n * 1e9) / 1e9;

export function teleopJoints(d: AssemblyData): TeleopJoint[] {
  return jointMates(d).map((m: Mate) => {
    const lim = m.limits.find((l) => l.dof === PRIMARY[m.kind]);
    return { id: m.id, name: m.name, rotation: (PRIMARY[m.kind] ?? "rz").startsWith("r"), min: lim?.min ?? null, max: lim?.max ?? null };
  });
}

export const effectiveGain = (m: Pick<TeleopJointMap, "gain" | "invert">) => (m.invert ? -m.gain : m.gain);
const unitOf = (j: Pick<TeleopJoint, "rotation">) => (j.rotation ? "°" : " mm");

/** The gain and offset that put [lo, hi] of the leader onto [lo, hi] of the follower. */
export function rangeMap(l: Pick<TeleopJoint, "min" | "max">, f: Pick<TeleopJoint, "min" | "max">): { gain: number; offset: number; invert?: boolean } | null {
  if (l.min == null || l.max == null || f.min == null || f.max == null || Math.abs(l.max - l.min) < 1e-9) return null;
  const g = (f.max - f.min) / (l.max - l.min);
  return { gain: Math.abs(g), offset: f.min - g * l.min, ...(g < 0 ? { invert: true } : {}) };
}

/** Joints whose range is mapped by default rather than 1:1: a gripper driven by a trigger (or any differently ranged pair). */
const GRIP = /grip|jaw|trigger|finger|claw/i;

/**
 * Leader joints matched to follower joints by name (case does not matter), gain 1 and offset 0; a gripper (or two
 * joints of different kinds) maps the leader's range onto the follower's instead, the way a leader's trigger drives a
 * follower's jaw.
 */
export function defaultMapping(leader: TeleopJoint[], follower: TeleopJoint[]): { mapping: TeleopJointMap[]; unmatched: { leader: string[]; follower: string[] } } {
  const mapping: TeleopJointMap[] = [];
  const used = new Set<string>();
  for (const l of leader) {
    const f = follower.find((x) => !used.has(x.id) && x.name.toLowerCase() === l.name.toLowerCase());
    if (!f) continue;
    used.add(f.id);
    const ranged = GRIP.test(l.name) || GRIP.test(f.name) || l.rotation !== f.rotation ? rangeMap(l, f) : null;
    mapping.push({ leader_joint: l.id, follower_joint: f.id, gain: ranged?.gain ?? 1, offset: ranged?.offset ?? 0, ...(ranged?.invert ? { invert: true } : {}) });
  }
  return {
    mapping,
    unmatched: { leader: leader.filter((l) => !mapping.some((m) => m.leader_joint === l.id)).map((l) => l.name), follower: follower.filter((f) => !used.has(f.id)).map((f) => f.name) },
  };
}

export interface TeleopRow {
  leader_joint: string;
  leader: string;
  follower_joint: string;
  follower: string;
  gain: number;
  offset: number;
  invert: boolean;
  /** The leader's value, the mapped value before the clamp, and the follower's target. */
  leader_value: number;
  raw: number;
  value: number;
  clamped: null | "min" | "max";
  unit: "°" | " mm";
}
export interface TeleopFollow {
  /** Follower mate id → target. */
  targets: Record<string, number>;
  rows: TeleopRow[];
  clamps: TeleopRow[];
  /** Mapping rows whose joints no longer exist (by mate id). */
  missing: string[];
}

/**
 * The one mapping: each mapped follower joint's target from the leader's values, clamped to its limits. Joints the
 * leader does not give keep `leaderValues` missing → that row is left out.
 */
export function teleopFollow(mapping: readonly TeleopJointMap[], leader: readonly TeleopJoint[], follower: readonly TeleopJoint[], leaderValues: Record<string, number>): TeleopFollow {
  const targets: Record<string, number> = {};
  const rows: TeleopRow[] = [];
  const missing: string[] = [];
  for (const m of mapping) {
    const l = leader.find((j) => j.id === m.leader_joint), f = follower.find((j) => j.id === m.follower_joint);
    if (!l || !f) {
      missing.push(!l ? m.leader_joint : m.follower_joint);
      continue;
    }
    const v = leaderValues[l.id];
    if (v == null || !Number.isFinite(v)) continue;
    const raw = effectiveGain(m) * v + m.offset;
    let value = raw;
    let clamped: TeleopRow["clamped"] = null;
    // Past a limit by rounding noise (1e-9) is at the limit, not a clamp worth reporting.
    if (f.min != null && value < f.min) (clamped = value < f.min - 1e-9 ? "min" : null), (value = f.min);
    if (f.max != null && value > f.max) (clamped = value > f.max + 1e-9 ? "max" : null), (value = f.max);
    targets[f.id] = value;
    rows.push({ leader_joint: l.id, leader: l.name, follower_joint: f.id, follower: f.name, gain: m.gain, offset: m.offset, invert: !!m.invert, leader_value: v, raw, value, clamped, unit: unitOf(f) });
  }
  return { targets, rows, clamps: rows.filter((r) => r.clamped), missing };
}

/** Leader values within the leader's own limits, and which were clamped. */
export function clampLeader(leader: readonly TeleopJoint[], values: Record<string, number>): { values: Record<string, number>; clamps: { joint: string; wanted: number; got: number; limit: "min" | "max" }[] } {
  const out: Record<string, number> = { ...values };
  const clamps: { joint: string; wanted: number; got: number; limit: "min" | "max" }[] = [];
  for (const j of leader) {
    const v = out[j.id];
    if (v == null) continue;
    if (j.min != null && v < j.min) {
      out[j.id] = j.min;
      if (v < j.min - 1e-9) clamps.push({ joint: j.name, wanted: v, got: j.min, limit: "min" });
    } else if (j.max != null && v > j.max) {
      out[j.id] = j.max;
      if (v > j.max + 1e-9) clamps.push({ joint: j.name, wanted: v, got: j.max, limit: "max" });
    }
  }
  return { values: out, clamps };
}

// ------------------------------------------------------------------ calibration

export type CalibrationInput =
  | { method: "offset_at_pose"; leader: Record<string, number>; follower: Record<string, number> }
  | { method: "two_point"; a: { leader: Record<string, number>; follower: Record<string, number> }; b: { leader: Record<string, number>; follower: Record<string, number> } }
  | { method: "ranges" };

/**
 * A new mapping from a calibration, for `joints` (leader mate ids; default every mapped joint). Two-point leaves a
 * joint that did not move between the poses as it was and lists it in `skipped`; it fails only if none moved.
 */
export function calibrateMapping(mapping: readonly TeleopJointMap[], leader: readonly TeleopJoint[], follower: readonly TeleopJoint[], input: CalibrationInput, joints?: readonly string[]): { mapping?: TeleopJointMap[]; changed: string[]; skipped: string[]; error?: string } {
  const pick = new Set(joints?.length ? joints : mapping.map((m) => m.leader_joint));
  const name = (id: string) => leader.find((j) => j.id === id)?.name ?? id;
  const changed: string[] = [];
  const skipped: string[] = [];
  const problems: string[] = [];
  const out = mapping.map((m) => {
    if (!pick.has(m.leader_joint)) return m;
    const l = leader.find((j) => j.id === m.leader_joint), f = follower.find((j) => j.id === m.follower_joint);
    if (!l || !f) return m;
    let g = effectiveGain(m), off = m.offset;
    if (input.method === "offset_at_pose") {
      const lv = input.leader[l.id], fv = input.follower[f.id];
      if (lv == null || fv == null) {
        problems.push(`${l.name}: the pose gives no value for ${lv == null ? `the leader's ${l.name}` : `the follower's ${f.name}`}`);
        return m;
      }
      off = fv - g * lv;
    } else if (input.method === "two_point") {
      const la = input.a.leader[l.id], lb = input.b.leader[l.id], fa = input.a.follower[f.id], fb = input.b.follower[f.id];
      if ([la, lb, fa, fb].some((v) => v == null)) {
        problems.push(`${l.name}: a pose gives no value for it`);
        return m;
      }
      if (Math.abs(lb - la) < 1e-6) {
        skipped.push(l.name);
        return m;
      }
      g = (fb - fa) / (lb - la);
      off = fa - g * la;
    } else {
      const r = rangeMap(l, f);
      if (!r) {
        problems.push(`${l.name}: ${l.min == null || l.max == null ? `the leader's ${l.name}` : `the follower's ${f.name}`} has no limits to map`);
        return m;
      }
      g = r.invert ? -r.gain : r.gain;
      off = r.offset;
    }
    changed.push(l.id);
    const { invert: _i, ...rest } = m;
    void _i;
    return { ...rest, gain: Math.abs(g), offset: off, ...(g < 0 ? { invert: true } : {}) };
  });
  if (problems.length && !changed.length) return { changed, skipped, error: problems.join("; ") };
  if (!changed.length) {
    return { changed, skipped, error: input.method === "two_point" ? `No joint moved between the two poses (${skipped.join(", ")}): move the leader and the follower to a second matching pose, or name the joints that moved.` : `None of ${[...pick].map(name).join(", ")} is mapped.` };
  }
  return { mapping: out, changed, skipped };
}

/** The pairing turned round: the follower leads. Each gain becomes 1/gain, so a mapped pose maps back to itself. */
export function swapPairing(p: TeleopPairing): { pairing?: TeleopPairing; error?: string } {
  const flat = p.mapping.find((m) => Math.abs(m.gain) < 1e-9);
  if (flat) return { error: "A joint has gain 0, so the follower's value says nothing about the leader's: give it a gain first." };
  return {
    pairing: {
      ...p,
      leader: p.follower,
      follower: p.leader,
      mapping: p.mapping.map((m) => {
        const g = 1 / effectiveGain(m);
        return { leader_joint: m.follower_joint, follower_joint: m.leader_joint, gain: Math.abs(g), offset: -m.offset * g, ...(g < 0 ? { invert: true } : {}) };
      }),
    },
  };
}

/** A joint by mate id or name (case does not matter). */
export const jointOf = (joints: readonly TeleopJoint[], key: unknown) => (typeof key === "string" ? joints.find((x) => x.id === key) ?? joints.find((x) => x.name.toLowerCase() === key.toLowerCase()) : undefined);

/**
 * Mapping rows edited by name (the Teleop panel's fields and set_teleop_mapping): gain, offset, invert, which
 * follower joint, or remove. A negative gain is stored as invert with a positive gain.
 */
export function editMapping(base: readonly TeleopJointMap[], rows: unknown, L: readonly TeleopJoint[], F: readonly TeleopJoint[]): { mapping?: TeleopJointMap[]; error?: string } {
  const out = base.map((m) => ({ ...m }));
  for (const [k, r] of ((rows ?? []) as Record<string, unknown>[]).entries()) {
    const l = jointOf(L, r.leader_joint);
    if (!l) return { error: `joints[${k}].leader_joint: the leader has no joint ${show(r.leader_joint)}; its joints: ${L.map((j) => j.name).join(", ")}.` };
    const at = out.findIndex((m) => m.leader_joint === l.id);
    if (r.remove === true) {
      if (at >= 0) out.splice(at, 1);
      continue;
    }
    const f = r.follower_joint != null ? jointOf(F, r.follower_joint) : at >= 0 ? F.find((j) => j.id === out[at].follower_joint) : jointOf(F, l.name);
    if (!f) return { error: `joints[${k}].follower_joint: the follower has no joint ${show(r.follower_joint ?? l.name)}; its joints: ${F.map((j) => j.name).join(", ")}.` };
    for (const key of ["gain", "offset"] as const) if (r[key] != null && (typeof r[key] !== "number" || !Number.isFinite(r[key]))) return { error: `joints[${k}].${key}: a number; got ${show(r[key])}` };
    const prev = at >= 0 ? out[at] : { leader_joint: l.id, follower_joint: f.id, gain: 1, offset: 0 };
    let gain = typeof r.gain === "number" ? r.gain : prev.gain;
    let invert = typeof r.invert === "boolean" ? r.invert : !!prev.invert;
    if (gain < 0) (gain = -gain), (invert = !invert);
    const next: TeleopJointMap = { leader_joint: l.id, follower_joint: f.id, gain, offset: typeof r.offset === "number" ? r.offset : prev.offset, ...(invert ? { invert: true } : {}) };
    const clash = out.findIndex((m, i) => i !== at && m.follower_joint === f.id);
    if (clash >= 0) return { error: `joints[${k}]: ${f.name} is already driven by the leader's ${L.find((j) => j.id === out[clash].leader_joint)?.name}; unmap that first ({ leader_joint, remove: true }).` };
    if (at >= 0) out[at] = next;
    else out.push(next);
  }
  return { mapping: out };
}

/**
 * A new pairing of two assembly tabs (the Teleop panel's "Pair" and create_teleop_pairing): the default mapping by
 * name (a gripper's range onto the other's) with `rows` over it, refused when a tab is not an assembly with joints,
 * both are the same, or either is already paired that way.
 */
export function newPairing(doc: Document, leader: string, follower: string, opts: { id: string; name?: string; rows?: unknown; enabled?: boolean; by: string; date: string }): { pairing?: TeleopPairing; unmatched?: { leader: string[]; follower: string[] }; error?: string } {
  const L = doc.tabs[leader], F = doc.tabs[follower];
  if (!L || L.kind.type !== "assembly") return { error: `leader: no assembly ${show(leader)}` };
  if (!F || F.kind.type !== "assembly") return { error: `follower: no assembly ${show(follower)}` };
  if (L.id === F.id) return { error: "leader and follower are the same tab: pick two assemblies." };
  const LJ = teleopJoints(assemblyData(collectionsOf(L))), FJ = teleopJoints(assemblyData(collectionsOf(F)));
  if (!LJ.length || !FJ.length) return { error: `${!LJ.length ? L.name : F.name} has no joints (revolute, slider, cylindrical or pin-slot mates) to pair.` };
  const taken = teleopPairings(doc).find((p) => p.leader === L.id || p.follower === F.id);
  if (taken) return { error: `${doc.tabs[taken.leader]?.name} already drives ${doc.tabs[taken.follower]?.name} (${taken.name}): change it with set_teleop_mapping, or delete it with delete_teleop_pairing first.` };
  const def = defaultMapping(LJ, FJ);
  const edited = editMapping(def.mapping, opts.rows, LJ, FJ);
  if (!edited.mapping) return { error: edited.error! };
  if (!edited.mapping.length) return { error: `No joint names match (${L.name}: ${LJ.map((j) => j.name).join(", ")}; ${F.name}: ${FJ.map((j) => j.name).join(", ")}): give mapping rows { leader_joint, follower_joint }.` };
  return {
    pairing: {
      id: opts.id, name: opts.name?.trim() || `${L.name} → ${F.name}`, leader: L.id, follower: F.id, enabled: opts.enabled !== false, mapping: edited.mapping,
      calibration: { method: "default", joints: edited.mapping.map((m) => m.leader_joint), date: opts.date, by: opts.by },
    },
    unmatched: def.unmatched,
  };
}

// ------------------------------------------------------------------ the document

const collectionsOf = (t: Tab | undefined): Record<string, Record<string, unknown>> => (t && "collections" in t.kind ? (t.kind.collections ?? {}) : {}) as Record<string, Record<string, unknown>>;

/** Every pairing in the document. */
export function teleopPairings(doc: Document): TeleopPairing[] {
  const out: TeleopPairing[] = [];
  for (const t of Object.values(doc.tabs)) {
    if (t.kind.type !== "assembly") continue;
    for (const p of Object.values(collectionsOf(t)[TELEOP] ?? {}) as TeleopPairing[]) if (p && p.leader === t.id) out.push(p);
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** The pairing a tab is the leader or the follower of. */
export const pairingOfTab = (doc: Document, tab: string) => teleopPairings(doc).find((p) => p.leader === tab || p.follower === tab) ?? null;

/** The op that stores (or, with null, removes) a pairing: one entry on its leader tab. */
export function pairingOp(p: TeleopPairing, value: TeleopPairing | null): Op {
  return { op: "set_entry", tab: p.leader, collection: TELEOP, id: p.id, value };
}
/** A pairing replaced by `next`, moving it to the new leader tab when the leader changed. */
export function replacePairingOps(old: TeleopPairing, next: TeleopPairing): Op[] {
  return old.leader === next.leader ? [pairingOp(next, next)] : [pairingOp(old, null), pairingOp(next, next)];
}

/** Why a pairing cannot drive its follower now, or null. */
export function teleopBlocked(doc: Document, p: TeleopPairing): string | null {
  const l = doc.tabs[p.leader], f = doc.tabs[p.follower];
  if (!f || f.kind.type !== "assembly") return `The follower tab is gone: pair the leader with another assembly (create_teleop_pairing), or delete this pairing.`;
  if (!l || l.kind.type !== "assembly") return `The leader tab is gone: delete this pairing.`;
  if (!p.enabled) return `The pairing is off: turn it on to drive ${f.name} from ${l.name}.`;
  if (!p.mapping.length) return "No joint is mapped: map at least one leader joint to a follower joint.";
  return null;
}

// ------------------------------------------------------------------ driving

/** The assembly kernel as both hosts have it (the app's WASM, the MCP server's). */
export interface TeleopKernel {
  solve(asm: unknown): AssemblySolve;
  drive?(asm: unknown, drives: { mate: string; dof?: Dof; value: number }[]): AssemblySolve;
  animate?(asm: unknown, mate: string, value: number, dof?: Dof): AssemblySolve;
}

/** driveJoints' context from a bare kernel: the app's Teleop panel drives the follower with it. */
export function kernelContext(k: TeleopKernel): AsmToolContext {
  return {
    host: { assembly: { solve: k.solve, animate: k.animate ?? ((asm: unknown) => k.solve(asm)), drive: k.drive } },
    solve: (d: AssemblyData, over: Parameters<typeof solverInputOf>[1] = {}) => {
      try {
        return k.solve(solverInputOf(d, over));
      } catch (e) {
        return { error: e instanceof Error ? e.message : String(e) };
      }
    },
  } as unknown as AsmToolContext;
}

/**
 * The follower driven from the leader's values: the mapping (teleopFollow), then the follower's joints driven to the
 * targets with driveJoints (every other follower joint held). `from` is where the follower's parts are now when that
 * is not the document's pose (the app's live preview drives on from its last frame).
 */
export function followLeader(ctx: AsmToolContext, p: Pick<TeleopPairing, "mapping">, leader: readonly TeleopJoint[], follower: AssemblyData, leaderValues: Record<string, number>, from?: Record<string, M16>): { follow: TeleopFollow; outcome: DriveOutcome } {
  const fj = teleopJoints(follower);
  const follow = teleopFollow(p.mapping, leader, fj, leaderValues);
  const d = from ? { ...follower, instances: Object.fromEntries(Object.values(follower.instances).map((i) => [i.id, from[i.id] ? { ...i, transform: from[i.id] } : i])) } : follower;
  const outcome = Object.keys(follow.targets).length ? driveJoints(ctx, d, follow.targets) : { before: {}, after: {}, steps: 0 };
  return { follow, outcome };
}

/** Each joint's value as the solve reads it, by mate id. */
export function currentValues(ctx: AsmToolContext, d: AssemblyData): Record<string, number> | { error: string } {
  const r = ctx.solve(d);
  if ("error" in r) return { error: r.error };
  return jointValues(d, r);
}

/** A trajectory keyframe list from follower values (the recorded demonstration). */
export function recordedTrajectory(id: string, name: string, frames: { values: Record<string, number>; hold?: number }[], speed: number, order: string | undefined, keyId: (k: number) => string) {
  return { id, name, keyframes: frames.map((f, k) => ({ id: keyId(k), values: Object.fromEntries(Object.entries(f.values).map(([j, v]) => [j, r9(v)])), ...(f.hold ? { hold: f.hold } : {}) })), speed, ...(order ? { order } : {}), source: "teleop" };
}

// ------------------------------------------------------------------ tools

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });
const str = (description: string): JsonSchema => ({ type: "string", minLength: 1, description });
const PAIRING: JsonSchema = str("The pairing: its id or name, or either arm's tab (default the only pairing)");
const VALUES: JsonSchema = { type: "object", additionalProperties: { type: "number" }, description: "Joint name → value (degrees for revolute joints, mm for sliders)" };
const POSE_SPEC: JsonSchema = { anyOf: [{ type: "string" }, VALUES], description: 'A saved pose of that arm (its name), "current", or joint values { name: value }' };
const MAP_ROW: JsonSchema = obj({
  leader_joint: str("Leader joint (name or id)"),
  follower_joint: str("Follower joint it drives (name or id; default the same name)"),
  gain: { type: "number", description: "Follower per leader unit (default 1); a negative gain mirrors the joint" },
  offset: { type: "number", description: "Added after the gain: degrees or mm (default 0)" },
  invert: { type: "boolean", description: "Mirror the joint (the same as a negative gain)" },
  remove: { type: "boolean", description: "Unmap this leader joint" },
}, ["leader_joint"]);
const r6 = (n: number) => Math.round(n * 1e6) / 1e6;

export function teleopTools(ctx: AsmToolContext): ToolDef[] {
  const { host } = ctx;
  const doc = () => host.doc();
  const ro = () => host.readOnlyReason?.() ?? null;
  const today = () => new Date().toISOString();

  function findPairing(key: unknown): { pairing?: TeleopPairing; error?: string } {
    const all = teleopPairings(doc());
    const tabName = (id: string) => doc().tabs[id]?.name ?? id;
    const list = () => all.map((p) => `${p.name} (${tabName(p.leader)} → ${tabName(p.follower)})`).join(", ");
    if (typeof key !== "string" || !key.trim()) {
      if (all.length === 1) return { pairing: all[0] };
      return { error: all.length ? `Say which pairing: ${list()}.` : "There is no teleoperation pairing yet: make one with create_teleop_pairing { leader, follower }." };
    }
    const k = key.trim().toLowerCase();
    const hit = all.find((p) => p.id === key || p.name.toLowerCase() === k) ?? all.find((p) => [p.leader, p.follower].some((t) => t === key || tabName(t).toLowerCase() === k));
    return hit ? { pairing: hit } : { error: `No pairing ${show(key)}; ${all.length ? `pairings: ${list()}` : "there is none yet (create_teleop_pairing)"}.` };
  }

  /** Both arms, live, with their joints; a missing arm names the fix. */
  async function arms(p: TeleopPairing) {
    const blocked = teleopBlocked(doc(), { ...p, enabled: true });
    if (blocked && !/No joint is mapped/.test(blocked)) return { error: blocked };
    const L = await ctx.liveAsm(p.leader), F = await ctx.liveAsm(p.follower);
    if (!L.tab || !L.data) return { error: `Leader: ${L.error}` };
    if (!F.tab || !F.data) return { error: `Follower: ${F.error}` };
    return { L: { tab: L.tab, data: L.data, joints: teleopJoints(L.data) }, F: { tab: F.tab, data: F.data, joints: teleopJoints(F.data) } };
  }

  /** Joint values by name → by mate id, refusing names that are no joint of that arm. */
  function byName(joints: readonly TeleopJoint[], given: unknown, arm: string): { values?: Record<string, number>; error?: string } {
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries((given ?? {}) as Record<string, unknown>)) {
      const j = joints.find((x) => x.id === k) ?? joints.find((x) => x.name.toLowerCase() === k.toLowerCase());
      if (!j) return { error: `${arm} has no joint ${show(k)}; its joints: ${joints.map((x) => x.name).join(", ") || "none"}.` };
      if (typeof v !== "number" || !Number.isFinite(v)) return { error: `${arm}.${j.name}: a number (${unitOf(j).trim()}); got ${show(v)}` };
      out[j.id] = v;
    }
    return { values: out };
  }

  /** A pose spec of one arm (a saved pose's name, "current", or values) as values by mate id. */
  function poseValues(tab: Tab, d: AssemblyData, joints: readonly TeleopJoint[], spec: unknown, arm: string): { values?: Record<string, number>; name?: string; error?: string } {
    if (spec == null || spec === "current") {
      const v = currentValues(ctx, d);
      return "error" in v ? { error: `${arm}: ${v.error}` } : { values: v as Record<string, number>, name: "current" };
    }
    if (typeof spec === "string") {
      const poses = Object.values(collectionsOf(tab).poses ?? {}) as { id: string; name: string; values: Record<string, number> }[];
      const p = poses.find((x) => x.id === spec || x.name.toLowerCase() === spec.toLowerCase());
      if (!p) return { error: `${arm} has no saved pose ${show(spec)}; its poses: ${poses.map((x) => x.name).join(", ") || "none"} (or "current", or joint values)` };
      const now = currentValues(ctx, d);
      return { values: { ...("error" in now ? {} : (now as Record<string, number>)), ...p.values }, name: p.name };
    }
    const v = byName(joints, spec, arm);
    if (!v.values) return v;
    const now = currentValues(ctx, d);
    return { values: { ...("error" in now ? {} : (now as Record<string, number>)), ...v.values }, name: "given" };
  }

  function view(p: TeleopPairing, L?: { joints: TeleopJoint[] }, F?: { joints: TeleopJoint[] }) {
    const nameL = (id: string) => L?.joints.find((j) => j.id === id)?.name ?? id;
    const nameF = (id: string) => F?.joints.find((j) => j.id === id)?.name ?? id;
    return {
      id: p.id,
      name: p.name,
      leader: doc().tabs[p.leader]?.name ?? `${p.leader} (missing)`,
      follower: doc().tabs[p.follower]?.name ?? `${p.follower} (missing)`,
      enabled: p.enabled,
      mapping: p.mapping.map((m) => ({ leader_joint: nameL(m.leader_joint), follower_joint: nameF(m.follower_joint), gain: m.gain, offset: m.offset, ...(m.invert ? { invert: true } : {}) })),
      ...(p.calibration ? { calibration: { ...p.calibration, joints: p.calibration.joints.map(nameL), ...(p.calibration.poses ? { poses: p.calibration.poses.map((x) => ({ ...x, leader: Object.fromEntries(Object.entries(x.leader).map(([k, v]) => [nameL(k), r6(v)])), follower: Object.fromEntries(Object.entries(x.follower).map(([k, v]) => [nameF(k), r6(v)])) })) } : {}) } } : {}),
    };
  }
  const commit = (ops: Op[], label: string, extra: Record<string, unknown> = {}) => ctx.commit(ops.length === 1 ? ops[0] : { op: "batch", ops }, label, extra);


  return [
    {
      name: "create_teleop_pairing",
      description:
        "Pair two assemblies for leader → follower teleoperation (LeRobot's SO-101 leader driving its follower): the leader's joints drive the follower's, follower = clamp(gain × leader + offset) within the follower joint's limits. By default joints of the same name map 1:1 (gain 1, offset 0); a gripper maps the leader's range onto the follower's (a trigger onto a jaw). Override rows with mapping. Calibrate it with calibrate_teleop, drive it with drive_leader. One undoable change, kept in the document.",
      parameters: obj({
        leader: str("Leader assembly tab (id or name)"),
        follower: str("Follower assembly tab (id or name)"),
        name: str("Pairing name (default \"<leader> → <follower>\")"),
        mapping: { type: "array", items: MAP_ROW, description: "Rows that differ from the default" },
        enabled: { type: "boolean", description: "On (default true)" },
      }, ["leader", "follower"]),
      mutates: true,
      async run(args) {
        const L = ctx.asmTab(args.leader), F = ctx.asmTab(args.follower);
        if (!L.tab || !L.data) return { ok: false, error: `leader: ${L.error}` };
        if (!F.tab || !F.data) return { ok: false, error: `follower: ${F.error}` };
        const made = newPairing(doc(), L.tab.id, F.tab.id, { id: host.newId("tp"), name: typeof args.name === "string" ? args.name : undefined, rows: args.mapping, enabled: args.enabled !== false, by: "mcp", date: today() });
        if (!made.pairing) return { ok: false, error: made.error! };
        const out = view(made.pairing, { joints: teleopJoints(L.data) }, { joints: teleopJoints(F.data) });
        return commit([pairingOp(made.pairing, made.pairing)], `Paired ${L.tab.name} → ${F.tab.name}`, {
          pairing: out,
          ...(made.unmatched && (made.unmatched.leader.length || made.unmatched.follower.length) ? { unmapped: made.unmatched } : {}),
        });
      },
    },
    {
      name: "set_teleop_mapping",
      description: "Change a teleoperation pairing: per-joint gain, offset and invert (or which follower joint a leader joint drives, or unmap it), turn it on or off, rename it, or swap leader and follower (each gain becomes 1/gain, so mapped poses map back). One undoable change.",
      parameters: obj({
        pairing: PAIRING,
        joints: { type: "array", items: MAP_ROW, description: "Rows to change, by leader joint" },
        enabled: { type: "boolean" },
        name: str("New name"),
        swap: { type: "boolean", description: "The follower leads from now on" },
      }),
      mutates: true,
      async run(args) {
        const { pairing: p, error } = findPairing(args.pairing);
        if (!p) return { ok: false, error: error! };
        const A = await arms(p);
        if ("error" in A) return { ok: false, error: A.error! };
        const ed = editMapping(p.mapping, args.joints, A.L.joints, A.F.joints);
        if (!ed.mapping) return { ok: false, error: ed.error! };
        let next: TeleopPairing = { ...p, mapping: ed.mapping };
        const what: string[] = [];
        if (Array.isArray(args.joints) && args.joints.length) {
          what.push(`${(args.joints as unknown[]).length} joint${(args.joints as unknown[]).length === 1 ? "" : "s"}`);
          next.calibration = { method: "manual", joints: (args.joints as { leader_joint: string }[]).map((r) => jointOf(A.L.joints, r.leader_joint)!.id), date: today(), by: "mcp" };
        }
        if (typeof args.enabled === "boolean" && args.enabled !== p.enabled) (next.enabled = args.enabled), what.push(args.enabled ? "on" : "off");
        if (typeof args.name === "string" && args.name.trim()) (next.name = args.name.trim()), what.push(`renamed ${next.name}`);
        if (args.swap === true) {
          const s = swapPairing(next);
          if (!s.pairing) return { ok: false, error: s.error! };
          next = s.pairing;
          what.push("swapped");
        }
        if (!what.length) return { ok: false, error: "Nothing to change: give joints, enabled, name or swap." };
        const L2 = next.leader === p.leader ? A.L : A.F, F2 = next.leader === p.leader ? A.F : A.L;
        return commit(replacePairingOps(p, next), `${next.name}: ${what.join(", ")}`, { pairing: view(next, L2, F2) });
      },
    },
    {
      name: "calibrate_teleop",
      description:
        "Calibrate a teleoperation pairing (LeRobot's calibrate step), as one undoable change with its provenance: offset_at_pose (both arms in the same physical pose, e.g. rest: offset = follower − gain × leader), two_point (two matching poses solve each joint's gain and offset; a gain near −1 means the joint is mirrored), or ranges (the leader's limits onto the follower's). Poses are each arm's saved pose by name, \"current\" (default), or joint values.",
      parameters: obj({
        pairing: PAIRING,
        method: { type: "string", enum: ["offset_at_pose", "two_point", "ranges"] },
        joints: { type: "array", items: { type: "string" }, description: "Only these leader joints (default every mapped one)" },
        leader_pose: POSE_SPEC,
        follower_pose: POSE_SPEC,
        poses: { type: "array", minItems: 2, maxItems: 2, items: obj({ leader: POSE_SPEC, follower: POSE_SPEC }, ["leader", "follower"]), description: "two_point: the two matching poses" },
      }, ["method"]),
      mutates: true,
      async run(args) {
        const { pairing: p, error } = findPairing(args.pairing);
        if (!p) return { ok: false, error: error! };
        const A = await arms(p);
        if ("error" in A) return { ok: false, error: A.error! };
        const only: string[] = [];
        for (const k of (args.joints ?? []) as string[]) {
          const j = jointOf(A.L.joints, k);
          if (!j) return { ok: false, error: `joints: the leader has no joint ${show(k)}; its joints: ${A.L.joints.map((x) => x.name).join(", ")}.` };
          only.push(j.id);
        }
        const method = String(args.method) as "offset_at_pose" | "two_point" | "ranges";
        let input: CalibrationInput;
        const poses: NonNullable<TeleopCalibration["poses"]> = [];
        const both = (ls: unknown, fs: unknown) => {
          const l = poseValues(A.L.tab, A.L.data, A.L.joints, ls, "leader"), f = poseValues(A.F.tab, A.F.data, A.F.joints, fs, "follower");
          if (!l.values) return { error: l.error! };
          if (!f.values) return { error: f.error! };
          poses.push({ leader: l.values, follower: f.values, leader_pose: l.name, follower_pose: f.name });
          return { leader: l.values, follower: f.values };
        };
        if (method === "offset_at_pose") {
          const b = both(args.leader_pose, args.follower_pose);
          if ("error" in b) return { ok: false, error: b.error! };
          input = { method, ...b };
        } else if (method === "two_point") {
          const list = (args.poses ?? []) as { leader: unknown; follower: unknown }[];
          if (list.length !== 2) return { ok: false, error: "two_point needs poses: [{ leader, follower }, { leader, follower }], two matching poses of the two arms." };
          const a = both(list[0].leader, list[0].follower), b = both(list[1].leader, list[1].follower);
          if ("error" in a) return { ok: false, error: a.error! };
          if ("error" in b) return { ok: false, error: b.error! };
          input = { method, a, b };
        } else input = { method: "ranges" };
        const c = calibrateMapping(p.mapping, A.L.joints, A.F.joints, input, only);
        if (!c.mapping) return { ok: false, error: c.error! };
        const next: TeleopPairing = { ...p, mapping: c.mapping, calibration: { method, joints: c.changed, date: today(), by: "mcp", ...(poses.length ? { poses } : {}), ...(c.skipped.length ? { skipped: c.skipped } : {}) } };
        const v = view(next, A.L, A.F);
        return commit([pairingOp(next, next)], `Calibrated ${next.name} (${method.replace(/_/g, " ")}, ${c.changed.length} joint${c.changed.length === 1 ? "" : "s"})`, {
          pairing: v,
          changed: c.changed.map((id) => v.mapping.find((m) => m.leader_joint === (A.L.joints.find((j) => j.id === id)?.name ?? id))),
          ...(c.skipped.length ? { skipped: c.skipped, note: `${c.skipped.join(", ")} did not move between the two poses and kept ${c.skipped.length === 1 ? "its" : "their"} mapping.` } : {}),
        });
      },
    },
    {
      name: "drive_leader",
      description:
        "Teleoperate: move the leader's joints to targets (others held) and get what the follower does: each mapped follower joint = clamp(gain × leader + offset), driven with the follower's other joints held. Returns the leader's values, each follower joint's target, raw mapped value and reached value, every clamp (leader or follower limit, with the fix), and the follower's link positions. apply: true also moves both arms in the document as one undoable change; without it nothing is saved.",
      parameters: obj({ pairing: PAIRING, joints: VALUES, apply: { type: "boolean", description: "Move both arms in the document (one undoable change); default false" } }, ["joints"]),
      mutates: true,
      async run(args) {
        const { pairing: p, error } = findPairing(args.pairing);
        if (!p) return { ok: false, error: error! };
        const blocked = teleopBlocked(doc(), p);
        if (blocked) return { ok: false, error: blocked };
        const A = await arms(p);
        if ("error" in A) return { ok: false, error: A.error! };
        const given = byName(A.L.joints, args.joints, "The leader");
        if (!given.values) return { ok: false, error: given.error! };
        if (!Object.keys(given.values).length) return { ok: false, error: `joints: name at least one leader joint, e.g. { "${A.L.joints[0]?.name}": 10 }` };
        if (args.apply === true && ro()) return { ok: false, error: ro()! };
        const lc = clampLeader(A.L.joints, given.values);
        const oL = driveJoints(ctx, A.L.data, lc.values);
        if (oL.error) return { ok: false, error: `The leader cannot move there: ${oL.error}` };
        const { follow, outcome: oF } = followLeader(ctx, p, A.L.joints, A.F.data, oL.after);
        if (oF.error) return { ok: false, error: `The follower cannot follow: ${oF.error}` };
        const followRows = follow.rows.map((r) => ({
          joint: r.follower, leader_joint: r.leader, leader: r9(r.leader_value), gain: r.gain, offset: r.offset, ...(r.invert ? { invert: true } : {}),
          raw: r9(r.raw), target: r9(r.value), value: r9(oF.after[r.follower_joint] ?? r.value), ...(r.clamped ? { clamped: r.clamped } : {}),
        }));
        const clamps = [
          ...lc.clamps.map((c) => ({ arm: "leader", joint: c.joint, wanted: c.wanted, got: c.got, limit: c.limit, fix: `The leader's ${c.joint} stops at ${c.got}; ask for a value inside its limits.` })),
          ...follow.clamps.map((r) => ({ arm: "follower", joint: r.follower, wanted: r9(r.raw), got: r.value, limit: r.clamped, fix: `gain × leader + offset is past the follower's ${r.clamped} (${r.value}${r.unit}): recalibrate (calibrate_teleop) or change ${r.leader}'s gain/offset (set_teleop_mapping).` })),
        ];
        const worst = Math.max(0, ...followRows.map((r) => Math.abs(r.value - r.target)));
        // The follower's pose: where each joint's moving part went.
        const placed = oF.result?.transforms ?? {};
        const pose = Object.fromEntries(jointMates(A.F.data).flatMap((m) => {
          const inst = A.F.data.connectors[m.b]?.instance;
          const t = inst ? placed[inst] ?? A.F.data.instances[inst]?.transform : undefined;
          return t && inst ? [[A.F.data.instances[inst].name, { position_mm: [t[3], t[7], t[11]].map(r6), x_axis: [t[0], t[4], t[8]].map(r6), z_axis: [t[2], t[6], t[10]].map(r6) }]] : [];
        }));
        const res = {
          pairing: p.name,
          leader: Object.fromEntries(A.L.joints.map((j) => [j.name, r9(oL.after[j.id] ?? 0)])),
          follower: Object.fromEntries(A.F.joints.map((j) => [j.name, r9(oF.after[j.id] ?? 0)])),
          follow: followRows,
          clamps,
          max_follow_error: r9(worst),
          follower_pose: pose,
          ...(follow.missing.length ? { missing_joints: follow.missing } : {}),
        };
        const label = `Teleop: ${Object.keys(given.values).map((id) => `${A.L.joints.find((j) => j.id === id)?.name} ${r6(lc.values[id])}`).join(", ")}${clamps.length ? ` (${clamps.length} clamped)` : ""}`;
        if (args.apply !== true) return { ok: true, summary: `${label} (not saved; apply: true moves both arms)`, ...res };
        const ops = [...ctx.movedOps(A.L.tab.id, A.L.data, oL.result!).ops, ...(oF.result ? ctx.movedOps(A.F.tab.id, A.F.data, oF.result).ops : [])];
        if (!ops.length) return { ok: true, summary: `${label}: already there`, ...res };
        return commit(ops, label, res);
      },
    },
    {
      name: "get_teleop_state",
      description: "A teleoperation pairing and where it stands: both arms, on or off (and why it cannot drive, if it cannot), the mapping with its calibration's provenance, and per joint the leader's value now, what the follower should be (clamped) and what it is.",
      parameters: obj({ pairing: PAIRING }),
      async run(args) {
        const { pairing: p, error } = findPairing(args.pairing);
        if (!p) return { ok: false, error: error! };
        const blocked = teleopBlocked(doc(), p);
        const A = await arms(p);
        if ("error" in A) return { ok: true, pairing: view(p), status: A.error };
        const lv = currentValues(ctx, A.L.data), fv = currentValues(ctx, A.F.data);
        if ("error" in lv) return { ok: false, error: `Leader: ${lv.error}` };
        if ("error" in fv) return { ok: false, error: `Follower: ${fv.error}` };
        const f = teleopFollow(p.mapping, A.L.joints, A.F.joints, lv as Record<string, number>);
        return {
          ok: true,
          pairing: view(p, A.L, A.F),
          status: blocked ?? "following",
          joints: f.rows.map((r) => ({ leader_joint: r.leader, leader: r9(r.leader_value), follower_joint: r.follower, target: r9(r.value), raw: r9(r.raw), follower: r9((fv as Record<string, number>)[r.follower_joint] ?? 0), ...(r.clamped ? { clamped: r.clamped } : {}), unit: r.unit.trim() })),
          leader_limits: Object.fromEntries(A.L.joints.map((j) => [j.name, [j.min, j.max]])),
          follower_limits: Object.fromEntries(A.F.joints.map((j) => [j.name, [j.min, j.max]])),
        };
      },
    },
    {
      name: "record_teleop",
      description: "Record teleoperation as a demonstration: a sequence of leader targets (each frame names the joints that change; the rest keep the last frame's values) is mapped through the pairing and saved as a trajectory of the follower's joints in the follower assembly (play it, check it for collisions and export it to CSV/JSON like any trajectory). Returns each frame's leader and follower values and clamps. One undoable change.",
      parameters: obj({
        pairing: PAIRING,
        frames: { type: "array", minItems: 1, items: obj({ joints: VALUES, hold: { type: "number", minimum: 0, description: "Seconds to stay there" } }, ["joints"]), description: "Leader targets in order" },
        name: str("Trajectory name (default \"Teleop recording N\")"),
        speed: { type: "number", exclusiveMinimum: 0, description: "Speed limit for playback, deg/s (default 60)" },
      }, ["frames"]),
      mutates: true,
      async run(args) {
        const { pairing: p, error } = findPairing(args.pairing);
        if (!p) return { ok: false, error: error! };
        const blocked = teleopBlocked(doc(), p);
        if (blocked) return { ok: false, error: blocked };
        const A = await arms(p);
        if ("error" in A) return { ok: false, error: A.error! };
        const start = currentValues(ctx, A.L.data);
        if ("error" in start) return { ok: false, error: `Leader: ${start.error}` };
        let leader = { ...(start as Record<string, number>) };
        const frames: { values: Record<string, number>; hold?: number }[] = [];
        const report: Record<string, unknown>[] = [];
        for (const [k, fr] of ((args.frames ?? []) as { joints: unknown; hold?: number }[]).entries()) {
          const g = byName(A.L.joints, fr.joints, `frames[${k}]: the leader`);
          if (!g.values) return { ok: false, error: g.error! };
          const lc = clampLeader(A.L.joints, { ...leader, ...g.values });
          leader = lc.values;
          const f = teleopFollow(p.mapping, A.L.joints, A.F.joints, leader);
          frames.push({ values: f.targets, ...(typeof fr.hold === "number" && fr.hold > 0 ? { hold: fr.hold } : {}) });
          report.push({
            frame: k,
            leader: Object.fromEntries(A.L.joints.map((j) => [j.name, r9(leader[j.id] ?? 0)])),
            follower: Object.fromEntries(f.rows.map((r) => [r.follower, r9(r.value)])),
            ...(lc.clamps.length || f.clamps.length ? { clamps: [...lc.clamps.map((c) => ({ arm: "leader", ...c })), ...f.clamps.map((r) => ({ arm: "follower", joint: r.follower, wanted: r9(r.raw), got: r.value, limit: r.clamped }))] } : {}),
          });
        }
        const existing = Object.values(collectionsOf(A.F.tab).trajectories ?? {}) as { id: string; name: string; order?: string }[];
        const last = existing.map((t) => t.order ?? t.id).sort().pop() ?? null;
        const name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : `Teleop recording ${existing.filter((t) => /^Teleop recording/.test(t.name)).length + 1}`;
        const id = host.newId("tj");
        const traj = recordedTrajectory(id, name, frames, typeof args.speed === "number" ? args.speed : 60, host.orderKeyBetween(last, null), (k) => `${id}k${k}`);
        return commit([{ op: "set_entry", tab: A.F.tab.id, collection: "trajectories", id, value: traj }], `Recorded ${name}: ${frames.length} frame${frames.length === 1 ? "" : "s"} of ${A.F.tab.name}`, {
          trajectory: { id, name, tab: A.F.tab.name, keyframes: frames.length, speed: traj.speed },
          frames: report,
        });
      },
    },
    {
      name: "delete_teleop_pairing",
      description: "Delete a teleoperation pairing (both arms stay as they are). Destructive: only when the user asked for it or agreed.",
      parameters: obj({ pairing: PAIRING, confirmed: { type: "boolean", description: "Set true only after the user agreed to this deletion" } }),
      mutates: true,
      destructive: true,
      async run(args) {
        const { pairing: p, error } = findPairing(args.pairing);
        if (!p) return { ok: false, error: error! };
        return commit([pairingOp(p, null)], `Deleted the pairing ${p.name}`);
      },
    },
  ];
}

/** Assembly data of a tab of `doc` (for hosts outside docEngine). */
export const assemblyOf = (doc: Document, tab: string): AssemblyData | null => (doc.tabs[tab]?.kind.type === "assembly" ? assemblyData(collectionsOf(doc.tabs[tab])) : null);

