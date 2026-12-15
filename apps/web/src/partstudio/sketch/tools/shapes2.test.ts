import { beforeAll, describe, expect, it } from "vitest";
import { spot } from "../draw";
import { emptySketch, type SConstraint, type Sketch } from "../sketchModel";
import { arc3Slot, arc3SlotGeometry, centerSlot, circle2, circle3, edgeCenterRect, polygonByEdge, roundedRect, tangentCircle, tangentCircleGeometry } from "./shapes2";
import { danglingRefs, drag, loadSolver, pos, solve } from "./testSolver";
import { hiddenIds } from "./meta";

beforeAll(loadSolver);

const ok = <T extends object>(r: T | { error: string }): T => {
  if ("error" in r) throw new Error(r.error);
  return r;
};
const fix = (p: string, x: number, y: number): SConstraint => ({ type: "fix", p, x, y });
const near = (a: [number, number], b: [number, number], tol = 1e-6) => expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeLessThan(tol);
function check(s: Sketch, dof: number) {
  expect(danglingRefs(s)).toEqual([]);
  const r = solve(s);
  expect(r.status).not.toBe("redundant");
  expect(r.status).not.toBe("conflicting");
  expect(r.dof).toBe(dof);
  expect(r.max_residual).toBeLessThan(1e-6);
  return r;
}
const fixedLine = (x1: number, y1: number, x2: number, y2: number, id: string): Sketch => ({
  points: [{ id: `${id}a`, x: x1, y: y1 }, { id: `${id}b`, x: x2, y: y2 }],
  entities: [{ type: "line", id, p1: `${id}a`, p2: `${id}b` }],
  constraints: [fix(`${id}a`, x1, y1), fix(`${id}b`, x2, y2)],
});
const merge = (...ss: Sketch[]): Sketch => ({ points: ss.flatMap((s) => s.points), entities: ss.flatMap((s) => s.entities), constraints: ss.flatMap((s) => s.constraints) });

describe("2-point circle", () => {
  it("has the two clicks at the ends of a diameter: the circle's 3 DOF and the diameter's turn", () => {
    const r = ok(circle2(emptySketch(), spot(0, 0), spot(10, 0)));
    const res = check(r.sketch, 4);
    const c = res.sketch.entities.find((e) => e.type === "circle")!;
    expect(c.type === "circle" && c.r).toBeCloseTo(5, 9);
  });
  it("a typed diameter locks as a dimension and keeps the points on the diameter when dragged", () => {
    const r = ok(circle2(emptySketch(), spot(0, 0), spot(3, 4), { diameter: 20 }));
    expect(r.sketch.constraints.some((k) => k.type === "diameter" && k.d === 20)).toBe(true);
    const s = { ...r.sketch, constraints: [...r.sketch.constraints, fix("p1", 0, 0)] };
    check(s, 1);
    const d = drag(s, "p2", 0, 30);
    expect(Math.hypot(...pos(d.sketch, "p2"))).toBeCloseTo(20, 6);
    near(pos(d.sketch, "p3"), [pos(d.sketch, "p2")[0] / 2, pos(d.sketch, "p2")[1] / 2]);
  });
  it("refuses two clicks at one spot", () => {
    expect(circle2(emptySketch(), spot(1, 1), spot(1, 1))).toHaveProperty("error");
  });
});

describe("3-point circle", () => {
  it("passes through the three clicks (circumcircle)", () => {
    const r = ok(circle3(emptySketch(), spot(0, 0), spot(10, 0), [0, 10]));
    const res = check(r.sketch, 6);
    near(pos(res.sketch, "p4"), [5, 5]);
  });
  it("refuses three points in a line", () => {
    expect(circle3(emptySketch(), spot(0, 0), spot(5, 0), [10, 0])).toHaveProperty("error");
  });
});

describe("tangent circles", () => {
  it("three lines: the incircle of the triangle they make (3-4-5 → r = 1)", () => {
    const s = merge(fixedLine(0, 0, 4, 0, "b"), fixedLine(4, 0, 4, 3, "v"), fixedLine(4, 3, 0, 0, "h"));
    const g = tangentCircleGeometry(s, ["b", "v", "h"], [3, 1]);
    expect("error" in g).toBe(false);
    if ("error" in g) return;
    expect(g.r).toBeCloseTo(1, 9);
    near(g.c, [3, 1], 1e-9);
    const r = ok(tangentCircle(s, ["b", "v", "h"], [3, 1]));
    check(r.sketch, 0);
  });
  it("two lines and a radius: in the corner the pointer is in, with the radius locked", () => {
    const s = merge(fixedLine(0, 0, 20, 0, "x"), fixedLine(0, 0, 0, 20, "y"));
    const r = ok(tangentCircle(s, ["x", "y"], [6, 4], { radius: 5 }));
    const res = check(r.sketch, 0);
    const c = res.sketch.entities.find((e) => e.type === "circle")!;
    if (c.type !== "circle") throw new Error();
    near(pos(res.sketch, c.center), [5, 5]);
  });
  it("two curves without a radius leave one DOF, the radius", () => {
    const s = merge(fixedLine(0, 0, 20, 0, "x"), fixedLine(0, 0, 0, 20, "y"));
    const r = ok(tangentCircle(s, ["x", "y"], [6, 6]));
    check(r.sketch, 1);
  });
  it("a circle inside a circle and touching a line: the side follows the pointer", () => {
    const big: Sketch = { points: [{ id: "o", x: 0, y: 0 }], entities: [{ type: "circle", id: "big", center: "o", r: 10 }], constraints: [fix("o", 0, 0), { type: "radius", circle: "big", r: 10 }] };
    const s = merge(big, fixedLine(-20, 0, 20, 0, "x"));
    const g = tangentCircleGeometry(s, ["big", "x"], [0, 4], 3);
    if ("error" in g) throw new Error(g.error);
    // Inside the big circle (distance from its centre = 10 − 3) and 3 above the line.
    expect(g.c[1]).toBeCloseTo(3, 9);
    expect(Math.hypot(...g.c)).toBeCloseTo(7, 9);
    check(ok(tangentCircle(s, ["big", "x"], [0, 4], { radius: 3 })).sketch, 0);
  });
  it("names what it cannot touch", () => {
    const s: Sketch = { points: [{ id: "c", x: 0, y: 0 }, { id: "m", x: 5, y: 0 }], entities: [{ type: "ellipse", id: "e", center: "c", major: "m", ratio: 0.5 }], constraints: [] };
    expect(tangentCircleGeometry(merge(s, fixedLine(0, -9, 1, -9, "l")), ["e", "l"], [0, 0], 1)).toMatchObject({ error: expect.stringMatching(/lines, circles and arcs/) });
  });
});

describe("rounded rectangle", () => {
  it("four sides, four tangent arcs of one radius, the radius a dimension; 4 DOF", () => {
    const r = ok(roundedRect(emptySketch(), spot(0, 0), spot(40, 20), 4));
    const hidden = hiddenIds(r.sketch);
    expect(r.sketch.entities.filter((e) => e.type === "line" && !hidden.has(e.id))).toHaveLength(4);
    expect(hidden.size).toBe(8);
    expect(r.sketch.entities.filter((e) => e.type === "arc")).toHaveLength(4);
    expect(r.sketch.constraints.filter((k) => k.type === "radius")).toEqual([expect.objectContaining({ r: 4 })]);
    check(r.sketch, 4);
  });
  it("from the centre with typed width and height: fully defined with the centre fixed", () => {
    const r = ok(roundedRect(emptySketch(), spot(0, 0), spot(10, 10), 3, { center: true, width: 60, height: 30 }));
    const centre = r.sketch.points.at(-1)!.id;
    const s = { ...r.sketch, constraints: [...r.sketch.constraints, fix(centre, 0, 0)] };
    const res = check(s, 0);
    const xs = res.sketch.points.map((p) => p.x);
    expect(Math.min(...xs)).toBeCloseTo(-30, 6);
    expect(Math.max(...xs)).toBeCloseTo(30, 6);
  });
  it("stays rounded when a side is dragged", () => {
    const r = ok(roundedRect(emptySketch(), spot(0, 0), spot(40, 20), 4));
    const d = drag(r.sketch, "p3", 60, 4);
    expect(d.status).not.toBe("conflicting");
    const arcs = d.sketch.entities.filter((e) => e.type === "arc");
    for (const a of arcs) if (a.type === "arc") expect(Math.hypot(pos(d.sketch, a.start)[0] - pos(d.sketch, a.center)[0], pos(d.sketch, a.start)[1] - pos(d.sketch, a.center)[1])).toBeCloseTo(4, 6);
  });
  it("refuses a radius of half the short side or more", () => {
    expect(roundedRect(emptySketch(), spot(0, 0), spot(40, 20), 10)).toMatchObject({ error: expect.stringMatching(/under half/) });
  });
});

describe("edge-centre rectangle", () => {
  it("the first click is the middle of the first edge; square corners; 5 DOF", () => {
    const r = ok(edgeCenterRect(emptySketch(), spot(20, 0), spot(40, 8), [40, 20]));
    const res = check(r.sketch, 5);
    const P = (id: string) => pos(res.sketch, id);
    near(P("p5"), [(P("p1")[0] + P("p2")[0]) / 2, (P("p1")[1] + P("p2")[1]) / 2]);
  });
  it("typed length and width are dimensions; horizontal edge inferred", () => {
    const r = ok(edgeCenterRect(emptySketch(), spot(0, 0), spot(10, 0.1), [0, 5], { length: 30, width: 12 }));
    expect(r.sketch.constraints.some((k) => k.type === "horizontal")).toBe(true);
    const s = { ...r.sketch, constraints: [...r.sketch.constraints, fix("p5", 0, 0)] };
    const res = check(s, 0);
    near(pos(res.sketch, "p2"), [15, 0], 1e-6);
    near(pos(res.sketch, "p3"), [15, 12], 1e-6);
  });
});

describe("centre-point slot", () => {
  it("the centre stays the middle of the centre line (centre 2 + length + width; level, so horizontal)", () => {
    const r = ok(centerSlot(emptySketch(), spot(0, 0), spot(10, 0), 6));
    const res = check(r.sketch, 4);
    const axis = res.sketch.entities.find((e) => e.id === r.construction[0])!;
    if (axis.type !== "line") throw new Error();
    const c = res.sketch.points.at(-1)!.id;
    near(pos(res.sketch, c), [(pos(res.sketch, axis.p1)[0] + pos(res.sketch, axis.p2)[0]) / 2, (pos(res.sketch, axis.p1)[1] + pos(res.sketch, axis.p2)[1]) / 2]);
    near(pos(res.sketch, axis.p1), [-10, 0]);
  });
});

describe("3-point arc slot", () => {
  it("finds the centre and the sweep through the middle click", () => {
    const g = arc3SlotGeometry([10, 0], [-10, 0], [0, 10])!;
    near(g.center, [0, 0], 1e-9);
    expect(g.sweep).toBeCloseTo(180, 9);
    const g2 = arc3SlotGeometry([10, 0], [-10, 0], [0, -10])!;
    expect(g2.sweep).toBeCloseTo(-180, 9);
  });
  it("makes an arc slot that solves", () => {
    const r = ok(arc3Slot(emptySketch(), spot(10, 0), spot(0, 10), [7.0710678, 7.0710678], 2));
    expect(r.sketch.entities.filter((e) => e.type === "arc")).toHaveLength(4);
    const res = solve(r.sketch);
    expect(res.status).not.toBe("conflicting");
    expect(res.max_residual).toBeLessThan(1e-6);
  });
});

describe("polygon by edge", () => {
  it("a hexagon on a 10 mm edge, on the pointer's side; regular; 3 DOF (a level edge is made horizontal)", () => {
    const r = ok(polygonByEdge(emptySketch(), spot(0, 0), spot(10, 0), 6, { side: [5, 5] }));
    const res = check(r.sketch, 3);
    const c = pos(res.sketch, "p1");
    near(c, [5, 10 * Math.cos(Math.PI / 6)], 1e-9);
    const below = ok(polygonByEdge(emptySketch(), spot(0, 0), spot(10, 0), 6, { side: [5, -5] }));
    expect(pos(below.sketch, "p1")[1]).toBeLessThan(0);
  });
  it("a typed edge length locks as a dimension", () => {
    const r = ok(polygonByEdge(emptySketch(), spot(0, 0), spot(3, 0), 5, { length: 12 }));
    expect(r.sketch.constraints.some((k) => k.type === "length" && k.d === 12)).toBe(true);
    const s = { ...r.sketch, constraints: [...r.sketch.constraints, fix("p2", 0, 0)] };
    check(s, 0);
  });
});
