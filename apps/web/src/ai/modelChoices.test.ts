import { describe, expect, it } from "vitest";
import type { AiKeyMeta } from "./keyVault";
import { keySourceOf, modelChoices, phoneChoices, pickModel, type KeyInventory } from "./modelChoices";
import { AI_PRESETS, GEMINI_BASE, type AiSettings } from "./settings";

const preset = (id: string) => AI_PRESETS.find((p) => p.id === id)!;
const at = (id: string, extra: Partial<AiSettings> = {}): AiSettings => ({ baseUrl: preset(id).baseUrl, model: preset(id).model, apiKey: "", ...extra });
const saved = (provider: string, base_url: string): AiKeyMeta => ({ id: provider, provider, label: "default", base_url, model: "", fingerprint: "f", last4: "abcd", created_at: 0, last_used_at: null });
const none: KeyInventory = { account: null, policy: null, browser: {}, talkKey: false, serverGemini: false };

describe("model choices beside Send", () => {
  it("offers only models with a key, naming whose key each uses", () => {
    const inv: KeyInventory = {
      ...none,
      account: [saved("anthropic", "https://api.anthropic.com/v1")],
      policy: { byok_enabled: true, allowlists: [] },
      serverGemini: true,
    };
    const labels = modelChoices(at("anthropic-sonnet", { keyOnServer: true }), inv).map((c) => c.label);
    expect(labels).toEqual([
      "Claude Opus 5.5 · saved key",
      "Claude Sonnet 5.5 · saved key",
      "Claude Haiku 5.5 · saved key",
      "Gemini 4 Hydrogen · Thrivima's key",
      "Gemini 4 Neon · Thrivima's key",
      "Gemini 4 Carbon · Thrivima's key",
      "Gemini 4 Argon · Thrivima's key",
    ]);
  });

  it("keeps the current model in the list even without a key, and says so", () => {
    const c = modelChoices(at("deepseek"), none);
    expect(c.map((x) => x.label)).toEqual(["DeepSeek Flash · no key yet"]);
  });

  it("follows the order llm.ts uses: this browser, Talk's Gemini key, the account, the server", () => {
    const inv: KeyInventory = { ...none, account: [saved("gemini", GEMINI_BASE)], policy: { byok_enabled: true, allowlists: [] }, talkKey: true, serverGemini: true };
    expect(keySourceOf(at("gemini-4-neon", { apiKey: "k" }), inv)).toBe("browser");
    expect(keySourceOf(at("gemini-4-neon", { keyOnServer: true }), inv)).toBe("talk");
    expect(keySourceOf(at("gemini-4-neon", { keyOnServer: true }), { ...inv, talkKey: false })).toBe("account");
    expect(keySourceOf(at("gemini-4-neon"), { ...inv, talkKey: false })).toBe("server");
    expect(keySourceOf(at("ollama"), none)).toBe("local");
  });

  it("offers Gemma only on a Gemini key of the user's own, never on the server's", () => {
    const serverOnly: KeyInventory = { ...none, serverGemini: true };
    expect(keySourceOf(at("gemma-4-26b"), serverOnly)).toBe("missing");
    expect(modelChoices(at("gemini-4-hydrogen"), serverOnly).map((c) => c.id)).not.toContain("gemma-4-26b");
    const talk: KeyInventory = { ...serverOnly, talkKey: true };
    expect(keySourceOf(at("gemma-4-26b"), talk)).toBe("talk");
    expect(modelChoices(at("gemini-4-hydrogen"), talk).filter((c) => c.id.startsWith("gemma")).map((c) => c.label)).toEqual(["Gemma 4 26B · Talk's Gemini key", "Gemma 4 31B · Talk's Gemini key"]);
  });

  it("runs a Gemma on a private network with no key", () => {
    expect(keySourceOf({ baseUrl: "http://10.0.0.5:11434/v1", model: "gemma4:26b-a4b-it-qat", apiKey: "" }, none)).toBe("local");
  });

  it("leaves out saved keys the organisation does not allow", () => {
    const account = [saved("openai", "https://api.openai.com/v1")];
    const off = modelChoices(at("deepseek"), { ...none, account, policy: { byok_enabled: false, allowlists: [] } });
    expect(off.map((c) => c.id)).toEqual(["deepseek"]);
    const listed = modelChoices(at("deepseek"), { ...none, account, policy: { byok_enabled: true, allowlists: [["Acme", ["*.anthropic.com"]]] } });
    expect(listed.map((c) => c.id)).toEqual(["deepseek"]);
    const allowed = modelChoices(at("deepseek"), { ...none, account, policy: { byok_enabled: true, allowlists: [["Acme", ["api.openai.com"]]] } });
    expect(allowed.map((c) => c.id)).toEqual(["deepseek", "openai"]);
  });

  it("names a custom host by model and host", () => {
    const c = modelChoices({ baseUrl: "https://llm.example.com/v1", model: "qwen3-coder", apiKey: "k" }, none);
    expect(c[0]).toMatchObject({ id: "current", label: "qwen3-coder (llm.example.com) · browser key" });
  });

  it("switching providers sets this browser's key aside and brings it back", () => {
    const inv: KeyInventory = { ...none, serverGemini: true };
    const away = pickModel(at("deepseek", { apiKey: "sk-deep" }), "gemini-4-hydrogen", inv);
    expect(away.settings).toMatchObject({ model: "gemini-4-hydrogen", apiKey: "" });
    expect(away.browser).toEqual({ deepseek: "sk-deep" });
    // DeepSeek stays on offer with its key set aside (both Flash and V4 Pro share the saved key).
    expect(modelChoices(away.settings, { ...inv, browser: away.browser }).map((c) => c.id)).toEqual(expect.arrayContaining(["deepseek", "deepseek-pro"]));
    const back = pickModel(away.settings, "deepseek", { ...inv, browser: away.browser });
    expect(back.settings).toMatchObject({ model: "deepseek-flash", apiKey: "sk-deep" });
    expect(back.browser).toEqual({});
  });

  it("switching models of one provider keeps its key and options", () => {
    const s = at("anthropic-opus", { apiKey: "sk-ant", workspaceId: "wrkspc_1", dialect: "anthropic" });
    const r = pickModel(s, "anthropic-haiku", none);
    expect(r.settings).toEqual({ baseUrl: preset("anthropic-haiku").baseUrl, model: "claude-haiku-5-5", apiKey: "sk-ant", workspaceId: "wrkspc_1", dialect: "anthropic" });
  });

  it("switching to a saved Anthropic key restores its saved workspace ID", () => {
    const inv: KeyInventory = {
      ...none,
      account: [{ ...saved("anthropic", "https://api.anthropic.com/v1"), workspace_id: "wrkspc_saved" }],
      policy: { byok_enabled: true, allowlists: [] },
      serverGemini: true,
    };
    const r = pickModel(at("gemini-4-hydrogen"), "anthropic-sonnet", inv);
    expect(r.settings).toMatchObject({ model: "claude-sonnet-5-5", keyOnServer: true, workspaceId: "wrkspc_saved" });
  });

  describe("OpenRouter", () => {
    const orKey = saved("openrouter", "https://openrouter.ai/api/v1");

    it("says the message goes through OpenRouter, on whose key", () => {
      const c = modelChoices(at("openrouter", { model: "openai/gpt-5.5", apiKey: "sk-or-v1-abc" }), none);
      expect(c[0]).toMatchObject({ id: "openrouter", name: "openai/gpt-5.5 via OpenRouter", label: "openai/gpt-5.5 via OpenRouter · browser key", model: "openai/gpt-5.5" });
      expect(`Messages go to ${c[0].model}, ${c[0].sourceSentence}.`).toBe("Messages go to openai/gpt-5.5, through OpenRouter, using the key typed into this browser.");
      const account = modelChoices(at("openrouter", { keyOnServer: true }), { ...none, account: [orKey], policy: { byok_enabled: true, allowlists: [] } });
      expect(account[0].label).toBe("anthropic/claude-sonnet-5.5 via OpenRouter · saved key");
      expect(account[0].sourceSentence).toBe("through OpenRouter, using the key saved to your Thrivima account");
    });

    it("is offered on a saved key only where the organisation allows openrouter.ai", () => {
      const ids = (allow: string[]) => modelChoices(at("deepseek"), { ...none, account: [orKey], policy: { byok_enabled: true, allowlists: allow.length ? [["Acme", allow]] : [] } }).map((c) => c.id);
      expect(ids([])).toContain("openrouter");
      expect(ids(["openrouter.ai"])).toContain("openrouter");
      expect(ids(["api.openai.com"])).not.toContain("openrouter");
      // `*.openrouter.ai` is subdomains only, as on the server.
      expect(ids(["*.openrouter.ai"])).not.toContain("openrouter");
    });

    it("comes back with the model last picked there, and its key", () => {
      const inv: KeyInventory = { ...none, serverGemini: true, models: { openrouter: "google/gemini-4-carbon" } };
      const away = pickModel(at("openrouter", { model: "openai/gpt-5.5", apiKey: "sk-or-v1-abc" }), "gemini-4-hydrogen", inv);
      expect(away.browser).toEqual({ openrouter: "sk-or-v1-abc" });
      const back = pickModel(away.settings, "openrouter", { ...inv, browser: away.browser });
      expect(back.settings).toMatchObject({ baseUrl: "https://openrouter.ai/api/v1", model: "google/gemini-4-carbon", apiKey: "sk-or-v1-abc" });
      // Without one remembered, its default.
      expect(pickModel(at("deepseek"), "openrouter", none).settings.model).toBe("anthropic/claude-sonnet-5.5");
      // Picking it again while on it keeps the model in use.
      expect(pickModel(at("openrouter", { model: "x-ai/grok-5", apiKey: "k" }), "openrouter", inv).settings.model).toBe("x-ai/grok-5");
    });
  });

  it("shows team-configured models and hides personal BYOK presets when team disables custom AI", () => {
    const teamModels = [
      { id: "om_1", model: "gpt-5.4", label: "Acme GPT-5.4", provider: "openai", provider_label: "Acme OpenAI", family: "", free: false, default: true, source: "team" as const, org_id: "org1", org_name: "Acme CAD" },
    ];
    const choices = modelChoices(at("deepseek", { apiKey: "sk-personal" }), {
      ...none,
      account: [saved("openai", "https://api.openai.com/v1")],
      policy: { byok_enabled: false, disabled_by: "Acme CAD", allowlists: [] },
      platform: teamModels,
    });
    expect(choices).toHaveLength(1);
    expect(choices[0]).toMatchObject({
      id: "platform:om_1",
      name: "Acme GPT-5.4",
      sourceLabel: "Acme CAD",
    });
  });

  describe("on a phone", () => {
    const plan = [{ id: "pm_1", label: "DeepSeek V4 Pro", model: "deepseek-v4-pro" }] as unknown as NonNullable<KeyInventory["platform"]>;

    it("shows no picker when the plan's one model answers, whatever an old setting names", () => {
      expect(phoneChoices(modelChoices(at("gemini-4-hydrogen"), { ...none, platform: plan }))).toBeNull();
    });

    it("lists what can answer, without a word about keys", () => {
      const two = phoneChoices(modelChoices(at("openai", { apiKey: "sk-1" }), { ...none, platform: plan }));
      expect(two?.map((c) => c.label)).toEqual(["DeepSeek V4 Pro (included)", expect.stringMatching(/\(your account\)$/)]);
      expect(JSON.stringify(two)).not.toMatch(/key/i);
    });
  });
});
