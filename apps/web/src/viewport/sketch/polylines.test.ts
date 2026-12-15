import * as THREE from "three";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { describe, expect, it } from "vitest";
import { miterVertexShader, neighbourAttributes, PolylineBatch } from "./polylines";

const style = { color: new THREE.Color(1, 1, 1), opacity: 0.6, width: 2, dashed: false, depthTest: false, halo: null, hiddenOpacity: 0 };
const STRIDE = 16;

/** Join flags (start, end) per segment of a batch. */
const joins = (b: PolylineBatch) => {
  const d = b.segmentData();
  const out: [number, number][] = [];
  for (let o = 0; o < d.length; o += STRIDE) out.push([d[o + 12], d[o + 13]]);
  return out;
};

describe("mitred polyline joins", () => {
  it("patch the current LineMaterial vertex shader", () => {
    const vs = miterVertexShader(new LineMaterial().vertexShader);
    expect(vs).not.toBeNull();
    expect(vs).toContain("attribute vec3 instancePrev;");
    expect(vs).toContain("offset = ( bis / bl ) / m;");
    expect(miterVertexShader("void main() {}")).toBeNull();
  });

  it("join the inside of a polyline and close a loop", () => {
    const b = new PolylineBatch(style, () => 1);
    b.begin();
    b.add([[0, 0], [1, 0], [1, 1]]);
    b.add([[5, 5], [6, 5], [6, 6], [5, 5]]);
    b.end();
    expect(joins(b)).toEqual([
      [0, 1], [1, 0], // open: the free ends keep their caps
      [1, 1], [1, 1], [1, 1], // closed: every end joined
    ]);
  });

  it("join polylines that meet end to end, but not at junctions of three", () => {
    const b = new PolylineBatch(style, () => 1);
    b.begin();
    b.add([[0, 0], [1, 0]]);
    b.add([[1, 0], [1, 1]]);
    b.end();
    expect(joins(b)).toEqual([[0, 1], [1, 0]]);
    b.begin();
    b.add([[0, 0], [1, 0]]);
    b.add([[1, 0], [1, 1]]);
    b.add([[1, 0], [2, 0]]);
    b.end();
    expect(joins(b)).toEqual([[0, 0], [0, 0], [0, 0]]);
  });

  it("skip repeated points and keep dash distances along the polyline", () => {
    const b = new PolylineBatch(style, () => 1);
    b.begin();
    b.add([[0, 0], [3, 4], [3, 4], [3, 8]]);
    b.end();
    const d = b.segmentData();
    expect(b.segments).toBe(2);
    expect([d[14], d[15], d[STRIDE + 14], d[STRIDE + 15]]).toEqual([0, 5, 5, 9]);
  });

  it("redraw without growing while the segment count holds", () => {
    const b = new PolylineBatch(style, () => 1);
    const ring = (r: number) => Array.from({ length: 97 }, (_, k) => [r * Math.cos((k / 96) * 2 * Math.PI), r * Math.sin((k / 96) * 2 * Math.PI)] as [number, number]);
    b.begin();
    b.add(ring(1));
    b.end();
    const geometry = b.line.geometry;
    const capacity = b.capacity;
    for (let i = 2; i < 30; i++) {
      b.begin();
      b.add(ring(i));
      b.end();
    }
    expect(b.line.geometry).toBe(geometry);
    expect(b.capacity).toBe(capacity);
    expect(b.line.geometry.instanceCount).toBe(96);
    expect(b.line.geometry.boundingBox!.max.x).toBeCloseTo(29);
  });

  it("finds the neighbours of segment soup (model edges)", () => {
    // Two segments of a polyline, and a third that only touches the junction of three at (1, 0).
    const n = neighbourAttributes([0, 0, 0, 1, 0, 0, 1, 0, 0, 2, 1, 0]);
    expect(Array.from(n.subarray(0, 8))).toEqual([0, 0, 0, 2, 1, 0, 0, 1]);
    expect(Array.from(n.subarray(8, 16))).toEqual([0, 0, 0, 0, 0, 0, 1, 0]);
  });
});
