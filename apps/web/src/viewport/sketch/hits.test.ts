import { describe, expect, it } from "vitest";
import { inPoly, regionArea, segDist, segmentTouchesRect, smallestRegion } from "./hits";

const sq = (s: number, x = 0, y = 0): [number, number][] => [[x - s, y - s], [x + s, y - s], [x + s, y + s], [x - s, y + s]];

describe("sketch hit geometry", () => {
  it("measures distances to segments", () => {
    expect(segDist([5, 3], [0, 0], [10, 0])).toBe(3);
    expect(segDist([-4, 3], [0, 0], [10, 0])).toBe(5);
  });

  it("finds the smallest region around a point, outside holes", () => {
    const regions = [
      { id: "big", outer: sq(10), holes: [sq(1)] },
      { id: "small", outer: sq(2, 5, 5), holes: [] },
    ];
    const area = (r: (typeof regions)[number]) => regionArea(r.outer, r.holes);
    expect(smallestRegion([5, 5], regions, area)?.id).toBe("small");
    expect(smallestRegion([-5, -5], regions, area)?.id).toBe("big");
    expect(smallestRegion([0.5, 0], regions, area)).toBeNull();
    expect(inPoly([0, 0], sq(1))).toBe(true);
    expect(regionArea(sq(10), [sq(1)])).toBe(396);
  });

  it("tells whether a screen segment touches a rectangle", () => {
    const r = { left: 0, top: 0, right: 10, bottom: 10 };
    expect(segmentTouchesRect(r, -5, 5, 15, 5)).toBe(true);
    expect(segmentTouchesRect(r, -5, -5, -1, 20)).toBe(false);
    expect(segmentTouchesRect(r, 2, 2, 3, 3)).toBe(true);
    expect(segmentTouchesRect(r, -5, 15, 15, -5)).toBe(true);
  });
});
