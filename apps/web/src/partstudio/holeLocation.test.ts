import { describe, expect, it } from "vitest";
import type { Feature } from "../doc/types";
import { addFixedPoint, parseSketchPointRef, sketchPlaneRef, withCompanionFeatures, worldToSketch } from "./holeLocation";
import { emptySketch, PRINCIPAL_PLANES } from "./sketch/sketchModel";

describe("addFixedPoint", () => {
  it("adds a fixed point and reuses one already at that spot", () => {
    const a = addFixedPoint(emptySketch(), 10, -4);
    expect(a.created).toBe(true);
    expect(a.pointId).toBe("h1");
    expect(a.sketch.points).toEqual([{ id: "h1", x: 10, y: -4 }]);
    expect(a.sketch.constraints).toEqual([]);
    const b = addFixedPoint(a.sketch, 10.2, -4.1);
    expect(b.created).toBe(false);
    expect(b.pointId).toBe("h1");
    expect(b.sketch.points).toHaveLength(1);
    const c = addFixedPoint(a.sketch, 20, 0);
    expect(c.created).toBe(true);
    expect(c.pointId).toBe("h2");
    expect(c.sketch.points).toHaveLength(2);
  });
});

describe("worldToSketch", () => {
  it("projects a world point onto Top", () => {
    expect(worldToSketch(PRINCIPAL_PLANES["plane:top"]!, [12, -3, 40])).toEqual([12, -3]);
  });
});

describe("withCompanionFeatures", () => {
  const sketch: Feature = {
    id: "sk",
    name: "Sketch 1",
    order: "a1",
    kind: "sketch",
    suppressed: false,
    params: { plane: { t: "refs", v: ["face:ex.end"] } },
  };
  it("prepends location sketches to a new hole", () => {
    const hole = { op: "add_feature" as const, tab: "t", feature: { ...sketch, id: "h", kind: "hole", name: "Hole 1" } };
    expect(withCompanionFeatures(hole, "t", [sketch])).toEqual({ op: "batch", ops: [{ op: "add_feature", tab: "t", feature: sketch }, hole] });
  });
  it("leaves a lone hole alone", () => {
    const hole = { op: "add_feature" as const, tab: "t", feature: { ...sketch, id: "h", kind: "hole", name: "Hole 1" } };
    expect(withCompanionFeatures(hole, "t", [])).toBe(hole);
  });
});

describe("parseSketchPointRef", () => {
  it("splits a hole location ref", () => {
    expect(parseSketchPointRef("spoint:fabc:h1")).toEqual({ sketchId: "fabc", pointId: "h1" });
    expect(parseSketchPointRef("face:ex.end")).toBeNull();
  });
});

describe("sketchPlaneRef", () => {
  it("reads the plane param", () => {
    expect(sketchPlaneRef({ id: "s", name: "S", order: "a", kind: "sketch", suppressed: false, params: { plane: { t: "refs", v: ["face:a"] } } })).toBe("face:a");
    expect(sketchPlaneRef({ id: "s", name: "S", order: "a", kind: "sketch", suppressed: false, params: {} })).toBeNull();
  });
});
