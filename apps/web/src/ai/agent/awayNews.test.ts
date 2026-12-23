import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatEntry } from "./conversation";

const toast = vi.fn();
const dismissed = vi.fn();
vi.mock("../../ui", () => ({ toast: (o: unknown) => (toast(o), 7), dismissToast: (id: number) => dismissed(id) }));
vi.mock("../../ui/layout/simpleView", () => ({ isSimpleView: () => true }));
const page = { hash: "#/" };
vi.stubGlobal("location", page);

let guest = false;
let changed = () => {};
vi.mock("../../shell/guest", () => ({
  isGuest: () => guest,
  isLocalDocPath: (r: string[]) => r[1]!.startsWith("local-"),
  watchGuest: (f: () => void) => ((changed = f), () => void (changed = () => {})),
}));

const { awayNews, tellAway } = await import("./awayNews");
const { updateConversation } = await import("./conversation");
const { showingConversation } = await import("./runs");

const reply = (e: Partial<ChatEntry>): ChatEntry => ({ id: "a", role: "assistant", content: "", ...e });
const changes = { title: "Assistant: a plate", items: [] } as unknown as ChatEntry["changes"];
const back = { used: 0, price: 5, refunded: true };
const said = (e: Partial<ChatEntry>, wish = false) => {
  const n = awayNews(reply(e), wish);
  return n && [n.title, n.description, n.open ?? null];
};

describe("what is said of a request that ended out of sight", () => {
  it("is ready only when something was made", () => {
    expect(said({ changes, content: "Here it is." })).toEqual(["Your design is ready", "Open it to see it.", null]);
    expect(said({ content: "Nothing to do.", noChangeHint: "Say what to make.", retryPrompt: "a plate", coins: back })).toEqual(["That didn't work", "Your coins are back.", "Try again"]);
    expect(said({ rolledBack: "The rebuild failed.", retryPrompt: "a plate", coins: back })).toEqual(["That didn't work", "Your coins are back.", "Try again"]);
    expect(said({ error: "The model host refused.", retryPrompt: "a plate", coins: back })).toEqual(["That didn't work", "Your coins are back.", "Try again"]);
  });

  it("says of its coins what the server said, and nothing before that", () => {
    const e = { error: "x", retryPrompt: "a plate" };
    expect(said(e)![1]).toBe("Open it to try again.");
    expect(said({ ...e, coins: { used: 5, price: 5, refunded: false } })![1]).toBe("It used 5 coins.");
  });

  it("tells a question, an answer, a limit and half a design apart", () => {
    expect(said({ content: "Which phone is it for?" })).toEqual(["There's a question for you", "Open it to answer.", "Open"]);
    expect(said({ content: "It is 6 cm wide." })).toEqual(["Your answer is ready", "Open it to read it.", "Open"]);
    expect(said({ limit: { kind: "coins", message: "Used up" } as never, retryPrompt: "a plate" })).toEqual(["Your design didn't finish", "Open it to see why.", "Open"]);
    expect(said({ changes, content: "More to do.", continuePrompt: "Continue" })).toEqual(["Your design didn't finish", "Open it to carry on.", "Open"]);
  });

  it("says it didn't work when a thing was asked for in an empty design and words came back", () => {
    expect(said({ content: "I can't make that.", coins: back }, true)).toEqual(["That didn't work", "Your coins are back.", "Try again"]);
    expect(said({ content: "Which phone is it for?" }, true)![0]).toBe("There's a question for you");
    expect(said({ changes }, true)![0]).toBe("Your design is ready");
  });

  it("does not tell whoever pressed Stop, but tells whom signing in cut short", () => {
    expect(said({ rolledBack: "Stopped. Nothing was changed.", coins: back })).toBeNull();
    expect(said({ error: "x", lost: true, retryPrompt: "a plate", coins: back })).toEqual(["Your design didn't finish", "Your coins are back. Your words are kept.", "Open"]);
  });
});

describe("telling it", () => {
  const chat = "doc:local-1~c1";
  const tell = (o: Partial<Parameters<typeof tellAway>[0]> = {}) => tellAway({ run: chat, chat, id: "a", docId: "local-1", branch: null, coins: Promise.resolve(), wish: false, giveBack, ...o });
  const giveBack = vi.fn();
  beforeEach(() => {
    toast.mockClear();
    giveBack.mockClear();
    page.hash = "#/";
    updateConversation(chat, () => [reply({ error: "x", retryPrompt: "a plate" })]);
  });

  it("waits for its coins, and its button opens the design", async () => {
    let answer = () => {};
    const told = tell({ coins: new Promise<void>((f) => (answer = f)) });
    await new Promise((f) => setTimeout(f, 20));
    expect(toast).not.toHaveBeenCalled();
    // Its words are there at once: it may be opened before that.
    expect(giveBack).toHaveBeenCalledTimes(1);
    updateConversation(chat, (l) => l.map((e) => ({ ...e, coins: back })));
    answer();
    await told;
    expect(toast).toHaveBeenCalledTimes(1);
    const t = toast.mock.calls[0]![0] as { title: string; description: string; action: { label: string; run(): void } };
    expect([t.title, t.description, t.action.label]).toEqual(["That didn't work", "Your coins are back.", "Try again"]);
    t.action.run();
    expect(page.hash).toBe("#/d/local-1");
    await tell({ docId: "d1", branch: "main" });
    (toast.mock.calls[1]![0] as typeof t).action.run();
    expect(page.hash).toBe("#/d/d1/main");
  });

  it("goes when its design is opened another way, not when another one is", async () => {
    const heard = new Set<() => void>();
    vi.stubGlobal("addEventListener", (_: string, f: () => void) => void heard.add(f));
    vi.stubGlobal("removeEventListener", (_: string, f: () => void) => void heard.delete(f));
    await tell();
    const go = (hash: string) => ((page.hash = hash), [...heard].forEach((f) => f()));
    go("#/d/local-2");
    expect(dismissed).not.toHaveBeenCalled();
    go("#/d/local-1");
    expect(dismissed).toHaveBeenCalledExactlyOnceWith(7);
    expect(heard.size).toBe(0);
  });

  it("not for ever", async () => {
    vi.useFakeTimers();
    try {
      void tell({ coins: new Promise<void>(() => {}) });
      await vi.advanceTimersByTimeAsync(6100);
      expect(toast.mock.lastCall![0]).toMatchObject({ title: "That didn't work", description: "Open it to try again." });
    } finally {
      vi.useRealTimers();
    }
  });

  it("tells someone whose request the sign-in ended once they are back as a guest, and nobody else", async () => {
    vi.useFakeTimers();
    try {
      updateConversation(chat, () => [reply({ error: "x", lost: true, retryPrompt: "a plate", coins: back })]);
      void tell();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(toast).not.toHaveBeenCalled();
      guest = true;
      changed();
      await vi.advanceTimersByTimeAsync(0);
      expect(toast.mock.lastCall![0]).toMatchObject({ title: "Your design didn't finish", description: "Your coins are back. Your words are kept.", action: { label: "Open" } });
      guest = false;
      void tell();
      await vi.advanceTimersByTimeAsync(11 * 60_000);
      guest = true;
      changed();
      await vi.advanceTimersByTimeAsync(0);
      await tell({ docId: "d1", branch: "main" });
      expect(toast).toHaveBeenCalledTimes(1);
    } finally {
      guest = false;
      vi.useRealTimers();
    }
  });

  it("nothing where its chat is on screen by then, or gone with its design", async () => {
    const hide = showingConversation(chat);
    await tell();
    hide();
    await tell({ id: "gone" });
    let answer = () => {};
    const opened = tell({ coins: new Promise<void>((f) => (answer = f)) });
    const off = showingConversation(chat);
    answer();
    await opened;
    off();
    page.hash = "#/d/local-1";
    await tell();
    expect(toast).not.toHaveBeenCalled();
  });
});
