import { describe, expect, it } from "vitest";
import { boxKind, boxSelect, segmentTouchesRect, triangleTouchesRect, type BoxBody } from "./boxSelect";
import type { PickKind, ViewBody } from "./types";

const R = { left: 10, top: 10, right: 20, bottom: 20 };

describe("box geometry", () => {
  it("finds segments that cross or lie in the box", () => {
    expect(segmentTouchesRect(R, 0, 15, 30, 15)).toBe(true);
    expect(segmentTouchesRect(R, 12, 12, 14, 14)).toBe(true);
    expect(segmentTouchesRect(R, 0, 0, 30, 5)).toBe(false);
    expect(segmentTouchesRect(R, 0, 0, 9, 30)).toBe(false);
  });
  it("finds triangles that touch the box, including one that encloses it", () => {
    expect(triangleTouchesRect(R, 0, 0, 100, 0, 0, 100)).toBe(true);
    expect(triangleTouchesRect(R, 15, 0, 25, 15, 5, 15)).toBe(true);
    expect(triangleTouchesRect(R, 30, 30, 40, 30, 30, 40)).toBe(false);
  });
});

describe("boxSelect", () => {
  // Two faces of one body side by side on screen: A at x 0..10, B at x 10..20 (y 0..10).
  const body: ViewBody = {
    id: "b",
    positions: new Float32Array([0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0, 20, 0, 0, 20, 10, 0]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3, 1, 4, 5, 1, 5, 2]),
    faces: [{ ref: "face:A", start: 0, count: 6 }, { ref: "face:B", start: 6, count: 6 }],
    edges: [{ ref: "edge:shared", points: new Float32Array([10, 0, 0, 10, 10, 0]) }],
  };
  const bb: BoxBody = {
    body,
    screen: new Float32Array([0, 0, 10, 0, 10, 10, 0, 10, 20, 0, 20, 10]),
    facing: () => true,
    project: (x, y) => [x, y],
  };
  it("takes the largest kind the filter allows", () => {
    expect(boxKind(new Set<PickKind>(["face", "edge"]))).toBe("face");
    expect(boxKind(new Set<PickKind>(["edge"]))).toBe("edge");
    expect(boxKind(new Set<PickKind>(["body", "face"]))).toBe("body");
    expect(boxKind(new Set<PickKind>(["vertex"]))).toBe("vertex");
    expect(boxKind(new Set<PickKind>(["edge", "vertex"]))).toBe("edge");
    expect(boxKind("none")).toBeNull();
  });
  it("selects only what lies wholly inside in a window", () => {
    expect(boxSelect([bb], { left: -1, top: -1, right: 11, bottom: 11 }, "window", "face")).toEqual(["face:A"]);
    expect(boxSelect([bb], { left: -1, top: -1, right: 11, bottom: 11 }, "window", "body")).toEqual([]);
    expect(boxSelect([bb], { left: -1, top: -1, right: 21, bottom: 11 }, "window", "body")).toEqual(["body:b"]);
  });
  it("selects what the box touches in a crossing", () => {
    expect(boxSelect([bb], { left: 8, top: 2, right: 12, bottom: 4 }, "crossing", "face")).toEqual(["face:A", "face:B"]);
    expect(boxSelect([bb], { left: 8, top: 2, right: 12, bottom: 4 }, "crossing", "edge")).toEqual(["edge:shared"]);
    expect(boxSelect([bb], { left: 30, top: 2, right: 40, bottom: 4 }, "crossing", "face")).toEqual([]);
  });
  it("selects the vertices inside the box, in a window or a crossing alike", () => {
    const withVertices: BoxBody = { ...bb, vertices: () => [{ ref: "vertex:a", point: [10, 0, 0] }, { ref: "vertex:b", point: [10, 10, 0] }] };
    for (const mode of ["window", "crossing"] as const) {
      expect(boxSelect([withVertices], { left: 8, top: -2, right: 12, bottom: 4 }, mode, "vertex")).toEqual(["vertex:a"]);
    }
    expect(boxSelect([bb], { left: -100, top: -100, right: 100, bottom: 100 }, "window", "vertex")).toEqual([]);
  });
  it("never selects faces turned away from the camera", () => {
    const away = { ...bb, facing: () => false };
    expect(boxSelect([away], { left: -1, top: -1, right: 21, bottom: 11 }, "window", "face")).toEqual([]);
  });
});
