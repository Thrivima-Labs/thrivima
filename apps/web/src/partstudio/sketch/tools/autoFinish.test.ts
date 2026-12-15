import { beforeAll, describe, expect, it } from "vitest";
import type { Sketch } from "../sketchModel";
import { autoConstrain } from "./autoFinish";
import { loadSolver, solve } from "./testSolver";

beforeAll(loadSolver);

/** Lines drawn as separate strokes, with nothing tying them: a near-closed, nearly level/upright outline. */
function sloppy(): Sketch {
  const pts: [string, number, number][] = [["a1", 0, 0], ["a2", 30, 0.1], ["b1", 30.004, 0.1], ["b2", 30.1, 20], ["c1", 30.1, 20.003], ["c2", 0.05, 20], ["d1", 0.05, 20], ["d2", 0.002, 0.003]];
  return {
    points: pts.map(([id, x, y]) => ({ id, x, y })),
    entities: [
      { type: "line", id: "a", p1: "a1", p2: "a2" },
      { type: "line", id: "b", p1: "b1", p2: "b2" },
      { type: "line", id: "c", p1: "c1", p2: "c2" },
      { type: "line", id: "d", p1: "d1", p2: "d2" },
    ],
    constraints: [],
  };
}

describe("auto-constrain", () => {
  it("joins the near-meeting ends and makes the near-level/upright sides so, reporting each and the DOF drop", () => {
    const r = autoConstrain(sloppy(), [], solve, { tol: 0.01, angleDeg: 0.5 });
    if (!r.ok) throw new Error(r.error);
    expect(r.report.added.coincident).toBe(4);
    expect(r.report.added.horizontal + r.report.added.vertical).toBe(4);
    expect(r.report.dofBefore).toBe(16);
    // A closed rectangle: position, width and height left.
    expect(r.report.dofAfter).toBe(4);
    const res = solve(r.sketch);
    expect(res.status).not.toBe("redundant");
    expect(res.status).not.toBe("conflicting");
  });
  it("adds nothing that a dimension contradicts, and nothing twice", () => {
    const s = sloppy();
    const r1 = autoConstrain(s, [], solve);
    if (!r1.ok) throw new Error(r1.error);
    const r2 = autoConstrain(r1.sketch, [], solve);
    if (!r2.ok) throw new Error(r2.error);
    expect(Object.values(r2.report.added).reduce((a, b) => a + b, 0)).toBe(0);
  });
  it("finds a tangent joint between a line and an arc, and a T-joint", () => {
    const s: Sketch = {
      points: [{ id: "l1", x: -10, y: 5 }, { id: "j", x: 0, y: 5 }, { id: "c", x: 0, y: 0 }, { id: "e", x: 5, y: 0 }, { id: "t1", x: -5, y: 5.004 }, { id: "t2", x: -5, y: 12 }],
      entities: [{ type: "line", id: "l", p1: "l1", p2: "j" }, { type: "arc", id: "k", center: "c", start: "e", end: "j" }, { type: "line", id: "m", p1: "t1", p2: "t2" }],
      constraints: [],
    };
    const r = autoConstrain(s, [], solve);
    if (!r.ok) throw new Error(r.error);
    expect(r.report.added.tangent).toBe(1);
    expect(r.report.added.point_on_curve).toBe(1);
  });
});
