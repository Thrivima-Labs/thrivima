import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/http";
import { meterText } from "./agent/PlatformLimit";
import { keySourceOf, modelChoices, pickModel, platformChoiceId, type KeyInventory } from "./modelChoices";
import { allowance, forgetPlatform, limitOf, platformModels, refreshPlatform, refundCoins, refundRefusal, refusalNow, resetPlatformForTests, resetText, tookRefusal, type Allowance, type PlatformModel } from "./platform";
import { DEFAULT_AI, PLATFORM_BASE, serverLends, type AiSettings } from "./settings";

const hydrogen: PlatformModel = { id: "pm_h", model: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", provider: "gemini", provider_label: "Gemini", family: "fast", free: false, default: true };
const claude: PlatformModel = { id: "pm_c", model: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", provider: "anthropic", provider_label: "Claude", family: "smart", free: false, default: false };
const inv = (platform: PlatformModel[]): KeyInventory => ({ account: null, policy: null, browser: {}, talkKey: false, serverGemini: false, platform });

describe("Thrivima's keys", () => {
  it("reads the server's limit refusals and nothing else", () => {
    const e = new ApiError(402, "You've used this month's AI allowance.", { error: { code: "payment_required", message: "You've used this month's AI allowance.", details: { kind: "monthly", tier: "free", resets_at: 1_800_000_000_000 } } });
    expect(limitOf(e)).toEqual({ kind: "monthly", message: "You've used this month's AI allowance.", tier: "free", resetsAt: 1_800_000_000_000, signup: false, shared: false });
    // Coins: what the request may cost and what is left; and whether a whole address used them up, not this guest.
    const coins = (details: object) => limitOf(new ApiError(402, "Not enough coins.", { error: { details } }));
    expect(coins({ kind: "coins", needed: 5, left: 3 })).toMatchObject({ kind: "coins", needed: 5, left: 3 });
    expect(coins({ kind: "quote", coins: 5 })).toMatchObject({ kind: "quote", needed: 5 });
    expect(coins({ kind: "guest_messages", tier: "guest", shared: true })).toMatchObject({ kind: "guest_messages", shared: true });
    // A plan refusal from elsewhere (no kind) and other errors are not AI limits.
    expect(limitOf(new ApiError(402, "plan", { error: { details: {} } }))).toBeNull();
    expect(limitOf(new ApiError(429, "slow down"))).toBeNull();
    expect(limitOf(new Error("x"))).toBeNull();
  });

  it("knows a long chat from a long file", () => {
    const long = (message: string) => limitOf(new ApiError(402, message, { error: { message, details: { kind: "too_long", tier: "free" } } }));
    expect(long("This chat has become too long to go on. Start a new one.")).not.toHaveProperty("files");
    expect(long("The attached files are too long for the Assistant to read. Attach less, or fewer pages.")).toMatchObject({ kind: "too_long", files: true });
  });

  it("knows before the words are sent that they would be refused, as the refusal itself would say it", () => {
    const now = Date.UTC(2026, 11, 10, 12);
    const a = (refusal: object | null | undefined, more: Partial<Allowance> = {}) => ({ tier: "guest", metered: true, paused: false, state: "ok", refusal, ...more }) as Allowance;
    const day = { kind: "guest_budget", message: "Today's free AI is used up.", tier: "guest", signup: true, resets_at: now + 3600_000 };
    expect(refusalNow(a(day), now)).toEqual(limitOf(new ApiError(402, "", { error: { message: day.message, details: day } })));
    expect(refusalNow(a({ kind: "paused", message: "Paused." }), now)).toMatchObject({ kind: "paused", message: "Paused." });
    // Over by now, nothing said, an older server.
    expect(refusalNow(a(day), now + 3600_000)).toBeNull();
    expect(refusalNow(a(null), now)).toBeNull();
    expect(refusalNow(a(undefined), now)).toBeNull();
    expect(refusalNow(null, now)).toBeNull();
    // The price beside the button says this one, for the very words in the box.
    const few = { kind: "coins", message: "Not enough coins.", needed: 2, left: 1 };
    expect(refusalNow(a(few, { coins: { left: 1 } as Allowance["coins"] }), now)).toBeNull();
    expect(refusalNow(a(few), now)).toMatchObject({ kind: "coins", needed: 2, left: 1 });
  });

  it("takes a refusal's word at once: the number, the box and the card say the same", async () => {
    const at = Date.now() + 3600_000;
    const has = (coins: object, tier = "guest") => ({ tier, metered: true, paused: false, state: "ok", coins: { left: 45, total: 50, period: "once", period_left: 45, resets_at: 0, fixed: true, prices: { small: 5, medium: 5, large: 5 }, ...coins } }) as Allowance;
    // The server is slow to say it again: what is on screen can't wait for it.
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    const after = (a: Allowance, details: object) => {
      resetPlatformForTests({ allowance: a });
      tookRefusal(limitOf(new ApiError(402, "", { error: { message: "m", details } }))!);
      return [allowance()!.coins!.left, refusalNow()?.kind];
    };
    try {
      expect(after(has({}), { kind: "guest_messages", tier: "guest", signup: true, period: "once" })).toEqual([0, "guest_messages"]);
      expect(refusalNow()).toMatchObject({ once: true, signup: true });
      // Others used up the day: these are still theirs.
      expect(after(has({}), { kind: "guest_messages", tier: "guest", signup: true, shared: true, resets_at: at })).toEqual([45, "guest_messages"]);
      expect(after(has({}), { kind: "guest_budget", tier: "guest", signup: true, resets_at: at })).toEqual([45, "guest_budget"]);
      expect(after(has({ period: "month" }, "free"), { kind: "unavailable", tier: "free", resets_at: at })).toEqual([45, "unavailable"]);
      // So many a day, as before: none are left today, whoever used them.
      expect(after(has({ period: "day" }), { kind: "guest_messages", tier: "guest", signup: true, shared: true, resets_at: at })).toEqual([0, "guest_messages"]);
      expect(after(has({ period: "month" }, "free"), { kind: "coins", tier: "free", needed: 5, left: 3 })[0]).toBe(3);
    } finally {
      resetPlatformForTests();
      vi.unstubAllGlobals();
    }
  });

  it("shows an account its own coins while everyone's day is over, where the server says that none work", async () => {
    const coins = { left: 0, total: 50, period: "month", period_left: 40, resets_at: 1, today_left: 12, today_total: 12, today_resets_at: 1, fixed: false, prices: { small: 2, medium: 5, large: 12 } };
    let refusal: object | null = { kind: "unavailable", tier: "free", resets_at: Date.now() + 3600_000, message: "m" };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith("/allowance") ? { tier: "free", metered: true, paused: false, state: "ok", coins, refusal } : {}))));
    try {
      resetPlatformForTests();
      await refreshPlatform();
      expect(allowance()?.coins?.left).toBe(12);
      refusal = null;
      await refreshPlatform();
      expect(allowance()?.coins?.left).toBe(0);
    } finally {
      resetPlatformForTests();
      vi.unstubAllGlobals();
    }
  });

  it("says when a limit resets in words", () => {
    const now = Date.UTC(2026, 11, 10, 12);
    expect(resetText(now + 30 * 60_000, now)).toBe("in 30 minutes");
    expect(resetText(now + 5 * 3600_000, now)).toBe("in 5 hours");
    expect(resetText(Date.UTC(2027, 0, 1), now)).toMatch(/^on /);
    expect(resetText(undefined, now)).toBe("");
  });

  it("offers the plan's models first, on Thrivima's key", () => {
    const s: AiSettings = { baseUrl: PLATFORM_BASE, model: "pm_c", apiKey: "" };
    const choices = modelChoices(s, inv([hydrogen, claude]));
    expect(choices.slice(0, 2).map((c) => c.id)).toEqual([platformChoiceId("pm_h"), platformChoiceId("pm_c")]);
    expect(choices[1].label).toBe("Claude Sonnet 5.5 · Thrivima's key");
    expect(keySourceOf(s, inv([hydrogen, claude]))).toBe("server");
    // A model the plan dropped has no key to run with.
    expect(keySourceOf(s, inv([hydrogen]))).toBe("missing");
    const picked = pickModel(DEFAULT_AI, platformChoiceId("pm_c"), inv([hydrogen, claude]));
    expect(picked.settings).toEqual({ baseUrl: PLATFORM_BASE, model: "pm_c", apiKey: "" });
    expect(serverLends(picked.settings)).toBe(true);
  });

  it("shows a share, never dollars, and a guest's messages", () => {
    expect(meterText({ tier: "free", metered: true, paused: false, state: "low", month: { percent: 82.4, resets_at: 0 } })).toEqual({ text: "82% of your AI allowance used this month", tone: "low" });
    expect(meterText({ tier: "free", metered: true, paused: false, state: "ok", month: { percent: 10, resets_at: 0 }, day: { percent: 40, resets_at: 0 } })?.text).toBe("40% of your AI allowance used today");
    expect(meterText({ tier: "guest", metered: true, paused: false, state: "ok", messages: { left: 1, total: 2, resets_at: 1 } })?.text).toBe("1 of 2 free tries left today");
    expect(meterText({ tier: "guest", metered: false, paused: false, state: "ok", messages: { left: 1, total: 10, resets_at: null } })?.text).toBe("1 of 10 free tries left");
    expect(meterText({ tier: "paid", metered: false, paused: false, state: "ok" })).toBeNull();
  });

  it("remembers that coins stopped coming back, until its day is over, they come back again or the plan changes", async () => {
    const guest = { tier: "guest", metered: true, paused: false, state: "ok" } as Allowance;
    const day = { reason: "daily", resets_at: Date.now() + 3600_000 };
    let answer: [status: number, body: object] = [409, {}];
    let tier = "guest";
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/refund")) return new Response(JSON.stringify(answer[1]), { status: answer[0] });
      return url.endsWith("/allowance") ? new Response(JSON.stringify({ ...guest, tier })) : new Response("{}");
    }));
    const ask = (status: number, details?: object) => ((answer = [status, details ? { error: { details } } : {}]), refundCoins("r").then((a) => a.back));
    try {
      resetPlatformForTests({ allowance: guest });
      expect(await ask(409, day)).toBe(false);
      expect(refundRefusal()).toEqual(day);
      // About one request, not about the day; and a server error says nothing.
      for (const reason of ["already", "late"]) await ask(409, { reason });
      await ask(500);
      await refreshPlatform();
      expect(refundRefusal()).toEqual(day);
      expect(refundRefusal(day.resets_at)).toBeNull();
      expect(await ask(200)).toBe(true);
      expect(refundRefusal()).toBeNull();
      await ask(409, { ...day, shared: true });
      tier = "free";
      await refreshPlatform();
      expect(refundRefusal()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps the account's coins when a guest's answer comes late, and nothing of an account that signed out", async () => {
    resetPlatformForTests();
    const waiting: ((tier: string) => void)[] = [];
    vi.stubGlobal("fetch", (url: string) =>
      url.endsWith("/allowance") ? new Promise((f) => waiting.push((tier) => f(new Response(JSON.stringify({ tier }))))) : Promise.resolve(new Response(JSON.stringify({ models: [] }))),
    );
    try {
      const guests = refreshPlatform();
      const mine = refreshPlatform();
      waiting[0]("guest");
      waiting[1]("free");
      // Whoever waited for the older one goes on with the newest.
      await guests;
      expect(allowance()?.tier).toBe("free");
      await mine;

      const late = refreshPlatform();
      forgetPlatform();
      expect(allowance()).toBeNull();
      waiting[2]("free");
      await late;
      expect(allowance()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("fails silently with empty models and null allowance when a bare server returns 404", async () => {
    resetPlatformForTests();
    const fetchMock = vi.fn(async () => new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      await refreshPlatform();
      expect(platformModels()).toEqual([]);
      expect(allowance()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
