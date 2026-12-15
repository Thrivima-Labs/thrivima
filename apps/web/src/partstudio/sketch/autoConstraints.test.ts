import { initSync } from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { clickGlyphs, dragSnap, pruneInferred } from "./autoConstraints";
import { drawCircle, drawLine, drawPoint, drawRect, spot, type Click } from "./draw";
import { curveSnap, infer, preferCurve, snapLabel } from "./inference";
import { inferCircleRim, inferLine } from "./lineInference";
import type { Sketch } from "./sketchModel";
import { solveSketch } from "./solve";

const NODE_FS: string = "node:fs";
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array };
  initSync({ module: fs.readFileSync(new URL("../../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
});

/** A slanted line l1 from (0,0) to (40,30) (length 50), a circle k of radius 10 about (60,-40). */
const sk = (): Sketch => ({
  points: [
    { id: "a", x: 0, y: 0 },
    { id: "b", x: 40, y: 30 },
    { id: "c", x: 60, y: -40 },
  ],
  entities: [
    { type: "line", id: "l1", p1: "a", p2: "b" },
    { type: "circle", id: "k", center: "c", r: 10 },
  ],
  constraints: [],
});

const R = 1;
const lineAt = (s: Sketch, from: Click, pt: [number, number], o = {}) => inferLine(s, from, pt, infer(s, pt, { from: [from.x, from.y], snapRadius: R }), R, o);
const toClick = (i: { at: [number, number]; snap: Click["snap"] | null }): Click => ({ id: null, x: i.at[0], y: i.at[1], snap: i.snap ?? undefined });

describe("inference: relations a line is drawn into", () => {
  it("parallel to a line it does not touch", () => {
    const s = sk();
    const from = spot(100, 0);
    // Along (0.8, 0.6) from (100, 0): 20 out is (116, 12); nudged 0.3 off it.
    const i = lineAt(s, from, [116.2, 12.25])!;
    expect(i.snap).toMatchObject({ kind: "parallel", relation: { kind: "parallel", to: "l1" } });
    const l = drawLine(s, from, toClick(i));
    expect(l.sketch.constraints).toContainEqual({ type: "parallel", a: l.line, b: "l1" });
    expect(solveSketch(l.sketch).status).not.toBe("conflicting");
  });

  it("perpendicular to a line it does not touch", () => {
    const s = sk();
    const from = spot(100, 0);
    // Square to l1: along (-0.6, 0.8); 20 out is (88, 16).
    const i = lineAt(s, from, [88.2, 16.2])!;
    expect(i.snap).toMatchObject({ kind: "perpendicular", relation: { kind: "perpendicular", to: "l1" } });
  });

  it("as long as another line: the end moves onto that length and an equal is added", () => {
    const s = sk();
    const from = spot(100, 100);
    // Straight up, 49.6 long: l1 is 50.
    const i = lineAt(s, from, [100, 149.6], { parallel: false })!;
    expect(i.snap?.equal).toBe("l1");
    expect(Math.hypot(i.at[0] - 100, i.at[1] - 100)).toBeCloseTo(50, 9);
    const l = drawLine(s, from, toClick(i));
    expect(l.sketch.constraints).toContainEqual({ type: "equal", a: l.line, b: "l1" });
    // Upright too, from the level/upright inference.
    expect(l.sketch.constraints).toContainEqual({ type: "vertical", line: l.line });
  });

  it("the settings turn tangent, parallel and equal off", () => {
    const s = sk();
    // From (60, -20), 20 from the circle's centre, the tangent touches it at (60 - 10 cos 30°, -35) = (51.34, -35).
    const from = spot(60, -20);
    expect(lineAt(s, from, [51.3, -35.2])?.snap?.kind).toBe("tangent");
    expect(lineAt(s, from, [51.3, -35.2], { tangent: false })?.snap?.kind).not.toBe("tangent");
    expect(lineAt(s, spot(100, 0), [116.2, 12.25], { parallel: false })?.snap?.kind).not.toBe("parallel");
    expect(lineAt(s, spot(100, 100), [100, 149.6], { equal: false, parallel: false })?.snap?.equal).toBeUndefined();
  });

  it("a circle the size of another gets an equal constraint", () => {
    const s = sk();
    const center = spot(-50, -50);
    const i = inferCircleRim(s, center, [-40.3, -50], null, R)!;
    expect(i.snap).toMatchObject({ kind: "equal", equal: "k" });
    expect(Math.hypot(i.at[0] + 50, i.at[1] + 50)).toBeCloseTo(10, 9);
    const out = drawCircle(s, center, 10, { equal: i.snap?.equal });
    expect(out.constraints.some((c) => c.type === "equal" && c.b === "k")).toBe(true);
  });
});

describe("inference: point on object", () => {
  it("the curve under the pointer wins over an alignment guide, and the click goes on it", () => {
    const s = sk();
    // On l1 at (8, 6) (its midpoint is far off at (20, 15)), with the line drawn from (-30, 6): its horizontal guide holds the pointer too.
    const guide = infer(s, [8, 6.2], { from: [-30, 6], snapRadius: R });
    expect(guide.snap?.kind).toBe("horizontal");
    const curve = curveSnap(s, [8, 6.2], R);
    expect(curve).toMatchObject({ kind: "on", on: "l1" });
    const i = preferCurve(guide, curve, [8, 6.2])!;
    expect(i.snap).toMatchObject({ kind: "on", on: "l1" });
    const out = drawPoint(s, toClick(i));
    expect(out.constraints).toContainEqual({ type: "point_on_line", p: expect.any(String), line: "l1" });
  });

  it("a point snap still wins over the curve", () => {
    const s = sk();
    const end = infer(s, [40.2, 30.1], { snapRadius: R });
    expect(end.snap?.kind).toBe("end");
    expect(preferCurve(end, curveSnap(s, [40.2, 30.1], R), [40.2, 30.1])?.snap?.kind).toBe("end");
  });

  it("an ellipse takes the general on-curve constraint, not a circle's", () => {
    const s: Sketch = {
      points: [
        { id: "o", x: 0, y: 0 },
        { id: "m", x: 20, y: 0 },
      ],
      entities: [{ type: "ellipse", id: "e", center: "o", major: "m", ratio: 0.5 }],
      constraints: [],
    };
    const out = drawPoint(s, { id: null, x: 20, y: 0, on: "e" });
    expect(out.constraints).toEqual([{ type: "point_on_curve", p: expect.any(String), curve: "e" }]);
  });
});

describe("pruneInferred: nothing inferred over-defines the sketch", () => {
  it("drops a horizontal that repeats what the sketch already says", () => {
    const rect = drawRect({ points: [], entities: [], constraints: [] }, spot(0, 0), spot(40, 20));
    // drawRect makes its clicked corners first, then (x1, y0) and (x0, y1): a and b are the bottom edge's ends.
    const [a, , b] = rect.points;
    // A second line along the rectangle's bottom edge: level by inference, already level by the rectangle.
    const l = drawLine(rect, { id: a.id, x: a.x, y: a.y }, { id: b.id, x: b.x, y: b.y });
    expect(l.sketch.constraints).toContainEqual({ type: "horizontal", line: l.line });
    expect(solveSketch(l.sketch).status).toBe("redundant");
    const out = pruneInferred(rect, l.sketch, solveSketch);
    expect(out.constraints).not.toContainEqual({ type: "horizontal", line: l.line });
    expect(solveSketch(out).status).not.toBe("redundant");
    // The line itself stays.
    expect(out.entities.some((e) => e.id === l.line)).toBe(true);
  });

  it("keeps inferred constraints that say something new", () => {
    const s = sk();
    const l = drawLine(s, spot(100, 0), spot(140, 0.5));
    expect(pruneInferred(s, l.sketch, solveSketch)).toBe(l.sketch);
  });
});

describe("inference never moves a typed point (p3-3d1, 3D-02)", () => {
  const typedAt = (x: number, y: number): Click => ({ ...spot(x, y), typed: true });
  it("typed start, free click 1.8° off level: the click moves onto the level, not the typed point", () => {
    const s = sk();
    const l = drawLine(s, typedAt(-2.292, 3.155), spot(10, 3.155 + 12.292 * Math.tan((1.8 * Math.PI) / 180)));
    expect(l.sketch.constraints).toContainEqual({ type: "horizontal", line: l.line });
    const P = new Map(l.sketch.points.map((p) => [p.id, p]));
    expect(P.get(l.start)).toMatchObject({ x: -2.292, y: 3.155 });
    expect(P.get(l.end)!.y).toBe(3.155);
  });
  it("typed start, click on an existing point 1.8° off level: no Horizontal to drag either one", () => {
    const s = sk();
    const l = drawLine(s, typedAt(-2.292, 3.155), { id: "b", x: 40, y: 30 });
    const b2 = drawLine(s, typedAt(0, 30 - 40 * Math.tan((1.8 * Math.PI) / 180)), { id: "b", x: 40, y: 30 });
    expect(l.sketch.constraints.some((c) => c.type === "horizontal" || c.type === "vertical")).toBe(false);
    expect(b2.sketch.constraints.some((c) => c.type === "horizontal")).toBe(false);
  });
  it("a click from a clicked start still gets Horizontal within 3°", () => {
    const s = sk();
    const l = drawLine(s, spot(100, 0), spot(140, 1));
    expect(l.sketch.constraints).toContainEqual({ type: "horizontal", line: l.line });
  });
});

describe("the pointer's badge is what the click adds", () => {
  it("lists a line's inferred relations and a join to a point", () => {
    const s = sk();
    expect(clickGlyphs("line", s, [spot(100, 0)], spot(140, 0.5), { autoHV: true })).toEqual(["horizontal"]);
    expect(clickGlyphs("line", s, [spot(100, 0)], spot(140, 0.5), { autoHV: false })).toEqual([]);
    expect(clickGlyphs("line", s, [spot(100, 0)], { id: "b", x: 40, y: 30 }, { autoHV: true })).toContain("coincident");
  });

  it("promises nothing a circle's rim or a rectangle's corner won't add", () => {
    const s = sk();
    // Level with the centre: the old badge said Horizontal; a circle adds nothing for it.
    expect(clickGlyphs("circle", s, [spot(0, -60)], { id: null, x: 20, y: -60, snap: { kind: "horizontal" } }, { autoHV: true })).toEqual([]);
    expect(clickGlyphs("circle", s, [spot(-50, -50)], { id: null, x: -40, y: -50, snap: { kind: "equal", equal: "k" } }, { autoHV: true })).toEqual(["equal"]);
    expect(clickGlyphs("rect", s, [spot(100, 100)], spot(140, 120), { autoHV: true })).toEqual([]);
  });
});

describe("dragSnap: a dragged point joins what it is dropped on", () => {
  const two = (): Sketch => ({
    points: [
      { id: "a", x: 0, y: 0 },
      { id: "b", x: 40, y: 0 },
      { id: "c", x: 60, y: 10 },
      { id: "d", x: 60, y: 50 },
    ],
    entities: [
      { type: "line", id: "l1", p1: "a", p2: "b" },
      { type: "line", id: "l2", p1: "c", p2: "d" },
    ],
    constraints: [],
  });

  it("onto another line's end: coincident", () => {
    const r = dragSnap(two(), "b", [59.7, 10.2], R)!;
    expect(r.inf.at).toEqual([60, 10]);
    expect(r.constraints).toEqual([{ type: "coincident", a: "b", b: "c" }]);
  });

  it("onto a line: point on line", () => {
    // Away from l2's midpoint (60, 30), which would snap as a midpoint.
    const r = dragSnap(two(), "b", [60.3, 40], R)!;
    expect(r.constraints).toEqual([{ type: "point_on_line", p: "b", line: "l2" }]);
  });

  it("never onto its own line or its other end", () => {
    expect(dragSnap(two(), "b", [0.2, 0.1], R)?.constraints ?? []).not.toContainEqual({ type: "coincident", a: "b", b: "a" });
  });

  it("not again when it already holds", () => {
    const s = { ...two(), constraints: [{ type: "coincident" as const, a: "c", b: "b" }] };
    expect(dragSnap(s, "b", [59.7, 10.2], R)?.constraints).toEqual([]);
  });
});

describe("inference: circles (centre, and a guide meeting the rim)", () => {
  /** A circle k of radius 10 about (0, 0)... moved off the origin, so the origin's own snaps stay out of the way: about (50, 50). */
  const ring = (): Sketch => ({
    points: [{ id: "c", x: 50, y: 50 }],
    entities: [{ type: "circle", id: "k", center: "c", r: 10 }],
    constraints: [],
  });

  it("a circle's centre snaps as Centre, and a line from it joins the centre point", () => {
    const s = ring();
    const i = infer(s, [50.3, 49.8], { snapRadius: R });
    expect(i.snap).toMatchObject({ kind: "center", id: "c" });
    expect(snapLabel(i.snap)).toBe("Centre");
    const out = drawLine(s, { ...toClick(i), id: i.snap?.id ?? null }, spot(70, 50));
    expect(out.start).toBe("c");
  });

  it("a line held level from a point on the circle ends where the level meets the circle, level and on it", () => {
    const s = ring();
    // Start on the rim at 30 degrees; the far end of the level chord is at 150 degrees.
    const a: [number, number] = [50 + 10 * Math.cos(Math.PI / 6), 55];
    const from: Click = { id: null, x: a[0], y: a[1], on: "k", snap: { kind: "on", on: "k" } };
    const far: [number, number] = [50 - 10 * Math.cos(Math.PI / 6), 55];
    // The pointer just off the rim, a little below the level (and close enough to the left quadrant's upright to line up with it too).
    const pt: [number, number] = [far[0] - 0.4, 54.6];
    const base = infer(s, pt, { from: [from.x, from.y], snapRadius: R });
    const line = inferLine(s, from, pt, base, R);
    const i = preferCurve(line, curveSnap(s, pt, R), pt, { sketch: s, radius: R, from: [from.x, from.y] })!;
    expect(i.snap).toMatchObject({ kind: "horizontal", on: "k" });
    expect(snapLabel(i.snap)).toBe("Horizontal · On curve");
    expect(i.at[0]).toBeCloseTo(far[0], 9);
    expect(i.at[1]).toBeCloseTo(55, 9);
    const out = drawLine(s, from, toClick(i));
    expect(out.sketch.constraints).toContainEqual({ type: "horizontal", line: out.line });
    expect(out.sketch.constraints.filter((c) => c.type === "point_on_circle" && c.circle === "k")).toHaveLength(2);
    const solved = solveSketch(out.sketch);
    expect(solved?.status).not.toBe("conflicting");
    expect(solved?.status).not.toBe("redundant");
  });

  it("without the sketch the curve's nearest point still wins (the old behaviour for callers that don't pass it)", () => {
    const s = ring();
    const from: Click = { id: null, x: 58.66, y: 55, on: "k" };
    const pt: [number, number] = [41, 54.6];
    const base = infer(s, pt, { from: [from.x, from.y], snapRadius: R });
    const i = preferCurve(base, curveSnap(s, pt, R), pt)!;
    expect(i.snap?.kind).toBe("on");
  });
});
