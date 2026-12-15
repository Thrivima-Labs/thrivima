import { describe, expect, it } from "vitest";
import { directionText, jointArrow, jointArrowPaths, jointMotion, measuredFrame, screenWinding, type AxisFrame } from "./jointDirection";
import type { Vec3 } from "./model";

/** Points of an SVG path ("M1 2L3 4…"), in order. */
const points = (d: string) => [...d.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));
/** The arc without its head: the path up to its second M. */
const arcOnly = (d: string) => d.slice(0, d.indexOf("M", 1));

/** Looking down -Z from above, screen y down, 2 px per mm, origin at (100, 100). */
const fromAbove = (p: Vec3) => ({ x: 100 + 2 * p[0], y: 100 - 2 * p[1] });
/** Looking along +Z from below (the other side): X still right, Y now down. */
const fromBelow = (p: Vec3) => ({ x: 100 + 2 * p[0], y: 100 + 2 * p[1] });
/** Looking along -Y (a front view): X right, Z up. */
const fromFront = (p: Vec3) => ({ x: 100 + 2 * p[0], y: 100 - 2 * p[2] });

const frame: AxisFrame = { origin: [0, 0, 0], x: [1, 0, 0], z: [0, 0, 1] };

describe("joint positive direction (R5F-29)", () => {
  it("knows which joints turn and which slide", () => {
    expect(jointMotion("revolute")).toEqual({ rotate: true, translate: false });
    expect(jointMotion("pin_slot")).toEqual({ rotate: true, translate: false });
    expect(jointMotion("slider")).toEqual({ rotate: false, translate: true });
    expect(jointMotion("cylindrical")).toEqual({ rotate: true, translate: true });
    expect(jointMotion("fastened")).toBeNull();
    expect(jointArrow("planar", frame, false)).toBeUndefined();
  });

  it("measures in A's frame, Z reversed by a flip", () => {
    expect(measuredFrame(frame, true).z).toEqual([-0, -0, -1]);
    expect(measuredFrame(frame, false)).toBe(frame);
  });

  it("draws a revolute's arrow counter-clockwise seen from the tip of +Z, and clockwise from behind", () => {
    const spec = jointArrow("revolute", frame, false)!;
    const above = jointArrowPaths(fromAbove, spec)!;
    expect(above.line).toBeUndefined();
    expect(screenWinding(points(arcOnly(above.arc!)))).toBeLessThan(0);
    const below = jointArrowPaths(fromBelow, spec)!;
    expect(screenWinding(points(arcOnly(below.arc!)))).toBeGreaterThan(0);
    // A flipped mate turns the other way.
    const flipped = jointArrowPaths(fromAbove, jointArrow("revolute", frame, true)!)!;
    expect(screenWinding(points(arcOnly(flipped.arc!)))).toBeGreaterThan(0);
  });

  it("sizes the arrows in pixels whatever the zoom, relative to the joint", () => {
    const spec = jointArrow("revolute", { ...frame, origin: [10, 5, 0] }, false)!;
    for (const zoom of [0.1, 2, 50]) {
      const pts = points(arcOnly(jointArrowPaths((p) => ({ x: 7 + zoom * p[0], y: 3 - zoom * p[1] }), spec)!.arc!));
      for (const p of pts) expect(Math.hypot(p.x, p.y)).toBeCloseTo(19, 0);
    }
  });

  it("draws a slider's arrow along +Z, past the marker, and none seen end-on", () => {
    const spec = jointArrow("slider", frame, false)!;
    const front = jointArrowPaths(fromFront, spec)!;
    expect(front.arc).toBeUndefined();
    const [a, b] = points(front.line!);
    // Screen y is down: +Z points up the screen.
    expect(a).toEqual({ x: 0, y: -15 });
    expect(b).toEqual({ x: 0, y: -40 });
    expect(jointArrowPaths(fromAbove, spec)!.line).toBeUndefined();
    const cyl = jointArrowPaths(fromFront, jointArrow("cylindrical", frame, false)!)!;
    expect(cyl.arc && cyl.line).toBeTruthy();
  });

  it("is null off screen", () => {
    expect(jointArrowPaths(() => null, jointArrow("revolute", frame, false)!)).toBeNull();
  });

  it("says the direction in words", () => {
    expect(directionText(true).short).toBe("+ turns counter-clockwise about Z");
    expect(directionText(false).short).toBe("+ slides along +Z");
    expect(directionText(true).long).toMatch(/right-hand rule/);
  });
});
