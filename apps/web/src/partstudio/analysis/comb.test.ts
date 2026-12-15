import { describe, expect, it } from "vitest";
import { combSegments } from "./analysisLayer";

describe("curvature comb segments", () => {
  it("draws a tooth per point (length = scale × curvature along its direction) and the outline through the tips", () => {
    const { teeth, outline } = combSegments([{ points: [0, 0, 0, 10, 0, 0, 20, 0, 0], dirs: [0, 0, 1, 0, 0, 1, 0, 0, 1], k: [0.1, 0.2, -0.1] }], 10);
    expect([...teeth]).toEqual([0, 0, 0, 0, 0, 1, 10, 0, 0, 10, 0, 2, 20, 0, 0, 20, 0, -1]);
    // Two outline segments: tip 0 → tip 1 → tip 2 (a concave stretch dips below the curve).
    expect([...outline]).toEqual([0, 0, 1, 10, 0, 2, 10, 0, 2, 20, 0, -1]);
  });

  it("does not join separate combs (a face's iso-curves, or the pieces a hole cut)", () => {
    const one = { points: [0, 0, 0, 1, 0, 0], dirs: [0, 1, 0, 0, 1, 0], k: [1, 1] };
    const { teeth, outline } = combSegments([one, { ...one, points: [5, 0, 0, 6, 0, 0] }], 1);
    expect(teeth.length).toBe(4 * 6);
    expect(outline.length).toBe(2 * 6);
  });
});
