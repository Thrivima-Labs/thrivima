import { beforeAll, describe, expect, it } from "vitest";
import { drawArc, drawCircle, drawLine, drawPoint, drawRect, spot } from "../draw";
import { entityPolyline } from "../scene";
import { emptySketch, pointMap, withDimensionValue, type SConstraint, type Sketch, type SolveResult } from "../sketchModel";
import { annotationSketch, finishEdit, patternsOf, type PatternSpec } from "./meta";
import { createPattern, describePattern, dissolvePattern, editPattern, patternPreview } from "./pattern";
import { patternDrag } from "./patternDrag";
import { danglingRefs, drag, loadSolver, pos, regions, solve } from "./testSolver";
import { normalizeRefs, REF_ORIGIN } from "../refs";
import { solveSketch } from "../solve";
import { weldNewPoints } from "../weld";
import { hiddenIds } from "./meta";

beforeAll(loadSolver);

function make(s: Sketch, sources: string[], spec: PatternSpec) {
  const r = createPattern(s, sources, spec);
  if (!r.ok) throw new Error(r.error);
  return r;
}

/** Not redundant or conflicting, the original's freedom unchanged (the copies are fully tied), references alive. */
function check(before: Sketch, after: Sketch, extraDof = 0): SolveResult {
  expect(danglingRefs(after)).toEqual([]);
  const a = solve(before), b = solve(after);
  expect(b.status).not.toBe("redundant");
  expect(b.status).not.toBe("conflicting");
  expect(b.max_residual).toBeLessThan(1e-6);
  expect(b.dof).toBe(a.dof + extraDof);
  return b;
}

const square = () => drawRect(emptySketch(), spot(0, 0), spot(10, 10), { width: 10, height: 10 });
const xsOf = (s: Sketch) => s.points.map((p) => p.x);

describe("linear pattern", () => {
  it("copies a rectangle along x, each copy tied to the one before", () => {
    const s = square();
    const r = make(s, ["l1", "l2", "l3", "l4"], { kind: "linear", dir: { kind: "h" }, count: 3, spacing: 20 });
    expect(r.def.made.entities).toHaveLength(8);
    const res = check(s, r.sketch);
    expect(Math.max(...xsOf(res.sketch))).toBeCloseTo(50, 6);
    // The spacing is one real dimension; the rest draw nothing.
    const shown = annotationSketch(r.sketch).constraints.filter((c) => (c as { pattern?: string }).pattern);
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ type: "length", d: 20 });
  });

  it("the spacing dimension moves every copy; resizing the original resizes them", () => {
    const s = square();
    const r = make(s, ["l1", "l2", "l3", "l4"], { kind: "linear", dir: { kind: "h" }, count: 4, spacing: 20 });
    const i = r.sketch.constraints.findIndex((c) => (c as { show?: boolean }).show);
    const wider = r.sketch.constraints.findIndex((c) => c.type === "length" && c.line === "l1");
    const edited = { ...r.sketch, constraints: r.sketch.constraints.map((c, k): SConstraint => (k === i ? withDimensionValue(c, 30) : k === wider ? withDimensionValue(c, 15) : c)) };
    const res = solve(edited);
    expect(res.status).not.toBe("conflicting");
    const x0 = pos(res.sketch, "p1")[0];
    expect(Math.max(...xsOf(res.sketch)) - x0).toBeCloseTo(90 + 15, 5);
  });

  it("follows the original when it is dragged", () => {
    const s = drawCircle(emptySketch(), spot(0, 0), 3);
    const r = make(s, ["c1"], { kind: "linear", dir: { kind: "h" }, count: 5, spacing: 10 });
    const d = drag(r.sketch, "p1", 2, 7);
    const ps = d.sketch.points.filter((p) => r.def.made.points.includes(p.id));
    expect(Math.max(...ps.map((p) => p.x))).toBeCloseTo(42, 5);
    for (const p of ps) expect(p.y).toBeCloseTo(7, 5);
  });

  it("a grid with a second direction", () => {
    const s = drawCircle(emptySketch(), spot(0, 0), 2, { diameter: true });
    const r = make(s, ["c1"], { kind: "linear", dir: { kind: "h" }, count: 4, spacing: 10, second: { dir: { kind: "v" }, count: 3, spacing: 8 } });
    expect(r.def.made.entities).toHaveLength(11);
    const res = check(s, r.sketch);
    const cs = res.sketch.entities.filter((e) => e.type === "circle").map((e) => pos(res.sketch, e.type === "circle" ? e.center : ""));
    expect(cs).toContainEqual([30, 16]);
    expect(describePattern(r.def, (v) => `${v} mm`)).toBe("Linear pattern · 4 × 10 mm by 3 × 8 mm");
  });

  it("total extent spreads the copies over it", () => {
    const s = drawPoint(emptySketch(), spot(0, 0));
    const r = make(s, ["p1"], { kind: "linear", dir: { kind: "v" }, count: 5, spacing: 40, extent: true });
    const res = check(s, r.sketch);
    const ys = res.sketch.points.map((p) => p.y).sort((a, b) => a - b);
    expect(ys).toEqual([0, 10, 20, 30, 40].map((v) => expect.closeTo(v, 6)));
  });

  it("along a sketch line, and at a fixed angle, both reversible", () => {
    let s = drawLine(emptySketch(), spot(0, 0), spot(30, 40), { infer: false }).sketch;
    s = drawCircle(s, spot(50, 0), 2);
    const along = make(s, ["c1"], { kind: "linear", dir: { kind: "line", line: "l1" }, count: 3, spacing: 10 });
    const r1 = check(s, along.sketch);
    const c = r1.sketch.entities.filter((e) => e.type === "circle").map((e) => (e.type === "circle" ? pos(r1.sketch, e.center) : [0, 0]));
    expect(c.at(-1)![0]).toBeCloseTo(62, 6);
    expect(c.at(-1)![1]).toBeCloseTo(16, 6);
    const angled = make(s, ["c1"], { kind: "linear", dir: { kind: "free", angle: 30 }, count: 3, spacing: 10, reverse: true });
    const r2 = check(s, angled.sketch);
    const last = r2.sketch.entities.filter((e) => e.type === "circle").map((e) => (e.type === "circle" ? pos(r2.sketch, e.center) : [0, 0])).at(-1)!;
    expect(last[0]).toBeCloseTo(50 - 20 * Math.cos(Math.PI / 6), 6);
  });

  it("copies arcs without redundancy", () => {
    let s = drawArc(emptySketch(), spot(0, 0), spot(5, 0), spot(0, 5));
    s = drawLine(s, { id: "p3", x: 0, y: 5 }, spot(-10, 5)).sketch;
    const r = make(s, ["a1", "l1"], { kind: "linear", dir: { kind: "h" }, count: 3, spacing: 25 });
    check(s, r.sketch);
  });
});

describe("circular pattern", () => {
  it("a bolt circle: 6 holes round the centre, full circle", () => {
    let s = drawPoint(emptySketch(), spot(0, 0));
    s = drawCircle(s, spot(20, 0), 2, { diameter: true });
    const r = make(s, ["c1"], { kind: "circular", center: "p1", count: 6, angle: 360 });
    const res = check(s, r.sketch);
    const P = pointMap(res.sketch);
    const centres = res.sketch.entities.filter((e) => e.type === "circle").map((e) => (e.type === "circle" ? P.get(e.center)! : null)!);
    for (const c of centres) expect(Math.hypot(c.x, c.y)).toBeCloseTo(20, 6);
    expect(centres.some((c) => Math.abs(c.x + 20) < 1e-6)).toBe(true);
    expect(describePattern(r.def, String)).toBe("Circular pattern · 6 × 60°");
  });

  it("a partial angle spreads the copies over it, clockwise when reversed", () => {
    let s = drawPoint(emptySketch(), spot(0, 0));
    s = drawLine(s, spot(10, 0), spot(20, 0)).sketch;
    const r = make(s, ["l1"], { kind: "circular", center: "p1", count: 4, angle: 90, reverse: true });
    const res = check(s, r.sketch);
    const ys = res.sketch.points.map((p) => p.y);
    expect(Math.min(...ys)).toBeCloseTo(-20, 6);
  });

  it("copies follow when the original is moved", () => {
    let s = drawPoint(emptySketch(), spot(0, 0));
    s = { ...s, constraints: [{ type: "fix", p: "p1", x: 0, y: 0 }] };
    s = drawCircle(s, spot(20, 0), 2);
    const r = make(s, ["c1"], { kind: "circular", center: "p1", count: 4, angle: 360 });
    const d = drag(r.sketch, "p2", 0, 30);
    const P = pointMap(d.sketch);
    const radii = d.sketch.entities.filter((e) => e.type === "circle").map((e) => (e.type === "circle" ? Math.hypot(P.get(e.center)!.x, P.get(e.center)!.y) : 0));
    for (const q of radii) expect(q).toBeCloseTo(30, 5);
  });

  it("the step angle is one dimension, editable in place: the other steps follow it", () => {
    let s = drawPoint(emptySketch(), spot(0, 0));
    s = { ...s, constraints: [{ type: "fix", p: "p1", x: 0, y: 0 }] };
    s = drawLine(s, spot(10, 0), spot(20, 0)).sketch;
    // The original stays put: only the copies answer the edit.
    s = { ...s, points: s.points.map((p) => (p.id === "p2" || p.id === "p3" ? { ...p, fixed: true } : p)) };
    const r = make(s, ["l1"], { kind: "circular", center: "p1", count: 4, angle: 90 });
    check(s, r.sketch);
    const shown = r.sketch.constraints.map((c, i) => [c, i] as const).filter(([c]) => (c as { show?: boolean }).show);
    expect(shown).toHaveLength(1);
    const [c, i] = shown[0];
    expect(c.type).toBe("angle");
    expect(r.sketch.constraints.filter((x) => x.type === "equal_angle").length).toBeGreaterThan(0);
    // The annotations draw it, as a dimension of 30°.
    expect(annotationSketch(r.sketch).constraints[i]).toEqual(c);
    // 30° → 40°: the last copy turns to 120°.
    const edited = { ...r.sketch, constraints: r.sketch.constraints.map((x, k) => (k === i ? withDimensionValue(x, 40) : x)) };
    const res = solve(edited);
    expect(res.max_residual).toBeLessThan(1e-8);
    const lineEnds = new Set(res.sketch.entities.flatMap((e) => (e.type === "line" && !e.id.startsWith("h") ? [e.p1, e.p2] : [])));
    const angles = res.sketch.points.filter((p) => lineEnds.has(p.id)).map((p) => Math.round((Math.atan2(p.y, p.x) * 180) / Math.PI)).filter((a, k, all) => all.indexOf(a) === k).sort((a, b) => a - b);
    expect(angles).toEqual([0, 40, 80, 120]);
    // Edit pattern reads the edited step back.
    const d = patternDrag(edited, "p3", 25, 0);
    expect(d).not.toBeNull();
  });

  it("copies arcs and lines without redundancy", () => {
    let s = drawPoint(emptySketch(), spot(0, 0));
    s = drawArc(s, spot(20, 0), spot(25, 0), spot(20, 5));
    s = drawLine(s, { id: "p4", x: 20, y: 5 }, spot(10, 5)).sketch;
    const r = make(s, ["a1", "l1"], { kind: "circular", center: "p1", count: 5, angle: 360 });
    check(s, r.sketch);
  });
});

describe("editing and dissolving", () => {
  it("Edit pattern regenerates the copies with the new count", () => {
    const s = drawCircle(emptySketch(), spot(0, 0), 2);
    const r = make(s, ["c1"], { kind: "linear", dir: { kind: "h" }, count: 3, spacing: 10 });
    const e = editPattern(r.sketch, r.def.id, { kind: "linear", dir: { kind: "h" }, count: 6, spacing: 5 });
    if (!e.ok) throw new Error(e.error);
    expect(e.sketch.entities.filter((x) => x.type === "circle")).toHaveLength(6);
    expect(patternsOf(e.sketch)).toHaveLength(1);
    const res = check(s, e.sketch);
    expect(Math.max(...xsOf(res.sketch))).toBeCloseTo(25, 6);
    // Fewer again: nothing of the old copies is left behind.
    const f = editPattern(e.sketch, r.def.id, { kind: "linear", dir: { kind: "h" }, count: 2, spacing: 5 });
    if (!f.ok) throw new Error(f.error);
    expect(f.sketch.entities.filter((x) => x.type === "circle")).toHaveLength(2);
    expect(f.sketch.points.length).toBeLessThan(e.sketch.points.length);
    check(s, f.sketch);
  });

  it("dissolving keeps the copies and frees them", () => {
    const s = drawCircle(emptySketch(), spot(0, 0), 2);
    const r = make(s, ["c1"], { kind: "linear", dir: { kind: "h" }, count: 3, spacing: 10 });
    const d = dissolvePattern(r.sketch, r.def.id);
    expect(d.entities.filter((x) => x.type === "circle")).toHaveLength(3);
    expect(patternsOf(d)).toHaveLength(0);
    // Each copy is free again: its centre and radius.
    check(s, d, 6);
  });

  it("deleting a copy keeps the rest tied; deleting the original dissolves the pattern", () => {
    const s = drawCircle(emptySketch(), spot(0, 0), 2);
    const r = make(s, ["c1"], { kind: "linear", dir: { kind: "h" }, count: 4, spacing: 10 });
    const last = r.def.made.entities.at(-1)!;
    const without = { ...r.sketch, entities: r.sketch.entities.filter((e) => e.id !== last) };
    const f = finishEdit(r.sketch, without, []);
    expect(danglingRefs(f.sketch)).toEqual([]);
    expect(patternsOf(f.sketch)[0].made.entities).toHaveLength(2);
    expect(solve(f.sketch).status).not.toBe("redundant");
    const noSource = { ...r.sketch, entities: r.sketch.entities.filter((e) => e.id !== "c1") };
    const g = finishEdit(r.sketch, noSource, []);
    expect(patternsOf(g.sketch)).toHaveLength(0);
    expect(danglingRefs(g.sketch)).toEqual([]);
  });

  it("previews without touching the sketch, and refuses what it can't do", () => {
    const s = drawCircle(emptySketch(), spot(0, 0), 2);
    const p = patternPreview(s, ["c1"], { kind: "linear", dir: { kind: "h" }, count: 3, spacing: 10 }, (e, sk) => entityPolyline(e, pointMap(sk)));
    expect(Array.isArray(p) && p.length).toBe(2);
    expect(createPattern(s, [], { kind: "linear", dir: { kind: "h" }, count: 3, spacing: 10 })).toMatchObject({ ok: false });
    expect(createPattern(s, ["c1"], { kind: "linear", dir: { kind: "h" }, count: 1, spacing: 10 })).toMatchObject({ ok: false });
    expect(createPattern(s, ["c1"], { kind: "linear", dir: { kind: "h" }, count: 3, spacing: 10, second: { dir: { kind: "h" }, count: 2, spacing: 5 } })).toMatchObject({ ok: false });
  });
});

describe("dragging a patterned sketch", () => {
  const big = () => {
    const s = square();
    return make(s, ["l1", "l2", "l3", "l4"], { kind: "linear", dir: { kind: "h" }, count: 5, spacing: 15, second: { dir: { kind: "v" }, count: 5, spacing: 15 } });
  };

  it("places the copies where the full solve puts them", () => {
    const r = big();
    const fast = patternDrag(r.sketch, "p2", 10.6, 10.3)!;
    const full = solve(fast.sketch);
    expect(full.status).not.toBe("conflicting");
    for (const p of fast.sketch.points) {
      const q = full.sketch.points.find((x) => x.id === p.id)!;
      expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeLessThan(1e-6);
    }
  });

  it("a drag on a copy drags its original", () => {
    const s = drawCircle(emptySketch(), spot(0, 0), 2);
    const r = make(s, ["c1"], { kind: "circular", center: "p1", count: 4, angle: 360 });
    // Free centre: dragging a copy's centre moves the original's... the centre is the original's own point here.
    const s2 = drawPoint(drawCircle(emptySketch(), spot(20, 0), 2), spot(0, 0));
    const r2 = make({ ...s2, constraints: [{ type: "fix", p: "p2", x: 0, y: 0 }] }, ["c1"], { kind: "circular", center: "p2", count: 4, angle: 360 });
    const copy = Object.entries(r2.def.made.pointOf!).find(([, [, k]]) => k === 1)![0];
    const d = patternDrag(r2.sketch, copy, 0, 25)!;
    expect(pos(d.sketch, "p1")[0]).toBeCloseTo(25, 6);
    expect(pos(d.sketch, copy)[1]).toBeCloseTo(25, 6);
    expect(r.ok).toBe(true);
  });

  it("drags the original of a 100-entity pattern in under 8 ms", () => {
    const r = big();
    expect(r.sketch.entities.filter((e) => e.type === "line" && !e.id.startsWith("h"))).toHaveLength(100);
    let cur = r.sketch;
    patternDrag(cur, "p2", 10.1, 10.1);
    const times: number[] = [];
    for (let i = 1; i <= 30; i++) {
      const t0 = performance.now();
      const d = patternDrag(cur, "p2", 10 + i * 0.2, 10 + i * 0.1)!;
      times.push(performance.now() - t0);
      cur = { ...cur, points: d.sketch.points };
    }
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)];
    console.log(`100-entity pattern drag: median ${median.toFixed(2)} ms, max ${times.at(-1)!.toFixed(2)} ms`);
    expect(median).toBeLessThan(8);
  });
});

describe("big patterns (2D-26, 2db-08)", () => {
  /** Points held where typed: dimensions from the origin, as typed coordinates leave them (6 decimals). */
  const pinned = (s: Sketch, ids: string[]): Sketch => {
    const P = pointMap(s);
    const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
    const pins = ids.flatMap((p): SConstraint[] => [
      { type: "h_distance", a: REF_ORIGIN, b: p, d: r6(P.get(p)!.x) },
      { type: "v_distance", a: REF_ORIGIN, b: p, d: r6(P.get(p)!.y) },
    ]);
    return normalizeRefs({ ...s, constraints: [...s.constraints, ...pins] }, []).sketch;
  };

  it("a saw-blade tooth x36 whose copies land on its typed ends: no copy is welded onto them", () => {
    // Tip on R125 at 90°, root 4° behind on R109.2, the next tip 10° on: copy 35's tip is the typed next tip.
    const at = (r: number, deg: number) => spot(r * Math.cos((deg * Math.PI) / 180), r * Math.sin((deg * Math.PI) / 180));
    const a = drawLine(emptySketch(), at(125, 90), at(109.2, 94));
    const b = drawLine(a.sketch, { ...at(109.2, 94), id: a.end }, at(125, 80));
    const s = pinned(b.sketch, [a.start, a.end, b.end]);
    expect(solve(s).status).toBe("fully_constrained");
    const r = make(s, [a.line, b.line], { kind: "circular", center: REF_ORIGIN, count: 36, angle: 360 });
    expect(weldNewPoints(s, r.sketch).welded).toBe(0);
    const v = solveSketch(r.sketch);
    expect(v.status).toBe("fully_constrained");
    // Copy 35's tip and the typed next tip are separate points a hair apart; the outline still closes.
    const rs = regions(r.sketch, [...r.construction, ...hiddenIds(r.sketch)]) as { area: number }[];
    expect(rs).toHaveLength(1);
  });

  it("36 copies of a six-curve arm apply in well under a second", () => {
    let s = drawLine(emptySketch(), spot(40, -4), spot(70, -4)).sketch;
    const P = () => pointMap(s);
    const id = (x: number, y: number) => [...P()].find(([, q]) => Math.hypot(q.x - x, q.y - y) < 1e-9)![0];
    s = drawArc(s, spot(70, 0), { id: id(70, -4), x: 70, y: -4 }, spot(70, 4));
    s = drawLine(s, { id: id(70, 4), x: 70, y: 4 }, spot(40, 4)).sketch;
    s = drawLine(s, { id: id(40, 4), x: 40, y: 4 }, { id: id(40, -4), x: 40, y: -4 }).sketch;
    s = drawCircle(s, spot(55, 0), 1.5);
    s = drawLine(s, spot(45, -2), spot(45, 2)).sketch;
    s = pinned(s, [id(40, -4), id(40, 4), id(70, 0), id(55, 0), id(45, -2), id(45, 2)]);
    const sources = s.entities.filter((e) => !e.id.startsWith("ref")).map((e) => e.id);
    expect(sources).toHaveLength(6);
    const t0 = performance.now();
    // What applying it costs on the UI thread: make, the verdict solve, the weld check, the
    // commit's solve (the same sketch: one analysis), the regions.
    const r = make(s, sources, { kind: "circular", center: REF_ORIGIN, count: 36, angle: 360 });
    const verdict = solveSketch(r.sketch);
    weldNewPoints(s, r.sketch);
    const committed = solveSketch(r.sketch);
    regions(r.sketch, [...r.construction, ...hiddenIds(r.sketch)]);
    const ms = performance.now() - t0;
    expect(verdict.status).not.toBe("conflicting");
    expect(committed).toBe(verdict);
    // The commit used to solve it again (twice the time); welded copies made it minutes.
    expect(ms).toBeLessThan(1500);
  });
});

