import { describe, expect, it } from "vitest";
import { checkCoins, coinWord, type Coins, costText, jobSize, lowOnCoins, parseCoins, priceOf, usedText } from "./coins";

const coins: Coins = { left: 46, total: 50, period: "month", resets_at: 1, today_left: 12, today_total: 12, today_resets_at: 1, fixed: false, prices: { small: 2, medium: 5, large: 12, picture: 4, talk: 30 } };

describe("jobSize", () => {
  it("prices a new design as medium, and a change to one as small", () => {
    for (const t of ["A phone stand tilted 15°", "make a pen", "A round pen holder, 80 mm wide and 100 mm tall, with 3 mm walls", "A wall hook for a coat, with two screw holes"]) expect(jobSize(t, { empty: true }), t).toBe("medium");
    for (const t of ["Make it bigger", "Round the edges", "make the holes 5 mm and move them 2 mm out"]) expect(jobSize(t, { empty: false }), t).toBe("small");
  });

  it("prices things of many parts, long requests and pictures as large", () => {
    expect(jobSize("a racing car", { empty: true })).toBe("large");
    expect(jobSize("robot arm", { empty: true })).toBe("large");
    expect(jobSize("a box ".repeat(40), { empty: true })).toBe("large");
    expect(jobSize("make this", { empty: true, attachments: 1 })).toBe("large");
    expect(jobSize("make this", { empty: false, attachments: 1 })).toBe("medium");
  });

  it("does not take a part of a word for a big thing, nor a car's part for a car in a finished design", () => {
    expect(jobSize("a card holder", { empty: true })).toBe("medium");
    expect(jobSize("make the car longer", { empty: false })).toBe("small");
  });

  it("prices starting over like a new design", () => {
    expect(jobSize("start again with a vase", { empty: false })).toBe("medium");
  });
});

describe("checkCoins", () => {
  it("says the price and whether it can be paid", () => {
    expect(checkCoins("a hook", coins, { empty: true })).toEqual({ size: "medium", price: 5, enough: true, short: 0 });
    expect(checkCoins("a racing car", { ...coins, left: 7 }, { empty: true })).toEqual({ size: "large", price: 12, enough: false, short: 5 });
    // The chosen model's own prices win over the default's.
    expect(checkCoins("a hook", coins, { empty: true }, { small: 1, medium: 9, large: 20 })?.price).toBe(9);
  });

  it("is silent with nothing typed, or without coins", () => {
    expect(checkCoins("  ", coins, { empty: true })).toBeNull();
    expect(checkCoins("a hook", null, { empty: true })).toBeNull();
  });
});

describe("words", () => {
  it("says a maximum, or an exact price for a guest", () => {
    expect(costText(5, false)).toBe("Up to 5 coins");
    expect(costText(1, true)).toBe("1 coin");
    expect(coinWord(1200)).toBe("1,200 coins");
    expect(usedText({ used: 3, refunded: false })).toBe("Used 3 coins");
    expect(usedText({ used: 3, refunded: true })).toBe("Your coins came back");
  });

  it("knows when few are left", () => {
    expect(lowOnCoins(coins)).toBe(false);
    expect(lowOnCoins({ ...coins, left: 4 })).toBe(true);
    expect(priceOf("small", coins)).toBe(2);
  });
});

describe("parseCoins", () => {
  it("takes the server's answer and refuses a shape it does not know", () => {
    expect(parseCoins(coins)).toEqual({ ...coins, period_left: null, signup_total: null, signup_day: null, signup_month: null, signup_left: null, then_month: null });
    expect(parseCoins({ ...coins, period_left: 40, signup_total: 12, signup_day: 12, signup_month: 50 })).toMatchObject({ period_left: 40, signup_total: 12, signup_day: 12, signup_month: 50 });
    expect(parseCoins({ ...coins, left: -2 })?.left).toBe(0);
    // Coins that come once: what is theirs, also while a full Wi-Fi lets nobody use any; and there is no next time.
    const once = { left: 0, total: 50, period: "once", period_left: 45, resets_at: null, today_left: null, today_total: null, today_resets_at: null, fixed: true, prices: coins.prices, signup_total: 100 };
    expect(parseCoins(once)).toMatchObject({ left: 45, total: 50, period: "once", resets_at: 0, signup_total: 100 });
    expect(parseCoins({ ...once, period: "day" })?.left).toBe(0);
    for (const bad of [null, undefined, {}, { left: 3 }, { ...coins, prices: { small: 1 } }, { ...coins, left: "3" }]) expect(parseCoins(bad)).toBeNull();
  });
});
