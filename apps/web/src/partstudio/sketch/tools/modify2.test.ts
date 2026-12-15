import { beforeAll, describe, expect, it } from "vitest";
import { drawLine, spot } from "../draw";
import { emptySketch, type SConstraint, type Sketch } from "../sketchModel";
import { offset, offsetSource } from "./offset";
import { breakOffset, copyEntities, divideCurve, insertSplinePoint, intersect, looseEnds, openChainEnds, pasteClip, removeSplinePoint, reverseSpline, tieLooseEnds, transform, type EditResult } from "./modify2";
import { roundedRect } from "./shapes2";
import { centerRect } from "./shapes";
import { hiddenIds } from "./meta";
import { danglingRefs, drag, loadSolver, pos, solve } from "./testSolver";

beforeAll(loadSolver);

const ok = (r: EditResult) => {
  if (!r.ok) throw new Error(r.error);
  return r;
};
const fix = (p: string, x: number, y: number): SConstraint => ({ type: "fix", p, x, y });
const near = (a: [number, number], b: [number, number], tol = 1e-6) => expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeLessThan(tol);
function check(s: Sketch, dof?: number) {
  expect(danglingRefs(s)).toEqual([]);
  const r = solve(s);
  expect(r.status).not.toBe("redundant");
  expect(r.status).not.toBe("conflicting");
  if (dof != null) expect(r.dof).toBe(dof);
  expect(r.max_residual).toBeLessThan(1e-6);
  return r;
}
const line = (s: Sketch, a: [number, number], b: [number, number]) => drawLine(s, spot(...a), spot(...b)).sketch;
const splineSketch = (interpolate: boolean): Sketch => ({
  points: [[0, 0], [10, 10], [20, 0], [30, 10]].map(([x, y], i) => ({ id: `q${i}`, x, y })),
  entities: [{ type: "spline", id: "s", points: ["q0", "q1", "q2", "q3"], degree: 3, interpolate }],
  constraints: [],
});

describe("spline edits", () => {
  it("insert on a fit-point spline lands on the curve, between the right fit points, and measures the change", () => {
    const r = ok(insertSplinePoint(splineSketch(true), "s", [15, 6]));
    const e = r.sketch.entities[0];
    expect(e.type === "spline" && e.points).toEqual(["q0", "q1", r.made[0], "q2", "q3"]);
    // Global interpolation re-shapes the curve round the new point; the change is reported, not hidden.
    expect(r.measured!.shape_change_mm).toBeGreaterThan(0);
    expect(r.measured!.shape_change_mm).toBeLessThan(3);
    check(r.sketch);
  });
  it("insert on a control-point spline splits the nearest control leg", () => {
    const r = ok(insertSplinePoint(splineSketch(false), "s", [25, 4]));
    const e = r.sketch.entities[0];
    expect(e.type === "spline" && e.points.indexOf(r.made[0])).toBe(3);
    expect(r.measured!.shape_change_mm).toBeGreaterThan(0);
  });
  it("remove takes an inner point out (and the point itself), refuses an end", () => {
    const r = ok(removeSplinePoint(splineSketch(true), "s", "q1"));
    expect(r.sketch.points.map((p) => p.id)).toEqual(["q0", "q2", "q3"]);
    expect(r.measured!.shape_change_mm).toBeGreaterThan(0.1);
    expect(removeSplinePoint(splineSketch(true), "s", "q0")).toMatchObject({ ok: false, error: expect.stringMatching(/end/) });
  });
  it("reverse keeps the curve and swaps its ends", () => {
    const r = ok(reverseSpline(splineSketch(true), "s"));
    const e = r.sketch.entities[0];
    expect(e.type === "spline" && e.points).toEqual(["q3", "q2", "q1", "q0"]);
    expect(r.measured!.shape_change_mm).toBeLessThan(1e-6);
  });
});

describe("point divide", () => {
  it("a line in 4: three points held equally spaced as the line changes", () => {
    let s = line(emptySketch(), [0, 0], [40, 0]);
    s = { ...s, constraints: [...s.constraints, fix("p1", 0, 0)] };
    const r = ok(divideCurve(s, "l1", 4));
    expect(r.made).toHaveLength(3);
    check(r.sketch);
    const d = drag(r.sketch, "p2", 80, 0);
    near(pos(d.sketch, r.made[0]), [20, 0], 1e-5);
    near(pos(d.sketch, r.made[2]), [60, 0], 1e-5);
  });
  it("an arc in 3 and a circle in 6 (equal chords)", () => {
    const arc: Sketch = { points: [{ id: "c", x: 0, y: 0 }, { id: "a", x: 10, y: 0 }, { id: "b", x: 0, y: 10 }], entities: [{ type: "arc", id: "k", center: "c", start: "a", end: "b" }], constraints: [fix("c", 0, 0), fix("a", 10, 0), { type: "h_distance", a: "c", b: "b", d: 0 }] };
    const r = ok(divideCurve(arc, "k", 3));
    const res = check(r.sketch, 0);
    near(pos(res.sketch, r.made[0]), [10 * Math.cos(Math.PI / 6), 10 * Math.sin(Math.PI / 6)], 1e-6);
    const circ: Sketch = { points: [{ id: "c", x: 0, y: 0 }], entities: [{ type: "circle", id: "o", center: "c", r: 5 }], constraints: [fix("c", 0, 0), { type: "radius", circle: "o", r: 5 }] };
    const r2 = ok(divideCurve(circ, "o", 6));
    expect(r2.made).toHaveLength(6);
    check(r2.sketch, 1);
  });
  it("a spline: points at equal arc length, each on the curve", () => {
    const r = ok(divideCurve(splineSketch(true), "s", 5));
    expect(r.made).toHaveLength(4);
    expect(r.sketch.constraints.filter((k) => k.type === "point_on_curve")).toHaveLength(4);
    expect(r.measured!.length_mm).toBeGreaterThan(40);
  });
});

describe("open outlines (usability run: Finish says when a typed chain was left open)", () => {
  it("counts the ends of a chain of curves, not a lone line", () => {
    const lone = line(emptySketch(), [0, 0], [10, 0]);
    expect(openChainEnds(lone)).toEqual([]);
    const tied = ok(tieLooseEnds(line(line(emptySketch(), [0, 0], [10, 0]), [10, 0], [10, 10]), [], 0.01)).sketch;
    expect(openChainEnds(tied)).toHaveLength(2);
    const rect = centerRect(emptySketch(), spot(0, 0), spot(10, 5));
    if ("error" in rect) throw new Error(rect.error);
    expect(openChainEnds(rect.sketch, rect.construction)).toEqual([]);
  });
});

describe("loose ends", () => {
  it("finds the open ends of a chain and ties the near pair", () => {
    let s = line(emptySketch(), [0, 0], [10, 0]);
    s = line(s, [10.02, 0.01], [10, 10]);
    const ends = looseEnds(s);
    expect(ends).toHaveLength(4);
    const r = ok(tieLooseEnds(s, [], 0.05));
    expect(r.measured).toMatchObject({ found: 4, tied: 2, remaining: 2 });
    expect(r.measured!.largest_gap_mm).toBeCloseTo(Math.hypot(0.02, 0.01), 9);
    check(r.sketch);
  });
  it("a closed rectangle has none; an end near a line's middle is held on it", () => {
    const rect = centerRect(emptySketch(), spot(0, 0), spot(10, 5));
    if ("error" in rect) throw new Error(rect.error);
    expect(looseEnds(rect.sketch, rect.construction)).toEqual([]);
    let s = line(emptySketch(), [0, 0], [20, 0]);
    s = line(s, [10, 0.03], [10, 10]);
    const r = ok(tieLooseEnds(s, [], 0.1));
    expect(r.measured).toMatchObject({ held_on_curve: 1 });
    expect(r.sketch.constraints.some((k) => k.type === "point_on_line")).toBe(true);
  });
});

describe("break offset", () => {
  it("detaches an offset rounded rectangle: the original no longer drives it, its corners stay tangent", () => {
    const rr = roundedRect(emptySketch(), spot(0, 0), spot(40, 20), 4);
    if ("error" in rr) throw new Error(rr.error);
    const src = offsetSource(rr.sketch, rr.made[0], { follow: true });
    if ("error" in src) throw new Error(src.error);
    const off = offset(rr.sketch, src, { distance: 2, side: 1 });
    if (!off.ok) throw new Error(off.error);
    const before = check(off.sketch);
    const r = ok(breakOffset(off.sketch, [off.made[0]]));
    expect(r.measured!.copies).toBe(off.made.length);
    const after = check(r.sketch);
    // Free of the original: more freedom than before.
    expect(after.dof).toBeGreaterThan(before.dof);
    // No helper ties a copy any more.
    const copies = new Set(off.made);
    expect((r.sketch as { helpers?: { owners: string[] }[] }).helpers?.some((h) => h.owners.some((o) => copies.has(o)) && !h.owners.every((o) => copies.has(o)))).toBeFalsy();
    expect(breakOffset(r.sketch, [rr.made[0]])).toMatchObject({ ok: false });
  });
});

describe("intersect", () => {
  it("two lines that fall short are extended to meet, keeping the picked ends", () => {
    let s = line(emptySketch(), [0, 0], [8, 0]);
    s = line(s, [10, 2], [10, 10]);
    const r = ok(intersect(s, "l1", [2, 0], "l2", [10, 8]));
    near([r.measured!.x, r.measured!.y], [10, 0]);
    const l1 = r.sketch.entities.find((e) => e.id === "l1")!, l2 = r.sketch.entities.find((e) => e.id === "l2")!;
    expect(l1.type === "line" && l2.type === "line" && l1.p2 === l2.p1).toBe(true);
    check(r.sketch);
  });
  it("crossing lines are cut back: the side picked stays", () => {
    let s = line(emptySketch(), [-10, 0], [10, 0]);
    s = line(s, [0, -10], [0, 10]);
    const r = ok(intersect(s, "l1", [5, 0], "l2", [0, -5]));
    const P = (id: string) => pos(r.sketch, id);
    const l1 = r.sketch.entities.find((e) => e.id === "l1")!;
    if (l1.type !== "line") throw new Error();
    near(P(l1.p1), [0, 0]);
    near(P(l1.p2), [10, 0]);
  });
  it("a line and an arc", () => {
    let s = line(emptySketch(), [-20, 5], [-12, 5]);
    s = { ...s, points: [...s.points, { id: "c", x: 0, y: 0 }, { id: "a", x: 10, y: 0 }, { id: "b", x: -10, y: 0 }], entities: [...s.entities, { type: "arc", id: "k", center: "c", start: "a", end: "b" }] };
    const r = ok(intersect(s, "l1", [-18, 5], "k", [5, 8]));
    expect(Math.hypot(r.measured!.x, r.measured!.y)).toBeCloseTo(10, 9);
    expect(r.measured!.x).toBeLessThan(0);
  });
  it("parallel lines never meet", () => {
    let s = line(emptySketch(), [0, 0], [10, 0]);
    s = line(s, [0, 5], [10, 5]);
    expect(intersect(s, "l1", [1, 0], "l2", [1, 5])).toMatchObject({ ok: false, error: expect.stringMatching(/parallel/) });
  });
});

describe("move, rotate, scale", () => {
  it("move carries pins along", () => {
    const s = { ...line(emptySketch(), [0, 0], [10, 0]), constraints: [fix("p1", 0, 0)] };
    const r = ok(transform(s, ["l1"], { kind: "move", dx: 5, dy: 5 }));
    const res = check(r.sketch);
    near(pos(res.sketch, "p1"), [5, 5]);
  });
  it("a quarter turn swaps horizontal for vertical; another angle drops it and says so", () => {
    const s = line(emptySketch(), [0, 0], [10, 0]);
    expect(s.constraints.some((k) => k.type === "horizontal")).toBe(true);
    const q = ok(transform(s, ["l1"], { kind: "rotate", about: [0, 0], deg: 90 }));
    expect(q.sketch.constraints.some((k) => k.type === "vertical")).toBe(true);
    near(pos(q.sketch, "p2"), [0, 10]);
    const t = ok(transform(s, ["l1"], { kind: "rotate", about: [0, 0], deg: 30 }));
    expect(t.measured!.removed_constraints).toBe(1);
    expect(t.note).toMatch(/removed by the turn/);
  });
  it("scale grows radii and the selection's dimensions, keeps variable-driven ones", () => {
    const s: Sketch = { points: [{ id: "c", x: 0, y: 0 }], entities: [{ type: "circle", id: "o", center: "c", r: 5 }], constraints: [{ type: "radius", circle: "o", r: 5 }] };
    const r = ok(transform(s, ["o"], { kind: "scale", about: [0, 0], factor: 2 }));
    expect(r.sketch.entities[0].type === "circle" && r.sketch.entities[0].r).toBe(10);
    expect(r.sketch.constraints[0]).toMatchObject({ r: 10 });
    const v = { ...s, constraints: [{ type: "radius", circle: "o", r: 5, expr: "rad" } as SConstraint] };
    expect(ok(transform(v, ["o"], { kind: "scale", about: [0, 0], factor: 2 })).measured!.kept_variable_dimensions).toBe(1);
  });
});

describe("copy, cut, paste", () => {
  it("copies a rounded rectangle with its constraints and hidden helpers; the paste solves the same", () => {
    const rr = roundedRect(emptySketch(), spot(0, 0), spot(40, 20), 4);
    if ("error" in rr) throw new Error(rr.error);
    const visible = rr.sketch.entities.filter((e) => !hiddenIds(rr.sketch).has(e.id)).map((e) => e.id);
    const clip = copyEntities(rr.sketch, visible);
    if ("error" in clip) throw new Error(clip.error);
    expect(clip.helpers).toHaveLength(8);
    const p = pasteClip(rr.sketch, JSON.parse(JSON.stringify(clip)), { offset: [60, 0] });
    if ("error" in p) throw new Error(p.error);
    expect(p.made).toHaveLength(8);
    expect(hiddenIds(p.sketch).size).toBe(16);
    check(p.sketch, 8);
    const xs = p.sketch.points.slice(rr.sketch.points.length).map((q) => q.x);
    expect(Math.min(...xs)).toBeCloseTo(60, 9);
  });
  it("refuses something that is not a sketch clip", () => {
    expect(pasteClip(emptySketch(), { kind: "x" } as never)).toHaveProperty("error");
  });
});
