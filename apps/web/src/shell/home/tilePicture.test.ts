import { describe, expect, it } from "vitest";
import { frameOf } from "./tilePicture";

const W = 240, H = 150;
/** A picture with these rectangles opaque: [x, y, width, height]. */
const picture = (...rects: [number, number, number, number][]) => {
  const p = new Uint8ClampedArray(W * H * 4);
  for (const [x, y, w, h] of rects) for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) p[(j * W + i) * 4 + 3] = 255;
  return p;
};
const floor: [number, number, number, number][] = [[0, 40, W, 2], [0, 90, W, 1], [60, 0, 2, H], [150, 0, 3, H]];

describe("the part of a design's picture its tile shows", () => {
  it("is nothing when only the floor's lines are in it", () => {
    expect(frameOf(picture(...floor), W, H, 1.5)).toBeNull();
    expect(frameOf(picture(), W, H, 1.5)).toBeNull();
  });

  it("is the design with room round it, at the tile's shape", () => {
    const f = frameOf(picture(...floor, [90, 50, 60, 60]), W, H, 1.5)!;
    expect(f.w / f.h).toBeCloseTo(1.5);
    // Within what a line that touches the design adds to it.
    expect(Math.abs(f.x + f.w / 2 - 120)).toBeLessThan(3);
    expect(Math.abs(f.y + f.h / 2 - 80)).toBeLessThan(3);
    expect(f.h).toBeGreaterThan(60);
    expect(f.h).toBeLessThan(90);
  });

  it("does not blow a speck up", () => {
    expect(frameOf(picture([100, 60, 14, 14]), W, H, 1.5)!.h).toBeCloseTo(H / 2.6);
  });

  it("shows a picture that has its own background whole", () => {
    expect(frameOf(picture([0, 0, W, H]), W, H, 1.5)).toEqual({ x: 7.5, y: 0, w: 225, h: 150 });
  });
});
