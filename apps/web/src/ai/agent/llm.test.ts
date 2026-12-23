import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/http";
import type { Document, Feature } from "../../doc/types";
import { friendlyError } from "../../ui/format/errors";
import { resetPlatformForTests, setTurnstileToken, takeTurnstileToken } from "../platform";
import { PLATFORM_BASE } from "../settings";
import { summarizeChanges } from "./changes";
import { completionsUrl, effortFor, httpModel, isAnthropic, isCutOff, isTransient, messageOf, onServerKey, plainMessages, readStream, temperatureFor, usageOf, type ChatUsage } from "./llm";
import { resolvePlaceholders } from "./scripted";

const stream = (chunks: string[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (const s of chunks) c.enqueue(new TextEncoder().encode(s));
      c.close();
    },
  });

describe("what a request may cost", () => {
  it("tells Thrivima's server the price the person saw, so a higher one is asked about first", async () => {
    const real = globalThis.fetch;
    const sent: Headers[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      // The balance is asked for again after each answer: not what this looks at.
      if (url !== "/api/platform/chat") return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
      sent.push(new Headers(init?.headers));
      return new Response(stream(['data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n']), { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as typeof fetch;
    try {
      const ask = { messages: [{ role: "user" as const, content: "a pen holder" }], tools: [], requestId: "r1", size: "medium" as const };
      await httpModel({ baseUrl: PLATFORM_BASE, model: "pm_x", apiKey: "" })({ ...ask, price: 5 });
      await httpModel({ baseUrl: PLATFORM_BASE, model: "pm_x", apiKey: "" })(ask);
    } finally {
      globalThis.fetch = real;
    }
    expect(sent.map((h) => [h.get("x-gc-request"), h.get("x-gc-size"), h.get("x-gc-price")])).toEqual([["r1", "medium", "5"], ["r1", "medium", null]]);
  });
});

describe("providers", () => {
  it("sends no temperature to Claude, which rejects one below 1", () => {
    expect(temperatureFor({ baseUrl: "https://api.anthropic.com/v1", model: "claude-sonnet-5-5" })).toBeUndefined();
    expect(temperatureFor({ baseUrl: "https://proxy.example/v1", model: "claude-opus-5-5" })).toBeUndefined();
    expect(temperatureFor({ baseUrl: "https://api.deepseek.com", model: "deepseek-chat" })).toBe(0.2);
    expect(isAnthropic({ baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" })).toBe(false);
  });

  it("builds the chat completions URL like the proxy does", () => {
    expect(completionsUrl("https://api.anthropic.com/v1")).toBe("https://api.anthropic.com/v1/chat/completions");
    expect(completionsUrl("https://api.deepseek.com/")).toBe("https://api.deepseek.com/v1/chat/completions");
    expect(completionsUrl("https://generativelanguage.googleapis.com/v1beta/openai/")).toBe("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
    expect(completionsUrl("http://127.0.0.1:11434/v1/chat/completions")).toBe("http://127.0.0.1:11434/v1/chat/completions");
  });

  it("sends only Gemini 4 to the server's key: Gemma with no key of its own goes through the proxy, which asks for one", () => {
    const google = "https://generativelanguage.googleapis.com/v1beta/openai";
    expect(onServerKey({ baseUrl: google, model: "gemini-4-hydrogen", apiKey: "" })).toBe(true);
    expect(onServerKey({ baseUrl: google, model: "gemini-4-hydrogen", apiKey: "k" })).toBe(false);
    expect(onServerKey({ baseUrl: google, model: "gemma-4-26b-a4b-it", apiKey: "" })).toBe(false);
  });

  it("retries rate limits and dropped connections, not bad keys", () => {
    expect(isTransient(new ApiError(429, "rate limited"))).toBe(true);
    expect(isTransient(new ApiError(502, "the model host did not respond"))).toBe(true);
    expect(isTransient(new ApiError(502, "invalid x-api-key"))).toBe(false);
    expect(isTransient(new ApiError(400, "bad request"))).toBe(false);
    expect(isTransient(new TypeError("Failed to fetch"))).toBe(true);
  });
});

describe("responses", () => {
  it("normalises tool calls (object arguments, legacy function_call, missing ids)", () => {
    const m = messageOf({ choices: [{ message: { role: "assistant", content: null, tool_calls: [{ function: { name: "list_features", arguments: { a: 1 } } }] } }] });
    expect(m.tool_calls).toEqual([{ id: "call_0", function: { name: "list_features", arguments: '{"a":1}' } }]);
    const legacy = messageOf({ choices: [{ message: { role: "assistant", function_call: { name: "x", arguments: "{}" } } }] });
    expect(legacy.tool_calls?.[0].function.name).toBe("x");
    expect(() => messageOf({ error: { message: "quota" } })).toThrow("quota");
  });

  it("reads a streamed reply: text deltas and tool-call fragments joined by index", async () => {
    const seen: string[] = [];
    const msg = await readStream(stream([
      'data: {"choices":[{"delta":{"content":"Adding "}}]}\n',
      'data: {"choices":[{"delta":{"content":"a hole."}}]}\n\ndata: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"add_","arguments":"{\\"po"}}]}}]}\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"hole","arguments":"ints\\":[]}"}}]}}]}\n',
      "data: [DONE]\n",
    ]), (t) => seen.push(t));
    expect(seen).toEqual(["Adding ", "a hole."]);
    expect(msg).toEqual({ role: "assistant", content: "Adding a hole.", tool_calls: [{ id: "c1", type: "function", function: { name: "add_hole", arguments: '{"points":[]}' } }] });
  });

  it("reports why the answer ended, so an empty one can be explained", async () => {
    const reasons: string[] = [];
    const msg = await readStream(stream([
      'data: {"choices":[{"delta":{"role":"assistant"}}]}\n',
      'data: {"choices":[{"finish_reason":"length"}]}\n',
      "data: [DONE]\n",
    ]), undefined, undefined, undefined, (r) => reasons.push(r));
    expect(msg).toEqual({ role: "assistant", content: null });
    expect(reasons).toEqual(["length"]);
  });

  it("reads the token counts from the last chunk, cached input included", async () => {
    const counts: ChatUsage[] = [];
    const msg = await readStream(stream([
      'data: {"choices":[{"delta":{"content":"Hi"}}]}\n',
      'data: {"choices":[],"usage":{"prompt_tokens":40000,"completion_tokens":120,"prompt_tokens_details":{"cached_tokens":36000}}}\n',
      "data: [DONE]\n",
    ]), undefined, undefined, (u) => counts.push(u));
    expect(msg.content).toBe("Hi");
    expect(counts).toEqual([{ prompt: 40000, cached: 36000, completion: 120 }]);
    // The proxy's Claude translation says it the Anthropic way; nothing at all is no count.
    expect(usageOf({ prompt_tokens: 100, completion_tokens: 5, cache_read_input_tokens: 90 })).toEqual({ prompt: 100, cached: 90, completion: 5 });
    expect(usageOf({})).toBeNull();
  });

  it("keeps Gemini's thought signature on a streamed tool call, so it goes back with the next turn", async () => {
    const msg = await readStream(stream([
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"g1","function":{"name":"set_variable","arguments":"{}"},"extra_content":{"google":{"thought_signature":"SIG"}}}]}}]}\n',
      "data: [DONE]\n",
    ]));
    expect(msg.tool_calls).toEqual([{ id: "g1", type: "function", function: { name: "set_variable", arguments: "{}" }, extra_content: { google: { thought_signature: "SIG" } } }]);
    expect(plainMessages([msg])[0].tool_calls?.[0].extra_content).toEqual({ google: { thought_signature: "SIG" } });
  });

  it("takes an answer that just ends for cut off, unless something in it said it was whole", async () => {
    const half = 'data: {"choices":[{"delta":{"content":"Now I will give it its"}}]}\n\n';
    const e = await readStream(stream([half])).catch((x: unknown) => x);
    expect(isCutOff(e)).toBe(true);
    // The server's own way of saying it, and the three signs of a whole answer.
    expect(isCutOff(new ApiError(502, "the model host ended the answer early"))).toBe(true);
    expect(isCutOff(new ApiError(502, "the model host stopped responding"))).toBe(false);
    for (const end of ["data: [DONE]", 'data: {"choices":[{"delta":{},"finish_reason":"length"}]}', 'data: {"choices":[],"usage":{"prompt_tokens":9,"completion_tokens":2}}'])
      expect((await readStream(stream([half, end]))).content).toBe("Now I will give it its");
  });

  it("reports a tool call while its arguments stream in", async () => {
    const drafts: { name: string; chars: number }[] = [];
    await readStream(stream([
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"write_code","arguments":""}}]}}]}\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"code\\": \\"cube("}}]}}]}\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"10);\\"}"}}]}}]}\n',
      "data: [DONE]\n",
    ]), undefined, (d) => drafts.push(d));
    expect(drafts.map((d) => d.name)).toEqual(["write_code", "write_code", "write_code"]);
    expect(drafts.map((d) => d.chars)).toEqual([0, 15, 21]);
  });
});

describe("Claude through the proxy", () => {
  const native = [{ type: "thinking", thinking: "", signature: "s" }, { type: "tool_use", id: "t1", name: "f", input: {} }];

  it("keeps the native content of a whole or streamed answer", async () => {
    const whole = messageOf({ choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "t1", function: { name: "f", arguments: "{}" } }], anthropic_content: native } }] });
    expect(whole.anthropic_content).toEqual(native);
    const streamed = await readStream(stream([
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"t1","type":"function","function":{"name":"f","arguments":""}}]}}]}\n\n',
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }], anthropic_content: native })}\n\n`,
      "data: [DONE]\n\n",
    ]));
    expect(streamed.anthropic_content).toEqual(native);
    expect(streamed.tool_calls?.[0].id).toBe("t1");
  });

  it("a failure inside the stream throws with the proxy's message", async () => {
    await expect(readStream(stream(['data: {"choices":[{"delta":{"content":"Half"}}]}\n\n', 'data: {"error":{"message":"the model host stopped responding"}}\n\n']))).rejects.toThrow("stopped responding");
  });

  it("other hosts never see it", () => {
    const m = plainMessages([{ role: "user", content: "hi" }, { role: "assistant", content: "ok", anthropic_content: native }]);
    expect(m[1]).toEqual({ role: "assistant", content: "ok" });
  });

  it("asks the Opus line for high effort", () => {
    expect(effortFor({ baseUrl: "https://api.anthropic.com/v1", model: "claude-opus-5-5" })).toBe("high");
    expect(effortFor({ baseUrl: "https://api.anthropic.com/v1", model: "claude-sonnet-5-5" })).toBeUndefined();
    expect(effortFor({ baseUrl: "https://api.anthropic.com/v1", model: "claude-opus-4-1" })).toBeUndefined();
    expect(effortFor({ baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" })).toBeUndefined();
  });
});

describe("the proxy path", () => {
  const settings = { baseUrl: "https://api.anthropic.com/v1", model: "claude-opus-5-5", apiKey: "sk-ant" };
  const sse = (lines: string[]) => new Response(lines.join(""), { headers: { "content-type": "text/event-stream" } });
  const withFetch = async (impl: (url: string, init: RequestInit) => Promise<Response>, body: () => Promise<void>) => {
    const real = globalThis.fetch;
    globalThis.fetch = ((url: string, init: RequestInit) => impl(url, init)) as typeof fetch;
    try {
      await body();
    } finally {
      globalThis.fetch = real;
    }
  };

  it("streams through /api/ai/chat and sends back what Claude needs", async () => {
    const sent: Record<string, unknown>[] = [];
    await withFetch(async (url, init) => {
      expect(url).toBe("/api/ai/chat");
      sent.push(JSON.parse(String(init.body)));
      return sse(['data: {"choices":[{"delta":{"content":"Hi "}}]}\n\n', 'data: {"choices":[{"delta":{"content":"there"}}]}\n\n', "data: [DONE]\n\n"]);
    }, async () => {
      const seen: string[] = [];
      const msg = await httpModel(settings)({ messages: [{ role: "user", content: "hi" }], tools: [], onText: (d) => seen.push(d) });
      expect(seen).toEqual(["Hi ", "there"]);
      expect(msg.content).toBe("Hi there");
    });
    expect(sent[0]).toMatchObject({ stream: true, effort: "high", model: "claude-opus-5-5", api_key: "sk-ant" });
    expect(sent[0]).not.toHaveProperty("temperature");
  });

  it("an older server's whole answer still works", async () => {
    await withFetch(async () => new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Whole." } }] }), { headers: { "content-type": "application/json" } }), async () => {
      const msg = await httpModel(settings)({ messages: [{ role: "user", content: "hi" }], tools: [] });
      expect(msg.content).toBe("Whole.");
    });
  });

  it("does not retry once text is on screen", async () => {
    let calls = 0;
    await withFetch(async () => {
      calls++;
      return sse(['data: {"choices":[{"delta":{"content":"Half"}}]}\n\n', 'data: {"error":{"message":"the model host stopped responding"}}\n\n']);
    }, async () => {
      await expect(httpModel(settings)({ messages: [{ role: "user", content: "hi" }], tools: [], onText: () => undefined })).rejects.toThrow("stopped responding");
    });
    expect(calls).toBe(1);
  });

  it("sends the Anthropic workspace ID to the proxy, and as a header when it goes direct", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const reply = () => sse(['data: {"choices":[{"delta":{"content":"ok"}}]}\n\n', "data: [DONE]\n\n"]);
    await withFetch(async (url, init) => {
      calls.push({ url, init });
      // No server behind the page the second time: the model is called from the browser.
      return calls.length === 2 ? new Response("Not found", { status: 404 }) : reply();
    }, async () => {
      const ask = { messages: [{ role: "user" as const, content: "hi" }], tools: [] };
      await httpModel({ ...settings, workspaceId: " wrkspc_01abc " })(ask);
      await httpModel({ ...settings, workspaceId: "wrkspc_01abc" })(ask);
      await httpModel({ ...settings, workspaceId: "  " })(ask);
    });
    expect(JSON.parse(String(calls[0].init.body))).toMatchObject({ workspace_id: "wrkspc_01abc" });
    expect(calls[2].url).toBe("https://api.anthropic.com/v1/chat/completions");
    expect((calls[2].init.headers as Record<string, string>)["anthropic-workspace-id"]).toBe("wrkspc_01abc");
    expect(JSON.parse(String(calls[3].init.body))).not.toHaveProperty("workspace_id");
  });

  it("never sends a workspace header to another host", async () => {
    let headers: Record<string, string> = {};
    await withFetch(async (url, init) => {
      if (url === "/api/ai/chat") return new Response("Not found", { status: 404 });
      headers = init.headers as Record<string, string>;
      return sse(["data: [DONE]\n\n"]);
    }, async () => {
      await httpModel({ baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", apiKey: "sk", workspaceId: "wrkspc_01abc" })({ messages: [{ role: "user", content: "hi" }], tools: [] });
    });
    expect(headers).not.toHaveProperty("anthropic-workspace-id");
  });

  it("server errors keep their status and message", async () => {
    await withFetch(async () => new Response(JSON.stringify({ error: { code: "upstream_error", message: "invalid x-api-key" } }), { status: 502, headers: { "content-type": "application/json" } }), async () => {
      await expect(httpModel(settings, { retries: 0 })({ messages: [{ role: "user", content: "hi" }], tools: [] })).rejects.toMatchObject({ status: 502, message: "invalid x-api-key" });
    });
  });

  it("viaPlatform preserves anthropic_content and reasoning_details and restores Turnstile on transient retry", async () => {
    resetPlatformForTests({
      models: [{ id: "pm_claude", model: "claude-sonnet", label: "Claude", provider: "anthropic", provider_label: "Anthropic", family: "anthropic", free: false, default: true }],
    });
    const platformSettings = { baseUrl: PLATFORM_BASE, model: "pm_claude", apiKey: "" };
    const sent: Record<string, unknown>[] = [];
    let chatCalls = 0;
    const native = [{ type: "thinking", thinking: "step", signature: "sig1" }];
    const reasoning = [{ type: "reasoning.text", text: "because" }];
    setTurnstileToken("ts-tok-1");
    vi.useFakeTimers();
    try {
      await withFetch(async (url, init) => {
        if (url === "/api/ai/platform-models") return new Response(JSON.stringify({ models: [] }), { status: 200, headers: { "content-type": "application/json" } });
        if (url === "/api/ai/allowance") return new Response(JSON.stringify(null), { status: 200, headers: { "content-type": "application/json" } });
        expect(url).toBe("/api/platform/chat");
        chatCalls++;
        sent.push(JSON.parse(String(init.body)));
        if (chatCalls === 1) {
          return new Response(JSON.stringify({ error: { code: "service_unavailable", message: "overloaded" } }), { status: 503, headers: { "content-type": "application/json" } });
        }
        return sse(['data: {"choices":[{"delta":{"content":"Done"}}]}\n\n', "data: [DONE]\n\n"]);
      }, async () => {
        const p = httpModel(platformSettings, { retries: 1 })({
          messages: [
            { role: "user", content: "hi" },
            { role: "assistant", content: "prev", anthropic_content: native, reasoning_details: reasoning },
            { role: "user", content: "next" },
          ],
          tools: [],
        });
        await vi.advanceTimersByTimeAsync(1500);
        const msg = await p;
        expect(msg.content).toBe("Done");
      });
    } finally {
      vi.useRealTimers();
    }
    expect(chatCalls).toBe(2);
    expect(sent[0].turnstile).toBe("ts-tok-1");
    expect(sent[1].turnstile).toBe("ts-tok-1");
    expect(takeTurnstileToken()).toBeNull();
    const msgs = sent[0].messages as Record<string, unknown>[];
    expect(msgs[1].anthropic_content).toEqual(native);
    expect(msgs[1].reasoning_details).toEqual(reasoning);
  });

  it("never falls back to credential-less viaDirect on 401 when keyOnServer is set or gc-server returns JSON 401", async () => {
    const urls1: string[] = [];
    await withFetch(async (url) => {
      urls1.push(url);
      return new Response("Unauthorized", { status: 401 });
    }, async () => {
      await expect(
        httpModel({ baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", apiKey: "", keyOnServer: true }, { retries: 0 })({
          messages: [{ role: "user", content: "hi" }],
          tools: [],
        }),
      ).rejects.toMatchObject({ status: 401 });
    });
    expect(urls1).toEqual(["/api/ai/chat"]);

    const urls2: string[] = [];
    await withFetch(async (url) => {
      urls2.push(url);
      return new Response(JSON.stringify({ error: { code: "unauthorized", message: "authentication required" } }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    }, async () => {
      await expect(
        httpModel({ baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", apiKey: "sk-local" }, { retries: 0 })({
          messages: [{ role: "user", content: "hi" }],
          tools: [],
        }),
      ).rejects.toMatchObject({ status: 401, message: "authentication required" });
    });
    expect(urls2).toEqual(["/api/ai/chat"]);
  });

  it("handles direct-mode HTTP 402 cleanly without misreporting AI or voice 402s as a document trial expiry", async () => {
    await withFetch(async (url) => {
      if (url === "/api/ai/chat") return new Response("Not found", { status: 404 });
      return new Response(JSON.stringify({ message: "Insufficient credits on your OpenRouter account" }), {
        status: 402,
        headers: { "content-type": "application/json" },
      });
    }, async () => {
      let caught: unknown;
      try {
        await httpModel({ baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini", apiKey: "sk-or" }, { retries: 0 })({
          messages: [{ role: "user", content: "hi" }],
          tools: [],
        });
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(ApiError);
      expect(caught).toMatchObject({ status: 402, message: "Insufficient credits on your OpenRouter account" });
      expect(friendlyError(caught)).toBe("Insufficient credits on your OpenRouter account.");
    });

    // Non-plain direct 402 falls back to a billing/credits message, not the generic server error.
    expect(friendlyError(new ApiError(402, "ERR_PAYMENT_REQUIRED_402"))).toMatch(/credit|billing/i);
    expect(friendlyError(new ApiError(402, "ERR_PAYMENT_REQUIRED_402"))).not.toMatch(/free trial|create more documents/i);

    // Server payment_required for AI allowance or voice minutes never falls through to document-plan trial copy.
    const voice402 = new ApiError(402, "ERR_VOICE_CAP", { error: { code: "payment_required", message: "ERR_VOICE_CAP", details: { reason: "voice_minutes" } } });
    expect(friendlyError(voice402)).not.toMatch(/free trial|create more documents/i);
    expect(friendlyError(voice402)).toMatch(/voice/i);

    const ai402 = new ApiError(402, "ERR_AI_CAP", { error: { code: "payment_required", message: "ERR_AI_CAP", details: { kind: "monthly" } } });
    expect(friendlyError(ai402)).not.toMatch(/free trial|create more documents/i);
    expect(friendlyError(ai402)).toMatch(/AI allowance/i);
  });
});

describe("scripted model placeholders", () => {
  it("splices earlier tool results into later calls", () => {
    const results = [{ regions: [{ ref: "region:s1:a+b" }] }, { feature: { id: "f7" } }];
    expect(resolvePlaceholders({ profiles: ["${0.regions.0.ref}"], plane: "face:${1.feature.id}.end", n: "${last.feature}" }, results)).toEqual({
      profiles: ["region:s1:a+b"],
      plane: "face:f7.end",
      n: { id: "f7" },
    });
  });
});

describe("change summary", () => {
  const doc = (features: Record<string, unknown>, variables: Record<string, string> = {}): Document =>
    ({ id: "d", name: "d", tabs: { t: { id: "t", name: "PS", order: "V", kind: { type: "part_studio", variables, features } } } }) as Document;
  const f = (id: string, name: string, kind: string, params: Record<string, unknown> = {}) => ({ id, name, kind, order: id, suppressed: false, params });

  it("titles a request in the history's voice", () => {
    const feat = (d: Document, id: string): Feature => (d.tabs.t.kind as { features: Record<string, Feature> }).features[id];
    const after = doc({ s: f("s", "Sketch 2", "sketch"), h: f("h", "Hole 1", "hole", { points: { t: "refs", v: ["a", "b", "c", "d"] } }), e: f("e", "Extrude 1", "extrude") });
    const before = doc({ e: f("e", "Extrude 1", "extrude"), x: f("x", "Fillet 1", "fillet") });
    const s = summarizeChanges([
      { op: "add_feature", tab: "t", feature: feat(after, "s") },
      { op: "batch", ops: [{ op: "add_feature", tab: "t", feature: feat(after, "h") }] },
      { op: "set_param", tab: "t", feature: "e", key: "depth", value: { t: "expr", v: "12 mm" } },
      { op: "delete_feature", tab: "t", feature: "x" },
      { op: "set_variable", tab: "t", name: "width", expr: "80 mm" },
    ], before, after, "t");
    expect(s.title).toBe("Assistant: added a sketch and 4 holes, changed Extrude 1, deleted Fillet 1 and set width = 80 mm");
    expect(s.items.map((i) => i.verb)).toEqual(["added", "added", "changed", "deleted", "variable"]);
    expect(s.featureIds).toEqual(["s", "h", "e"]);
  });

  it("a feature added and deleted in the same request is not listed", () => {
    const before = doc({});
    const s = summarizeChanges([
      { op: "add_feature", tab: "t", feature: f("a", "Sketch 1", "sketch") as never },
      { op: "delete_feature", tab: "t", feature: "a" },
    ], before, before, "t");
    expect(s.items).toEqual([]);
    expect(s.title).toBe("Assistant: no changes");
  });
});
