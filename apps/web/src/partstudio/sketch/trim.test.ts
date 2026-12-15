/**
 * Trim on lines, arcs and circles, checked with the real solver: the result
 * names only what exists, keeps the constraints that still hold, and never
 * adds degrees of freedom (plan 4.7 acceptance 8).
 */
import { initSync } from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { normalizeRefs } from "./refs";
import { constraintRefs, entityPoints, pointMap, type Sketch } from "./sketchModel";
import { solveSketch } from "./solve";
import { strokePieces, trimAlong, trimAt, trimPiece } from "./trim";
import { pruneInferred } from "./autoConstraints";

const NODE_FS: string = "node:fs";
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array };
  initSync({ module: fs.readFileSync(new URL("../../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
});

function dangling(s: Sketch): string[] {
  const alive = new Set([...s.points.map((p) => p.id), ...s.entities.map((e) => e.id)]);
  return [...s.entities.flatMap(entityPoints), ...s.constraints.flatMap(constraintRefs)].filter((r) => !alive.has(r));
}

const dof = (s: Sketch) => solveSketch(normalizeRefs(s, []).sketch).dof;

/** A horizontal line from (0,0) to (100,0), crossed by vertical lines at x = 30 and x = 70. */
function crossed(): Sketch {
  return {
    points: [
      { id: "p1", x: 0, y: 0 },
      { id: "p2", x: 100, y: 0 },
      { id: "p3", x: 30, y: -20 },
      { id: "p4", x: 30, y: 20 },
      { id: "p5", x: 70, y: -20 },
      { id: "p6", x: 70, y: 20 },
    ],
    entities: [
      { type: "line", id: "l1", p1: "p1", p2: "p2" },
      { type: "line", id: "l2", p1: "p3", p2: "p4" },
      { type: "line", id: "l3", p1: "p5", p2: "p6" },
    ],
    constraints: [
      { type: "horizontal", line: "l1" },
      { type: "vertical", line: "l2" },
      { type: "vertical", line: "l3" },
      { type: "length", line: "l1", d: 100 },
    ],
  };
}

describe("trimPiece", () => {
  it("finds the piece between the crossings around the pointer", () => {
    const p = trimPiece(crossed(), "l1", [50, 1])!;
    expect(p.whole).toBe(false);
    expect(p.polyline[0][0]).toBeCloseTo(30, 9);
    expect(p.polyline.at(-1)![0]).toBeCloseTo(70, 9);
  });

  it("2d-d-09: a circle centred on the line is no cut: the whole notch piece goes", () => {
    const s: Sketch = {
      points: [{ id: "p1", x: 0, y: 0 }, { id: "p2", x: 40, y: 0 }, { id: "c", x: 20, y: 0 }],
      entities: [{ type: "line", id: "l1", p1: "p1", p2: "p2" }, { type: "circle", id: "k", center: "c", r: 5 }],
      constraints: [],
    };
    const p = trimPiece(s, "l1", [17, 0])!;
    expect(p.polyline[0][0]).toBeCloseTo(15, 9);
    expect(p.polyline.at(-1)![0]).toBeCloseTo(25, 9);
    // A point drawn on the line is still a boundary.
    const withPoint: Sketch = { ...s, points: [...s.points, { id: "q", x: 20, y: 0 }] };
    expect(trimPiece(withPoint, "l1", [17, 0])!.polyline.at(-1)![0]).toBeCloseTo(20, 9);
  });

  it("takes an end piece from the crossing to the end", () => {
    const p = trimPiece(crossed(), "l1", [10, 0])!;
    expect(p.polyline[0][0]).toBeCloseTo(0, 9);
    expect(p.polyline.at(-1)![0]).toBeCloseTo(30, 9);
  });

  it("refuses the origin's axes", () => {
    expect(trimPiece(crossed(), "ref-x", [10, 0])).toBeNull();
  });
});

describe("trimAt on a line", () => {
  it("cuts the middle out, keeps one line and adds no freedom", () => {
    const s = crossed();
    const before = dof(s);
    const r = trimAt(s, "l1", [50, 0])!;
    expect(dangling(r.sketch)).toEqual([]);
    expect(r.added).toHaveLength(1);
    const out = r.sketch;
    // The length no longer measures anything; the horizontal stays.
    expect(out.constraints.some((c) => c.type === "length")).toBe(false);
    expect(out.constraints.some((c) => c.type === "horizontal" && c.line === "l1")).toBe(true);
    // Both new ends lie on the lines that cut them.
    expect(out.constraints.filter((c) => c.type === "point_on_line" && (c.line === "l2" || c.line === "l3"))).toHaveLength(2);
    // The far piece stays on the first piece's line.
    expect(out.constraints.filter((c) => c.type === "point_on_line" && c.line === "l1")).toHaveLength(2);
    const solved = solveSketch(out);
    expect(solved.status).not.toBe("conflicting");
    // The length's degree of freedom comes back; nothing else does.
    expect(solved.dof).toBe(before + 1);
    // Nothing moved.
    const P = pointMap(solved.sketch);
    expect(P.get("p2")!.x).toBeCloseTo(100, 6);
  });

  it("trims an end and drops the end point nothing else uses", () => {
    const s = { ...crossed(), constraints: crossed().constraints.filter((c) => c.type !== "length") };
    const before = dof(s);
    const r = trimAt(s, "l1", [90, 0])!;
    expect(r.sketch.points.some((p) => p.id === "p2")).toBe(false);
    expect(dangling(r.sketch)).toEqual([]);
    expect(dof(r.sketch)).toBeLessThanOrEqual(before);
  });

  it("keeps a shared corner on the trimmed line", () => {
    // A rectangle whose top edge is crossed by a vertical line; trim the top edge's left piece.
    const s: Sketch = {
      points: [
        { id: "a", x: 0, y: 0 },
        { id: "b", x: 80, y: 0 },
        { id: "c", x: 80, y: 50 },
        { id: "d", x: 0, y: 50 },
        { id: "e", x: 30, y: 30 },
        { id: "f", x: 30, y: 70 },
      ],
      entities: [
        { type: "line", id: "l1", p1: "a", p2: "b" },
        { type: "line", id: "l2", p1: "b", p2: "c" },
        { type: "line", id: "l3", p1: "c", p2: "d" },
        { type: "line", id: "l4", p1: "d", p2: "a" },
        { type: "line", id: "l5", p1: "e", p2: "f" },
      ],
      constraints: [
        { type: "horizontal", line: "l1" },
        { type: "vertical", line: "l2" },
        { type: "horizontal", line: "l3" },
        { type: "vertical", line: "l4" },
        { type: "vertical", line: "l5" },
      ],
    };
    const before = dof(s);
    const r = trimAt(s, "l3", [10, 50])!;
    // d stays (l4 uses it) and stays level with what is left of the top edge.
    expect(r.sketch.points.some((p) => p.id === "d")).toBe(true);
    expect(r.sketch.constraints).toContainEqual({ type: "point_on_line", p: "d", line: "l3" });
    expect(dof(r.sketch)).toBeLessThanOrEqual(before);
    expect(solveSketch(r.sketch).status).not.toBe("conflicting");
  });

  it("ends at an existing point where another line's end touches it", () => {
    // A T: l2 ends on l1 at (50, 0), held there by a point-on-line.
    const s: Sketch = {
      points: [
        { id: "p1", x: 0, y: 0 },
        { id: "p2", x: 100, y: 0 },
        { id: "p3", x: 50, y: 0 },
        { id: "p4", x: 50, y: 40 },
      ],
      entities: [
        { type: "line", id: "l1", p1: "p1", p2: "p2" },
        { type: "line", id: "l2", p1: "p3", p2: "p4" },
      ],
      constraints: [{ type: "point_on_line", p: "p3", line: "l1" }],
    };
    const r = trimAt(s, "l1", [80, 0])!;
    const l1 = r.sketch.entities.find((e) => e.id === "l1")!;
    expect(l1).toMatchObject({ p1: "p1", p2: "p3" });
    // p3 is now l1's end: the point-on-line would only be redundant.
    expect(r.sketch.constraints).toEqual([]);
    expect(solveSketch(r.sketch).status).toBe("under_constrained");
  });

  it("deletes a line nothing crosses", () => {
    const s = crossed();
    const r = trimAt(s, "l2", [30, 10]);
    // l2 is crossed by l1 at (30, 0): its upper piece goes, not the whole line.
    expect(r!.sketch.entities.some((e) => e.id === "l2")).toBe(true);
    const lone: Sketch = { points: [{ id: "a", x: 0, y: 0 }, { id: "b", x: 5, y: 5 }], entities: [{ type: "line", id: "l1", p1: "a", p2: "b" }], constraints: [{ type: "length", line: "l1", d: 7 }] };
    const g = trimAt(lone, "l1", [2, 2])!;
    expect(g.sketch).toEqual({ points: [], entities: [], constraints: [] });
  });
});

describe("trimAt on circles and arcs", () => {
  /** A circle of radius 20 at the origin, crossed by a horizontal line through its centre. */
  function circleAndLine(): Sketch {
    return {
      points: [
        { id: "c", x: 0, y: 0 },
        { id: "p1", x: -40, y: 0 },
        { id: "p2", x: 40, y: 0 },
      ],
      entities: [
        { type: "circle", id: "c1", center: "c", r: 20 },
        { type: "line", id: "l1", p1: "p1", p2: "p2" },
      ],
      constraints: [
        { type: "horizontal", line: "l1" },
        { type: "diameter", circle: "c1", d: 40 },
      ],
    };
  }

  it("turns a circle into the arc that remains", () => {
    const s = circleAndLine();
    const before = dof(s);
    // Click the upper half: the lower half remains, from (-20,0) round to (20,0).
    const r = trimAt(s, "c1", [0, 20])!;
    const arc = r.sketch.entities.find((e) => e.id === "c1")!;
    expect(arc.type).toBe("arc");
    const P = pointMap(r.sketch);
    if (arc.type !== "arc") throw new Error("not an arc");
    expect(P.get(arc.start)!.x).toBeCloseTo(-20, 6);
    expect(P.get(arc.end)!.x).toBeCloseTo(20, 6);
    // The diameter still drives it; both ends lie on the line.
    expect(r.sketch.constraints).toContainEqual({ type: "diameter", circle: "c1", d: 40 });
    expect(r.sketch.constraints.filter((c) => c.type === "point_on_line" && c.line === "l1")).toHaveLength(2);
    expect(dangling(r.sketch)).toEqual([]);
    const solved = solveSketch(r.sketch);
    expect(solved.status).not.toBe("conflicting");
    expect(solved.dof).toBeLessThanOrEqual(before);
  });

  it("cuts the middle of an arc into two arcs of one circle", () => {
    // The upper half of a circle (radius 20), crossed by a vertical line at x = 0.
    const s: Sketch = {
      points: [
        { id: "c", x: 0, y: 0 },
        { id: "s", x: 20, y: 0 },
        { id: "e", x: -20, y: 0 },
        { id: "q1", x: -5, y: -10 },
        { id: "q2", x: -5, y: 40 },
        { id: "q3", x: 5, y: -10 },
        { id: "q4", x: 5, y: 40 },
      ],
      entities: [
        { type: "arc", id: "a1", center: "c", start: "s", end: "e" },
        { type: "line", id: "l1", p1: "q1", p2: "q2" },
        { type: "line", id: "l2", p1: "q3", p2: "q4" },
      ],
      constraints: [{ type: "vertical", line: "l1" }, { type: "vertical", line: "l2" }, { type: "radius", circle: "a1", r: 20 }],
    };
    const before = dof(s);
    const r = trimAt(s, "a1", [0, 20])!;
    expect(r.added).toHaveLength(1);
    expect(r.sketch.constraints).toContainEqual({ type: "equal", a: "a1", b: r.added[0].id });
    expect(dangling(r.sketch)).toEqual([]);
    const solved = solveSketch(r.sketch);
    expect(solved.status).not.toBe("conflicting");
    expect(solved.dof).toBeLessThanOrEqual(before);
  });

  it("removes a circle with fewer than two cuts", () => {
    const s: Sketch = { points: [{ id: "c", x: 0, y: 0 }], entities: [{ type: "circle", id: "c1", center: "c", r: 5 }], constraints: [{ type: "diameter", circle: "c1", d: 10 }] };
    const r = trimAt(s, "c1", [5, 0])!;
    expect(r.sketch.entities).toEqual([]);
    expect(r.sketch.constraints).toEqual([]);
  });
});

describe("power trim", () => {
  it("trims every piece a stroke crosses, in one result", () => {
    const s = crossed();
    // A stroke down across l1 between the crossings and right of them.
    const pieces = strokePieces(s, [50, 10], [90, -10]);
    expect(pieces).toHaveLength(2);
    const r = trimAlong(s, [50, 10], [90, -10])!;
    expect(dangling(r.sketch)).toEqual([]);
    const lines = r.sketch.entities.filter((e) => e.type === "line");
    // l1 lost its middle and its right end: what is left runs from 0 to 30.
    const l1 = lines.find((e) => e.id === "l1")!;
    const P = pointMap(r.sketch);
    if (l1.type !== "line") throw new Error("not a line");
    expect(Math.max(P.get(l1.p1)!.x, P.get(l1.p2)!.x)).toBeCloseTo(30, 6);
    expect(solveSketch(r.sketch).status).not.toBe("conflicting");
  });

  it("does nothing for a stroke that crosses nothing", () => {
    expect(trimAlong(crossed(), [200, 200], [210, 210])).toBeNull();
  });
});

describe("trim at a tangent point placed from typed, rounded centres", () => {
  it("two circles 0.00005 mm short of touching still cut each other there (the circle is not deleted)", () => {
    // R10 about the origin; R5 about (15.00005, 0): its rim misses the first by 5e-5 mm.
    const s: Sketch = {
      points: [{ id: "o1", x: 0, y: 0 }, { id: "o2", x: 15.00005, y: 0 }, { id: "o3", x: 0, y: 30 }],
      entities: [
        { type: "circle", id: "big", center: "o1", r: 10 },
        { type: "circle", id: "small", center: "o2", r: 5 },
        // A line across the big circle gives it a second cut.
        { type: "line", id: "l", p1: "o1", p2: "o3" },
      ],
      constraints: [],
    };
    const r = trimAt(s, "big", [-10, 0]);
    expect(r).not.toBeNull();
    // Trimmed back to the arc between the cuts, not removed.
    expect(r!.removed).not.toContain("big");
    expect(r!.sketch.entities.some((e) => e.id === "big" || r!.added.some((a) => a.id === e.id && a.from === "big"))).toBe(true);
  });
});

describe("trim where typed ends sit a hair off the curve (2D-50, 2D-34)", () => {
  /**
   * A hub circle Ø80 about the fixed origin, and two arm sides whose inner ends are typed:
   * (31.2249, ±25) is 7e-5 inside the circle, (31.225, ±25) 1e-5 outside. Trimming the hub
   * inside the arm must not make the typed ends the arc's ends (they are held off the circle).
   */
  const hub = (x0: number): Sketch =>
    normalizeRefs(
      {
        points: [
          { id: "c", x: 0, y: 0 },
          { id: "a1", x: x0, y: 25 },
          { id: "a2", x: 90, y: 25 },
          { id: "b1", x: x0, y: -25 },
          { id: "b2", x: 90, y: -25 },
        ],
        entities: [
          { type: "circle", id: "c1", center: "c", r: 40 },
          { type: "line", id: "l1", p1: "a1", p2: "a2" },
          { type: "line", id: "l2", p1: "b2", p2: "b1" },
        ],
        constraints: [
          { type: "fix", p: "c", x: 0, y: 0 },
          { type: "diameter", circle: "c1", d: 80 },
          ...(["a1", "a2", "b1", "b2"] as const).flatMap((p, i) => [
            { type: "h_distance" as const, a: "ref-o", b: p, d: [x0, 90, x0, 90][i] },
            { type: "v_distance" as const, a: "ref-o", b: p, d: [25, 25, -25, -25][i] },
          ]),
        ],
      },
      [],
    ).sketch;

  for (const x0 of [31.2249, 31.225]) {
    it(`ends at ${x0}: the hub trims to an arc, solvable, with no new freedom`, () => {
      const s = hub(x0);
      const before = solveSketch(s);
      expect(before.status).toBe("fully_constrained");
      const r = trimAt(s, "c1", [40, 0])!;
      expect(r).not.toBeNull();
      const arc = r.sketch.entities.find((e) => e.id === "c1")!;
      expect(arc.type).toBe("arc");
      if (arc.type !== "arc") return;
      // New ends, each held on the arm side it meets.
      expect([arc.start, arc.end].some((p) => ["a1", "b1"].includes(p))).toBe(false);
      const after = solveSketch(r.sketch);
      expect(after.status).not.toBe("conflicting");
      expect(after.status).not.toBe("redundant");
      expect(after.dof).toBe(0);
      const P = pointMap(after.sketch);
      for (const p of [arc.start, arc.end]) expect(Math.hypot(P.get(p)!.x, P.get(p)!.y)).toBeCloseTo(40, 9);
      expect(dangling(r.sketch)).toEqual([]);
    });
  }

  it("an end exactly on the curve is still the arc's end", () => {
    const x0 = Math.sqrt(40 * 40 - 25 * 25);
    const s = hub(x0);
    const r = trimAt(s, "c1", [40, 0])!;
    const arc = r.sketch.entities.find((e) => e.id === "c1")!;
    expect(arc.type === "arc" && [arc.start, arc.end].sort()).toEqual(["a1", "b1"]);
  });
});

describe("trim beside typed tangent lines", () => {
  // 2D-05, as stored: two lines typed to three decimals end on the R15 lobe they are tangent to, 8e-5 off it.
  // Trimming the lobe below them held each new arc end on its line too, and the lines miss the circle: 9 conflicts.
  const lobe = (): Sketch => ({
    points: [
      { id: "p2", x: 0, y: 65 }, { id: "p9", x: -50, y: 31 }, { id: "p10", x: -24.754, y: 31 }, { id: "p11", x: -14.478, y: 68.923 },
      { id: "p12", x: 50, y: 31 }, { id: "p13", x: 24.754, y: 31 }, { id: "p14", x: 14.478, y: 68.923 },
      { id: "ref-o", x: 0, y: 0, fixed: true }, { id: "ref-ox", x: 1, y: 0, fixed: true }, { id: "ref-oy", x: 0, y: 1, fixed: true },
    ],
    entities: [
      { type: "circle", id: "c3", center: "p2", r: 15 },
      { type: "line", id: "l1", p1: "p9", p2: "p10" }, { type: "line", id: "l2", p1: "p10", p2: "p11" },
      { type: "line", id: "l3", p1: "p12", p2: "p13" }, { type: "line", id: "l4", p1: "p13", p2: "p14" },
      { type: "line", id: "ref-x", p1: "ref-o", p2: "ref-ox" }, { type: "line", id: "ref-y", p1: "ref-o", p2: "ref-oy" },
    ],
    constraints: [
      { type: "diameter", circle: "c3", d: 30 }, { type: "h_distance", a: "ref-o", b: "p2", d: 0, align: true }, { type: "v_distance", a: "ref-o", b: "p2", d: 65 },
      { type: "horizontal", line: "l1" }, { type: "h_distance", a: "ref-o", b: "p9", d: -50 }, { type: "v_distance", a: "ref-o", b: "p9", d: 31 },
      { type: "h_distance", a: "ref-o", b: "p10", d: -24.754 }, { type: "h_distance", a: "ref-o", b: "p11", d: -14.478 }, { type: "v_distance", a: "ref-o", b: "p11", d: 68.923 },
      { type: "horizontal", line: "l3" }, { type: "h_distance", a: "ref-o", b: "p12", d: 50 }, { type: "v_distance", a: "ref-o", b: "p12", d: 31 },
      { type: "h_distance", a: "ref-o", b: "p13", d: 24.754 }, { type: "h_distance", a: "ref-o", b: "p14", d: 14.478 }, { type: "v_distance", a: "ref-o", b: "p14", d: 68.923 },
    ],
  } as Sketch);
  it("leaves the new ends free on the arc, so nothing conflicts", () => {
    const s = lobe();
    expect(solveSketch(normalizeRefs(s, []).sketch).status).not.toBe("conflicting");
    const a = (235 * Math.PI) / 180;
    const r = trimAt(s, "c3", [15 * Math.cos(a), 65 + 15 * Math.sin(a)])!;
    expect(r.sketch.entities.find((e) => e.id === "c3")?.type).toBe("arc");
    expect(solveSketch(normalizeRefs(r.sketch, []).sketch).status).not.toBe("conflicting");
    expect(dangling(r.sketch)).toEqual([]);
  });
});

describe("p3-2d2 (2D-49): the middle trimmed out of a typed line between two typed channel lines", () => {
  // The right end x = 118.05 from y 100 to 140 (upright, its top's X pin dropped as redundant when
  // it was drawn), and two channel lines typed to end exactly on it at y 110 and 130.
  const typed = (): Sketch =>
    normalizeRefs(
      {
        points: [
          { id: "p1", x: 118.05, y: 100 }, { id: "p2", x: 118.05, y: 140 },
          { id: "a1", x: 45, y: 110 }, { id: "a2", x: 118.05, y: 110 },
          { id: "b1", x: 45, y: 130 }, { id: "b2", x: 118.05, y: 130 },
        ],
        entities: [
          { type: "line", id: "l1", p1: "p1", p2: "p2" },
          { type: "line", id: "l2", p1: "a1", p2: "a2" },
          { type: "line", id: "l3", p1: "b1", p2: "b2" },
        ],
        constraints: [
          { type: "vertical", line: "l1" },
          { type: "horizontal", line: "l2" },
          { type: "horizontal", line: "l3" },
          { type: "h_distance", a: "ref-o", b: "p1", d: 118.05 }, { type: "v_distance", a: "ref-o", b: "p1", d: 100 },
          { type: "v_distance", a: "ref-o", b: "p2", d: 140 },
          { type: "h_distance", a: "ref-o", b: "a1", d: 45 }, { type: "v_distance", a: "ref-o", b: "a1", d: 110 },
          { type: "h_distance", a: "ref-o", b: "a2", d: 118.05 },
          { type: "h_distance", a: "ref-o", b: "b1", d: 45 }, { type: "v_distance", a: "ref-o", b: "b1", d: 130 },
          { type: "h_distance", a: "ref-o", b: "b2", d: 118.05 },
        ],
      },
      [],
    ).sketch;
  it("solved with the solver's pruning, nothing is left redundant", () => {
    const s = typed();
    expect(solveSketch(s).status).toBe("fully_constrained");
    const r = trimAt(s, "l1", [118.05, 120])!;
    const pruned = pruneInferred(s, r.sketch, solveSketch);
    const after = solveSketch(pruned);
    expect(after.status).toBe("fully_constrained");
    expect(dangling(pruned)).toEqual([]);
    const P = pointMap(after.sketch);
    expect(P.get("p2")!.x).toBeCloseTo(118.05, 9);
  });
});
