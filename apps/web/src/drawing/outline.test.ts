import { describe, expect, it } from "vitest";
import { closesOutline, outlineOf } from "./outline";

describe("crop and broken-out outlines", () => {
  it("two corners span a rectangle, in either order", () => {
    expect(outlineOf([[10, 8], [2, 1]])).toEqual([[2, 1], [10, 1], [10, 8], [2, 8]]);
    // A line is not a region.
    expect(outlineOf([[0, 0], [0, 5]])).toBeNull();
    expect(outlineOf([[0, 0]])).toBeNull();
  });
  it("three or more corners make a polygon; a repeated last corner is dropped", () => {
    expect(outlineOf([[0, 0], [4, 0], [4, 3], [4, 3]])).toEqual([[0, 0], [4, 0], [4, 3]]);
    expect(outlineOf([[0, 0], [1, 1], [2, 2]])).toBeNull();
  });
  it("clicking the first corner closes the outline", () => {
    const c: [number, number][] = [[0, 0], [10, 0], [10, 10]];
    expect(closesOutline(c, [0.3, 0.2], 1)).toBe(true);
    expect(closesOutline(c, [3, 3], 1)).toBe(false);
    expect(closesOutline(c.slice(0, 2), [0, 0], 1)).toBe(false);
  });
});
