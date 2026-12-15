import { describe, expect, it } from "vitest";
import { cyclePosition, pickLabel, sketchIdOfRef } from "./pickLabelText";
import type { RefNames } from "./references";

const names: RefNames = {
  feature: (id) => ({ sk3: "Sketch 3", ex1: "Extrude 1", fi1: "Fillet 1" })[id],
  order: (id) => ["sk3", "ex1", "fi1"].indexOf(id),
  region: (_sk, r) => (r === "r2" ? 2 : undefined),
};
const entity = (sk: string, id: string) => (sk === "sk3" ? ({ l2: "Line 2", p7: "End of Line 2" } as Record<string, string>)[id] : undefined);

describe("pickLabel", () => {
  it("names a sketch's curve and point after the sketch and the entity", () => {
    expect(pickLabel("sline:sk3:l2", names, entity)).toBe("Sketch 3 – Line 2");
    expect(pickLabel("spoint:sk3:p7", names, entity)).toBe("Sketch 3 – End of Line 2");
    expect(pickLabel("sline:sk3:zz", names, entity)).toBe("Sketch 3 – curve");
    expect(pickLabel("spoint:gone:p1", names)).toBe("Sketch – point");
  });
  it("names regions, faces, edges and planes the way the feature list does", () => {
    expect(pickLabel("region:sk3:r2", names)).toBe("Sketch 3 – region 2");
    expect(pickLabel("face:ex1.end", names)).toBe("End face of Extrude 1");
    expect(pickLabel("edge:ex1.end|fi1.f0", names)).toBe("Edge of Fillet 1");
    expect(pickLabel("plane:top", names)).toBe("Top plane");
  });
  it("says where a cycle is", () => {
    expect(cyclePosition(1, 4)).toBe("2 of 4");
  });
});

describe("sketchIdOfRef", () => {
  const isSketch = (id: string) => id === "sk3";
  it("finds the sketch of the feature, its curves, points and regions", () => {
    for (const r of ["feature:sk3", "sline:sk3:l2", "spoint:sk3:p1", "region:sk3:r1"]) expect(sketchIdOfRef(r, isSketch)).toBe("sk3");
  });
  it("is null for other features and geometry", () => {
    for (const r of ["feature:ex1", "face:ex1.end", "edge:e1", "plane:top", "sline:hole1:p"]) expect(sketchIdOfRef(r, isSketch)).toBeNull();
  });
});
