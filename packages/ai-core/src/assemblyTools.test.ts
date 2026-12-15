/**
 * The agents' assembly path against the app's rules (R5F-01…06): connectors
 * an agent makes are the frames the shared resolver finds again, they follow
 * a design change, older recipes are repaired, joints are driven with the
 * others held and land exactly, poses, rigid groups and the interference
 * ignore list. Real gc-assembly (wasm); toy geometry.
 */
import * as gc from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import type { AssemblySolve, Connector } from "./assembly";
import { resolveAttach } from "./connectorAttach";
import { createDocEngine, type DocHost } from "./docEngine";
import { runTool, type ToolResult } from "./engine";
import { docApply, loadWasm } from "./testing/wasmHost";
import type { BodyView, Document, Op, RegenView } from "./types";

type V3 = [number, number, number];

/** A circle of radius r about `axis` through `c`, as an edge polyline. */
function ring(c: V3, r: number, axis: "x" | "y" | "z"): Float32Array {
  const pts: number[] = [];
  for (let k = 0; k <= 32; k++) {
    const t = (k / 32) * Math.PI * 2, u = r * Math.cos(t), v = r * Math.sin(t);
    pts.push(...(axis === "z" ? [c[0] + u, c[1] + v, c[2]] : axis === "y" ? [c[0] + u, c[1], c[2] + v] : [c[0], c[1] + u, c[2] + v]));
  }
  return new Float32Array(pts);
}

/**
 * A link: a bar along +X of `len` with a bore (axis Y) at each end, the far one at x = len. Faces: the bores
 * (cylinders), the side faces ±Y (planes).
 */
function link(id: string, len: number, y0 = 0): BodyView {
  const bore = (name: string, x: number): BodyView["faces"][number] => ({ ref: `face:${id}.${name}`, type: "cylinder", area: 10, origin: [x, y0 + 5, 0], normal: [0, 1, 0], axis: { origin: [x, y0, 0], dir: [0, 1, 0] }, radius: 3 });
  return {
    id, name: id, volume: len * 100, bbox: { min: [-10, y0, -10], max: [len + 10, y0 + 10, 10] },
    faces: [
      bore("near", 0), bore("far", len),
      { ref: `face:${id}.front`, type: "plane", area: 100, origin: [len / 2, y0, 0], normal: [0, -1, 0] },
      { ref: `face:${id}.back`, type: "plane", area: 100, origin: [len / 2, y0 + 10, 0], normal: [0, 1, 0] },
    ],
    edges: [{ ref: `edge:${id}.far|${id}.back`, points: ring([len, y0 + 10, 0], 3, "y") }],
    mesh: { positions: [], indices: [] },
  };
}

function testDoc(): Document {
  const ps = (id: string, name: string) => ({ id, name, order: id, kind: { type: "part_studio" as const, variables: {}, features: {} } });
  return { id: "d", name: "Arm", units: "mm", variables: { l_upper: "100 mm" }, tabs: { base: ps("base", "Base"), upper: ps("upper", "Upper"), fore: ps("fore", "Fore") } };
}

interface Host extends DocHost {
  working: Document;
  ops: Op[];
}

function makeHost(): Host {
  let n = 0;
  const h: Host = {
    working: testDoc(),
    ops: [],
    doc: () => h.working,
    async apply(op) {
      h.working = docApply(h.working, op);
      h.ops.push(op);
      return { ok: true };
    },
    async regenTab(tab): Promise<RegenView> {
      const upper = Number.parseFloat(h.working.variables?.l_upper ?? "100");
      const body = tab === "base" ? link("base", 50) : tab === "upper" ? link("upper", upper, 10) : link("fore", 80, 20);
      return { bodies: [body], features: {} };
    },
    orderKeyBetween: (a, b) => gc.order_key_between(a ?? "", b ?? ""),
    newId: (p) => `${p}${++n}`,
    assembly: {
      solve: (asm) => JSON.parse(gc.assembly_solve(JSON.stringify(asm))) as AssemblySolve,
      animate: (asm, mate, value, dof) => JSON.parse(dof ? gc.assembly_animate_dof(JSON.stringify(asm), mate, dof, value) : gc.assembly_animate(JSON.stringify(asm), mate, value)) as AssemblySolve,
      drive: (asm, drives) => JSON.parse(gc.assembly_drive(JSON.stringify(asm), JSON.stringify(drives))) as AssemblySolve,
    },
    interference: async (_m, pairs) => pairs.map(([a, b]) => ({ a, b, volume: 5 })),
  };
  return h;
}

const runner = (h: Host) => {
  const tools = createDocEngine(h).tools();
  return (name: string, args: unknown): Promise<ToolResult> => runTool(h, tools.find((t) => t.name === name)!, args);
};

const asmData = (h: Host) => (Object.values(h.working.tabs).find((t) => t.kind.type === "assembly")!.kind as { collections: Record<string, Record<string, unknown>> }).collections;

/** An arm: base fixed, J1 base.far → upper.near, J2 upper.far → fore.near, both revolute with limits; the links offset in Y so the bores face each other. */
async function arm() {
  const h = makeHost();
  const run = runner(h);
  const tab = ((await run("create_tab", { type: "assembly", name: "Arm" })).tab as { id: string }).id;
  for (const [ps, name] of [["Base", "Base"], ["Upper", "Upper arm"], ["Fore", "Forearm"]]) expect((await run("insert_instance", { tab, part_studio: ps, name })).ok).toBe(true);
  const j1 = await run("add_mate", { tab, kind: "revolute", name: "J1", a: { instance: "Base", ref: "face:base.far" }, b: { instance: "Upper arm", ref: "face:upper.near" }, limits: { min: -170, max: 170 } });
  expect(j1.ok, String(j1.error)).toBe(true);
  const j2 = await run("add_mate", { tab, kind: "revolute", name: "J2", a: { instance: "Upper arm", ref: "face:upper.far" }, b: { instance: "Forearm", ref: "face:fore.near" }, limits: { min: -150, max: 150 } });
  expect(j2.ok, String(j2.error)).toBe(true);
  return { h, run, tab };
}

const values = async (run: ReturnType<typeof runner>, tab: string) =>
  Object.fromEntries(((await run("list_poses", { tab })).joints as { name: string; value: number }[]).map((j) => [j.name, j.value]));

beforeAll(() => loadWasm());

describe("connectors round-trip (R5F-01, R5F-02)", () => {
  it("stores the face-to-face flip and the copied X, so resolving the recipe gives the stored frame exactly", async () => {
    const h = makeHost();
    const run = runner(h);
    const tab = ((await run("create_tab", { type: "assembly", name: "A" })).tab as { id: string }).id;
    await run("insert_instance", { tab, part_studio: "Base" });
    await run("insert_instance", { tab, part_studio: "Upper", rotate: [{ axis: "z", deg: 30 }] });
    // Two planar faces: b's Z is reversed to face a's; a's X is copied onto b.
    expect((await run("add_mate", { tab, kind: "fastened", a: { instance: "base", ref: "face:base.back" }, b: { instance: "upper", ref: "face:upper.front" } })).ok).toBe(true);
    const conns = Object.values(asmData(h).connectors) as (Connector & { attach: { flip?: boolean; x?: V3 } })[];
    const b = conns.find((c) => c.instance !== conns[0].instance)!;
    expect(b.attach.flip).toBe(true);
    expect(b.attach.x).toBeDefined();
    for (const c of conns) {
      const body = (await h.regenTab(c.instance === conns[0].instance ? "base" : "upper"))!.bodies[0];
      const r = resolveAttach(c, body);
      expect(r.state).toBe("ok");
      if (r.state !== "ok") continue;
      // Exactly (JSON keeps every double; only -0 comes back as 0).
      const same = (p: readonly number[], q: readonly number[]) => p.every((v, k) => v === q[k] || (v === 0 && q[k] === 0));
      expect(same(r.frame.origin, c.origin)).toBe(true);
      expect(same(r.frame.x, c.x_axis)).toBe(true);
      expect(same(r.frame.z, c.z_axis)).toBe(true);
    }
  });

  it("repairs a connector an older add_mate wrote (flip and X not recorded) without turning it", async () => {
    const { h, run, tab } = await arm();
    const c = asmData(h).connectors;
    const bId = Object.values(c as Record<string, Connector & { attach: Record<string, unknown> }>).find((x) => x.attach?.ref === "face:upper.near")!;
    // The old record: the frame as MCP used it (Z reversed, X turned), the recipe without flip or X.
    const legacy = { ...bId, z_axis: [0, -1, 0], x_axis: [0, 0, -1], attach: { ref: "face:upper.near" } };
    await h.apply({ op: "set_entry", tab, collection: "connectors", id: bId.id, value: legacy }, { kind: "other", label: "legacy" });
    const check = await run("check_connectors", { tab });
    expect(check.incomplete_recipe).toEqual(["J1 B (Upper arm)"]);
    const fixed = await run("repair_connectors", { tab });
    expect(fixed.ok).toBe(true);
    const now = asmData(h).connectors[bId.id] as Connector & { attach: { flip?: boolean; x?: V3 } };
    expect(now.attach.flip).toBe(true);
    expect(now.z_axis.map((v) => v + 0)).toEqual([0, -1, 0]);
    expect(now.x_axis.map((v) => Math.round(v * 1e9) / 1e9)).toEqual([0, 0, -1]);
    expect((await run("check_connectors", { tab })).summary).toMatch(/All 4 attached connectors match/);
  });
});

describe("design changes (R5F-04)", () => {
  it("follows connectors onto the new geometry before any assembly tool, and the solve then moves the forearm", async () => {
    const { h, run, tab } = await arm();
    const fore0 = (asmData(h).instances as Record<string, { name: string; transform: number[] }>);
    const before = Object.values(fore0).find((i) => i.name === "Forearm")!.transform[3];
    h.working = { ...h.working, variables: { l_upper: "120 mm" } };
    const stale = await run("check_connectors", { tab });
    expect(stale.stale).toHaveLength(1);
    const s = await run("solve_assembly", { tab });
    expect(s.ok).toBe(true);
    expect(s.followed_design_change).toMatchObject({ instances_moved: ["Forearm"] });
    const after = Object.values(asmData(h).instances as Record<string, { name: string; transform: number[] }>).find((i) => i.name === "Forearm")!.transform[3];
    expect(after - before).toBeCloseTo(20, 6);
    expect((await run("check_connectors", { tab })).stale).toEqual([]);
  });

  it("keeps every joint's value through the change", async () => {
    const { h, run, tab } = await arm();
    expect((await run("set_joints", { tab, joints: { J1: 40, J2: -70 } })).ok).toBe(true);
    h.working = { ...h.working, variables: { l_upper: "130 mm" } };
    const s = await run("solve_assembly", { tab });
    expect(s.followed_design_change).toBeDefined();
    const v = await values(run, tab);
    expect(v.J1).toBeCloseTo(40, 6);
    expect(v.J2).toBeCloseTo(-70, 6);
  });
});

describe("joints (R5F-03)", () => {
  it("drives one joint with the others held exactly, takes big moves within the limits, and refuses beyond them", async () => {
    const { run, tab } = await arm();
    const d1 = await run("drive_mate", { tab, mate: "J1", value: 150 });
    expect(d1.ok, String(d1.error)).toBe(true);
    expect(d1.held_drift).toBe(0);
    let v = await values(run, tab);
    expect(v.J1).toBeCloseTo(150, 6);
    expect(v.J2).toBeCloseTo(0, 6);
    expect((await run("drive_mate", { tab, mate: "J2", value: -140 })).ok).toBe(true);
    v = await values(run, tab);
    expect(v.J1).toBeCloseTo(150, 6);
    expect(v.J2).toBeCloseTo(-140, 6);
    expect((await run("drive_mate", { tab, mate: "J1", value: 171 })).error).toMatch(/limited to -170…170°/);
  });

  it("sets several joints at once and saves, lists and goes to named poses exactly", async () => {
    const { h, run, tab } = await arm();
    const s = await run("set_joints", { tab, joints: { J1: 35, J2: -55 } });
    expect(s.ok, String(s.error)).toBe(true);
    expect(s.worst_error).toBeLessThan(1e-6);
    expect((await run("save_pose", { tab, name: "Reach" })).ok).toBe(true);
    expect((await run("save_pose", { tab, name: "Fold", joints: { J1: -45, J2: 80 } })).ok).toBe(true);
    const poses = (await run("list_poses", { tab })).poses as { name: string; joints: Record<string, number> }[];
    expect(poses.map((p) => p.name)).toEqual(["Reach", "Fold"]);
    expect(poses[0].joints).toEqual({ J1: 35, J2: -55 });
    // Saving did not move anything.
    expect(await values(run, tab)).toEqual({ J1: 35, J2: -55 });
    expect((await run("go_to_pose", { tab, pose: "Fold" })).ok).toBe(true);
    expect(await values(run, tab)).toEqual({ J1: -45, J2: 80 });
    expect((await run("go_to_pose", { tab, pose: "Reach" })).ok).toBe(true);
    expect(await values(run, tab)).toEqual({ J1: 35, J2: -55 });
    // Stored as the Joints panel stores them.
    const stored = Object.values(asmData(h).poses as Record<string, { name: string; values: Record<string, number>; order: string }>);
    expect(stored.every((p) => typeof p.order === "string" && Object.keys(p.values).length === 2)).toBe(true);
  });
});

describe("animations", () => {
  it("makes a trajectory from poses and joint values, as the Trajectory panel stores it, and lists and deletes it", async () => {
    const { h, run, tab } = await arm();
    expect((await run("save_pose", { tab, name: "Fold", joints: { J1: -45, J2: 80 } })).ok).toBe(true);
    const made = await run("create_animation", { tab, name: "Wave", steps: [{ joints: { J1: 0, J2: 0 } }, { pose: "Fold", hold_s: 0.5 }, { joints: { J2: 20 } }], speed_deg_s: 90 });
    expect(made.ok, String(made.error)).toBe(true);
    const stored = Object.values(asmData(h).trajectories as Record<string, { name: string; speed: number; keyframes: { values: Record<string, number>; pose?: string; hold?: number }[] }>);
    expect(stored).toHaveLength(1);
    const ids = Object.fromEntries(Object.values(asmData(h).mates as Record<string, { id: string; name: string }>).map((m) => [m.name, m.id]));
    expect(stored[0].speed).toBe(90);
    expect(stored[0].keyframes.map((k) => [k.values[ids.J1], k.values[ids.J2]])).toEqual([[0, 0], [-45, 80], [-45, 20]]);
    expect(stored[0].keyframes[1].pose).toBeTruthy();
    expect(stored[0].keyframes[1].hold).toBe(0.5);
    // 0→Fold: J2 moves 80° at 90°/s eased (×1.5) = 1.333 s, a 0.5 s hold, then J2 60° = 1 s.
    expect((made.animation as { duration_s: number }).duration_s).toBeCloseTo(80 * 1.5 / 90 + 0.5 + 60 * 1.5 / 90, 6);
    // The same name replaces it; the joints did not move.
    expect((await run("create_animation", { tab, name: "wave", steps: [{ joints: { J1: 10 } }, { joints: { J1: 20 } }] })).ok).toBe(true);
    const list = (await run("list_animations", { tab })).animations as { name: string; steps: unknown[] }[];
    expect(list.map((a) => [a.name, a.steps.length])).toEqual([["Wave", 2]]);
    expect(await values(run, tab)).toEqual({ J1: 0, J2: 0 });
    expect((await run("create_animation", { tab, name: "Bad", steps: [{ joints: { J1: 10 } }, { joints: { J1: 200 } }] })).error).toMatch(/J1 is limited to -170…170°/);
    expect((await run("create_animation", { tab, name: "Bad", steps: [{ pose: "Nope" }, { joints: { J1: 1 } }] })).error).toMatch(/steps\[0\]\.pose/);
    expect((await run("delete_animation", { tab, animation: "Wave", confirmed: true })).ok).toBe(true);
    expect((await run("list_animations", { tab })).animations).toEqual([]);
  });
});

describe("rigid groups and interference (R5F-05, R5F-06, R5F-27)", () => {
  it("makes, edits and dissolves groups, warning about a member that touches no other", async () => {
    const h = makeHost();
    const run = runner(h);
    const tab = ((await run("create_tab", { type: "assembly", name: "A" })).tab as { id: string }).id;
    await run("insert_instance", { tab, part_studio: "Base" });
    await run("insert_instance", { tab, part_studio: "Upper" });
    await run("insert_instance", { tab, part_studio: "Fore", position: [500, 0, 0] });
    const g = await run("create_rigid_group", { tab, instances: ["base", "upper", "fore"], name: "Link 1" });
    expect(g.ok).toBe(true);
    expect(g.warning).toMatch(/^fore touches no other member/);
    expect((await run("edit_rigid_group", { tab, group: "Link 1", remove: ["fore"] })).ok).toBe(true);
    expect((asmData(h).groups as Record<string, { instances: string[] }>)[Object.keys(asmData(h).groups)[0]].instances).toHaveLength(2);
    expect((await run("dissolve_rigid_group", { tab, groups: ["Link 1"] })).ok).toBe(true);
    expect(Object.keys(asmData(h).groups ?? {})).toHaveLength(0);
  });

  it("skips pairs inside one link and pairs set aside, which persist in the document", async () => {
    const h = makeHost();
    const run = runner(h);
    const tab = ((await run("create_tab", { type: "assembly", name: "A" })).tab as { id: string }).id;
    await run("insert_instance", { tab, part_studio: "Base" });
    await run("insert_instance", { tab, part_studio: "Upper", position: [0, -5, 0] });
    await run("insert_instance", { tab, part_studio: "Fore", position: [0, -15, 0] });
    const all = await run("check_interference", { tab });
    expect(all.interferences).toHaveLength(3);
    await run("create_rigid_group", { tab, instances: ["base", "upper"] });
    const grouped = await run("check_interference", { tab });
    expect(grouped.skipped).toMatchObject({ same_link: 1 });
    expect((await run("ignore_interference", { tab, pairs: [["upper", "fore"]], note: "press fit" })).ok).toBe(true);
    expect(Object.keys(asmData(h).interference_ignores)).toHaveLength(1);
    const left = await run("check_interference", { tab });
    expect(left.interferences).toEqual([{ a: "base", b: "fore", volume_mm3: 5 }]);
    expect((await run("unignore_interference", { tab, all: true })).ok).toBe(true);
    expect((await run("check_interference", { tab })).interferences).toHaveLength(2);
  });
});

describe("as-built mates (parts modelled in place)", () => {
  it("joins coaxial bores where they are: nothing moves, the joint reads 0, and b's connector stays on its own face", async () => {
    const h = makeHost();
    const run = runner(h);
    const tab = ((await run("create_tab", { type: "assembly", name: "A" })).tab as { id: string }).id;
    await run("insert_instance", { tab, part_studio: "Base" });
    await run("insert_instance", { tab, part_studio: "Upper", position: [50, 0, 0] });
    const before = JSON.stringify(asmData(h).instances);
    const m = await run("add_mate", { tab, kind: "revolute", name: "J1", as_built: true, a: { instance: "base", ref: "face:base.far" }, b: { instance: "upper", ref: "face:upper.near" }, limits: { min: -90, max: 90 } });
    expect(m.ok, String(m.error)).toBe(true);
    expect(m.moved).toBeUndefined();
    expect(JSON.stringify(asmData(h).instances)).toBe(before);
    expect((m.mate as { values: { rz: number } }).values.rz).toBeCloseTo(0, 9);
    const b = Object.values(asmData(h).connectors as Record<string, Connector & { attach?: { ref: string; offset?: number[]; x?: number[] } }>).find((c) => c.attach?.ref === "face:upper.near")!;
    // The bore's own centre is 10 mm further along the axis than base's: kept as an offset in the recipe.
    expect(b.attach!.offset).toEqual([0, 0, -10]);
    expect((await run("check_connectors", { tab })).summary).toMatch(/All 2 attached connectors match/);
    expect((await run("add_mate", { tab, kind: "revolute", as_built: true, angle: 5, a: { instance: "base", ref: "face:base.far" }, b: { instance: "upper", ref: "face:upper.near" } })).error).toMatch(/leave out offset, angle and flip/);
  });
});

describe("fix and unfix", () => {
  it("fixes and unfixes instances, one change each", async () => {
    const { h, run, tab } = await arm();
    const n = h.ops.length;
    expect((await run("fix_instances", { tab, instances: ["Upper arm", "Forearm"] })).ok).toBe(true);
    const inst = Object.values(asmData(h).instances as Record<string, { name: string; fixed: boolean }>);
    expect(inst.filter((i) => i.fixed).map((i) => i.name).sort()).toEqual(["Base", "Forearm", "Upper arm"]);
    expect((await run("fix_instances", { tab, instances: ["Forearm"], fixed: false })).ok).toBe(true);
    expect(Object.values(asmData(h).instances as Record<string, { name: string; fixed: boolean }>).find((i) => i.name === "Forearm")!.fixed).toBe(false);
    expect(h.ops.length).toBe(n + 2);
  });
});

describe("instances by name and delete_instance", () => {
  it("refuses a name two live instances share, and takes the live one when the other is suppressed", async () => {
    const { h, run, tab } = await arm();
    const fore = Object.values(asmData(h).instances).find((i) => (i as { name: string }).name === "Forearm") as Record<string, unknown>;
    await h.apply({ op: "set_entry", tab, collection: "instances", id: "dup", value: { ...fore, id: "dup" } } as Op, { kind: "other", label: "test" });
    const r = await run("add_mate", { tab, kind: "fastened", a: { instance: "Base", ref: "face:base.back" }, b: { instance: "Forearm", ref: "face:fore.front" } });
    expect(r.ok).toBe(false);
    expect(String(r.error)).toMatch(/2 instances are named "Forearm".*dup/);
    await h.apply({ op: "set_entry", tab, collection: "instances", id: "dup", value: { ...fore, id: "dup", suppressed: true } } as Op, { kind: "other", label: "test" });
    const ok = await run("delete_instance", { tab, instances: ["Forearm"], confirmed: true });
    expect(ok.ok, String(ok.error)).toBe(true);
    expect((ok.deleted as { id: string }[])[0].id).toBe(fore.id);
  });

  it("deletes an instance with its connectors, mates and relations in one step", async () => {
    const { h, run, tab } = await arm();
    const before = h.ops.length;
    const r = await run("delete_instance", { tab, instances: ["Upper arm"], confirmed: true });
    expect(r.ok, String(r.error)).toBe(true);
    expect(h.ops.length).toBe(before + 1);
    expect(r.mates_deleted).toEqual(expect.arrayContaining(["J1", "J2"]));
    const d = asmData(h);
    expect(Object.values(d.instances).map((i) => (i as { name: string }).name)).not.toContain("Upper arm");
    expect(Object.keys(d.mates ?? {})).toHaveLength(0);
    expect(Object.values(d.connectors ?? {}).every((c) => (c as Connector).instance !== "upper")).toBe(true);
  });
});
