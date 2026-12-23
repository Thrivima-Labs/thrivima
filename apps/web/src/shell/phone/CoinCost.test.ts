import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { checkCoins, type Coins } from "../../ai/coins";
import { type Allowance, resetPlatformForTests } from "../../ai/platform";
import { CoinCost, costLines } from "./CoinCost";

const coins = (over: Partial<Coins> = {}): Coins => ({ left: 46, total: 50, period: "month", resets_at: 0, fixed: false, prices: { small: 2, medium: 5, large: 12 }, ...over });
const have = (c: Coins | null) => resetPlatformForTests({ allowance: { tier: "free", metered: true, paused: false, state: "ok", coins: c } as Allowance });
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const html = (words: string, c: Coins | null) => {
  have(c);
  return renderToStaticMarkup(createElement(CoinCost, { check: checkCoins(words, c, { empty: true }), costId: "cost" }));
};

afterEach(() => resetPlatformForTests());

describe("the cost beside the button", () => {
  it("says the most it can cost and what there is", () => {
    const h = html("A box for my earphones", coins());
    expect(text(h)).toBe("Up to 5 coins . You have 46");
    expect(h).toContain('id="cost"');
    expect(h).not.toContain("is-short");
  });

  it("says a guest's price exactly", () => {
    expect(text(html("A box", coins({ fixed: true, left: 10, total: 10, period: "day", prices: { small: 5, medium: 5, large: 5 } })))).toBe("5 coins . You have 10");
  });

  it("says what is needed when there is not enough", () => {
    const h = html("A box", coins({ left: 3 }));
    // An account pays what it takes, and that is often less.
    expect(text(h)).toBe("This can take up to 5 coins . You have 3");
    expect(h).toContain("is-short");
    expect(text(html("A box", coins({ fixed: true, left: 3 })))).toBe("Needs 5 coins . You have 3");
  });

  it("shows nothing before there are words, or on a server without coins", () => {
    for (const h of [html("  ", coins()), html("A box", null)]) {
      expect(text(h)).toBe("");
      expect(h).not.toContain("tv-cost");
    }
  });

  it("counts one coin as one", () => {
    const one = coins({ left: 1, prices: { small: 1, medium: 1, large: 1 } });
    expect(costLines(checkCoins("A box", one, { empty: true })!, one)).toEqual(["Up to 1 coin", "You have 1"]);
  });
});
