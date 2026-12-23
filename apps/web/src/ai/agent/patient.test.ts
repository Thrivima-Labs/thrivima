import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/http";
import type { AgentHost } from "./host";
import type { ChatModel, ChatRequest } from "./llm";
import { type Net, patientHost, patientModel } from "./patient";

function phone() {
  const watchers = new Set<() => void>();
  const state = { online: true, visible: true };
  const net: Net = { online: () => state.online, visible: () => state.visible, watch: (f) => (watchers.add(f), () => void watchers.delete(f)) };
  return { net, watchers, set: (s: Partial<typeof state>) => (Object.assign(state, s), [...watchers].forEach((f) => f())) };
}
const broken = () => new TypeError("network error");
const said = { role: "assistant" as const, content: "Done." };
const ask = (o: Partial<ChatRequest> = {}): ChatRequest => ({ messages: [], tools: [], requestId: "r1", ...o });
/** A model that never answers by itself; `end` breaks or answers the step that is running. */
function wire() {
  const calls: { req: ChatRequest; end: (r: Error | typeof said) => void }[] = [];
  const model: ChatModel = (req) =>
    new Promise((ok, no) => {
      req.signal?.addEventListener("abort", () => no(new DOMException("Aborted", "AbortError")));
      calls.push({ req, end: (r) => (r instanceof Error ? no(r) : ok(r)) });
    });
  return { calls, model };
}
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }));
afterEach(() => vi.useRealTimers());

describe("a step whose connection breaks", () => {
  it("is sent again under the same id once the phone is online and in front", async () => {
    const p = phone(), w = wire(), told: boolean[] = [];
    const out = patientModel(w.model, { onOffline: (g) => told.push(g), net: p.net })(ask());
    await tick();
    w.calls[0].req.onWait?.({ phase: "queued", chars: 0 });
    p.set({ online: false });
    w.calls[0].end(broken());
    await tick(60_000);
    expect(w.calls).toHaveLength(1);
    expect(told).toEqual([true]);
    p.set({ visible: false });
    p.set({ online: true });
    await tick(60_000);
    expect(w.calls).toHaveLength(1);
    p.set({ visible: true });
    await tick(1000);
    expect(w.calls.map((c) => c.req.requestId)).toEqual(["r1", "r1"]);
    w.calls[1].end(said);
    expect(await out).toEqual(said);
    expect(told).toEqual([true, false]);
    expect(p.watchers.size).toBe(0);
  });

  it("is sent again when a stream that had begun breaks, up to three times", async () => {
    const p = phone(), w = wire();
    const out = patientModel(w.model, { onOffline: () => {}, net: p.net })(ask());
    const failed = expect(out).rejects.toThrow("network error");
    for (let i = 0; i < 4; i++) {
      await tick(10_000);
      expect(w.calls).toHaveLength(i + 1);
      w.calls[i].req.onWait?.({ phase: "thinking", chars: 9 });
      w.calls[i].end(broken());
    }
    await tick(60_000);
    await failed;
    expect(w.calls).toHaveLength(4);
  });

  it("does not add the second answer's words to the first's", async () => {
    const p = phone(), w = wire(), words: string[] = [];
    const out = patientModel(w.model, { onOffline: () => {}, net: p.net })(ask({ onText: (d) => words.push(d) }));
    await tick();
    w.calls[0].req.onText?.("I will");
    w.calls[0].end(broken());
    await tick(1000);
    w.calls[1].req.onText?.("I will make");
    w.calls[1].end(said);
    await out;
    expect(words).toEqual(["I will"]);
  });

  it("is given up when the page comes back to a stream that has died in silence", async () => {
    const p = phone(), w = wire();
    void patientModel(w.model, { onOffline: () => {}, net: p.net })(ask());
    await tick();
    // A glance at another app changes nothing.
    p.set({ visible: false });
    await tick(2000);
    p.set({ visible: true });
    await tick(60_000);
    expect(w.calls).toHaveLength(1);
    // Away for a while, and it goes on talking: it lives.
    p.set({ visible: false });
    await tick(60_000);
    p.set({ visible: true });
    w.calls[0].req.onWait?.({ phase: "thinking", chars: 900 });
    await tick(60_000);
    expect(w.calls).toHaveLength(1);
    p.set({ visible: false });
    await tick(60_000);
    p.set({ visible: true });
    await tick(13_000);
    expect(w.calls).toHaveLength(2);
  });
});

describe("an answer the model host cut off", () => {
  it("is asked for again without a word about the internet, and fails after three", async () => {
    const p = phone(), told: boolean[] = [];
    const cut = new ApiError(502, "the model host ended the answer early");
    const once = vi.fn<ChatModel>().mockRejectedValueOnce(cut).mockResolvedValue(said);
    const good = patientModel(once, { onOffline: (g) => told.push(g), net: p.net })(ask());
    await tick(1000);
    expect(await good).toEqual(said);
    const always = vi.fn<ChatModel>().mockRejectedValue(cut);
    const bad = expect(patientModel(always, { onOffline: (g) => told.push(g), net: p.net })(ask())).rejects.toBe(cut);
    await tick(60_000);
    await bad;
    expect(always).toHaveBeenCalledTimes(4);
    expect(told).toEqual([]);
  });
});

describe("a rebuild", () => {
  const over = (regenPreview: AgentHost["regenPreview"]) => ({ regenPreview, nextId: () => "id7", get readOnly() { return false; } }) as unknown as AgentHost;

  it("waits for the internet, then runs again with the same work", async () => {
    const p = phone(), told: boolean[] = [];
    const build = vi.fn().mockRejectedValueOnce(broken()).mockResolvedValue({ bodies: [] });
    const host = patientHost(over(build), { net: p.net, onOffline: (g) => told.push(g) });
    expect([host.nextId(), host.readOnly]).toEqual(["id7", false]);
    p.set({ online: false });
    const out = host.regenPreview!([]);
    await tick(60_000);
    expect(build).toHaveBeenCalledTimes(1);
    p.set({ online: true });
    await tick(1000);
    expect(await out).toEqual({ bodies: [] });
    expect(told).toEqual([true, false]);
  });

  it("gives a busy service time, and passes on a no", async () => {
    const p = phone();
    const busy = vi.fn().mockRejectedValueOnce(new ApiError(429, "busy")).mockRejectedValueOnce(new ApiError(500, "down")).mockResolvedValue({ bodies: [] });
    const out = patientHost(over(busy), { net: p.net }).regenPreview!([]);
    await tick(5000);
    expect(await out).toEqual({ bodies: [] });
    const no = vi.fn().mockRejectedValue(new ApiError(400, "no such tab"));
    await expect(patientHost(over(no), { net: p.net }).regenPreview!([])).rejects.toThrow("no such tab");
    expect(no).toHaveBeenCalledTimes(1);
  });
});

describe("what is not a broken connection", () => {
  it("fails at once: a server's no, or a server nobody can reach while the phone is online", async () => {
    const p = phone();
    for (const e of [new Error("no"), broken()]) {
      const model = vi.fn<ChatModel>().mockRejectedValue(e);
      await expect(patientModel(model, { onOffline: () => {}, net: p.net })(ask())).rejects.toBe(e);
      expect(model).toHaveBeenCalledTimes(1);
    }
  });

  it("stops when the person stops it, also while it waits", async () => {
    const p = phone(), w = wire(), ac = new AbortController(), told: boolean[] = [];
    const out = patientModel(w.model, { onOffline: (g) => told.push(g), net: p.net })(ask({ signal: ac.signal }));
    const stopped = expect(out).rejects.toMatchObject({ name: "AbortError" });
    await tick();
    p.set({ online: false });
    w.calls[0].end(broken());
    await tick(1000);
    ac.abort();
    await stopped;
    p.set({ online: true });
    await tick(10_000);
    expect(w.calls).toHaveLength(1);
    expect(told.at(-1)).toBe(false);
  });
});
