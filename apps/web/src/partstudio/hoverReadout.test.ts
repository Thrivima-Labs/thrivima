import { describe, expect, it } from "vitest";
import { dialogHoverRef, directionText, edgeDirection, hoverReadouts, sketchHoverRef, sketchReadouts, type SketchSources } from "./hoverReadout";
import { measureSelection } from "./measure";
import type { RegenBody } from "./regen";
import type { Sketch } from "./sketch/sketchModel";

function body(partial: Partial<RegenBody> & Pick<RegenBody, "id">): RegenBody {
  return { kind: "solid", positions: new Float32Array(), indices: new Uint32Array(), faceInfo: [], ...partial };
}

const sketch: Sketch = {
  points: [
    { id: "a", x: 0, y: 0 },
    { id: "b", x: 30, y: 40 },
    { id: "c", x: 10, y: 10 },
    { id: "s", x: 15, y: 10 },
    { id: "e", x: 10, y: 15 },
    { id: "m", x: 20, y: 10 },
  ],
  entities: [
    { type: "line", id: "l1", p1: "a", p2: "b" },
    { type: "circle", id: "c1", center: "c", r: 6 },
    { type: "arc", id: "a1", center: "c", start: "s", end: "e" },
    { type: "ellipse", id: "e1", center: "c", major: "m", ratio: 0.5 },
  ],
  constraints: [],
};
const src: SketchSources = {
  regionsOf: (id) => (id === "sk" ? [{ id: "r0", outer: { segs: [] }, holes: [], area: 1250, inside: [1, 1] }] : undefined),
  sketchOf: (id) => (id === "sk" ? sketch : null),
};

describe("dialogHoverRef", () => {
  it("prefers what the field would take, else what the pointer is over", () => {
    expect(dialogHoverRef("region:sk:r0", "face:f1.end")).toBe("region:sk:r0");
    expect(dialogHoverRef(null, "edge:f1.a|f1.b")).toBe("edge:f1.a|f1.b");
    expect(dialogHoverRef(null, null)).toBeNull();
    // Tree rows and features are not read out.
    expect(dialogHoverRef("feature:f1", "feature:f2")).toBeNull();
  });
  it("tells sketch refs apart", () => {
    expect(sketchHoverRef("sline:sk:l1")).toBe("sline:sk:l1");
    expect(sketchHoverRef("face:f1.end")).toBeNull();
  });
});

describe("sketchReadouts", () => {
  it("reads a region's area", () => {
    expect(sketchReadouts("region:sk:r0", src, "mm")).toEqual([{ label: "Area", value: "1250.00 mm²" }]);
    expect(sketchReadouts("region:sk:nope", src, "mm")).toBeNull();
  });
  it("reads a line's length and angle, a circle's diameter, an arc's radius and length", () => {
    expect(sketchReadouts("sline:sk:l1", src, "mm")).toEqual([
      { label: "Length", value: "50.00 mm" },
      { label: "Angle", value: "53.13°" },
    ]);
    expect(sketchReadouts("sline:sk:c1", src, "mm")).toEqual([{ label: "Diameter", value: "12.00 mm" }]);
    expect(sketchReadouts("sline:sk:a1", src, "mm")).toEqual([
      { label: "Radius", value: "5.00 mm" },
      { label: "Length", value: "7.85 mm" },
    ]);
    expect(sketchReadouts("sline:sk:e1", src, "mm")).toEqual([
      { label: "Major radius", value: "10.00 mm" },
      { label: "Minor radius", value: "5.00 mm" },
    ]);
  });
  it("reads a point's position, in inches when asked", () => {
    expect(sketchReadouts("spoint:sk:b", src, "in")).toEqual([
      { label: "X", value: "1.181 in" },
      { label: "Y", value: "1.575 in" },
    ]);
  });
});

describe("edge direction", () => {
  const b = body({
    id: "b1",
    edges: [
      { ref: "edge:f1.side|f1.end", points: new Float32Array([0, 0, 0, 20, 0, 0, 40, 0, 0]) },
      { ref: "edge:f1.diag|f1.end", points: new Float32Array([0, 0, 0, 10, 10, 0]) },
      { ref: "edge:f1.arc|f1.end", points: new Float32Array([10, 0, 0, 7, 7, 0, 0, 10, 0]) },
    ],
  });
  it("finds a straight edge's direction and names an axis", () => {
    expect(directionText(edgeDirection("edge:f1.side|f1.end", [b])!)).toBe("X axis");
    expect(directionText(edgeDirection("edge:f1.diag|f1.end", [b])!)).toBe("(0.707, 0.707, 0)");
    expect(edgeDirection("edge:f1.arc|f1.end", [b])).toBeNull();
    expect(edgeDirection("face:f1.end", [b])).toBeNull();
  });
  it("follows the body's placement", () => {
    // A quarter turn about Z: the X edge runs along Y.
    const turned = { ...b, matrix: new Float32Array([0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 5, 5, 0, 1]) };
    expect(directionText(edgeDirection("edge:f1.side|f1.end", [turned])!)).toBe("Y axis");
  });
  it("adds the direction to quick measure's readout", () => {
    const measured = measureSelection([b], ["edge:f1.side|f1.end"])?.readouts;
    expect(hoverReadouts("edge:f1.side|f1.end", measured, [b], src, "mm")).toEqual([
      { label: "Length", value: "40.00 mm" },
      { label: "Direction", value: "X axis" },
    ]);
    expect(hoverReadouts("region:sk:r0", undefined, [b], src, "mm")).toEqual([{ label: "Area", value: "1250.00 mm²" }]);
  });
});
