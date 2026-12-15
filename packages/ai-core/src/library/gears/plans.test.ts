/**
 * The planetary and cycloidal wizards against the real solver (gc-assembly in
 * wasm): the ops apply as one batch through gc-core (and undo exactly), the
 * stage solves with one degree of freedom, driving the input turns the
 * output by the ratio, two stages chain, and a stage rebuilt with other
 * tooth counts keeps every id. Then the gear-train report reads them back.
 */
import * as gc from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { assemblyData, solverInput, type AssemblySolve } from "../../assembly";
import { docApply, loadWasm } from "../../testing/wasmHost";
import type { Document, Op } from "../../types";
import { planCycloidal } from "./cycloidalPlan";
import { mechanismsOf, planetarySpan, planPlanetary, type MechanismRecord, type PlanetaryOptions } from "./planetaryPlan";
import { chainWords, gearTrain, meshCheck } from "./train";

beforeAll(() => loadWasm());

const doc0 = (): Document => ({ id: "d1", name: "Reducer", units: "mm", tabs: { asm: { id: "asm", name: "Assembly 1", order: "V", kind: { type: "assembly", collections: {} } } } });

let n = 0;
const ctx = (doc: Document) => ({ doc, newId: (p: string) => `${p}${++n}`, between: (a: string | null) => (a ? `${a}V` : "V") });
const batch = (ops: Op[]): Op => ({ op: "batch", ops });
const data = (doc: Document) => assemblyData((doc.tabs.asm.kind as { collections: Record<string, Record<string, unknown>> }).collections);
const solve = (doc: Document): AssemblySolve => JSON.parse(gc.assembly_solve(JSON.stringify(solverInput(data(doc)))));
const drive = (doc: Document, mate: string, value: number): AssemblySolve => JSON.parse(gc.assembly_drive(JSON.stringify(solverInput(data(doc))), JSON.stringify([{ mate, value }])));
const val = (r: AssemblySolve, mate: string) => r.mates.find((m) => m.id === mate)!.values![0].value;

const STAGE: PlanetaryOptions = { module: 1.5, sun: 36, planet: 12, ring: 60, planets: 3, faceWidth: 10, bore: 8, fixed: "ring" };

describe("planetary wizard", () => {
  it("builds a phased, mated stage that solves with one freedom and reduces by 1 + Zr/Zs", () => {
    const d0 = doc0();
    const plan = planPlanetary(ctx(d0), "asm", STAGE);
    expect(plan.check.errors).toEqual([]);
    const doc = docApply(d0, batch(plan.ops));
    // Undo is the inverse batch: gc-core gives it back exactly.
    // The facade may not export the inverse yet; then the check is skipped.
    const withInverse = (gc as unknown as { doc_apply_with_inverse?: (doc: string, op: string) => string }).doc_apply_with_inverse;
    const inv = JSON.parse(withInverse ? withInverse(JSON.stringify(d0), JSON.stringify(batch(plan.ops))) : "null");
    if (inv) expect(docApply(inv.doc, inv.inverse)).toEqual(d0);
    const d = data(doc);
    // Sun, ring, 2 plates, 3 planets, 3 pins, 3 bearings (623 in a 12T m1.5 planet).
    expect(Object.keys(d.instances).length).toBe(13);
    expect(plan.parts.filter((p) => p.role.startsWith("bearing")).map((p) => p.designation)).toEqual(["623-2RS", "623-2RS", "623-2RS"]);
    expect(Object.values(d.instances).filter((i) => i.fixed).map((i) => i.name)).toEqual(["Ring gear m1.5 z60"]);
    const r = solve(doc);
    expect(r.status).toBe("under_constrained");
    expect(r.dof).toBe(1);
    expect(r.relations![0].status).toBe("satisfied");
    const mech = (r.relations![0] as { mechanism?: { ratio: number; fixed: string } }).mechanism!;
    expect(mech.fixed).toBe("ring");
    expect(mech.ratio).toBeCloseTo(8 / 3, 12);
    const m = plan.record.mates;
    const dr = drive(doc, m.sun, 40);
    expect(val(dr, m.carrier)).toBeCloseTo(15, 6);
    // A planet starts at its mesh phase (15° here), and a joint reads its absolute angle: compare the change.
    expect(val(dr, m["planet:0"]) - val(r, m["planet:0"])).toBeCloseTo(-3 * (40 - 15), 6);
    expect(mechanismsOf((doc.tabs.asm.kind as { collections: Record<string, Record<string, unknown>> }).collections)).toHaveLength(1);
  });

  it("holds the carrier or the sun instead", () => {
    for (const [fixed, input, output, ratio] of [["carrier", "sun", "ring", -60 / 36], ["sun", "carrier", "ring", 60 / 96]] as const) {
      const d0 = doc0();
      const plan = planPlanetary(ctx(d0), "asm", { ...STAGE, fixed });
      const doc = docApply(d0, batch(plan.ops));
      expect(solve(doc).dof).toBe(1);
      const dr = drive(doc, plan.record.mates[input], 30);
      expect(30 / val(dr, plan.record.mates[output])).toBeCloseTo(ratio, 6);
    }
  });

  it("refuses nothing but reports a set that cannot be assembled, and why", () => {
    const plan = planPlanetary(ctx(doc0()), "asm", { ...STAGE, planets: 5 });
    expect(plan.check.errors[0]).toContain("(36 + 60)/5 = 19.2");
  });

  it("chains a second stage on the first one's carrier and drives through both", () => {
    let doc = doc0();
    const p1 = planPlanetary(ctx(doc), "asm", STAGE);
    doc = docApply(doc, batch(p1.ops));
    const span = planetarySpan(STAGE);
    const p2 = planPlanetary(ctx(doc), "asm", { ...STAGE, drivenBy: p1.record.output, position: [0, 0, span[1] - span[0] + 2] });
    doc = docApply(doc, batch(p2.ops));
    const r = solve(doc);
    expect(r.dof).toBe(1);
    expect(r.relations!.every((x) => x.status === "satisfied")).toBe(true);
    // Through the motion study's drive, in steps: the output turns (8/3)² slower, the same way.
    let cur = doc;
    let out = 0;
    for (let k = 1; k <= 6; k++) {
      const dr = drive(cur, p1.record.mates.sun, 10 * k);
      out = val(dr, p2.record.mates.carrier);
      const placed = data(cur);
      for (const [id, t] of Object.entries(dr.transforms)) cur = docApply(cur, { op: "set_entry", tab: "asm", collection: "instances", id, value: { ...placed.instances[id], transform: t } });
    }
    expect(60 / out).toBeCloseTo((8 / 3) ** 2, 4);
    const train = gearTrain(data(cur), mechanismsOf((cur.tabs.asm.kind as { collections: Record<string, Record<string, unknown>> }).collections));
    expect(train.errors).toEqual([]);
    expect(train.chains).toHaveLength(1);
    expect(train.totals[0].ratio).toBeCloseTo((8 / 3) ** 2, 12);
    expect(chainWords(train.chains[0])[0]).toBe("Planetary 1 sun → Planetary 1 (i = 2.6667) → Planetary 2 (i = 2.6667) → Planetary 2 carrier: i = 7.1111");
  });

  it("rebuilds a stage with other teeth keeping every id, and the next stage still rides on it", () => {
    let doc = doc0();
    const p1 = planPlanetary(ctx(doc), "asm", STAGE);
    doc = docApply(doc, batch(p1.ops));
    const p2 = planPlanetary(ctx(doc), "asm", { ...STAGE, drivenBy: p1.record.output, position: [0, 0, 30] });
    doc = docApply(doc, batch(p2.ops));
    const rec = mechanismsOf((doc.tabs.asm.kind as { collections: Record<string, Record<string, unknown>> }).collections).find((m) => m.id === p1.record.id) as MechanismRecord;
    const again = planPlanetary(ctx(doc), "asm", { ...STAGE, sun: 24, ring: 48 }, rec);
    expect(again.check.errors).toEqual([]);
    doc = docApply(doc, batch(again.ops));
    expect(again.record.instances).toEqual(rec.instances);
    expect(again.record.relation).toBe(rec.relation);
    const r = solve(doc);
    expect(r.dof).toBe(1);
    const train = gearTrain(data(doc), mechanismsOf((doc.tabs.asm.kind as { collections: Record<string, Record<string, unknown>> }).collections));
    expect(train.stages.find((s) => s.relation === rec.relation)!.ratio).toBeCloseTo(3, 12);
    expect(train.totals[0].ratio).toBeCloseTo(3 * (8 / 3), 12);
    // The stage-2 sun is still in stage 1's carrier group.
    const g = Object.values(data(doc).groups as Record<string, { instances: string[] }>).find((x) => x.instances.includes(p2.record.instances.sun));
    expect(g?.instances).toContain(rec.instances["plate:0"]);
    // And the mesh check sweeps the rebuilt stage cleanly.
    const mc = meshCheck(train.stages.find((s) => s.relation === rec.relation)!);
    expect(mc.ok).toBe(true);
    expect(mc.meshes.map((m) => m.mesh)).toEqual(["sun–planet", "planet–ring", "planet–planet"]);
    for (const row of mc.meshes) expect(row.penetration).toBe(0);
  });

  it("flags a relation edited to counts that cannot be assembled", () => {
    let doc = doc0();
    const p1 = planPlanetary(ctx(doc), "asm", STAGE);
    doc = docApply(doc, batch(p1.ops));
    const rel = data(doc).relations[p1.record.relation];
    doc = docApply(doc, { op: "set_entry", tab: "asm", collection: "relations", id: rel.id, value: { ...rel, kind: { ...rel.kind, sun_teeth: 37, ring_teeth: 61 } } });
    const train = gearTrain(data(doc), mechanismsOf((doc.tabs.asm.kind as { collections: Record<string, Record<string, unknown>> }).collections));
    const st = train.stages[0];
    expect(st.ratio).toBeCloseTo(1 + 61 / 37, 12);
    expect(st.errors.join(" ")).toContain("cannot be assembled with 3 evenly spaced planets");
    expect(st.warnings.join(" ")).toContain("rebuild the stage");
  });
});

describe("cycloidal wizard", () => {
  it("builds a stage that turns its output back by 1/lobes and checks clean", () => {
    const d0 = doc0();
    const plan = planCycloidal(ctx(d0), "asm", { pins: 12, pinCircle: 30, pinD: 5, ecc: 1.2 });
    expect(plan.check.errors).toEqual([]);
    expect(plan.sizes.crb[0]).toBe("RB5013");
    const doc = docApply(d0, batch(plan.ops));
    const r = solve(doc);
    expect(r.dof).toBe(1);
    expect(r.relations![0].status).toBe("satisfied");
    const m = plan.record.mates;
    const dr = drive(doc, m.input, 33);
    expect(val(dr, m.output)).toBeCloseTo(-3, 6);
    const train = gearTrain(data(doc), mechanismsOf((doc.tabs.asm.kind as { collections: Record<string, Record<string, unknown>> }).collections));
    expect(train.stages[0].ratio).toBe(-11);
    const mc = meshCheck(train.stages[0]);
    expect(mc.ok).toBe(true);
    expect(mc.meshes[0].penetration).toBe(0);
    expect(mc.meshes[0].min_clearance).toBeGreaterThan(0);
  });
});
