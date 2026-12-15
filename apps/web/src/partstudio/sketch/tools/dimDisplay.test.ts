import { beforeAll, describe, expect, it } from "vitest";
import { asSketch, type SConstraint, type Sketch } from "../sketchModel";
import { dimensionLabel, drivenOf, makeDriven, makeDriving, setDimensionText, toggleRadiusDiameter } from "./dimDisplay";
import { loadSolver, solve } from "./testSolver";

beforeAll(loadSolver);

const circle = (k: SConstraint[]): Sketch => ({
  points: [{ id: "c", x: 0, y: 0 }],
  entities: [{ type: "circle", id: "o", center: "c", r: 5 }],
  constraints: [{ type: "fix", p: "c", x: 0, y: 0 }, ...k],
});
const ok = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error((r as unknown as { error: string }).error);
  return r as Extract<T, { ok: true }>;
};

describe("radius ⇄ diameter", () => {
  it("doubles the value and keeps a variable", () => {
    const r = ok(toggleRadiusDiameter(circle([{ type: "radius", circle: "o", r: 5 }]), 1));
    expect(r.sketch.constraints[1]).toEqual({ type: "diameter", circle: "o", d: 10 });
    const v = ok(toggleRadiusDiameter(circle([{ type: "radius", circle: "o", r: 5, expr: "rad" } as SConstraint]), 1));
    expect(v.sketch.constraints[1]).toMatchObject({ type: "diameter", d: 10, expr: "(rad) * 2" });
    const back = ok(toggleRadiusDiameter(r.sketch, 1));
    expect(back.sketch.constraints[1]).toEqual({ type: "radius", circle: "o", r: 5 });
    expect(toggleRadiusDiameter(r.sketch, 0)).toMatchObject({ ok: false });
  });
});

describe("driving ⇄ driven", () => {
  it("a driven dimension constrains nothing (one DOF back) and survives loading; made driving it takes its measured value", () => {
    const s = circle([{ type: "radius", circle: "o", r: 5 }]);
    expect(solve(s).dof).toBe(0);
    const d = ok(makeDriven(s, 1));
    expect(d.sketch.constraints).toHaveLength(1);
    expect(drivenOf(d.sketch)).toHaveLength(1);
    expect(solve(d.sketch).dof).toBe(1);
    // The stored JSON keeps it (asSketch is how the app reads a feature's geometry).
    const loaded = asSketch(JSON.parse(JSON.stringify(d.sketch)));
    expect(drivenOf(loaded)).toHaveLength(1);
    const grown = { ...loaded, entities: [{ type: "circle" as const, id: "o", center: "c", r: 7.5 }] };
    const back = ok(makeDriving(grown, 0));
    expect(back.sketch.constraints.at(-1)).toMatchObject({ type: "radius", r: 7.5 });
    expect(drivenOf(back.sketch)).toEqual([]);
    expect("driven" in back.sketch).toBe(false);
  });
});

describe("dimension text", () => {
  it("prefix and suffix wrap the value; an override replaces it and is marked", () => {
    const s = circle([{ type: "diameter", circle: "o", d: 10 }]);
    const t = ok(setDimensionText(s, 1, { prefix: "4× ", suffix: " THRU" }));
    expect(dimensionLabel(t.sketch.constraints[1], 10).text).toBe("4× ⌀10.00 mm THRU");
    const o = ok(setDimensionText(s, 1, { override: "SEE NOTE 3" }));
    const lab = dimensionLabel(o.sketch.constraints[1], 10);
    expect(lab).toMatchObject({ text: "SEE NOTE 3*", overridden: true });
    expect(lab.title).toMatch(/overridden: measures ⌀10.00 mm/);
    const cleared = ok(setDimensionText(o.sketch, 1, {}));
    expect("display" in cleared.sketch.constraints[1]).toBe(false);
    expect(dimensionLabel(s.constraints[1], 10, { driven: true }).text).toBe("(⌀10.00 mm)");
  });
});
