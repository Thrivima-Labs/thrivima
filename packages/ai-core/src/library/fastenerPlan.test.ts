import * as gc from "@graphicad/wasm";
import { describe, expect, it } from "vitest";
import { docApply, loadWasm } from "../testing/wasmHost";
import type { Document, Op } from "../types";
import { applyM, suggestFastener, type HoleSite, type M16 } from "./fasteners";
import { planFastenerInsert } from "./fastenerPlan";
import { planAssemblyInsert, type PlanContext } from "./plan";
import { resolveItem } from "./catalog";

const at = (x: number, y: number, z: number): M16 => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];

describe("planFastenerInsert", () => {
  it("places four M3×10 into a plate on a NEMA 17, held by fastened mates the solver keeps", () => {
    loadWasm();
    let n = 0;
    let doc: Document = { id: "d", name: "T", units: "mm", tabs: { asm: { id: "asm", name: "Assembly 1", order: "W", kind: { type: "assembly", collections: {} } } } };
    const ctx = (): PlanContext => ({ doc, newId: (p) => `${p}${++n}`, between: (a) => (a ? `${a}V` : "V") });
    const apply = (op: Op) => (doc = docApply(doc, op));
    // The motor (fixed) at the origin, and a 5.5 mm plate on its face (a stand-in instance: any tab will do for the solver).
    const motor = planAssemblyInsert(ctx(), "asm", resolveItem("nema-stepper", "NEMA 17 48mm").pick!, [at(0, 0, 0)]);
    apply({ op: "batch", ops: motor.ops });
    const plate = planAssemblyInsert(ctx(), "asm", resolveItem("ball-bearing", "608").pick!, [at(0, 0, 0)]);
    apply({ op: "batch", ops: plate.ops });
    const plateId = plate.instances[0].id, motorId = motor.instances[0].id;
    const xy = [[15.5, 15.5], [-15.5, 15.5], [-15.5, -15.5], [15.5, -15.5]];
    const plateSites: HoleSite[] = xy.map(([x, y]) => ({ instance: plateId, feature: "h", label: "Hole 1", entry: [x, y, 5.5], exit: [x, y, 0], axis: [0, 0, -1], diameter: 3.4, role: "clearance", size: "M3", blind: false }));
    const motorSites: HoleSite[] = xy.map(([x, y]) => ({ instance: motorId, feature: "m", label: "Mounting holes", entry: [x, y, 0], exit: [x, y, -4.5], axis: [0, 0, -1], diameter: 2.5, role: "tapped", size: "M3", blind: true }));
    const jobs = plateSites.map((site) => {
      const s = suggestFastener(site, motorSites);
      if ("error" in s) throw new Error(s.error);
      return { site, suggestion: s, partTransform: at(0, 0, 0) };
    });
    const plan = planFastenerInsert(ctx(), "asm", jobs);
    expect(plan.summary).toBe("4× ISO 4762 M3×10");
    expect(plan.screws).toHaveLength(4);
    apply({ op: "batch", ops: plan.ops });

    const tabs = Object.values(doc.tabs);
    expect(tabs.filter((t) => t.name === "ISO 4762 M3 socket head cap screw")).toHaveLength(1);
    const asm = doc.tabs.asm.kind as { collections: Record<string, Record<string, Record<string, unknown>>> };
    const inst = asm.collections.instances;
    for (const id of plan.screws) {
      const src = inst[id].source as { configuration: string };
      expect(src.configuration).toBe("M3×10");
      // Head underside on the plate's top face, on a hole's axis.
      const o = applyM(inst[id].transform as M16, [0, 0, 0]);
      expect(o[2]).toBeCloseTo(5.5, 9);
      expect(xy.some(([x, y]) => Math.abs(o[0] - x) < 1e-9 && Math.abs(o[1] - y) < 1e-9)).toBe(true);
      // The tip 10 mm down: 4.5 mm into the motor's thread.
      expect(applyM(inst[id].transform as M16, [0, 0, -10])[2]).toBeCloseTo(-4.5, 9);
    }
    // Fix the plate too, then solve: satisfied fastened mates move nothing.
    inst[plateId].fixed = true;
    const out = JSON.parse(gc.assembly_solve(JSON.stringify({
      instances: Object.values(inst), connectors: Object.values(asm.collections.connectors), mates: Object.values(asm.collections.mates), relations: [], groups: [], explode_steps: [],
    })));
    expect(out.error).toBeUndefined();
    expect(out.mates.every((m: { status: string }) => m.status === "satisfied")).toBe(true);
    for (const id of plan.screws) {
      const t = out.transforms[id] as M16;
      (inst[id].transform as M16).forEach((v, k) => expect(t[k]).toBeCloseTo(v, 6));
    }
  });

  it("adds nuts on open stacks, held by their screw", () => {
    loadWasm();
    let n = 0;
    let doc: Document = { id: "d", name: "T", units: "mm", tabs: { asm: { id: "asm", name: "Assembly 1", order: "W", kind: { type: "assembly", collections: {} } } } };
    const ctx = (): PlanContext => ({ doc, newId: (p) => `${p}${++n}`, between: (a) => (a ? `${a}V` : "V") });
    const part = planAssemblyInsert(ctx(), "asm", resolveItem("ball-bearing", "608").pick!, [at(0, 0, 0)]);
    doc = docApply(doc, { op: "batch", ops: part.ops });
    const site: HoleSite = { instance: part.instances[0].id, label: "Ø5.5 bore", entry: [0, 0, 8], exit: [0, 0, 0], axis: [0, 0, -1], diameter: 5.5, role: "clearance", size: "M5", blind: false };
    const s = suggestFastener(site, []);
    if ("error" in s) throw new Error(s.error);
    const plan = planFastenerInsert(ctx(), "asm", [{ site, suggestion: s, partTransform: at(0, 0, 0) }]);
    // 8 mm grip + 4.7 mm nut + 2 threads = 14.3 → 16.
    expect(plan.summary).toBe("ISO 4762 M5×16, ISO 4032 M5");
    doc = docApply(doc, { op: "batch", ops: plan.ops });
    const inst = (doc.tabs.asm.kind as { collections: Record<string, Record<string, { transform: M16 }>> }).collections.instances;
    // The nut's base on the exit face, its axis down the screw.
    expect(applyM(inst[plan.nuts[0]].transform, [0, 0, 0])).toEqual([0, 0, 0]);
    expect(applyM(inst[plan.nuts[0]].transform, [0, 0, 4.7])[2]).toBeCloseTo(-4.7, 9);
  });

  it("puts an ISO 7089 washer under each head, lengthening the screw by its thickness", () => {
    loadWasm();
    let n = 0;
    let doc: Document = { id: "d", name: "T", units: "mm", tabs: { asm: { id: "asm", name: "Assembly 1", order: "W", kind: { type: "assembly", collections: {} } } } };
    const ctx = (): PlanContext => ({ doc, newId: (p) => `${p}${++n}`, between: (a) => (a ? `${a}V` : "V") });
    const motor = planAssemblyInsert(ctx(), "asm", resolveItem("nema-stepper", "NEMA 17 48mm").pick!, [at(0, 0, 0)]);
    doc = docApply(doc, { op: "batch", ops: motor.ops });
    const plate = planAssemblyInsert(ctx(), "asm", resolveItem("ball-bearing", "608").pick!, [at(0, 0, 0)]);
    doc = docApply(doc, { op: "batch", ops: plate.ops });
    const site: HoleSite = { instance: plate.instances[0].id, feature: "h", label: "Hole 1", entry: [15.5, 15.5, 5.5], exit: [15.5, 15.5, 0], axis: [0, 0, -1], diameter: 3.4, role: "clearance", size: "M3", blind: false };
    const tapped: HoleSite = { instance: motor.instances[0].id, feature: "m", label: "Mounting holes", entry: [15.5, 15.5, 0], exit: [15.5, 15.5, -4.5], axis: [0, 0, -1], diameter: 2.5, role: "tapped", size: "M3", blind: true };
    const s = suggestFastener(site, [tapped], { washer: true });
    if ("error" in s) throw new Error(s.error);
    // 5.5 mm plate + 0.5 mm washer + 4.5 mm thread = 10.5 → 12, which the 4.5 mm deep blind thread cannot take: 10.
    expect(s.washer).toEqual({ size: "M3", at: [15.5, 15.5, 5.5], thickness: 0.5 });
    expect(s.seat[2]).toBeCloseTo(6, 9);
    expect(s.why).toMatch(/^5\.5 mm grip \+ 0\.5 mm washer \+/);
    const plan = planFastenerInsert(ctx(), "asm", [{ site, suggestion: s, partTransform: at(0, 0, 0) }]);
    expect(plan.washers).toHaveLength(1);
    expect(plan.summary).toMatch(/ISO 7089 M3/);
    doc = docApply(doc, { op: "batch", ops: plan.ops });
    const asm = doc.tabs.asm.kind as { collections: Record<string, Record<string, Record<string, unknown>>> };
    const w = asm.collections.instances[plan.washers[0]];
    expect((w.source as { configuration: string }).configuration).toBe("M3");
    // The washer from the plate's face up to the head.
    expect(applyM(w.transform as M16, [0, 0, 0])).toEqual([15.5, 15.5, 5.5]);
    expect(applyM(w.transform as M16, [0, 0, 0.5])[2]).toBeCloseTo(6, 9);
    expect(applyM(asm.collections.instances[plan.screws[0]].transform as M16, [0, 0, 0])[2]).toBeCloseTo(6, 9);
    // Held to the plate by a fastened mate.
    expect(Object.values(asm.collections.mates).filter((m) => m.kind === "fastened")).toHaveLength(2);
    // A counterbored hole takes no washer, and says so.
    const cb = suggestFastener({ ...site, cbore: { diameter: 6.5, depth: 3 } }, [tapped], { washer: true });
    if ("error" in cb) throw new Error(cb.error);
    expect(cb.washer).toBeUndefined();
    expect(cb.warnings.join(" ")).toMatch(/No washer/);
  });
});
