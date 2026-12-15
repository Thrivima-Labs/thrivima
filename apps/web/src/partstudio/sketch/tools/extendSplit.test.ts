import { beforeAll, describe, expect, it } from "vitest";
import { drawArc, drawCircle, drawLine, drawRect, spot } from "../draw";
import { emptySketch, type Sketch } from "../sketchModel";
import { extend, planExtend, planSplit, split } from "./extendSplit";
import { danglingRefs, loadSolver, pos, solve } from "./testSolver";

beforeAll(loadSolver);

const twoLines = (): Sketch => {
  // A horizontal line from (0,0) to (10,0), and a wall at x = 30.
  let s = drawLine(emptySketch(), spot(0, 0), spot(10, 0)).sketch;
  s = drawLine(s, spot(30, -20), spot(30, 20)).sketch;
  return s;
};

describe("extend", () => {
  it("runs a line's end on to the next curve and ties it there", () => {
    const r = extend(twoLines(), "l1", [9, 0]);
    if (!r.ok) throw new Error(r.error);
    expect(r.plan.to[0]).toBeCloseTo(30);
    expect(r.sketch.constraints).toContainEqual({ type: "point_on_line", p: "p2", line: "l2" });
    const res = solve(r.sketch);
    expect(res.status).not.toBe("conflicting");
    expect(pos(res.sketch, "p2")[0]).toBeCloseTo(30, 6);
  });
  it("an end held where it was typed: the pins it outgrows go, the ones that still hold stay (p3-2d2)", () => {
    const s0 = twoLines();
    // Typed "@10, 0" from a fixed start: X 10 and an alignment in Y.
    const s: Sketch = {
      ...s0,
      constraints: [...s0.constraints, { type: "fix", p: "p1", x: 0, y: 0 }, { type: "h_distance", a: "p1", b: "p2", d: 10 }, { type: "v_distance", a: "p1", b: "p2", d: 0, align: true }, { type: "length", line: "l1", d: 10 }],
    };
    const r = extend(s, "l1", [9, 0]);
    if (!r.ok) throw new Error(r.error);
    expect(r.sketch.constraints.some((c) => c.type === "h_distance" && c.b === "p2")).toBe(false);
    expect(r.sketch.constraints.some((c) => c.type === "length")).toBe(false);
    expect(r.sketch.constraints).toContainEqual({ type: "v_distance", a: "p1", b: "p2", d: 0, align: true });
    expect(r.dropped).toBe(2);
    const res = solve(r.sketch);
    expect(res.status).not.toBe("conflicting");
    expect(pos(res.sketch, "p2")[0]).toBeCloseTo(30, 6);
  });
  it("picks the nearer end, and says when nothing is ahead", () => {
    expect(planExtend(twoLines(), "l1", [1, 0])).toHaveProperty("error");
  });
  it("gives a shared end its own point", () => {
    let s = twoLines();
    s = drawLine(s, { id: "p2", x: 10, y: 0 }, spot(10, 10)).sketch;
    const r = extend(s, "l1", [9, 0]);
    if (!r.ok) throw new Error(r.error);
    // The other line keeps p2 where it was; l1 ends at a new point on the wall.
    expect(pos(r.sketch, "p2")).toEqual([10, 0]);
    const l1 = r.sketch.entities.find((e) => e.id === "l1")!;
    expect(l1.type === "line" && l1.p2).not.toBe("p2");
    expect(danglingRefs(r.sketch)).toEqual([]);
  });
  it("runs an arc round to a line", () => {
    // A quarter arc from (10,0) to (0,10) about the origin, and a line across at y = -5.
    let s = drawArc(emptySketch(), spot(0, 0), spot(10, 0), spot(0, 10));
    s = drawLine(s, spot(-20, -5), spot(20, -5)).sketch;
    const r = extend(s, "a1", [9.9, 0.5]);
    if (!r.ok) throw new Error(r.error);
    expect(r.plan.to[1]).toBeCloseTo(-5, 6);
    expect(r.plan.to[0]).toBeGreaterThan(0);
    expect(solve(r.sketch).status).not.toBe("conflicting");
  });
  it("refuses circles", () => {
    expect(planExtend(drawCircle(emptySketch(), spot(0, 0), 5), "c1", [5, 0])).toHaveProperty("error");
  });
});

describe("split", () => {
  it("breaks a line in two that stay in line, keeping its constraints", () => {
    const s = drawRect(emptySketch(), spot(0, 0), spot(40, 20), { width: 40, height: 20 });
    const plan = planSplit(s, "l1", [15, 0.2], 0.5);
    if ("error" in plan) throw new Error(plan.error);
    const r = split(s, plan);
    if (!r.ok) throw new Error(r.error);
    expect(r.sketch.entities.filter((e) => e.type === "line")).toHaveLength(5);
    // The width stays as the distance between the old ends; both pieces horizontal.
    expect(r.sketch.constraints).toContainEqual({ type: "distance", a: "p1", b: "p3", d: 40 });
    expect(r.sketch.constraints.filter((c) => c.type === "horizontal")).toHaveLength(3);
    const before = solve(s), after = solve(r.sketch);
    expect(after.status).not.toBe("conflicting");
    expect(after.status).not.toBe("redundant");
    // One new point that slides along the line: one more degree of freedom.
    expect(after.dof).toBe(before.dof + 1);
  });
  it("snaps to a crossing and ties the new point to the other curve", () => {
    let s = drawLine(emptySketch(), spot(0, 0), spot(40, 0), { infer: false }).sketch;
    s = drawLine(s, spot(10, -10), spot(10, 10)).sketch;
    const plan = planSplit(s, "l1", [10.3, 0.1], 1);
    if ("error" in plan) throw new Error(plan.error);
    expect(plan.crossing).toBe("l2");
    expect(plan.at[0]).toBeCloseTo(10);
    const r = split(s, plan);
    if (!r.ok) throw new Error(r.error);
    expect(r.sketch.constraints).toContainEqual({ type: "point_on_line", p: r.point, line: "l2" });
  });
  it("splits at a point already on the line: a T-junction, nothing redundant", () => {
    // A line whose end lies on a wall (held there by an on-curve constraint).
    let s = drawLine(emptySketch(), spot(0, -20), spot(0, 20)).sketch;
    s = drawLine(s, spot(-20, 0), spot(0, 0)).sketch;
    s = { ...s, constraints: [...s.constraints, { type: "point_on_line", p: "p4", line: "l1" }] };
    const plan = planSplit(s, "l1", [0.2, 0.1], 1);
    if ("error" in plan) throw new Error(plan.error);
    expect(plan.point).toBe("p4");
    const r = split(s, plan);
    if (!r.ok) throw new Error(r.error);
    expect(r.point).toBe("p4");
    expect(r.sketch.points).toHaveLength(s.points.length);
    expect(r.sketch.constraints.some((c) => c.type === "point_on_line" && c.p === "p4")).toBe(false);
    const before = solve(s), after = solve(r.sketch);
    expect(after.status).not.toBe("redundant");
    expect(after.dof).toBe(before.dof);
  });

  it("splits an arc on its circle", () => {
    const s = drawArc(emptySketch(), spot(0, 0), spot(10, 0), spot(-10, 0));
    const plan = planSplit(s, "a1", [0, 11], 0.1);
    if ("error" in plan) throw new Error(plan.error);
    const r = split(s, plan);
    if (!r.ok) throw new Error(r.error);
    const res = solve(r.sketch);
    expect(res.status).not.toBe("redundant");
    expect(r.sketch.entities.filter((e) => e.type === "arc")).toHaveLength(2);
  });
  it("refuses circles and the very ends", () => {
    expect(planSplit(drawCircle(emptySketch(), spot(0, 0), 5), "c1", [5, 0], 0.1)).toHaveProperty("error");
    const s = drawLine(emptySketch(), spot(0, 0), spot(40, 0)).sketch;
    expect(planSplit(s, "l1", [0, 0], 0.1)).toHaveProperty("error");
  });
  it("reports constraints it can't keep", () => {
    let s = drawLine(emptySketch(), spot(0, 0), spot(40, 0)).sketch;
    s = drawLine(s, spot(0, 10), spot(40, 10)).sketch;
    s = { ...s, constraints: [...s.constraints, { type: "equal", a: "l1", b: "l2" }] };
    const plan = planSplit(s, "l1", [20, 0], 0.1);
    if ("error" in plan) throw new Error(plan.error);
    const r = split(s, plan);
    if (!r.ok) throw new Error(r.error);
    expect(r.dropped).toEqual(["Equal"]);
  });
});
