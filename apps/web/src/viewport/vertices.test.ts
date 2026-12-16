import { describe, expect, it } from "vitest";
import { bodyVertices, facesOfEdgeRef, nearestOnScreen, vertexPoint } from "./vertices";

const edge = (ref: string, ...pts: number[][]) => ({ ref, points: new Float32Array(pts.flat()) });

// The top face of a 10 x 10 plate at z = 2: four edges between the top and the four sides.
const plateTop = [
  edge("edge:s1|top", [0, 0, 2], [10, 0, 2]),
  edge("edge:s2|top", [10, 0, 2], [10, 10, 2]),
  edge("edge:s3|top", [10, 10, 2], [0, 10, 2]),
  edge("edge:s4|top", [0, 10, 2], [0, 0, 2]),
  // The vertical edges down from two corners.
  edge("edge:s1|s2", [10, 0, 2], [10, 0, 0]),
  edge("edge:s4|s1", [0, 0, 2], [0, 0, 0]),
];

describe("bodyVertices", () => {
  it("names a corner after every face that meets there, sorted", () => {
    const v = bodyVertices(plateTop);
    const corner = v.find((x) => x.point[0] === 10 && x.point[1] === 0 && x.point[2] === 2);
    expect(corner?.ref).toBe("vertex:s1|s2|top");
    expect(v.find((x) => x.point[0] === 0 && x.point[1] === 0 && x.point[2] === 2)?.ref).toBe("vertex:s1|s4|top");
  });

  it("finds each corner once, however many edges end there", () => {
    const v = bodyVertices(plateTop);
    // Four top corners and the two bottom ends of the vertical edges.
    expect(v).toHaveLength(6);
    expect(new Set(v.map((x) => x.ref)).size).toBe(6);
  });

  it("gives a full circle no vertex: its start is only where the kernel closed it", () => {
    const circle: number[][] = [];
    for (let k = 0; k <= 24; k++) circle.push([Math.cos((k / 24) * 2 * Math.PI) * 3, Math.sin((k / 24) * 2 * Math.PI) * 3, 2]);
    expect(bodyVertices([edge("edge:hole|top", ...circle)])).toEqual([]);
  });

  it("leaves out a seam's ends unless a real edge ends there too", () => {
    // A cylinder's seam runs between its two rims: one face on both sides.
    const seam = edge("edge:wall", [3, 0, 0], [3, 0, 2]);
    expect(bodyVertices([seam])).toEqual([]);
  });

  it("numbers vertices with the same faces by position", () => {
    // Two separate edges between the same two faces (a slot cut through a rib).
    const v = bodyVertices([edge("edge:a|b", [5, 0, 0], [6, 0, 0]), edge("edge:a|b#2", [1, 0, 0], [2, 0, 0])]);
    expect(v.map((x) => x.ref)).toEqual(["vertex:a|b", "vertex:a|b#2", "vertex:a|b#3", "vertex:a|b#4"]);
    expect(v.map((x) => x.point[0])).toEqual([1, 2, 5, 6]);
  });

  it("is the same list whatever order the edges come in", () => {
    const a = bodyVertices(plateTop);
    const b = bodyVertices([...plateTop].reverse());
    expect(b).toEqual(a);
  });

  it("ignores cosmetic thread curves and edges without a name", () => {
    expect(bodyVertices([edge("thread:f1:0", [0, 0, 0], [1, 0, 0]), edge("edge:", [0, 0, 0], [1, 0, 0])])).toEqual([]);
    expect(bodyVertices(undefined)).toEqual([]);
  });
});

describe("vertexPoint", () => {
  it("finds a vertex by its ref, and nothing for other refs", () => {
    expect(vertexPoint(plateTop, "vertex:s2|s3|top")).toEqual([10, 10, 2]);
    expect(vertexPoint(plateTop, "vertex:nope")).toBeNull();
    expect(vertexPoint(plateTop, "edge:s1|top")).toBeNull();
  });

  it("preserves assembly instance prefixes and sub-assembly suffixes on vertex refs", () => {
    const prefixed = plateTop.map((e) => ({ ...e, ref: `inst1/${e.ref}` }));
    const v = bodyVertices(prefixed);
    expect(v.find((x) => x.point[0] === 0 && x.point[1] === 0 && x.point[2] === 2)?.ref).toBe("inst1/vertex:s1|s4|top");
    expect(vertexPoint(prefixed, "inst1/vertex:s2|s3|top")).toEqual([10, 10, 2]);

    const leaf = plateTop.map((e) => ({ ...e, ref: `asm1/${e.ref}~sub/p1` }));
    expect(vertexPoint(leaf, "asm1/vertex:s2|s3|top~sub/p1")).toEqual([10, 10, 2]);
    expect(facesOfEdgeRef("asm1/edge:ex.side.c1|ex.end#2~sub/p1")).toEqual(["ex.side.c1", "ex.end"]);
  });
});

describe("facesOfEdgeRef", () => {
  it("drops the prefix and the position suffix", () => {
    expect(facesOfEdgeRef("edge:ex.side.c1|ex.end#2")).toEqual(["ex.side.c1", "ex.end"]);
  });
});

describe("nearestOnScreen", () => {
  it("keeps vertices within the radius, nearest first, and skips those off screen", () => {
    const v = bodyVertices(plateTop);
    // A top view, 10 px per mm.
    const toScreen = (p: readonly number[]) => ({ x: p[0] * 10, y: p[1] * 10, visible: p[2] > 1 });
    const near = nearestOnScreen(v, toScreen, 98, 3, 8);
    expect(near.map((n) => n.vertex.ref)).toEqual(["vertex:s1|s2|top"]);
    expect(near[0].distPx).toBeCloseTo(Math.hypot(2, 3));
    expect(nearestOnScreen(v, toScreen, 50, 50, 8)).toEqual([]);
  });
});
