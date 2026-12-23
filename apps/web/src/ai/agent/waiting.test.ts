/**
 * A reasoning model's wait (DeepSeek): what the stream says before the first word, how the loop passes it on, the
 * reasoning that must go back with a tool loop, and what happens when thinking uses up the answer's room.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { AiSettings } from "../settings";
import { WORKED } from "./everyday";
import { fakeStudio, loadWasm } from "./fakeStudio";
import { httpModel, messagesFor, messageOf, readStream, textOf, type ChatModel, type LlmMessage, type ModelWait } from "./llm";
import { runAgent, type WaitSignal } from "./loop";
import { messagesSize } from "./trim";

beforeAll(loadWasm);
const enc = new TextEncoder();
const stream = (chunks: string[]) => new ReadableStream<Uint8Array>({ start(c) { for (const s of chunks) c.enqueue(enc.encode(s)); c.close(); } });
const data = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
const delta = (d: unknown) => data({ choices: [{ index: 0, delta: d }] });
const realFetch = globalThis.fetch;
afterEach(() => void (globalThis.fetch = realFetch));

// The shape of api-docs.deepseek.com: keep-alive comments, reasoning_content, then the calls.
const THINKS = [
  ": keep-alive\n\n",
  delta({ role: "assistant", content: null, reasoning_content: "The stand needs " }),
  delta({ reasoning_content: "a base." }),
  delta({ tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "add_extrude", arguments: "{}" } }] }),
  delta({ tool_calls: [{ index: 1, id: "c2", type: "function", function: { name: "add_shell", arguments: "{}" } }] }),
  data({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 900, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 700 } } }),
  "data: [DONE]\n\n",
];
const deepseek: AiSettings = { baseUrl: "https://api.deepseek.com", model: "deepseek-v4-pro", apiKey: "sk-test" };
const ask = { messages: [{ role: "user" as const, content: "a stand" }], tools: [] };

describe("the stream before the first word", () => {
  it("says queued, then thinking with how much, and keeps the reasoning and both calls", async () => {
    const waits: ModelWait[] = [];
    const msg = await readStream(stream(THINKS), undefined, undefined, undefined, undefined, (w) => waits.push(w));
    expect(waits).toEqual([{ phase: "queued", chars: 0 }, { phase: "thinking", chars: 16 }, { phase: "thinking", chars: 23 }]);
    expect(msg.reasoning_content).toBe("The stand needs a base.");
    expect(msg.tool_calls?.map((c) => c.function.name)).toEqual(["add_extrude", "add_shell"]);
  });
  it("counts OpenRouter's reasoning once, though it comes in two fields, and keeps its blocks alone", async () => {
    const waits: ModelWait[] = [];
    const msg = await readStream(stream([delta({ reasoning: "Planar.", reasoning_details: [{ type: "reasoning.text", text: "Planar.", index: 0 }] }), delta({ content: "Done." }), "data: [DONE]\n\n"]), undefined, undefined, undefined, undefined, (w) => waits.push(w));
    expect(waits).toEqual([{ phase: "thinking", chars: 7 }]);
    expect(msg).toMatchObject({ content: "Done.", reasoning_details: [{ text: "Planar." }] });
    expect(msg.reasoning_content).toBeUndefined();
  });
});

describe("DeepSeek's reasoning in a tool loop", () => {
  const turn: LlmMessage = { role: "assistant", content: null, reasoning_content: "The stand needs a base.", tool_calls: [{ id: "c1", type: "function", function: { name: "f", arguments: "{}" } }] };
  it("goes back to DeepSeek only, counts as context, and is read from a whole answer too", () => {
    expect(messagesFor(deepseek, [turn])[0]).toEqual(turn);
    expect(messagesFor({ baseUrl: "https://api.openai.com/v1" }, [turn])[0]).not.toHaveProperty("reasoning_content");
    expect(messagesFor({ baseUrl: "https://notdeepseek.com" }, [turn])[0]).not.toHaveProperty("reasoning_content");
    expect(messagesSize([turn])).toBeGreaterThan(messagesSize([{ ...turn, reasoning_content: undefined }]));
    expect(messageOf({ choices: [{ message: { role: "assistant", content: "ok", reasoning_content: "hm" } }] }).reasoning_content).toBe("hm");
  });
  it("goes back through Thrivima's keys, with the effort the request asks for", async () => {
    const bodies: Record<string, unknown>[] = [];
    globalThis.fetch = (async (_u: string, i: RequestInit) => {
      if (i?.body) bodies.push(JSON.parse(String(i.body)));
      return new Response(stream(["data: [DONE]\n\n"]), { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as typeof fetch;
    const platform: AiSettings = { baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-4-hydrogen", apiKey: "" };
    const waits: ModelWait[] = [];
    await httpModel(platform)({ messages: [...ask.messages, turn], tools: [], effort: "low", onWait: (w) => waits.push(w) });
    await httpModel(platform)(ask);
    expect(bodies[0]).toMatchObject({ effort: "low", messages: [{}, { reasoning_content: "The stand needs a base." }] });
    expect(bodies[1]).not.toHaveProperty("effort");
    // The server answered: the host has it, though nothing was written yet.
    expect(waits[0]).toEqual({ phase: "queued", chars: 0 });
  });
  it("asks DeepSeek itself for the effort by its own name when the browser calls it", async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    globalThis.fetch = (async (u: string, i: RequestInit) => {
      calls.push({ url: String(u), body: JSON.parse(String(i.body)) });
      return calls.length === 1 ? new Response("Not found", { status: 404 }) : new Response(stream(["data: [DONE]\n\n"]), { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as typeof fetch;
    await httpModel(deepseek)({ ...ask, effort: "low" });
    expect(calls[1].url).toBe("https://api.deepseek.com/v1/chat/completions");
    expect(calls[1].body.reasoning_effort).toBe("low");
  });
});

describe("the loop while it waits", () => {
  const call = (id: string, c: { name: string; args: unknown }) => ({ id, type: "function" as const, function: { name: c.name, arguments: JSON.stringify(c.args) } });
  /** A model that thinks aloud: `think` characters in pieces of 100, then its answer. */
  const thinker = (turns: { think: number; message: LlmMessage; finish?: string }[]): { model: ChatModel; asked: string[] } => {
    const asked: string[] = [];
    let i = 0;
    return {
      asked,
      model: async (req) => {
        asked.push(textOf(req.messages.at(-1)!.content));
        const t = turns[i++];
        req.onWait?.({ phase: "queued", chars: 0 });
        for (let n = 100; n <= t.think; n += 100) req.onWait?.({ phase: "thinking", chars: n });
        if (t.message.tool_calls) req.onToolDraft?.({ name: t.message.tool_calls[0].function.name, chars: 1 });
        // Late reasoning must not bring the waiting back once a call is being written.
        req.onWait?.({ phase: "thinking", chars: 99_999 });
        if (t.finish) req.onFinish?.(t.finish);
        return t.message;
      },
    };
  };

  it("tells the panel asking, queued, thinking now and then, and null when the answer starts", async () => {
    const seen: (WaitSignal | null)[] = [];
    const { model } = thinker([
      { think: 1000, message: { role: "assistant", content: null, tool_calls: WORKED[1].calls.map((c, i) => call(`c${i}`, c)) } },
      { think: 0, message: { role: "assistant", content: "Ready." } },
    ]);
    await runAgent({ host: fakeStudio().host, model, history: [], prompt: "a pen holder", plain: true, events: { onWait: (w) => seen.push(w) } });
    const one = seen.slice(0, seen.indexOf(null) + 1);
    expect(one.map((w) => w && [w.phase, w.chars])).toEqual([["asking", 0], ["queued", 0], ["thinking", 100], ["thinking", 500], ["thinking", 900], null]);
    expect(one[0]).toEqual({ phase: "asking", chars: 0, answer: 1, again: false });
    expect(seen[one.length]).toMatchObject({ phase: "asking", answer: 2, again: false });
    expect(seen.at(-1)).toBeNull();
  });

  it("asked again after thinking used up the room: told to act, with little thinking, and the panel knows", async () => {
    const seen: (WaitSignal | null)[] = [];
    const efforts: unknown[] = [];
    const { model, asked } = thinker([
      { think: 200, message: { role: "assistant", content: null, reasoning_content: "…" }, finish: "length" },
      { think: 0, message: { role: "assistant", content: "Hello." } },
    ]);
    const out = await runAgent({ host: fakeStudio().host, model: (r) => (efforts.push(r.effort), model(r)), history: [], prompt: "hi", events: { onWait: (w) => seen.push(w) } });
    expect(out.reply).toBe("Hello.");
    expect(asked[1]).toMatch(/ran out of room while still planning/);
    expect(efforts).toEqual([undefined, "low"]);
    expect(seen.filter((w) => w?.phase === "asking").map((w) => w!.again)).toEqual([false, true]);
  });
});

describe("several calls in one answer", () => {
  const answers = (turns: { name: string; args: unknown }[][]): ChatModel => {
    let i = 0;
    return async () => {
      const calls = turns[i++];
      return calls ? { role: "assistant", content: null, tool_calls: calls.map((c, k) => ({ id: `c${i}_${k}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })) } : { role: "assistant", content: "Ready." };
    };
  };
  const box = WORKED.find((w) => /box with a lid/.test(w.ask))!.calls;

  it("a first step that fails takes the rest with it, and that is one failed attempt, not seven", async () => {
    const studio = fakeStudio();
    const broken = [{ name: "create_sketch", args: { ...box[0].args, plane: "plane:sideways" } }, ...box.slice(1, 3), box[4], box[6]];
    const out = await runAgent({ host: studio.host, model: answers([broken, box]), history: [], prompt: "a box with a lid", plain: true });
    expect(out.steps.slice(0, broken.length).every((s) => s.status === "error")).toBe(true);
    // Counted one by one this stopped at four, before the model could send it again.
    expect(out.rolledBack).toBeUndefined();
    expect(out.reply).toBe("Ready.");
    expect(studio.features()).toHaveLength(box.length);
  });

  it("still gives up after four failed answers, naming the first cause", async () => {
    const bad = [{ name: "create_sketch", args: { ...box[0].args, plane: "plane:sideways" } }, box[1]];
    const out = await runAgent({ host: fakeStudio().host, model: answers([bad, bad, bad, bad]), history: [], prompt: "a box", plain: true });
    expect(out.rolledBack).toMatch(/4 attempts in a row.*sideways/);
  });

  it("a hole goes in a face named by the call before it, in the one-step tool too", async () => {
    const studio = fakeStudio();
    const [sketch, extrude] = WORKED[2].calls;
    const out = await runAgent({ host: studio.host, model: answers([[sketch, extrude, { name: "create_hole", args: { face: "face:Key ring tag.end", x_mm: 10, y_mm: 0, diameter_mm: 4 } }]]), history: [], prompt: "a tag with a hole", plain: true });
    expect(out.steps.map((s) => [s.status, s.status === "ok" ? "" : s.detail])).toEqual([["ok", ""], ["ok", ""], ["ok", ""]]);
    const drawnOn = studio.features().find((f) => f.kind === "sketch" && f.name !== "Tag outline")!.params.plane;
    expect(drawnOn).toEqual({ t: "refs", v: [`face:${studio.features()[1].id}.end`] });
  });

  it("a stand is made wider and its outline redrawn in one answer", async () => {
    const studio = fakeStudio();
    const [sketch, extrude] = WORKED[0].calls;
    await runAgent({ host: studio.host, model: answers([[sketch, extrude]]), history: [], prompt: "a phone stand", plain: true });
    const points = (sketch.args.entities as { points: number[][] }[])[0].points.map(([y, z]) => [y * 1.25, z * 1.25]);
    const out = await runAgent({
      host: studio.host,
      model: answers([[
        { name: "edit_sketch", args: { sketch: "Stand side", remove: ["p"], add_entities: [{ type: "polyline", id: "p", points, fixed: true }] } },
        { name: "edit_feature", args: { feature: "Phone stand", params: { depth: 95 } } },
      ]]),
      history: [],
      prompt: "make it bigger",
      plain: true,
    });
    expect(out.steps.map((s) => [s.status, s.status === "ok" ? "" : s.detail])).toEqual([["ok", ""], ["ok", ""]]);
    expect(studio.features()).toHaveLength(2);
    expect(studio.features()[1].params.depth).toEqual({ t: "expr", v: "95 mm" });
  });
});
