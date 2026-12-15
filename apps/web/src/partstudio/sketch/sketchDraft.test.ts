import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { baseKey, clearDraft, draftScope, listDrafts, loadDraft, saveDraft } from "./sketchDraft";
import type { Sketch } from "./sketchModel";

class MemoryStorage {
  private m = new Map<string, string>();
  get length() {
    return this.m.size;
  }
  key(i: number) {
    return [...this.m.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, String(v));
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
  clear() {
    this.m.clear();
  }
}

const g = globalThis as { localStorage?: unknown };
const rect: Sketch = { points: [{ id: "p1", x: 0, y: 0 }, { id: "p2", x: 42.3, y: 0 }], entities: [{ type: "line", id: "l1", p1: "p1", p2: "p2" }], constraints: [{ type: "length", line: "l1", d: 42.3 }] };

describe("sketch drafts", () => {
  beforeEach(() => {
    g.localStorage = new MemoryStorage();
  });
  afterEach(() => {
    delete g.localStorage;
  });

  it("scopes by document, branch and tab", () => {
    expect(draftScope("doc1", "t1", "#/d/doc1/main")).toBe("doc1:main:t1");
    expect(draftScope("doc1", "t1", "#/d/doc1/longer%20arm/ps")).toBe("doc1:longer arm:t1");
    expect(draftScope("doc1", "t1", "#/local/doc1")).toBe("doc1::t1");
  });

  it("keeps a sketch's unfinished work until it is cleared", () => {
    const scope = draftScope("d", "t", "#/d/d/main");
    saveDraft(scope, { feature: "s1", name: "Sketch 1", base: baseKey(null, []), wasNew: true, sketch: rect, construction: ["l1"] }, 1000);
    const d = loadDraft(scope, "s1");
    expect(d?.sketch).toEqual(rect);
    expect(d?.construction).toEqual(["l1"]);
    expect(d?.wasNew).toBe(true);
    expect(d?.savedAt).toBe(1000);
    expect(listDrafts(scope).map((x) => x.feature)).toEqual(["s1"]);
    expect(listDrafts(draftScope("d", "t", "#/d/d/other"))).toEqual([]);
    clearDraft(scope, "s1");
    expect(loadDraft(scope, "s1")).toBeNull();
  });

  it("lists the newest first and ignores what it can't read", () => {
    const scope = "d:main:t";
    saveDraft(scope, { feature: "a", name: "Sketch 1", base: "", wasNew: false, sketch: rect, construction: [] }, 10);
    saveDraft(scope, { feature: "b", name: "Sketch 2", base: "", wasNew: false, sketch: rect, construction: [] }, 20);
    (g.localStorage as MemoryStorage).setItem("graphicad.sketchDraft.d:main:t:c", "{not json");
    expect(listDrafts(scope).map((x) => x.feature)).toEqual(["b", "a"]);
  });

  it("works without storage", () => {
    delete g.localStorage;
    saveDraft("s", { feature: "a", name: "S", base: "", wasNew: false, sketch: rect, construction: [] });
    expect(loadDraft("s", "a")).toBeNull();
    expect(listDrafts("s")).toEqual([]);
  });

  it("a stored sketch's base ignores construction order", () => {
    expect(baseKey(rect, ["b", "a"])).toBe(baseKey(rect, ["a", "b"]));
    expect(baseKey(rect, [])).not.toBe(baseKey(null, []));
  });
});
