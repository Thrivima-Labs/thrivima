/**
 * OpenRouter on the existing OpenAI-compatible path: what goes out (URL, headers, body) directly and through
 * the proxy, and how its streamed answers, tool calls, reasoning blocks and errors are read. Fetch is
 * mocked: no request leaves the test.
 */
import { afterEach, describe, expect, it } from "vitest";
import { OPENROUTER_BASE, type AiSettings } from "../settings";
import { httpModel, messagesFor, messageOf, readStream, type LlmMessage } from "./llm";

const KEY = "sk-or-v1-0123456789abcdef0123456789abcdef";
const settings: AiSettings = { baseUrl: OPENROUTER_BASE, model: "anthropic/claude-sonnet-5.5", apiKey: KEY };
const ask = { messages: [{ role: "user" as const, content: "Add a 10 mm hole" }], tools: [{ type: "function", function: { name: "add_hole", parameters: { type: "object" } } }] };

const enc = new TextEncoder();
const stream = (chunks: string[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (const s of chunks) c.enqueue(enc.encode(s));
      c.close();
    },
  });
const sse = (lines: string[], status = 200) => new Response(stream(lines), { status, headers: { "content-type": "text/event-stream" } });
const data = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;

type Call = { url: string; init: RequestInit };
const realFetch = globalThis.fetch;
function mockFetch(reply: (c: Call, n: number) => Response | Promise<Response>): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const c = { url: String(url), init };
    calls.push(c);
    return reply(c, calls.length);
  }) as typeof fetch;
  return calls;
}
const noServer = () => new Response("Not found", { status: 404 });

afterEach(() => {
  globalThis.fetch = realFetch;
  Reflect.deleteProperty(globalThis, "location");
});

// What OpenRouter streams for a tool call: a keep-alive comment, the call in pieces, the usage (with its cost) last.
const toolCallStream = [
  ": OPENROUTER PROCESSING\n\n",
  data({ id: "gen-1", object: "chat.completion.chunk", model: "anthropic/claude-sonnet-5.5", provider: "Anthropic", choices: [{ index: 0, delta: { role: "assistant", content: "Adding it. " } }] }),
  data({ id: "gen-1", choices: [{ index: 0, delta: { reasoning_details: [{ type: "reasoning.text", text: "The face is ", index: 0, format: "anthropic-claude-v1" }] } }] }),
  data({ id: "gen-1", choices: [{ index: 0, delta: { reasoning_details: [{ type: "reasoning.text", text: "planar.", signature: "sig-abc", index: 0 }] } }] }),
  data({ id: "gen-1", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "toolu_01", type: "function", function: { name: "add_hole", arguments: "" } }] } }] }),
  data({ id: "gen-1", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"diameter":' } }] } }] }),
  data({ id: "gen-1", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: "10}" } }] } }] }),
  data({ id: "gen-1", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls", native_finish_reason: "tool_use" }] }),
  data({ id: "gen-1", choices: [], usage: { prompt_tokens: 1200, completion_tokens: 40, total_tokens: 1240, prompt_tokens_details: { cached_tokens: 1000 }, cost: 0.0012 } }),
  "data: [DONE]\n\n",
];

describe("OpenRouter from the browser (no Thrivima server)", () => {
  it("posts to openrouter.ai's chat completions with the key as a bearer token and the app's attribution", async () => {
    Object.defineProperty(globalThis, "location", { value: { origin: "https://thrivima.com" }, configurable: true });
    const calls = mockFetch((_, n) => (n === 1 ? noServer() : sse(toolCallStream)));
    const msg = await httpModel(settings)(ask);
    expect(calls[0].url).toBe("/api/ai/chat");
    const direct = calls[1];
    expect(direct.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(direct.url).not.toContain(KEY);
    expect(direct.init.headers).toEqual({
      "content-type": "application/json",
      authorization: `Bearer ${KEY}`,
      "HTTP-Referer": "https://thrivima.com",
      "X-Title": "Thrivima",
      "X-OpenRouter-Title": "Thrivima",
    });
    const body = JSON.parse(String(direct.init.body));
    expect(body).toMatchObject({ model: "anthropic/claude-sonnet-5.5", stream: true, tool_choice: "auto", temperature: 0.2, tools: ask.tools, messages: ask.messages });
    // Nothing of the key in the body either.
    expect(String(direct.init.body)).not.toContain(KEY);
    expect(msg.tool_calls).toEqual([{ id: "toolu_01", type: "function", function: { name: "add_hole", arguments: '{"diameter":10}' } }]);
  });

  it("a refused request keeps OpenRouter's status and message, and a spent key is not retried", async () => {
    let n = 0;
    mockFetch((c) => {
      if (c.url === "/api/ai/chat") return noServer();
      n++;
      return new Response(JSON.stringify({ error: { code: 402, message: "Insufficient credits. Add more using https://openrouter.ai/credits" } }), { status: 402, headers: { "content-type": "application/json" } });
    });
    await expect(httpModel(settings)(ask)).rejects.toMatchObject({ status: 402, message: expect.stringContaining("Insufficient credits") });
    expect(n).toBe(1);
  });

  it("retries OpenRouter's rate limit", async () => {
    let n = 0;
    mockFetch((c) => {
      if (c.url === "/api/ai/chat") return noServer();
      n++;
      return n === 1 ? new Response(JSON.stringify({ error: { code: 429, message: "Rate limit exceeded" } }), { status: 429 }) : sse([data({ choices: [{ delta: { content: "ok" } }] }), "data: [DONE]\n\n"]);
    });
    expect((await httpModel(settings, { retries: 1 })(ask)).content).toBe("ok");
    expect(n).toBe(2);
  }, 10_000);
});

describe("OpenRouter through the Thrivima server", () => {
  it("names the saved key by provider and sends no key and no attribution of its own (the server adds it)", async () => {
    const calls = mockFetch(() => sse([data({ choices: [{ delta: { content: "Done." } }] }), "data: [DONE]\n\n"]));
    await httpModel({ ...settings, apiKey: "", keyOnServer: true })(ask);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("/api/ai/chat");
    const body = JSON.parse(String(calls[0].init.body));
    expect(body).toMatchObject({ base_url: OPENROUTER_BASE, api_key: "", provider: "openrouter", model: "anthropic/claude-sonnet-5.5", stream: true, vision: true });
    expect(calls[0].init.headers).not.toHaveProperty("HTTP-Referer");
  });

  it("a key typed in this browser goes in the request body, never the URL", async () => {
    const calls = mockFetch(() => sse(["data: [DONE]\n\n"]));
    await httpModel(settings)(ask);
    expect(calls[0].url).toBe("/api/ai/chat");
    expect(JSON.parse(String(calls[0].init.body))).toMatchObject({ api_key: KEY });
    expect(JSON.parse(String(calls[0].init.body))).not.toHaveProperty("provider");
  });
});

describe("OpenRouter's answers", () => {
  it("reads a streamed tool call, its usage, and joins the reasoning blocks to send back", async () => {
    const texts: string[] = [];
    const usage: unknown[] = [];
    const msg = await readStream(stream(toolCallStream), (t) => texts.push(t), undefined, (u) => usage.push(u));
    expect(texts).toEqual(["Adding it. "]);
    expect(msg.content).toBe("Adding it. ");
    expect(msg.tool_calls?.[0]).toMatchObject({ id: "toolu_01", function: { name: "add_hole", arguments: '{"diameter":10}' } });
    expect(usage).toEqual([{ prompt: 1200, cached: 1000, completion: 40 }]);
    expect(msg.reasoning_details).toEqual([{ type: "reasoning.text", text: "The face is planar.", signature: "sig-abc", index: 0, format: "anthropic-claude-v1" }]);
  });

  it("keeps the reasoning blocks of a whole (unstreamed) answer", () => {
    const details = [{ type: "reasoning.encrypted", data: "opaque", index: 0 }];
    const m = messageOf({ choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "f", arguments: "{}" } }], reasoning_details: details } }] });
    expect(m.reasoning_details).toEqual(details);
  });

  it("an error inside the stream (HTTP 200, finish_reason error) fails with OpenRouter's message", async () => {
    const lines = [
      data({ choices: [{ index: 0, delta: { content: "Half" } }] }),
      data({ id: "gen-2", object: "chat.completion.chunk", provider: "Google", error: { code: 502, message: "Provider returned error", metadata: { error_type: "provider_error" } }, choices: [{ index: 0, delta: { content: "" }, finish_reason: "error" }] }),
    ];
    await expect(readStream(stream(lines))).rejects.toMatchObject({ status: 502, message: "Provider returned error" });
  });

  it("an error body with HTTP 200 and no choices fails too", () => {
    expect(() => messageOf({ error: { code: 502, message: "Model is down" } })).toThrow("Model is down");
  });

  it("sends the reasoning blocks back to OpenRouter only, in the next request of the loop", async () => {
    const assistant: LlmMessage = { role: "assistant", content: null, tool_calls: [{ id: "toolu_01", type: "function", function: { name: "add_hole", arguments: "{}" } }], reasoning_details: [{ type: "reasoning.text", text: "t", signature: "s", index: 0 }] };
    const loop: LlmMessage[] = [{ role: "user", content: "go" }, assistant, { role: "tool", tool_call_id: "toolu_01", content: "{\"ok\":true}" }];
    expect(messagesFor(settings, loop)[1].reasoning_details).toEqual(assistant.reasoning_details);
    expect(messagesFor({ baseUrl: "https://api.openai.com/v1" }, loop)[1]).not.toHaveProperty("reasoning_details");

    // Over the wire: kept for OpenRouter, dropped for another host after a switch of model.
    const calls = mockFetch(() => sse(["data: [DONE]\n\n"]));
    await httpModel(settings)({ messages: loop, tools: [] });
    await httpModel({ baseUrl: "https://api.openai.com/v1", model: "gpt-5.5", apiKey: "sk" })({ messages: loop, tools: [] });
    expect(JSON.parse(String(calls[0].init.body)).messages[1].reasoning_details).toEqual(assistant.reasoning_details);
    expect(JSON.parse(String(calls[1].init.body)).messages[1]).not.toHaveProperty("reasoning_details");
  });
});
