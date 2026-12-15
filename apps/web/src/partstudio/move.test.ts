import { describe, expect, it } from "vitest";
import { dragBodies, moveExprs, rayPlane, translateMatrix } from "./move";

const bodies = [
  { id: "b1", faces: [{ ref: "face:a" }], edges: [{ ref: "edge:a" }] },
  { id: "b2", faces: [{ ref: "face:b" }] },
];

describe("dragBodies", () => {
  it("moves the grabbed body on its own, and a multi-selection together", () => {
    expect(dragBodies(bodies, [], "b1")).toEqual(["b1"]);
    expect(dragBodies(bodies, ["face:a"], "b1")).toEqual(["b1"]);
    expect(dragBodies(bodies, ["body:b1", "body:b2"], "b1").sort()).toEqual(["b1", "b2"]);
    expect(dragBodies(bodies, ["face:a", "face:b"], "b2").sort()).toEqual(["b1", "b2"]);
  });

  it("leaves fixed parts behind, and moves nothing when only fixed parts were grabbed", () => {
    const fixed = new Set(["b1"]);
    expect(dragBodies(bodies, ["body:b1", "body:b2"], "b2", fixed)).toEqual(["b2"]);
    expect(dragBodies(bodies, [], "b1", fixed)).toEqual([]);
    expect(dragBodies(bodies, ["body:b1", "body:b2"], "b1", new Set(["b1", "b2"]))).toEqual([]);
  });
});

describe("translateMatrix", () => {
  it("translates in world space, including a body that already has a placement", () => {
    const m = translateMatrix(undefined, 1, 2, 3);
    expect(m[12]).toBe(1);
    expect(m[13]).toBe(2);
    expect(m[14]).toBe(3);
    expect(m[0]).toBe(1);
    const again = translateMatrix(m, 4, 0, 0);
    expect(again[12]).toBe(5);
    expect(m[12]).toBe(1);
  });
});

describe("rayPlane", () => {
  it("hits a plane in front of the ray and misses a parallel one", () => {
    expect(rayPlane([0, 0, 10], [0, 0, -1], [0, 0, 0], [0, 0, 1])).toEqual([0, 0, 0]);
    expect(rayPlane([0, 0, 10], [1, 0, 0], [0, 0, 0], [0, 0, 1])).toBeNull();
    expect(rayPlane([0, 0, 10], [0, 0, 1], [0, 0, 0], [0, 0, 1])).toBeNull();
  });
});

describe("moveExprs", () => {
  it("writes kernel expressions", () => {
    expect(moveExprs(12.5, 0, -3)).toEqual({ dx: "12.50 mm", dy: "0.00 mm", dz: "-3.00 mm" });
  });
});
