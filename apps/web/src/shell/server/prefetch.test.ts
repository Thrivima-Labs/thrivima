import { afterEach, describe, expect, it, vi } from "vitest";
import { clearPrefetch, clearPrefetchedMe, prefetchDocDetail, prefetchMe, takePrefetchedDocDetail, takePrefetchedMe } from "./prefetch";

describe("server boot prefetch", () => {
  afterEach(() => {
    clearPrefetch();
    vi.restoreAllMocks();
  });

  it("shares and consumes a single /api/auth/me fetch", async () => {
    const mockFetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ user: { id: "u1", name: "Ada" }, orgs: [] }), { status: 200, headers: { "content-type": "application/json" } }),
    );
    const p1 = prefetchMe();
    const p2 = prefetchMe();
    expect(p1).toBe(p2);
    const taken = takePrefetchedMe();
    expect(taken).toBe(p1);
    expect(takePrefetchedMe()).toBeNull();
    const me = await taken;
    expect(me?.user.id).toBe("u1");
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("caches /api/documents/:id once and clears on failure so retry re-fetches", async () => {
    const mockFetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: "boom" } }), { status: 500, headers: { "content-type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "d1", name: "Bracket", branches: [] }), { status: 200, headers: { "content-type": "application/json" } }));

    await expect(prefetchDocDetail("d1")).rejects.toThrow("boom");
    expect(takePrefetchedDocDetail("d1")).toBeNull();

    const ok = prefetchDocDetail("d1");
    const taken = takePrefetchedDocDetail("d1");
    expect(taken).toBe(ok);
    const detail = await taken;
    expect(detail?.id).toBe("d1");
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("clearPrefetchedMe drops stale /auth/me without clearing doc prefetches", async () => {
    const mockFetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: "unauthorized" } }), { status: 401, headers: { "content-type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "d1", name: "Bracket", branches: [] }), { status: 200, headers: { "content-type": "application/json" } }));

    const stale = await prefetchMe();
    expect(stale).toBeNull();
    const docP = prefetchDocDetail("d1");

    // After login elsewhere (e.g. SharedDocumentPage), clearing me prevents ServerApp from consuming the stale null.
    clearPrefetchedMe();
    expect(takePrefetchedMe()).toBeNull();
    expect(takePrefetchedDocDetail("d1")).toBe(docP);
    await docP;
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
});
