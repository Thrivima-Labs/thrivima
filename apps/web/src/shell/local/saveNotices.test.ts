import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { blankDoc, loadWasm } from "../../ai/agent/fakeStudio";
import { LocalSession } from "../../doc/session";
import type { Document, Op } from "../../doc/types";
import { loadLocalDocument, saveNewLocalDoc } from "./localDocs";

interface Shown { title: string; description?: string; action?: { label: string; run: () => void } }
const shown = vi.hoisted(() => new Map<number, Shown>());
vi.mock("../../ui", () => {
  let next = 1;
  return { toast: (o: Shown) => (shown.set(next, o), next++), dismissToast: (id: number) => void shown.delete(id) };
});
const { saveNotices } = await import("./saveNotices");
const now = () => [...shown.values()];

/** A browser's storage with room for so many characters. */
class Storage {
  map = new Map<string, string>();
  room = Infinity;
  get length() { return this.map.size; }
  key(i: number) { return [...this.map.keys()][i] ?? null; }
  getItem(k: string) { return this.map.get(k) ?? null; }
  removeItem(k: string) { this.map.delete(k); }
  setItem(k: string, v: string) {
    const others = [...this.map].reduce((n, [key, text]) => n + (key === k ? 0 : text.length), 0);
    if (others + v.length > this.room) throw Object.assign(new Error("full"), { name: "QuotaExceededError" });
    this.map.set(k, v);
  }
}

const ID = "local-hook";
const KEY = `graphicad.local.${ID}`;
const start = (): Document => ({ ...blankDoc(), id: ID });
const variable = (name: string, expr = "1"): Op => ({ op: "set_doc_variable", name, expr });
const kept = () => Object.keys((JSON.parse(localStorage.getItem(KEY)!) as { doc: Document }).doc.variables ?? {}).sort();
const has = (s: LocalSession) => Object.keys(s.doc().variables ?? {}).sort();

let storage: Storage;
let page: EventTarget & { hidden: boolean };
beforeAll(loadWasm);
beforeEach(() => {
  storage = new Storage();
  page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", page);
  shown.clear();
});
afterEach(() => vi.unstubAllGlobals());
const otherTabSaved = () => window.dispatchEvent(new Event("storage"));

describe("one design open in two tabs", () => {
  it("keeps what both of them did", () => {
    saveNewLocalDoc(start());
    const [a, b] = [new LocalSession(start()), new LocalSession(start())];
    a.apply(variable("from_a"));
    b.apply(variable("from_b"));
    expect(kept()).toEqual(["from_a", "from_b"]);
    a.apply(variable("more_a"));
    expect(kept()).toEqual(["from_a", "from_b", "more_a"]);
    expect(b.behind()).toBe(true);
    expect(a.behind()).toBe(false);
  });

  it("says so in the other tab, with one button that shows the newest", () => {
    saveNewLocalDoc(start());
    const [a, b] = [new LocalSession(start()), new LocalSession(start())];
    const stop = saveNotices(b, { phone: true, signUp: () => {} });
    a.apply(variable("from_a"));
    otherTabSaved();
    otherTabSaved();
    expect(now().map((n) => [n.title, n.action?.label])).toEqual([["This design changed in another tab.", "Show the newest"]]);
    expect(has(b)).toEqual([]);
    now()[0].action!.run();
    expect(has(b)).toEqual(["from_a"]);
    expect(now()).toEqual([]);
    stop();
  });

  it("looks again when a tab that slept is back, and takes the notice away with an edit on top of the newest", () => {
    saveNewLocalDoc(start());
    const [a, b] = [new LocalSession(start()), new LocalSession(start())];
    const stop = saveNotices(b, { phone: true, signUp: null });
    a.apply(variable("from_a"));
    page.dispatchEvent(new Event("visibilitychange"));
    expect(now()).toHaveLength(1);
    b.apply(variable("from_b"));
    expect(now()).toEqual([]);
    expect(kept()).toEqual(["from_a", "from_b"]);
    stop();
    a.apply(variable("later"));
    otherTabSaved();
    expect(now()).toEqual([]);
  });

  it("does not take back the other tab's edit when Undo is pressed here", () => {
    saveNewLocalDoc(start());
    const [a, b] = [new LocalSession(start()), new LocalSession(start())];
    b.apply(variable("from_b"));
    a.apply(variable("from_a"));
    b.undo();
    expect(has(b)).toEqual(["from_a", "from_b"]);
    b.undo();
    expect(has(b)).toEqual(["from_b"]);
  });

  it("does not take a rename in the list, or its own saves, for another tab", () => {
    saveNewLocalDoc(start());
    const a = new LocalSession(start());
    a.apply(variable("x"));
    const stored = JSON.parse(localStorage.getItem(KEY)!) as { doc: Document };
    stored.doc.name = "Coat hook";
    localStorage.setItem(KEY, JSON.stringify(stored));
    expect(a.behind()).toBe(false);
    expect(new LocalSession(start()).behind()).toBe(false);
  });
});

describe("a browser that is full", () => {
  it("still saves the design with its last edits, and says to sign up while all of it is there", () => {
    saveNewLocalDoc(start());
    const a = new LocalSession(start());
    const signUp = vi.fn();
    const stop = saveNotices(a, { phone: true, signUp });
    for (let i = 0; i < 20; i++) a.apply(variable("w", String(i)));
    expect(now()).toEqual([]);
    storage.room = localStorage.getItem(KEY)!.length;
    a.apply(variable("w", "99"));
    expect(a.room()).toBe("little");
    expect(new LocalSession(start()).doc().variables).toEqual({ w: "99" });
    expect(now()).toEqual([expect.objectContaining({ title: "This phone is full. Sign up free to keep your designs." })]);
    expect(now()[0].description).toBeUndefined();
    now()[0].action!.run();
    expect(signUp).toHaveBeenCalledOnce();

    storage.room = 10;
    a.apply(variable("w", "100"));
    expect(a.room()).toBe("none");
    expect(now().map((n) => n.description)).toEqual(["Your last change isn't saved."]);
    storage.room = Infinity;
    a.apply(variable("w", "101"));
    expect(now()).toEqual([]);
    stop();
  });

  it("does not offer an account where there is none, and says nothing where storage is only switched off", () => {
    const a = new LocalSession(start());
    const stop = saveNotices(a, { phone: false, signUp: null });
    storage.room = 10;
    a.apply(variable("w"));
    expect(now().map((n) => [n.title, n.action])).toEqual([["This browser is full. Delete a design you don't need.", undefined]]);
    stop();
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("SecurityError"); }, setItem: () => { throw new Error("SecurityError"); } });
    const b = new LocalSession(start());
    expect(b.apply(variable("w"))).toBe(true);
    expect(b.room()).toBe("enough");
  });

  it("opens a new design all the same", () => {
    storage.room = 10;
    const id = saveNewLocalDoc({ ...start(), id: "local-new" });
    expect(loadLocalDocument(id)?.id).toBe("local-new");
  });
});
