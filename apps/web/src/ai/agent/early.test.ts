/** The request sent before the design is open: the chat asks the same, takes the answer over, and nothing is asked twice. */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/http";
import { sendAhead } from "./early";
import { fakeStudio, loadWasm } from "./fakeStudio";
import { type FirstStep, firstStep } from "./firstStep";
import { workOutFirstStep } from "./firstStep.build";
import type { ChatModel, ChatRequest, LlmMessage } from "./llm";
import { runAgent } from "./loop";
import { scriptedModel } from "./scripted";

let first: FirstStep;
beforeAll(async () => {
  await loadWasm();
  first = await workOutFirstStep();
});

const WORDS = "a hook for my school bag";
const keep = () => ({ done: vi.fn(), giveBack: vi.fn(async () => undefined) });
const opened = (words = WORDS) => ({ ...firstStep(first, words, false), requestId: "r1" });
/** Counts what reaches the server. */
const counted = (answer: (r: ChatRequest) => Promise<LlmMessage>): { model: ChatModel; asked: ChatRequest[] } => {
  const asked: ChatRequest[] = [];
  return { asked, model: (r) => (asked.push(r), answer(r)) };
};

describe("a request sent ahead", () => {
  it("asks what the design's own chat asks, and answers its first step", async () => {
    const say = scriptedModel([{ say: "It is a hook." }]);
    const { model, asked } = counted((r) => (r.onWait?.({ phase: "queued", chars: 0 }), say(r)));
    const k = keep();
    const early = sendAhead(model, opened(), { keep: k });
    const waits: unknown[] = [];
    const out = await runAgent({ host: fakeStudio().host, model: early.model(model), history: [], prompt: WORDS, plain: true, requestId: early.requestId, events: { onWait: (w) => waits.push(w?.phase) } });
    expect(asked).toHaveLength(1);
    expect(out.reply).toContain("It is a hook.");
    expect(waits).toContain("queued");
    expect(k.done).toHaveBeenCalledOnce();
    expect(k.giveBack).not.toHaveBeenCalled();
  });

  it("is dropped where the chat asks something else", async () => {
    const { model, asked } = counted(scriptedModel([{ say: "one" }, { say: "two" }]));
    const early = sendAhead(model, opened("a pen holder"), { keep: keep() });
    await runAgent({ host: fakeStudio().host, model: early.model(model), history: [], prompt: WORDS, plain: true });
    expect(asked).toHaveLength(2);
    expect(asked[0].signal?.aborted).toBe(true);
  });

  it("gives its coins back when nobody takes it, and only once", async () => {
    vi.useFakeTimers();
    try {
      const { model, asked } = counted(() => new Promise(() => undefined));
      const k = keep();
      const early = sendAhead(model, { messages: [], tools: [], requestId: "r1" }, { keep: k, keepMs: 1000 });
      vi.advanceTimersByTime(1001);
      early.stop();
      expect(asked[0].signal?.aborted).toBe(true);
      expect(k.giveBack).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits as long as its chat needs once that is there, and is refused to one that comes too late", async () => {
    vi.useFakeTimers();
    try {
      const { model, asked } = counted(async () => ({ role: "assistant", content: "here" }));
      const req = { messages: [], tools: [], requestId: "r1" };
      const k = keep();
      const inTime = sendAhead(model, req, { keep: k, keepMs: 1000 });
      expect(inTime.take()).toBe(true);
      vi.advanceTimersByTime(5000);
      expect((await inTime.model(model)(req)).content).toBe("here");
      inTime.stop(); // the end of the chat's request
      expect([asked.length, k.giveBack.mock.calls.length]).toEqual([1, 0]);
      const late = sendAhead(model, req, { keep: k, keepMs: 1000 });
      vi.advanceTimersByTime(1001);
      expect([late.take(), k.giveBack.mock.calls.length]).toEqual([false, 1]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits longer while the line is gone, and gives its coins back once if nobody comes after that", () => {
    vi.useFakeTimers();
    try {
      let gone = true;
      const { model } = counted(() => new Promise(() => undefined));
      const ahead = () => {
        const k = keep();
        return { k, early: sendAhead(model, { messages: [], tools: [], requestId: "r1" }, { keep: k, keepMs: 1000, waits: () => gone }) };
      };
      const taken = ahead();
      const left = ahead();
      vi.advanceTimersByTime(5 * 60_000);
      expect(taken.early.take()).toBe(true);
      gone = false;
      vi.advanceTimersByTime(60_000);
      expect([taken.k.giveBack.mock.calls.length, left.k.giveBack.mock.calls.length, left.early.take()]).toEqual([0, 1, false]);
      // A phone that never gets its line back does not hold it for ever.
      gone = true;
      const forever = ahead();
      vi.advanceTimersByTime(11 * 60_000);
      expect([forever.k.giveBack.mock.calls.length, forever.early.take()]).toEqual([1, false]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives its coins back when its chat ends before asking anything", () => {
    const k = keep();
    const early = sendAhead(counted(() => new Promise(() => undefined)).model, { messages: [], tools: [], requestId: "r1" }, { keep: k });
    early.take();
    early.stop();
    expect(k.giveBack).toHaveBeenCalledOnce();
  });

  it("says the server's refusal, and asks again after a lost connection", async () => {
    const req = { messages: [], tools: [], requestId: "r1" };
    const refused = counted(async () => Promise.reject(new ApiError(402, "Too few coins")));
    const a = sendAhead(refused.model, req, { keep: keep() });
    await expect(a.model(refused.model)(req)).rejects.toThrow("Too few coins");
    expect(refused.asked).toHaveLength(1);
    let n = 0;
    const lost = counted(async () => (n++ ? { role: "assistant", content: "here" } : Promise.reject(new TypeError("Failed to fetch"))));
    const b = sendAhead(lost.model, req, { keep: keep() });
    await new Promise((f) => setTimeout(f, 0));
    expect((await b.model(lost.model)(req)).content).toBe("here");
    expect(lost.asked).toHaveLength(2);
  });

  it("stops with the chat's own Stop", async () => {
    const req = { messages: [], tools: [], requestId: "r1" };
    const { model, asked } = counted(() => new Promise(() => undefined));
    const ac = new AbortController();
    void sendAhead(model, req, { keep: keep() }).model(model)({ ...req, signal: ac.signal });
    ac.abort();
    expect(asked[0].signal?.aborted).toBe(true);
  });
});
