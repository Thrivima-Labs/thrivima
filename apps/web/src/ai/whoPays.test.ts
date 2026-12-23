import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_AI, PLATFORM_BASE, type AiSettings } from "./settings";
import { DEFAULT_VOICE } from "./voice/voiceSettings";
import { paysCoins } from "./whoPays";
import { prefKey } from "../shell/prefs";

const google = "https://generativelanguage.googleapis.com/v1beta/openai";
const gemini: AiSettings = { ...DEFAULT_AI, baseUrl: google, model: "gemini-4-hydrogen", apiKey: "", keyOnServer: false };

describe("who pays for a request", () => {
  const kept = new Map<string, string>();
  beforeEach(() => vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null }));
  afterEach(() => (kept.clear(), vi.unstubAllGlobals()));

  it("is Thrivima, for coins, without a key of one's own", () => {
    expect(paysCoins(gemini)).toBe(true);
    expect(paysCoins({ ...gemini, baseUrl: PLATFORM_BASE })).toBe(true);
  });
  it("is the person, with a key typed here, kept on the server, or entered for Talk", () => {
    expect(paysCoins({ ...gemini, apiKey: "test" })).toBe(false);
    expect(paysCoins({ ...gemini, keyOnServer: true })).toBe(false);
    kept.set(prefKey("ai-voice"), JSON.stringify({ ...DEFAULT_VOICE, apiKey: "test" }));
    expect(paysCoins(gemini)).toBe(false);
    // A Gemini key is no use to Thrivima's other models.
    expect(paysCoins({ ...gemini, baseUrl: PLATFORM_BASE })).toBe(true);
  });
  it("is the person, for a model Thrivima does not lend", () => {
    expect(paysCoins({ ...gemini, model: "gemma-4" })).toBe(false);
  });
});
