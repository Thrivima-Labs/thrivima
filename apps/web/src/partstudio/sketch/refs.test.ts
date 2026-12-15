/**
 * The origin and axes as reference geometry, intersection snaps, and the
 * restated tangency, checked with the real solver.
 */
import { initSync } from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { local } from "../../kernel/local";
import { constraintOptions, selectionOf } from "./constraints";
import { crossings, curvesOf } from "./curves";
import { inferDimension, measuredValue } from "./dimensions";
import { drawLine, spot } from "./draw";
import { hitTest } from "./hitTest";
import { infer } from "./inference";
import { hasRefs, normalizeRefs, REF_ORIGIN, REF_X, REF_Y, withoutRefs, withRefs } from "./refs";
import { buildScene } from "./scene";
import { type Sketch, type SolveResult } from "./sketchModel";
import { crossingSnaps } from "./snaps";
import { restateTangents, solveSketch } from "./solve";

const NODE_FS: string = "node:fs";
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array };
  initSync({ module: fs.readFileSync(new URL("../../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
});

const FRAME = { origin: [0, 0, 0] as [number, number, number], x: [1, 0, 0] as [number, number, number], y: [0, 1, 0] as [number, number, number], n: [0, 0, 1] as [number, number, number] };
const NO = { status: "under_constrained" as const, dof: 0, constrained_points: [], unsatisfied: [] };

/** A free point at (30, 20). */
const onePoint = (): Sketch => ({ points: [{ id: "p1", x: 30, y: 20 }], entities: [], constraints: [] });

describe("reference geometry", () => {
  it("comes and goes with the constraints that refer to it", () => {
    const s = onePoint();
    expect(normalizeRefs(s, []).sketch).toBe(s);
    const r = normalizeRefs({ ...s, constraints: [{ type: "v_distance", a: REF_ORIGIN, b: "p1", d: 20 }] }, ["l9"]);
    expect(hasRefs(r.sketch)).toBe(true);
    expect(r.construction).toEqual(["l9", REF_X, REF_Y]);
    // The last reference goes: so does the geometry.
    const gone = normalizeRefs({ ...r.sketch, constraints: [] }, r.construction);
    expect(gone.sketch).toEqual(s);
    expect(gone.construction).toEqual(["l9"]);
  });

  it("adds no freedom and makes no region", () => {
    const s = normalizeRefs({ ...onePoint(), constraints: [{ type: "v_distance", a: REF_ORIGIN, b: "p1", d: 20 }, { type: "h_distance", a: REF_ORIGIN, b: "p1", d: 30 }] }, []);
    const r = solveSketch(s.sketch);
    expect(r.status).toBe("fully_constrained");
    expect(r.dof).toBe(0);
    expect(local.sketchRegions<unknown[]>(s.sketch, s.construction)).toEqual([]);
  });

  it("is dimensioned to like a point and lines (smart dimension)", () => {
    const s = onePoint();
    const toX = inferDimension(s, [{ kind: "point", id: "p1" }, { kind: "entity", id: REF_X }], [40, 10]);
    expect(toX).toEqual({ c: { type: "v_distance", a: REF_ORIGIN, b: "p1", d: 0 } });
    const toY = inferDimension(s, [{ kind: "entity", id: REF_Y }, { kind: "point", id: "p1" }], [10, 40]);
    expect(toY).toEqual({ c: { type: "h_distance", a: REF_ORIGIN, b: "p1", d: 0 } });
    const toO = inferDimension(s, [{ kind: "point", id: "p1" }, { kind: "point", id: REF_ORIGIN }], [50, 50]);
    expect(toO && "c" in toO && toO.c.type).toBe("distance");
    if (toO && "c" in toO) expect(measuredValue(s, toO.c)).toBeCloseTo(Math.hypot(30, 20), 9);
  });

  it("gives a slanted line its angle to the X axis", () => {
    const l = drawLine({ points: [], entities: [], constraints: [] }, spot(0, 0), spot(30, 30), { infer: false });
    const r = inferDimension(l.sketch, [{ kind: "entity", id: REF_X }, { kind: "entity", id: l.line }], [20, 5]);
    expect(r && "c" in r && r.c.type).toBe("angle");
    if (r && "c" in r) expect(measuredValue(l.sketch, r.c)).toBeCloseTo(45, 9);
  });

  it("takes coincident and on-curve, never fix", () => {
    const s = onePoint();
    const opts = constraintOptions(s, selectionOf(s, ["p1", REF_X]));
    expect(opts.find((o) => o.kind === "on-curve")?.ok).toBe(true);
    expect(opts.find((o) => o.kind === "on-curve")?.make()).toEqual([{ type: "point_on_line", p: "p1", line: REF_X }]);
    const o2 = constraintOptions(s, selectionOf(s, ["p1", REF_ORIGIN]));
    expect(o2.find((o) => o.kind === "coincident")?.ok).toBe(true);
    expect(constraintOptions(s, selectionOf(s, [REF_ORIGIN])).find((o) => o.kind === "fix")?.ok).toBe(false);
  });

  it("is picked after the sketch's own geometry, and never drawn as sketch geometry", () => {
    const s = withRefs(drawLine({ points: [], entities: [], constraints: [] }, spot(0, 0), spot(0, 50)).sketch);
    const built = buildScene({ frame: FRAME, sketch: s, construction: new Set(), regions: [], analysis: NO, selected: new Set(), hover: null });
    expect([...built.polylines.keys()]).toEqual(["l1"]);
    expect(built.scene.points.map((p) => p.id)).toEqual(["p1", "p2"]);
    // On the Y axis the user's line wins; elsewhere on the axis, the axis.
    expect(hitTest(built, [0.1, 20], { worldPerPixel: 0.1 })).toEqual({ kind: "entity", id: "l1" });
    expect(hitTest(built, [0.1, -20], { worldPerPixel: 0.1 })).toEqual({ kind: "entity", id: REF_Y });
    expect(hitTest(built, [40, 0.2], { worldPerPixel: 0.1 })).toEqual({ kind: "entity", id: REF_X });
    expect(hitTest(built, [40, 0.2], { worldPerPixel: 0.1, refs: false })).toBeNull();
  });

  it("never snaps by the points that carry it", () => {
    const s = withRefs(onePoint());
    // (1, 0) carries the X axis's direction: no endpoint snap there.
    const i = infer(s, [1.05, 0.3], { snapRadius: 0.5 });
    expect(i.snap?.id).toBeUndefined();
    expect(withoutRefs(s)).toEqual(onePoint());
  });
});

describe("intersection snaps", () => {
  /** Two lines crossing at (10, 10) (neither's midpoint), and a circle of radius 5 about (40, 0) the X axis crosses. */
  const sk = (): Sketch => ({
    points: [
      { id: "a", x: 0, y: 0 },
      { id: "b", x: 30, y: 30 },
      { id: "c", x: 0, y: 20 },
      { id: "d", x: 30, y: -10 },
      { id: "o", x: 40, y: 0 },
    ],
    entities: [
      { type: "line", id: "l1", p1: "a", p2: "b" },
      { type: "line", id: "l2", p1: "c", p2: "d" },
      { type: "circle", id: "c1", center: "o", r: 5 },
    ],
    constraints: [],
  });

  it("finds crossings between curves and with the axes, not at the curves' own ends", () => {
    const snaps = crossingSnaps(sk());
    const near = (x: number, y: number) => snaps.find((q) => Math.hypot(q.at[0] - x, q.at[1] - y) < 1e-9);
    expect(near(10, 10)).toMatchObject({ on: "l1", on2: "l2" });
    expect(near(35, 0)).toMatchObject({ on: "c1", on2: REF_X });
    expect(near(45, 0)).toMatchObject({ on: "c1", on2: REF_X });
    // l1 starts at the origin: that is the origin snap, not a crossing.
    expect(near(0, 0)).toBeUndefined();
  });

  it("snaps the pointer to a crossing, and the point drawn there lies on both curves", () => {
    const s = sk();
    const i = infer(s, [10.3, 9.8], { snapRadius: 1 });
    expect(i.snap?.kind).toBe("intersection");
    expect(i.at[0]).toBeCloseTo(10, 9);
    const l = drawLine(s, { id: null, x: i.at[0], y: i.at[1], snap: i.snap! }, spot(10, 40));
    expect(l.sketch.constraints).toEqual(expect.arrayContaining([
      { type: "point_on_line", p: l.start, line: "l1" },
      { type: "point_on_line", p: l.start, line: "l2" },
    ]));
  });

  it("puts a point snapped on an axis onto the axis", () => {
    const i = infer(onePoint(), [25, 0.2], { snapRadius: 0.5, from: [100, 100] });
    expect(i.snap).toMatchObject({ kind: "axis", on: REF_X });
    const l = drawLine(onePoint(), { id: null, x: i.at[0], y: i.at[1], snap: i.snap! }, spot(25, 30));
    expect(l.sketch.constraints).toContainEqual({ type: "point_on_line", p: l.start, line: REF_X });
    const n = normalizeRefs(l.sketch, []);
    expect(solveSketch(n.sketch).status).not.toBe("conflicting");
  });

  it("crosses a line and an arc only within the arc", () => {
    const s: Sketch = {
      points: [{ id: "c", x: 0, y: 0 }, { id: "s", x: 10, y: 0 }, { id: "e", x: -10, y: 0 }, { id: "p", x: -20, y: 5 }, { id: "q", x: 20, y: 5 }, { id: "u", x: -20, y: -5 }, { id: "v", x: 20, y: -5 }],
      entities: [{ type: "arc", id: "a1", center: "c", start: "s", end: "e" }, { type: "line", id: "l1", p1: "p", p2: "q" }, { type: "line", id: "l2", p1: "u", p2: "v" }],
      constraints: [],
    };
    const [arc, above, below] = curvesOf(s);
    expect(crossings(arc, above)).toHaveLength(2);
    expect(crossings(arc, below)).toHaveLength(0);
  });
});

describe("tangency at a shared end point", () => {
  /** A line ending where an arc ends, tangent to it. */
  const tangentShared = (): Sketch => ({
    points: [{ id: "p1", x: -20, y: 10 }, { id: "p2", x: 0, y: 10 }, { id: "c", x: 0, y: 0 }, { id: "p3", x: 10, y: 0 }],
    entities: [{ type: "line", id: "l1", p1: "p1", p2: "p2" }, { type: "arc", id: "a1", center: "c", start: "p3", end: "p2" }],
    constraints: [{ type: "tangent", a: "l1", b: "a1" }],
  });

  it("reads as redundant to the bare solver (why the restatement exists)", () => {
    const r = local.sketchSolve<SolveResult>(tangentShared());
    expect(r.status).toBe("redundant");
    expect(r.dof).toBe(7);
  });

  it("removes exactly one degree of freedom and is not redundant", () => {
    const r = solveSketch(tangentShared());
    expect(r.status).toBe("under_constrained");
    expect(r.dof).toBe(6);
    // What is returned is the user's sketch: no helper lines, the tangent kept.
    expect(r.sketch.entities.map((e) => e.id)).toEqual(["l1", "a1"]);
    expect(r.sketch.constraints).toEqual(tangentShared().constraints);
  });

  it("holds through a coincidence and between two arcs", () => {
    const viaCoincident: Sketch = {
      points: [...tangentShared().points, { id: "p4", x: 0, y: 10 }],
      entities: [{ type: "line", id: "l1", p1: "p1", p2: "p4" }, { type: "arc", id: "a1", center: "c", start: "p3", end: "p2" }],
      constraints: [{ type: "coincident", a: "p4", b: "p2" }, { type: "tangent", a: "l1", b: "a1" }],
    };
    expect(restateTangents(viaCoincident).constraints[1].type).toBe("perpendicular");
    expect(solveSketch(viaCoincident).status).toBe("under_constrained");
    // Two arcs meeting at (10, 0), centres either side.
    const arcs: Sketch = {
      points: [{ id: "c1", x: 0, y: 0 }, { id: "s1", x: 0, y: 10 }, { id: "m", x: 10, y: 0 }, { id: "c2", x: 20, y: 0 }, { id: "e2", x: 20, y: -10 }],
      entities: [{ type: "arc", id: "a1", center: "c1", start: "m", end: "s1" }, { type: "arc", id: "a2", center: "c2", start: "e2", end: "m" }],
      constraints: [{ type: "tangent", a: "a1", b: "a2" }],
    };
    const bare = local.sketchSolve<SolveResult>(arcs);
    const r = solveSketch(arcs);
    expect(r.status).toBe("under_constrained");
    expect(r.dof).toBeLessThan(bare.status === "redundant" ? bare.dof + 0.5 : Infinity);
  });

  it("leaves a tangency away from shared points as it is", () => {
    const s: Sketch = {
      points: [{ id: "p1", x: -20, y: 10 }, { id: "p2", x: 20, y: 10 }, { id: "c", x: 0, y: 0 }],
      entities: [{ type: "line", id: "l1", p1: "p1", p2: "p2" }, { type: "circle", id: "k", center: "c", r: 10 }],
      constraints: [{ type: "tangent", a: "l1", b: "k" }],
    };
    expect(restateTangents(s)).toBe(s);
  });
});
