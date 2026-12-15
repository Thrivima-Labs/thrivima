import { describe, expect, it } from "vitest";
import { OPENROUTER_MODELS_URL, openRouterModels, parseModels } from "./openrouter";

const listing = {
  data: [
    { id: "anthropic/claude-sonnet-5.5", name: "Anthropic: Claude Sonnet 5.5", architecture: { input_modalities: ["text", "image"] } },
    { id: "anthropic/claude-sonnet-5.5:batch", name: "Anthropic: Claude Sonnet 5.5 (batch)" },
    { id: "deepseek/deepseek-v4-pro" },
    { name: "no id" },
    null,
  ],
};

describe("OpenRouter's model list", () => {
  it("keeps ids and names, drops batch variants and malformed rows", () => {
    expect(parseModels(listing)).toEqual([
      { id: "anthropic/claude-sonnet-5.5", name: "Anthropic: Claude Sonnet 5.5" },
      { id: "deepseek/deepseek-v4-pro", name: "deepseek/deepseek-v4-pro" },
    ]);
    expect(parseModels({ error: { message: "x" } })).toEqual([]);
    expect(parseModels(null)).toEqual([]);
  });

  it("asks for tool-calling models once, without a key or cookies, and asks again after a failure", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    let fail = true;
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return fail ? new Response("down", { status: 503 }) : new Response(JSON.stringify(listing), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await openRouterModels(fetchImpl)).toEqual([]);
    fail = false;
    expect((await openRouterModels(fetchImpl)).map((m) => m.id)).toEqual(["anthropic/claude-sonnet-5.5", "deepseek/deepseek-v4-pro"]);
    await openRouterModels(fetchImpl);
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe("https://openrouter.ai/api/v1/models?supported_parameters=tools");
    expect(OPENROUTER_MODELS_URL).toBe(calls[0].url);
    for (const c of calls) {
      expect(c.init?.credentials).toBe("omit");
      expect(c.init?.headers).toBeUndefined();
    }
  });
});
