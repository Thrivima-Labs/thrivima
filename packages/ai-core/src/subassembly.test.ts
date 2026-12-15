/**
 * Sub-assemblies: the tree walk (transforms, hidden children, child
 * connectors), cycle refusal, linked children, and the BOM roll-up through the
 * real gc-bom (quantities per sub-assembly, flattened totals, structure kept
 * in JSON and CSV).
 */
import * as gc from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { bomJson, bomTree, type Bom } from "./bom";
import { bomPartKey, bomRequest, computedMasses, linkedDocKey, splitPartKey } from "./bomRows";
import {
  asmKey, childSource, expandSubassembly, linkedNeeded, parseSubconn, partConfigsUsed, subassemblyCycle, subConnectorFrame, type AsmData, type InstanceLike, type SourceRef,
} from "./subassembly";
import { loadWasm } from "./testing/wasmHost";
import type { Document } from "./types";

const T = (x: number, y: number, z: number) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
/** 90° about Z, then moved. */
const RZ = (x: number, y: number, z: number) => [0, -1, 0, x, 1, 0, 0, y, 0, 0, 1, z, 0, 0, 0, 1];

const part = (id: string, name: string, tab: string, partId: string, transform = T(0, 0, 0), extra: Partial<InstanceLike> = {}): InstanceLike => ({
  id, name, kind: "part", source: { document: "d1", tab, part: partId }, transform, ...extra,
});
const sub = (id: string, name: string, tab: string, transform = T(0, 0, 0), extra: Partial<InstanceLike> = {}): InstanceLike => ({
  id, name, kind: "assembly", source: { document: "d1", tab, part: "" }, transform, ...extra,
});

/** Assemblies of document d1 by tab id. */
function reader(tabs: Record<string, AsmData>, docs: Record<string, Record<string, AsmData>> = {}) {
  return (ref: SourceRef): AsmData | null => (ref.version !== undefined ? docs[`${ref.document}@${ref.version ?? "workspace"}`]?.[ref.tab] : tabs[ref.tab]) ?? null;
}

describe("expandSubassembly", () => {
  const arm: AsmData = {
    name: "Arm",
    instances: [part("base", "Base", "ps1", "b1"), part("link", "Link", "ps1", "b2", T(0, 0, 50)), part("gone", "Gone", "ps1", "b3", T(0, 0, 0), { suppressed: true })],
    connectors: [{ id: "c1", instance: "link", origin: [10, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 0, 1] }],
  };
  const cell: AsmData = { name: "Cell", instances: [sub("a1", "Arm 1", "arm", RZ(100, 0, 0)), part("table", "Table", "ps2", "t1")], connectors: [] };
  const read = reader({ arm, cell });

  it("lists every part at every depth with its transform in the sub-assembly's frame", async () => {
    const r = await expandSubassembly({ document: "d1", tab: "cell" }, read);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.leaves.map((l) => l.path)).toEqual(["a1/base", "a1/link", "table"]);
    const link = r.leaves.find((l) => l.path === "a1/link")!;
    // The arm is turned 90° about Z and moved 100 along X; the link sits 50 up in it.
    expect([link.transform[3], link.transform[7], link.transform[11]]).toEqual([100, 0, 50]);
    expect(link.names).toEqual(["Arm 1", "Link"]);
    // Suppressed children are not part of it.
    expect(r.children.map((c) => c.path)).toEqual(["a1", "a1/base", "a1/link", "table"]);
  });

  it("gives the children's connectors in the sub-assembly's frame, by a subconn ref", async () => {
    const r = await expandSubassembly({ document: "d1", tab: "cell" }, read);
    if (!r.ok) throw new Error(r.error);
    const c = r.connectors[0];
    expect(c.ref).toBe("subconn:a1/link:c1");
    expect(parseSubconn(c.ref)).toEqual({ path: "a1/link", connector: "c1" });
    // (10, 0, 0) on the link, turned 90° about Z → (0, 10) + (100, 0, 50).
    expect(c.origin.map((v) => Math.round(v * 1e9) / 1e9)).toEqual([100, 10, 50]);
    expect(c.x_axis.map((v) => Math.round(v))).toEqual([0, 1, 0]);
    expect(subConnectorFrame(r, c.ref)?.z_axis).toEqual([0, 0, 1]);
    expect(subConnectorFrame(r, "subconn:nope:c9")).toBeNull();
  });

  it("marks children hidden in this use, and everything under a hidden sub-assembly", async () => {
    const r = await expandSubassembly({ document: "d1", tab: "cell" }, read, { hidden: ["a1"] });
    if (!r.ok) throw new Error(r.error);
    expect(r.leaves.filter((l) => l.hidden).map((l) => l.path)).toEqual(["a1/base", "a1/link"]);
    expect(r.leaves.find((l) => l.path === "table")!.hidden).toBe(false);
  });

  it("reads a linked sub-assembly's own children from the same document and version", async () => {
    expect(childSource({ document: "lib", tab: "arm", version: "v2", document_name: "Library" }, { document: "lib", tab: "ps1", part: "b1" }))
      .toEqual({ document: "lib", tab: "ps1", part: "b1", version: "v2", document_name: "Library" });
    // A child that links a third document keeps its own link.
    expect(childSource({ document: "lib", tab: "arm", version: "v2" }, { document: "x", tab: "t", part: "p", version: null })).toEqual({ document: "x", tab: "t", part: "p", version: null });
    const read2 = reader({}, { "lib@v2": { arm: { name: "Arm", instances: [{ ...part("base", "Base", "ps1", "b1"), source: { document: "lib", tab: "ps1", part: "b1" } }], connectors: [] } } });
    const r = await expandSubassembly({ document: "lib", tab: "arm", version: "v2" }, read2);
    if (!r.ok) throw new Error(r.error);
    expect(r.leaves[0].source).toEqual({ document: "lib", tab: "ps1", part: "b1", version: "v2" });
  });

  it("says when the assembly it uses is gone", async () => {
    const r = await expandSubassembly({ document: "d1", tab: "missing" }, read);
    expect(r.ok).toBe(false);
  });
});

describe("cycles", () => {
  it("refuses an assembly inside itself, directly or through others, naming the chain", async () => {
    // A holds B; inserting A into B would make B → A → B.
    const a: AsmData = { name: "Assembly A", instances: [sub("ib", "B", "b")], connectors: [] };
    const b: AsmData = { name: "Assembly B", instances: [part("p", "Plate", "ps1", "b1")], connectors: [] };
    const read = reader({ a, b });
    expect(await subassemblyCycle({ document: "d1", tab: "b", name: "Assembly B" }, { document: "d1", tab: "a" }, read)).toEqual(["Assembly B", "Assembly A", "Assembly B"]);
    expect(await subassemblyCycle({ document: "d1", tab: "a", name: "Assembly A" }, { document: "d1", tab: "a" }, read)).toEqual(["Assembly A", "Assembly A"]);
    // No cycle: B into A again is fine.
    expect(await subassemblyCycle({ document: "d1", tab: "a", name: "Assembly A" }, { document: "d1", tab: "b" }, read)).toBeNull();
  });

  it("stops a tree that already contains itself instead of walking for ever", async () => {
    const a: AsmData = { name: "A", instances: [sub("ib", "B", "b")], connectors: [] };
    const b: AsmData = { name: "B", instances: [sub("ia", "A", "a")], connectors: [] };
    const r = await expandSubassembly({ document: "d1", tab: "a" }, reader({ a, b }));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.cycle).toEqual(["A", "B", "A"]);
      expect(r.error).toMatch(/A → B → A/);
    }
  });

  it("keys a pinned version apart from the workspace", () => {
    expect(asmKey({ document: "d", tab: "t" })).toBe("d@workspace/t");
    expect(asmKey({ document: "d", tab: "t", version: "v1" })).toBe("d@v1/t");
  });
});

// ------------------------------------------------------------------ BOM roll-up

const asmTab = (id: string, name: string, order: string, instances: InstanceLike[]) => ({
  id, name, order, kind: { type: "assembly" as const, collections: { instances: Object.fromEntries(instances.map((i) => [i.id, i])) } },
});

function bomDoc(): Document {
  return {
    id: "d1", name: "Robot", units: "mm",
    tabs: {
      ps1: { id: "ps1", name: "Parts", order: "a", kind: { type: "part_studio", variables: {}, features: {}, collections: { parts: { b1: { name: "Bracket" }, b2: { name: "Servo" } } } } },
      main: asmTab("main", "Robot", "b", [sub("s1", "Leg 1", "leg"), sub("s2", "Leg 2", "leg"), part("p1", "Bracket", "ps1", "b1")]),
      leg: asmTab("leg", "Leg", "c", [part("q1", "Servo", "ps1", "b2"), part("q2", "Servo", "ps1", "b2"), part("q3", "Bracket", "ps1", "b1")]),
    },
  } as unknown as Document;
}

const generate = (input: unknown, options: unknown): Bom => JSON.parse(gc.bom_generate(JSON.stringify(input), JSON.stringify(options))) as Bom;

describe("BOM roll-up", () => {
  beforeAll(() => loadWasm());

  it("keeps quantities per sub-assembly in the structured view", () => {
    const req = bomRequest(bomDoc())!;
    expect(Object.keys(req.input.assemblies).sort()).toEqual(["asm:leg", "root"]);
    expect(req.input.assemblies.root.instances.filter((i) => i.kind === "assembly")).toHaveLength(2);
    const bom = generate(req.input, { ...req.options, view: "structured" });
    const rows = bom.lines.map((l) => [l.level, l.kind, l.key, l.quantity, l.total_quantity]);
    // Leg × 2 at the top, holding 2 servos and a bracket each; one more bracket at the top.
    expect(rows).toContainEqual([0, "assembly", "asm:leg", 2, 2]);
    expect(rows).toContainEqual([1, "part", "ps1:b2", 2, 4]);
    expect(rows).toContainEqual([1, "part", "ps1:b1", 1, 2]);
    expect(rows).toContainEqual([0, "part", "ps1:b1", 1, 1]);
  });

  it("totals across sub-assemblies when flattened", () => {
    const req = bomRequest(bomDoc())!;
    const bom = generate(req.input, { ...req.options, view: "parts_only" });
    const qty = Object.fromEntries(bom.lines.map((l) => [l.key, l.total_quantity]));
    expect(qty["ps1:b2"]).toBe(4);
    expect(qty["ps1:b1"]).toBe(3);
    expect(qty["asm:leg"]).toBeUndefined();
  });

  it("exports JSON that keeps the tree, and CSV with hierarchical item numbers", () => {
    const req = bomRequest(bomDoc())!;
    const bom = generate(req.input, { ...req.options, view: "structured" });
    const tree = bomTree(bom);
    const leg = tree.find((n) => n.key === "asm:leg")!;
    expect(leg.children.map((c) => c.key).sort()).toEqual(["ps1:b1", "ps1:b2"]);
    expect(leg.children.find((c) => c.key === "ps1:b2")!.quantity).toBe(2);
    const json = JSON.parse(bomJson(bom, "Robot")) as { lines: { children: unknown[] }[] };
    expect(json.lines.some((l) => l.children.length === 2)).toBe(true);
    const csv = gc.bom_csv(JSON.stringify(bom), JSON.stringify({ indent: true }));
    // Sub-levels are numbered under their assembly (1.1, 1.2) and indented.
    expect(csv).toMatch(/\n\d+\.\d+,/);
    expect(csv).toMatch(/, {2}Servo|,"  Servo/);
  });

  it("reads a linked sub-assembly from the document it was given, and warns without it", () => {
    const lib = { id: "lib", name: "Library", units: "mm", tabs: { ps9: { id: "ps9", name: "Gripper parts", order: "a", kind: { type: "part_studio", variables: {}, features: {}, collections: { parts: { j: { name: "Jaw" } } } } }, g: asmTab("g", "Gripper", "b", [{ ...part("j1", "Jaw", "ps9", "j"), source: { document: "lib", tab: "ps9", part: "j" } }, { ...part("j2", "Jaw", "ps9", "j"), source: { document: "lib", tab: "ps9", part: "j" } }]) } } as unknown as Document;
    const doc = bomDoc();
    (doc.tabs.main.kind as unknown as { collections: { instances: Record<string, InstanceLike> } }).collections.instances.g1 = { id: "g1", name: "Gripper", kind: "assembly", source: { document: "lib", tab: "g", part: "", version: "v3", document_name: "Library" }, transform: T(0, 0, 0) };
    const without = bomRequest(doc)!;
    expect(without.warnings?.[0]).toMatch(/not there/);
    const req = bomRequest(doc, undefined, {}, { [linkedDocKey("lib", "v3")]: lib })!;
    const bom = generate(req.input, { ...req.options, view: "parts_only" });
    const jaw = bom.lines.find((l) => l.key === bomPartKey({ document: "lib", tab: "ps9", part: "j", version: "v3" }));
    expect(jaw?.total_quantity).toBe(2);
    expect(jaw?.cells[bom.columns.findIndex((c) => c.key === "name")]).toBe("Jaw");
  });

  it("collects distinct (tab, configuration) pairs and maps per-config masses to their BOM rows", () => {
    const base = bomDoc();
    const doc = {
      ...base,
      tabs: {
        ...base.tabs,
        ps1: {
          id: "ps1",
          name: "Screw",
          order: "a",
          kind: {
            type: "part_studio",
            variables: {},
            features: {},
            collections: { parts: { s: { name: "Screw", material: "Steel" } } },
          },
        },
        main: asmTab("main", "Robot", "b", [
          part("f1", "M3x6", "ps1", "s", T(0, 0, 0), { source: { document: "d1", tab: "ps1", part: "s", configuration: "M3x6" } }),
          part("f2", "M3x12", "ps1", "s", T(10, 0, 0), { source: { document: "d1", tab: "ps1", part: "s", configuration: "M3x12" } }),
          part("f3", "M3x12 (2)", "ps1", "s", T(20, 0, 0), { source: { document: "d1", tab: "ps1", part: "s", configuration: "M3x12" } }),
          part("f4", "Default", "ps1", "s", T(30, 0, 0)),
        ]),
      },
    } as unknown as Document;

    expect(partConfigsUsed(doc, "main")).toEqual([
      { tab: "ps1", configuration: "M3x6" },
      { tab: "ps1", configuration: "M3x12" },
      { tab: "ps1", configuration: null },
    ]);

    const mass = computedMasses(doc, undefined, {
      "ps1:s": 100,
      "ps1:s@M3x6": 106,
      "ps1:s@M3x12": 149,
    });
    const req = bomRequest(doc, undefined, { mass })!;
    const bom = generate(req.input, { ...req.options, view: "parts_only" });
    const massCol = bom.columns.findIndex((c) => c.key === "mass");
    const row = (key: string) => bom.lines.find((l) => l.key === key)!;
    expect(row("ps1:s").cells[massCol]).toBeCloseTo(mass["ps1:s"], 6);
    expect(row("ps1:s@M3x6").cells[massCol]).toBeCloseTo(mass["ps1:s@M3x6"], 6);
    expect(row("ps1:s@M3x12").cells[massCol]).toBeCloseTo(mass["ps1:s@M3x12"], 6);
    expect(row("ps1:s@M3x12").total_quantity).toBe(2);
  });

  it("rolls up child costs into sub-assembly rows when sub-assembly cost is unset, and lets explicit $0 override it", () => {
    const base = bomDoc();
    const doc = {
      ...base,
      tabs: {
        ...base.tabs,
        bom1: {
          id: "bom1",
          name: "BOM",
          order: "d",
          kind: {
            type: "bom",
            collections: {
              settings: { main: { assembly: "main", view: "structured" } },
              properties: {
                "ps1:b1": { cost: 10 },
                "ps1:b2": { cost: 25 },
              },
            },
          },
        },
      },
    } as unknown as Document;

    const req = bomRequest(doc, "bom1")!;
    expect("cost" in req.input.assemblies["asm:leg"].properties).toBe(false);
    const bom = generate(req.input, { ...req.options, view: "structured" });
    const costCol = bom.columns.findIndex((c) => c.key === "cost");
    const legRow = bom.lines.find((l) => l.key === "asm:leg")!;
    // Each Leg has 2 Servos ($25 each) + 1 Bracket ($10) = $60 rolled up per Leg.
    expect(legRow.cells[costCol]).toBeCloseTo(60, 6);

    // Explicit $0 override on the sub-assembly is preserved on properties and overrides roll-up.
    const props = (doc.tabs.bom1.kind as unknown as { collections: { properties: Record<string, Record<string, unknown>> } }).collections.properties;
    props["asm:leg"] = { cost: 0 };
    const reqZero = bomRequest(doc, "bom1")!;
    expect(reqZero.input.assemblies["asm:leg"].properties.cost).toBe(0);
    const bomZero = generate(reqZero.input, { ...reqZero.options, view: "structured" });
    expect(bomZero.lines.find((l) => l.key === "asm:leg")!.cells[costCol]).toBe(0);
  });

  it("collects linked part docs and distinct versions in linkedNeeded, and never steals colliding local tab metadata", () => {
    const doc = bomDoc();
    const mainInsts = (doc.tabs.main.kind as unknown as { collections: { instances: Record<string, InstanceLike> } }).collections.instances;
    mainInsts.lp1 = { id: "lp1", name: "Ext Nut", kind: "part", source: { document: "lib", tab: "ps1", part: "b1", version: "v1" }, transform: T(0, 0, 0) };
    mainInsts.lp2 = { id: "lp2", name: "Ext Nut v2", kind: "part", source: { document: "lib", tab: "ps1", part: "b1", version: "v2" }, transform: T(0, 0, 0) };

    const needed = linkedNeeded(doc as never, "main", {});
    expect(needed).toEqual([
      { document: "lib", version: "v1" },
      { document: "lib", version: "v2" },
    ]);

    // Local doc has tab "ps1" part "b1" named "Bracket" — unloaded linked part lib@v1/ps1:b1 must NOT steal "Bracket".
    const req = bomRequest(doc)!;
    const linkedKey = bomPartKey({ document: "lib", tab: "ps1", part: "b1", version: "v1" });
    expect(req.input.parts[linkedKey].name).toBe("Ext Nut");
  });

  it("parses local, linked, and path BOM keys accurately in splitPartKey", () => {
    expect(splitPartKey("ps1:b1")).toEqual({ tab: "ps1", part: "b1", configuration: null });
    expect(splitPartKey("ps1:b1@M3x10")).toEqual({ tab: "ps1", part: "b1", configuration: "M3x10" });
    expect(splitPartKey("x:lib~v3/ps9:j@M4")).toEqual({
      tab: "ps9", part: "j", configuration: "M4", linked: true, document: "lib", version: "v3",
    });
    expect(splitPartKey("x:lib~workspace/ps9:j")).toEqual({
      tab: "ps9", part: "j", configuration: null, linked: true, document: "lib", version: null,
    });
    expect(splitPartKey("path:pd1")).toEqual({ tab: "", part: "pd1", configuration: null, path: true });
    expect(splitPartKey("path:asm:leg/pd1")).toEqual({ tab: "", part: "asm:leg/pd1", configuration: null, path: true });
  });

  it("emits path drives inside sub-assemblies and multiplies quantity by sub-assembly count", () => {
    const doc = bomDoc();
    const legKind = doc.tabs.leg.kind as unknown as { collections: Record<string, Record<string, unknown>> };
    legKind.collections.path_drives = {
      belt1: {
        id: "belt1",
        name: "Leg Belt",
        kind: "belt",
        width: 6,
        thickness: 2,
        closed: true,
        normal: [0, 0, 1],
        nodes: [
          { id: "n1", kind: "pulley", center: [0, 0, 0], radius: 10 },
          { id: "n2", kind: "pulley", center: [100, 0, 0], radius: 10 },
        ],
      },
    };
    const req = bomRequest(doc)!;
    const key = "path:asm:leg/belt1";
    expect(req.input.parts[key]).toBeDefined();
    expect(Number(req.input.parts[key].length_mm)).toBeGreaterThan(200);
    const bom = generate(req.input, { ...req.options, view: "parts_only" });
    const beltRow = bom.lines.find((l) => l.key === key)!;
    // Main holds 2 Legs, so total quantity of Leg Belt is 2.
    expect(beltRow.total_quantity).toBe(2);
  });
});
