import { describe, expect, it } from "vitest";
import { signUpOffer, signupCoins } from "./signupCoins";

describe("signupCoins", () => {
  it("reads what the server says an account gets, and nothing else", () => {
    expect(signupCoins({ tier: "guest", coins: { left: 10, total: 10, signup_total: 12, signup_day: 12, signup_month: 50 } })).toEqual({ day: 12, month: 50 });
    // A server that only knows the first day.
    expect(signupCoins({ coins: { signup_total: 12 } })).toEqual({ day: 12, month: null });
    // No share of a day: the first day has the whole month, and that is not what each day gets.
    expect(signupCoins({ coins: { signup_total: 50, signup_day: null, signup_month: 50 } })).toEqual({ day: null, month: 50 });
    // A server that does not count coins, a plan without a limit, and a page in place of an answer promise nothing.
    for (const a of [null, {}, { coins: null }, { coins: { total: 10 } }, { coins: { signup_total: 0 } }, { coins: { signup_total: 0, signup_day: 12, signup_month: 50 } }, { coins: { signup_total: "50" } }, { coins: { signup_total: null } }]) expect(signupCoins(a)).toBeNull();
  });
});

describe("signUpOffer", () => {
  it("says what an account has, never how much more that is", () => {
    const c = { day: 12, month: 50 };
    expect(signUpOffer(c)).toBe("Your designs are kept, and you get 12 coins a day.");
    expect(signUpOffer(c, { ask: true })).toBe("Sign up free. Your designs are kept, and you get 12 coins a day.");
    expect(signUpOffer(c, { ask: true, month: true })).toBe("Sign up free. Your designs are kept, and you get 12 coins a day. Up to 50 a month.");
    expect(signUpOffer({ day: 1, month: null }, { month: true })).toBe("Your designs are kept, and you get 1 coin a day.");
  });
  it("speaks of the month where the day has no share of its own", () => {
    for (const c of [{ day: null, month: 50 }, { day: 50, month: 50 }]) expect(signUpOffer(c, { month: true })).toBe("Your designs are kept, and you get 50 coins a month.");
  });
  it("says the coins that come once, and never a day; \"more\" only to who has none left", () => {
    const c = signupCoins({ coins: { period: "once", signup_total: 100, signup_day: 12, signup_month: 50 } });
    expect(c).toEqual({ once: 100, day: 12, month: 50 });
    expect(signUpOffer(c)).toBe("Your designs are kept, and you get 100 free coins.");
    expect(signUpOffer(c, { ask: true, month: true })).toBe("Sign up free. Your designs are kept, and you get 100 free coins. After that, 50 a month.");
    expect(signUpOffer(c, { ask: true, out: true })).toBe("Sign up free to get 100 more.");
  });
  it("promises no number that the server has not said", () => {
    expect(signUpOffer(null, { ask: true, month: true })).toBeNull();
  });
});
