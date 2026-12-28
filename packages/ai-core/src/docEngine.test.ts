/**
 * The document tools on a wasm-backed host: gc-core applies the ops,
 * gc-assembly solves, gc-bom generates. Parts are toy boxes, so these tests
 * are about the tools' rules (validation, one op per call, refusals that
 * change nothing), not about B-rep geometry; the MCP live run covers that.
 */
import * as gc from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import type { AssemblySolve } from "./assembly";
import type { Bom } from "./bom";
import { createDocEngine, type DocHost, type DrawingDoc } from "./docEngine";
import { runTool, type ToolResult } from "./engine";
import { docApply, loadWasm } from "./testing/wasmHost";
import type { BodyView, Document, Op, RegenView } from "./types";

/** A box part: faces named face:<id>.<side> with centroids and outward normals. */
function box(id: string, name: string, s: [number, number, number]): BodyView {
  const [x, y, z] = s;
  const f = (side: string, origin: [number, number, number], normal: [number, number, number]) => ({ ref: `face:${id}.${side}`, type: "plane", area: 1, origin, normal });
  return {
    id, name, edges: [], volume: x * y * z, bbox: { min: [0, 0, 0], max: [x, y, z] },
    faces: [f("top", [x / 2, y / 2, z], [0, 0, 1]), f("bottom", [x / 2, y / 2, 0], [0, 0, -1]), f("right", [x, y / 2, z / 2], [1, 0, 0])],
  };
}

function testDoc(): Document {
  return {
    id: "d1", name: "Doc", units: "mm",
    tabs: {
      ps1: { id: "ps1", name: "Block", order: "a", kind: { type: "part_studio", variables: {}, features: {}, collections: { parts: { b1: { name: "Block", material: "Steel" } } } } },
      ps2: { id: "ps2", name: "Lid", order: "b", kind: { type: "part_studio", variables: {}, features: {}, configurations: { Thin: { t: "2 mm" } } } },
    },
  };
}

interface TestDocHost extends DocHost {
  working: Document;
  ops: Op[];
  labels: string[];
}

function docHost(): TestDocHost {
  let n = 0;
  const h: TestDocHost = {
    working: testDoc(),
    ops: [],
    labels: [],
    doc: () => h.working,
    async apply(op, change) {
      try {
        h.working = docApply(h.working, op);
      } catch (e) {
        return { ok: false, error: String(e) };
      }
      h.ops.push(op);
      h.labels.push(change.label);
      return { ok: true };
    },
    async regenTab(tab, cfg): Promise<RegenView> {
      const body = tab === "ps1" ? box("b1", "Part 1", [100, 60, 20]) : box("b2", "Part 1", [40, 40, cfg === "Thin" ? 2 : 10]);
      return { bodies: [body], features: {} };
    },
    orderKeyBetween: (a, b) => gc.order_key_between(a ?? "", b ?? ""),
    newId: (p) => `${p}_${++n}`,
    assembly: {
      solve: (asm) => JSON.parse(gc.assembly_solve(JSON.stringify(asm))) as AssemblySolve,
      animate: (asm, mate, value, dof) => JSON.parse(dof ? gc.assembly_animate_dof(JSON.stringify(asm), mate, dof, value) : gc.assembly_animate(JSON.stringify(asm), mate, value)) as AssemblySolve,
      drive: (asm, drives) => JSON.parse(gc.assembly_drive(JSON.stringify(asm), JSON.stringify(drives))) as AssemblySolve,
    },
    bom: { generate: (input, options) => JSON.parse(gc.bom_generate(JSON.stringify(input), JSON.stringify(options))) as Bom },
    interference: async (_meshes, pairs) => pairs.map(([a, b]) => ({ a, b, volume: 12.5 })),
    // No allowDestructive: as over MCP, the caller's confirmed: true decides.
  };
  return h;
}

function runner(h: TestDocHost) {
  const tools = createDocEngine(h).tools();
  return (name: string, args: unknown): Promise<ToolResult> => runTool(h, tools.find((t) => t.name === name)!, args);
}

beforeAll(() => loadWasm());

describe("tabs", () => {
  it("creates, renames, moves and deletes tabs, one op each", async () => {
    const h = docHost();
    const run = runner(h);
    const asm = await run("create_tab", { type: "assembly", name: "Arm" });
    expect(asm).toMatchObject({ ok: true, tab: { name: "Arm", type: "assembly" } });
    expect((await run("create_tab", { type: "assembly", name: "arm" })).error).toMatch(/already a tab/);
    expect((await run("create_tab", { type: "part_studio" })).tab).toMatchObject({ name: "Component 1" });
    expect((await run("rename_tab", { tab: "Component 1", name: "Motor" })).ok).toBe(true);
    expect((await run("move_tab", { tab: "Motor", before: "Block" })).ok).toBe(true);
    const names = Object.values(h.working.tabs).sort((a, b) => (a.order < b.order ? -1 : 1)).map((t) => t.name);
    expect(names).toEqual(["Motor", "Block", "Lid", "Arm"]);
    const gated = await run("delete_tab", { tab: "Motor" });
    expect(gated).toMatchObject({ ok: false, needs_confirmation: true });
    expect((await run("delete_tab", { tab: "Motor", confirmed: true })).ok).toBe(true);
    expect(h.ops).toHaveLength(5);
    expect((await run("list_tabs", {})).tabs).toHaveLength(3);
  });
});

describe("assemblies", () => {
  async function twoParts() {
    const h = docHost();
    const run = runner(h);
    const tab = ((await run("create_tab", { type: "assembly", name: "Asm" })).tab as { id: string }).id;
    const a = await run("insert_instance", { tab, part_studio: "Block" });
    const b = await run("insert_instance", { tab, part_studio: "Lid", configuration: "Thin", placement: "beside" });
    return { h, run, tab, a: a.instance as { id: string; name: string; fixed: boolean }, b: b.instance as { id: string; name: string; fixed: boolean; world_box_mm: { min: number[] } } };
  }

  it("inserts instances: the first fixed, at the origin by default or beside on request, configurations checked", async () => {
    const { run, tab, a, b } = await twoParts();
    // R5F-05: no position means where the Component models it.
    expect((await run("insert_instance", { tab, part_studio: "Lid" })).instance).toMatchObject({ position_mm: [0, 0, 0] });
    expect(a).toMatchObject({ name: "Block", fixed: true });
    expect(b).toMatchObject({ name: "Lid", fixed: false, configuration: "Thin" });
    expect(b.world_box_mm.min[0]).toBeGreaterThan(100);
    expect((await run("insert_instance", { tab, part_studio: "Lid", configuration: "Thick" })).error).toMatch(/no configuration "Thick"; it has Thin/);
    expect((await run("insert_instance", { tab, part_studio: "Block", part: "nope" })).error).toMatch(/no part "nope"/);
  });

  it("links a part from another document: its Component, rebuilt by that document, and mates on its faces", async () => {
    const h = docHost();
    const other: Document = {
      id: "lib", name: "Fastener library", units: "mm",
      tabs: { m3: { id: "m3", name: "Standoff", order: "a", kind: { type: "part_studio", variables: {}, features: {} } } },
    };
    const asked: string[] = [];
    h.linkedDoc = async (id) => (id === "lib" ? other : null);
    h.linkedRegen = async (doc, version, tab) => {
      asked.push(`${doc}@${version ?? "workspace"}/${tab}`);
      return { bodies: [box("s1", "Standoff", [6, 6, 12])], features: {} };
    };
    const run = runner(h);
    const tab = ((await run("create_tab", { type: "assembly", name: "Asm" })).tab as { id: string }).id;
    const base = (await run("insert_instance", { tab, part_studio: "Block" })).instance as { id: string };
    const r = await run("insert_instance", { tab, document: "lib", part_studio: "Standoff", position: [10, 10, 20] });
    expect(r).toMatchObject({ ok: true, instance: { name: "Standoff", from_document: "Fastener library", linked: "follows its main branch" } });
    const inst = Object.values((h.working.tabs[tab].kind as { collections: { instances: Record<string, { source: Record<string, unknown> }> } }).collections.instances).find((i) => i.source.document === "lib");
    expect(inst?.source).toEqual({ document: "lib", tab: "m3", part: "s1", configuration: null, version: null, document_name: "Fastener library" });
    // Its faces come from the other document's rebuild, so it mates like any part.
    const id = (r.instance as { id: string }).id;
    const m = await run("add_mate", { tab, kind: "fastened", name: "Seat", a: { instance: base.id, ref: "face:b1.top" }, b: { instance: id, ref: "face:s1.bottom" } });
    expect(m).toMatchObject({ ok: true });
    expect(asked.every((a) => a === "lib@workspace/m3")).toBe(true);
    expect((await run("insert_instance", { tab, document: "nope", part_studio: "Standoff" })).error).toMatch(/can't be opened/);
    delete h.linkedRegen;
    expect((await run("insert_instance", { tab, document: "lib", part_studio: "Standoff" })).error).toMatch(/can't be inserted here/);
  });

  it("get_relations: how two instances sit in assembly coordinates, before and after a mate", async () => {
    const { run, tab, a, b } = await twoParts();
    const apart = await run("get_relations", { tab, a: "Block", b: b.name });
    expect(apart).toMatchObject({ ok: true, frame: "assembly coordinates, mm", relation: { a: "Block", b: "Lid", a_id: a.id, b_id: b.id } });
    expect((apart.relation as { note: string }).note).toMatch(/^Lid is (directly )?to the right of Block \(\+X\)/);
    await run("add_mate", { tab, kind: "fastened", a: { instance: a.id, ref: "face:b1.top" }, b: { instance: b.name, ref: "face:b2.bottom" } });
    const on = await run("get_relations", { tab, a: "Block", b: b.id });
    expect((on.relation as { note: string }).note).toMatch(/^Lid is directly above Block \(\+Z\), touching/);
    expect((on.relation as { facing: unknown[] }).facing[0]).toMatchObject({ a: "face:b1.top", b: "face:b2.bottom", gap_mm: 0, touching: true });
    expect(await run("get_relations", { tab, a: "Block" })).toMatchObject({ ok: true, nearest: [{ a: "Block", b: "Lid" }] });
    expect((await run("get_relations", { tab })).relations).toHaveLength(1);
    expect((await run("get_relations", { tab, a: "Blok" })).error).toMatch(/no instance "Blok".*did you mean "Block"/);
  });

  it("mates faces face to face, keeps limits, drives within them and reports DOF", async () => {
    const { h, run, tab, a, b } = await twoParts();
    const ops = h.ops.length;
    const m = await run("add_mate", { tab, kind: "revolute", name: "Hinge", a: { instance: a.id, ref: "face:b1.top" }, b: { instance: b.name, ref: "face:b2.bottom" }, limits: { min: -90, max: 90 } });
    expect(m).toMatchObject({ ok: true, mate: { name: "Hinge", status: "satisfied", values: { rz: 0 } }, moved: ["Lid"], solve: { dof: 1, instance_dof: { Block: "fixed", Lid: 1 } } });
    expect(h.ops.length).toBe(ops + 1);
    const asm = await run("get_assembly", { tab });
    const lid = (asm.instances as { name: string; position_mm: number[]; z_axis: number[] }[]).find((i) => i.name === "Lid")!;
    // The lid's bottom face centre sits on the block's top face centre, upright.
    expect(lid.position_mm.map((v) => Math.round(v))).toEqual([30, 10, 20]);
    expect(lid.z_axis).toEqual([0, 0, 1]);
    const out = await run("drive_mate", { tab, mate: "Hinge", value: 120 });
    expect(out).toMatchObject({ ok: false });
    expect(out.error).toMatch(/limited to -90…90°/);
    expect(h.ops.length).toBe(ops + 1);
    expect((await run("drive_mate", { tab, mate: "Hinge", value: 45 })).ok).toBe(true);
    const solved = await run("solve_assembly", { tab });
    expect(solved).toMatchObject({ ok: true, status: "under_constrained", dof: 1 });
    expect((solved.mates as { values: { rz: number } }[])[0].values.rz).toBeCloseTo(45, 3);
  });

  it("refuses a mate the solver cannot meet, and limits that do not fit the kind", async () => {
    const { h, run, tab, a, b } = await twoParts();
    await run("add_mate", { tab, kind: "fastened", a: { instance: a.id, ref: "face:b1.top" }, b: { instance: b.id, ref: "face:b2.bottom" } });
    await run("set_instance", { tab, instance: b.id, fixed: true });
    const ops = h.ops.length;
    const bad = await run("add_mate", { tab, kind: "fastened", a: { instance: a.id, ref: "face:b1.right" }, b: { instance: b.id, ref: "face:b2.bottom" } });
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/both fixed/);
    expect((await run("add_mate", { tab, kind: "fastened", a: { instance: a.id, origin: [0, 0, 0] }, b: { instance: b.id, origin: [0, 0, 0] }, limits: { min: 0, max: 1 } })).error).toMatch(/has nothing to limit/);
    expect((await run("add_mate", { tab, kind: "fastened", a: { instance: a.id, ref: "face:b1.nope" }, b: { instance: b.id, ref: "face:b2.top" } })).error).toMatch(/has no face "face:b1.nope"/);
    expect(h.ops.length).toBe(ops);
  });

  it("couples mates with a relation, adds explode steps and lists interference", async () => {
    const { run, tab, a, b } = await twoParts();
    await run("add_mate", { tab, kind: "slider", name: "S1", a: { instance: a.id, origin: [0, 0, 0], world: true }, b: { instance: b.id, origin: [150, 0, 0], world: true } });
    expect((await run("add_relation", { tab, kind: "gear", mate_a: "S1", mate_b: "S1" })).error).toMatch(/non-zero ratio/);
    expect((await run("add_explode_step", { tab, instances: [b.id], translate: [0, 0, 50] })).ok).toBe(true);
    const i = await run("check_interference", { tab });
    expect(i).toMatchObject({ ok: true });
  });

  it("adds and deletes a Geneva drive relation without snapping", async () => {
    const { run, tab, a, b } = await twoParts();
    const c = (await run("insert_instance", { tab, part_studio: "Lid", placement: "beside" })).instance as { id: string };
    await run("add_mate", { tab, kind: "revolute", name: "Crank", a: { instance: a.id, origin: [0, 0, 0], world: true }, b: { instance: b.id, origin: [0, 0, 0], world: true } });
    await run("add_mate", { tab, kind: "revolute", name: "Wheel", a: { instance: a.id, origin: [50.8, 0, 0], world: true }, b: { instance: c.id, origin: [50.8, 0, 0], world: true } });
    const g = await run("add_relation", { tab, kind: "geneva", name: "Geneva 6", mate_a: "Crank", mate_b: "Wheel", slots: 6, phase: 180, reverse: true });
    expect(g.ok, String(g.error)).toBe(true);
    expect((g.relation as { kind: { type: string; slots: number } }).kind).toMatchObject({ type: "geneva", slots: 6 });
    const del = await run("delete_relation", { tab, relations: ["Geneva 6"], confirmed: true });
    expect(del.ok, String(del.error)).toBe(true);
    expect(del.deleted).toEqual(["Geneva 6"]);
  });
});

describe("BOM", () => {
  it("creates a BOM of an assembly with masses from materials, and sets properties", async () => {
    const h = docHost();
    const run = runner(h);
    const tab = ((await run("create_tab", { type: "assembly", name: "Asm" })).tab as { id: string }).id;
    await run("insert_instance", { tab, part_studio: "Block" });
    await run("insert_instance", { tab, part_studio: "Block" });
    await run("insert_instance", { tab, part_studio: "Lid", configuration: "Thin" });
    const bom = await run("create_bom", { assembly: "Asm" });
    expect(bom.ok).toBe(true);
    const rows = bom.rows as { name: string; qty: number; mass?: number; key: string }[];
    expect(rows.map((r) => [r.name, r.qty])).toEqual([["Block", 2], ["Lid (Thin)", 1]]);
    // 100 × 60 × 20 mm of steel: 120 cm³ × 7.85 g/cm³ = 0.942 kg.
    expect(rows[0].mass).toBeCloseTo(0.942, 3);
    const set = await run("set_bom_properties", { tab: (bom.tab as { id: string }).id, part: "Block", properties: { purchased: true, part_number: "BLK-1" } });
    expect(set.ok).toBe(true);
    const again = await run("get_bom", { tab: (bom.tab as { id: string }).id });
    expect((again.rows as Record<string, unknown>[])[0]).toMatchObject({ part_number: "BLK-1", purchased: true });
    expect((await run("set_bom_properties", { tab: (bom.tab as { id: string }).id, part: "Block", properties: { colour: "red" } })).error).toMatch(/Unknown properties colour/);
  });
});

describe("document variables (F18)", () => {
  it("sets, keeps the kind, and refuses to delete one a Component uses", async () => {
    const h = docHost();
    h.evaluate = (expr, vars) => JSON.parse(gc.expr_evaluate(expr, JSON.stringify(vars)));
    const run = runner(h);
    expect((await run("set_document_variable", { name: "teeth", value: 20, unit: "none" })).ok).toBe(true);
    expect((await run("set_document_variable", { name: "teeth", value: 60 })).ok).toBe(true);
    expect((await run("set_document_variable", { name: "pitch", value: 31 })).ok).toBe(true);
    expect(h.working.variables).toEqual({ teeth: "60", pitch: "31 mm" });
    expect(h.ops.at(-1)).toEqual({ op: "set_doc_variable", name: "pitch", expr: "31 mm" });
    // A Component that uses pitch keeps it alive; one that shadows it does not count.
    const ps = h.working.tabs.ps1.kind as { variables: Record<string, string> };
    ps.variables.half = "pitch / 2";
    expect((await run("delete_document_variable", { name: "pitch" })).error).toMatch(/used in Block/);
    expect((await run("delete_document_variable", { name: "teeth" })).ok).toBe(true);
    const list = await run("list_document_variables", {});
    expect(list.variables).toEqual([{ name: "pitch", expr: "31 mm", value: 31, dim: "length", used_by: ["Block"] }]);
  });
});

describe("sub-assemblies", () => {
  /** A Leg assembly (a block, and a lid with a connector) and a Robot assembly to put legs in. */
  async function legAndRobot() {
    const h = docHost();
    const run = runner(h);
    const leg = ((await run("create_tab", { type: "assembly", name: "Leg" })).tab as { id: string }).id;
    await run("insert_instance", { tab: leg, part_studio: "Block" });
    const lid = (await run("insert_instance", { tab: leg, part_studio: "Lid", position: [0, 0, 20] })).instance as { id: string };
    const conn = (await run("add_mate_connector", { tab: leg, instance: lid.id, ref: "face:b2.top" })).connector as { id: string };
    const robot = ((await run("create_tab", { type: "assembly", name: "Robot" })).tab as { id: string }).id;
    const base = (await run("insert_instance", { tab: robot, part_studio: "Block" })).instance as { id: string };
    return { h, run, leg, robot, lid, conn, base };
  }

  it("inserts an assembly as one instance, listing its children's connectors, and refuses A in B in A", async () => {
    const { h, run, leg, robot, lid, conn } = await legAndRobot();
    const ops = h.ops.length;
    const r = await run("insert_subassembly", { tab: robot, assembly: "Leg", placement: "beside" });
    expect(r.ok).toBe(true);
    expect(h.ops.length).toBe(ops + 1);
    const inst = r.instance as { id: string; kind: string; parts: number; child_connectors: { ref: string }[]; position_mm: number[] };
    expect(inst).toMatchObject({ kind: "assembly", assembly: "Leg", parts: 2 });
    expect(inst.child_connectors.map((c) => c.ref)).toEqual([`subconn:${lid.id}:${conn.id}`]);
    // Beside the base block (100 mm long), not on top of it.
    expect(inst.position_mm[0]).toBeGreaterThan(100);
    // One entity under instances: a set_entry, as merges expect.
    expect(h.ops.at(-1)).toMatchObject({ op: "set_entry", tab: robot, collection: "instances", id: inst.id });
    const asm = await run("get_assembly", { tab: robot });
    expect((asm.instances as { kind?: string; assembly?: string }[]).find((i) => i.kind === "assembly")).toMatchObject({ assembly: "Leg" });
    // Robot holds Leg: Robot into Leg would be Leg → Robot → Leg.
    const loop = await run("insert_subassembly", { tab: leg, assembly: "Robot" });
    expect(loop.ok).toBe(false);
    expect(loop.error).toMatch(/Leg → Robot → Leg/);
    expect((await run("insert_subassembly", { tab: leg, assembly: "Leg" })).error).toMatch(/can't contain itself/);
    expect(h.ops.length).toBe(ops + 1);
  });

  it("mates the sub-assembly by a child's connector and moves it as one body", async () => {
    const { run, robot, base, lid, conn } = await legAndRobot();
    const sub = (await run("insert_subassembly", { tab: robot, assembly: "Leg", position: [300, 0, 0] })).instance as { id: string };
    const m = await run("add_mate", { tab: robot, kind: "fastened", a: { instance: base.id, ref: "face:b1.top" }, b: { instance: sub.id, ref: `subconn:${lid.id}:${conn.id}` } });
    expect(m.ok).toBe(true);
    expect(m.solve).toMatchObject({ dof: 0 });
    const asm = await run("get_assembly", { tab: robot });
    const leg = (asm.instances as { id: string; position_mm: number[] }[]).find((i) => i.id === sub.id)!;
    // The lid's top (20 + 10 up in the leg) lands on the block's top (20 up), flipped face to face.
    expect(leg.position_mm[0]).toBeLessThan(150);
    expect((await run("add_mate", { tab: robot, kind: "fastened", a: { instance: base.id, ref: "face:b1.top" }, b: { instance: sub.id, ref: "subconn:nope:c0" } })).error).toMatch(/no child connector/);
  });

  it("names the parts behind a sub-assembly's interference, not just the sub-assembly", async () => {
    const { h, robot } = await legAndRobot();
    // Meshes, so the interference check has something to compare (the mock reports 12.5 mm³ for every pair it is given).
    const plain = h.regenTab.bind(h);
    h.regenTab = async (tab, cfg) => {
      const r = await plain(tab, cfg);
      return r && { ...r, bodies: r.bodies.map((b) => ({ ...b, mesh: { positions: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) } })) };
    };
    const run = runner(h);
    await run("insert_subassembly", { tab: robot, assembly: "Leg" });
    const i = await run("check_interference", { tab: robot });
    const hit = (i.interferences as { a: string; b: string; parts?: { a: string; b: string; volume_mm3: number }[] }[])[0];
    expect(hit).toMatchObject({ a: "Block", b: "Leg" });
    // The robot's block sits in the leg's block, and its top touches the leg's lid.
    expect(hit.parts).toContainEqual({ a: "Block", b: "Leg › Block", volume_mm3: 12.5 });
    expect(hit.parts?.every((p) => p.b.startsWith("Leg › "))).toBe(true);
  });

  it("suggest_fasteners leaves a sub-assembly's holes to its own assembly and says so", async () => {
    const { run, robot } = await legAndRobot();
    await run("insert_subassembly", { tab: robot, assembly: "Leg" });
    const r = await run("suggest_fasteners", { tab: robot });
    expect(r).toMatchObject({ ok: true, sub_assemblies: ["Leg"] });
    expect(r.note).toMatch(/fasten them in their own assembly/);
  });

  it("reads the BOM as a tree or flattened", async () => {
    const { run, robot } = await legAndRobot();
    await run("insert_subassembly", { tab: robot, assembly: "Leg" });
    await run("insert_subassembly", { tab: robot, assembly: "Leg" });
    const bom = await run("create_bom", { assembly: "Robot" });
    const tab = (bom.tab as { id: string }).id;
    const tree = await run("get_bom", { tab, flatten: false });
    const rows = tree.rows as { key: string; level: number; kind: string; qty: number }[];
    expect(rows.find((r) => r.kind === "assembly")).toMatchObject({ level: 0, qty: 2 });
    expect(rows.filter((r) => r.level === 1).map((r) => r.qty)).toEqual([1, 1]);
    const flat = await run("get_bom", { tab, flatten: true });
    const qty = Object.fromEntries((flat.rows as { key: string; qty: number }[]).map((r) => [r.key, r.qty]));
    // A block in the robot and one in each leg; a lid in each leg.
    expect(qty).toEqual({ "ps1:b1": 3, "ps2:b2": 2 });
  });
});

describe("drawings: assembly titleProps, add_bom_table, and scale fallback", () => {
  it("computes assembly WEIGHT/MATERIAL in titleProps and places add_bom_table avoiding revision/title blocks", async () => {
    const h = docHost();
    h.drawingViews = async (d) => {
      const sheet = (d as DrawingDoc).sheets[0];
      const views: Record<string, unknown> = {};
      for (const v of sheet.views) {
        views[v.id] = { visible: [[[-50, -30], [50, -30], [50, 30], [-50, 30], [-50, -30]]], outlines: [], hidden: [], smooth: [], threads: [], edges: [], circles: [], vertices: [] };
      }
      return { views, bboxes: [[[-50, -30, -10], [50, 30, 10]]] };
    };
    const run = runner(h);
    const asmId = ((await run("create_tab", { type: "assembly", name: "Gearbox" })).tab as { id: string }).id;
    await run("insert_instance", { tab: asmId, part_studio: "Block" });
    await run("insert_instance", { tab: asmId, part_studio: "Block", position: [120, 0, 0] });
    const drwId = ((await run("create_tab", { type: "drawing", name: "Gearbox Dwg" })).tab as { id: string }).id;
    h.working = docApply(h.working, {
      op: "set_entry",
      tab: drwId,
      collection: "sheets",
      id: "s1",
      value: {
        id: "s1",
        name: "Sheet 1",
        size: "a3",
        revision_table: [{ rev: "A", description: "Init", date: "", author: "" }],
        views: [{ id: "v_base", position: [150, 150], scale: 1, kind: { type: "base", source: { document: "d1", tab: asmId }, orientation: "front" } }],
        annotations: [],
      },
    });
    // BOM table builds cleanly directly from the assembly even without a separate BOM tab,
    // and avoids the revision table in the top-right corner.
    const res = await run("add_bom_table", { drawing: "Gearbox Dwg" });
    expect(res.ok).toBe(true);
    const tbl = res.table as { id: string; rows: number; position: [number, number]; anchor: string };
    expect(tbl.id).toBe("bom");
    expect(tbl.rows).toBe(1);
    const s1 = ((h.working.tabs[drwId].kind as { collections: Record<string, Record<string, any>> }).collections.sheets.s1);
    expect(s1.annotations.filter((a: any) => a.id === "bom")).toHaveLength(1);
    // Large base view without explicit scale automatically steps down from 1:1 to fit free space.
    const bigH = docHost();
    bigH.drawing = {} as DocHost["drawing"];
    bigH.drawingViews = async (d) => ({
      views: Object.fromEntries((d as DrawingDoc).sheets[0].views.map((v) => [v.id, { visible: [[[-250, -150], [250, -150], [250, 150], [-250, 150], [-250, -150]]] }])),
      bboxes: [],
    });
    const runBig = runner(bigH);
    const drw2 = ((await runBig("create_tab", { type: "drawing", name: "Big Dwg" })).tab as { id: string }).id;
    bigH.working = docApply(bigH.working, { op: "set_entry", tab: drw2, collection: "sheets", id: "s1", value: { id: "s1", name: "Sheet 1", size: "a3", views: [], annotations: [] } });
    const added = await runBig("add_drawing_view", { tab: "Big Dwg", part_studio: "Block" });
    expect(added.ok).toBe(true);
    expect((added.view as { scale: number }).scale).toBeLessThan(1);
    expect(String(added.note)).toMatch(/Scaled view/);
    // Assembly total mass in title block: Block is Steel (7.85 g/cm^3), 100*60*20 = 120 cm^3 -> 942 g × 2 = 1.884 kg.
    const { documentSheetProps } = await import("./titleBlock");
    expect(documentSheetProps(h.working, { tab: "ps1" }, [{ id: "b1", volume: 120000 }]).mass).toBe("942.0 g");
    const tools = createDocEngine(h).tools();
    // Verify export_drawing passes computed assembly WEIGHT/MATERIAL to titleProps -> pdf/svg!
    let seenProps: Record<string, string> = {};
    h.drawing = {
      autoLayout: (d) => ({ drawing: d as never }),
      autoDimension: (d) => ({ drawing: d as never, added: [] }),
      pdf: (_d, _s, _g, p) => { seenProps = p as Record<string, string>; return new Uint8Array([37, 80]); },
    };
    h.writeFile = (p) => p;
    await runTool(h, tools.find((t) => t.name === "export_drawing")!, { tab: "Gearbox Dwg", format: "pdf", path: "/tmp/out.pdf" });
    expect(seenProps).toMatchObject({ material: "Steel", mass: "1.884 kg", name: "Gearbox" });
  });
});

describe("instance names", () => {
  it("a lone part still called Part N is named after its Component when the Component has a name of its own; otherwise the part's name stays", async () => {
    const { instanceBaseName } = await import("./verify");
    expect(instanceBaseName("Part 1", "Exhaust Thruster", 1)).toBe("Exhaust Thruster");
    expect(instanceBaseName("Lid", "Box", 1)).toBe("Lid");
    expect(instanceBaseName("Part 2", "Box", 2)).toBe("Part 2");
    expect(instanceBaseName(undefined, "Box", 1)).toBe("Box");
    expect(instanceBaseName(undefined, "Box", 3)).toBe("Part");
    expect(instanceBaseName("Part 1", "Component 3", 1)).toBe("Part 1");
  });
});

describe("large-assembly token efficiency", () => {
  it("insert_instance with part: 'all' inserts every solid in one batch and locks them into an automatic rigid group", async () => {
    const h = docHost();
    const baseRegen = h.regenTab.bind(h);
    h.regenTab = async (tab, cfg) => {
      if (tab === "ps1") {
        return {
          bodies: [
            { id: "b_shell", name: "Body", kind: "solid", bbox: { min: [0, 0, 0], max: [180, 90, 40] }, faces: [] },
            { id: "b_wing", name: "Rear Wing", kind: "solid", bbox: { min: [150, 10, 40], max: [180, 80, 55] }, faces: [] },
            { id: "b_glass", name: "Windscreen", kind: "solid", bbox: { min: [50, 15, 25], max: [110, 75, 42] }, faces: [] },
          ],
          features: [],
        };
      }
      return baseRegen(tab, cfg);
    };
    const run = runner(h);
    const asmId = ((await run("create_tab", { type: "assembly", name: "RC Car" })).tab as { id: string }).id;
    const opsBefore = h.ops.length;
    const r = await run("insert_instance", { tab: asmId, part_studio: "Block", part: "all", name: "Sport Body" });
    expect(r.ok).toBe(true);
    expect(r.instances_inserted).toBe(3);
    expect(r.rigid_group).toMatchObject({ name: "Sport Body", member_count: 3 });
    expect(h.ops.length).toBe(opsBefore + 1); // ONE atomic batch op!

    // Verify all 3 instances and the rigid group exist in the assembly document.
    const colls = (h.working.tabs[asmId].kind as { collections: Record<string, Record<string, unknown>> }).collections;
    expect(Object.keys(colls.instances)).toHaveLength(3);
    expect(Object.keys(colls.groups)).toHaveLength(1);
  });

  it("get_assembly auto-compacts rigid-group sub-parts & 4+ identical fasteners when > 30 instances, and returns raw data when compact: false", async () => {
    const ID_M = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const h = docHost();
    const run = runner(h);
    const asmId = ((await run("create_tab", { type: "assembly", name: "Big Asm" })).tab as { id: string }).id;
    const ops: Op[] = [
      {
        op: "set_entry", tab: asmId, collection: "instances", id: "ch",
        value: { id: "ch", name: "Chassis", kind: "part", source: { document: "d", tab: "ps1", part: "b1", configuration: null }, transform: ID_M, fixed: true, suppressed: false, hidden: false },
      },
    ];
    // Add 30 identical M3 screws + 3-part rigid-grouped body = 34 instances total
    for (let k = 1; k <= 30; k++) {
      ops.push({
        op: "set_entry", tab: asmId, collection: "instances", id: `sc${k}`,
        value: { id: `sc${k}`, name: `ISO 4762 M3x10 <${k}>`, kind: "part", source: { document: "d", tab: "ps2", part: "b2", configuration: "M3x10" }, transform: ID_M, fixed: false, suppressed: false, hidden: false },
      });
    }
    for (let k = 1; k <= 3; k++) {
      ops.push({
        op: "set_entry", tab: asmId, collection: "instances", id: `bd${k}`,
        value: { id: `bd${k}`, name: `Pico · Part ${k}`, kind: "part", source: { document: "d", tab: "ps1", part: `b${k}`, configuration: null }, transform: ID_M, fixed: false, suppressed: false, hidden: false },
      });
    }
    ops.push({
      op: "set_entry", tab: asmId, collection: "groups", id: "g1",
      value: { id: "g1", name: "Pico", instances: ["bd1", "bd2", "bd3"], suppressed: false },
    });
    h.working = docApply(h.working, { op: "batch", ops });

    const compactRes = await run("get_assembly", { tab: asmId });
    expect(compactRes.ok).toBe(true);
    expect(compactRes.compacted).toBe(true);
    expect(compactRes.total_instances).toBe(34);
    expect((compactRes.instances as { id: string }[]).map((i) => i.id).sort()).toEqual(["bd1", "ch"]);
    expect(compactRes.rigid_groups).toEqual([{ id: "g1", name: "Pico", primary_instance: "bd1", member_count: 3 }]);
    expect(compactRes.fastener_groups).toMatchObject([{ count: 30, configuration: "M3x10" }]);

    // Opt-out returns every single raw instance with zero data loss.
    const fullRes = await run("get_assembly", { tab: asmId, compact: false });
    expect(fullRes.ok).toBe(true);
    expect(fullRes.compacted).toBeUndefined();
    expect((fullRes.instances as unknown[]).length).toBe(34);
  });
});
