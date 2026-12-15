import { describe, expect, it } from "vitest";
import { FrameGuard, GUARD_RECOVER_MS, GUARD_WINDOW, median, MAX_BUFFER_PIXELS, targetDpr } from "./quality";

describe("DPR policy (plan §3.12)", () => {
  it("draws at the screen's ratio, at most 2", () => {
    expect(targetDpr(1, 1440, 900)).toBe(1);
    expect(targetDpr(1.5, 1440, 900)).toBe(1.5);
    expect(targetDpr(3, 1440, 900)).toBe(2);
  });
  it("keeps the drawing buffer under about 8.3 megapixels", () => {
    const dpr = targetDpr(2, 2560, 1440);
    expect(2560 * 1440 * dpr * dpr).toBeLessThanOrEqual(MAX_BUFFER_PIXELS + 1);
    expect(dpr).toBeLessThan(2);
  });
  it("drops to 1 while degraded and never below 0.5", () => {
    expect(targetDpr(2, 1440, 900, true)).toBe(1);
    expect(targetDpr(2, 20000, 20000)).toBe(0.5);
  });
});

describe("60 fps guard (plan §3.12)", () => {
  it("degrades after a window of slow moving frames, and recovers after a second of stillness", () => {
    const g = new FrameGuard();
    let t = 0;
    let changed = false;
    for (let i = 0; i <= GUARD_WINDOW; i++) changed = g.frame((t += 33), true) || changed;
    expect(changed).toBe(true);
    expect(g.degraded).toBe(true);
    // Still, but not long enough.
    expect(g.frame((t += 500), false)).toBe(false);
    expect(g.degraded).toBe(true);
    expect(g.frame((t += GUARD_RECOVER_MS), false)).toBe(true);
    expect(g.degraded).toBe(false);
  });
  it("stays at full resolution when frames are fast", () => {
    const g = new FrameGuard();
    let t = 0;
    for (let i = 0; i < 200; i++) g.frame((t += 16.7), true);
    expect(g.degraded).toBe(false);
  });
  it("ignores the idle gap before a motion and short animations", () => {
    const g = new FrameGuard();
    let t = 0;
    // Ten short moves, each after a long pause: the pauses never count as frame times.
    for (let k = 0; k < 10; k++) {
      t += 5000;
      for (let i = 0; i < 18; i++) g.frame((t += 16), true);
    }
    expect(g.degraded).toBe(false);
  });
  it("takes the median, so one hitch does not trip it", () => {
    expect(median([1, 100, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    const g = new FrameGuard();
    let t = 0;
    for (let i = 0; i < GUARD_WINDOW * 2; i++) g.frame((t += i % 10 === 0 ? 200 : 16), true);
    expect(g.degraded).toBe(false);
  });
});
