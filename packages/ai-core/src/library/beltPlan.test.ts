import { describe, expect, it } from "vitest";
import type { Document, Op, Tab } from "../types";
import { familyById } from "./catalog";
import { findPolygons, polygonArea } from "./csg";
import { applyM, type M16 } from "./fasteners";
import { exactBeltItem, beltLength } from "./families/motion";
import { placeBelt, planBeltInsert, pulleySite } from "./beltPlan";
import { planAssemblyInsert, type PlanContext } from "./plan";
import { previewTree } from "./preview";
import { resolveItem } from "./catalog";

function apply(doc: Document, ops: Op[]): Document {
  const d: Document = JSON.parse(JSON.stringify(doc));
  for (const op of ops) {
    if (op.op === "create_tab") d.tabs[op.tab.id] = JSON.parse(JSON.stringify(op.tab)) as Tab;
    else if (op.op === "set_config_value") {
      const k = d.tabs[op.tab].kind as { configurations?: Record<string, Record<string, string>> };
      ((k.configurations ??= {})[op.configuration] ??= {})[op.name] = op.expr ?? "";
    } else if (op.op === "set_entry") {
      const k = d.tabs[op.tab].kind as { collections?: Record<string, Record<string, unknown>> };
      ((k.collections ??= {})[op.collection] ??= {})[op.id] = op.value;
    }
  }
  return d;
}

const at = (x: number, y: number, z: number): M16 => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
/** Pulley axis along world +Y (turned -90° about X), at (x, y, z). */
const alongY = (x: number, y: number, z: number): M16 => [1, 0, 0, x, 0, 0, 1, y, 0, -1, 0, z, 0, 0, 0, 1];

function twoPulleys(t1: M16, t2: M16, cfg2 = "60T · 8 mm bore") {
  let n = 0;
  let doc: Document = { id: "d", name: "T", tabs: { asm: { id: "asm", name: "Assembly 1", order: "W", kind: { type: "assembly", collections: {} } } } };
  const ctx = (): PlanContext => ({ doc, newId: (p) => `${p}${++n}`, between: (a) => (a ? `${a}V` : "V") });
  const p1 = planAssemblyInsert(ctx(), "asm", resolveItem("gt2-pulley", "20T 5mm bore").pick!, [t1]);
  doc = apply(doc, p1.ops);
  const p2 = planAssemblyInsert(ctx(), "asm", resolveItem("gt2-pulley", cfg2).pick!, [t2]);
  doc = apply(doc, p2.ops);
  const inst = (doc.tabs.asm.kind as { collections: Record<string, Record<string, { id: string; name: string; transform: M16; source: { tab: string; configuration: string } }>> }).collections.instances;
  return { doc, ctx, a: inst[p1.instances[0].id], b: inst[p2.instances[0].id], setDoc: (d: Document) => (doc = d) };
}

describe("belt between two pulleys", () => {
  it("reads a library pulley's teeth and running section from its tab", () => {
    const { doc, a, b } = twoPulleys(at(0, 0, 0), at(80, 0, 0));
    expect(pulleySite(doc, a)).toMatchObject({ teeth: 20, bandStart: 8, bandWidth: 7 });
    expect(pulleySite(doc, b)?.teeth).toBe(60);
    expect(pulleySite(doc, { ...a, source: { tab: "nope" } })).toBeNull();
  });

  it("runs exactly round the pulleys where they are, and reports the stocked length", () => {
    const { doc, a, b } = twoPulleys(alongY(10, 5, 20), alongY(10 + 48, 5, 20 - 64));
    const pa = pulleySite(doc, a)!, pb = pulleySite(doc, b)!;
    const p = placeBelt(pa, pb);
    if ("error" in p) throw new Error(p.error);
    expect(p.centre).toBeCloseTo(80, 9);
    expect(p.exact).toBeCloseTo(beltLength(20 / Math.PI, 60 / Math.PI, 80), 9);
    expect(p.length % 2).toBe(0);
    // Its origin on pulley 1's axis, 0.5 mm into the running section; +X towards pulley 2; +Z along the pulleys' axes.
    expect(applyM(p.transform, [0, 0, 0]).map((v) => Math.round(v * 1e9) / 1e9)).toEqual([10, 5 + 8.5, 20]);
    const p2 = applyM(p.transform, [80, 0, 0]);
    expect(p2[0]).toBeCloseTo(58, 9);
    expect(p2[2]).toBeCloseTo(-44, 9);
    expect(p.warnings).toEqual([]);
  });

  it("refuses crossed axes and warns about pulleys out of line", () => {
    const { doc, a, b } = twoPulleys(at(0, 0, 0), alongY(80, 0, 0));
    expect(placeBelt(pulleySite(doc, a)!, pulleySite(doc, b)!)).toEqual({ error: expect.stringMatching(/90° apart/) });
    const t = twoPulleys(at(0, 0, 0), at(80, 0, 3));
    const p = placeBelt(pulleySite(t.doc, t.a)!, pulleySite(t.doc, t.b)!);
    expect("error" in p ? p.error : p.warnings.join()).toMatch(/3 mm out of line/);
  });

  it("inserts the belt with its exact configuration and couples the pulleys' revolute mates", () => {
    const t = twoPulleys(at(0, 0, 0), at(100, 0, 0), "20T · 5 mm bore");
    // Each pulley on a revolute mate (to nothing in particular: the plan only reads which mate turns which pulley).
    const conn = (id: string, instance: string) => ({ op: "set_entry", tab: "asm", collection: "connectors", id, value: { id, instance, origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 0, 1] } }) as Op;
    const mate = (id: string, a: string, b: string) => ({ op: "set_entry", tab: "asm", collection: "mates", id, value: { id, name: id, kind: "revolute", a, b } }) as Op;
    const doc = t.setDoc(apply(t.doc, [conn("c1", t.a.id), conn("c2", "base"), conn("c3", t.b.id), conn("c4", "base"), mate("m1", "c1", "c2"), mate("m2", "c3", "c4")]));
    const plan = planBeltInsert(t.ctx(), "asm", pulleySite(doc, t.a)!, pulleySite(doc, t.b)!, { toothed: true });
    expect(plan.designation).toBe("GT2 closed belt 240 mm, 6 mm wide");
    expect(plan.note).toMatch(/nearest stocked belt is 240 mm, at 100 mm centres/);
    const after = apply(doc, plan.ops);
    const asm = (after.tabs.asm.kind as { collections: Record<string, Record<string, Record<string, unknown>>> }).collections;
    const belt = asm.instances[plan.belt] as { source: { tab: string; configuration: string } };
    expect(belt.source.configuration).toBe("100 mm centres · 20T/20T · toothed");
    const cfg = (after.tabs[belt.source.tab].kind as { configurations: Record<string, Record<string, string>> }).configurations[belt.source.configuration];
    expect(cfg).toEqual({ teeth1: "20", teeth2: "20", centre: "100 mm", toothed: "1" });
    expect(asm.relations[plan.relation!]).toMatchObject({ kind: { type: "belt", ratio: 1, teeth: [20, 20] }, mate_a: "m1", mate_b: "m2", reverse: false });
    // No second relation when they are already coupled.
    const again = planBeltInsert({ ...t.ctx(), doc: after }, "asm", pulleySite(after, t.a)!, pulleySite(after, t.b)!);
    expect(again.relation).toBeNull();
  });

  it("gives a toothed belt one tooth per 2 mm inside a smooth back", () => {
    const fam = familyById("gt2-belt")!;
    const { item } = exactBeltItem(20, 20, 100, true);
    const tree = previewTree({ family: fam, variant: fam.variants[0], item });
    const polys = findPolygons(tree);
    // The inside outline: a tooth (five points) per 2 mm of the 238.4 mm path round the outside diameters, smaller than
    // the smooth inside (the teeth stand into it).
    const inner = polys.find((p) => p.length === 119 * 5);
    expect(inner).toBeDefined();
    const r = 20 / Math.PI - 0.254;
    const smooth = Math.PI * r * r + 2 * r * 100;
    const area = Math.abs(polygonArea(inner!));
    expect(area).toBeLessThan(smooth);
    expect(area).toBeGreaterThan(smooth - 240 * 0.75);
    // A smooth band keeps the old geometry: no polygon outline of teeth.
    const plain = findPolygons(previewTree({ family: fam, variant: fam.variants[0], item: exactBeltItem(20, 20, 100, false).item }));
    expect(plain.every((p) => p.length < 100)).toBe(true);
  });
});
