/** The DSL's newer shapes, operations and constraints, through the real solver and region finder. */
import * as gc from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { compileSketch, labeller, patternsOf, regionInfo, removeFromSketch, solveReport, type ConstraintInput, type EntityInput, type OperationInput } from "./sketch";
import { loadWasm } from "./testing/wasmHost";
import type { Region, Sketch, SolveResult } from "./types";
import type { LengthUnit } from "./units";

const evaluate = (e: string, v: Record<string, string>) => JSON.parse(gc.expr_evaluate(e, JSON.stringify(v)));
const solve = (s: Sketch): SolveResult => JSON.parse(gc.sketch_solve(JSON.stringify(s)));
const regions = (s: Sketch, c: string[]): Region[] => JSON.parse(gc.sketch_regions(JSON.stringify(s), JSON.stringify(c)));

beforeAll(loadWasm);

function run(entities: EntityInput[], constraints: ConstraintInput[] = [], operations: OperationInput[] = [], o: { variables?: Record<string, string>; unit?: LengthUnit; base?: { sketch: Sketch; construction: string[] } } = {}) {
  const c = compileSketch({ entities, constraints, operations }, { variables: o.variables ?? {}, evaluate, unit: o.unit }, o.base?.sketch, o.base?.construction);
  expect(c.issues).toEqual([]);
  const r = solve(c.sketch);
  const label = labeller(c.handles);
  const at = (h: string) => {
    const p = r.sketch.points.find((q) => q.id === (c.handles.get(h) ?? h.replace(/\./g, "_")));
    return p ? [Math.round(p.x * 1e4) / 1e4, Math.round(p.y * 1e4) / 1e4] : null;
  };
  return { c, r, report: solveReport(r, c.sketch, label, c.construction), regions: regionInfo("s1", regions(r.sketch, c.construction), label), at };
}

describe("sketch DSL: curves", () => {
  it("a fixed ellipse is fully defined, with its area", () => {
    const { report, regions: rs, at } = run([{ type: "ellipse", id: "e", center: [5, 0], major_radius: 20, minor_radius: 10, fixed: true }]);
    expect(report).toMatchObject({ status: "fully_defined", dof: 0 });
    expect(rs).toHaveLength(1);
    expect(rs[0].area_mm2).toBeCloseTo(Math.PI * 200, 0);
    expect(at("e.major")).toEqual([25, 0]);
    expect(at("e.minor")).toEqual([5, 10]);
  });

  it("a turned ellipse holds its angle as a dimension", () => {
    const { report, at, c } = run([{ type: "ellipse", id: "e", center: [0, 0], major_radius: 20, minor_radius: 10, angle: 30, fixed: true }]);
    expect(report.status).toBe("fully_defined");
    const [x, y] = at("e.major")!;
    expect(Math.atan2(y, x) * 180 / Math.PI).toBeCloseTo(30, 4);
    expect(c.sketch.constraints.find((k) => k.name === "e.angle")).toMatchObject({ type: "angle", deg: 30 });
  });

  it("refuses a minor radius larger than the major", () => {
    const c = compileSketch({ entities: [{ type: "ellipse", id: "e", center: [0, 0], major_radius: 5, minor_radius: 10 }] }, { variables: {}, evaluate });
    expect(c.issues[0].message).toMatch(/swap them/);
  });

  it("a half ellipse closed by a line makes a region", () => {
    const { report, regions: rs } = run(
      [
        { type: "elliptical_arc", id: "ea", center: [0, 0], major_radius: 20, minor_radius: 10, start_angle: 0, end_angle: 180, fixed: true },
        { type: "line", id: "base", from: [-20, 0], to: [20, 0] },
      ],
      [
        { type: "coincident", a: "base.start", b: "ea.end" },
        { type: "coincident", a: "base.end", b: "ea.start" },
      ],
    );
    expect(report.status).toBe("fully_defined");
    expect(rs).toHaveLength(1);
    expect(rs[0].area_mm2).toBeCloseTo(Math.PI * 100, 0);
  });

  it("a closed spline through points makes one region; fixed, it is fully defined", () => {
    const { report, regions: rs } = run([{ type: "spline", id: "s", points: [[0, 0], [20, -5], [30, 10], [10, 20]], closed: true, fixed: true }]);
    expect(report.status).toBe("fully_defined");
    expect(rs).toHaveLength(1);
    expect(rs[0].area_mm2).toBeGreaterThan(300);
  });

  it("an open spline by control points, closed with a line", () => {
    const { report, regions: rs, c } = run(
      [
        { type: "spline", id: "top", points: [[0, 0], [10, 15], [30, 15], [40, 0]], through: false, fixed: true },
        { type: "line", id: "base", from: [40, 0], to: [0, 0] },
      ],
      [
        { type: "coincident", a: "base.start", b: "top.end" },
        { type: "coincident", a: "base.end", b: "top.start" },
      ],
    );
    expect(c.sketch.entities.find((e) => e.id === "top")).toMatchObject({ type: "spline", interpolate: false, degree: 3 });
    expect(report.status).toBe("fully_defined");
    expect(rs).toHaveLength(1);
  });
});

describe("sketch DSL: compound shapes", () => {
  it("an arc slot from the sketcher's tool, fully defined with its dimensions", () => {
    const { report, regions: rs, c, at } = run([{ type: "arc_slot", id: "as", center: [0, 0], radius: 30, start_angle: 10, end_angle: 100, width: 6, fixed: true }]);
    expect(report).toMatchObject({ status: "fully_defined", dof: 0 });
    expect(rs).toHaveLength(1);
    expect(rs[0].area_mm2).toBeCloseTo((Math.PI / 2) * 30 * 6 + Math.PI * 9, 0);
    expect(c.sketch.constraints.filter((k) => k.name?.startsWith("as.")).map((k) => k.name).sort()).toEqual(["as.radius", "as.start_angle", "as.sweep", "as.width"]);
    const [x, y] = at("as.start")!;
    expect(Math.atan2(y, x) * 180 / Math.PI).toBeCloseTo(10, 2);
  });

  it("a circumscribed hexagon: its circle touches the sides", () => {
    const { report, regions: rs } = run([{ type: "polygon", id: "hex", center: [0, 0], sides: 6, radius: 10, fit: "circumscribed", fixed: true }]);
    expect(report.status).toBe("fully_defined");
    expect(rs[0].area_mm2).toBeCloseTo(2 * Math.sqrt(3) * 100, 1);
  });

  it("a turned centre rectangle and a turned slot are fully defined", () => {
    const r1 = run([{ type: "rectangle", id: "r", center: [0, 0], width: 40, height: 20, angle: 30, fixed: true }]);
    expect(r1.report.status).toBe("fully_defined");
    expect(r1.regions[0].area_mm2).toBeCloseTo(800, 2);
    const r2 = run([{ type: "slot", id: "s", center: [0, 0], length: 20, width: 6, angle: 30, fixed: true }]);
    expect(r2.report.status).toBe("fully_defined");
    const [x, y] = r2.at("s.end")!;
    expect(Math.atan2(y, x) * 180 / Math.PI).toBeCloseTo(30, 2);
  });

  it("a bolt circle: 6 holes on a pitch circle, fully defined, and a sketcher pattern", () => {
    const { report, regions: rs, at, c } = run([
      { type: "circle", id: "disc", center: [0, 0], diameter: 80, fixed: true },
      { type: "bolt_circle", id: "bolt", center: [0, 0], pitch_diameter: 60, count: 6, hole_diameter: 6.6, fixed: true },
    ]);
    expect(report).toMatchObject({ status: "fully_defined", dof: 0 });
    const disc = rs.find((r) => r.holes === 6)!;
    expect(disc.area_mm2).toBeCloseTo(Math.PI * (1600 - 6 * 3.3 * 3.3), 0);
    expect(at("bolt.h1.center")).toEqual([30, 0]);
    expect(at("bolt.h2.center")).toEqual([15, 25.9808]);
    expect(at("bolt.h6.center")).toEqual([15, -25.9808]);
    expect(patternsOf(c.sketch)).toHaveLength(1);
    expect(c.sketch.constraints.some((k) => k.type === "equal_angle")).toBe(true);
  });

  it("changes a bolt circle's count with edit_pattern, keeping the hole names", () => {
    const first = run([{ type: "bolt_circle", id: "bolt", center: [0, 0], pitch_diameter: 60, count: 4, hole_diameter: 5, fixed: true }]);
    const { report, c, at } = run([], [], [{ type: "edit_pattern", pattern: "bolt", count: 8 }], { base: { sketch: first.c.sketch, construction: first.c.construction } });
    expect(report.status).toBe("fully_defined");
    expect(c.sketch.entities.filter((e) => /^bolt_h\d+$/.test(e.id)).map((e) => e.id)).toHaveLength(8);
    expect(at("bolt.h3.center")).toEqual([0, 30]);
  });
});

describe("sketch DSL: patterns and offset", () => {
  it("a linear pattern of a hole, with its spacing as a named dimension", () => {
    const { report, at, c } = run([{ type: "circle", id: "h", center: [0, 0], diameter: 4, fixed: true }], [], [{ type: "linear_pattern", id: "row", of: ["h"], direction: "x", count: 4, spacing: 10 }]);
    expect(report).toMatchObject({ status: "fully_defined", dof: 0 });
    expect(at("row_h_4_center")).toEqual([30, 0]);
    expect(c.sketch.constraints.find((k) => k.name === "row.spacing")).toMatchObject({ type: "length", d: 10 });
  });

  it("a grid of rectangles, then dissolving it when the original goes", () => {
    const { report, regions: rs, c } = run(
      [{ type: "rectangle", id: "p", center: [0, 0], width: 4, height: 4, fixed: true }],
      [],
      [{ type: "linear_pattern", id: "grid", of: ["p"], direction: "x", count: 3, spacing: 10, second: { direction: "y", count: 2, spacing: 8 } }],
    );
    expect(report.status).toBe("fully_defined");
    expect(rs).toHaveLength(6);
    const ids = c.sketch.entities.map((e) => e.id).filter((x) => x.startsWith("p_"));
    const out = removeFromSketch(c.sketch, c.construction, [...ids, "p_bottom_left", "p_bottom_right", "p_top_right", "p_top_left", "p_center"]);
    const again = compileSketch({}, { variables: {}, evaluate }, out.sketch, out.construction);
    expect(patternsOf(again.sketch)).toHaveLength(0);
  });

  it("a circular pattern about the origin", () => {
    const { report, at } = run([{ type: "circle", id: "h", center: [20, 0], diameter: 4, fixed: true }], [], [{ type: "circular_pattern", id: "ring", of: ["h"], center: "origin", count: 4 }]);
    expect(report.status).toBe("fully_defined");
    expect(at("ring_h_3_center")).toEqual([-20, 0]);
  });

  it("a circular pattern about the origin of something at the origin keeps the origin it names", () => {
    const { c, report } = run([{ type: "circle", id: "h", center: [0, 0], diameter: 4, fixed: true }], [], [{ type: "circular_pattern", id: "ring", of: ["h"], center: "origin", count: 3 }]);
    expect(report.status).not.toBe("conflicting");
    expect(c.sketch.points.some((p) => p.id === "ref-o")).toBe(true);
  });

  it("offsets a rectangle outward, held by one dimension", () => {
    const { report, regions: rs, c } = run([{ type: "rectangle", id: "plate", center: [0, 0], width: 40, height: 20, fixed: true }], [], [{ type: "offset", id: "wall", of: ["plate"], distance: 2 }]);
    expect(report.status).toBe("fully_defined");
    expect(c.sketch.constraints.find((k) => k.name === "wall.distance")).toMatchObject({ type: "length", d: 2 });
    const areas = rs.map((r) => r.area_mm2).sort((a, b) => a - b);
    // The band between the two outlines, and the plate inside it.
    expect(areas[0]).toBeCloseTo(44 * 24 - 800, 2);
    expect(areas[1]).toBeCloseTo(800, 2);
  });

  it("offsets a slot inward and a circle outward", () => {
    const a = run([{ type: "slot", id: "s", center: [0, 0], length: 30, width: 10, fixed: true }], [], [{ type: "offset", id: "in", of: ["s"], distance: 2, side: "inside" }]);
    expect(a.report.status).toBe("fully_defined");
    expect(a.regions.some((r) => Math.abs(r.area_mm2 - (30 * 6 + Math.PI * 9)) < 0.05)).toBe(true);
    const b = run([{ type: "circle", id: "c", center: [0, 0], diameter: 10, fixed: true }], [], [{ type: "offset", id: "o", of: ["c"], distance: 3 }]);
    expect(b.report.status).toBe("fully_defined");
    expect(b.c.sketch.entities.find((e) => e.id === "o_c")).toMatchObject({ type: "circle", r: 8 });
  });
});

describe("sketch DSL: newer constraints", () => {
  it("point to a slanted line, and between slanted parallel lines", () => {
    const { report, c } = run(
      [
        { type: "line", id: "a", from: [0, 0], to: [10, 10], fixed: true },
        { type: "line", id: "b", from: [0, 5], to: [10, 15] },
        { type: "point", id: "p", at: [10, 0] },
      ],
      [
        { type: "parallel", a: "a", b: "b" },
        { type: "length", line: "b", value: 14 },
        { type: "line_distance", a: "a", b: "b", value: 4 },
        { type: "point_on_line", point: "b.start", line: "y_axis" },
        { type: "point_line_distance", point: "p", line: "a", value: 3 },
        { type: "point_on_line", point: "p", line: "x_axis" },
      ],
    );
    expect(report.status).toBe("fully_defined");
    expect(c.sketch.constraints.map((k) => k.type)).toEqual(expect.arrayContaining(["line_distance", "point_line_distance"]));
  });

  it("point on an ellipse and on a spline, and equal angles", () => {
    const { report, c, r } = run(
      [
        { type: "ellipse", id: "e", center: [0, 0], major_radius: 20, minor_radius: 10, fixed: true },
        { type: "point", id: "p", at: [1, 11] },
        { type: "spline", id: "s", points: [[0, -20], [10, -15], [20, -20]], fixed: true },
        { type: "point", id: "q", at: [10, -14] },
        { type: "line", id: "l1", from: [0, 0], to: [10, 0], fixed: true },
        { type: "line", id: "l2", from: [0, 0], to: [10, 5] },
        { type: "line", id: "l3", from: [0, 0], to: [5, 10] },
      ],
      [
        { type: "point_on_curve", point: "p", curve: "e" },
        { type: "point_on_circle", point: "q", circle: "s" },
        { type: "coincident", a: "l2.start", b: "l1.start" },
        { type: "coincident", a: "l3.start", b: "l1.start" },
        { type: "equal_angle", a: "l1", b: "l2", c: "l2", d: "l3" },
      ],
    );
    expect(report.status).toBe("under_defined");
    // "On the circle" of a spline means on the curve.
    expect(c.sketch.constraints.filter((k) => k.type === "point_on_curve")).toHaveLength(2);
    const pt = (id: string) => r.sketch.points.find((x) => x.id === id)!;
    const p = pt("p");
    expect((p.x / 20) ** 2 + (p.y / 10) ** 2).toBeCloseTo(1, 4);
    const ang = (id: string) => Math.atan2(pt(`${id}_end`).y, pt(`${id}_end`).x);
    expect(ang("l2") * 2).toBeCloseTo(ang("l3"), 4);
  });

  it("names the conflicting ellipse dimension", () => {
    const { report } = run([{ type: "ellipse", id: "e", center: [0, 0], major_radius: 20, minor_radius: 10, fixed: true }], [{ type: "major_radius", ellipse: "e", value: 25 }]);
    expect(report.status).toBe("conflicting");
    expect(report.summary).toMatch(/major radius/);
  });

  it("a radius on an ellipse points to major_radius", () => {
    const c = compileSketch({ entities: [{ type: "ellipse", id: "e", center: [0, 0], major_radius: 20, minor_radius: 10 }], constraints: [{ type: "radius", circle: "e", value: 3 }] }, { variables: {}, evaluate });
    expect(c.issues[0].message).toMatch(/is an ellipse; this needs a circle or arc; for an ellipse use major_radius/);
  });
});

describe("sketch DSL: document units", () => {
  it("reads numbers and coordinates in inches; the JSON stays millimetres", () => {
    const { c, at, report } = run([{ type: "rectangle", id: "r", corner: [1, 0], width: 2, height: "10 mm", fixed: true }], [], [], { unit: "in" });
    expect(report.status).toBe("fully_defined");
    expect(c.sketch.constraints.find((k) => k.name === "r.width")).toMatchObject({ d: 50.8 });
    expect(c.sketch.constraints.find((k) => k.name === "r.height")).toMatchObject({ d: 10 });
    expect(at("r.bottom_left")).toEqual([25.4, 0]);
  });
});
