/**
 * Extend and Offset on ellipses, elliptical arcs and splines, with the real
 * solver: an elliptical arc runs on round its ellipse, a spline goes on
 * along its end tangent, and offsets are splines that follow the true
 * offset curve.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { anyCurveOf, distanceTo } from "../curves";
import { offsetPoint, freeCurveOf } from "../curvesFree";
import { pointMap, type Sketch } from "../sketchModel";
import { extend, planExtend } from "./extendSplit";
import { offset, offsetAt, offsetPreview, offsetSource, orderChain } from "./offset";
import { danglingRefs, loadSolver, pos, solve } from "./testSolver";

beforeAll(loadSolver);

/** An elliptical arc (major 50 on x, minor 25) from the top of its minor axis round to (−50, 0), and a wall at y = −15 on the left. */
function arcAndWall(): Sketch {
  return {
    points: [
      { id: "c", x: 0, y: 0 },
      { id: "m", x: 50, y: 0 },
      { id: "a", x: 0, y: 25 },
      { id: "b", x: -50, y: 0 },
      { id: "w1", x: -80, y: -15 },
      { id: "w2", x: 0, y: -15 },
    ],
    entities: [
      { type: "elliptical_arc", id: "ea", center: "c", major: "m", ratio: 0.5, start: "a", end: "b" },
      { type: "line", id: "w", p1: "w1", p2: "w2" },
    ],
    constraints: [{ type: "horizontal", line: "w" }],
  };
}

/** A fit-point spline from (0, 0) rising to (40, 10), heading up and right, and a vertical wall at x = 70. */
function splineAndWall(interpolate = true): Sketch {
  return {
    points: [
      { id: "s1", x: 0, y: 0 },
      { id: "s2", x: 20, y: 10 },
      { id: "s3", x: 40, y: 10 },
      { id: "w1", x: 70, y: -50 },
      { id: "w2", x: 70, y: 80 },
    ],
    entities: [
      { type: "spline", id: "sp", points: ["s1", "s2", "s3"], interpolate },
      { type: "line", id: "w", p1: "w1", p2: "w2" },
    ],
    constraints: [{ type: "vertical", line: "w" }],
  };
}

describe("extend an elliptical arc", () => {
  it("runs its end on round the ellipse to the next curve", () => {
    const s = arcAndWall();
    const r = extend(s, "ea", [-49, 1]);
    if (!r.ok) throw new Error(r.error);
    // Counter-clockwise from (−50, 0), down to where y = −15 meets the ellipse: x = −50·√(1 − 0.36) = −40.
    expect(r.plan.to[0]).toBeCloseTo(-40, 9);
    expect(r.plan.to[1]).toBeCloseTo(-15, 9);
    expect(r.sketch.constraints).toContainEqual({ type: "point_on_line", p: "b", line: "w" });
    const res = solve(r.sketch);
    expect(res.status).not.toBe("conflicting");
    expect(pos(res.sketch, "b")[1]).toBeCloseTo(-15, 6);
    // The preview runs along the ellipse.
    const ell = freeCurveOf({ type: "ellipse", id: "x", center: "c", major: "m", ratio: 0.5 }, pointMap(s))!;
    for (const p of r.plan.piece) expect(distanceTo(ell, p)).toBeLessThan(1e-9);
  });

  it("says when nothing lies ahead, and that an ellipse has no end", () => {
    // The start runs back clockwise into open space (the wall is only on the left, below).
    const s = arcAndWall();
    s.points = s.points.map((p) => (p.id === "w2" ? { ...p, x: -45 } : p));
    expect(planExtend(s, "ea", [1, 24])).toHaveProperty("error");
    const e: Sketch = { points: [{ id: "c", x: 0, y: 0 }, { id: "m", x: 10, y: 0 }], entities: [{ type: "ellipse", id: "e", center: "c", major: "m", ratio: 0.5 }], constraints: [] };
    expect(planExtend(e, "e", [10, 0])).toEqual({ error: "An ellipse has no end to extend." });
  });
});

describe("extend a spline", () => {
  it("goes on along its end tangent and passes through a new end point on the curve met", () => {
    const s = splineAndWall();
    const k = freeCurveOf(s.entities[0], pointMap(s))!;
    const r = extend(s, "sp", [39, 10]);
    if (!r.ok) throw new Error(r.error);
    expect(r.plan.append).toBe(true);
    const sp = r.sketch.entities.find((e) => e.id === "sp")!;
    if (sp.type !== "spline") throw new Error("not a spline");
    // The old end stays a point of the spline; the new one is last, on the wall, held there.
    expect(sp.points.slice(0, 3)).toEqual(["s1", "s2", "s3"]);
    const nid = sp.points[3];
    expect(pos(r.sketch, nid)[0]).toBeCloseTo(70, 9);
    expect(r.sketch.constraints).toContainEqual({ type: "point_on_line", p: nid, line: "w" });
    // Straight on along the end tangent from (40, 10).
    const t = offsetPoint(k, 1, 1);
    const dir = [t[0] - 40, t[1] - 10];
    // offsetPoint is a unit step to the left: the tangent is that turned back a quarter.
    const tan = [dir[1], -dir[0]];
    expect((pos(r.sketch, nid)[1] - 10) / 30).toBeCloseTo(tan[1] / tan[0], 6);
    expect(danglingRefs(r.sketch)).toEqual([]);
    expect(solve(r.sketch).status).not.toBe("conflicting");
  });

  it("extends from its start too, and refuses a closed spline or a tangent end", () => {
    const s = splineAndWall();
    s.points = s.points.map((p) => (p.id === "w1" ? { ...p, x: -30 } : p.id === "w2" ? { ...p, x: -30 } : p));
    const r = extend(s, "sp", [1, 0]);
    if (!r.ok) throw new Error(r.error);
    const sp = r.sketch.entities.find((e) => e.id === "sp")!;
    expect(sp.type === "spline" && pos(r.sketch, sp.points[0])[0]).toBeCloseTo(-30, 9);
    const closed: Sketch = { ...s, entities: [{ type: "spline", id: "sp", points: ["s1", "s2", "s3", "s1"], interpolate: true }, s.entities[1]] };
    expect(planExtend(closed, "sp", [1, 0])).toEqual({ error: "A closed spline has no end to extend." });
    const tangent: Sketch = {
      ...splineAndWall(),
      points: [...splineAndWall().points, { id: "t", x: 60, y: 10 }],
      entities: [...splineAndWall().entities, { type: "line", id: "lt", p1: "s3", p2: "t" }],
      constraints: [{ type: "tangent", a: "sp", b: "lt" }],
    };
    expect(planExtend(tangent, "sp", [39, 10])).toHaveProperty("error");
  });

  it("a line extends to a spline it points at", () => {
    const s: Sketch = {
      ...splineAndWall(),
      points: [...splineAndWall().points, { id: "q1", x: 20, y: -40 }, { id: "q2", x: 20, y: -20 }],
      entities: [...splineAndWall().entities, { type: "line", id: "lq", p1: "q1", p2: "q2" }],
    };
    const r = extend(s, "lq", [20, -21]);
    if (!r.ok) throw new Error(r.error);
    expect(r.plan.to[1]).toBeCloseTo(10, 9);
    expect(r.sketch.constraints).toContainEqual({ type: "point_on_curve", p: "q2", curve: "sp" });
    expect(solve(r.sketch).status).not.toBe("conflicting");
  });
});

describe("offset an ellipse or a spline", () => {
  const ellipse = (): Sketch => ({
    points: [{ id: "c", x: 0, y: 0 }, { id: "m", x: 50, y: 0 }],
    entities: [{ type: "ellipse", id: "e", center: "c", major: "m", ratio: 0.5 }],
    constraints: [],
  });

  it("an ellipse offsets outward to a closed spline on its true offset", () => {
    const s = ellipse();
    const src = offsetSource(s, "e");
    expect(src).toEqual({ kind: "curve", id: "e" });
    if ("error" in src) return;
    // Outside reads positive, as for a circle.
    expect(offsetAt(s, src, [60, 0])).toBeCloseTo(10, 9);
    expect(offsetAt(s, src, [0, 20])).toBeCloseTo(-5, 9);
    const r = offset(s, src, { distance: 5, side: 1 });
    if (!r.ok) throw new Error(r.error);
    expect(r.made).toHaveLength(1);
    const sp = r.sketch.entities.find((e) => e.id === r.made[0])!;
    if (sp.type !== "spline") throw new Error("not a spline");
    expect(sp.points[0]).toBe(sp.points[sp.points.length - 1]);
    expect(sp.interpolate).toBe(true);
    expect(r.dimension).toBe(-1);
    // Every point of the copy is 5 from the ellipse, to a thousandth of its size.
    const copy = anyCurveOf(sp, pointMap(r.sketch))!;
    const ell = anyCurveOf(s.entities[0], pointMap(s))!;
    for (let i = 0; i < 200; i++) {
      const p = copy.kind === "spline" ? offsetPoint(copy, i / 200, 0) : [0, 0];
      expect(Math.abs(distanceTo(ell, p as [number, number]) - 5)).toBeLessThan(0.12);
    }
    expect(danglingRefs(r.sketch)).toEqual([]);
    expect(solve(r.sketch).status).not.toBe("conflicting");
  });

  it("refuses an inward offset past the ellipse's tightest bend, and previews what it makes", () => {
    const s = ellipse();
    const src = offsetSource(s, "e");
    if ("error" in src) throw new Error(src.error);
    expect(offset(s, src, { distance: 13, side: -1 })).toHaveProperty("ok", false);
    expect(offset(s, src, { distance: 12, side: -1 })).toHaveProperty("ok", true);
    const pv = offsetPreview(s, src, 5);
    if (!Array.isArray(pv)) throw new Error(pv.error);
    expect(pv[0][0][0]).toBeCloseTo(55, 9);
  });

  it("a spline offsets to its left (of travel) or right, both sides at once", () => {
    const s = splineAndWall();
    const src = offsetSource(s, "sp");
    if ("error" in src) throw new Error(src.error);
    const r = offset(s, src, { distance: 3, side: 1, bothSides: true });
    if (!r.ok) throw new Error(r.error);
    expect(r.made).toHaveLength(2);
    const k = anyCurveOf(s.entities[0], pointMap(s))!;
    for (const id of r.made) {
      const e = r.sketch.entities.find((x) => x.id === id)!;
      if (e.type !== "spline") throw new Error("not a spline");
      // Open, starting 3 from the old start, square to it.
      expect(e.points[0]).not.toBe(e.points[e.points.length - 1]);
      const p0 = pos(r.sketch, e.points[0]);
      expect(Math.hypot(p0[0], p0[1])).toBeCloseTo(3, 6);
      for (const pid of e.points) expect(Math.abs(distanceTo(k, pos(r.sketch, pid)) - 3)).toBeLessThan(1e-6);
    }
    // Construction follows the source.
    const c = offset(s, src, { distance: 3, side: 1, construction: new Set(["sp"]) });
    expect(c.ok && c.construction).toEqual(c.ok ? c.made : []);
  });

  it("a free curve offsets alone, not in a chain", () => {
    const s = splineAndWall();
    expect(orderChain(s, ["sp", "w"])).toHaveProperty("error");
    expect(orderChain(s, ["sp"])).toEqual({ kind: "curve", id: "sp" });
  });
});
