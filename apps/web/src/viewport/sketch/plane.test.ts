import { describe, expect, it } from "vitest";
import { axisToken, sketchGridSpacing } from "./plane";

describe("the sketch-plane grid", () => {
  it("steps by decades and reports the finest lines at least half drawn", () => {
    // A decade fades in from 8 px cells to 80 px; it counts once it is more than half drawn.
    expect(sketchGridSpacing(0.03)).toBe(1); // 1 mm cells of 33 px
    expect(sketchGridSpacing(0.06)).toBe(10); // 1 mm cells of 17 px are still faint
    expect(sketchGridSpacing(0.1)).toBe(10);
    expect(sketchGridSpacing(0.003)).toBe(0.1);
    expect(sketchGridSpacing(0.3)).toBe(10);
    expect(sketchGridSpacing(3)).toBe(100);
  });

  it("a fixed spacing is drawn as set, and by its decades when zoomed out", () => {
    expect(sketchGridSpacing(0.003, 5)).toBe(5);
    expect(sketchGridSpacing(0.03, 5)).toBe(5);
    // Zoomed out, its decades as the adaptive grid steps them: 50 mm, then 5000 (500 still faint).
    expect(sketchGridSpacing(1, 5)).toBe(50);
    expect(sketchGridSpacing(30, 5)).toBe(5000);
    expect(sketchGridSpacing(0.03, 0)).toBe(1);
  });

  it("colours the plane's axes like the world axes they lie along", () => {
    expect(axisToken([1, 0, 0])).toBe("--axis-x");
    expect(axisToken([0, -1, 0])).toBe("--axis-y");
    expect(axisToken([0, 0, 1])).toBe("--axis-z");
    expect(axisToken([0.6, 0.8, 0])).toBe("--sk-reference");
  });
});
