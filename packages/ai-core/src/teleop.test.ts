/**
 * R7-J: leader → follower teleoperation. The mapping function (gain, offset,
 * invert, clamp, the gripper's range), calibration (offset at a pose, two
 * points, ranges), swapping, the ops and their exact inverses, then every
 * tool headless through docEngine with the real gc-assembly (wasm): two toy
 * arms, a leader and a follower.
 */
import * as gc from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import type { AssemblySolve } from "./assembly";
import { createDocEngine, type DocHost } from "./docEngine";
import { runTool, type ToolResult } from "./engine";
import {
  calibrateMapping, clampLeader, defaultMapping, effectiveGain, kernelContext, followLeader, pairingOp, rangeMap, replacePairingOps, swapPairing, teleopBlocked,
  teleopFollow, teleopJoints, teleopPairings, TELEOP, type TeleopJoint, type TeleopPairing,
} from "./teleop";
import { assemblyData } from "./assembly";
import { loadWasm } from "./testing/wasmHost";
import type { BodyView, Document, Op, RegenView } from "./types";

beforeAll(() => loadWasm());

const J = (id: string, name: string, min: number | null, max: number | null, rotation = true): TeleopJoint => ({ id, name, rotation, min, max });
const LEADER = [J("l1", "shoulder_pan", -110, 110), J("l2", "elbow_flex", -96.83, 96.83), J("l3", "gripper", 0, 45)];
const FOLLOWER = [J("f1", "shoulder_pan", -110, 110), J("f2", "elbow_flex", -96.83, 96.83), J("f3", "gripper", -10, 100)];

describe("the mapping (teleopFollow)", () => {
  it("maps by name 1:1, and the gripper's trigger range onto the jaw's", () => {
    const { mapping, unmatched } = defaultMapping(LEADER, FOLLOWER);
    expect(mapping.map((m) => [m.leader_joint, m.follower_joint])).toEqual([["l1", "f1"], ["l2", "f2"], ["l3", "f3"]]);
    expect(mapping[0]).toMatchObject({ gain: 1, offset: 0 });
    // 0…45° onto −10…100°: gain 110/45, offset −10.
    expect(mapping[2].gain).toBeCloseTo(110 / 45, 9);
    expect(mapping[2].offset).toBeCloseTo(-10, 9);
    expect(unmatched).toEqual({ leader: [], follower: [] });
    const f = teleopFollow(mapping, LEADER, FOLLOWER, { l1: 30, l2: -20, l3: 22.5 });
    expect(f.targets).toEqual({ f1: 30, f2: -20, f3: expect.closeTo(45, 9) });
    expect(f.clamps).toEqual([]);
  });

  it("applies gain, offset and invert, and clamps to the follower's limits, reporting which side", () => {
    const mapping = [
      { leader_joint: "l1", follower_joint: "f1", gain: 2, offset: 5 },
      { leader_joint: "l2", follower_joint: "f2", gain: 1, offset: 3, invert: true },
    ];
    const f = teleopFollow(mapping, LEADER, FOLLOWER, { l1: 80, l2: 10 });
    // 2 × 80 + 5 = 165 → 110 (max); −10 + 3 = −7.
    expect(f.rows[0]).toMatchObject({ raw: 165, value: 110, clamped: "max" });
    expect(f.rows[1]).toMatchObject({ raw: -7, value: -7, clamped: null, invert: true });
    expect(f.clamps.map((r) => r.follower)).toEqual(["shoulder_pan"]);
    expect(effectiveGain(mapping[1])).toBe(-1);
    const low = teleopFollow(mapping, LEADER, FOLLOWER, { l1: -100 });
    expect(low.rows[0]).toMatchObject({ value: -110, clamped: "min" });
    expect(Object.keys(low.targets)).toEqual(["f1"]);
  });

  it("reports mapping rows whose joints are gone, and clamps leader targets to the leader's own limits", () => {
    const f = teleopFollow([{ leader_joint: "gone", follower_joint: "f1", gain: 1, offset: 0 }], LEADER, FOLLOWER, { l1: 1 });
    expect(f.missing).toEqual(["gone"]);
    const c = clampLeader(LEADER, { l1: 200, l3: -5 });
    expect(c.values).toMatchObject({ l1: 110, l3: 0 });
    expect(c.clamps).toEqual([{ joint: "shoulder_pan", wanted: 200, got: 110, limit: "max" }, { joint: "gripper", wanted: -5, got: 0, limit: "min" }]);
  });

  it("maps a range the other way round as an inverted gain", () => {
    expect(rangeMap({ min: 0, max: 45 }, { min: 100, max: -10 })).toEqual({ gain: expect.closeTo(110 / 45, 9), offset: 100, invert: true });
    expect(rangeMap({ min: null, max: 45 }, { min: 0, max: 1 })).toBeNull();
  });
});

describe("calibration", () => {
  const base = defaultMapping(LEADER, FOLLOWER).mapping;
  it("offset at a matching pose: offset = follower − gain × leader", () => {
    const c = calibrateMapping(base, LEADER, FOLLOWER, { method: "offset_at_pose", leader: { l1: 3, l2: -88, l3: 0 }, follower: { f1: 0, f2: -90, f3: -10 } });
    expect(c.changed).toEqual(["l1", "l2", "l3"]);
    expect(c.mapping![0]).toMatchObject({ gain: 1, offset: -3 });
    expect(c.mapping![1]).toMatchObject({ gain: 1, offset: -2 });
    expect(c.mapping![2].offset).toBeCloseTo(-10, 9);
  });

  it("two points solve gain and offset per joint; a mirrored joint comes out inverted; a still joint is skipped", () => {
    const c = calibrateMapping(base, LEADER, FOLLOWER, {
      method: "two_point",
      a: { leader: { l1: 0, l2: 10, l3: 5 }, follower: { f1: 2, f2: -10, f3: 0 } },
      b: { leader: { l1: 50, l2: 40, l3: 5 }, follower: { f1: 102, f2: -40, f3: 50 } },
    });
    expect(c.mapping![0]).toMatchObject({ gain: 2, offset: 2 });
    expect(c.mapping![1]).toMatchObject({ gain: 1, offset: 0, invert: true });
    expect(c.skipped).toEqual(["gripper"]);
    expect(c.mapping![2]).toEqual(base[2]);
    const none = calibrateMapping(base, LEADER, FOLLOWER, { method: "two_point", a: { leader: { l1: 1 }, follower: { f1: 1 } }, b: { leader: { l1: 1 }, follower: { f1: 5 } } }, ["l1"]);
    expect(none.error).toMatch(/No joint moved/);
  });

  it("ranges map the leader's limits onto the follower's, and say which joint has none", () => {
    const c = calibrateMapping(base, LEADER, FOLLOWER, { method: "ranges" }, ["l3"]);
    expect(c.mapping![2].gain).toBeCloseTo(110 / 45, 9);
    const noLim = calibrateMapping(base, [J("l1", "shoulder_pan", null, null)], FOLLOWER, { method: "ranges" }, ["l1"]);
    expect(noLim.error).toMatch(/leader's shoulder_pan has no limits/);
  });

  it("swapping turns each gain into 1/gain, so a mapped pose maps back", () => {
    const p: TeleopPairing = { id: "p", name: "x", leader: "L", follower: "F", enabled: true, mapping: [{ leader_joint: "l1", follower_joint: "f1", gain: 2, offset: 4, invert: true }] };
    const s = swapPairing(p).pairing!;
    expect(s).toMatchObject({ leader: "F", follower: "L" });
    const there = teleopFollow(p.mapping, LEADER, FOLLOWER, { l1: 10 }).targets.f1;
    const back = teleopFollow(s.mapping, FOLLOWER, LEADER, { f1: there }).targets.l1;
    expect(back).toBeCloseTo(10, 9);
    expect(swapPairing({ ...p, mapping: [{ ...p.mapping[0], gain: 0 }] }).error).toMatch(/gain 0/);
  });
});

// ------------------------------------------------------------------ the tools, headless through docEngine

function bar(id: string, len: number, y0: number): BodyView {
  const bore = (name: string, x: number): BodyView["faces"][number] => ({ ref: `face:${id}.${name}`, type: "cylinder", area: 10, origin: [x, y0 + 5, 0], normal: [0, 1, 0], axis: { origin: [x, y0, 0], dir: [0, 1, 0] }, radius: 3 });
  return { id, name: id, volume: len * 100, bbox: { min: [-10, y0, -10], max: [len + 10, y0 + 10, 10] }, faces: [bore("near", 0), bore("far", len)], edges: [], mesh: { positions: [], indices: [] } };
}

interface Host extends DocHost { working: Document; ops: Op[]; inverses: Op[] }
function makeHost(): Host {
  let n = 0;
  const ps = (id: string, name: string) => ({ id, name, order: id, kind: { type: "part_studio" as const, variables: {}, features: {} } });
  const h: Host = {
    working: { id: "d", name: "Arms", units: "mm", tabs: { base: ps("base", "Base"), upper: ps("upper", "Upper"), fore: ps("fore", "Fore") } },
    ops: [],
    inverses: [],
    doc: () => h.working,
    async apply(op) {
      const r = JSON.parse(gc.doc_apply(JSON.stringify(h.working), JSON.stringify(op)));
      if (r.error) return { ok: false, error: r.error };
      h.working = r.doc;
      h.ops.push(op);
      h.inverses.push(r.inverse);
      return { ok: true };
    },
    async regenTab(tab): Promise<RegenView> {
      return { bodies: [tab === "base" ? bar("base", 50, 0) : tab === "upper" ? bar("upper", 100, 10) : bar("fore", 80, 20)], features: {} };
    },
    orderKeyBetween: (a, b) => gc.order_key_between(a ?? "", b ?? ""),
    newId: (p) => `${p}${++n}`,
    assembly: {
      solve: (asm) => JSON.parse(gc.assembly_solve(JSON.stringify(asm))) as AssemblySolve,
      animate: (asm, mate, value, dof) => JSON.parse(dof ? gc.assembly_animate_dof(JSON.stringify(asm), mate, dof, value) : gc.assembly_animate(JSON.stringify(asm), mate, value)) as AssemblySolve,
      drive: (asm, drives) => JSON.parse(gc.assembly_drive(JSON.stringify(asm), JSON.stringify(drives))) as AssemblySolve,
    },
  };
  return h;
}
const runner = (h: Host) => {
  const tools = createDocEngine(h).tools();
  return (name: string, args: unknown): Promise<ToolResult> => runTool(h, tools.find((t) => t.name === name)!, args);
};

/** Two arms of two joints each: shoulder_pan (±110°) and gripper (leader 0…45°, follower −10…100°). */
async function twoArms() {
  const h = makeHost();
  const run = runner(h);
  const arm = async (name: string, grip: [number, number]) => {
    const tab = ((await run("create_tab", { type: "assembly", name })).tab as { id: string }).id;
    for (const [ps, n] of [["Base", "Base"], ["Upper", "Upper"], ["Fore", "Fore"]]) expect((await run("insert_instance", { tab, part_studio: ps, name: n })).ok).toBe(true);
    expect((await run("add_mate", { tab, kind: "revolute", name: "shoulder_pan", a: { instance: "Base", ref: "face:base.far" }, b: { instance: "Upper", ref: "face:upper.near" }, limits: { min: -110, max: 110 } })).ok).toBe(true);
    expect((await run("add_mate", { tab, kind: "revolute", name: "gripper", a: { instance: "Upper", ref: "face:upper.far" }, b: { instance: "Fore", ref: "face:fore.near" }, limits: { min: grip[0], max: grip[1] } })).ok).toBe(true);
    return tab;
  };
  const leader = await arm("SO-101 Leader", [0, 45]);
  const follower = await arm("SO-101 Follower", [-10, 100]);
  return { h, run, leader, follower };
}
const joints = async (run: ReturnType<typeof runner>, tab: string) => Object.fromEntries(((await run("list_poses", { tab })).joints as { name: string; value: number }[]).map((j) => [j.name, j.value]));

describe("teleop tools through docEngine", () => {
  it("create → drive → calibrate → record → swap → delete, every change one op with an exact inverse", async () => {
    const { h, run, leader, follower } = await twoArms();
    // Errors name the cause and the fix.
    expect((await run("drive_leader", { joints: { shoulder_pan: 1 } })).error).toMatch(/no teleoperation pairing yet.*create_teleop_pairing/);
    expect((await run("create_teleop_pairing", { leader: "SO-101 Leader", follower: "Nope" })).error).toMatch(/follower: .*SO-101 Follower/);

    const before = h.working;
    const c = await run("create_teleop_pairing", { leader: "SO-101 Leader", follower: "SO-101 Follower" });
    expect(c.ok, String(c.error)).toBe(true);
    expect([...(c.pairing as { mapping: { leader_joint: string }[] }).mapping].sort((a, b) => b.leader_joint.localeCompare(a.leader_joint))).toEqual([
      { leader_joint: "shoulder_pan", follower_joint: "shoulder_pan", gain: 1, offset: 0 },
      { leader_joint: "gripper", follower_joint: "gripper", gain: expect.closeTo(110 / 45, 6), offset: expect.closeTo(-10, 6) },
    ]);
    // One set_entry on the leader tab, and its inverse removes it exactly.
    expect(h.ops.at(-1)).toMatchObject({ op: "set_entry", tab: leader, collection: TELEOP });
    const undone = JSON.parse(gc.doc_apply(JSON.stringify(h.working), JSON.stringify(h.inverses.at(-1)))).doc;
    expect(undone).toEqual(before);
    expect((await run("create_teleop_pairing", { leader: "SO-101 Leader", follower: "SO-101 Follower" })).error).toMatch(/already drives/);

    // Drive: the follower takes gain × leader + offset, the clamp is reported, nothing is saved without apply.
    const n0 = h.ops.length;
    const d = await run("drive_leader", { joints: { shoulder_pan: 30, gripper: 40 } });
    expect(d.ok, String(d.error)).toBe(true);
    expect(h.ops.length).toBe(n0);
    const rows = d.follow as { joint: string; leader: number; gain: number; offset: number; invert?: boolean; target: number; value: number; raw: number }[];
    for (const r of rows) {
      expect(Math.abs(r.target - (r.invert ? -r.gain : r.gain) * r.leader - r.offset)).toBeLessThan(1e-6);
      expect(Math.abs(r.value - r.target)).toBeLessThan(1e-6);
    }
    expect((d.follower as Record<string, number>).shoulder_pan).toBeCloseTo(30, 6);
    expect((d.follower as Record<string, number>).gripper).toBeCloseTo((110 / 45) * 40 - 10, 6);
    expect(d.follower_pose).toHaveProperty("Upper");
    // Unknown joint and a leader target past its limit.
    expect((await run("drive_leader", { joints: { wrist: 3 } })).error).toMatch(/no joint "wrist"; its joints: (gripper, shoulder_pan|shoulder_pan, gripper)/);
    const over = await run("drive_leader", { joints: { gripper: 60 } });
    expect(over.clamps).toEqual([expect.objectContaining({ arm: "leader", joint: "gripper", got: 45, limit: "max" })]);

    // A follower clamp: an offset that pushes shoulder_pan past 110.
    expect((await run("set_teleop_mapping", { joints: [{ leader_joint: "shoulder_pan", offset: 100 }] })).ok).toBe(true);
    const cl = await run("drive_leader", { joints: { shoulder_pan: 20 }, apply: true });
    expect(cl.ok, String(cl.error)).toBe(true);
    expect(cl.clamps).toEqual([expect.objectContaining({ arm: "follower", joint: "shoulder_pan", wanted: expect.closeTo(120, 6), got: 110, limit: "max" })]);
    expect((await joints(run, follower)).shoulder_pan).toBeCloseTo(110, 6);
    expect((await joints(run, leader)).shoulder_pan).toBeCloseTo(20, 6);
    // apply: both arms in one change, undone exactly.
    const last = h.ops.at(-1)!;
    expect(last.op).toBe("batch");
    expect(new Set((last as { ops: { tab: string }[] }).ops.map((o) => o.tab))).toEqual(new Set([leader, follower]));

    // Calibrate at a matching pose: both arms "at rest" (saved poses named Rest).
    await run("set_joints", { tab: leader, joints: { shoulder_pan: 5, gripper: 0 } });
    await run("save_pose", { tab: leader, name: "Rest" });
    await run("set_joints", { tab: follower, joints: { shoulder_pan: -2, gripper: -10 } });
    await run("save_pose", { tab: follower, name: "Rest" });
    const cal = await run("calibrate_teleop", { method: "offset_at_pose", leader_pose: "Rest", follower_pose: "Rest" });
    expect(cal.ok, String(cal.error)).toBe(true);
    const m1 = (cal.pairing as { mapping: { leader_joint: string; offset: number; gain: number }[]; calibration: { method: string; poses: { leader_pose: string }[] } });
    expect(m1.mapping.find((m) => m.leader_joint === "shoulder_pan")!.offset).toBeCloseTo(-7, 6);
    expect(m1.mapping.find((m) => m.leader_joint === "gripper")!.offset).toBeCloseTo(-10, 6);
    expect(m1.calibration.method).toBe("offset_at_pose");
    expect(m1.calibration.poses[0].leader_pose).toBe("Rest");
    const p1 = teleopPairings(h.working)[0];
    // Two points: the leader at 0 and 40, the follower mirrored (0 and −40) → inverted, gain 1.
    const two = await run("calibrate_teleop", { method: "two_point", joints: ["shoulder_pan"], poses: [{ leader: { shoulder_pan: 0 }, follower: { shoulder_pan: 0 } }, { leader: { shoulder_pan: 40 }, follower: { shoulder_pan: -40 } }] });
    expect(two.ok, String(two.error)).toBe(true);
    expect((two.pairing as { mapping: { leader_joint: string }[] }).mapping.find((m) => m.leader_joint === "shoulder_pan")).toEqual({ leader_joint: "shoulder_pan", follower_joint: "shoulder_pan", gain: 1, offset: 0, invert: true });
    // The calibration is one op whose inverse brings back the offset-at-pose mapping.
    const inv = h.inverses.at(-1)!;
    const back = JSON.parse(gc.doc_apply(JSON.stringify(h.working), JSON.stringify(inv))).doc as Document;
    expect(teleopPairings(back)[0]).toEqual(p1);
    const ranges = await run("calibrate_teleop", { method: "ranges", joints: ["gripper"] });
    expect(ranges.ok).toBe(true);

    // State.
    const st = await run("get_teleop_state", {});
    expect(st.status).toBe("following");
    expect((st.joints as unknown[]).length).toBe(2);

    // Record: three leader frames become a follower trajectory.
    const rec = await run("record_teleop", { frames: [{ joints: { shoulder_pan: 0 } }, { joints: { shoulder_pan: 30, gripper: 20 }, hold: 0.5 }, { joints: { gripper: 45 } }] });
    expect(rec.ok, String(rec.error)).toBe(true);
    const traj = Object.values((h.working.tabs[follower].kind as { collections: Record<string, Record<string, { keyframes: { values: Record<string, number>; hold?: number }[] }>> }).collections.trajectories)[0];
    const fj = teleopJoints(assemblyData((h.working.tabs[follower].kind as { collections: Record<string, Record<string, unknown>> }).collections));
    const pan = fj.find((j) => j.name === "shoulder_pan")!.id;
    expect(traj.keyframes.map((k) => k.values[pan])).toEqual([0, -30, -30]);
    expect(traj.keyframes[1].hold).toBe(0.5);

    // Off: the reason comes back.
    expect((await run("set_teleop_mapping", { enabled: false })).ok).toBe(true);
    expect((await run("drive_leader", { joints: { shoulder_pan: 1 } })).error).toMatch(/The pairing is off/);
    // Swap: the entry moves to the new leader tab in one change.
    const sw = await run("set_teleop_mapping", { swap: true, enabled: true });
    expect(sw.ok, String(sw.error)).toBe(true);
    expect(teleopPairings(h.working)[0]).toMatchObject({ leader: follower, follower: leader });
    // Delete: refused without the user's go-ahead, then gone.
    const del = await run("delete_teleop_pairing", { confirmed: true });
    expect(del.ok, String(del.error)).toBe(true);
    expect(teleopPairings(h.working)).toEqual([]);
  });

  it("says why when the follower tab is gone", async () => {
    const { h, run, follower } = await twoArms();
    await run("create_teleop_pairing", { leader: "SO-101 Leader", follower: "SO-101 Follower" });
    await h.apply({ op: "delete_tab", tab: follower }, { kind: "other", label: "x" });
    expect(teleopBlocked(h.working, teleopPairings(h.working)[0])).toMatch(/follower tab is gone/);
    expect((await run("drive_leader", { joints: { shoulder_pan: 1 } })).error).toMatch(/follower tab is gone/);
  });

  it("the app's path (kernelContext + followLeader) gives the tool's follower values", async () => {
    const { h, run, leader, follower } = await twoArms();
    await run("create_teleop_pairing", { leader: "SO-101 Leader", follower: "SO-101 Follower" });
    const tool = await run("drive_leader", { joints: { shoulder_pan: -25, gripper: 10 } });
    const p = teleopPairings(h.working)[0];
    const data = (t: string) => assemblyData((h.working.tabs[t].kind as { collections: Record<string, Record<string, unknown>> }).collections);
    const k = kernelContext(h.assembly!);
    const LJ = teleopJoints(data(leader));
    const lv = Object.fromEntries(LJ.map((j) => [j.id, j.name === "shoulder_pan" ? -25 : 10]));
    const { outcome } = followLeader(k, p, LJ, data(follower), lv);
    const FJ = teleopJoints(data(follower));
    for (const j of FJ) expect(Math.abs(outcome.after[j.id] - (tool.follower as Record<string, number>)[j.name])).toBeLessThan(1e-6);
  });

  it("pairing ops are one entry on the leader; replacing across tabs is a delete and a set", () => {
    const p: TeleopPairing = { id: "p", name: "x", leader: "L", follower: "F", enabled: true, mapping: [] };
    expect(pairingOp(p, null)).toEqual({ op: "set_entry", tab: "L", collection: TELEOP, id: "p", value: null });
    expect(replacePairingOps(p, { ...p, leader: "F", follower: "L" }).map((o) => (o as { tab: string }).tab)).toEqual(["L", "F"]);
  });
});
