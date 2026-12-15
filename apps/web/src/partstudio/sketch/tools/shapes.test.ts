import { beforeAll, describe, expect, it } from "vitest";
import { drawLine, spot } from "../draw";
import { emptySketch, type SConstraint, type Sketch } from "../sketchModel";
import { arc3, arcSlot, centerRect, overallSlot, polygon, rect3, slot, tangentArc } from "./shapes";
import { danglingRefs, drag, loadSolver, pos, solve } from "./testSolver";
import { hiddenIds } from "./meta";

beforeAll(loadSolver);

const ok = <T extends object>(r: T | { error: string }): T => {
  if ("error" in r) throw new Error(r.error);
  return r;
};
const fix = (p: string, x: number, y: number): SConstraint => ({ type: "fix", p, x, y });
const near = (a: [number, number], b: [number, number], tol = 1e-6) => expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeLessThan(tol);

/** Solves and checks the verdict: never redundant or conflicting, `dof` left, every reference alive. */
function check(s: Sketch, dof: number) {
  expect(danglingRefs(s)).toEqual([]);
  const r = solve(s);
  expect(r.status).not.toBe("redundant");
  expect(r.status).not.toBe("conflicting");
  expect(r.dof).toBe(dof);
  expect(r.max_residual).toBeLessThan(1e-6);
  return r;
}

describe("centre rectangle", () => {
  it("sits about its centre, with H/V sides and the centre on a construction diagonal", () => {
    const r = ok(centerRect(emptySketch(), spot(10, 5), spot(30, 20)));
    expect(r.sketch.entities.filter((e) => e.type === "line")).toHaveLength(6);
    expect(r.construction).toHaveLength(2);
    check(r.sketch, 4);
    const xs = r.sketch.points.map((p) => p.x).sort((a, b) => a - b);
    expect(xs[0]).toBeCloseTo(-10);
    expect(xs.at(-1)).toBeCloseTo(30);
  });
  it("typed width and height become dimensions; moving the centre keeps it in the middle", () => {
    const r = ok(centerRect(emptySketch(), spot(0, 0), spot(5, 5), { width: 80, height: 50 }));
    const s = { ...r.sketch, constraints: [...r.sketch.constraints, fix("p1", 0, 0)] };
    check(s, 0);
    const lens = s.constraints.filter((c) => c.type === "length").map((c) => (c as { d: number }).d);
    expect(lens.sort()).toEqual([50, 80]);
  });
  it("drags as a rectangle about the centre", () => {
    const r = ok(centerRect(emptySketch(), spot(0, 0), spot(20, 10)));
    const d = drag(r.sketch, "p4", 30, 15);
    const P = (id: string) => pos(d.sketch, id);
    const c = P("p1");
    near([(P("p2")[0] + P("p4")[0]) / 2, (P("p2")[1] + P("p4")[1]) / 2], c, 1e-6);
  });
});

describe("3-point rectangle", () => {
  it("is square-cornered at any angle", () => {
    const r = ok(rect3(emptySketch(), spot(0, 0), spot(30, 20), [0, 40]));
    const res = check(r.sketch, 5);
    const P = (id: string) => pos(res.sketch, id);
    const ab = [P("p2")[0] - P("p1")[0], P("p2")[1] - P("p1")[1]];
    const bc = [P("p3")[0] - P("p2")[0], P("p3")[1] - P("p2")[1]];
    expect(Math.abs(ab[0] * bc[0] + ab[1] * bc[1])).toBeLessThan(1e-6);
  });
  it("an edge drawn level is made horizontal, and typed sizes lock", () => {
    const r = ok(rect3(emptySketch(), spot(0, 0), spot(40, 0.5), [10, -20], { length: 40, width: 25 }));
    expect(r.sketch.constraints.some((c) => c.type === "horizontal")).toBe(true);
    check(r.sketch, 2);
  });
});

describe("3-point arc", () => {
  it("passes through the third point, its direction following it", () => {
    for (const m of [[10, 8], [10, -8]] as [number, number][]) {
      const r = ok(arc3(emptySketch(), spot(0, 0), spot(20, 0), m));
      const arc = r.sketch.entities.find((e) => e.type === "arc")!;
      if (arc.type !== "arc") throw new Error();
      const c = pos(r.sketch, arc.center);
      const rad = Math.hypot(c[0], c[1]);
      expect(Math.hypot(m[0] - c[0], m[1] - c[1])).toBeCloseTo(rad, 6);
      // Counter-clockwise from start to end passes the bulge's side.
      const s0 = pos(r.sketch, arc.start);
      const e0 = pos(r.sketch, arc.end);
      const mid = Math.atan2(m[1] - c[1], m[0] - c[0]);
      const a0 = Math.atan2(s0[1] - c[1], s0[0] - c[0]);
      let a1 = Math.atan2(e0[1] - c[1], e0[0] - c[0]);
      while (a1 <= a0) a1 += 2 * Math.PI;
      let am = mid;
      while (am < a0) am += 2 * Math.PI;
      expect(am).toBeLessThan(a1);
      check(r.sketch, 5);
    }
  });
  it("a typed radius locks", () => {
    const r = ok(arc3(emptySketch(), spot(0, 0), spot(20, 0), [10, 3], { radius: 15 }));
    expect(r.sketch.constraints).toContainEqual({ type: "radius", circle: "a1", r: 15 });
    check(r.sketch, 4);
  });
  it("refuses a radius too small to span the ends", () => {
    expect(arc3(emptySketch(), spot(0, 0), spot(20, 0), [10, 3], { radius: 5 })).toHaveProperty("error");
  });
});

describe("tangent arc", () => {
  const base = () => drawLine(emptySketch(), spot(0, 0), spot(20, 0), { infer: false }).sketch;
  it("leaves the line tangentially, to either side, and is never redundant", () => {
    for (const end of [[30, 10], [30, -10]] as [number, number][]) {
      const r = ok(tangentArc(base(), "p2", end));
      const res = check(r.sketch, 6);
      const arc = res.sketch.entities.find((e) => e.type === "arc")!;
      if (arc.type !== "arc") throw new Error();
      const c = pos(res.sketch, arc.center);
      // The centre stands square above or below the line's end.
      expect(c[0]).toBeCloseTo(20, 6);
      expect(Math.sign(c[1])).toBe(Math.sign(end[1]));
      expect(hiddenIds(r.sketch).size).toBe(1);
    }
  });
  it("stays tangent when the line is turned", () => {
    const r = ok(tangentArc(base(), "p2", [30, 10]));
    const d = drag(r.sketch, "p1", 0, -10);
    const P = (id: string) => pos(d.sketch, id);
    const arc = d.sketch.entities.find((e) => e.type === "arc")!;
    if (arc.type !== "arc") throw new Error();
    const t = [P("p2")[0] - P("p1")[0], P("p2")[1] - P("p1")[1]];
    const rr = [P("p2")[0] - P(arc.center)[0], P("p2")[1] - P(arc.center)[1]];
    expect(Math.abs(t[0] * rr[0] + t[1] * rr[1]) / Math.hypot(...t) / Math.hypot(...rr)).toBeLessThan(1e-6);
  });
  it("chains off another arc", () => {
    const first = ok(tangentArc(base(), "p2", [30, 10]));
    const arc = first.sketch.entities.find((e) => e.type === "arc")!;
    if (arc.type !== "arc") throw new Error();
    const tip = arc.end === "p2" ? arc.start : arc.end;
    const r = ok(tangentArc(first.sketch, tip, [45, 0]));
    check(r.sketch, 8);
  });
  it("takes a typed radius and sweep", () => {
    const r = ok(tangentArc(base(), "p2", [30, 10], { radius: 10, sweep: 90 }));
    const res = check(r.sketch, 5);
    const arc = res.sketch.entities.find((e) => e.type === "arc")!;
    if (arc.type !== "arc") throw new Error();
    near(pos(res.sketch, arc.end === "p2" ? arc.start : arc.end), [30, 10], 1e-6);
  });
  it("needs the end of a line or arc", () => {
    expect(tangentArc(emptySketch(), "p1", [1, 1])).toHaveProperty("error");
  });
});

describe("slots", () => {
  it("straight slot: 5 degrees of freedom, none redundant; length and width lock", () => {
    const r = ok(slot(emptySketch(), spot(0, 0), spot(40, 10), 10));
    check(r.sketch, 5);
    const typed = ok(slot(emptySketch(), spot(0, 0), [40, 0], 10, { length: 40, lockWidth: true }));
    // Level: horizontal centre line.
    expect(typed.sketch.constraints.some((c) => c.type === "horizontal")).toBe(true);
    const s = { ...typed.sketch, constraints: [...typed.sketch.constraints, fix("p1", 0, 0)] };
    check(s, 0);
  });
  it("the sides stay tangent to the caps when a centre moves", () => {
    // Drawn at an angle, so no horizontal is inferred and the centre may go anywhere.
    const r = ok(slot(emptySketch(), spot(0, 0), spot(40, 15), 10, { lockWidth: true }));
    const d = drag({ ...r.sketch, constraints: [...r.sketch.constraints, fix("p1", 0, 0)] }, "p2", 30, 25);
    expect(d.status).not.toBe("conflicting");
    const s = d.sketch;
    const caps = s.entities.filter((e) => e.type === "arc");
    const sides = s.entities.filter((e) => e.type === "line" && !hiddenIds(r.sketch).has(e.id) && e.id !== "l1");
    for (const cap of caps) {
      if (cap.type !== "arc") continue;
      const c = pos(s, cap.center);
      const rad = Math.hypot(pos(s, cap.start)[0] - c[0], pos(s, cap.start)[1] - c[1]);
      expect(rad).toBeCloseTo(5, 5);
      for (const l of sides) {
        if (l.type !== "line") continue;
        const a = pos(s, l.p1), b = pos(s, l.p2);
        const dd = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / Math.hypot(b[0] - a[0], b[1] - a[1]);
        expect(dd).toBeCloseTo(5, 5);
      }
    }
  });
  it("overall slot: measured end to end", () => {
    const r = ok(overallSlot(emptySketch(), spot(0, 0), [50, 0], 10, { length: 50, lockWidth: true }));
    const s = { ...r.sketch, constraints: [...r.sketch.constraints, fix("p1", 0, 0)] };
    const res = check(s, 0);
    const xs = res.sketch.entities.filter((e) => e.type === "arc").map((a) => (a.type === "arc" ? pos(res.sketch, a.center)[0] : 0)).sort((a, b) => a - b);
    expect(xs[0]).toBeCloseTo(5, 6);
    expect(xs[1]).toBeCloseTo(45, 6);
    expect(overallSlot(emptySketch(), spot(0, 0), [8, 0], 10)).toHaveProperty("error");
  });
  it("arc slot: 6 degrees of freedom; radius, sweep and width lock", () => {
    const r = ok(arcSlot(emptySketch(), spot(0, 0), spot(40, 0), [0, 40], 8));
    check(r.sketch, 6);
    const t = ok(arcSlot(emptySketch(), spot(0, 0), spot(40, 0), [0, 40], 8, { radius: 40, sweep: 90, lockWidth: true }));
    const s = { ...t.sketch, constraints: [...t.sketch.constraints, fix("p1", 0, 0)] };
    check(s, 1);
  });
  it("arc slot dragged clockwise swaps its ends but stays valid", () => {
    const r = ok(arcSlot(emptySketch(), spot(0, 0), spot(40, 0), [0, -40], 8));
    check(r.sketch, 6);
  });
});

describe("polygon", () => {
  it("inscribed hexagon: regular, 4 degrees of freedom", () => {
    const r = ok(polygon(emptySketch(), spot(0, 0), spot(20, 0), 6));
    expect(r.sketch.entities.filter((e) => e.type === "line")).toHaveLength(6);
    const res = check(r.sketch, 4);
    const d = drag(res.sketch, "p2", 30, 5);
    const lens = d.sketch.entities.filter((e) => e.type === "line").map((l) => (l.type === "line" ? Math.hypot(pos(d.sketch, l.p2)[0] - pos(d.sketch, l.p1)[0], pos(d.sketch, l.p2)[1] - pos(d.sketch, l.p1)[1]) : 0));
    for (const l of lens) expect(l).toBeCloseTo(lens[0], 6);
  });
  it("circumscribed: the click is the middle of a side, and an even count stays regular", () => {
    for (const n of [4, 5, 6]) {
      const r = ok(polygon(emptySketch(), spot(0, 0), [10, 0], n, { circumscribed: true, radius: 10 }));
      const res = check(r.sketch, 3);
      const xs = res.sketch.points.map((p) => p.x);
      expect(Math.max(...xs)).toBeCloseTo(10, 6);
      // Dragging a corner keeps every corner on one circle (no rhombus).
      const p2 = pos(res.sketch, "p2");
      const t = Math.PI / 12;
      const d = drag(res.sketch, "p2", p2[0] * Math.cos(t) - p2[1] * Math.sin(t), p2[0] * Math.sin(t) + p2[1] * Math.cos(t));
      const c = pos(d.sketch, "p1");
      const radii = d.sketch.points.filter((p) => p.id !== "p1").map((p) => Math.hypot(p.x - c[0], p.y - c[1]));
      for (const q of radii) expect(q).toBeCloseTo(10 / Math.cos(Math.PI / n), 5);
    }
  });
  it("needs 3 sides", () => {
    expect(polygon(emptySketch(), spot(0, 0), [10, 0], 2)).toHaveProperty("error");
  });
});
