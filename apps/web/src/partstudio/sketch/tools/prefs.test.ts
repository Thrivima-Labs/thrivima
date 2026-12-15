import { describe, expect, it } from "vitest";
import type { Inference } from "../inference";
import { DEFAULT_PREFS, filterClick, filterInference, gridStep, sanitize, sceneAnalysis, snapAllowed } from "./prefs";

const p = (patch: Partial<typeof DEFAULT_PREFS> = {}) => ({ ...DEFAULT_PREFS, ...patch });
const endSnap: Inference = { at: [10, 0], snap: { kind: "end", at: [10, 0], id: "p1" }, guides: [] };

describe("sketch settings", () => {
  it("stored values are checked: wrong types fall back, numbers are clamped", () => {
    const s = sanitize({ grid: "yes", snapRadius: 99, lengthDigits: -3, snapMid: false, extra: 1 });
    expect(s.grid).toBe(true);
    expect(s.snapRadius).toBe(24);
    expect(s.lengthDigits).toBe(0);
    expect(s.snapMid).toBe(false);
    expect(s).not.toHaveProperty("extra");
    expect(sanitize(null)).toEqual(DEFAULT_PREFS);
  });

  it("a snap kind switched off drops the snap", () => {
    expect(filterInference(endSnap, [10.2, 0.1], false, 5, p())).toBe(endSnap);
    expect(filterInference(endSnap, [10.2, 0.1], false, 5, p({ snapEnd: false }))).toEqual({ at: [10.2, 0.1], snap: null, guides: [] });
    expect(snapAllowed("mid", p({ snapMid: false }))).toBe(false);
    expect(snapAllowed("horizontal", p({ snapGuides: false }))).toBe(false);
    // Kinds this store doesn't know (a later "intersection" snap from S3) pass.
    expect(snapAllowed("something-new", p())).toBe(true);
  });

  it("grid snap lands a pointer that snapped to nothing on the grid; Shift leaves it alone", () => {
    expect(filterInference(null, [7.4, 12.6], false, 5, p({ gridSnap: true }))?.at).toEqual([5, 15]);
    expect(filterInference(null, [7.4, 12.6], false, 5, p({ gridSnap: true, gridStep: 2 }))?.at).toEqual([8, 12]);
    expect(filterInference(null, [7.4, 12.6], true, 5, p({ gridSnap: true }))).toBeNull();
    // A real snap wins over the grid.
    expect(filterInference(endSnap, [10.2, 0.1], false, 5, p({ gridSnap: true }))).toBe(endSnap);
    expect(gridStep(null, p())).toBe(1);
  });

  it("clicks: without automatic coincidence a click makes its own point; grid snap rounds it", () => {
    const onPoint = { id: "p1", x: 10, y: 0 };
    expect(filterClick(onPoint, false, 5, p())).toBe(onPoint);
    expect(filterClick(onPoint, false, 5, p({ autoCoincident: false }))).toEqual({ id: null, x: 10, y: 0, snap: undefined });
    const origin = { id: null, x: 0, y: 0, snap: { kind: "origin" as const } };
    // The origin stays fixed there: that is a snap, not a join.
    expect(filterClick(origin, false, 5, p({ autoCoincident: false })).snap?.kind).toBe("origin");
    expect(filterClick({ id: null, x: 3, y: 0, on: "l1" }, false, 5, p({ snapOnCurve: false })).on).toBeUndefined();
    expect(filterClick({ id: null, x: 7.4, y: 12.6 }, false, 5, p({ gridSnap: true }))).toMatchObject({ x: 5, y: 15 });
  });

  it("DOF colours off draws everything alike, but conflicts stay red", () => {
    const a = { status: "fully_constrained", constrained_points: ["p1"], dof: 0, unsatisfied: [] };
    expect(sceneAnalysis(a, p({ dofColours: false }))).toMatchObject({ status: "under_constrained", constrained_points: [] });
    const bad = { ...a, status: "conflicting" };
    expect(sceneAnalysis(bad, p({ dofColours: false }))).toBe(bad);
  });
});

describe("document units", () => {
  it("lengths read in the document's unit and bare typed numbers mean it", async () => {
    const { bareToMm, formatSketchLength, setSketchUnits, sketchLengthText } = await import("./prefs");
    setSketchUnits("in");
    expect(formatSketchLength(25.4)).toBe("1.000 in");
    expect(sketchLengthText(12.7)).toBe("0.500");
    expect(bareToMm(2)).toBeCloseTo(50.8, 12);
    setSketchUnits(undefined);
    expect(formatSketchLength(25.4)).toBe("25.40 mm");
    expect(bareToMm(2)).toBe(2);
  });
});
