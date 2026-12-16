import { describe, expect, it } from "vitest";
import { type ImportAnalysisLike, orthonormalize, planImport, rigidInverse } from "./importPlan";
import type { Op } from "./types";

const T = (x: number, y: number, z: number) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
const R90 = (x: number, y: number, z: number) => [0, -1, 0, x, 1, 0, 0, y, 0, 0, 1, z, 0, 0, 0, 1];

// The shape of testdata/step/assembly_mm.step: a plate and two pins in a sub-assembly.
const analysis: ImportAnalysisLike = {
  file_name: "Bracket assembly.step",
  products: [
    { id: "0:1:1:1", display_name: "Bracket assembly", kind: "assembly", solids: 0, shells: 0, faces: 0 },
    { id: "0:1:1:2", display_name: "Plate", kind: "part", solids: 1, shells: 0, faces: 0 },
    { id: "0:1:1:3", display_name: "Pin set", kind: "assembly", solids: 0, shells: 0, faces: 0 },
    { id: "0:1:1:4", display_name: "Pin", kind: "part", solids: 1, shells: 0, faces: 0 },
    { id: "0:1:1:5", display_name: "Wiring holder", kind: "part", solids: 0, shells: 0, faces: 0 },
  ],
  instances: [
    { path: "4", parent: null, product: "0:1:1:1", name: "" },
    { path: "4/0", parent: "4", product: "0:1:1:2", name: "Plate:1" },
    { path: "4/1", parent: "4", product: "0:1:1:3", name: "Pin set:1" },
    { path: "4/1/2", parent: "4/1", product: "0:1:1:4", name: "Pin:1" },
    { path: "4/1/3", parent: "4/1", product: "0:1:1:4", name: "Pin:2" },
    { path: "4/5", parent: "4", product: "0:1:1:5", name: "" },
  ],
  leaves: [
    { path: "4/0", product: "0:1:1:2", transform: T(0, 0, 0) },
    { path: "4/1/2", product: "0:1:1:4", transform: T(10, 10, 5) },
    { path: "4/1/3", product: "0:1:1:4", transform: R90(30, 10, 5) },
  ],
};

function host() {
  let n = 0;
  let k = 0;
  return {
    newId: (p: string) => `${p}${++n}`,
    between: (a: string | null) => (a ?? "M") + String.fromCharCode(97 + (k++ % 26)),
  };
}
const tabs = [{ id: "ps0", name: "Component 1", order: "M", kind: { type: "part_studio" as const, variables: {}, features: {} } }];
const opsOf = (op: Op) => (op.op === "batch" ? op.ops : [op]);

describe("planImport", () => {
  it("makes a studio per part and an assembly with every instance, one batch", () => {
    const p = planImport({ analysis, hash: "h", mode: "assembly", documentId: "d", tabs, ...host() });
    expect(p.op.op).toBe("batch");
    const ops = opsOf(p.op);
    const created = ops.filter((o) => o.op === "create_tab").map((o) => (o.op === "create_tab" ? o.tab : null)!);
    expect(created.map((t) => t.name)).toEqual(["Plate", "Pin", "Bracket assembly"]);
    expect(p.studios).toHaveLength(2);
    expect(p.instances).toBe(3);
    const asm = created[2];
    expect(asm.kind.type).toBe("assembly");
    const inst = Object.values((asm.kind as { collections: Record<string, Record<string, { name: string; fixed: boolean; source: { tab: string; part: string }; transform: number[]; folder?: string }>> }).collections.instances);
    expect(inst.map((i) => i.name)).toEqual(["Plate", "Pin", "Pin (2)"]);
    expect(inst.map((i) => i.fixed)).toEqual([true, false, false]);
    const feats = ops.filter((o) => o.op === "add_feature").map((o) => (o.op === "add_feature" ? o.feature : null)!);
    expect(inst[1].source).toEqual({ document: "d", tab: created[1].id, part: `${feats[1].id}.p3` });
    expect(feats[1].params.product).toEqual({ t: "text", v: "0:1:1:4" });
    R90(30, 10, 5).forEach((v, i) => expect(inst[2].transform[i]).toBeCloseTo(v, 12));
    // The pin set is a folder; the plate is at the top.
    const folders = (asm.kind as { collections: Record<string, Record<string, { name: string }>> }).collections.folders;
    expect(Object.values(folders).map((f) => f.name)).toEqual(["Pin set"]);
    expect(inst[0].folder).toBeUndefined();
    expect(inst[1].folder).toBe(Object.keys(folders)[0]);
    expect(p.bodies.map((b) => b.name)).toEqual(["Plate", "Pin"]);
  });

  it("puts every part in one studio at its first placement and places instances relative to it", () => {
    const p = planImport({ analysis, hash: "h", mode: "assembly", studios: "single", documentId: "d", tabs, ...host() });
    const ops = opsOf(p.op);
    expect(ops.filter((o) => o.op === "create_tab")).toHaveLength(2);
    const asm = ops.find((o) => o.op === "create_tab" && o.tab.kind.type === "assembly");
    const inst = Object.values((asm as unknown as { tab: { kind: { collections: { instances: Record<string, { transform: number[] }> } } } }).tab.kind.collections.instances);
    // The first pin is the studio's pin: identity. The second is relative to it.
    expect(inst[1].transform.map((v) => Math.round(v * 1e9) / 1e9 + 0)).toEqual(T(0, 0, 0));
    const rel = inst[2].transform;
    // R90(30,10,5) · T(-10,-10,-5): the second pin is 40 mm along x from the first, turned 90°.
    expect([rel[3], rel[7], rel[11]].map((v) => Math.round(v * 1e9) / 1e9 + 0)).toEqual([40, 0, 0]);
  });

  it("imports parts or one part into a studio", () => {
    const p = planImport({ analysis, hash: "h", mode: "parts", documentId: "d", tabs, intoStudio: "ps0", ...host() });
    const ops = opsOf(p.op);
    expect(ops).toHaveLength(1);
    expect(ops[0].op).toBe("add_feature");
    expect(p.bodies.map((b) => b.part)).toEqual(["f1.p1", "f1.p3"]);
    const one = planImport({ analysis, hash: "h", mode: "part", product: "0:1:1:4", documentId: "d", tabs, ...host() });
    expect(opsOf(one.op)[0]).toMatchObject({ op: "create_tab", tab: { name: "Pin" } });
    expect(() => planImport({ analysis, hash: "h", mode: "part", product: "nope", documentId: "d", tabs, ...host() })).toThrow();
  });

  it("inserts into an existing assembly without refixing", () => {
    const asmTab = { id: "a0", name: "Assembly 1", order: "N", kind: { type: "assembly" as const, collections: { instances: { x: { name: "Plate" } } } } };
    const p = planImport({ analysis, hash: "h", mode: "assembly", documentId: "d", tabs: [...tabs, asmTab], intoAssembly: "a0", ...host() });
    const sets = opsOf(p.op).filter((o) => o.op === "set_entry") as Extract<Op, { op: "set_entry" }>[];
    const inst = sets.filter((s) => s.collection === "instances").map((s) => s.value as { name: string; fixed: boolean });
    expect(inst.map((i) => i.name)).toEqual(["Plate (2)", "Pin", "Pin (2)"]);
    expect(inst.every((i) => !i.fixed)).toBe(true);
  });

  it("stands a Y-up file on Z", () => {
    const p = planImport({ analysis, hash: "h", mode: "assembly", yUp: true, documentId: "d", tabs, ...host() });
    const asm = opsOf(p.op).find((o) => o.op === "create_tab" && o.tab.kind.type === "assembly") as unknown as { tab: { kind: { collections: { instances: Record<string, { transform: number[] }> } } } };
    const pin = Object.values(asm.tab.kind.collections.instances)[1].transform;
    // T(10, 10, 5) turned +90° about X: y 10 → z 10, z 5 → y −5.
    expect([pin[3], pin[7], pin[11]]).toEqual([10, -5, 10]);
  });

  it("orthonormalizes like the solver and inverts rigid transforms", () => {
    const drift = [1.0000001, 0.0000002, 0, 5, -0.0000001, 0.9999999, 0, 6, 0, 0, 1.0000003, 7, 0, 0, 0, 1];
    const o = orthonormalize(drift);
    expect(orthonormalize(o).every((v, i) => Math.abs(v - o[i]) < 1e-12)).toBe(true);
    const m = R90(1, 2, 3);
    const inv = rigidInverse(m);
    expect(inv[3] * 1 + 0).toBeCloseTo(-2, 9);
  });

  it("strips .stl extensions and carries explicit STL unit overrides", () => {
    const stlAnalysis: ImportAnalysisLike = {
      file_name: "motor_mount.STL",
      products: [{ id: "stl:0", display_name: "motor_mount", kind: "part", solids: 1, shells: 0, faces: 0 }],
      instances: [{ path: "0", parent: null, product: "stl:0", name: "motor_mount" }],
      leaves: [{ path: "0", product: "stl:0", transform: T(0, 0, 0) }],
    };
    const p = planImport({ analysis: stlAnalysis, hash: "hstl", mode: "part", product: "stl:0", unit: "in", documentId: "d", tabs, ...host() });
    const ops = opsOf(p.op);
    const feat = ops.find((o) => o.op === "add_feature");
    expect(feat && feat.op === "add_feature" ? feat.feature.params.unit : null).toEqual({ t: "choice", v: "in" });
    expect(ops[0]).toMatchObject({ op: "create_tab", tab: { name: "motor_mount" } });
  });
});
