import { describe, expect, it, vi } from "vitest";
import { refreshPlatform } from "./platform";
import type { AiSettings } from "./settings";
import { AI_PRESETS, DEFAULT_AI, GEMINI_BASE, PLATFORM_BASE, isGemini, isOpenRouter, keyFields, needsApiKey, OPENROUTER_BASE, openRouterHeaders, presetOf, providerOf, ready, SERVER_GEMINI_MODELS, serverLends, visionOf } from "./settings";

describe("AI settings", () => {
  it("defaults to DeepSeek chat", () => {
    // Gemini by default: the key that talks (or the server's) types too.
    expect(DEFAULT_AI.baseUrl).toBe(GEMINI_BASE);
    expect(DEFAULT_AI.model).toBe("gemini-4-hydrogen");
    expect(DEFAULT_AI.apiKey).toBe("");
    expect(AI_PRESETS.map((p) => p.id)).toEqual(["deepseek", "deepseek-pro", "openai", "anthropic-opus", "anthropic-sonnet", "anthropic-haiku", "gemini-4-hydrogen", "gemini-4-neon", "gemini-4-carbon", "gemini-4-argon", "gemma-4-26b", "gemma-4-31b", "openrouter", "ollama", "custom"]);
    expect(AI_PRESETS.filter((p) => p.id.startsWith("anthropic")).map((p) => [p.baseUrl, p.model])).toEqual([
      ["https://api.anthropic.com/v1", "claude-opus-5-5"],
      ["https://api.anthropic.com/v1", "claude-sonnet-5-5"],
      ["https://api.anthropic.com/v1", "claude-haiku-5-5"],
    ]);
  });

  it("offers the Gemini 4 models through Google's OpenAI-compatible root", () => {
    const g = AI_PRESETS.filter((p) => p.id.startsWith("gemini"));
    expect(g.map((p) => p.model)).toEqual(["gemini-4-hydrogen", "gemini-4-neon", "gemini-4-carbon", "gemini-4-argon"]);
    expect(g.every((p) => p.baseUrl === GEMINI_BASE && isGemini(p))).toBe(true);
    expect(isGemini({ baseUrl: "https://api.openai.com/v1" })).toBe(false);
    expect(isGemini({ baseUrl: "not a url" })).toBe(false);
    expect(presetOf({ baseUrl: GEMINI_BASE, model: "gemini-4-neon", apiKey: "" })).toBe("gemini-4-neon");
  });

  it("offers Gemma 4 on Google's API, on the user's own key: the server's key runs Gemini 4 only", () => {
    const g = AI_PRESETS.filter((p) => p.id.startsWith("gemma"));
    expect(g.map((p) => p.model)).toEqual(["gemma-4-26b-a4b-it", "gemma-4-31b-it"]);
    expect(g.every((p) => p.baseUrl === GEMINI_BASE && p.provider === "gemini" && isGemini(p))).toBe(true);
    expect(g.some((p) => serverLends(p))).toBe(false);
    expect(SERVER_GEMINI_MODELS.every((model) => serverLends({ baseUrl: GEMINI_BASE, model }))).toBe(true);
    // The same model id on another host is not the server's to run.
    expect(serverLends({ baseUrl: "https://llm.example.com/v1", model: "gemini-4-hydrogen" })).toBe(false);
  });

  it("sends images to Gemma 4, hosted or served by Ollama", () => {
    expect(visionOf({ model: "gemma-4-26b-a4b-it" })).toBe(true);
    expect(visionOf({ model: "gemma4:26b-a4b-it-qat" })).toBe(true);
    expect(visionOf({ model: "google/gemma-4-26B-A4B-it" })).toBe(false); // vLLM's name: choose Images › Yes
  });

  it("enables native vision for DeepSeek V4.1 Flash everywhere and V4 models on api.deepseek.com", () => {
    expect(visionOf({ baseUrl: "https://api.deepseek.com", model: "deepseek-flash" })).toBe(true);
    expect(visionOf({ baseUrl: "https://api.deepseek.com", model: "deepseek-chat" })).toBe(true);
    expect(visionOf({ baseUrl: "https://api.deepseek.com", model: "deepseek-v4-pro" })).toBe(true);
    expect(visionOf({ baseUrl: OPENROUTER_BASE, model: "deepseek/deepseek-flash" })).toBe(true);
    expect(visionOf({ baseUrl: OPENROUTER_BASE, model: "deepseek/deepseek-v4-flash" })).toBe(true);
    // Conservative on OpenRouter for v4-pro (text-only on some gateways unless user sets vision: "yes").
    expect(visionOf({ baseUrl: OPENROUTER_BASE, model: "deepseek/deepseek-v4-pro" })).toBe(false);
    expect(visionOf({ baseUrl: "https://api.deepseek.com", model: "deepseek-flash", vision: "no" })).toBe(false);
  });

  it("needs a key for hosted providers and not for loopback", () => {
    expect(needsApiKey({ baseUrl: "https://api.deepseek.com" })).toBe(true);
    expect(needsApiKey({ baseUrl: "http://127.0.0.1:11434/v1" })).toBe(false);
    const deepseek = { ...DEFAULT_AI, baseUrl: "https://api.deepseek.com", model: "deepseek-chat" };
    expect(ready(deepseek)).toBe(false);
    expect(ready({ ...deepseek, apiKey: "sk-test" })).toBe(true);
    expect(ready({ baseUrl: "http://127.0.0.1:11434/v1", model: "llama3.2", apiKey: "" })).toBe(true);
  });

  it("needs no key for plain http on a private network, as the proxy sends it (api/ai.rs http_host_ok)", () => {
    for (const host of ["10.0.0.5", "172.16.0.5", "172.31.255.1", "192.168.1.10", "[fd12:3456::1]"]) expect(needsApiKey({ baseUrl: `http://${host}:11434/v1` }), host).toBe(false);
    for (const host of ["172.32.0.1", "34.93.128.143", "[fc::1]", "gemma.example.com"]) expect(needsApiKey({ baseUrl: `http://${host}:11434/v1` }), host).toBe(true);
    // Over https the proxy wants a key even on a private address.
    expect(needsApiKey({ baseUrl: "https://10.0.0.5:8000/v1" })).toBe(true);
    expect(ready({ baseUrl: "http://10.0.0.5:11434/v1", model: "gemma4:26b-a4b-it-qat", apiKey: "" })).toBe(true);
  });

  it("recognises a matching preset", () => {
    expect(presetOf(DEFAULT_AI)).toBe("gemini-4-hydrogen");
    expect(presetOf({ baseUrl: "https://example.com", model: "mine", apiKey: "" })).toBe("custom");
  });

  describe("OpenRouter", () => {
    const or = (model: string, extra: Partial<AiSettings> = {}): AiSettings => ({ baseUrl: OPENROUTER_BASE, model, apiKey: "", ...extra });

    it("is one preset whatever model is picked there, with its own saved-key family", () => {
      expect(OPENROUTER_BASE).toBe("https://openrouter.ai/api/v1");
      expect(presetOf(or("anthropic/claude-sonnet-5.5"))).toBe("openrouter");
      expect(presetOf(or("openai/gpt-5.5"))).toBe("openrouter");
      expect(providerOf(or("openai/gpt-5.5"))).toBe("openrouter");
      // The host decides, even written another way.
      expect(providerOf({ baseUrl: "https://openrouter.ai/api/v1/", model: "x/y" })).toBe("openrouter");
      expect(isOpenRouter({ baseUrl: "https://notopenrouter.ai/api/v1" })).toBe(false);
      expect(isOpenRouter({ baseUrl: "https://openrouter.ai.evil.example/api/v1" })).toBe(false);
    });

    it("needs a key, and names a saved one by provider", () => {
      expect(needsApiKey(or("anthropic/claude-sonnet-5.5"))).toBe(true);
      expect(ready(or("anthropic/claude-sonnet-5.5"))).toBe(false);
      expect(ready(or("anthropic/claude-sonnet-5.5", { apiKey: "sk-or-v1-x" }))).toBe(true);
      expect(keyFields(or("m/x", { keyOnServer: true }))).toEqual({ api_key: "", provider: "openrouter" });
      expect(keyFields(or("m/x", { apiKey: "sk-or-v1-x" }))).toEqual({ api_key: "sk-or-v1-x" });
    });

    it("reads the model family after the vendor, on OpenRouter only", () => {
      expect(visionOf({ baseUrl: OPENROUTER_BASE, model: "anthropic/claude-sonnet-5.5" })).toBe(true);
      expect(visionOf({ baseUrl: OPENROUTER_BASE, model: "google/gemini-4-neon" })).toBe(true);
      expect(visionOf({ baseUrl: OPENROUTER_BASE, model: "deepseek/deepseek-v4-pro" })).toBe(false);
      expect(visionOf({ baseUrl: "http://10.0.0.2:8000/v1", model: "google/gemma-4-26B-A4B-it" })).toBe(false);
    });

    it("sees images with a Thrivima model when the model behind it does", async () => {
      const models = [
        { id: "pm_c", model: "claude-sonnet-5-5" },
        { id: "pm_d", model: "deepseek-v4-pro" },
        { id: "pm_o", model: "google/gemini-4-neon" },
      ];
      vi.stubGlobal("fetch", async (url: string) => ({ ok: true, json: async () => (String(url).includes("platform-models") ? { models } : {}) }));
      await refreshPlatform();
      vi.unstubAllGlobals();
      expect(visionOf({ baseUrl: PLATFORM_BASE, model: "pm_c" })).toBe(true);
      expect(visionOf({ baseUrl: PLATFORM_BASE, model: "pm_d" })).toBe(false);
      expect(visionOf({ baseUrl: PLATFORM_BASE, model: "pm_o" })).toBe(true);
      expect(visionOf({ baseUrl: PLATFORM_BASE, model: "pm_gone" })).toBe(false);
      expect(visionOf({ baseUrl: PLATFORM_BASE, model: "pm_d", vision: "yes" })).toBe(true);
    });

    it("names the app in its attribution headers, and the page only when it is a web origin", () => {
      expect(openRouterHeaders("https://thrivima.com")).toEqual({ "HTTP-Referer": "https://thrivima.com", "X-Title": "Thrivima", "X-OpenRouter-Title": "Thrivima" });
      expect(openRouterHeaders(undefined)).toEqual({ "X-Title": "Thrivima", "X-OpenRouter-Title": "Thrivima" });
      expect(openRouterHeaders("null")).not.toHaveProperty("HTTP-Referer");
    });
  });
});
