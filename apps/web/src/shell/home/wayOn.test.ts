import { describe, expect, it } from "vitest";
import type { CoinCheck } from "../../ai/coins";
import { limitWords } from "../../ai/limitWords";
import { type Allowance, type LimitInfo } from "../../ai/platform";
import { wayOn } from "./wayOn";

const now = Date.UTC(2026, 11, 10, 6);
const has = (refusal: object | null, coins = true): Allowance => ({ tier: "guest", metered: true, paused: false, state: "ok", refusal, coins: coins ? { left: 10 } : null }) as unknown as Allowance;
const enough = { enough: true } as CoinCheck;
const at = (refusal: object | null, more: { check?: CoinCheck | null; tries?: number | null; coins?: boolean } = {}) =>
  wayOn("a box", { allowance: has(refusal, more.coins), check: more.check === undefined ? enough : more.check, tries: more.tries ?? null, now });

describe("the button under the home's words", () => {
  it("makes it when the server would take it", () => {
    expect(at(null)).toEqual({ action: "make", why: null });
  });

  it("says why not before anything is made, in the words a design's box uses, with the one way on", () => {
    const budget = { kind: "guest_budget", message: "m", tier: "guest", signup: true };
    expect(at(budget)).toEqual({ action: "signup", why: limitWords({ ...budget } as LimitInfo, { now }).text });
    expect(at({ kind: "monthly", message: "m", tier: "plus" }).action).toBe("coins");
    expect(at({ kind: "paused", message: "m" }).action).toBe("retry");
    expect(at({ kind: "busy", message: "m" }).action).toBe("retry");
    // Without coins there is nothing to get: no button at all.
    expect(at({ kind: "monthly", message: "m", tier: "plus" }, { coins: false }).action).toBeNull();
  });

  it("says nothing while the box is empty, or once the limit is over", () => {
    const over = { kind: "guest_budget", message: "m", tier: "guest", signup: true, resets_at: now - 1 };
    expect(at(over)).toEqual({ action: "make", why: null });
    expect(wayOn("  ", { allowance: has({ kind: "paused", message: "m" }), check: null, tries: null, now })).toEqual({ action: "make", why: null });
  });

  it("leaves too few coins to the price beside the button, and the human check to the design", () => {
    expect(at({ kind: "coins", message: "m", needed: 5, left: 1 }, { check: { enough: false } as CoinCheck })).toEqual({ action: "coins", why: null });
    expect(at({ kind: "turnstile", message: "m" })).toEqual({ action: "make", why: null });
    expect(at(null, { check: null, tries: 0 })).toEqual({ action: "signup", why: null });
  });
});
