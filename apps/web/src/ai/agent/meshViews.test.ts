import { describe, expect, it } from "vitest";
import { analyzeMeshBlueprint, applyRowMajorTransform, computeMeshesBbox, stlRebuildPrompt } from "./meshViews";

/** Build a watertight box [x0..x1] × [y0..y1] × [z0..z1] as a triangle mesh. */
function makeBoxMesh(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): { positions: Float32Array; indices: Uint32Array } {
  const positions = new Float32Array([
    x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, // bottom (0..3)
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1, // top (4..7)
  ]);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, // bottom (-Z)
    4, 5, 6, 4, 6, 7, // top (+Z)
    0, 1, 5, 0, 5, 4, // front (-Y)
    2, 3, 7, 2, 7, 6, // back (+Y)
    0, 4, 7, 0, 7, 3, // left (-X)
    1, 2, 6, 1, 6, 5, // right (+X)
  ]);
  return { positions, indices };
}

/** Build a vertical cylinder mesh centered at (cx, cy) with radius r, z in [z0, z1], nSeg facets. */
function makeCylinderMesh(cx: number, cy: number, r: number, z0: number, z1: number, nSeg = 32): { positions: Float32Array; indices: Uint32Array } {
  const pts: number[] = [cx, cy, z0, cx, cy, z1];
  for (let i = 0; i < nSeg; i++) {
    const a = (2 * Math.PI * i) / nSeg;
    pts.push(cx + r * Math.cos(a), cy + r * Math.sin(a), z0);
    pts.push(cx + r * Math.cos(a), cy + r * Math.sin(a), z1);
  }
  const idx: number[] = [];
  for (let i = 0; i < nSeg; i++) {
    const n = (i + 1) % nSeg;
    const b0 = 2 + 2 * i, t0 = b0 + 1;
    const b1 = 2 + 2 * n, t1 = b1 + 1;
    idx.push(0, b1, b0); // bottom
    idx.push(1, t0, t1); // top
    idx.push(b0, b1, t1, b0, t1, t0); // side
  }
  return { positions: new Float32Array(pts), indices: new Uint32Array(idx) };
}

describe("meshViews blueprint analyzer", () => {
  it("extracts exact bbox, volume, planar X/Y/Z levels, and rectangular slice from a prismatic box STL", () => {
    const { positions, indices } = makeBoxMesh(0, 60, 0, 40, 0, 10);
    const bp = analyzeMeshBlueprint(positions, indices);
    expect(bp.triangles).toBe(12);
    expect(bp.bbox_mm.size).toEqual([60, 40, 10]);
    expect(bp.volume_mm3).toBeCloseTo(24000, 0);
    expect(bp.planar_levels.Z.map((l) => l.coord_mm)).toEqual([0, 10]);
    expect(bp.planar_levels.X.map((l) => l.coord_mm)).toEqual([0, 60]);
    expect(bp.planar_levels.Y.map((l) => l.coord_mm)).toEqual([0, 40]);
    expect(bp.prismatic_score).toBeGreaterThan(0.95);
    expect(bp.organic_warning).toBeUndefined();
    expect(bp.slices_z.length).toBeGreaterThanOrEqual(1);
    expect(bp.slices_z[0].loops[0]).toMatchObject({ kind: "rectangle", role: "outer", size_mm: [60, 40] });
  });

  it("detects circular profile center and diameter from a faceted STL cylinder", () => {
    const { positions, indices } = makeCylinderMesh(15, -10, 6, 0, 20, 36);
    const bp = analyzeMeshBlueprint(positions, indices);
    expect(bp.bbox_mm.size[2]).toBeCloseTo(20, 1);
    expect(bp.detected_circles.length).toBeGreaterThanOrEqual(1);
    expect(bp.detected_circles[0].center_xy_mm[0]).toBeCloseTo(15, 1);
    expect(bp.detected_circles[0].center_xy_mm[1]).toBeCloseTo(-10, 1);
    expect(bp.detected_circles[0].diameter_mm).toBeCloseTo(12, 0);
  });

  it("formats a clear AI rebuild prompt referencing capture_mesh_views", () => {
    const p = stlRebuildPrompt("Motor_Bracket.stl");
    expect(p).toContain("capture_mesh_views");
    expect(p).toContain("Motor_Bracket (Parametric)");
    expect(p).toContain("deviation_analysis");
  });

  it("transforms and computes combined world bounding box across multi-part assemblies", () => {
    const { positions, indices } = makeBoxMesh(0, 20, 0, 10, 0, 5);
    const shifted = applyRowMajorTransform(positions, [1, 0, 0, 100, 0, 1, 0, -25, 0, 0, 1, 10, 0, 0, 0, 1]);
    expect(shifted[0]).toBeCloseTo(100, 4);
    expect(shifted[1]).toBeCloseTo(-25, 4);
    expect(shifted[2]).toBeCloseTo(10, 4);

    const bbox = computeMeshesBbox([
      { positions, indices, rgb: [31, 108, 104] },
      { positions, indices, rgb: [223, 165, 170], transform: [1, 0, 0, 50, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
    ]);
    expect(bbox.min).toEqual([0, 0, 0]);
    expect(bbox.max).toEqual([70, 10, 5]);
    expect(bbox.size).toEqual([70, 10, 5]);
    expect(bbox.triangles).toBe(24);
  });
});
