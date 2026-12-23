import { beforeEach, describe, expect, it, vi } from "vitest";

// A tiny localStorage/sessionStorage for node.
function memStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() { return m.size; },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  };
}
vi.stubGlobal("localStorage", memStorage());
vi.stubGlobal("sessionStorage", memStorage());
vi.stubGlobal("window", { setTimeout: (f: () => void) => setTimeout(f, 0), clearTimeout: (t: number) => clearTimeout(t) });

const calls: { method: string; path: string; body?: unknown }[] = [];
let server: Record<string, unknown> = {};
vi.mock("../../api/http", () => ({
  api: async (method: string, path: string, body?: unknown) => {
    calls.push({ method, path, body });
    const hit = server[`${method} ${path.split("?")[0]}`];
    if (hit instanceof Error) throw hit;
    return hit;
  },
}));

const chats = await import("./chats");
const conv = await import("./conversation");
const flush = () => new Promise((r) => setTimeout(r, 5));

describe("chats of a document item", () => {
  beforeEach(() => {
    calls.length = 0;
    server = {};
  });

  it("keeps every chat of an item: new chat starts another, history reopens the old one", async () => {
    const item = "d1:t1";
    chats.bindItem(item, "d1");
    const first = chats.openChat(item);
    expect(chats.openChat(item)).toBe(first);
    expect(chats.chatList(item)).toEqual([]);
    conv.saveConversation(chats.chatKeyOf(item, first), [{ id: "m1", role: "user", content: "Add four M5 holes\nnear the corners" }]);
    expect(chats.chatList(item)).toMatchObject([{ id: first, title: "Add four M5 holes", count: 1 }]);

    const second = chats.startNewChat(item);
    expect(second).not.toBe(first);
    expect(chats.openChat(item)).toBe(second);
    conv.saveConversation(chats.chatKeyOf(item, second), [{ id: "m2", role: "user", content: "Shell it 2 mm" }]);
    expect(chats.chatList(item).map((c) => c.id)).toEqual([second, first]);

    await chats.resumeChat(item, first);
    expect(chats.openChat(item)).toBe(first);
    expect(conv.loadConversation(chats.chatKeyOf(item, first))[0].content).toMatch(/M5/);

    // Saved to the account a moment after the change.
    await new Promise((r) => setTimeout(r, 1300));
    const puts = calls.filter((c) => c.method === "PUT");
    expect(puts.map((c) => c.path).sort()).toEqual([`/ai/chats/${first}`, `/ai/chats/${second}`].sort());
    expect(puts[0].body).toMatchObject({ document_id: "d1", key: item });
  });

  it("merges chats saved from another browser and fetches one when opened", async () => {
    const item = "d2:t1";
    chats.bindItem(item, "d2");
    server["GET /ai/chats"] = [{ id: "far", title: "From the laptop", count: 2, updated_at: Date.now() }];
    await chats.refreshChats(item);
    expect(chats.chatList(item)).toMatchObject([{ id: "far", title: "From the laptop", count: 2 }]);
    server["GET /ai/chats/far"] = { entries: [{ id: "a", role: "user", content: "hi" }, { id: "b", role: "assistant", content: "hello" }] };
    await chats.resumeChat(item, "far");
    expect(conv.loadConversation(chats.chatKeyOf(item, "far")).map((e) => e.content)).toEqual(["hi", "hello"]);
    expect(chats.openChat(item)).toBe("far");
  });

  it("goes on with the newest chat where this browser had none, but not over words typed meanwhile", async () => {
    const list = [{ id: "far", title: "A plate", count: 1, updated_at: Date.now() }];
    server["GET /ai/chats"] = list;
    server["GET /ai/chats/far"] = { entries: [{ id: "a", role: "user", content: "a plate" }] };
    const opened = async (docId: string, before: (key: string) => void = () => undefined) => {
      const item = `doc:${docId}`;
      chats.bindItem(item, docId);
      before(chats.chatKeyOf(item, chats.openChat(item)));
      await chats.refreshChats(item);
      await chats.takeUpChat(item);
      return chats.openChat(item);
    };
    expect(await opened("e1")).toBe("far");
    expect(await opened("e2", (key) => sessionStorage.setItem(`graphicad.phone.draft.${key}`, "thicker"))).not.toBe("far");
    expect(await opened("e3", (key) => conv.saveConversation(key, [{ id: "m", role: "user", content: "x" }]))).not.toBe("far");
    // A new chat asked for stays new.
    expect(await opened("e4", () => chats.startNewChat("doc:e4"))).not.toBe("far");
    await flush();
  });

  it("fetches all document chats without a tab key filter for doc:<id> items", async () => {
    const item = "doc:d7";
    chats.bindItem(item, "d7");
    calls.length = 0;
    server["GET /ai/chats"] = [
      { id: "old-tab", title: "Old tab chat", count: 2, updated_at: Date.now() - 1000 },
      { id: "doc-wide", title: "Document chat", count: 4, updated_at: Date.now() },
    ];
    await chats.refreshChats(item);
    expect(calls[0]).toMatchObject({ method: "GET", path: "/ai/chats?document=d7" });
    expect(chats.chatList(item).map((c) => c.id)).toEqual(["doc-wide", "old-tab"]);
  });

  it("a local document stays in this browser after the server says it doesn't know it", async () => {
    const item = "local:t1";
    chats.bindItem(item, "local");
    server["GET /ai/chats"] = Object.assign(new Error("document not found"), { status: 404 });
    await chats.refreshChats(item);
    calls.length = 0;
    conv.saveConversation(chats.chatKeyOf(item, chats.openChat(item)), [{ id: "m", role: "user", content: "x" }]);
    await new Promise((r) => setTimeout(r, 1300));
    expect(calls).toEqual([]);
    expect(chats.chatList(item)).toHaveLength(1);
  });

  it("does not permanently poison localOnly on 401 and clears localOnly on auth change", async () => {
    const item = "d5:t1";
    chats.bindItem(item, "d5");
    server["GET /ai/chats"] = Object.assign(new Error("sign in"), { status: 401 });
    await chats.refreshChats(item);
    // After signing in again, the same document syncs without needing clearLocalOnlyChats.
    server["GET /ai/chats"] = [{ id: "from-server", title: "Synced", count: 1, updated_at: Date.now() }];
    await chats.refreshChats(item);
    expect(chats.chatList(item).some((c) => c.id === "from-server")).toBe(true);

    // Even after a 403 marks a doc local-only, clearLocalOnlyChats() re-enables sync.
    const item2 = "d6:t1";
    chats.bindItem(item2, "d6");
    server["GET /ai/chats"] = Object.assign(new Error("forbidden"), { status: 403 });
    await chats.refreshChats(item2);
    calls.length = 0;
    await chats.refreshChats(item2);
    expect(calls).toEqual([]);
    chats.clearLocalOnlyChats();
    server["GET /ai/chats"] = [{ id: "after-signin", title: "Now visible", count: 1, updated_at: Date.now() }];
    await chats.refreshChats(item2);
    expect(chats.chatList(item2).some((c) => c.id === "after-signin")).toBe(true);
  });

  it("deleting the open chat opens a new one", async () => {
    const item = "d3:t1";
    chats.bindItem(item, "d3");
    const id = chats.openChat(item);
    conv.saveConversation(chats.chatKeyOf(item, id), [{ id: "m", role: "user", content: "x" }]);
    await chats.deleteChat(item, id);
    expect(chats.chatList(item)).toEqual([]);
    expect(chats.openChat(item)).not.toBe(id);
    expect(calls.some((c) => c.method === "DELETE" && c.path === `/ai/chats/${id}`)).toBe(true);
    await flush();
  });

  it("moves a conversation from before chats were kept into the first chat", () => {
    sessionStorage.setItem("graphicad.ai.chat.d4:t1", JSON.stringify([{ id: "o", role: "user", content: "Old question" }]));
    const id = chats.openChat("d4:t1");
    expect(chats.chatList("d4:t1")).toMatchObject([{ id, title: "Old question" }]);
    expect(conv.loadConversation(chats.chatKeyOf("d4:t1", id))[0].content).toBe("Old question");
  });
});
