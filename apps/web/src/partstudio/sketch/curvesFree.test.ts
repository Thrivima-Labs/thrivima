/** Ellipses and splines as curves: parameters, distances and numeric crossings (curvesFree.ts through curves.ts). */
import { describe, expect, it } from "vitest";
import { anyCurveOf, crossings, distanceTo, endsOf, paramOf, pointAt, type AnyCurve } from "./curves";
import { closestNear, fitPiece, freeCurveOf, offsetFolds, offsetPoint, type FreeCurve, type Pt } from "./curvesFree";
import { pointMap, type SEntity, type Sketch } from "./sketchModel";
import { splineCurve, splinePoint } from "./spline";

const sk = (points: [string, number, number][], entities: SEntity[]): Sketch => ({ points: points.map(([id, x, y]) => ({ id, x, y })), entities, constraints: [] });
const curve = (s: Sketch, id: string): AnyCurve => anyCurveOf(s.entities.find((e) => e.id === id)!, pointMap(s))!;
const near = (a: Pt, b: Pt, tol = 1e-9) => Math.hypot(a[0] - b[0], a[1] - b[1]) < tol;

/** Ellipse about the origin, major 50 along +x, minor 25. */
const ELLIPSE = sk([["c", 0, 0], ["m", 50, 0]], [{ type: "ellipse", id: "e", center: "c", major: "m", ratio: 0.5 }]);

describe("ellipse curves", () => {
  it("runs counter-clockwise from the major axis end and finds its parameter back", () => {
    const c = curve(ELLIPSE, "e");
    expect(near(pointAt(c, 0), [50, 0])).toBe(true);
    expect(near(pointAt(c, Math.PI / 2), [0, 25])).toBe(true);
    expect(paramOf(c, pointAt(c, 2))).toBeCloseTo(2, 12);
    expect(endsOf(c)).toEqual([]);
  });

  it("measures the true distance to a point off the curve", () => {
    const c = curve(ELLIPSE, "e");
    // Straight above the top of the minor axis, and outside the major end.
    expect(distanceTo(c, [0, 40])).toBeCloseTo(15, 9);
    expect(distanceTo(c, [70, 0])).toBeCloseTo(20, 9);
  });

  it("an elliptical arc counts its parameter from its start and has ends", () => {
    const s = sk([["c", 0, 0], ["m", 50, 0], ["a", 0, 25], ["b", -50, 0]], [{ type: "elliptical_arc", id: "ea", center: "c", major: "m", ratio: 0.5, start: "a", end: "b" }]);
    const c = curve(s, "ea") as FreeCurve;
    expect(c.kind === "ellipse" && c.sweep).toBeCloseTo(Math.PI / 2, 12);
    expect(endsOf(c).map((p) => p.map((v) => Math.round(v * 1e9) / 1e9))).toEqual([[0, 25], [-50, 0]]);
    // Off the arc (below the major axis), the distance is to the nearer end.
    expect(distanceTo(c, [-50, -10])).toBeCloseTo(10, 9);
  });

  it("crosses a line where the closed form says", () => {
    const c = curve(ELLIPSE, "e");
    const line: AnyCurve = { kind: "line", id: "l", a: [30, -40], b: [30, 40] };
    const xs = crossings(c, line).map((x) => x.at);
    expect(xs).toHaveLength(2);
    for (const y of [20, -20]) expect(xs.some((p) => near(p, [30, y], 1e-9))).toBe(true);
    // Parameters on both: the line's runs 0 → 1.
    for (const x of crossings(line, c)) expect(near(pointAt(line, x.ta), pointAt(c, x.tb), 1e-9)).toBe(true);
  });

  it("crosses a circle and another ellipse", () => {
    const c = curve(ELLIPSE, "e");
    const circle: AnyCurve = { kind: "circle", id: "k", c: [0, 0], r: 40 };
    const xs = crossings(c, circle);
    expect(xs).toHaveLength(4);
    for (const x of xs) expect(Math.hypot(...x.at)).toBeCloseTo(40, 9);
    const turned = sk([["c", 0, 0], ["m", 0, 50]], [{ type: "ellipse", id: "f", center: "c", major: "m", ratio: 0.5 }]);
    const ys = crossings(c, curve(turned, "f"));
    expect(ys).toHaveLength(4);
    // Symmetric about both axes: |x| = |y| where two congruent ellipses a quarter turn apart cross.
    for (const y of ys) expect(Math.abs(y.at[0])).toBeCloseTo(Math.abs(y.at[1]), 9);
  });

  it("an elliptical arc is only crossed within its sweep", () => {
    const s = sk([["c", 0, 0], ["m", 50, 0], ["a", 50, 0], ["b", -50, 0]], [{ type: "elliptical_arc", id: "ea", center: "c", major: "m", ratio: 0.5, start: "a", end: "b" }]);
    const xs = crossings(curve(s, "ea"), { kind: "line", id: "l", a: [30, -40], b: [30, 40] });
    expect(xs).toHaveLength(1);
    expect(near(xs[0].at, [30, 20])).toBe(true);
  });
});

/** A fit-point spline through four points, wiggling across the x axis. */
const SPLINE = sk(
  [["s1", 0, 0], ["s2", 30, 20], ["s3", 60, -20], ["s4", 90, 0]],
  [{ type: "spline", id: "sp", points: ["s1", "s2", "s3", "s4"], interpolate: true }],
);

describe("spline curves", () => {
  it("passes through its fit points, with parameters found back", () => {
    const c = curve(SPLINE, "sp");
    for (const [x, y] of [[30, 20], [60, -20]] as Pt[]) {
      const u = paramOf(c, [x, y]);
      expect(near(pointAt(c, u), [x, y], 1e-7)).toBe(true);
    }
    expect(endsOf(c)).toEqual([[0, 0], [90, 0]]);
  });

  it("crosses a line, and another spline, to machine precision", () => {
    const c = curve(SPLINE, "sp");
    const xs = crossings(c, { kind: "line", id: "l", a: [-10, 0], b: [100, 0] });
    // Both ends lie on the axis, and it crosses once between.
    expect(xs).toHaveLength(3);
    for (const x of xs) expect(Math.abs(x.at[1])).toBeLessThan(1e-9);
    const other = sk([["q1", 0, 30], ["q2", 90, -30]], [{ type: "spline", id: "sq", points: ["q1", "q2"] }]);
    const ys = crossings(c, curve(other, "sq"));
    expect(ys.length).toBeGreaterThanOrEqual(1);
    for (const y of ys) {
      expect(near(pointAt(c, y.ta), y.at, 1e-7)).toBe(true);
      // On the straight two-point spline: y = 30 − 60 x / 90.
      expect(y.at[1]).toBeCloseTo(30 - (60 * y.at[0]) / 90, 7);
    }
  });

  it("crosses an ellipse", () => {
    const s = sk([["c", 45, 0], ["m", 45, 30], ...SPLINE.points.map((p) => [p.id, p.x, p.y] as [string, number, number])], [{ type: "ellipse", id: "e", center: "c", major: "m", ratio: 0.5 }, SPLINE.entities[0]]);
    const xs = crossings(curve(s, "sp"), curve(s, "e"));
    expect(xs.length).toBe(2);
    for (const x of xs) expect(distanceTo(curve(s, "e"), x.at)).toBeLessThan(1e-9);
  });

  it("a closed spline has no ends", () => {
    const s = sk([["a", 0, 0], ["b", 40, 0], ["c", 20, 30]], [{ type: "spline", id: "cl", points: ["a", "b", "c", "a"], interpolate: true }]);
    expect(endsOf(curve(s, "cl"))).toEqual([]);
  });
});

describe("fitPiece", () => {
  it("re-fits a piece of a spline within the tolerance, keeping the given points", () => {
    const bs = splineCurve([[0, 0], [30, 20], [60, -20], [90, 0], [120, 30]], 3, true)!;
    const src = (v: number) => splinePoint(bs, v);
    const keep = [{ v: 0.5, at: src(0.5), id: "k" }];
    const fit = fitPiece(src, 0.2, 0.9, keep, { degree: 3, tol: 1e-2 });
    expect(fit[0].v).toBe(0.2);
    expect(fit[fit.length - 1].v).toBe(0.9);
    expect(fit.some((f) => f.id === "k")).toBe(true);
    const re = splineCurve(fit.map((f) => f.at), 3, true)!;
    // Every sample of the source piece lies near the re-fitted curve (spot checks between fit points are at quarters; this is denser).
    for (let i = 0; i <= 200; i++) {
      const q = src(0.2 + (0.7 * i) / 200);
      const p = splinePoint(re, closestNear(re, q, null));
      expect(Math.hypot(p[0] - q[0], p[1] - q[1])).toBeLessThan(1e-2);
    }
  });

  it("adds nothing when the kept points already hold the shape", () => {
    const bs = splineCurve([[0, 0], [30, 20], [60, -20], [90, 0]], 3, true)!;
    const src = (v: number) => splinePoint(bs, v);
    // The whole curve, through its own points: the re-fit is the curve itself.
    const keep = [[30, 20], [60, -20]].map((p, i) => ({ v: closestNear(bs, p as Pt, null), at: p as Pt, id: `k${i}` }));
    const fit = fitPiece(src, 0, 1, keep, { degree: 3, tol: 1e-6 });
    expect(fit.map((f) => f.id ?? "")).toEqual(["", "k0", "k1", ""]);
  });
});

describe("offsets of free curves", () => {
  it("an ellipse folds inward past its tightest radius (b²/a), never outward", () => {
    const c = freeCurveOf(ELLIPSE.entities[0], pointMap(ELLIPSE))!;
    // Counter-clockwise: the left is inside. Tightest radius 25² / 50 = 12.5.
    expect(offsetFolds(c, 12)).toBe(false);
    expect(offsetFolds(c, 13)).toBe(true);
    expect(offsetFolds(c, -100)).toBe(false);
    // The left normal at the major end points back to the centre.
    expect(near(offsetPoint(c, 0, 5), [45, 0])).toBe(true);
  });
});
