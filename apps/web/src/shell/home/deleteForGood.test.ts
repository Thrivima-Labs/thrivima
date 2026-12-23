import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConversation, saveConversation } from "../../ai/agent/conversation";
import { deleteForGood, isAbout } from "./deleteForGood";
import type { HomeDoc } from "./types";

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
const keysOf = (s: Storage) => Array.from({ length: s.length }, (_, i) => s.key(i)).sort();

describe("the chats of a design deleted for good", () => {
  it("finds every form a design's chat is kept under", () => {
    for (const k of ["local-a1:ps1~c9", "local-a1:ps1", "asm:local-a1:t2~c9", "doc:local-a1~c9", "doc:local-a1"]) expect(isAbout(k, "local-a1"), k).toBe(true);
  });
  it("leaves another design's alone, even one whose id starts the same", () => {
    for (const k of ["local-a12:ps1~c9", "doc:local-a12~c9", "asm:local-b:local-a1", "tab:ps1~c9"]) expect(isAbout(k, "local-a1"), k).toBe(false);
  });
});

describe("deleting a design for good", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("takes its chats and unsent words with it, and Undo brings back all of it", async () => {
    vi.stubGlobal("localStorage", memoryStorage());
    vi.stubGlobal("sessionStorage", memoryStorage());
    const mine = "doc:local-a1~c9";
    saveConversation(mine, [{ role: "user", text: "a ring for Mira" }] as never);
    saveConversation("doc:local-b2~c1", [{ role: "user", text: "a hook" }] as never);
    localStorage.setItem("graphicad.ai.chats.doc:local-a1", "[1]");
    sessionStorage.setItem(`graphicad.phone.draft.${mine}`, "and wider");
    sessionStorage.setItem("graphicad.phone.draft.doc:local-b2~c1", "red");
    const before = [keysOf(localStorage), keysOf(sessionStorage)];

    const back = vi.fn();
    const undo = await deleteForGood({ deleteForever: async () => back }, { id: "local-a1" } as HomeDoc);
    expect([keysOf(localStorage), keysOf(sessionStorage)]).toEqual([["graphicad.ai.chat.doc:local-b2~c1"], ["graphicad.phone.draft.doc:local-b2~c1"]]);
    expect(loadConversation(mine)).toEqual([]);

    undo();
    expect(back).toHaveBeenCalledOnce();
    expect([keysOf(localStorage), keysOf(sessionStorage)]).toEqual(before);
    expect(loadConversation(mine)).toMatchObject([{ text: "a ring for Mira" }]);
  });
});
