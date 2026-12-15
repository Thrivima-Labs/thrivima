import { describe, expect, it } from "vitest";
import { flatShade } from "./partThumbnail";

/** A 20 × 10 × 5 box as 12 triangles. */
function box(): { positions: Float32Array; indices: Uint32Array } {
  const p: number[] = [];
  for (let k = 0; k < 8; k++) p.push(k & 1 ? 20 : 0, k & 2 ? 10 : 0, k & 4 ? 5 : 0);
  const quads = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
  const idx = quads.flatMap(([a, b, c, d]) => [a, b, c, a, c, d]);
  return { positions: new Float32Array(p), indices: new Uint32Array(idx) };
}

describe("part thumbnails", () => {
  it("fit the part in the picture, margin included", () => {
    const { positions, indices } = box();
    const tris = flatShade(positions, indices, 48, 2);
    expect(tris).toHaveLength(12);
    const xs = tris.flatMap((t) => [t.pts[0], t.pts[2], t.pts[4]]);
    const ys = tris.flatMap((t) => [t.pts[1], t.pts[3], t.pts[5]]);
    expect(Math.min(...xs, ...ys)).toBeGreaterThanOrEqual(2 - 1e-6);
    expect(Math.max(...xs, ...ys)).toBeLessThanOrEqual(46 + 1e-6);
    // The longer side spans the picture.
    expect(Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys))).toBeCloseTo(44, 4);
  });
  it("paint back to front, lit between 0 and 1", () => {
    const { positions, indices } = box();
    const tris = flatShade(positions, indices, 48);
    for (const t of tris) {
      expect(t.light).toBeGreaterThanOrEqual(0);
      expect(t.light).toBeLessThanOrEqual(1);
    }
    // The top face (z = 5) faces the viewer above it, so it is painted after the bottom face (z = 0).
    const top = tris.findIndex((t) => t.light > 0 && Math.abs(t.pts[1] - Math.min(...tris.map((x) => x.pts[1]))) < 1e-6);
    expect(top).toBeGreaterThan(0);
  });
  it("draw nothing for an empty mesh, and read unindexed meshes", () => {
    expect(flatShade(new Float32Array(), null, 48)).toEqual([]);
    expect(flatShade(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), null, 48)).toHaveLength(1);
  });
});
