import { describe, expect, it } from "vitest";
import { placeIsland } from "./islandPlacement";

const canvas = { left: 0, top: 0, right: 800, bottom: 600 };
const size = { width: 120, height: 40 };

describe("placeIsland", () => {
  it("centres a 'below' island under the point, 12 px away", () => {
    expect(placeIsland({ anchor: { x: 400, y: 300 }, size, boundary: canvas })).toEqual({ left: 340, top: 312, side: "below", flipped: false, anchorInside: true });
  });

  it("flips to the other side when there is no room, and only then", () => {
    const low = placeIsland({ anchor: { x: 400, y: 580 }, size, boundary: canvas });
    expect(low).toMatchObject({ side: "above", flipped: true, top: 580 - 12 - 40 });
    const high = placeIsland({ anchor: { x: 400, y: 20 }, size, boundary: canvas, placement: "above" });
    expect(high).toMatchObject({ side: "below", flipped: true, top: 32 });
    // Neither side fits (a short canvas): keep the asked side and clamp.
    const squeezed = placeIsland({ anchor: { x: 400, y: 30 }, size, boundary: { left: 0, top: 0, right: 800, bottom: 60 } });
    expect(squeezed).toMatchObject({ side: "below", flipped: false, top: 60 - 8 - 40 });
  });

  it("keeps 8 px inside the boundary at the sides", () => {
    expect(placeIsland({ anchor: { x: 10, y: 300 }, size, boundary: canvas }).left).toBe(8);
    expect(placeIsland({ anchor: { x: 795, y: 300 }, size, boundary: canvas }).left).toBe(800 - 8 - 120);
  });

  it("puts a cursor readout in the asked quadrant and flips each axis on its own", () => {
    expect(placeIsland({ anchor: { x: 100, y: 100 }, size, boundary: canvas, placement: [1, 1] })).toMatchObject({ left: 112, top: 112, side: "offset", flipped: false });
    const corner = placeIsland({ anchor: { x: 760, y: 100 }, size, boundary: canvas, placement: [1, 1] });
    expect(corner).toMatchObject({ left: 760 - 12 - 120, top: 112, flipped: true });
  });

  it("places beside the point for right and left", () => {
    expect(placeIsland({ anchor: { x: 400, y: 300 }, size, boundary: canvas, placement: "right" })).toMatchObject({ left: 412, top: 280, side: "right" });
    expect(placeIsland({ anchor: { x: 760, y: 300 }, size, boundary: canvas, placement: "right" })).toMatchObject({ left: 760 - 12 - 120, side: "left", flipped: true });
  });

  it("covers the point for center, and reports an anchor outside the boundary", () => {
    expect(placeIsland({ anchor: { x: 400, y: 300 }, size, boundary: canvas, placement: "center" })).toMatchObject({ left: 340, top: 280, side: "center" });
    expect(placeIsland({ anchor: { x: 900, y: 300 }, size, boundary: canvas }).anchorInside).toBe(false);
  });

  it("respects a boundary that does not start at the origin", () => {
    const view = { left: 264, top: 84, right: 1136, bottom: 844 };
    expect(placeIsland({ anchor: { x: 270, y: 90 }, size, boundary: view, gap: 0, padding: 0 })).toMatchObject({ left: 264, top: 90 });
  });
});

describe("placeIsland avoid", () => {
  const boundary = { left: 0, top: 0, right: 800, bottom: 600 };
  // The ViewCube's slot in the top-right corner and the Views chip under it.
  const cube = { left: 668, top: 12, right: 788, bottom: 132 };
  const chip = { left: 680, top: 136, right: 788, bottom: 164 };
  const overlaps = (p: { left: number; top: number }, w: number, h: number, o: typeof cube) => p.left < o.right && p.left + w > o.left && p.top < o.bottom && p.top + h > o.top;

  it("leaves a box that covers nothing where it is", () => {
    const at = placeIsland({ anchor: { x: 300, y: 300 }, size: { width: 200, height: 80 }, boundary, avoid: [cube, chip] });
    expect(at).toMatchObject({ left: 200, top: 312 });
  });

  it("moves a value editor near the corner off the ViewCube and the Views chip", () => {
    const at = placeIsland({ anchor: { x: 700, y: 60 }, size: { width: 240, height: 90 }, boundary, avoid: [cube, chip] });
    expect(overlaps(at, 240, 90, cube)).toBe(false);
    expect(overlaps(at, 240, 90, chip)).toBe(false);
    expect(at.left + 240).toBeLessThanOrEqual(792);
  });

  it("takes the smallest move: left of the cube when the editor only clips its edge", () => {
    const at = placeIsland({ anchor: { x: 600, y: 40 }, size: { width: 200, height: 60 }, boundary, avoid: [cube] });
    expect(at.left + 200).toBeLessThanOrEqual(cube.left - 8);
    expect(at.top).toBe(52);
  });

  it("stays put when no move fits inside the boundary", () => {
    const tiny = { left: 0, top: 0, right: 140, bottom: 140 };
    const at = placeIsland({ anchor: { x: 70, y: 20 }, size: { width: 120, height: 100 }, boundary: tiny, avoid: [{ left: 10, top: 10, right: 130, bottom: 130 }] });
    expect(at).toMatchObject({ left: 10, top: 32 });
  });
});
