import { afterEach, describe, expect, it, vi } from "vitest";
import { aheadOfServer, combined, merged, progressLabel, recordProgress, setProgressScope } from "./progress";

describe("lesson progress", () => {
  it("keeps the best run", () => {
    const a = merged(undefined, 3, 5, 100);
    expect(merged(a, 1, 5, 200)).toMatchObject({ done: 3, total: 5, updated: 100 });
    expect(merged(a, 4, 5, 300)).toMatchObject({ done: 4, updated: 300 });
  });
  it("remembers when the lesson was first finished", () => {
    const done = merged(merged(undefined, 2, 2, 100), 2, 2, 500);
    expect(done.completed).toBe(100);
  });
  it("is not finished until every step is ticked", () => {
    expect(merged(undefined, 0, 4, 1).completed).toBeUndefined();
  });
  it("reads as words on a card", () => {
    expect(progressLabel(null)).toBeNull();
    expect(progressLabel({ done: 0, total: 3, updated: 1 })).toBeNull();
    expect(progressLabel({ done: 2, total: 3, updated: 1 })).toBe("2 of 3 steps");
    expect(progressLabel({ done: 3, total: 3, updated: 1, completed: 1 })).toBe("Completed");
  });
});

describe("progress kept on the server", () => {
  it("combines two records of a lesson in either order", () => {
    const a = { done: 3, total: 5, updated: 300 };
    const b = { done: 5, total: 5, completed: 500, updated: 500 };
    expect(combined(a, b)).toEqual({ done: 5, total: 5, completed: 500, updated: 500 });
    expect(combined(b, a)).toEqual(combined(a, b));
    expect(combined({ ...b, completed: 900 }, { ...b, completed: 400 })?.completed).toBe(400);
    expect(combined(undefined, a)).toBe(a);
  });
  it("uploads only what the server lacks", () => {
    const local = { a: { done: 2, total: 3, updated: 1 }, b: { done: 1, total: 3, updated: 1 }, c: { done: 3, total: 3, completed: 5, updated: 5 } };
    const server = { b: { done: 2, total: 3, updated: 2 }, c: { done: 3, total: 3, updated: 5 } };
    expect(aheadOfServer(local, server)).toEqual(["a", "c"]);
  });

  describe("recordProgress server sync", () => {
    afterEach(() => {
      setProgressScope(null);
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });

    it("pushes merged next.done and next.total instead of lower raw done on re-run", async () => {
      const store = new Map<string, string>();
      vi.stubGlobal("localStorage", {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      });
      const puts: { url: string; body: unknown }[] = [];
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET") return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } });
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        puts.push({ url, body });
        return new Response(
          JSON.stringify({ done: body.done, total: body.total, completed_at: null, updated_at: Date.now() }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      });

      setProgressScope("u-progress-test", { server: true });
      await new Promise((r) => setTimeout(r, 0));
      // First run reaches step 4 of 5.
      recordProgress("sketch-basics", 4, 5);
      // Re-run after lesson grows to 6 steps, currently at step 2 -> merged best is 4 of 6.
      recordProgress("sketch-basics", 2, 6);
      await new Promise((r) => setTimeout(r, 0));

      expect(puts).toHaveLength(2);
      expect(puts[0]).toEqual({ url: "/api/me/lessons/sketch-basics", body: { done: 4, total: 5 } });
      expect(puts[1]).toEqual({ url: "/api/me/lessons/sketch-basics", body: { done: 4, total: 6 } });
    });
  });
});
