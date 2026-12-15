import { beforeAll, describe, expect, it } from "vitest";
import { spot } from "../draw";
import { emptySketch, type Sketch } from "../sketchModel";
import { splineCurve, splinePoint } from "../spline";
import { airfoil, conic, conicPieces, equationCurve, nacaDigits, nacaPoint, text } from "./generators";
import { compileExpr } from "./mathExpr";
import { layoutText, SUPPORTED_CHARS } from "./strokeFont";
import { danglingRefs, loadSolver, regions, solve } from "./testSolver";
import { hiddenIds } from "./meta";

beforeAll(loadSolver);

const ok = <T extends object>(r: T | { error: string }): T => {
  if ("error" in r) throw new Error(r.error);
  return r;
};
function settled(s: Sketch, dof = 0) {
  expect(danglingRefs(s)).toEqual([]);
  const r = solve(s);
  expect(r.status).not.toBe("redundant");
  expect(r.status).not.toBe("conflicting");
  expect(r.dof).toBe(dof);
  expect(r.max_residual).toBeLessThan(1e-6);
  return r;
}

describe("expression compiler", () => {
  it("reads t, constants, functions, precedence and right-associative powers", () => {
    const f = (src: string, t = 2) => {
      const c = compileExpr(src);
      if ("error" in c) throw new Error(c.error);
      return c(t);
    };
    expect(f("2*t + 1")).toBe(5);
    expect(f("-t^2")).toBe(-4);
    expect(f("2^3^2", 0)).toBe(512);
    expect(f("t**2")).toBe(4);
    expect(f("cos(pi)")).toBeCloseTo(-1, 12);
    expect(f("atan2(1, 1)")).toBeCloseTo(Math.PI / 4, 12);
    expect(f("sqrt(t) * e", 4)).toBeCloseTo(2 * Math.E, 12);
  });
  it("names what is wrong, and reaches nothing outside its functions", () => {
    expect(compileExpr("sin(t")).toMatchObject({ error: expect.stringMatching(/expected "\)"/) });
    expect(compileExpr("foo(t)")).toMatchObject({ error: expect.stringMatching(/unknown function foo/) });
    expect(compileExpr("x + 1")).toMatchObject({ error: expect.stringMatching(/unknown name x/) });
    expect(compileExpr("constructor")).toMatchObject({ error: expect.stringMatching(/unknown name/) });
    expect(compileExpr("t; alert(1)")).toMatchObject({ error: expect.stringMatching(/unexpected/) });
    expect(compileExpr("atan2(1)")).toMatchObject({ error: expect.stringMatching(/takes 2 arguments/) });
  });
});

describe("conic", () => {
  it("rho 0.5 (a parabola) is exact as one cubic (degree elevation)", () => {
    const r = conicPieces([0, 0], [10, 10], [20, 0], 0.5, 1e-3);
    expect(r.pieces).toHaveLength(1);
    expect(r.deviation).toBeLessThan(1e-4);
    // Same parameter on both: the parabola (1-t)²P0 + 2t(1-t)P1 + t²P2 and the cubic agree to rounding.
    const bs = splineCurve(r.pieces[0], 3, false)!;
    for (const t of [0.1, 0.37, 0.5, 0.9]) {
      const q = [2 * t * (1 - t) * 10 + t * t * 20, 2 * t * (1 - t) * 10];
      const p = splinePoint(bs, t);
      expect(Math.hypot(p[0] - q[0], p[1] - q[1])).toBeLessThan(1e-12);
    }
  });
  it("a quarter circle (rho = √2 − 1) is halved until within the tolerance, and says how far it strays", () => {
    const rho = Math.SQRT2 - 1;
    const one = conicPieces([10, 0], [10, 10], [0, 10], rho, 1);
    expect(one.pieces).toHaveLength(1);
    // The classic 4-point circle approximation: 0.027 % of the radius.
    expect(one.deviation).toBeGreaterThan(0.0025);
    expect(one.deviation).toBeLessThan(0.003);
    const fine = conicPieces([10, 0], [10, 10], [0, 10], rho, 1e-4);
    expect(fine.pieces.length).toBeGreaterThan(1);
    expect(fine.deviation).toBeLessThanOrEqual(1e-4);
    // Every sampled point of a true circle is within the reported deviation.
    for (const pc of fine.pieces) {
      const bs = splineCurve(pc, 3, false)!;
      for (let i = 0; i <= 20; i++) expect(Math.abs(Math.hypot(...splinePoint(bs, i / 20)) - 10)).toBeLessThanOrEqual(fine.deviation + 1e-9);
    }
  });
  it("makes splines tangent to the construction apex lines; adds no freedom", () => {
    const r = ok(conic(emptySketch(), [0, 0], [40, 0], [20, 15], 0.7, { tol: 0.005 }));
    expect(r.report.deviation).toBeLessThanOrEqual(0.005);
    expect(r.report.detail.kind).toBe("hyperbola");
    expect(r.construction).toHaveLength(2);
    settled(r.sketch, 0);
  });
  it("starts at an existing point and stays joined to it", () => {
    const base: Sketch = { points: [{ id: "a", x: 0, y: 0 }, { id: "b", x: -10, y: 0 }], entities: [{ type: "line", id: "l", p1: "b", p2: "a" }], constraints: [{ type: "fix", p: "a", x: 0, y: 0 }, { type: "fix", p: "b", x: -10, y: 0 }] };
    const r = ok(conic(base, { id: "a", x: 0, y: 0 }, [30, 20], [15, 0], 0.4));
    const first = r.sketch.entities.find((e) => e.type === "spline")!;
    expect(first.type === "spline" && first.points[0]).toBe("a");
    settled(r.sketch, 0);
  });
  it("refuses a rho outside (0, 1) and an apex on the chord", () => {
    expect(conic(emptySketch(), [0, 0], [1, 0], [0.5, 1], 1)).toHaveProperty("error");
    expect(conic(emptySketch(), [0, 0], [1, 0], [0.5, 0], 0.5)).toHaveProperty("error");
  });
});

describe("equation curve", () => {
  it("a circle of radius 10 from x = 10cos(t), y = 10sin(t): closed, within 0.01 mm, a region", () => {
    const r = ok(equationCurve(emptySketch(), { x: "10*cos(t)", y: "10*sin(t)", t0: 0, t1: 2 * Math.PI, tol: 0.01 }));
    expect(r.report.deviation).toBeLessThanOrEqual(0.01);
    expect(r.report.detail.closed).toBe("yes");
    settled(r.sketch, 0);
    const rg = regions(r.sketch, []) as { area: number }[];
    expect(rg).toHaveLength(1);
    expect(rg[0].area).toBeCloseTo(Math.PI * 100, 0);
  });
  it("an open sine wave about an origin", () => {
    const r = ok(equationCurve(emptySketch(), { x: "t", y: "5*sin(t/5)", t0: 0, t1: 30, origin: [10, 0] }));
    const s = r.sketch.entities[0];
    expect(s.type === "spline" && s.points[0] !== s.points.at(-1)).toBe(true);
    expect(r.report.deviation).toBeLessThanOrEqual(0.01);
    expect(r.sketch.points[0].x).toBeCloseTo(10, 9);
  });
  it("says where the curve is undefined, and what does not parse", () => {
    expect(equationCurve(emptySketch(), { x: "t", y: "sqrt(t)", t0: -1, t1: 1 })).toMatchObject({ error: expect.stringMatching(/undefined at t = -1/) });
    expect(equationCurve(emptySketch(), { x: "t +", y: "t", t0: 0, t1: 1 })).toMatchObject({ error: expect.stringMatching(/^x\(t\)/) });
  });
});

describe("NACA airfoil", () => {
  it("reads the digits", () => {
    expect(nacaDigits("2412")).toEqual({ m: 0.02, p: 0.4, t: 0.12 });
    expect(nacaDigits("NACA 0012")).toEqual({ m: 0, p: 0, t: 0.12 });
    expect(nacaDigits("241")).toHaveProperty("error");
  });
  it("0012 is 12 % thick at about 30 % chord and closes at the trailing edge", () => {
    const te0 = nacaPoint({ m: 0, p: 0, t: 0.12 }, 0, true), te1 = nacaPoint({ m: 0, p: 0, t: 0.12 }, 2, true);
    expect(Math.hypot(te0[0] - te1[0], te0[1] - te1[1])).toBeLessThan(1e-12);
    const r = ok(airfoil(emptySketch(), { code: "0012", chord: 100 }));
    expect(r.report.detail.max_thickness_mm).toBeCloseTo(12, 1);
    expect(r.report.detail.at_chord).toBeCloseTo(0.3, 1);
    expect(r.report.deviation).toBeLessThanOrEqual(0.01);
    settled(r.sketch, 0);
    const rg = regions(r.sketch, []) as { area: number }[];
    // NACA 00xx area ≈ 0.685 · t · c².
    expect(rg[0].area / (0.12 * 100 * 100)).toBeCloseTo(0.685, 2);
  });
  it("2412 at 5° about an origin; an open trailing edge adds a closing line", () => {
    const r = ok(airfoil(emptySketch(), { code: "2412", chord: 50, origin: [10, 5], angle: -5, trailingEdge: "open" }));
    expect(r.made).toHaveLength(2);
    expect(r.sketch.entities.some((e) => e.type === "line")).toBe(true);
    settled(r.sketch, 0);
    expect((regions(r.sketch, []) as unknown[]).length).toBe(1);
  });
});

describe("stroke text", () => {
  it("every glyph program parses", () => {
    expect(layoutText(SUPPORTED_CHARS).missing).toEqual([]);
  });
  it("THRIVIMA 2026 becomes pinned lines, arcs and circles that solve with no freedom", () => {
    const r = ok(text(emptySketch(), { text: "THRIVIMA 2026", at: [0, 0], height: 10 }));
    expect(r.report.detail.font).toBe("Stroke Sans");
    expect(r.sketch.entities.some((e) => e.type === "arc")).toBe(true);
    expect(r.sketch.entities.some((e) => e.type === "circle")).toBe(true);
    expect(r.report.detail.width_mm).toBeGreaterThan(60);
    settled(r.sketch, 0);
  });
  it("rotates about its start; names characters it has no glyph for", () => {
    const r = ok(text(emptySketch(), { text: "L~", at: [5, 5], height: 10, angle: 90 }));
    expect(r.report.detail.missing).toBe("~");
    const ys = r.sketch.points.map((p) => p.y);
    // "L" turned 90°: its foot runs up from the start.
    expect(Math.max(...ys)).toBeCloseTo(5 + 5.5, 6);
  });
  it("shares a point where strokes meet, so O is one closed loop", () => {
    const r = ok(text(emptySketch(), { text: "O", at: [0, 0], height: 10 }));
    const hidden = hiddenIds(r.sketch);
    const visible = r.sketch.entities.filter((e) => (e.type === "line" || e.type === "arc") && !hidden.has(e.id));
    expect(visible).toHaveLength(4);
    expect((regions(r.sketch, [...hidden]) as unknown[]).length).toBe(1);
    void spot;
  });
});
