import { describe, expect, it } from "vitest";
import { backgroundRoom, DEFAULT_WORKERS, RegenQueue } from "./regenQueue";

/** A request that answers when told to, and fails with AbortError when its signal fires. */
function gated(log: string[], name: string) {
  let open: ((v: string) => void) | null = null;
  let fail: ((e: unknown) => void) | null = null;
  const calls: AbortSignal[] = [];
  let release: (() => void) | null = null;
  const run = (signal?: AbortSignal, rel?: () => void) => {
    log.push(`start ${name}`);
    if (signal) calls.push(signal);
    release = rel ?? null;
    return new Promise<string>((res, rej) => {
      open = res;
      fail = rej;
      signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")));
    });
  };
  return {
    run,
    answer: (v = name) => open!(v),
    fail: (e: unknown) => fail!(e),
    /** The server's answer has arrived; decoding goes on. */
    received: () => release!(),
    calls,
  };
}
const flush = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
};

describe("backgroundRoom", () => {
  it("keeps a worker free for every foreground request, and uses all but one otherwise", () => {
    expect(backgroundRoom(6, 0)).toBe(5);
    expect(backgroundRoom(6, 1)).toBe(5);
    expect(backgroundRoom(6, 2)).toBe(4);
    expect(backgroundRoom(2, 0)).toBe(2);
    expect(backgroundRoom(2, 1)).toBe(1);
    expect(backgroundRoom(1, 0)).toBe(2);
    expect(backgroundRoom(1, 1)).toBe(0);
  });
});

describe("RegenQueue", () => {
  it("sends the visible tab's request first, even when the others were asked before it in the same task", async () => {
    const q = new RegenQueue(2);
    const log: string[] = [];
    const bg = ["a", "b", "c", "d"].map((n) => gated(log, n));
    const fg = gated(log, "visible");
    // One commit's effects: children's (an assembly's sources, ghosts) before the studio's own.
    const out = bg.map((g) => q.background(g.run));
    const front = q.foreground((rel) => fg.run(undefined, rel), true);
    await flush();
    // Two workers: one for the visible tab, one beside it.
    expect(log).toEqual(["start visible", "start a"]);
    fg.answer();
    await front;
    await flush();
    // Then the rest, as many as the server has workers to spare.
    expect(log).toEqual(["start visible", "start a", "start b"]);
    bg[0].answer();
    await flush();
    expect(log.at(-1)).toBe("start c");
    bg[1].answer();
    await flush();
    expect(log.at(-1)).toBe("start d");
    bg[2].answer();
    bg[3].answer();
    expect(await Promise.all(out)).toEqual(["a", "b", "c", "d"]);
  });

  it("fills the workers to spare beside the visible tab on a bigger server", async () => {
    const q = new RegenQueue(6);
    const log: string[] = [];
    const bg = ["a", "b", "c", "d", "e", "f", "g"].map((n) => gated(log, n));
    const fg = gated(log, "visible");
    const out = bg.map((g) => q.background(g.run));
    const front = q.foreground(() => fg.run(), true);
    await flush();
    expect(log).toEqual(["start visible", "start a", "start b", "start c", "start d", "start e"]);
    fg.answer();
    await front;
    bg.slice(0, 5).forEach((g) => g.answer());
    await flush();
    bg.slice(5).forEach((g) => g.answer());
    await Promise.all(out);
    expect(q.stats()).toMatchObject({ foreground: 0, background: 0, waiting: 0 });
  });

  it("cancels background work for a tab switched to on a small server, and asks it again after", async () => {
    const q = new RegenQueue(2);
    const log: string[] = [];
    const a = gated(log, "a");
    const b = gated(log, "b");
    const pa = q.background(a.run);
    const pb = q.background(b.run);
    await flush();
    expect(log).toEqual(["start a", "start b"]);
    const sw = gated(log, "switched");
    const front = q.foreground(() => sw.run(), true);
    await flush();
    // The newest goes; the oldest (furthest along) keeps the one worker left beside it.
    expect(a.calls[0].aborted).toBe(false);
    expect(b.calls[0].aborted).toBe(true);
    expect(log).toEqual(["start a", "start b", "start switched"]);
    sw.answer();
    await front;
    await flush();
    // Asked again, and not dropped: the caller gets the second answer.
    expect(log).toEqual(["start a", "start b", "start switched", "start b"]);
    a.answer();
    b.answer("b again");
    expect(await Promise.all([pa, pb])).toEqual(["a", "b again"]);
  });

  it("cancels a background request at most once, so a busy editor cannot starve it", async () => {
    const q = new RegenQueue(1);
    const log: string[] = [];
    const a = gated(log, "a");
    const pa = q.background(a.run);
    await flush();
    for (let i = 0; i < 2; i++) {
      const f = gated(log, `edit${i}`);
      const p = q.foreground(() => f.run(), true);
      await flush();
      f.answer();
      await p;
      await flush();
    }
    // Cancelled by the first edit only; the second one left it running.
    expect(a.calls.map((s) => s.aborted)).toEqual([true, false]);
    a.answer();
    expect(await pa).toBe("a");
  });

  it("does not cancel for a preview, but starts nothing new that would take its worker", async () => {
    const q = new RegenQueue(2);
    const log: string[] = [];
    const a = gated(log, "a");
    const b = gated(log, "b");
    const c = gated(log, "c");
    const pa = q.background(a.run);
    const pb = q.background(b.run);
    await flush();
    const pv = gated(log, "preview");
    const pp = q.foreground(() => pv.run(), false);
    const pc = q.background(c.run);
    await flush();
    expect(a.calls[0].aborted || b.calls[0].aborted).toBe(false);
    expect(log).toEqual(["start a", "start b", "start preview"]);
    pv.answer();
    await pp;
    a.answer();
    await flush();
    expect(log.at(-1)).toBe("start c");
    b.answer();
    c.answer();
    expect(await Promise.all([pa, pb, pc])).toEqual(["a", "b", "c"]);
  });

  it("passes a failure on and keeps going", async () => {
    const q = new RegenQueue(1);
    const log: string[] = [];
    const g = ["a", "b", "c"].map((n) => gated(log, n));
    const out = g.map((x) => q.background(x.run));
    await flush();
    g[0].fail(new Error("server went away"));
    await expect(out[0]).rejects.toThrow("server went away");
    await flush();
    expect(log).toEqual(["start a", "start b", "start c"]);
    g[1].answer();
    g[2].answer();
    expect(await Promise.all(out.slice(1))).toEqual(["b", "c"]);
    expect(q.stats()).toMatchObject({ foreground: 0, background: 0, waiting: 0 });
  });

  it("frees the foreground's worker when its request fails", async () => {
    const q = new RegenQueue(1);
    const log: string[] = [];
    const f = gated(log, "visible");
    const pf = q.foreground(() => f.run(), true);
    const b = gated(log, "b");
    const pb = q.background(b.run);
    await flush();
    expect(log).toEqual(["start visible"]);
    f.fail(new Error("no kernel"));
    await expect(pf).rejects.toThrow("no kernel");
    await flush();
    expect(log).toEqual(["start visible", "start b"]);
    b.answer();
    await pb;
  });

  it("takes more at once when the server says it has the workers, and remembers it for the next document", async () => {
    const q = new RegenQueue();
    expect(q.stats().workers).toBe(DEFAULT_WORKERS);
    const log: string[] = [];
    const g = ["a", "b", "c", "d", "e", "f"].map((n) => gated(log, n));
    const out = g.map((x) => q.background(x.run));
    await flush();
    expect(log).toHaveLength(DEFAULT_WORKERS - 1);
    q.setWorkers(6);
    await flush();
    expect(log).toHaveLength(5);
    g.slice(0, 5).forEach((x) => x.answer());
    await flush();
    g[5].answer();
    await Promise.all(out);
    expect(new RegenQueue().stats().workers).toBe(6);
  });

  it("lets the next request go once the server has answered, while this page still decodes", async () => {
    const q = new RegenQueue(1);
    const log: string[] = [];
    const g = ["a", "b"].map((n) => gated(log, n));
    const out = g.map((x) => q.background(x.run));
    await flush();
    // One worker still lets two go with nothing in the foreground.
    expect(log).toEqual(["start a", "start b"]);
    // With a foreground request too, c waits until all three have been answered: not decoded.
    const f = gated(log, "visible");
    const pf = q.foreground((rel) => f.run(undefined, rel), false);
    const c = gated(log, "c");
    const pc = q.background(c.run);
    f.received();
    g[0].received();
    g[1].received();
    await flush();
    // The foreground and both background answers arrived; none has finished decoding, yet c is on its way.
    expect(log.at(-1)).toBe("start c");
    f.answer();
    g.forEach((x) => x.answer());
    c.answer();
    await Promise.all([pf, pc, ...out]);
  });
});
