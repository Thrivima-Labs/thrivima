/**
 * Ellipses, elliptical arcs and splines in the browser: the TypeScript curve
 * math agrees with gc-sketch's, the tools make sketches the real solver
 * accepts, and smart dimension, the constraint menus and regions take the
 * new kinds.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { spot } from "../draw";
import { constraintOptions, selectionOf } from "../constraints";
import { inferDimension, measuredValue } from "../dimensions";
import { entityPolyline } from "../scene";
import { emptySketch, measure, pointMap, type Region, type Sketch } from "../sketchModel";
import { ellipseParam, ellipsePoint, splineClosest, splineCurve, splinePoint, type V2 } from "../spline";
import { clickPreview, clickSpec, DEFAULT_OPTIONS } from "./clickTools";
import { ellipse, ellipticalArc, spline } from "./freeform";
import { danglingRefs, loadSolver, regions, solve } from "./testSolver";

beforeAll(loadSolver);

const ok = <T,>(r: T | { error: string }): T => {
  if (r && typeof r === "object" && "error" in r) throw new Error((r as { error: string }).error);
  return r as T;
};

describe("curve math matches gc-sketch", () => {
  it("interpolated spline: TS poles equal the ones the solver's regions carry", () => {
    const pts: V2[] = [[0, 0], [12, 18], [30, 15], [44, -2], [20, -10]];
    const s: Sketch = {
      points: pts.map((p, i) => ({ id: `p${i}`, x: p[0], y: p[1] })),
      entities: [
        { type: "spline", id: "sp", points: pts.map((_, i) => `p${i}`), interpolate: true },
        { type: "line", id: "base", p1: "p4", p2: "p0" },
      ],
      constraints: [],
    };
    const rs = regions(s, []) as Region[];
    expect(rs.length).toBeGreaterThan(0);
    const seg = rs.flatMap((r) => r.outer.segs).find((g) => g.type === "spline");
    if (seg?.type !== "spline") throw new Error("no spline segment");
    const bs = splineCurve(pts, 3, true)!;
    expect(bs.knots.length).toBe(seg.knots.length);
    bs.knots.forEach((k, i) => expect(k).toBeCloseTo(seg.knots[i], 12));
    bs.poles.forEach((p, i) => {
      expect(p[0]).toBeCloseTo(seg.poles[i][0], 9);
      expect(p[1]).toBeCloseTo(seg.poles[i][1], 9);
    });
    // And it passes through every point.
    for (const q of pts) {
      const at = splinePoint(bs, splineClosest(bs, q));
      expect(Math.hypot(at[0] - q[0], at[1] - q[1])).toBeLessThan(1e-9);
    }
  });

  it("ellipse angle round trip", () => {
    const c: V2 = [3, -2], a: V2 = [8, 6];
    for (const t of [-2.5, 0, 1, 3]) expect(ellipseParam(c, a, 0.4, ellipsePoint(c, a, 0.4, t))).toBeCloseTo(t, 12);
  });
});

describe("tools", () => {
  it("ellipse: typed radii become dimensions and the solver fully defines it once the centre is fixed", () => {
    const r = ok(ellipse(emptySketch(), spot(0, 0), [20, 0], [0, 5], { major: 20, minor: 8 }));
    const e = r.sketch.entities.find((x) => x.type === "ellipse");
    expect(e).toBeTruthy();
    expect(danglingRefs(r.sketch)).toEqual([]);
    expect(r.sketch.constraints.map((c) => c.type)).toEqual(expect.arrayContaining(["major_radius", "minor_radius", "horizontal"]));
    const c0 = e!.type === "ellipse" ? e!.center : "";
    const fixedCentre: Sketch = { ...r.sketch, constraints: [...r.sketch.constraints, { type: "fix", p: c0, x: 0, y: 0 }] };
    const res = solve(fixedCentre);
    expect(res.status).toBe("fully_constrained");
    const solved = res.sketch.entities.find((x) => x.id === e!.id);
    expect(solved?.type === "ellipse" && solved.ratio).toBeCloseTo(0.4, 9);
  });

  it("elliptical arc: ends sit on the ellipse, counter-clockwise from the start", () => {
    const r = ok(ellipticalArc(emptySketch(), spot(0, 0), [20, 0], [0, 10], [-20, 0]));
    const e = r.sketch.entities.find((x) => x.type === "elliptical_arc");
    if (e?.type !== "elliptical_arc") throw new Error("no arc");
    const P = pointMap(r.sketch);
    expect(P.get(e.start)!.y).toBeCloseTo(10, 9);
    expect(P.get(e.end)!.x).toBeCloseTo(-20, 9);
    expect(solve(r.sketch).max_residual).toBeLessThan(1e-9);
    const poly = entityPolyline(e, P);
    expect(poly[0][1]).toBeCloseTo(10, 6);
    // Counter-clockwise from the top to the left: through the upper left quadrant.
    expect(poly[Math.floor(poly.length / 2)][0]).toBeLessThan(0);
  });

  it("spline: through points and closed; the preview follows the pointer", () => {
    const open = ok(spline(emptySketch(), [spot(0, 0), spot(10, 10), spot(20, 0)], { mode: "through" }));
    const sp = open.sketch.entities.find((x) => x.type === "spline");
    expect(sp?.type === "spline" && sp.points.length).toBe(3);
    const closed = ok(spline(emptySketch(), [spot(0, 0), spot(20, 0), spot(20, 20), spot(0, 20)], { mode: "through", closed: true }));
    const sc = closed.sketch.entities.find((x) => x.type === "spline");
    if (sc?.type !== "spline") throw new Error("no spline");
    expect(sc.points[0]).toBe(sc.points[sc.points.length - 1]);
    const rs = regions(closed.sketch, []) as Region[];
    expect(rs).toHaveLength(1);
    expect(rs[0].area).toBeGreaterThan(400);
    const spec = clickSpec("spline")!;
    expect(spec.open).toBe(true);
    const prev = clickPreview("spline", emptySketch(), [spot(0, 0), spot(10, 10)], [20, 0], {}, DEFAULT_OPTIONS);
    expect(prev.length).toBe(1);
    expect(prev[0].length).toBeGreaterThan(10);
    const ctrl = clickPreview("spline", emptySketch(), [spot(0, 0), spot(10, 10)], [20, 0], {}, { ...DEFAULT_OPTIONS, splineMode: "control" });
    // The control polygon is drawn too.
    expect(ctrl.length).toBe(2);
    expect(spline(emptySketch(), [spot(0, 0)], { mode: "through" })).toHaveProperty("error");
  });

  it("ellipse click spec: typed major radius places the major end, minor typed beside it", () => {
    const spec = clickSpec("ellipse")!;
    const n1 = spec.next([spot(0, 0)], [5, 5], { radius: 30, angle: 0 }, DEFAULT_OPTIONS);
    expect("at" in n1 && n1.at[0]).toBeCloseTo(30, 9);
    const n2 = spec.next([spot(0, 0), spot(30, 0)], [10, -4], { minor: 12 }, DEFAULT_OPTIONS);
    expect("at" in n2 && n2.at[1]).toBeCloseTo(-12, 9);
    expect(spec.next([spot(0, 0), spot(30, 0)], [10, -4], {}, DEFAULT_OPTIONS)).toHaveProperty("error");
  });
});

describe("smart dimension and constraints", () => {
  const slanted: Sketch = {
    points: [
      { id: "a", x: 0, y: 0 },
      { id: "b", x: 30, y: 20 },
      { id: "c", x: -5, y: 9 },
      { id: "d", x: 25, y: 29 },
      { id: "p", x: 3, y: 12 },
    ],
    entities: [
      { type: "line", id: "l1", p1: "a", p2: "b" },
      { type: "line", id: "l2", p1: "c", p2: "d" },
    ],
    constraints: [],
  };

  it("a point and a slanted line give a distance to the line", () => {
    const r = inferDimension(slanted, [{ kind: "point", id: "p" }, { kind: "entity", id: "l1" }], [0, 0]);
    expect(r && "c" in r && r.c.type).toBe("point_line_distance");
    if (!r || !("c" in r)) return;
    const v = measuredValue(slanted, r.c);
    expect(v).toBeCloseTo(Math.abs(30 * 12 - 20 * 3) / Math.hypot(30, 20), 9);
    const res = solve({ ...slanted, constraints: [{ ...r.c, d: 4 } as never, { type: "fix", p: "a", x: 0, y: 0 }, { type: "fix", p: "b", x: 30, y: 20 }] });
    expect(measure(res.sketch, { ...r.c, d: 0 } as never)).toBeCloseTo(4, 8);
  });

  it("two slanted parallel lines give the distance between them", () => {
    const r = inferDimension(slanted, [{ kind: "entity", id: "l1" }, { kind: "entity", id: "l2" }], [0, 0]);
    expect(r && "c" in r && r.c.type).toBe("line_distance");
    if (!r || !("c" in r)) return;
    const res = solve({
      ...slanted,
      constraints: [{ type: "parallel", a: "l1", b: "l2" }, { ...r.c, d: 15 } as never, { type: "fix", p: "a", x: 0, y: 0 }, { type: "fix", p: "b", x: 30, y: 20 }],
    });
    expect(res.max_residual).toBeLessThan(1e-9);
    expect(measure(res.sketch, { ...r.c, d: 0 } as never)).toBeCloseTo(15, 8);
  });

  it("an ellipse gives its major or minor radius by where the pointer is", () => {
    const r = ok(ellipse(emptySketch(), spot(0, 0), [20, 0], [0, 8]));
    const id = r.sketch.entities.find((e) => e.type === "ellipse")!.id;
    const near = (p: [number, number]) => inferDimension(r.sketch, [{ kind: "entity", id }], p);
    expect((near([25, 1]) as { c: { type: string } }).c.type).toBe("major_radius");
    expect((near([1, 11]) as { c: { type: string } }).c.type).toBe("minor_radius");
    expect(measuredValue(r.sketch, (near([1, 11]) as { c: never }).c)).toBeCloseTo(8, 9);
  });

  it("menus: a point goes on an ellipse; a spline is tangent only where it meets the curve", () => {
    const r = ok(ellipse(emptySketch(), spot(0, 0), [20, 0], [0, 8]));
    const s: Sketch = { ...r.sketch, points: [...r.sketch.points, { id: "q", x: 5, y: 9 }] };
    const id = s.entities.find((e) => e.type === "ellipse")!.id;
    const on = constraintOptions(s, selectionOf(s, ["q", id])).find((o) => o.kind === "on-curve")!;
    expect(on.ok).toBe(true);
    expect(on.make()).toEqual([{ type: "point_on_curve", p: "q", curve: id }]);
    const sp = ok(spline(emptySketch(), [spot(0, 0), spot(10, 10), spot(20, 0)], { mode: "through" })).sketch;
    const withLine: Sketch = { ...sp, points: [...sp.points, { id: "x1", x: 30, y: 5 }, { id: "x2", x: 40, y: 5 }], entities: [...sp.entities, { type: "line", id: "ln", p1: "x1", p2: "x2" }] };
    const spId = withLine.entities.find((e) => e.type === "spline")!.id;
    const t = constraintOptions(withLine, selectionOf(withLine, [spId, "ln"])).find((o) => o.kind === "tangent")!;
    expect(t.ok).toBe(false);
    expect(t.needs).toMatch(/Join their ends/);
    const last = (withLine.entities.find((e) => e.id === spId) as { points: string[] }).points.at(-1)!;
    const joined: Sketch = { ...withLine, constraints: [...withLine.constraints, { type: "coincident", a: last, b: "x1" }] };
    expect(constraintOptions(joined, selectionOf(joined, [spId, "ln"])).find((o) => o.kind === "tangent")!.ok).toBe(true);
  });
});
