import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Me } from "../api/types";
import type { Document, Feature, Op, Tab } from "../doc/types";
import { local } from "../kernel/local";
import { loadSolver } from "../partstudio/sketch/tools/testSolver";

/** Web Storage in memory: these run in node. */
function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

let phone = true;
const page = { hash: "#/", pathname: "/", search: "" };
vi.stubGlobal("localStorage", memoryStorage());
vi.stubGlobal("sessionStorage", memoryStorage());
vi.stubGlobal("location", page);
vi.stubGlobal("history", { state: null, replaceState: () => undefined });
vi.stubGlobal("addEventListener", () => undefined);
vi.stubGlobal("window", {
  setTimeout: (f: () => void) => setTimeout(f, 0),
  clearTimeout: (t: number) => clearTimeout(t),
  addEventListener: () => undefined,
  dispatchEvent: () => true,
  matchMedia: () => ({ matches: phone }),
  location: page,
});

const { endGuest, forgetGuestLeft, guestLeft, startGuest } = await import("./guest");
const { accountCopy, bringGuestDesigns } = await import("./guestCarry");
const chats = await import("../ai/agent/chats");
const conv = await import("../ai/agent/conversation");
const { keepDraftForLater, takeKeptDraft } = await import("../ai/agent/PlatformLimit");
const status = await import("../ai/agent/phoneStatus");
const { phoneDrafts, seenIn, storedDraft, storeDraft } = status;
const { endGuestWork } = await import("./heldSessions");
const runs = await import("../ai/agent/runs");
const { markLocalDoc, listLocalDocs } = await import("./local/localDocs");

beforeAll(loadSolver);

// ---- an account's server: documents as gc-server keeps them, every edit applied by the kernel's own op rules

interface ServerDoc {
  doc: Document;
  ops: { op: Op; label?: string }[];
  trashed: boolean;
}
type Answer = [status: number, body?: unknown] | "offline" | undefined;
let docs: Map<string, ServerDoc>;
let calls: string[];
/** The account's home, as the server lists it: what was opened, last opened first. */
let recent: string[];
let savedChats: { id: string; document_id: string; entries: unknown[] }[];
/** Answers in the server's place, for what goes wrong. */
let instead: (method: string, path: string, body: any) => Answer;
const PLAN = (message: string): Answer => [402, { error: { code: "payment_required", message, details: { reason: "trial_ended" } } }];

function serve(method: string, path: string, body: any): Answer {
  const odd = instead(method, path, body);
  if (odd) return odd;
  if (path === "/projects") return [200, [{ id: "theirs", name: "A", role: "viewer" }, { id: "p1", name: "My designs", role: "owner" }]];
  if (path === "/documents" && method === "POST") {
    const id = `s${docs.size + 1}`;
    docs.set(id, { doc: { id, name: body.name, units: "mm", tabs: {} }, ops: [], trashed: false });
    return [201, { id, project_id: body.project_id }];
  }
  const [, id, rest] = /^\/documents\/([^/]+)(.*)$/.exec(path) ?? [];
  const d = id ? docs.get(id) : undefined;
  if (id && (!d || (d.trashed && rest))) return [404, { error: { message: "document not found" } }];
  if (d && rest === "/branches/main/ops") {
    try {
      d.doc = local.docApply<Document, Op>(d.doc, body.op).doc;
    } catch (e) {
      return [400, { error: { message: String(e) } }];
    }
    d.ops.push(body);
    return [200, { seq: d.ops.length }];
  }
  if (d && rest === "/branches/main") return [200, { doc: d.doc }];
  if (d && method === "DELETE") return (d.trashed = true), [204];
  if (d) recent = [d.doc.name, ...recent.filter((n) => n !== d.doc.name)];
  if (d) return [200, { id, trashed_at: d.trashed ? 1 : null }];
  const chat = /^\/ai\/chats\/(.+)$/.exec(path);
  if (chat) return savedChats.push({ id: chat[1]!, ...body }), [200, {}];
  return [404, { error: { message: "none" } }];
}

vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
  const path = String(url).replace(/^\/api/, "");
  calls.push(`${init.method} ${path}`);
  const a = serve(init.method!, path, init.body ? JSON.parse(String(init.body)) : undefined);
  if (!a || a === "offline") throw new TypeError("Failed to fetch");
  return new Response(a[0] === 204 ? null : JSON.stringify(a[1] ?? {}), { status: a[0] });
});

// ---- a guest's browser

const me = { user: { id: "u1", name: "Asha", email: "asha@example.com" }, orgs: [{ id: "o1", name: "Asha's workspace" }] } as Me;
const feature = (id: string, name = id): Feature => ({ id, name, order: id, kind: "sketch", params: {}, suppressed: false });
const component = (id = "ps1", ...features: Feature[]): Tab => ({ id, name: "Component 1", order: "V", kind: { type: "part_studio", variables: {}, features: Object.fromEntries(features.map((f) => [f.id, f])) } });

/** A design in this browser, edited last at `at`: `made` are the edits the guest did to it, the oldest first. */
function design(name: string, at: number, start: Tab[], made: Op[] = [], undone = 0): string {
  const id = `local-${name.toLowerCase().replace(/\W/g, "")}`;
  let doc: Document = { id, name, units: "mm", tabs: Object.fromEntries(start.map((t) => [t.id, t])) };
  const records: { seq: number; op: Op; inverse: Op; summary: string; undoOf?: number }[] = [];
  const push = (op: Op, undoOf?: number) => {
    const r = local.docApply<Document, Op>(doc, op);
    doc = r.doc;
    records.push({ seq: records.length + 1, op, inverse: r.inverse, summary: `${undoOf ? "Undo" : "Edit"} ${records.length + 1}`, undoOf });
  };
  made.forEach((op) => push(op));
  for (let i = 0; i < undone; i++) push(records[made.length - 1 - i]!.inverse, made.length - i);
  localStorage.setItem(`graphicad.local.${id}`, JSON.stringify({ doc, records }));
  localStorage.setItem("graphicad.local.index", JSON.stringify([...listLocalDocs(), { id, name, updated: at }]));
  return id;
}
const localDoc = (id: string): Document => JSON.parse(localStorage.getItem(`graphicad.local.${id}`)!).doc;
const add = (f: string): Op => ({ op: "add_feature", tab: "ps1", feature: feature(f) });

/** Leaves for the sign-up page from `hash`, signs up, and brings everything. */
async function signUp(hash = "#/", who = me) {
  startGuest(hash);
  page.hash = hash;
  endGuest("register");
  const r = await bringGuestDesigns(who);
  forgetGuestLeft();
  return r;
}
const inAccount = () => [...docs.values()].filter((d) => !d.trashed).map((d) => d.doc.name);
const created = () => calls.filter((c) => c === "POST /documents").length;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  for (const m of [chats, conv, status]) m.forgetMemory();
  docs = new Map();
  calls = [];
  recent = [];
  savedChats = [];
  instead = () => undefined;
  phone = true;
  page.hash = "#/";
});
// The chats go to the account a moment later: not into the next test's.
afterEach(() => new Promise<void>((r) => setTimeout(r, 5)));

describe("when a guest's designs are brought", () => {
  it("never on an ordinary sign-in", async () => {
    design("Hook", 1, [component("ps1", feature("a"))]);
    expect(guestLeft()).toBeNull();
    expect(await bringGuestDesigns(me)).toEqual({ path: null, note: null });
    expect(calls).toEqual([]);
  });

  it("only right after leaving the guest session, and not after going back to it", () => {
    startGuest("#/d/local-hook/ps1");
    endGuest("register");
    expect(guestLeft()).toMatchObject({ doc: "local-hook", tab: "ps1" });
    expect(guestLeft(Date.now() + 59 * 60_000)).not.toBeNull();
    expect(guestLeft(Date.now() + 61 * 60_000)).toBeNull();
    startGuest();
    expect(guestLeft()).toBeNull();
  });

  it("remembers the design when the sign-in page is reached again by Forward", () => {
    startGuest("#/d/local-hook");
    endGuest("register");
    startGuest("#/d/local-hook");
    page.hash = "#/signup";
    endGuest("register");
    expect(guestLeft()?.doc).toBe("local-hook");
  });
});

describe("which designs come, and which opens", () => {
  it("brings the one they were on first, then the newest, and opens it at its tab", async () => {
    design("Older", 1, [component("ps1", feature("a"))]);
    const hook = design("Hook", 2, [component("ps1", feature("a")), { ...component("ps2", feature("b")), name: "Lid", order: "k" }]);
    design("Newest", 3, [component("ps1", feature("a"))]);
    const kept = localStorage.getItem(`graphicad.local.${hook}`);
    const r = await signUp(`#/d/${hook}/ps2`);
    expect(inAccount()).toEqual(["Hook", "Newest", "Older"]);
    expect(recent).toEqual(["Hook", "Newest", "Older"]);
    expect(r).toEqual({ path: "d/s1/main/ps2", note: null });
    expect(docs.get("s1")!.doc.tabs).toEqual(localDoc(hook).tabs);
    // A copy: this browser's own is as it was.
    expect(localStorage.getItem(`graphicad.local.${hook}`)).toBe(kept);
    expect(listLocalDocs()).toHaveLength(3);
  });

  it("waits for what another tab is finishing, and copies that too", async () => {
    const id = design("Hook", 1, [component("ps1", feature("a"))]);
    const held = [{ name: "graphicad.request.1" }];
    const was = globalThis.navigator;
    vi.stubGlobal("navigator", { locks: { query: async () => ({ held }) } });
    try {
      const brought = signUp(`#/d/${id}`);
      await new Promise((f) => setTimeout(f, 150));
      expect(calls).toEqual([]);
      // The other tab's request ends with its edit saved.
      const kept = JSON.parse(localStorage.getItem(`graphicad.local.${id}`)!);
      kept.doc = local.docApply<Document, Op>(kept.doc, add("b")).doc;
      localStorage.setItem(`graphicad.local.${id}`, JSON.stringify(kept));
      held.length = 0;
      await brought;
      expect(JSON.stringify(docs.get("s1")!.doc.tabs)).toBe(JSON.stringify(localDoc(id).tabs));
      expect(JSON.stringify(docs.get("s1")!.doc.tabs)).toContain('"b"');
    } finally {
      vi.stubGlobal("navigator", was);
    }
  });

  it("leaves out empty ones, untouched starter scripts and the trash", async () => {
    design("Empty", 1, [component()]);
    design("Starter", 2, [{ id: "scad1", name: "model.scad", order: "V", kind: { type: "scad", source: "// OpenSCAD\ncube(10, center = true);\n" } }]);
    markLocalDoc(design("Thrown away", 3, [component("ps1", feature("a"))]), { trashed: 5 });
    design("Script", 4, [{ id: "scad1", name: "model.scad", order: "V", kind: { type: "scad", source: "sphere(4);" } }]);
    design("Sketchbook", 5, [{ id: "cv", name: "Canvas", order: "V", kind: { type: "canvas", collections: { items: { a: { id: "a" } } } } }]);
    // Left from the home page: nothing to open but the account's own home.
    expect(await signUp()).toEqual({ path: null, note: null });
    expect(inAccount()).toEqual(["Sketchbook", "Script"]);
  });

  it("brings an empty one they had just asked for something in, with the words", async () => {
    const id = design("Key tag", 1, [component()]);
    keepDraftForLater("A key tag, 50 mm long");
    expect((await signUp(`#/d/${id}`)).path).toBe("d/s1/main");
    expect(takeKeptDraft()).toBe("A key tag, 50 mm long");
  });

  it("opens the one that was still being made when they left from the home, with its words and what became of it", async () => {
    design("Older", 1, [component("ps1", feature("a"))]);
    const id = design("Phone holder", 2, [component()]);
    const chat = chats.openChat(`doc:${id}`), key = chats.chatKeyOf(`doc:${id}`, chat), words = "something that holds my phone";
    conv.saveConversation(key, [{ id: "m1", role: "user", content: words }]);
    const run = runs.startRun(`${key}@`, { docId: id })!;
    startGuest("#/");
    page.hash = "#/";
    endGuest();
    expect(guestLeft()?.doc).toBeNull();
    endGuestWork();
    expect(run.signal.aborted).toBe(true);
    expect(guestLeft()?.doc).toBe(id);
    // What the Assistant writes when the request has stopped (AgentPanel.tsx); the box's words are in this page only.
    conv.saveConversation(key, [{ id: "m1", role: "user", content: words }, { id: "m2", role: "assistant", content: "", error: "x", lost: true, retryPrompt: words, coins: { used: 0, price: 5, refunded: true } }]);
    phoneDrafts.set(key, words);
    runs.endRun(`${key}@`, run);
    expect(await bringGuestDesigns(me)).toEqual({ path: "d/s1/main", note: null });
    forgetGuestLeft();
    expect(inAccount()).toEqual(["Phone holder", "Older"]);
    expect(takeKeptDraft()).toBe(words);
    const now = chats.chatKeyOf("doc:s1", chats.openChat("doc:s1"));
    expect(conv.loadConversation(now).at(-1)).toMatchObject({ lost: true, retryPrompt: words, coins: { refunded: true } });
    // Still news there, unlike a reply that was already read as a guest.
    expect(seenIn(now, conv.loadConversation(now)).dismissed).toBe("m1");
  });

  it("brings one whose request went wrong before they left, its words in its own box, and last where room is short", async () => {
    const id = design("Vase", 5, [component()]);
    const key = chats.chatKeyOf(`doc:${id}`, chats.openChat(`doc:${id}`));
    conv.saveConversation(key, [{ id: "m1", role: "user", content: "a vase" }, { id: "m2", role: "assistant", content: "", error: "x", retryPrompt: "a vase" }]);
    storeDraft(key, "a tall vase");
    design("Hook", 1, [component("ps1", feature("a"))]);
    expect(await signUp()).toEqual({ path: null, note: null });
    // Made first, but at home as they were: the newest on top.
    expect(inAccount()).toEqual(["Hook", "Vase"]);
    expect(recent).toEqual(["Vase", "Hook"]);
    expect(storedDraft(chats.chatKeyOf("doc:s2", chats.openChat("doc:s2")))).toBe("a tall vase");
    expect(takeKeptDraft()).toBe("");
  });

  it("brings at most the 20 newest and says so", async () => {
    for (let i = 1; i <= 22; i++) design(`D${i}`, i, [component("ps1", feature("a"))]);
    const r = await signUp();
    expect(inAccount()).toHaveLength(20);
    expect(inAccount()).not.toContain("D2");
    expect(r.note!.description).toMatch(/^2 older designs were left out\. Nothing is lost\. To open what's only on this phone, sign out and choose Continue as guest\.$/);
  });

  it("puts them in a project they can add to", async () => {
    const at: unknown[] = [];
    instead = (m, p, b) => (m === "POST" && p === "/documents" && at.push(b.project_id), undefined);
    design("Hook", 1, [component("ps1", feature("a"))]);
    await signUp();
    expect(at).toEqual(["p1"]);
  });
});

describe("what a design brings", () => {
  it("its last edits as edits, so Undo steps back through them instead of taking the design away", async () => {
    const id = design("Stand", 1, [component()], ["a", "b", "c", "d", "e", "f", "g"].map(add), 1);
    await signUp(`#/d/${id}`);
    const { doc, ops } = docs.get("s1")!;
    expect(doc.tabs).toEqual(localDoc(id).tabs);
    expect(Object.keys((doc.tabs.ps1!.kind as { features: object }).features)).toEqual(["a", "b", "c", "d", "e", "f"]);
    // The undone one is not among them, and what came before them is in the tab as it was created.
    expect(ops.map((o) => o.op.op)).toEqual(["create_tab", ...Array(5).fill("add_feature")]);
    expect(ops.map((o) => o.label)).toEqual([undefined, "Edit 2", "Edit 3", "Edit 4", "Edit 5", "Edit 6"]);
    const start = (ops[0]!.op as { tab: Tab }).tab.kind as { features: object };
    expect(Object.keys(start.features)).toEqual(["a"]);
  });

  it("its document variables, and references to itself under its new name", async () => {
    const id = design("Plan", 1, [component("ps1", feature("a")), { id: "drw", name: "Drawing 1", order: "k", kind: { type: "drawing", collections: { views: { v: { source: { document: "local-plan", tab: "ps1" } } } } } }], [{ op: "set_doc_variable", name: "wall", expr: "3 mm" }]);
    await signUp(`#/d/${id}`);
    const d = docs.get("s1")!.doc;
    expect(d.variables).toEqual({ wall: "3 mm" });
    expect(JSON.stringify(d)).toContain('"document":"s1"');
    expect(JSON.stringify(d)).not.toContain("local-");
  });

  it("its chats, without the guest limit, and the words it stopped", async () => {
    const id = design("Stand", 1, [component("ps1", feature("a"))]);
    const item = `doc:${id}`;
    const first = chats.openChat(item);
    conv.saveConversation(chats.chatKeyOf(item, first), [{ id: "m1", role: "user", content: "A phone stand" }, { id: "m2", role: "assistant", content: "Here it is." }]);
    const second = chats.startNewChat(item);
    const limit = { kind: "guest_messages", message: "Used up", tier: "guest", signup: true } as never;
    conv.saveConversation(chats.chatKeyOf(item, second), [
      { id: "m3", role: "user", content: "Round it" },
      { id: "m4", role: "assistant", content: "Rounded." },
      { id: "m5", role: "user", content: "Make it taller" },
      { id: "m6", role: "assistant", content: "", limit },
    ]);
    keepDraftForLater("Make it taller");
    await signUp(`#/d/${id}`);
    const now = "doc:s1";
    expect(chats.chatList(now).map((c) => c.title)).toEqual(["Round it", "A phone stand"]);
    expect(conv.loadConversation(chats.chatKeyOf(now, chats.openChat(now))).map((e) => e.content)).toEqual(["Round it", "Rounded."]);
    expect(takeKeptDraft()).toBe("Make it taller");
    // The guest's own chats are as they were, and the account gets its copies.
    expect(conv.loadConversation(chats.chatKeyOf(item, second))).toHaveLength(4);
    await new Promise((r) => setTimeout(r, 5));
    expect(savedChats.map((c) => [c.document_id, c.entries.length])).toEqual([["s1", 2], ["s1", 2]]);
  });

  it("a job the guest's coins stopped half-way, to go on there", async () => {
    const id = design("Castle", 1, [component("ps1", feature("a"))]);
    const item = `doc:${id}`;
    const rest = "Continue the request below from where it stopped: read the tree first.\n\nA castle";
    const changes = { title: "Assistant: added a wall", items: [], featureIds: [], fingerprint: "" };
    conv.saveConversation(chats.chatKeyOf(item, chats.openChat(item)), [
      { id: "m1", role: "user", content: "A castle" },
      { id: "m2", role: "assistant", content: "", changes, limit: { kind: "quote", message: "More", tier: "guest", signup: true, needed: 5 } as never, retryPrompt: rest },
    ]);
    await signUp(`#/d/${id}`);
    const last = conv.loadConversation(chats.chatKeyOf("doc:s1", chats.openChat("doc:s1"))).at(-1)!;
    expect([last.limit, last.retryPrompt, last.continuePrompt, last.changes]).toEqual([undefined, undefined, rest, changes]);
  });

  it("the words left in a phone's box when they chose Sign in", async () => {
    const id = design("Stand", 1, [component("ps1", feature("a"))]);
    storeDraft(chats.chatKeyOf(`doc:${id}`, chats.openChat(`doc:${id}`)), "Add a slot for");
    await signUp(`#/d/${id}`);
    expect(takeKeptDraft()).toBe("Add a slot for");
  });
});

describe("doing it again", () => {
  it("adds nothing twice, and opens the account's copy", async () => {
    const id = design("Hook", 1, [component("ps1", feature("a"))]);
    await signUp(`#/d/${id}/ps1`);
    design("New one", 2, [component("ps1", feature("a"))]);
    expect(await signUp(`#/d/${id}/ps1`)).toEqual({ path: "d/s1/main/ps1", note: null });
    expect(inAccount()).toEqual(["Hook", "New one"]);
    expect(accountCopy(id, me)).toBe("d/s1/main");
  });

  it("two at once are one", async () => {
    design("Hook", 1, [component("ps1", feature("a"))]);
    startGuest();
    endGuest();
    await Promise.all([bringGuestDesigns(me), bringGuestDesigns(me)]);
    expect(created()).toBe(1);
  });

  it("says when the guest's version has moved on, the copy was deleted, or it is in another account", async () => {
    const id = design("Hook", 1, [component("ps1", feature("a"))]);
    await signUp(`#/d/${id}`);
    localStorage.setItem(`graphicad.local.${id}`, JSON.stringify({ doc: { ...localDoc(id), tabs: { ps1: component("ps1", feature("a"), feature("b")) } }, records: [] }));
    const changed = await signUp(`#/d/${id}`);
    expect(changed.path).toBe("d/s1/main");
    expect(changed.note!.description).toMatch(/You changed “Hook” as a guest after it came to your account\. The newer one is only on this phone\./);
    docs.get("s1")!.trashed = true;
    const gone = await signUp(`#/d/${id}`);
    expect(gone).toMatchObject({ path: null, note: { description: expect.stringMatching(/“Hook” is no longer in your account/) } });
    const other = { ...me, user: { ...me.user, id: "u2" } };
    expect(accountCopy(id, other)).toBeNull();
    expect(await signUp(`#/d/${id}`, other)).toMatchObject({ path: null, note: { description: expect.stringMatching(/in the other account/) } });
    expect(created()).toBe(1);
  });
});

describe("when something goes wrong", () => {
  it("one that fails halfway leaves nothing behind, the others still come, and it is tried again next time", async () => {
    design("First", 3, [component("ps1", feature("a"))]);
    design("Second", 2, [component("ps1", feature("a"))]);
    design("Third", 1, [component("ps1", feature("a"))]);
    instead = (_, p) => (p === "/documents/s2/branches/main/ops" ? [500, { error: { message: "boom" } }] : undefined);
    const r = await signUp("#/d/local-first");
    expect(inAccount()).toEqual(["First", "Third"]);
    expect(r).toEqual({ path: "d/s1/main", note: { title: "Not everything came along", description: "“Second” couldn't be brought. Nothing is lost. To open what's only on this phone, sign out and choose Continue as guest." } });
    instead = () => undefined;
    expect((await signUp()).note).toBeNull();
    expect(inAccount()).toEqual(["First", "Third", "Second"]);
  });

  it("goes on with the document it had begun when the page was closed halfway", async () => {
    const id = design("Hook", 1, [component("ps1", feature("a")), { ...component("ps2", feature("b")), order: "k" }], [add("c")]);
    // The connection goes after the first tab, so not even the half-made copy can be put away.
    instead = (m, _p, b) => ((m === "POST" && b?.op?.tab?.id === "ps2") || m === "DELETE" ? "offline" : undefined);
    expect((await signUp(`#/d/${id}`)).path).toBeNull();
    expect(accountCopy(id, me)).toBeNull();
    instead = () => undefined;
    expect(await signUp(`#/d/${id}`)).toEqual({ path: "d/s1/main", note: null });
    expect(created()).toBe(1);
    expect(docs.get("s1")!.doc.tabs).toEqual(localDoc(id).tabs);
  });

  it("offline: everything stays, and the account opens", async () => {
    design("A", 4, [component("ps1", feature("a"))]);
    design("B", 3, [component("ps1", feature("a"))]);
    design("C", 2, [component("ps1", feature("a"))]);
    design("D", 1, [component("ps1", feature("a"))]);
    instead = () => "offline";
    phone = false;
    expect(await signUp("#/d/local-a")).toEqual({
      path: null,
      note: { title: "Not everything came along", description: "“A”, “B” and 2 more couldn't be brought. Nothing is lost. To open what's only in this browser, sign out and choose Continue as guest." },
    });
  });

  it("stops asking when the plan holds no more documents", async () => {
    for (const [i, n] of ["One", "Two", "Three", "Four"].entries()) design(n, 9 - i, [component("ps1", feature("a"))]);
    instead = (m, p) => (m === "POST" && p === "/documents" && docs.size === 1 ? PLAN("Your free trial has ended.") : undefined);
    const r = await signUp("#/d/local-one");
    expect(inAccount()).toEqual(["One"]);
    expect(calls.filter((c) => c === "POST /documents")).toHaveLength(2);
    expect(r.path).toBe("d/s1/main");
    expect(r.note!.description).toMatch(/^Your plan has no room for “Two”, “Three” and “Four”\. Nothing is lost\./);
  });

  it("a plan with no room at all traps nobody: their home opens, with the words kept", async () => {
    const id = design("One", 1, [component("ps1", feature("a"))]);
    keepDraftForLater("Make it taller");
    instead = (m, p) => (m === "POST" && p === "/documents" ? PLAN("Your free trial has ended.") : undefined);
    expect(await signUp(`#/d/${id}`)).toMatchObject({ path: null, note: { description: expect.stringMatching(/no room for “One”/) } });
    expect(takeKeptDraft()).toBe("Make it taller");
  });

  it("names the tabs the server won't take, and brings the rest", async () => {
    const id = design("Robot", 1, [component("ps1", feature("a")), { ...component("ps2", feature("b")), name: "Arm", order: "k" }, { id: "odd", name: "Notes", order: "q", kind: { type: "canvas", collections: { items: { a: {} } } } }], [add("z")]);
    instead = (_m, _p, b) =>
      b?.op?.tab?.id === "ps2" ? PLAN("The free plan includes 1 Component.") : b?.op?.tab?.id === "odd" ? [400, { error: { message: "unknown variant" } }] : undefined;
    const r = await signUp(`#/d/${id}/ps2`);
    expect(r.path).toBe("d/s1/main");
    expect(r.note!.description).toMatch(/“Arm” of “Robot” is more than your plan holds\. “Notes” of “Robot” couldn't be brought\./);
    expect(docs.get("s1")!.doc.tabs).toEqual({ ps1: localDoc(id).tabs.ps1 });
  });

  it("a design none of whose tabs can go is not left as an empty document", async () => {
    design("Notes", 1, [{ id: "odd", name: "Notes", order: "q", kind: { type: "canvas", collections: { items: { a: {} } } } }]);
    instead = (_, p) => (p.endsWith("/ops") ? [400, { error: { message: "unknown variant" } }] : undefined);
    expect((await signUp()).note!.description).toMatch(/^“Notes” couldn't be brought\./);
    expect(inAccount()).toEqual([]);
  });

  it("a slow server holds nobody for long", async () => {
    for (let i = 1; i <= 5; i++) design(`D${i}`, i, [component("ps1", feature("a"))]);
    let clock = Date.now();
    const now = vi.spyOn(Date, "now").mockImplementation(() => clock);
    instead = (m, p) => (m === "POST" && p === "/documents" && (clock += 35_000), undefined);
    const r = await signUp();
    now.mockRestore();
    expect(inAccount()).toEqual(["D5", "D4"]);
    expect(r.note!.description).toMatch(/“D3”, “D2” and “D1” couldn't be brought/);
  });
});
