import { beforeAll, describe, expect, it } from "vitest";
import { drawCircle, drawLine, drawRect, spot } from "../draw";
import { emptySketch, withDimensionValue, type SConstraint, type Sketch } from "../sketchModel";
import { filletCorner } from "../sketchOps";
import { hiddenIds } from "./meta";
import { offset, offsetAt, offsetPreview, offsetSource, type OffsetSource } from "./offset";
import { slot } from "./shapes";
import { danglingRefs, drag, loadSolver, pos, regions, solve } from "./testSolver";

beforeAll(loadSolver);

const src = (s: Sketch, id: string, follow = true): OffsetSource => {
  const r = offsetSource(s, id, { follow });
  if ("error" in r) throw new Error(r.error);
  return r;
};

/** The verdict after an offset: no change in the original's freedom, nothing redundant, every reference alive. */
function checkOffset(before: Sketch, after: Sketch) {
  expect(danglingRefs(after)).toEqual([]);
  const a = solve(before), b = solve(after);
  // The offset adds no redundancy (a sketch fillet's own tangents may already have some).
  if (a.status !== "redundant") expect(b.status).not.toBe("redundant");
  expect(b.status).not.toBe("conflicting");
  // The copy is fully determined by the original and the one dimension.
  expect(b.dof).toBe(a.dof);
  return b;
}

const rect = () => drawRect(emptySketch(), spot(0, 0), spot(40, 20), { width: 40, height: 20 });

describe("offset", () => {
  it("a rectangle outwards: a bigger rectangle tied by one dimension", () => {
    const s = rect();
    const source = src(s, "l1");
    expect(source.kind === "chain" && source.chain.closed).toBe(true);
    // Outside a counter-clockwise loop is its right.
    const side = Math.sign(offsetAt(s, source, [20, -5])) as 1 | -1;
    const r = offset(s, source, { distance: 5, side });
    if (!r.ok) throw new Error(r.error);
    const res = checkOffset(s, r.sketch);
    const xs = res.sketch.points.filter((p) => !s.points.some((q) => q.id === p.id)).map((p) => p.x);
    expect(Math.min(...xs)).toBeCloseTo(-5, 6);
    expect(Math.max(...xs)).toBeCloseTo(45, 6);
    // The copy makes a region of its own (the helpers are construction).
    const cons = [...hiddenIds(r.sketch)];
    expect(regions(r.sketch, cons).length).toBe(2);
  });

  it("editing the dimension moves the copy, editing the original moves it too", () => {
    const s = rect();
    const source = src(s, "l1");
    const r = offset(s, source, { distance: 5, side: -1 });
    if (!r.ok) throw new Error(r.error);
    const k = r.dimension;
    const edited = { ...r.sketch, constraints: r.sketch.constraints.map((c, i): SConstraint => (i === k ? withDimensionValue(c, 8) : c)) };
    const res = solve(edited);
    expect(res.status).not.toBe("conflicting");
    // Measured from the original (which is free to move: nothing fixes it).
    const ys = res.sketch.points.map((p) => p.y);
    expect(Math.min(...ys) - pos(res.sketch, "p1")[1]).toBeCloseTo(-8, 5);
    // A wider original: change its width dimension.
    const w = edited.constraints.findIndex((c) => c.type === "length" && c.line === "l1");
    const wider = { ...edited, constraints: edited.constraints.map((c, i): SConstraint => (i === w ? withDimensionValue(c, 60) : c)) };
    const res2 = solve(wider);
    const xs = res2.sketch.points.map((p) => p.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(76, 5);
  });

  it("both sides share the one dimension", () => {
    const s = rect();
    const r = offset(s, src(s, "l1"), { distance: 3, side: 1, bothSides: true });
    if (!r.ok) throw new Error(r.error);
    expect(r.sketch.constraints.filter((c) => c.type === "length").length).toBe(3);
    checkOffset(s, r.sketch);
  });

  it("an open polyline", () => {
    let s = drawLine(emptySketch(), spot(0, 0), spot(30, 0)).sketch;
    s = drawLine(s, { id: "p2", x: 30, y: 0 }, spot(40, 20), { infer: false }).sketch;
    s = drawLine(s, { id: "p3", x: 40, y: 20 }, spot(70, 25), { infer: false }).sketch;
    const r = offset(s, src(s, "l2"), { distance: 4, side: 1 });
    if (!r.ok) throw new Error(r.error);
    const res = checkOffset(s, r.sketch);
    // The first offset end sits square above the first point.
    const first = res.sketch.points.find((p) => !s.points.some((q) => q.id === p.id))!;
    expect(first.x).toBeCloseTo(0, 6);
    expect(first.y).toBeCloseTo(4, 6);
  });

  it("a filleted rectangle: arcs share their centres, the corners stay round", () => {
    let s = drawRect(emptySketch(), spot(0, 0), spot(40, 20));
    for (const corner of ["p1", "p3", "p2", "p4"]) {
      const f = filletCorner(s, corner, 4);
      if (!f.ok) throw new Error(f.error);
      s = solve(f.sketch).sketch.points ? { ...f.sketch, points: solve(f.sketch).sketch.points } : f.sketch;
    }
    const source = src(s, "l1");
    expect(source.kind === "chain" && source.chain.segs.length).toBe(8);
    for (const side of [1, -1] as const) {
      const r = offset(s, source, { distance: 2, side });
      if (!r.ok) throw new Error(r.error);
      checkOffset(s, r.sketch);
    }
  });

  it("a slot", () => {
    const sl = slot(emptySketch(), spot(0, 0), spot(40, 10), 10, { lockWidth: true });
    if ("error" in sl) throw new Error(sl.error);
    const s = sl.sketch;
    const side = s.entities.find((e) => e.type === "line" && !hiddenIds(s).has(e.id) && e.id !== "l1")!;
    const r = offset(s, src(s, side.id), { distance: 2, side: 1 });
    if (!r.ok) throw new Error(r.error);
    checkOffset(s, r.sketch);
  });

  it("a circle, in and out", () => {
    const s = drawCircle(emptySketch(), spot(5, 5), 10, { diameter: true });
    for (const side of [1, -1] as const) {
      const r = offset(s, src(s, "c1"), { distance: 3, side });
      if (!r.ok) throw new Error(r.error);
      const res = checkOffset(s, r.sketch);
      const copy = res.sketch.entities.find((e) => e.type === "circle" && e.id !== "c1" && !hiddenIds(r.sketch).has(e.id));
      expect(copy?.type === "circle" && copy.r).toBeCloseTo(10 + side * 3, 6);
      expect(copy?.type === "circle" && copy.center).toBe("p1");
    }
    expect(offset(s, src(s, "c1"), { distance: 12, side: -1 })).toMatchObject({ ok: false });
  });

  it("follows the original when it is dragged", () => {
    const s = drawRect(emptySketch(), spot(0, 0), spot(40, 20));
    const r = offset(s, src(s, "l1"), { distance: 5, side: -1 });
    if (!r.ok) throw new Error(r.error);
    const d = drag(r.sketch, "p2", 60, 30);
    expect(d.status).not.toBe("conflicting");
    const xs = d.sketch.points.map((p) => p.x);
    expect(Math.max(...xs) - pos(d.sketch, "p2")[0]).toBeCloseTo(5, 4);
  });

  it("previews what it makes, and reads the side from the pointer", () => {
    const s = rect();
    const source = src(s, "l1");
    expect(offsetAt(s, source, [20, 10])).toBeGreaterThan(0);
    expect(offsetAt(s, source, [20, -3])).toBeCloseTo(-3);
    const p = offsetPreview(s, source, -3);
    expect(Array.isArray(p) && p.length).toBe(4);
  });

  it("one line alone, without following the chain", () => {
    const s = rect();
    const source = src(s, "l1", false);
    expect(source.kind === "chain" && source.chain.segs.length).toBe(1);
    const r = offset(s, source, { distance: 2, side: -1 });
    if (!r.ok) throw new Error(r.error);
    checkOffset(s, r.sketch);
    expect(pos(solve(r.sketch).sketch, r.sketch.points.at(-1)!.id)[1]).toBeCloseTo(-2, 6);
  });
});
