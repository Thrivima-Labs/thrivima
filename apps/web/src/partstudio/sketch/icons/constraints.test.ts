import { describe, expect, it } from "vitest";
import { glyphProblems } from "../../../ui/icons/createCadIcon";
import type { SConstraint } from "../sketchModel";
import { CONSTRAINT_NAMES, CONSTRAINT_PARTS, constraintKind } from "./constraints";

describe("sketch constraint glyphs", () => {
  it("stay on the CAD grid", () => {
    for (const [kind, parts] of Object.entries(CONSTRAINT_PARTS)) expect([kind, glyphProblems(parts)]).toEqual([kind, []]);
  });

  it("cover every geometric constraint, and no dimension", () => {
    const geometric: SConstraint[] = [
      { type: "coincident", a: "p1", b: "p2" },
      { type: "fix", p: "p1", x: 0, y: 0 },
      { type: "horizontal", line: "l1" },
      { type: "vertical", line: "l1" },
      { type: "parallel", a: "l1", b: "l2" },
      { type: "perpendicular", a: "l1", b: "l2" },
      { type: "equal", a: "l1", b: "l2" },
      { type: "point_on_line", p: "p1", line: "l1" },
      { type: "point_on_circle", p: "p1", circle: "c1" },
      { type: "midpoint", p: "p1", line: "l1" },
      { type: "symmetric", a: "p1", b: "p2", line: "l1" },
      { type: "concentric", a: "c1", b: "c2" },
      { type: "tangent", a: "l1", b: "c1" },
    ];
    for (const c of geometric) expect(CONSTRAINT_NAMES[constraintKind(c)!]).toBeTruthy();
    expect(constraintKind({ type: "length", line: "l1", d: 5 })).toBeNull();
    expect(constraintKind({ type: "angle", a: "l1", b: "l2", deg: 30 })).toBeNull();
  });
});
