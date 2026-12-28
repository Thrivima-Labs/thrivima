import { describe, expect, it } from "vitest";
import { DOCK_CLOSED, DOCK_DEFAULT, DOCK_PREF_KEY, loadDockPreference, saveDockPreference } from "./pref";
import { DockStore } from "./store";

/** A localStorage stand-in: only what the preference code touches. */
function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    has: (k: string) => data.has(k),
    raw: data,
  };
}

describe("dock preference", () => {
  it("opens the Assistant by default on a browser that has never chosen", () => {
    expect(loadDockPreference(memoryStorage() as unknown as Storage)).toBe(DOCK_DEFAULT);
    expect(DOCK_DEFAULT).toBe("assistant");
  });

  it("still opens the Assistant by default even after another panel was opened or closed", () => {
    const storage = memoryStorage();
    saveDockPreference("comments", storage as unknown as Storage);
    expect(storage.raw.get(DOCK_PREF_KEY)).toBe("comments");
    expect(loadDockPreference(storage as unknown as Storage)).toBe("assistant");
    saveDockPreference(null, storage as unknown as Storage);
    expect(storage.raw.get(DOCK_PREF_KEY)).toBe(DOCK_CLOSED);
    expect(loadDockPreference(storage as unknown as Storage)).toBe("assistant");
  });

  it("falls back to the Assistant when storage throws", () => {
    const hostile = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    } as unknown as Storage;
    expect(loadDockPreference(hostile)).toBe(DOCK_DEFAULT);
    expect(() => saveDockPreference("comments", hostile)).not.toThrow();
  });
});

describe("DockStore change hook", () => {
  it("reports only user opens and closes, not registration, and preserves id when opened before registration", () => {
    const seen: (string | null)[] = [];
    const s = new DockStore(null, "host", (active) => seen.push(active));
    s.open("assistant");
    expect(seen).toEqual(["assistant"]);
    s.register("assistant", () => ({ id: "assistant", label: "Assistant", icon: () => null, group: "tab", order: 1, render: () => null }));
    expect(seen).toEqual(["assistant"]);
    expect(s.active).toBe("assistant");
    s.close();
    expect(seen).toEqual(["assistant", null]);
  });
});
