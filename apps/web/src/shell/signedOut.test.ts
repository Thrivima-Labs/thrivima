import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 });

class Store {
  map = new Map<string, string>();
  get length() { return this.map.size; }
  key(i: number) { return [...this.map.keys()][i] ?? null; }
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, String(v)); }
  removeItem(k: string) { this.map.delete(k); }
}
const SECRET = "a gift for Priya, do not tell her";
let disk: Store, saved: string[], reloads: number, listeners: Map<string, ((e: unknown) => void)[]>;
const hear = (name: string, e: unknown) => listeners.get(name)?.forEach((f) => f(e));

/** A page opened in `tab`: its own modules, the browser's storage. */
async function open(tab: Store) {
  vi.resetModules();
  vi.stubGlobal("sessionStorage", tab);
  const [out, chats, conv, status, limit, coins, home] = await Promise.all([
    import("./signedOut"), import("../ai/agent/chats"), import("../ai/agent/conversation"), import("../ai/agent/phoneStatus"),
    import("../ai/agent/PlatformLimit"), import("./phone/coinsPage"), import("./home/make"),
  ]);
  return { ...out, chats, conv, status, limit, coins, home };
}
type Page = Awaited<ReturnType<typeof open>>;
/** A chat about `docId`, and words typed in its box. */
function talk(p: Page, docId: string, words = SECRET) {
  const item = `doc:${docId}`;
  p.chats.bindItem(item, docId);
  const key = p.chats.chatKeyOf(item, p.chats.openChat(item));
  p.conv.saveConversation(key, [{ id: "u1", role: "user", content: words }]);
  p.status.phoneDrafts.set(key, words);
  p.status.storeDraft(key, words);
  return { item, key };
}
const everything = (tab: Store) => [...disk.map, ...tab.map].map(([k, v]) => `${k}=${v}`).join("\n");

beforeEach(() => {
  disk = new Store();
  saved = [];
  reloads = 0;
  listeners = new Map();
  vi.stubGlobal("localStorage", disk);
  vi.stubGlobal("location", { hash: "#/", pathname: "/", search: "", reload: () => reloads++ });
  vi.stubGlobal("history", { state: null, replaceState: () => undefined, pushState: () => undefined, back: () => undefined });
  vi.stubGlobal("window", { setTimeout: (f: () => void, ms: number) => setTimeout(f, ms), clearTimeout: (t: number) => clearTimeout(t), addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => true, matchMedia: () => ({ matches: true }), location: { hash: "#/" } });
  vi.stubGlobal("addEventListener", (n: string, f: (e: unknown) => void) => listeners.set(n, [...(listeners.get(n) ?? []), f]));
  vi.stubGlobal("removeEventListener", (n: string, f: unknown) => listeners.set(n, (listeners.get(n) ?? []).filter((x) => x !== f)));
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "PUT") saved.push(`${url} ${String(init.body)}`);
    return new Response("{}", { status: 200 });
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe("signing out", () => {
  it("leaves nothing of what was typed or said, for a guest or another account, and saves the chat first", async () => {
    const tab = new Store(), p = await open(tab);
    const { item, key } = talk(p, "d1");
    tab.setItem(p.home.HOME_DRAFT, SECRET);
    p.limit.keepDraftForLater(SECRET);
    p.coins.noteCoinName("r1", "Gift for Priya");
    disk.setItem("graphicad.feedback.linkDraft", JSON.stringify({ answers: { words: SECRET } }));
    disk.setItem("graphicad.ai.unfinished.x", JSON.stringify({ id: "x", chat: key, words: SECRET, request: "r1", owner: "ann" }));
    await p.forgetPerson("ann");
    expect(everything(tab)).not.toMatch(/Priya/);
    expect(disk.getItem("graphicad.ai.unfinished.x")).toMatch(/"request":"r1"/);
    // Nor in the page itself, which goes on for the next person.
    expect([p.conv.loadConversation(key), p.chats.chatList(item), p.status.phoneDrafts.size, p.status.storedDraft(key), p.limit.takeKeptDraft()]).toEqual([[], [], 0, "", ""]);
    expect(saved).toEqual([expect.stringMatching(/ai\/chats\/.*Priya/)]);
    // The next one opens the same shared design: a chat of their own.
    expect(p.chats.openChat(item)).not.toBe(key.split("~")[1]);
  });

  it("keeps the chat of a guest's own design, unless its copy went into the account", async () => {
    const tab = new Store(), p = await open(tab);
    const mine = talk(p, "local-1", "a pen holder"), gone = talk(p, "local-2"), half = talk(p, "local-3", "a hook"), other = talk(p, "local-4", "a cup"), later = talk(p, "local-5", "a box");
    disk.setItem("graphicad.guestCarried", JSON.stringify({ "local-2": { to: "d2", user: "ann" }, "local-3": { to: "d3", user: "ann", half: true }, "local-4": { to: "d4", user: "ben" }, "local-5": { to: "d5", user: "ann", at: Date.now() - 60_000 } }));
    await p.forgetPerson("ann");
    const words = (c: { key: string }) => p.conv.loadConversation(c.key).map((e) => e.content);
    expect([words(mine), words(gone), words(half), words(other), words(later)]).toEqual([["a pen holder"], [], ["a hook"], ["a cup"], ["a box"]]);
    // Words that were only typed go either way: nobody knows whose they are.
    expect(p.status.storedDraft(mine.key)).toBe("");
  });

  it("clears the boxes of other tabs: at once, or when one is brought up again", async () => {
    const here = new Store(), there = new Store(), asleep = new Store();
    const p = await open(there);
    p.settleSignOut();
    there.setItem(p.home.HOME_DRAFT, SECRET);
    asleep.setItem(p.home.HOME_DRAFT, SECRET);
    const stop = p.watchSignOut();
    hear("storage", { key: "graphicad.guest", newValue: "1" });
    hear("pageshow", { persisted: true });
    expect(reloads).toBe(0);
    const q0 = await open(here);
    await q0.forgetPerson("ann");
    // It went on writing until the session was over.
    const { key } = talk(p, "d1");
    q0.tellSignedOut("ann");
    vi.stubGlobal("sessionStorage", there);
    hear("storage", { key: "graphicad.signedOut", newValue: disk.getItem("graphicad.signedOut") });
    expect([reloads, there.getItem(p.home.HOME_DRAFT), disk.getItem(`graphicad.ai.chat.${key}`)]).toEqual([1, null, null]);
    stop();
    // A tab the phone had put away comes back as a new page, with its old words.
    const q = await open(asleep);
    q.settleSignOut();
    expect(asleep.getItem(q.home.HOME_DRAFT)).toBeNull();
    // Words typed since then stay, also over a reload.
    asleep.setItem(q.home.HOME_DRAFT, "a cup");
    (await open(asleep)).settleSignOut();
    expect(asleep.getItem(q.home.HOME_DRAFT)).toBe("a cup");
  });

  it("starts a page afresh that Back brings up as it was, also in the tab the person signed out in", async () => {
    const tab = new Store(), old = await open(tab);
    old.settleSignOut();
    const stop = old.watchSignOut();
    const now = await open(tab);
    await now.forgetPerson("ann");
    now.tellSignedOut("ann");
    expect(reloads).toBe(0);
    hear("pageshow", { persisted: true });
    expect(reloads).toBe(1);
    stop();
  });
});
