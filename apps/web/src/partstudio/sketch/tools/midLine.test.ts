import { beforeAll, describe, expect, it } from "vitest";
import { spot } from "../draw";
import { emptySketch, type SConstraint } from "../sketchModel";
import { clickSpec } from "./clickTools";
import { midLine } from "./shapes2";
import { danglingRefs, drag, loadSolver, pos, solve } from "./testSolver";

beforeAll(loadSolver);

const ok = <T extends object>(r: T | { error: string }): T => {
  if ("error" in r) throw new Error(r.error);
  return r;
};
const fix = (p: string, x: number, y: number): SConstraint => ({ type: "fix", p, x, y });

describe("Midpoint line", () => {
  it("runs out both ways from the first click, which stays its midpoint", () => {
    const r = ok(midLine(emptySketch(), spot(10, 5), spot(20, 12)));
    expect(danglingRefs(r.sketch)).toEqual([]);
    const line = r.sketch.entities.find((e) => e.type === "line")!;
    const mid = r.sketch.constraints.find((k) => k.type === "midpoint")!;
    expect(mid.type === "midpoint" && mid.line).toBe(line.id);
    const res = solve(r.sketch);
    // A free line (4) whose midpoint is a point of its own held to it.
    expect(res.dof).toBe(4);
    expect(res.max_residual).toBeLessThan(1e-9);
    if (line.type !== "line" || mid.type !== "midpoint") throw new Error("shape");
    expect(pos(res.sketch, line.p1)).toEqual([0, -2]);
    // Dragging an end swings the other about the pinned middle.
    const s = { ...r.sketch, constraints: [...r.sketch.constraints, fix(mid.p, 10, 5)] };
    const d = drag(s, line.p2, 30, 5);
    const a = pos(d.sketch, line.p1), b = pos(d.sketch, line.p2);
    expect((a[0] + b[0]) / 2).toBeCloseTo(10, 6);
    expect((a[1] + b[1]) / 2).toBeCloseTo(5, 6);
  });

  it("a typed length is a dimension, and a near-level line is made horizontal", () => {
    const r = ok(midLine(emptySketch(), spot(0, 0), spot(10, 0.2), { length: 40 }));
    expect(r.sketch.constraints).toContainEqual(expect.objectContaining({ type: "length", d: 40 }));
    expect(r.sketch.constraints.some((k) => k.type === "horizontal")).toBe(true);
    const res = solve(r.sketch);
    expect(res.max_residual).toBeLessThan(1e-9);
    const line = res.sketch.entities.find((e) => e.type === "line")!;
    if (line.type !== "line") throw new Error("shape");
    expect(Math.hypot(...pos(res.sketch, line.p2))).toBeCloseTo(20, 6);
  });

  it("refuses an end on the middle, and its click spec places the typed end at half the length", () => {
    expect(midLine(emptySketch(), spot(3, 3), spot(3, 3))).toHaveProperty("error");
    const spec = clickSpec("line-mid")!;
    expect(spec.steps).toBe(2);
    const next = spec.next([spot(0, 0)], [5, 0], { length: 30 }, { sides: 6, circumscribed: false, splineMode: "through", cornerRadius: 3, rho: 0.5, divideCount: 4 });
    expect("at" in next && next.at[0]).toBeCloseTo(15, 9);
  });
});
