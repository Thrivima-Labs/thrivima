/** The words and the closing rule of the phone's sheets (ActionSheet, MoreSheet, HelpSheet). */
import { describe, expect, it } from "vitest";
import type { Coins } from "../../ai/coins";
import { pullCloses } from "../../ui/components/ActionSheet";
import { helpAnswers } from "./HelpSheet";
import { signUpHint } from "./MoreSheet";

describe("letting go of a sheet", () => {
  it("closes on a long pull or a flick, not on a nudge", () => {
    expect(pullCloses(120, 0)).toBe(true);
    expect(pullCloses(30, 0.9)).toBe(true);
    expect(pullCloses(60, 0.1)).toBe(false);
    expect(pullCloses(6, 2)).toBe(false);
  });
});

describe("Help", () => {
  it("answers the six questions, without keys, commands or trade words", () => {
    for (const guest of [true, false]) {
      const all = helpAnswers({ coins: true, guest });
      expect(all).toHaveLength(6);
      for (const { q, a } of all) {
        expect(`${q} ${a}`).not.toMatch(/\b(key|Ctrl|F1|command|document|component|server|export|STL|mm)\b/i);
        expect(a.length).toBeLessThan(170);
      }
    }
  });
  it("leaves coins out where there are none, and tells a guest where their designs really are", () => {
    expect(helpAnswers({ coins: false, guest: true }).map((x) => x.q)).not.toContain("What are coins?");
    expect(helpAnswers({ coins: true, guest: true })[4].a).toContain("this phone only");
    expect(helpAnswers({ coins: true, guest: false })[4].a).not.toContain("only");
  });
  it("answers a teacher in three short sentences at most, and gives an address where coins are shared", () => {
    for (const coins of [true, false]) {
      const last = helpAnswers({ coins, guest: true }).at(-1)!;
      expect(last.q).toBe("Can my class use it?");
      expect(last.a.match(/\./g)!.length).toBeLessThanOrEqual(3);
      expect(!!last.write).toBe(coins);
      expect(/Wi-Fi/.test(last.a)).toBe(coins);
      expect(last.a).not.toMatch(/today|tomorrow|\bday\b/i);
    }
  });
  it("sends no pupil to sign up: the Terms are for people of 18 and over", () => {
    for (const coins of [true, false]) {
      const { a } = helpAnswers({ coins, guest: true }).at(-1)!;
      expect(a).toContain("Pupils use it as guests, without an account");
      expect(a).toContain("only the teacher signs up");
      expect(a).not.toMatch(/sign (in|up)\b/i);
    }
  });
});

describe("what signing up gives", () => {
  it("says a number only when the server has said it", () => {
    const coins = { left: 10, total: 10, period: "day", resets_at: 0, fixed: true, prices: { small: 5, medium: 5, large: 5 } } as Coins;
    expect(signUpHint(null)).not.toMatch(/\d|coin/);
    expect(signUpHint(coins)).not.toMatch(/\d|coin/);
    expect(signUpHint({ ...coins, signup_day: 12, signup_month: 50 } as Coins)).toBe("Your designs are kept, and you get 12 coins a day.");
    expect(signUpHint({ ...coins, period: "once", signup_total: 100, signup_day: 12, signup_month: 50 } as Coins)).toBe("Your designs are kept, and you get 100 free coins.");
  });
});
