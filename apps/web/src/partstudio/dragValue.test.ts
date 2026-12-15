import { describe, expect, it } from "vitest";
import { dragDelta, snapSigned, snapValue } from "./dragValue";

describe("dragging a value", () => {
  it("measures along the arrow as drawn", () => {
    // 4 px per mm to the right: 20 px right is 5 mm; 20 px down is nothing.
    expect(dragDelta(20, 0, { x: 4, y: 0 }, 0.25)).toBe(5);
    expect(dragDelta(0, 20, { x: 4, y: 0 }, 0.25)).toBe(0);
    // Against the arrow: shorter.
    expect(dragDelta(-8, 0, { x: 4, y: 0 }, 0.25)).toBe(-2);
  });
  it("follows the pointer sideways without a usable arrow", () => {
    expect(dragDelta(10, 5, null, 0.5)).toBe(5);
    expect(dragDelta(10, 5, { x: 0.1, y: 0.1 }, 0.5)).toBe(5);
  });
  it("snaps to a step that suits the zoom and stays positive", () => {
    expect(snapValue(12.34, 0.2, false)).toBe(12.5);
    expect(snapValue(12.34, 1, false)).toBe(12);
    expect(snapValue(12.34, 3, false)).toBe(10);
    expect(snapValue(12.34, 1, true)).toBe(12.3);
    expect(snapValue(-4, 1, false)).toBe(1);
  });
  it("reverses a signed depth that crosses its start plane", () => {
    expect(snapSigned(12.34, 1, false)).toEqual({ mm: 12, reversed: false });
    expect(snapSigned(-7.6, 1, false)).toEqual({ mm: 8, reversed: true });
    // Right at the plane it keeps the smallest step, so the arrow never vanishes.
    expect(snapSigned(-0.2, 1, false)).toEqual({ mm: 1, reversed: true });
  });
});
