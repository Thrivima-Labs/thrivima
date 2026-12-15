import { describe, expect, it } from "vitest";
import { triangleBoundary } from "./topology";

// A unit square in two triangles, indexed: 0 (0,0) 1 (1,0) 2 (1,1) 3 (0,1).
const square = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0];
const squareIdx = [0, 1, 2, 0, 2, 3];

describe("triangleBoundary", () => {
  it("outlines a face as one closed loop, without its inner diagonal", () => {
    const loops = triangleBoundary(square, (t, k) => squareIdx[t * 3 + k], 0, 2);
    expect(loops).toHaveLength(1);
    expect(loops[0].closed).toBe(true);
    expect(loops[0].points.length / 3).toBe(4);
  });
  it("matches vertices by position, so unwelded triangles still give only the outline", () => {
    // The same square with every triangle owning its vertices (as a creased mesh has).
    const soup = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0];
    const loops = triangleBoundary(soup, (t, k) => t * 3 + k, 0, 2);
    expect(loops).toHaveLength(1);
    expect(loops[0].points.length / 3).toBe(4);
  });
  it("gives a face with a hole two loops", () => {
    // A 3x3 grid of unit squares without the centre one: an outer and an inner loop.
    const pts: number[] = [];
    const id = (x: number, y: number) => y * 4 + x;
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) pts.push(x, y, 0);
    const idx: number[] = [];
    for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) {
      if (x === 1 && y === 1) continue;
      idx.push(id(x, y), id(x + 1, y), id(x + 1, y + 1), id(x, y), id(x + 1, y + 1), id(x, y + 1));
    }
    const loops = triangleBoundary(pts, (t, k) => idx[t * 3 + k], 0, idx.length / 3);
    expect(loops.map((l) => l.points.length / 3).sort((a, b) => a - b)).toEqual([4, 12]);
    expect(loops.every((l) => l.closed)).toBe(true);
  });
  it("reads only the given triangle range", () => {
    // The first triangle alone is its own outline: three edges.
    const loops = triangleBoundary(square, (t, k) => squareIdx[t * 3 + k], 0, 1);
    expect(loops[0].points.length / 3).toBe(3);
  });
});
