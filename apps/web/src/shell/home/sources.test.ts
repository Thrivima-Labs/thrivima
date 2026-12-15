import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasNameEditRequest, requestNameEdit } from "../nameEdit";
import { listLocalDocs } from "../local/localDocs";
import { localSource } from "./sources";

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

const screen = (phone: boolean) => vi.stubGlobal("matchMedia", (q: string) => ({ matches: phone, media: q }));

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal("sessionStorage", memoryStorage());
});
afterEach(() => vi.unstubAllGlobals());

describe("new documents and the name editor", () => {
  it("asks for the name on wider screens", () => {
    screen(false);
    expect(requestNameEdit("a")).toBe(true);
    expect(hasNameEditRequest("a")).toBe(true);
  });

  it("does not on a phone, where it would raise the keyboard over the new Component", () => {
    screen(true);
    expect(requestNameEdit("a")).toBe(false);
    expect(hasNameEditRequest("a")).toBe(false);
  });

  it("New document opens with the name editor except on a phone", async () => {
    screen(false);
    const desk = await localSource().create("document");
    expect(desk.editName).toBe(true);
    screen(true);
    const phone = await localSource().create("document");
    expect(phone.editName).toBe(false);
    expect(hasNameEditRequest(phone.path.split("/")[1]!)).toBe(false);
  });

  it("a named document opens without asking, under its name", async () => {
    screen(false);
    const made = await localSource().create("document", undefined, "Base plate");
    expect(made.editName).toBe(false);
    const id = made.path.split("/")[1]!;
    expect(hasNameEditRequest(id)).toBe(false);
    expect(listLocalDocs().find((d) => d.id === id)?.name).toBe("Base plate");
  });
});
