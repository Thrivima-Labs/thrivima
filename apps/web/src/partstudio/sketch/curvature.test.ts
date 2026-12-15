/** Curvature (G2) and curvature rate (G3) at a spline joint, offered and solved through the shipped solver. */
import { beforeAll, describe, expect, it } from "vitest";
import { constraintOptions, hasConstraint, selectionOf } from "./constraints";
import { constraintKind } from "./icons/constraints";
import type { SConstraint, Sketch } from "./sketchModel";
import { loadSolver, solve } from "./tools/testSolver";

beforeAll(loadSolver);

const base = (joined: boolean): Sketch => ({
  points: [
    { id: "a", x: -20, y: 0, fixed: true },
    { id: "b", x: 0, y: 0, fixed: true },
    { id: "s0", x: joined ? 0 : 1, y: joined ? 0 : 1 },
    { id: "s1", x: 10, y: 4 },
    { id: "s2", x: 20, y: 12 },
    { id: "s3", x: 30, y: 25, fixed: true },
  ],
  entities: [
    { type: "line", id: "l", p1: "a", p2: "b" },
    { type: "spline", id: "sp", points: ["s0", "s1", "s2", "s3"], degree: 3, interpolate: true },
  ],
  constraints: joined ? [{ type: "coincident", a: "s0", b: "b" }] : [],
});
const option = (s: Sketch, kind: string) => constraintOptions(s, selectionOf(s, ["sp", "l"])).find((o) => o.kind === kind)!;

describe("Curvature constraint", () => {
  it("is offered for a spline and a curve it meets, and the solver holds it", () => {
    const s = base(true);
    const g2 = option(s, "curvature");
    expect(g2.ok).toBe(true);
    const made = g2.make();
    expect(made).toEqual([{ type: "curvature", a: "sp", b: "l" }]);
    const before = solve(s);
    const r = solve({ ...s, constraints: [...s.constraints, ...made] });
    expect(r.max_residual).toBeLessThan(1e-9);
    expect(before.dof - r.dof).toBe(2);
    expect(constraintKind(made[0])).toBe("curvature");
  });

  it("is refused, with the reason, until the two meet", () => {
    const o = option(base(false), "curvature");
    expect(o.ok).toBe(false);
    expect(o.needs).toMatch(/Join their ends/);
  });

  it("tells G2 and G3 apart: G3 is still offered once G2 is there", () => {
    const g2: SConstraint = { type: "curvature", a: "sp", b: "l" };
    const s = { ...base(true), constraints: [...base(true).constraints, g2] };
    expect(option(s, "curvature").ok).toBe(false);
    const g3 = option(s, "curvature-g3");
    expect(g3.ok).toBe(true);
    expect(hasConstraint(s, g3.make()[0])).toBe(false);
    expect(constraintKind(g3.make()[0])).toBe("curvature-g3");
  });
});
