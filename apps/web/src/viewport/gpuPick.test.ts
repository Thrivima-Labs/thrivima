import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { faceAttribute, trianglesOf } from "./gpuPick";

describe("faceAttribute", () => {
  it("gives each vertex the index of the face whose triangles use it", () => {
    // Two faces of two triangles each, with their own vertices (as kernel meshes have).
    const index = [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7];
    const a = faceAttribute(9, index, [{ start: 0, count: 6 }, { start: 6, count: 6 }]);
    expect([...a]).toEqual([0, 0, 0, 0, 1, 1, 1, 1, -1]);
  });
  it("marks every vertex -1 for a mesh without faces", () => {
    expect([...faceAttribute(3, null, undefined)]).toEqual([-1, -1, -1]);
  });
});

describe("trianglesOf", () => {
  it("counts indexed and plain meshes", () => {
    expect(trianglesOf(new THREE.BoxGeometry())).toBe(12);
    expect(trianglesOf(new THREE.BoxGeometry().toNonIndexed())).toBe(12);
  });
});
