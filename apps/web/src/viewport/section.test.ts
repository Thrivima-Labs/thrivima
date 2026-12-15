import { describe, expect, it } from "vitest";
import {
  boxCutAway, capDepth, cutDistance, isCutAway, planarFace, rayPlane, sectionCuts, sectionDraw, sectionHides, sectionShape, sphereCut, unit, type CutPlane, type SectionView,
} from "./section";

/** Removes everything above z = 5. */
const top: CutPlane = { normal: [0, 0, 1], constant: 5 };
/** Removes everything with x > 2. */
const right: CutPlane = { normal: [1, 0, 0], constant: 2 };

describe("cut planes", () => {
  it("measure how far a point is into the removed half", () => {
    expect(cutDistance(top, [0, 0, 8])).toBeCloseTo(3);
    expect(cutDistance(top, [9, 9, 1])).toBeCloseTo(-4);
    expect(isCutAway([top], [0, 0, 5.1])).toBe(true);
    expect(isCutAway([top], [0, 0, 4.9])).toBe(false);
  });

  it("keep the rim of the cut: a point on the plane is not cut away", () => {
    expect(isCutAway([top], [3, 3, 5])).toBe(false);
    expect(isCutAway([top], [3, 3, 5 + 1e-6])).toBe(false);
  });

  it("cut away what any plane removes, so a second plane only removes more", () => {
    expect(isCutAway([top, right], [0, 0, 0])).toBe(false);
    expect(isCutAway([top, right], [3, 0, 0])).toBe(true);
    expect(isCutAway([top, right], [0, 0, 6])).toBe(true);
    expect(isCutAway([], [0, 0, 100])).toBe(false);
  });

  it("normalise a direction and refuse one without length", () => {
    expect(unit([0, 3, 4])).toEqual([0, 0.6, 0.8]);
    expect(unit([0, 0, 0])).toBeNull();
    expect(unit([NaN, 0, 1])).toBeNull();
  });

  it("find where a ray meets a plane, only in front of it", () => {
    expect(rayPlane([0, 0, 20], [0, 0, -1], top)).toBeCloseTo(15);
    expect(rayPlane([0, 0, 0], [0, 0, -1], top)).toBeNull();
    expect(rayPlane([0, 0, 20], [1, 0, 0], top)).toBeNull();
  });
});

describe("scope", () => {
  const all: SectionView = { planes: [top] };
  const some: SectionView = { planes: [top], bodies: ["a"] };

  it("cuts every body, or only the listed ones", () => {
    expect(sectionCuts(all, "a")).toBe(true);
    expect(sectionCuts(all, "b")).toBe(true);
    expect(sectionCuts(some, "a")).toBe(true);
    expect(sectionCuts(some, "b")).toBe(false);
    expect(sectionCuts(null, "a")).toBe(false);
    expect(sectionCuts({ planes: [] }, "a")).toBe(false);
  });

  it("hides a point only on a body the section cuts", () => {
    expect(sectionHides(some, "a", [0, 0, 9])).toBe(true);
    expect(sectionHides(some, "b", [0, 0, 9])).toBe(false);
    expect(sectionHides(some, "a", [0, 0, 1])).toBe(false);
    expect(sectionHides(undefined, "a", [0, 0, 9])).toBe(false);
  });
});

describe("whole bodies", () => {
  it("tells a sphere that is all cut away from one that is kept or crossed", () => {
    expect(sphereCut([top], [0, 0, 10], 2)).toBe(true);
    expect(sphereCut([top], [0, 0, 0], 2)).toBe(false);
    expect(sphereCut([top], [0, 0, 5], 2)).toBeNull();
    expect(sphereCut([top, right], [10, 0, 0], 1)).toBe(true);
  });

  it("counts a box as cut away only when one plane removes all of it", () => {
    expect(boxCutAway([top], [0, 0, 6], [1, 1, 9])).toBe(true);
    expect(boxCutAway([top], [0, 0, 4], [1, 1, 9])).toBe(false);
    expect(boxCutAway([top], [0, 0, 0], [1, 1, 4])).toBe(false);
    // Each plane removes part of it, neither all of it.
    expect(boxCutAway([top, right], [0, 0, 0], [4, 1, 9])).toBe(false);
  });
});

describe("the pick filter: the filled cut face", () => {
  // A 10 mm cube from the origin, seen from above; the section removes z > 5.
  const origin = [5, 5, 30], down = [0, 0, -1];
  const cube = [20, 30]; // in at z = 10, out at z = 0

  it("is hit where the ray leaves the removed half inside the body", () => {
    expect(capDepth([top], origin, down, cube)).toEqual({ depth: 25, plane: 0 });
  });

  it("is not there when the ray is outside the body at the plane", () => {
    // Past the cube's side: no crossings at all.
    expect(capDepth([top], [50, 5, 30], down, [])).toBeNull();
    // A cube wholly under the plane: the ray enters after the plane.
    expect(capDepth([top], origin, down, [27, 30])).toBeNull();
    // A cube wholly above it: entered and left before the plane.
    expect(capDepth([top], origin, down, [18, 22])).toBeNull();
  });

  it("is not seen from the kept side", () => {
    // From below, looking up: the bottom face is hit first, and the cap faces away.
    expect(capDepth([top], [5, 5, -20], [0, 0, 1], [20, 30])).toBeNull();
  });

  it("is hidden where a second plane cuts it away", () => {
    // x = 5 is right of x = 2: the second plane removes that part of the first one's cap.
    expect(capDepth([top, right], origin, down, cube)).toBeNull();
    expect(capDepth([top, right], [1, 5, 30], down, cube)).toEqual({ depth: 25, plane: 0 });
  });

  it("takes the nearest cap of several planes", () => {
    // Looking along -x from the right at z = 1: only the x plane's cap is met.
    expect(capDepth([top, right], [30, 5, 1], [-1, 0, 0], [20, 30])).toEqual({ depth: 28, plane: 1 });
  });
});

describe("what is drawn", () => {
  const view: SectionView = { planes: [top], cap: { color: "body", hatch: false, opacity: 1 }, ghost: 0.15 };
  const solid = { id: "a", opacity: 1, solid: true };

  it("leaves a body the section does not cut as it is", () => {
    expect(sectionDraw({ ...view, bodies: ["b"] }, solid)).toEqual({ clip: false, ghost: null, cap: null });
    expect(sectionDraw(null, solid)).toEqual({ clip: false, ghost: null, cap: null });
  });

  it("clips, caps and ghosts an opaque solid", () => {
    expect(sectionDraw(view, solid)).toEqual({ clip: true, ghost: 0.15, cap: 1 });
    expect(sectionDraw({ ...view, ghost: 0 }, solid).ghost).toBeNull();
    expect(sectionDraw({ ...view, cap: null }, solid).cap).toBeNull();
  });

  it("draws a translucent body once: its ghost is never more opaque than it is", () => {
    expect(sectionDraw(view, { ...solid, opacity: 0.1 })).toEqual({ clip: true, ghost: 0.1, cap: 0.1 });
    expect(sectionDraw(view, { ...solid, opacity: 0.3 })).toEqual({ clip: true, ghost: 0.15, cap: 0.3 });
    expect(sectionDraw({ ...view, cap: { color: "body", hatch: true, opacity: 0.5 } }, { ...solid, opacity: 0.5 }).cap).toBeCloseTo(0.25);
  });

  it("draws nothing extra for a hidden body, a sheet or a preview", () => {
    expect(sectionDraw(view, { ...solid, opacity: 0 })).toEqual({ clip: true, ghost: null, cap: null });
    expect(sectionDraw(view, { ...solid, solid: false })).toEqual({ clip: true, ghost: 0.15, cap: null });
    expect(sectionDraw(view, { ...solid, transient: true })).toEqual({ clip: true, ghost: null, cap: null });
  });

  it("keys a view by what its materials depend on, not by where the plane is", () => {
    const moved: SectionView = { ...view, planes: [{ normal: [0, 0, 1], constant: 9 }] };
    expect(sectionShape(moved)).toBe(sectionShape(view));
    expect(sectionShape({ ...view, ghost: 0 })).not.toBe(sectionShape(view));
    expect(sectionShape({ ...view, planes: [top, right] })).not.toBe(sectionShape(view));
    expect(sectionShape({ ...view, bodies: ["b", "a"] })).toBe(sectionShape({ ...view, bodies: ["a", "b"] }));
    expect(sectionShape(null)).toBe("");
  });
});

describe("picking a face as the plane", () => {
  // A unit square in z = 2 (two triangles), then a bent strip.
  const flat = { positions: [0, 0, 2, 1, 0, 2, 1, 1, 2, 0, 1, 2], indices: [0, 1, 2, 0, 2, 3] };

  it("takes a flat face's centroid and normal", () => {
    const f = planarFace(flat.positions, flat.indices, 0, 6)!;
    expect(f.normal).toEqual([0, 0, 1]);
    expect(f.origin[2]).toBeCloseTo(2);
  });

  it("refuses a face that is not flat", () => {
    const bent = { positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 2, 0, 1, 2, 1, 1], indices: [0, 1, 2, 1, 3, 4] };
    expect(planarFace(bent.positions, bent.indices, 0, 6)).toBeNull();
    expect(planarFace(flat.positions, flat.indices, 0, 0)).toBeNull();
  });

  it("places it where the instance is", () => {
    // Column-major: a quarter turn about X (y → z), then 10 mm along X.
    const m = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 10, 0, 0, 1];
    const f = planarFace(flat.positions, flat.indices, 0, 6, m)!;
    expect(f.normal[0]).toBeCloseTo(0);
    expect(f.normal[1]).toBeCloseTo(-1);
    expect(f.normal[2]).toBeCloseTo(0);
    expect(f.origin[0]).toBeGreaterThan(10);
    expect(f.origin[1]).toBeCloseTo(-2);
  });
});
