import { describe, expect, it } from "vitest";
import type { Document, Op, Tab } from "../../../doc/types";
import type { Instance } from "../model";
import { findClashes, type PlacedMesh } from "./fit";
import { familyOf, forkIteration, iterationMeta, iterationsOf, nextIterationLabel, relabelIteration } from "./iterations";
import { applyVariantOps, captureVariant, differingInstances, isModified, previewOf, recipeOf, withPart } from "./variants";

const ps = (id: string, name: string, order: string, extra: Record<string, unknown> = {}): Tab => ({
  id, name, order, kind: { type: "part_studio", variables: { w: "10 mm" }, features: { f1: { id: "f1", name: "Extrude 1", order: "a", kind: "extrude", params: {}, suppressed: false } }, ...extra },
});
const between = (a: string | null, b: string | null) => `${a ?? ""}m${b ? "" : ""}`;

/** Applies set_entry/create_tab/rename_tab the way gc-core does, enough for these tests. */
function apply(doc: Document, ops: Op[]): Document {
  const d = structuredClone(doc);
  for (const op of ops) {
    if (op.op === "create_tab") d.tabs[op.tab.id] = structuredClone(op.tab);
    else if (op.op === "rename_tab") d.tabs[op.tab].name = op.name;
    else if (op.op === "set_entry") {
      const k = d.tabs[op.tab].kind as { collections?: Record<string, Record<string, unknown>> };
      k.collections ??= {};
      k.collections[op.collection] ??= {};
      if (op.value == null) delete k.collections[op.collection][op.id];
      else k.collections[op.collection][op.id] = op.value;
    }
  }
  return d;
}

const baseDoc = (): Document => ({ id: "d", name: "Doc", tabs: { ps1: ps("ps1", "Bracket", "V"), asm: { id: "asm", name: "Assembly 1", order: "k", kind: { type: "assembly", collections: {} } } } });

describe("iterations", () => {
  it("labels run B, C … Z, AA", () => {
    expect(nextIterationLabel(["A"])).toBe("B");
    expect(nextIterationLabel(["A", "B", "c"])).toBe("D");
    const all = ["A", ...Array.from({ length: 25 }, (_, i) => String.fromCharCode(66 + i))];
    expect(nextIterationLabel(all)).toBe("AA");
  });

  it("a fork copies the Component with its feature ids and records its family", () => {
    const doc = baseDoc();
    const fork = forkIteration(doc, "ps1", "ps2", between)!;
    expect(fork.label).toBe("B");
    expect(fork.tab.name).toBe("Bracket · B");
    const d2 = apply(doc, fork.ops);
    const k = d2.tabs.ps2.kind;
    expect(k.type === "part_studio" && Object.keys(k.features)).toEqual(["f1"]);
    expect(iterationMeta(d2.tabs.ps2)).toEqual({ family: "ps1", label: "B", parent: "ps1" });
    expect(iterationsOf(d2, "ps2").map((i) => i.label)).toEqual(["Original", "B"]);
  });

  it("a fork of a fork stays in the original's family and does not inherit its record", () => {
    let doc = baseDoc();
    doc = apply(doc, forkIteration(doc, "ps1", "ps2", between)!.ops);
    const f3 = forkIteration(doc, "ps2", "ps3", between)!;
    expect(f3.label).toBe("C");
    doc = apply(doc, f3.ops);
    expect(familyOf(doc, "ps3")).toBe("ps1");
    expect(iterationMeta(doc.tabs.ps3)).toEqual({ family: "ps1", label: "C", parent: "ps2" });
    expect(iterationsOf(doc, "ps1").map((i) => i.tabId)).toEqual(["ps1", "ps2", "ps3"]);
  });

  it("relabels the tab only while it has the generated name", () => {
    let doc = baseDoc();
    doc = apply(doc, forkIteration(doc, "ps1", "ps2", between)!.ops);
    const ops = relabelIteration(doc, "ps2", "Thin wall");
    expect(ops.map((o) => o.op)).toEqual(["set_entry", "rename_tab"]);
    doc = apply(doc, ops);
    expect(doc.tabs.ps2.name).toBe("Bracket · Thin wall");
    doc.tabs.ps2.name = "My name";
    expect(relabelIteration(doc, "ps2", "C").map((o) => o.op)).toEqual(["set_entry"]);
  });
});

const inst = (id: string, tab: string, extra: Partial<Instance> = {}): Instance => ({
  id, name: id, kind: "part", source: { document: "d", tab, part: "f1.0" }, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], fixed: false, suppressed: false, hidden: false, ...extra,
});

describe("variants", () => {
  it("captures, detects changes and switches in one batch", () => {
    const a = inst("i1", "ps1"), b = inst("i2", "ps1");
    const heavy = captureVariant("v1", "Heavy", "a", [a, b]);
    expect(isModified(heavy, [a, b])).toBe(false);
    const swapped = withPart(a, { tab: "ps2" });
    expect(isModified(heavy, [swapped, b])).toBe(true);
    expect(differingInstances(heavy, [swapped, b]).map((i) => i.id)).toEqual(["i1"]);
    const ops = applyVariantOps("asm", heavy, [swapped, b]);
    expect(ops).toHaveLength(2);
    expect(ops[0]).toMatchObject({ op: "set_entry", collection: "instances", id: "i1", value: { source: { tab: "ps1" } } });
    expect(ops[1]).toMatchObject({ collection: "state", id: "variant", value: { id: "v1" } });
  });

  it("suppression and configurations are part of the recipe; preview lists only what differs", () => {
    const a = inst("i1", "ps1"), b = inst("i2", "ps1");
    const light = { id: "v2", name: "Light", order: "b", parts: { i1: { tab: "ps1", configuration: "Thin" }, i2: { tab: "ps1", suppressed: true } } };
    expect(Object.keys(previewOf(light, [a, b]))).toEqual(["i1", "i2"]);
    const after = [withPart(a, light.parts.i1), withPart(b, light.parts.i2)];
    expect(after[0].source.configuration).toBe("Thin");
    expect(after[1].suppressed).toBe(true);
    expect(isModified(light, after)).toBe(false);
  });

  it("only another document's part takes a version, so this document's parts never turn into links", () => {
    const own = inst("i1", "ps1");
    const linked = inst("i2", "lib", { source: { document: "other", tab: "lib", part: "f1.0", version: null } });
    expect("version" in recipeOf(own)).toBe(false);
    expect(recipeOf(linked).version).toBeNull();
    // A version in a recipe is ignored on an own part: it stays unlinked and is not "different".
    const v = { id: "v1", name: "A", order: "a", parts: { i1: { tab: "ps1", version: "ver9" }, i2: { tab: "lib", version: "ver3" } } };
    expect(withPart(own, v.parts.i1).source).not.toHaveProperty("version");
    expect(differingInstances(v, [own, linked]).map((i) => i.id)).toEqual(["i2"]);
    expect(withPart(linked, v.parts.i2).source.version).toBe("ver3");
    // Workspace (null) and pinned are different sources.
    expect(isModified(captureVariant("v2", "B", "b", [linked]), [withPart(linked, { tab: "lib", version: "ver3" })])).toBe(true);
  });

  it("an instance the variant does not name marks it modified but is left alone", () => {
    const a = inst("i1", "ps1"), c = inst("i3", "ps1");
    const v = captureVariant("v1", "Base", "a", [a]);
    expect(isModified(v, [a, c])).toBe(true);
    expect(applyVariantOps("asm", v, [a, c])).toHaveLength(1);
  });
});

/** An axis-aligned box as an outward-wound triangle mesh. */
function box(id: string, lo: number[], hi: number[], tx = 0): PlacedMesh {
  const [x0, y0, z0] = lo, [x1, y1, z1] = hi;
  const p = [x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1];
  const f = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6, 1, 2, 6, 1, 6, 5, 3, 0, 4, 3, 4, 7];
  return { id, positions: new Float32Array(p), indices: new Uint32Array(f), transform: [1, 0, 0, tx, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] };
}

describe("fit", () => {
  it("finds an overlap and ignores parts that only touch or are apart", () => {
    const a = box("a", [0, 0, 0], [10, 10, 10]);
    expect(findClashes([a, box("b", [0, 0, 0], [10, 10, 10], 5)])).toHaveLength(1);
    expect(findClashes([a, box("b", [0, 0, 0], [10, 10, 10], 10)])).toHaveLength(0);
    expect(findClashes([a, box("b", [0, 0, 0], [10, 10, 10], 30)])).toHaveLength(0);
  });

  it("works whichever way the triangles wind", () => {
    const a = box("a", [0, 0, 0], [10, 10, 10]);
    const b = box("b", [2, 2, 2], [8, 8, 8], 1);
    const flipped: PlacedMesh = { ...b, indices: new Uint32Array([...b.indices].map((_, k, arr) => arr[k - (k % 3) + (2 - (k % 3))])) };
    expect(findClashes([a, b])).toHaveLength(1);
    expect(findClashes([a, flipped])).toHaveLength(1);
  });

  it("only checks pairs that involve the focus", () => {
    const a = box("a", [0, 0, 0], [10, 10, 10]);
    const b = box("b", [0, 0, 0], [10, 10, 10], 5);
    const c = box("c", [0, 0, 0], [10, 10, 10], 100);
    expect(findClashes([a, b, c], new Set(["c"]))).toHaveLength(0);
    expect(findClashes([a, b, c], new Set(["b"]))).toHaveLength(1);
  });
});

describe("distanceToMesh", () => {
  it("is zero on a face and the gap off it", async () => {
    const { distanceToMesh } = await import("./fit");
    const b = box("a", [0, 0, 0], [10, 10, 10]);
    expect(distanceToMesh(b.positions, b.indices, [5, 5, 10])).toBeCloseTo(0, 9);
    expect(distanceToMesh(b.positions, b.indices, [5, 5, 12])).toBeCloseTo(2, 9);
    expect(distanceToMesh(b.positions, b.indices, [13, 14, 10])).toBeCloseTo(5, 9);
  });
});

describe("which instances have iterations", () => {
  it("a Component part does; a sub-assembly and another document's part say why not", async () => {
    const { iterationProblem } = await import("./useIterations");
    const doc = baseDoc();
    expect(iterationProblem(doc, inst("i1", "ps1"))).toBeNull();
    expect(iterationProblem(doc, inst("i2", "asm", { kind: "assembly" }))).toMatch(/sub-assembly/);
    expect(iterationProblem(doc, inst("i3", "lib", { source: { document: "other", tab: "lib", part: "f1.0", version: "v1" } }))).toMatch(/Source panel/);
    expect(iterationProblem(doc, undefined)).toMatch(/Select a part/);
  });
});
