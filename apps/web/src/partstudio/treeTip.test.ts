import { describe, expect, it } from "vitest";
import { TREE_TIP_DELAY, TREE_TIP_REPEAT_MS, TreeTipTimer, type TipClock } from "./treeTip";

function fakeClock() {
  let t = 0;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const clock: TipClock = {
    set: (fn, ms) => (timers.set(++seq, { at: t + ms, fn }), seq),
    clear: (h) => void timers.delete(h as number),
    now: () => t,
  };
  const advance = (ms: number) => {
    t += ms;
    for (const [id, x] of [...timers].sort((a, b) => a[1].at - b[1].at)) {
      if (x.at <= t) {
        timers.delete(id);
        x.fn();
      }
    }
  };
  return { clock, advance };
}

function setup() {
  const { clock, advance } = fakeClock();
  const log: (string | null)[] = [];
  const tip = new TreeTipTimer((k) => log.push(k), clock);
  return { tip, advance, log };
}

describe("tree hover card timing", () => {
  it("waits 450 ms on a row, not less", () => {
    const { tip, advance, log } = setup();
    tip.enter("feature:a");
    advance(TREE_TIP_DELAY - 1);
    expect(log).toEqual([]);
    advance(1);
    expect(log).toEqual(["feature:a"]);
  });

  it("never fires while the pointer crosses rows", () => {
    const { tip, advance, log } = setup();
    for (const k of ["feature:a", "feature:b", "feature:c", "feature:d"]) {
      tip.enter(k);
      advance(120);
      tip.leave(k);
    }
    advance(2000);
    expect(log).toEqual([]);
  });

  it("each new row waits again: no skip-delay chain down the tree", () => {
    const { tip, advance, log } = setup();
    tip.enter("feature:a");
    advance(TREE_TIP_DELAY);
    tip.leave("feature:a");
    tip.enter("feature:b");
    expect(log).toEqual(["feature:a", null]);
    advance(TREE_TIP_DELAY);
    expect(log).toEqual(["feature:a", null, "feature:b"]);
  });

  it("hides at once on leave, and comes back at once on the same row", () => {
    const { tip, advance, log } = setup();
    tip.enter("feature:a");
    advance(TREE_TIP_DELAY);
    tip.leave("feature:a");
    expect(log.at(-1)).toBeNull();
    advance(300);
    tip.enter("feature:a");
    expect(log.at(-1)).toBe("feature:a");
  });

  it("waits again once the repeat window has passed, or after a press", () => {
    const { tip, advance, log } = setup();
    tip.enter("feature:a");
    advance(TREE_TIP_DELAY);
    tip.leave("feature:a");
    advance(TREE_TIP_REPEAT_MS);
    tip.enter("feature:a");
    expect(log.at(-1)).toBeNull();
    advance(TREE_TIP_DELAY);
    expect(log.at(-1)).toBe("feature:a");
    tip.dismiss();
    tip.enter("feature:a");
    expect(log.at(-1)).toBeNull();
  });

  it("opens at once on keyboard focus and closes on blur", () => {
    const { tip, log } = setup();
    tip.focus("feature:a");
    tip.focus("feature:b");
    tip.blur("feature:b");
    expect(log).toEqual(["feature:a", "feature:b", null]);
  });
});
