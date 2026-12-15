import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/http";
import { meterText } from "./agent/PlatformLimit";
import { keySourceOf, modelChoices, pickModel, platformChoiceId, type KeyInventory } from "./modelChoices";
import { allowance, limitOf, platformModels, refreshPlatform, resetPlatformForTests, resetText, type PlatformModel } from "./platform";
import { DEFAULT_AI, PLATFORM_BASE, serverLends, type AiSettings } from "./settings";

const hydrogen: PlatformModel = { id: "pm_h", model: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", provider: "gemini", provider_label: "Gemini", family: "fast", free: false, default: true };
const claude: PlatformModel = { id: "pm_c", model: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", provider: "anthropic", provider_label: "Claude", family: "smart", free: false, default: false };
const inv = (platform: PlatformModel[]): KeyInventory => ({ account: null, policy: null, browser: {}, talkKey: false, serverGemini: false, platform });

describe("Thrivima's keys", () => {
  it("reads the server's limit refusals and nothing else", () => {
    const e = new ApiError(402, "You've used this month's AI allowance.", { error: { code: "payment_required", message: "You've used this month's AI allowance.", details: { kind: "monthly", tier: "free", resets_at: 1_800_000_000_000 } } });
    expect(limitOf(e)).toEqual({ kind: "monthly", message: "You've used this month's AI allowance.", tier: "free", resetsAt: 1_800_000_000_000, signup: false, siteKey: undefined });
    // A plan refusal from elsewhere (no kind) and other errors are not AI limits.
    expect(limitOf(new ApiError(402, "plan", { error: { details: {} } }))).toBeNull();
    expect(limitOf(new ApiError(429, "slow down"))).toBeNull();
    expect(limitOf(new Error("x"))).toBeNull();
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
    expect(meterText({ tier: "guest", metered: true, paused: false, state: "ok", messages: { left: 1, total: 2, resets_at: 0 } })?.text).toBe("1 of 2 guest messages left today");
    expect(meterText({ tier: "paid", metered: false, paused: false, state: "ok" })).toBeNull();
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
