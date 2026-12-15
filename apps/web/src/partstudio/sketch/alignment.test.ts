/**
 * Horizontal and Vertical between two points (arm report F8): a constraint
 * with a symbol, never a "0" dimension whose edit would drop the alignment;
 * and the Dimension tool then measures the pair the way the pointer says.
 */
import { describe, expect, it } from "vitest";
import { constraintOptions, selectionOf } from "./constraints";
import { inferDimension } from "./dimensions";
import { constraintKind } from "./icons/constraints";
import { REF_ORIGIN } from "./refs";
import { alignmentOf, dimensionName, dimensionValue, isDimension, type SConstraint, type Sketch } from "./sketchModel";

const holePoint = (): Sketch => ({ points: [{ id: "h1", x: -99.2, y: 0.4 }], entities: [], constraints: [] });

describe("point alignment", () => {
  it("Horizontal on a point and the origin is a symbol, not a dimension", () => {
    const s = holePoint();
    const opt = constraintOptions(s, selectionOf(s, ["h1", REF_ORIGIN])).find((o) => o.kind === "horizontal");
    expect(opt?.ok).toBe(true);
    const [c] = opt!.make();
    expect(c).toEqual({ type: "v_distance", a: "h1", b: REF_ORIGIN, d: 0, align: true });
    expect(alignmentOf(c)).toBe("horizontal");
    expect(constraintKind(c)).toBe("horizontal");
    expect(isDimension(c)).toBe(false);
    expect(dimensionValue(c)).toBeNull();
    expect(dimensionName(c)).toBeNull();
  });

  it("older sketches' zero distances read as alignments; real dimensions stay dimensions", () => {
    const legacy: SConstraint = { type: "h_distance", a: "a", b: "b", d: 0 };
    expect(alignmentOf(legacy)).toBe("vertical");
    const dim: SConstraint = { type: "h_distance", a: "a", b: "b", d: 12 };
    expect(alignmentOf(dim)).toBeNull();
    expect(dimensionValue(dim)).toBe(12);
    const driven = { type: "v_distance", a: "a", b: "b", d: 0, expr: "gap" } as SConstraint;
    expect(alignmentOf(driven)).toBeNull();
  });

  it("the Dimension tool measures an aligned pair across when placed above it", () => {
    const s: Sketch = {
      points: [{ id: "h1", x: -100, y: 0 }, { id: REF_ORIGIN, x: 0, y: 0, fixed: true }],
      entities: [],
      constraints: [{ type: "v_distance", a: "h1", b: REF_ORIGIN, d: 0, align: true }],
    };
    const picks = [{ kind: "point" as const, id: "h1" }, { kind: "point" as const, id: REF_ORIGIN }];
    const above = inferDimension(s, picks, [-50, 30]);
    expect(above && "c" in above && above.c.type).toBe("h_distance");
    const beside = inferDimension(s, picks, [40, 20]);
    expect(beside && "c" in beside && beside.c.type).toBe("distance");
  });
});
