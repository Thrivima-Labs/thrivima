import { describe, expect, it } from "vitest";
import { planeBasis, planeFrameExtents, projectPointOnPlane, sectionSlideDelta, snapSectionOffset } from "./sectionGizmo";
import type { CutPlane } from "./section";

describe("sectionGizmo math", () => {
  const zPlane: CutPlane = { normal: [0, 0, 1], constant: 10 };

  it("projects any 3D point orthogonally onto the cutting plane", () => {
    expect(projectPointOnPlane([4, -3, 25], zPlane)).toEqual([4, -3, 10]);
    expect(projectPointOnPlane([0, 0, -5], zPlane)).toEqual([0, 0, 10]);
    const diag: CutPlane = { normal: [Math.SQRT1_2, Math.SQRT1_2, 0], constant: Math.SQRT2 };
    const p = projectPointOnPlane([0, 0, 7], diag);
    expect(p[0]).toBeCloseTo(1);
    expect(p[1]).toBeCloseTo(1);
    expect(p[2]).toBeCloseTo(7);
  });

  it("builds an orthonormal (u, v) basis perpendicular to any unit normal", () => {
    for (const n of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1], [0.6, 0.8, 0], [1 / Math.sqrt(3), 1 / Math.sqrt(3), 1 / Math.sqrt(3)]] as const) {
      const { u, v } = planeBasis(n);
      const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      expect(Math.hypot(...u)).toBeCloseTo(1);
      expect(Math.hypot(...v)).toBeCloseTo(1);
      expect(dot(u, n)).toBeCloseTo(0);
      expect(dot(v, n)).toBeCloseTo(0);
      expect(dot(u, v)).toBeCloseTo(0);
    }
  });

  it("converts screen drag pixels to mm along the projected arrow direction, with horizontal fallback when head-on", () => {
    // Arrow points right at 4 px/mm (mmPerPx = 0.25)
    expect(sectionSlideDelta(20, 0, { x: 4, y: 0 }, 0.25)).toBeCloseTo(5);
    expect(sectionSlideDelta(-12, 0, { x: 4, y: 0 }, 0.25)).toBeCloseTo(-3);
    // Drag perpendicular to the arrow yields 0 mm
    expect(sectionSlideDelta(0, 30, { x: 4, y: 0 }, 0.25)).toBeCloseTo(0);
    // Arrow pointing straight at camera (pxPerMm nearly zero): falls back to dx * mmPerPx
    expect(sectionSlideDelta(20, 15, { x: 0.01, y: 0.01 }, 0.5)).toBeCloseTo(10);
    expect(sectionSlideDelta(-10, 5, null, 0.5)).toBeCloseTo(-5);
  });

  it("snaps dragged offsets by zoom level and uses 0.1 mm when Shift (fine) is held", () => {
    expect(snapSectionOffset(12.34, 0.5, false)).toBe(12.5);
    expect(snapSectionOffset(12.34, 3.0, false)).toBe(12);
    expect(snapSectionOffset(12.34, 0.2, false)).toBe(12.3);
    expect(snapSectionOffset(12.34, 3.0, true)).toBe(12.3);
    expect(Object.is(snapSectionOffset(-0.01, 0.5, false), -0)).toBe(false);
  });

  it("frames visible bounds cleanly and places the arrow on the picked face anchor", () => {
    const bounds = { min: [0, 0, 0] as [number, number, number], max: [40, 20, 10] as [number, number, number] };
    // Without explicit anchor: arrow anchors at bounds center projected onto z = 10
    const axisFrame = planeFrameExtents(zPlane, null, bounds);
    expect(axisFrame.arrowAnchor).toEqual([20, 10, 10]);
    expect(Math.max(axisFrame.halfU, axisFrame.halfV)).toBeGreaterThan(20);
    expect(Math.min(axisFrame.halfU, axisFrame.halfV)).toBeGreaterThan(10);

    // With picked face anchor at [35, 15, 10]: arrow sits right on that picked face point
    const faceFrame = planeFrameExtents(zPlane, [35, 15, 10], bounds);
    expect(faceFrame.arrowAnchor).toEqual([35, 15, 10]);
  });
});
