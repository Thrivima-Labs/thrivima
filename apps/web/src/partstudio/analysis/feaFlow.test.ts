import { describe, expect, it } from "vitest";
import { draggedForce, nextStep, niceForce, type FlowState } from "./feaFlow";
import { compareFeaWith, getRunningFea, setStoredFea, startFeaRun } from "./feaStore";
import { modelKeyOf } from "../../shell/verdictBandState";

const ready: FlowState = { material: true, fixture: true, load: true, missing: 0, running: false, result: false, stale: false };

describe("the next step", () => {
  it("names one thing at every stage", () => {
    expect(nextStep({ ...ready, material: false, fixture: false, load: false })).toMatch(/Suggest a set-up/);
    expect(nextStep({ ...ready, fixture: false })).toMatch(/Fix/);
    expect(nextStep({ ...ready, load: false })).toMatch(/Push/);
    expect(nextStep(ready)).toMatch(/Ready to run/);
    expect(nextStep({ ...ready, missing: 1, result: true })).toMatch(/renamed/);
    expect(nextStep({ ...ready, result: true, stale: true })).toMatch(/again/);
    expect(nextStep({ ...ready, result: true, verdict: "unproven" })).toMatch(/refine/);
    expect(nextStep({ ...ready, result: true, verdict: "not_safe" })).toMatch(/reshape/);
    expect(nextStep({ ...ready, result: true, verdict: "safe" })).toBeNull();
    expect(nextStep({ ...ready, running: true })).toBeNull();
  });
});

describe("dragging a load arrow", () => {
  const tip = { x: 100, y: 100 }, tail = { x: 100, y: 50 };
  it("scales the force with the arrow's length", () => {
    expect(draggedForce(50, tip, tail, { x: 0, y: -50 })).toBe(100);
    expect(draggedForce(50, tip, tail, { x: 0, y: 25 })).toBe(25);
    // Sideways is not along the arrow.
    expect(draggedForce(50, tip, tail, { x: 40, y: 0 })).toBe(50);
  });
  it("never reaches zero or turns the force round", () => {
    expect(draggedForce(50, tip, tail, { x: 0, y: 500 })).toBe(2.5);
  });
  it("still works on an arrow seen end-on", () => {
    expect(draggedForce(50, tip, { x: 101, y: 100 }, { x: 0, y: -60 })).toBe(100);
  });
  it("rounds to two figures", () => {
    expect([niceForce(52.83), niceForce(0.1234), niceForce(1984)]).toEqual([53, 0.12, 2000]);
  });
});

describe("which geometry a result belongs to", () => {
  it("changes when a vertex moves, though the count and the volume do not", () => {
    const a = { id: "b", positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]) };
    const moved = { id: "b", positions: new Float32Array([1, 0, 0, 11, 0, 0, 1, 10, 0]) };
    expect(modelKeyOf([a])).toBe(modelKeyOf([{ id: "b", positions: a.positions.slice() }]));
    expect(modelKeyOf([a])).not.toBe(modelKeyOf([moved]));
  });
});

describe("a solve in progress", () => {
  it("is remembered outside the panel, and a second one stops the first", () => {
    const first = startFeaRun("d", "t");
    expect(getRunningFea("d", "t")).not.toBeNull();
    const second = startFeaRun("d", "t");
    expect(first.signal.aborted).toBe(true);
    first.done();
    expect(getRunningFea("d", "t")).not.toBeNull();
    second.done();
    expect(getRunningFea("d", "t")).toBeNull();
  });
});

describe("an applied candidate", () => {
  it("is compared with the part it came from, then with its own runs", () => {
    const run = (tabId: string, sf: number, resultKey = "k") => setStoredFea({ docId: "d2", tabId, out: { min_safety_factor: { value: sf } }, field: null, setupKey: "s", resultKey, target: 2, source: "panel" });
    run("bracket", 0.9);
    compareFeaWith("d2", "shape", "bracket", "the original part");
    expect(run("shape", 2.1)).toMatchObject({ previousOf: "the original part", previous: { minSafetyFactor: 0.9 } });
    const edited = run("shape", 2.6, "k2");
    expect(edited.previousOf).toBeUndefined();
    expect(edited.previous?.minSafetyFactor).toBe(2.1);
  });
});
