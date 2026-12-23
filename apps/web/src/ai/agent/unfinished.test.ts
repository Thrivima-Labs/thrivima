import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Every page here is a fresh set of modules, and a busy machine takes its time over them.
vi.setConfig({ testTimeout: 30_000 });

/** Storage and events of one browser, shared by the pages opened in it. */
class Store {
  map = new Map<string, string>();
  get length() { return this.map.size; }
  key(i: number) { return [...this.map.keys()][i] ?? null; }
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, String(v)); }
  removeItem(k: string) { this.map.delete(k); }
}
/** Web Locks as far as they are used here: one holder per name, `ifAvailable`. */
class Locks {
  held = new Set<string>();
  async request(name: string, a: unknown, b?: (l: unknown) => unknown) {
    const f = (b ?? a) as (l: unknown) => unknown;
    if (this.held.has(name)) return f(null);
    this.held.add(name);
    try {
      return await f({ name });
    } finally {
      this.held.delete(name);
    }
  }
  query = async () => ({ held: [...this.held].map((name) => ({ name })) });
}

let disk: Store, locks: Locks | undefined, asked: string[], answer: (request: string) => [number, unknown];
let listeners: Map<string, ((e: unknown) => void)[]>;
const SHAPE = { tier: "guest", metered: true, paused: false, state: "ok", coins: { left: 5, total: 10, period: "day", resets_at: 0, fixed: true, prices: { small: 5, medium: 5, large: 5 } } };
const refusal = (reason: string): [number, unknown] => [409, { error: { details: { reason } } }];

/** A page opened in `tab` of this browser: its own modules, the browser's storage. */
async function open(tab: Store) {
  vi.resetModules();
  vi.stubGlobal("sessionStorage", tab);
  const [unfinished, platform, conv, status, owner] = await Promise.all([import("./unfinished"), import("../platform"), import("./conversation"), import("./phoneStatus"), import("./requestOwner")]);
  platform.resetPlatformForTests({ allowance: SHAPE as never });
  return { ...unfinished, ...conv, ...status, ...owner };
}
type Page = Awaited<ReturnType<typeof open>>;
const send = (p: Page, words = "a hook", o: { pays?: boolean } = {}) => {
  p.updateConversation("c", (l) => [...l, { id: "u1", role: "user", content: words }]);
  return p.keepRequest({ chat: "c", user: "u1", docId: "local-1", words, simple: true, pays: o.pays ?? true });
};
const kept = () => [...disk.map.keys()].filter((k) => k.startsWith("graphicad.ai.unfinished."));

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
  disk = new Store();
  locks = new Locks();
  asked = [];
  listeners = new Map();
  answer = () => [200, { returned: 5 }];
  vi.stubGlobal("localStorage", disk);
  vi.stubGlobal("navigator", { get locks() { return locks; }, onLine: true });
  vi.stubGlobal("addEventListener", (n: string, f: (e: unknown) => void) => listeners.set(n, [...(listeners.get(n) ?? []), f]));
  vi.stubGlobal("removeEventListener", (n: string, f: unknown) => listeners.set(n, (listeners.get(n) ?? []).filter((x) => x !== f)));
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/refund")) {
      const { request } = JSON.parse(String(init?.body)) as { request: string };
      asked.push(request + (init?.keepalive ? " (closing)" : ""));
      const [status, body] = answer(request);
      if (!status) throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify(body), { status });
    }
    if (url.includes("/coins")) return new Response(JSON.stringify({ recent: [{ request: "r1", at: 0, size: "small", price: 5, used: 5, refunded: false, settled: true }] }));
    return new Response(JSON.stringify(url.endsWith("/allowance") ? SHAPE : { models: [] }));
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a request that ends on its page", () => {
  it("leaves nothing behind when it made something", async () => {
    const p = await open(new Store());
    const r = send(p);
    r.sent("r1");
    expect(kept()).toHaveLength(1);
    r.done();
    expect([kept(), asked]).toEqual([[], []]);
  });

  it("gives its coins back when it made nothing, and says so only after the server has", async () => {
    const p = await open(new Store());
    const r = send(p);
    r.sent("r1");
    p.updateConversation("c", (l) => [...l, { id: "a1", role: "assistant", content: "", rolledBack: "Stopped. Nothing was changed." }]);
    const done = r.giveBack("a1");
    expect(p.loadConversation("c").at(-1)?.coins).toBeUndefined();
    await done;
    expect(p.loadConversation("c").at(-1)?.coins).toEqual({ used: 0, price: 0, refunded: true });
    expect([kept(), asked]).toEqual([[], ["r1"]]);
  });

  it("says what it used when the coins do not come back, and that nothing was taken when nothing was", async () => {
    const p = await open(new Store());
    const end = async (id: string, sent = true) => {
      const r = send(p);
      if (sent) r.sent("r1");
      p.updateConversation("c", (l) => [...l, { id, role: "assistant", content: "" }]);
      await r.giveBack(id);
      return p.loadConversation("c").at(-1)?.coins;
    };
    answer = () => refusal("daily");
    expect(await end("a1")).toEqual({ used: 5, price: 5, refunded: false });
    // Stopped before the first word: they had only been set aside. To the person they were gone, and are back.
    answer = () => [200, { returned: 0 }];
    expect(await end("a2")).toMatchObject({ used: 0, refunded: true });
    // Stopped before its first step was sent: nobody is asked.
    asked = [];
    expect(await end("a3", false)).toMatchObject({ used: 0, refunded: false });
    expect(asked).toEqual([]);
    expect(kept()).toEqual([]);
  });

  it("asks again when the server could not be reached", async () => {
    const p = await open(new Store());
    const r = send(p);
    r.sent("r1");
    p.updateConversation("c", (l) => [...l, { id: "a1", role: "assistant", content: "" }]);
    answer = () => [0, null];
    await r.giveBack("a1");
    expect(p.loadConversation("c").at(-1)?.coins).toBeUndefined();
    expect(kept()).toHaveLength(1);
    answer = () => [200, { returned: 5 }];
    listeners.get("online")!.forEach((f) => f({}));
    await vi.advanceTimersByTimeAsync(10);
    expect(p.loadConversation("c").at(-1)?.coins?.refunded).toBe(true);
    expect(kept()).toEqual([]);
  });
});

describe("a request of somebody who is not here any more", () => {
  /** Its page is closed, and `later` ms pass. */
  const gone = (later = 20_000) => ((locks = new Locks()), listeners.clear(), vi.advanceTimersByTimeAsync(later));
  const UNKNOWN: [number, unknown] = [404, { error: { message: "no such request" } }];

  it("waits for them: a guest's is not asked for by the account they signed in to", async () => {
    const tab = new Store();
    disk.setItem("graphicad.guest", "1");
    send(await open(tab)).sent("r1");
    await gone();
    disk.removeItem("graphicad.guest");
    answer = () => UNKNOWN;
    for (const who of [null, "ann"]) {
      const p = await open(tab);
      p.noteOwner(who);
      await p.settleUnfinished();
      expect([asked, kept().length, p.loadConversation("c").some((e) => e.lost), p.storedDraft("c")]).toEqual([[], 1, false, ""]);
    }
    disk.setItem("graphicad.guest", "1");
    answer = () => [200, { returned: 5 }];
    const back = await open(tab);
    await back.settleUnfinished();
    expect(back.loadConversation("c").at(-1)).toMatchObject({ lost: true, retryPrompt: "a hook", coins: { refunded: true } });
    expect([asked, kept()]).toEqual([["r1"], []]);
  });

  it("is let go once its coins can no longer be had", async () => {
    const tab = new Store();
    const p = await open(tab);
    p.noteOwner("ann");
    send(p).sent("r1");
    await gone(36 * 60_000);
    const next = await open(tab);
    next.noteOwner("ben");
    await next.settleUnfinished();
    expect([asked, kept()]).toEqual([[], []]);
  });

  it("keeps its coins open when they leave while it stops: asked for as someone else, the server knows no such request", async () => {
    const p = await open(new Store());
    p.noteOwner("ann");
    const stop = async (leave: "before" | "meanwhile") => {
      p.noteOwner("ann");
      const r = send(p);
      r.sent("r1");
      p.updateConversation("c", (l) => [...l, { id: "a1", role: "assistant", content: "", rolledBack: "Stopped. Nothing was changed." }]);
      answer = () => (p.noteOwner(null), UNKNOWN);
      if (leave === "before") p.noteOwner(null);
      const done = r.giveBack("a1");
      await vi.advanceTimersByTimeAsync(2000);
      await done;
      expect([p.loadConversation("c").at(-1)?.coins, kept().length]).toEqual([undefined, 1]);
    };
    await stop("before");
    expect(asked).toEqual([]);
    disk.removeItem(kept()[0]);
    await stop("meanwhile");
    p.noteOwner("ann");
    answer = () => [200, { returned: 5 }];
    await p.settleUnfinished();
    expect([p.loadConversation("c").at(-1)?.coins?.refunded, kept()]).toEqual([true, []]);
  });

  it("leaves none of their words behind when they sign out, and still gets its coins back", async () => {
    const tab = new Store();
    const p = await open(tab);
    p.noteOwner("ann");
    send(p, "a box for Ben's ring").sent("r1");
    p.keepEarly({ docId: "d9", words: "a box for Ben's ring", request: "r9" });
    const { forgetPerson } = await import("../../shell/signedOut");
    const out = forgetPerson("ann");
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(3100);
    await out;
    expect([kept().length, kept().map((k) => disk.getItem(k)).join()]).toEqual([2, expect.not.stringMatching(/Ben/)]);
    await gone();
    const next = await open(tab);
    next.noteOwner("ann");
    await next.settleUnfinished();
    // Her chat comes back from her account, where it is.
    expect(next.loadConversation("c")).toEqual([]);
    expect([asked.sort(), kept()]).toEqual([["r1", "r9"], []]);
  });
});

it("tells when no page works on a request any more, and does not wait for ever", async () => {
  const p = await open(new Store());
  const other = await open(new Store());
  await p.requestsOver(3000);
  const r = send(other);
  let over = 0;
  void p.requestsOver(3000).then(() => over++);
  await vi.advanceTimersByTimeAsync(1000);
  expect(over).toBe(0);
  r.done();
  await vi.advanceTimersByTimeAsync(200);
  expect(over).toBe(1);
  send(other);
  void p.requestsOver(3000).then(() => over++);
  await vi.advanceTimersByTimeAsync(3200);
  expect(over).toBe(2);
});

describe("a request whose page is gone", () => {
  it("is settled by the next page: said in its chat, its words back, its coins asked for", async () => {
    const tab = new Store();
    send(await open(tab)).sent("r1");
    locks = new Locks(); // the phone dropped the page, and its lock with it
    await vi.advanceTimersByTimeAsync(20_000);
    const next = await open(tab);
    await next.settleUnfinished();
    const last = next.loadConversation("c").at(-1);
    expect(last).toMatchObject({ role: "assistant", lost: true, retryPrompt: "a hook", coins: { refunded: true } });
    expect(next.phoneDrafts.get("c")).toBe("a hook");
    expect(next.storedDraft("c")).toBe("a hook");
    expect([kept(), asked]).toEqual([[], ["r1"]]);
    // Once, whoever looks again.
    await next.settleUnfinished();
    expect(next.loadConversation("c").filter((e) => e.lost)).toHaveLength(1);
  });

  it("settles one the home sent before its design was open, and only once when the panel had it too", async () => {
    const tab = new Store();
    const p = await open(tab);
    const early = p.keepEarly({ docId: "local-9", words: "a cup", request: "r9" });
    const chat = JSON.parse(disk.getItem(kept()[0])!).chat as string;
    locks = new Locks();
    await vi.advanceTimersByTimeAsync(20_000);
    const next = await open(tab);
    await next.settleUnfinished();
    expect(next.loadConversation(chat)).toMatchObject([{ role: "user", content: "a cup" }, { lost: true, retryPrompt: "a cup", coins: { refunded: true } }]);
    expect(next.storedDraft(chat)).toBe("a cup");
    expect([kept(), asked]).toEqual([[], ["r9"]]);
    early.done();
    // Both records at once: the page closed as the panel took it over.
    asked = [];
    const q = await open(tab);
    q.keepEarly({ docId: "local-8", words: "a hook", request: "r8" });
    send(q).sent("r8");
    const other = JSON.parse(disk.getItem(kept()[0])!).chat as string;
    q.updateConversation(other === "c" ? JSON.parse(disk.getItem(kept()[1])!).chat : other, () => [{ id: "u1", role: "user", content: "a hook" }]);
    locks = new Locks();
    await vi.advanceTimersByTimeAsync(20_000);
    const last = await open(tab);
    await last.settleUnfinished();
    expect(last.loadConversation("c").filter((e) => e.lost)).toHaveLength(1);
    expect(kept()).toEqual([]);
  });

  it("gives an early one's coins back when it is stopped before its design is open", async () => {
    const p = await open(new Store());
    await p.keepEarly({ docId: "local-7", words: "a cup", request: "r7" }).giveBack();
    expect([kept(), asked]).toEqual([[], ["r7"]]);
  });

  it("does not take the words typed since", async () => {
    const tab = new Store();
    send(await open(tab));
    locks = new Locks();
    await vi.advanceTimersByTimeAsync(20_000);
    const next = await open(tab);
    next.storeDraft("c", "a cup");
    await next.settleUnfinished();
    expect(next.storedDraft("c")).toBe("a cup");
  });

  it("never touches one that another tab is still working on", async () => {
    const first = await open(new Store());
    const r = send(first);
    r.sent("r1");
    await vi.advanceTimersByTimeAsync(60_000);
    const second = await open(new Store());
    expect(second.workingElsewhere("c")).toBe(true);
    expect([first.workingSince("c"), second.workingSince("c")]).toEqual([null, Date.now() - 60_000]);
    await second.settleUnfinished();
    expect([second.loadConversation("c").some((e) => e.lost), asked, kept().length]).toEqual([false, [], 1]);
    // What the other tab writes is read again, not remembered.
    second.loadConversation("c");
    first.updateConversation("c", (l) => [...l, { id: "a1", role: "assistant", content: "Here it is." }]);
    r.done();
    expect(second.workingElsewhere("c")).toBe(false);
    second.rereadConversation("c");
    expect(second.loadConversation("c").at(-1)?.content).toBe("Here it is.");
  });

  it("settles another tab's request once that tab is gone, while this one waits for it", async () => {
    const r = send(await open(new Store()));
    r.sent("r1");
    const second = await open(new Store());
    const seen: (number | null)[] = [];
    const stop = second.watchElsewhere(() => seen.push(second.workingSince("c")));
    await vi.advanceTimersByTimeAsync(11_000);
    locks = new Locks();
    await vi.advanceTimersByTimeAsync(10_000);
    stop();
    expect([seen[0] !== null, seen.at(-1)]).toEqual([true, null]);
    expect(second.loadConversation("c").at(-1)).toMatchObject({ lost: true, coins: { refunded: true } });
  });

  it("goes by the record's own sign of life where there are no locks", async () => {
    locks = undefined;
    const tab = new Store();
    const r = send(await open(tab));
    r.sent("r1");
    await vi.advanceTimersByTimeAsync(60_000);
    const other = await open(new Store());
    await other.settleUnfinished();
    expect(asked).toEqual([]);
    // Its page falls silent (its timers go with it); another tab waits longer than the same tab reloaded.
    const silent = Date.now();
    vi.clearAllTimers();
    vi.setSystemTime(silent + 15_000);
    await other.settleUnfinished();
    expect(asked).toEqual([]);
    const again = await open(tab);
    await again.settleUnfinished();
    expect(asked).toEqual(["r1"]);
  });

  it("asks for the coins as the page closes, and takes 'already' for a yes", async () => {
    const tab = new Store();
    send(await open(tab)).sent("r1");
    listeners.get("pagehide")!.forEach((f) => f({ persisted: false }));
    expect(asked).toEqual(["r1 (closing)"]);
    locks = new Locks();
    listeners.clear();
    await vi.advanceTimersByTimeAsync(2 * 3600_000);
    answer = () => refusal("already");
    const next = await open(tab);
    await next.settleUnfinished();
    expect(next.loadConversation("c").at(-1)?.coins?.refunded).toBe(true);
  });

  it("is only about the words on a key of one's own", async () => {
    const tab = new Store();
    send(await open(tab), "a hook", { pays: false }).sent("r1");
    locks = new Locks();
    await vi.advanceTimersByTimeAsync(20_000);
    const next = await open(tab);
    await next.settleUnfinished();
    expect(next.loadConversation("c").at(-1)).toMatchObject({ lost: true });
    expect(next.loadConversation("c").at(-1)?.coins).toBeUndefined();
    expect([kept(), asked]).toEqual([[], []]);
  });

  it("is settled by platform.ts on any page, once it is known who is there", async () => {
    const tab = new Store();
    send(await open(tab)).sent("r1");
    locks = new Locks();
    await vi.advanceTimersByTimeAsync(20_000);
    vi.resetModules();
    const platform = await import("../platform");
    await platform.refreshPlatform();
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(10);
    await vi.waitFor(() => expect(kept()).toEqual([]));
    expect(asked).toEqual(["r1"]);
  });
});
