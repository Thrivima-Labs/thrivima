import { describe, expect, it } from "vitest";
import { alignedComplete, alignedCorner, roles, stepCorner, steppedComplete } from "./cutLine";
import type { P2 } from "./model";

describe("stepped cutting lines", () => {
  it("snaps the first segment level, then each corner along or across it", () => {
    const first = stepCorner([[0, 0]], [50, 1.5]);
    expect(first.point).toEqual([50, 0]);
    expect(first.snapped).toContain("level");
    // Mostly across: a jog, square to the cut.
    const jog = stepCorner([[0, 0], [50, 0]], [52, 18]);
    expect(jog.point).toEqual([50, 18]);
    expect(jog.snapped).toEqual(["across"]);
    // Mostly along: the next cut, parallel to the first.
    const cut = stepCorner([[0, 0], [50, 0], [50, 18]], [90, 21]);
    expect(cut.point).toEqual([90, 18]);
  });

  it("lets a jog end on a hole centre so the next cut passes through it", () => {
    const s = stepCorner([[0, 0], [50, 0]], [51, 19], { anchors: [[70, 20]] });
    expect(s.point).toEqual([50, 20]);
    expect(s.snapped).toContain("through a centre");
  });

  it("is complete once it ends on a cut after a jog", () => {
    const path: P2[] = [[0, 0], [50, 0], [50, 18], [90, 18]];
    expect(roles(path)).toEqual([true, false, true]);
    expect(steppedComplete(path)).toBe(true);
    expect(steppedComplete(path.slice(0, 3))).toBe(false);
    expect(steppedComplete([[0, 0], [50, 0], [90, 0]])).toBe(false);
  });
});

describe("aligned cutting lines", () => {
  it("puts the centre on a hole and turns the second arm through another", () => {
    const c = alignedCorner([[-40, 0]], [0.8, -0.5], { anchors: [[0, 0], [30, 30]] });
    expect(c.point).toEqual([0, 0]);
    const arm = alignedCorner([[-40, 0], [0, 0]], [40, 42], { anchors: [[0, 0], [30, 30]] });
    const r = Math.hypot(40, 42);
    expect(arm.point[0]).toBeCloseTo(r / Math.SQRT2, 6);
    expect(arm.point[1]).toBeCloseTo(r / Math.SQRT2, 6);
    expect(arm.snapped).toEqual(["through a centre"]);
  });

  it("needs three corners that are not in line", () => {
    expect(alignedComplete([[-40, 0], [0, 0], [30, 30]])).toBe(true);
    expect(alignedComplete([[-40, 0], [0, 0], [30, 0]])).toBe(false);
    expect(alignedComplete([[-40, 0], [0, 0]])).toBe(false);
  });
});
