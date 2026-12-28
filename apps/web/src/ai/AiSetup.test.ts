import { describe, expect, it } from "vitest";
import { familyOf, testGeminiKey } from "./AiSetup";
import { AI_PRESETS, DEFAULT_AI } from "./settings";

const at = (id: string) => {
  const p = AI_PRESETS.find((x) => x.id === id)!;
  return { ...DEFAULT_AI, baseUrl: p.baseUrl, model: p.model };
};

describe("AI setup", () => {
  it("groups every preset into the four typing choices", () => {
    expect(familyOf(DEFAULT_AI)).toBe("gemini");
    expect(familyOf(at("anthropic-sonnet"))).toBe("claude");
    expect(familyOf(at("openai"))).toBe("openai");
    expect(["deepseek", "deepseek-pro", "openrouter", "ollama", "custom"].map((id) => familyOf(at(id)))).toEqual(["other", "other", "other", "other", "other"]);
    // A Claude model through OpenRouter is OpenRouter's: its key, its host.
    expect(familyOf({ ...at("openrouter"), model: "anthropic/claude-opus-5.5" })).toBe("other");
    // A Claude model behind another host is still Claude.
    expect(familyOf({ ...DEFAULT_AI, baseUrl: "https://gateway.example.com/v1", model: "claude-haiku-5-5" })).toBe("claude");
  });

  it("tests a Gemini key with Google and says what came back", async () => {
    const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
    expect(await testGeminiKey("k", reply(200, { models: [] }))).toEqual({ ok: true, text: "The key works." });
    expect(await testGeminiKey("k", reply(400, { error: { message: "API key not valid." } }))).toMatchObject({ ok: false, text: expect.stringContaining("API key not valid") });
    expect((await testGeminiKey("k", reply(429, { error: { message: "spending cap" } }))).text).toMatch(/valid, but its quota or spending cap/);
    const down = (async () => { throw new TypeError("offline"); }) as unknown as typeof fetch;
    expect((await testGeminiKey("k", down)).text).toMatch(/could not be reached/);
  });
});
