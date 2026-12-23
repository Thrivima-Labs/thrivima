import { afterEach, describe, expect, it, vi } from "vitest";
import type { Coins, CoinUse } from "../../ai/coins";
import { backNote, comesWords, coinNames, coinsPage, type CoinsAnswer, noteCoinName, rowsOf, usedWords } from "./coinsPage";

const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const now = at(2026, 12, 22, 15);
const guest = (left: number): Coins => ({ left, total: 10, period: "day", resets_at: at(2026, 12, 23, 5), fixed: true, prices: { small: 5, medium: 5, large: 5 } });
const account = (left: number, more: Partial<CoinsAnswer> = {}): CoinsAnswer => ({ left, total: 50, period: "month", resets_at: at(2027, 1, 1, 5), fixed: false, prices: { small: 2, medium: 5, large: 12 }, ...more });

describe("when coins come and when they were used", () => {
  it("counts days by the calendar, not in 24-hour steps, and never in hours or minutes", () => {
    expect(comesWords(at(2026, 12, 22, 23, 59), now)).toBe("later today");
    expect(comesWords(at(2026, 12, 23, 0, 1), now)).toBe("tomorrow morning");
    expect(comesWords(at(2026, 12, 23, 12), now)).toBe("tomorrow");
    expect(comesWords(at(2026, 12, 23, 23), at(2026, 12, 22, 0, 5))).toBe("tomorrow");
    expect(comesWords(at(2027, 1, 1, 5), now)).toBe("on 1 January");
    expect(comesWords(0, now)).toBe("soon");
  });
  it("says a past day the way people do", () => {
    expect(usedWords(at(2026, 12, 22, 0, 1), now)).toBe("Today");
    // A server's clock a little ahead of the phone's is still today.
    expect(usedWords(now + 60_000, now)).toBe("Today");
    expect(usedWords(at(2026, 12, 21, 23, 59), now)).toBe("Yesterday");
    expect(usedWords(at(2026, 12, 20), now)).toBe("20 December");
    // Beside coins that come once: no "Today".
    expect(usedWords(at(2026, 12, 22, 9, 5), now, true)).toMatch(/^9:05\sam$/i);
    expect(usedWords(at(2026, 12, 20), now, true)).toBe("20 December");
  });
});

const FREE = "Coins are free. There is nothing to pay.";

describe("the coins page", () => {
  it("first says that coins cost nothing, but not to someone who pays for a plan", () => {
    for (const c of [guest(10), guest(0), account(46)]) expect(coinsPage(c, now).lines[0]).toBe(FREE);
    expect(coinsPage(account(46), now, { paid: true }).lines).toEqual(["50 new coins on 1 January."]);
  });
  it("a guest: today's coins, one exact price, no 'up to'", () => {
    const p = coinsPage(guest(10), now);
    expect([p.left, p.of, p.share]).toEqual([10, "of 10 today", 1]);
    expect(p.lines).toEqual([FREE, "10 new coins tomorrow morning."]);
    expect(p.costs).toEqual([{ label: "Each design or change", cost: "5 coins" }]);
    expect(p.rules).not.toContain("You only pay for what it uses.");
    expect(p.rules).toContain("Coins left at the end of the day are not kept.");
  });
  it("an account: the month, and the most each size can cost", () => {
    const p = coinsPage(account(46), now);
    expect([p.left, p.of]).toEqual([46, "of 50 this month"]);
    expect(p.lines).toEqual([FREE, "50 new coins on 1 January."]);
    expect(p.costs.map((c) => `${c.label}: ${c.cost}`)).toEqual(["A small change: up to 2 coins", "A new design: up to 5 coins", "A big design, many parts: up to 12 coins"]);
    expect(p.rules[0]).toBe("You only pay for what it uses.");
  });
  it("speaks of plans and of buying only as far as they are there", () => {
    const said = (o: Parameters<typeof coinsPage>[2]) => {
      const p = coinsPage(account(0), now, o);
      return [p.lines[0], ...p.rules].join(" ");
    };
    expect(said({ sales: "open" })).toContain("You never pay unless you choose a plan.");
    expect(said({ sales: "open" })).not.toContain("coming later");
    expect(said({ sales: "later" })).toContain("Buying coins is coming later.");
    expect(said({ sales: "later" })).not.toMatch(/plan/i);
    for (const sales of ["none", null] as const) expect(said({ sales })).not.toMatch(/buy|plan|later/i);
    expect(said({ sales: "later", paid: true })).not.toMatch(/buy/i);
  });
  it("shows what costs nothing where the home has it", () => {
    expect(coinsPage(guest(0), now, { examples: true }).costs.at(-1)).toEqual({ label: "Ready-made designs", cost: "Always free" });
    expect(coinsPage(guest(0), now).costs).toHaveLength(1);
  });
  it("always says that a failure gives coins back and Undo does not", () => {
    for (const c of [guest(10), account(46)]) expect(coinsPage(c, now).rules).toEqual(expect.arrayContaining(["If nothing is made or changed, your coins come back.", "Undo does not give coins back."]));
  });
  it("few left: says what they are still enough for", () => {
    expect(coinsPage(account(3), now).lines[1]).toBe("That is enough for a small change.");
    expect(coinsPage(account(1), now).lines[1]).toBe("That is not enough for a change.");
    expect(coinsPage(guest(4), now).lines[1]).toBe("That is not enough for a change.");
  });
  it("none left: says whose they were and when more come", () => {
    expect(coinsPage(guest(0), now)).toMatchObject({ share: 0, lines: [FREE, "You've used today's coins.", "10 new coins tomorrow morning."] });
    expect(coinsPage(account(0), now).lines).toEqual([FREE, "You've used this month's coins.", "50 new coins on 1 January."]);
  });
  it("a day limit that bites: the number is today's, as in the header, and the month is said beside it", () => {
    const day = { today_left: 12, today_total: 15, today_resets_at: at(2026, 12, 23, 5) };
    const p = coinsPage(account(12, { ...day, period_left: 40 }), now);
    expect([p.left, p.of, p.share]).toEqual([12, "to use today", 0.8]);
    expect(p.lines).toEqual([FREE, "15 new coins tomorrow morning.", "You have 40 of 50 left this month."]);
    // An answer without the month's part still says today's.
    expect(coinsPage(account(12, day), now)).toMatchObject({ of: "to use today", lines: [FREE, "15 new coins tomorrow morning."] });
    // Tomorrow can't give more than the month has.
    expect(coinsPage(account(5, { ...day, today_left: 5, period_left: 8 }), now).lines[1]).toBe("8 new coins tomorrow morning.");
    expect(coinsPage(account(0, { ...day, today_left: 0, period_left: 40 }), now).lines[1]).toBe("You've used today's coins.");
  });
  it("a guest's coins that come once: how many, how long they stay, and never a day", () => {
    const once = (left: number): CoinsAnswer => ({ ...guest(left), total: 50, period: "once", resets_at: 0, period_left: left });
    const p = coinsPage(once(45), now);
    expect([p.left, p.of, p.share]).toEqual([45, "of 50 free coins", 0.9]);
    expect(p.lines).toEqual([FREE]);
    expect(p.rules).toContain("These coins stay until you use them.");
    expect(coinsPage(once(0), now).lines).toEqual([FREE, "You've used your 50 free coins."]);
    expect(coinsPage(once(45), now, { wait: "Too many people." }).lines).toEqual([FREE, "Too many people."]);
    for (const left of [0, 3, 45]) expect(JSON.stringify(coinsPage(once(left), now))).not.toMatch(/today|tomorrow|\bday\b|month|soon|new coins/i);
  });
  it("an account's coins for signing up: what comes after them, and no promise of the rest a second time", () => {
    const first = coinsPage(account(100, { total: 100, period: "once", resets_at: 0, period_left: 100, signup_left: 100, then_month: 50 }), now);
    expect([first.of, ...first.lines]).toEqual(["of 100 free coins", FREE, "After these, you get 50 coins a month."]);
    const joined = coinsPage(account(41, { total: 79, period_left: 79, signup_left: 29, today_left: 41, today_total: 41, today_resets_at: at(2026, 12, 23, 5) }), now);
    expect(joined).toMatchObject({ left: 41, lines: [FREE, "12 new coins tomorrow morning.", "You have 79 of 79 left this month."] });
    expect(coinsPage(account(0, { total: 50, period_left: 0, signup_left: 0 }), now).lines.at(-1)).toBe("50 new coins on 1 January.");
  });
  it("a day limit above what is left of the month says nothing about days", () => {
    expect(coinsPage(account(8, { today_left: 15, today_total: 15, today_resets_at: at(2026, 12, 23, 5), period_left: 8 }), now)).toMatchObject({ of: "of 50 this month", lines: [FREE, "50 new coins on 1 January."] });
    expect(coinsPage(account(46, { today_left: 46, today_total: 50 }), now).of).toBe("of 50 this month");
  });
});

describe("when coins stop coming back", () => {
  const resets = Date.UTC(2026, 11, 23);
  const back = (hoursAgo: number): CoinUse => ({ request: `b${hoursAgo}`, at: now - hoursAgo * 3_600_000, size: "medium", price: 5, used: 0, refunded: true, settled: true });
  it("says how often they came back today, only once the server has said that is all", () => {
    const five = [1, 2, 3, 4, 5].map(back);
    expect(backNote(null, five, now)).toBeNull();
    // Another that was paid for, and one that came back yesterday, are not counted.
    expect(backNote({ reason: "daily", resets_at: resets }, [...five, { ...back(6), refunded: false }, back(30)], now)).toBe("Coins came back 5 times today. More tomorrow morning.");
    // A guest's day gives back one.
    expect(backNote({ reason: "daily", resets_at: resets }, [back(1)], now)).toBe("Coins came back once today. More tomorrow morning.");
    // The list has not loaded: no number to say.
    expect(backNote({ reason: "daily", resets_at: resets }, [], now)).toBeNull();
  });
  it("does not blame one person for everyone on their Wi-Fi, and says when a month's are used up", () => {
    expect(backNote({ reason: "daily", shared: true, resets_at: resets }, [], now)).toBe("Coins came back as often as they can today on this Wi-Fi. More tomorrow morning.");
    expect(backNote({ reason: "monthly", resets_at: at(2027, 1, 1, 5) }, [], now)).toBe("Coins came back as often as they can this month. More on 1 January.");
  });
  it("has no time in it where coins come once", () => {
    const said = "Your coins came back as often as they can.";
    expect(backNote({ reason: "once" }, [], now)).toBe(said);
    expect(backNote({ reason: "daily", resets_at: now + 3600_000 }, [], now, true)).toBe(said);
    const { rules } = coinsPage(guest(5), now, { note: said, noMore: true });
    expect(rules).toContain(said);
    expect(rules).not.toContain("If nothing is made or changed, your coins come back.");
  });
  it("stands right under the promise it limits", () => {
    const { rules } = coinsPage(guest(5), now, { note: "Coins came back once today. More tomorrow morning." });
    expect(rules[rules.indexOf("If nothing is made or changed, your coins come back.") + 1]).toBe("Coins came back once today. More tomorrow morning.");
  });
});

describe("the last requests", () => {
  const use = (u: Partial<CoinUse>): CoinUse => ({ request: "r", at: now, size: "medium", price: 5, used: 3, refunded: false, settled: true, ...u });
  it("says what each took, what came back, and what has no number yet", () => {
    const rows = rowsOf([use({}), use({ request: "b", size: "small", used: 1 }), use({ request: "c", used: 0, refunded: true }), use({ request: "d", settled: false, used: 0 }), use({ request: "e", used: 0 })], now);
    expect(rowsOf([use({})], now, undefined, true)[0].when).not.toMatch(/today/i);
    expect(rows.map((r) => `${r.label} | ${r.took}`)).toEqual(["A new design | 3 coins", "A small change | 1 coin", "A new design | Came back", "A new design | Not done yet", "A new design | No coins used"]);
    expect(rows.map((r) => r.words)).toEqual([false, false, true, true, true]);
  });
  it("uses the design's name where this browser knows it", () => {
    expect(rowsOf([use({})], now, (id) => (id === "r" ? "Round pen holder" : undefined))[0].label).toBe("Round pen holder");
  });
});

describe("names kept in this browser", () => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  afterEach(() => store.clear());
  it("keeps the newest 60, and the last name of a request", () => {
    for (let i = 0; i < 70; i++) noteCoinName(`r${i}`, `Design ${i}`);
    noteCoinName("r69", "  Coat hook ");
    noteCoinName("", "nothing");
    const name = coinNames();
    expect([name("r69"), name("r10"), name("r9")]).toEqual(["Coat hook", "Design 10", undefined]);
  });
  it("reads past anything else found there", () => {
    store.set("graphicad.coinNames", '{"a":1}');
    expect(coinNames()("a")).toBeUndefined();
    store.set("graphicad.coinNames", '[["a","Box"],["b"],3]');
    expect(coinNames()("a")).toBe("Box");
  });
});
