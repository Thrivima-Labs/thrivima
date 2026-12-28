/**
 * The hosted mode (`graphicad-mcp --http`) through the official SDK's
 * Streamable HTTP client, against a mocked REST layer: the tool list equals
 * the stdio server's (the real binary, spawned), the shared key and the
 * Bearer token are required, a session answers only to the token that
 * opened it, DELETE ends it, and tools refuse local paths.
 */
import { Agent, request } from "node:http";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHttp, type HttpHandle } from "./http";
import { loadKernel } from "./kernel";
import { REMOTE_FILES_HINT } from "./localFiles";
import { mockServer } from "./mockServer";

const KEY = "test-key";
let http: HttpHandle;
let url: URL;

beforeAll(async () => {
  loadKernel();
  const mock = mockServer();
  http = await startHttp({ url: "http://gc.test", key: KEY, fetch: mock.fetch, log: () => undefined });
  url = new URL(`http://127.0.0.1:${http.port}/mcp`);
});
afterAll(() => http?.close());

async function connect(token: string, key = KEY): Promise<{ client: Client; transport: StreamableHTTPClientTransport }> {
  const transport = new StreamableHTTPClientTransport(url, { requestInit: { headers: { authorization: `Bearer ${token}`, "x-gc-mcp-key": key } } });
  const client = new Client({ name: "http-test", version: "1" });
  await client.connect(transport);
  return { client, transport };
}

const post = (headers: Record<string, string>, body: unknown) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify(body) });
const INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "raw", version: "1" } } };

describe("hosted MCP (--http)", () => {
  it("serves exactly the stdio server's tools", async () => {
    const stdio = new Client({ name: "stdio-test", version: "1" });
    const bin = fileURLToPath(new URL("../bin/graphicad-mcp.mjs", import.meta.url));
    await stdio.connect(new StdioClientTransport({ command: process.execPath, args: [bin], env: { ...process.env, GC_URL: "http://127.0.0.1:9", GC_TOKEN: "gcp_unused" } as Record<string, string>, stderr: "ignore" }));
    const local = (await stdio.listTools()).tools;
    await stdio.close();

    const { client, transport } = await connect("gcp_alice");
    const remote = (await client.listTools()).tools;
    expect(remote.length).toBeGreaterThan(150);
    expect(remote.map((t) => t.name)).toEqual(local.map((t) => t.name));
    expect(remote).toEqual(local);
    expect(client.getInstructions()).toContain("Thrivima is a parametric CAD system");
    await transport.terminateSession();
  });

  it("needs the shared key and a Bearer token, and checks the token with the server", async () => {
    expect((await post({ authorization: "Bearer gcp_alice" }, INIT)).status).toBe(403);
    expect((await post({ authorization: "Bearer gcp_alice", "x-gc-mcp-key": "wrong" }, INIT)).status).toBe(403);
    const none = await post({ "x-gc-mcp-key": KEY }, INIT);
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).toMatch(/^Bearer realm="graphicad"/);
    // The mocked REST layer refuses tokens that are not gcp_…, as gc-server refuses unknown ones.
    const bad = await post({ authorization: "Bearer nope", "x-gc-mcp-key": KEY }, INIT);
    expect(bad.status).toBe(401);
    expect(bad.headers.get("www-authenticate")).toContain('error="invalid_token"');
    expect((await post({ authorization: "Bearer gcp_alice", "x-gc-mcp-key": KEY }, { jsonrpc: "2.0", id: 2, method: "tools/list" })).status).toBe(400);
  });

  it("binds a session to its token and ends it on DELETE", async () => {
    const a = await connect("gcp_alice");
    const sid = a.transport.sessionId!;
    expect(sid).toMatch(/^[0-9a-f-]{36}$/);
    const before = http.sessions();
    const list = { jsonrpc: "2.0", id: 3, method: "tools/list" };
    const asBob = await post({ authorization: "Bearer gcp_bob", "x-gc-mcp-key": KEY, "mcp-session-id": sid, "mcp-protocol-version": "2025-06-18" }, list);
    expect(asBob.status).toBe(404);
    const asAlice = await post({ authorization: "Bearer gcp_alice", "x-gc-mcp-key": KEY, "mcp-session-id": sid, "mcp-protocol-version": "2025-06-18" }, list);
    expect(asAlice.status).toBe(200);
    await asAlice.text();
    await a.transport.terminateSession();
    expect(http.sessions()).toBe(before - 1);
    await expect(a.client.listTools()).rejects.toThrow();
  });

  it("refuses tools that read local paths, saying what to do instead, and attaches exports to the result", async () => {
    const { client, transport } = await connect("gcp_alice");
    const doc = JSON.parse(((await client.callTool({ name: "create_document", arguments: { name: "Remote" } })).content as { text: string }[])[0].text);
    expect(doc.ok).toBe(true);
    // A path is never written on the server: the file comes back as an embedded resource, path or not.
    for (const args of [{ format: "step", path: "/tmp/out.step" }, { format: "step" }]) {
      const r = await client.callTool({ name: "export", arguments: { document_id: doc.document.id, ...args } });
      expect(r.isError).toBe(false);
      const [text, res] = r.content as [{ text: string }, { type: string; resource: { mimeType: string; blob: string; uri: string } }];
      expect(JSON.parse(text.text)).toMatchObject({ ok: true, format: "step", file: { name: "part.step", media_type: "model/step" } });
      expect(text.text).not.toContain("/tmp/out.step");
      expect(res.type).toBe("resource");
      expect(res.resource.mimeType).toBe("model/step");
      expect(Buffer.from(res.resource.blob, "base64").toString()).toBe("ISO-10303-21; step");
    }
    const imp = await client.callTool({ name: "import_file", arguments: { document_id: doc.document.id, path: "/etc/hostname" } });
    expect(imp.isError).toBe(true);
    expect((imp.content as { text: string }[])[0].text).toContain(REMOTE_FILES_HINT.slice(0, 60));
    await transport.terminateSession();
  });

  // gc-server pools sidecar connections for 30 s; a socket the sidecar closed after Node's default
  // 5 s keep-alive failed the next request with a 503 "restarting" (production, 2026-12-03).
  it("keeps an idle keep-alive connection open longer than gc-server pools it", async () => {
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    const once = () =>
      new Promise<{ status: number; socket: unknown }>((resolve, reject) => {
        const req = request(url, { method: "POST", agent, headers: { "content-type": "application/json", "x-gc-mcp-key": "wrong" } }, (res) => {
          res.resume();
          res.on("end", () => resolve({ status: res.statusCode ?? 0, socket: req.socket }));
        });
        req.on("error", reject);
        req.end(JSON.stringify(INIT));
      });
    const first = await once();
    let closed = false;
    (first.socket as NodeJS.Socket).once("close", () => (closed = true));
    await new Promise((r) => setTimeout(r, 6_000));
    expect(closed).toBe(false);
    const second = await once();
    expect(second.status).toBe(first.status);
    expect(second.socket).toBe(first.socket);
    agent.destroy();
  }, 15_000);
});
