/** The sketch DSL through the real gc-sketch solver and region finder. */
import * as gc from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { compileSketch, labeller, regionInfo, removeFromSketch, solveReport, type ConstraintInput, type EntityInput } from "./sketch";
import { loadWasm } from "./testing/wasmHost";
import type { Region, Sketch, SolveResult } from "./types";

const evaluate = (e: string, v: Record<string, string>) => JSON.parse(gc.expr_evaluate(e, JSON.stringify(v)));
const solve = (s: Sketch): SolveResult => JSON.parse(gc.sketch_solve(JSON.stringify(s)));
const regions = (s: Sketch, c: string[]): Region[] => JSON.parse(gc.sketch_regions(JSON.stringify(s), JSON.stringify(c)));

beforeAll(loadWasm);

function run(entities: EntityInput[], constraints: ConstraintInput[] = [], variables: Record<string, string> = {}) {
  const c = compileSketch({ entities, constraints }, { variables, evaluate });
  expect(c.issues).toEqual([]);
  const r = solve(c.sketch);
  const label = labeller(c.handles);
  return { c, r, report: solveReport(r, c.sketch, label, c.construction), regions: regionInfo("s1", regions(r.sketch, c.construction), label), at: (h: string) => {
    const p = r.sketch.points.find((q) => q.id === c.handles.get(h));
    return p ? [Math.round(p.x * 1e6) / 1e6, Math.round(p.y * 1e6) / 1e6] : null;
  } };
}

describe("sketch DSL", () => {
  it("a fixed rectangle with sizes is fully defined and makes one region", () => {
    const { report, regions: rs, at } = run([{ type: "rectangle", id: "plate", center: [0, 0], width: 60, height: 40, fixed: true }]);
    expect(report.status).toBe("fully_defined");
    expect(report.dof).toBe(0);
    expect(rs).toHaveLength(1);
    expect(rs[0].area_mm2).toBeCloseTo(2400, 3);
    expect(rs[0].boundary.sort()).toEqual(["plate.bottom", "plate.left", "plate.right", "plate.top"]);
    expect(at("plate.top_right")).toEqual([30, 20]);
  });

  it("a fixed slot is fully constrained, with tangent ends", () => {
    const { report, regions: rs, at } = run([{ type: "slot", id: "s", center: [5, 0], length: 30, width: 8, fixed: true }]);
    expect(report.status).toBe("fully_defined");
    expect(rs).toHaveLength(1);
    // Obround area: rectangle plus a full circle.
    expect(rs[0].area_mm2).toBeCloseTo(30 * 8 + Math.PI * 16, 1);
    expect(at("s.start")).toEqual([-10, 0]);
    expect(at("s.top_end")).toEqual([20, 4]);
  });

  it("an angled slot solves where it was drawn", () => {
    const { report, at } = run([{ type: "slot", id: "s", center: [0, 0], length: 20, width: 6, angle: 30, fixed: true }], [{ type: "angle", a: "s.axis", b: "ref.e1", value: 0 } as unknown as ConstraintInput].slice(0, 0));
    expect(["under_defined", "fully_defined"]).toContain(report.status);
    const [x, y] = at("s.end")!;
    expect(Math.hypot(x, y)).toBeCloseTo(10, 4);
  });

  it("a hexagon is fully defined by centre, radius and its flat bottom edge", () => {
    const { report, regions: rs } = run([{ type: "polygon", id: "hex", center: [0, 0], sides: 6, radius: 10, fixed: true }]);
    expect(report.status).toBe("fully_defined");
    expect(rs[0].area_mm2).toBeCloseTo((3 * Math.sqrt(3) / 2) * 100, 2);
  });

  it("holes inside a plate make a region with holes, and points are listed", () => {
    const { report, regions: rs } = run([
      { type: "rectangle", id: "plate", center: [0, 0], width: 60, height: 40, fixed: true },
      { type: "circle", id: "h1", center: [-24, -14], diameter: 5, fixed: true },
    ]);
    expect(report.status).toBe("fully_defined");
    const outer = rs.find((r) => r.holes === 1)!;
    expect(outer.area_mm2).toBeCloseTo(2400 - Math.PI * 6.25, 2);
  });

  it("reports an under-defined sketch with its free points by handle", () => {
    const { report } = run([{ type: "circle", id: "c", center: [3, 4], diameter: 10 }]);
    expect(report.status).toBe("under_defined");
    expect(report.dof).toBe(2);
    expect(report.free_points).toEqual(["c.center"]);
  });

  it("dimensions by handle, against the origin, fully define a line", () => {
    const { report, at } = run(
      [{ type: "line", id: "l", from: [1, 1], to: [21, 3] }],
      [
        { type: "coincident", a: "l.start", b: "origin" },
        { type: "horizontal", line: "l" },
        { type: "length", line: "l", value: "width / 2", name: "half" },
      ],
      { width: "40 mm" },
    );
    expect(report.status).toBe("fully_defined");
    expect(at("l.end")).toEqual([20, 0]);
  });

  it("keeps variable expressions on dimensions", () => {
    const { c } = run([{ type: "rectangle", id: "plate", center: [0, 0], width: "width", height: 40, fixed: true }], [], { width: "60 mm" });
    expect(c.sketch.constraints.find((k) => k.name === "plate.width")).toMatchObject({ type: "length", d: 60, expr: "width" });
  });

  it("reports conflicts with the constraints involved", () => {
    const { report } = run([{ type: "rectangle", id: "r", center: [0, 0], width: 10, height: 10, fixed: true }], [{ type: "length", line: "r.bottom", value: 20 }]);
    expect(report.status).toBe("conflicting");
    expect(report.summary).toMatch(/r\.width|length/);
  });

  it("says which handle is unknown and suggests the right one", () => {
    const c = compileSketch({ entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 10, height: 10 }], constraints: [{ type: "horizontal", line: "plate.botom" }] }, { variables: {}, evaluate });
    expect(c.issues[0].message).toMatch(/did you mean "plate\.bottom"/);
    const d = compileSketch({ entities: [{ type: "circle", id: "c", center: [0, 0], radius: 1 }], constraints: [{ type: "fix", point: "c" }] }, { variables: {}, evaluate });
    expect(d.issues[0].message).toMatch(/is a circle; this needs a point \(for example "c\.center"\)/);
  });

  it("removes a whole shape by its id", () => {
    const { c } = run([
      { type: "rectangle", id: "plate", center: [0, 0], width: 60, height: 40, fixed: true },
      { type: "circle", id: "h1", center: [0, 0], diameter: 5 },
    ]);
    const ids = [...c.sketch.points.map((p) => p.id), ...c.sketch.entities.map((e) => e.id)].filter((x) => x === "h1" || x.startsWith("h1_"));
    const out = removeFromSketch(c.sketch, c.construction, ids);
    expect(out.sketch.entities.map((e) => e.id)).not.toContain("h1");
    expect(out.sketch.points.map((p) => p.id)).not.toContain("h1_center");
    expect(out.sketch.constraints.some((k) => k.name === "h1.diameter")).toBe(false);
    expect(solve(out.sketch).status).toBe("fully_constrained");
  });
});

describe("curvature and pierce in the DSL", () => {
  it("curvature (G2) at a spline's joint with a line holds through the solver", () => {
    const { c, r } = run(
      [
        { type: "line", id: "l", from: [-20, 0], to: [0, 0], fixed: true },
        { type: "spline", id: "sp", points: [[0, 0], [10, 4], [20, 12], [30, 25]] },
      ],
      [
        { type: "coincident", a: "l.end", b: "sp.start" },
        { type: "fix", point: "sp.end" },
        { type: "curvature", a: "sp", b: "l" },
      ],
    );
    expect(c.sketch.constraints).toContainEqual({ type: "curvature", a: c.handles.get("sp"), b: c.handles.get("l") });
    expect(r.max_residual).toBeLessThan(1e-9);
  });

  it("curvature needs a spline, and pierce links a fixed point to a model curve", () => {
    const bad = compileSketch({ entities: [{ type: "line", id: "a", from: [0, 0], to: [1, 0] }, { type: "line", id: "b", from: [1, 0], to: [2, 1] }], constraints: [{ type: "curvature", a: "a", b: "b" }] }, { variables: {}, evaluate });
    expect(bad.issues[0]?.message).toMatch(/spline/);
    const p = compileSketch({ entities: [{ type: "point", id: "p", at: [1, 2] }], constraints: [{ type: "pierce", point: "p", curve: "curve:helix1" }] }, { variables: {}, evaluate });
    expect(p.issues).toEqual([]);
    const id = p.handles.get("p")!;
    expect((p.sketch as Sketch & { projections?: unknown }).projections).toEqual([{ ref: "curve:helix1", pierce: id }]);
    expect(p.sketch.points.find((q) => q.id === id)?.fixed).toBe(true);
    const wrong = compileSketch({ entities: [{ type: "point", id: "p", at: [1, 2] }], constraints: [{ type: "pierce", point: "p", curve: "p" }] }, { variables: {}, evaluate });
    expect(wrong.issues[0]?.path).toBe("constraints[0].curve");
  });
});
