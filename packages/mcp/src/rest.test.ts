import { createServer } from "node:http";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { longFetch, Rest } from "./rest";

let base = "";
const server = createServer((req, res) => {
  if (req.url === "/api/empty") return void res.writeHead(204).end();
  const body = gzipSync(JSON.stringify({ ok: true, method: req.method, auth: req.headers.authorization, enc: req.headers["accept-encoding"] }));
  res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" }).end(body);
});
beforeAll(() => new Promise<void>((r) => server.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${(server.address() as { port: number }).port}`; r(); })));
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("longFetch: the MCP server's requests outlive fetch's five minutes", () => {
  it("asks for compression and decompresses the answer", async () => {
    const r = await longFetch(`${base}/api/x`, { method: "POST", headers: { authorization: "Bearer t" }, body: "{}" });
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j).toMatchObject({ ok: true, method: "POST", auth: "Bearer t" });
    expect(j.enc).toContain("gzip");
  });
  it("answers 204 with no body", async () => {
    const r = await longFetch(`${base}/api/empty`);
    expect(r.status).toBe(204);
  });
  it("names the request and the cause instead of a bare fetch failed", async () => {
    const failing = (() => Promise.reject(Object.assign(new Error("fetch failed"), { cause: new Error("headers timeout") }))) as typeof fetch;
    await expect(new Rest({ url: base, token: "t", fetch: failing }).request("GET", "/slow")).rejects.toThrow("GET /slow: headers timeout");
  });
  it("regenerateBatch parses NDJSON responses and falls back to /regenerate on 404", async () => {
    let calls: string[] = [];
    const mockFetch = (async (url: string, init?: RequestInit) => {
      const path = String(url);
      calls.push(path);
      if (path.endsWith("/regenerate-batch")) {
        if (path.includes("/doc_fallback/")) return new Response("Not Found", { status: 404 });
        const body = JSON.parse(String(init?.body)) as { items: { tab_id: string }[] };
        const ndjson = body.items.map((it, index) => JSON.stringify({ index, ok: true, result: { tab_id: it.tab_id, bodies: [] } })).join("\n") + "\n";
        return new Response(ndjson, { status: 200, headers: { "content-type": "application/x-ndjson" } });
      }
      const b = JSON.parse(String(init?.body)) as { tab_id: string };
      return new Response(JSON.stringify({ tab_id: b.tab_id, bodies: [] }), { status: 200 });
    }) as typeof fetch;
    const r1 = await new Rest({ url: base, token: "t", fetch: mockFetch }).regenerateBatch("doc_ok", "main", [{ tab_id: "t1" }, { tab_id: "t2" }]);
    expect(r1.map((x) => x?.tab_id)).toEqual(["t1", "t2"]);
    expect(calls).toEqual([`${base}/api/documents/doc_ok/branches/main/regenerate-batch`]);

    calls = [];
    const r2 = await new Rest({ url: base, token: "t", fetch: mockFetch }).regenerateBatch("doc_fallback", "main", [{ tab_id: "t1" }, { tab_id: "t2" }]);
    expect(r2.map((x) => x?.tab_id)).toEqual(["t1", "t2"]);
    expect(calls.filter((c) => c.endsWith("/regenerate")).length).toBe(2);
  });
});
