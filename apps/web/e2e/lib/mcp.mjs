// The Thrivima MCP server (packages/mcp) as an e2e script drives it: the real binary over stdio, with a personal
// access token made for a user the script registered. For scripts that check what an agent builds against the app.
import { fileURLToPath } from "node:url";

const MCP = new URL("../../../../packages/mcp/", import.meta.url);
const SDK = new URL("node_modules/@modelcontextprotocol/sdk/dist/esm/client/", MCP);

/** A personal access token for `who` (email, password) on the app at `url` (its /api). */
export async function tokenFor(url, who) {
  const login = await fetch(new URL("api/auth/login", url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: who.email, password: who.password }) });
  if (!login.ok) throw new Error(`login for the MCP token: ${login.status}`);
  const session = (await login.json()).token;
  const tok = await fetch(new URL("api/auth/tokens", url), { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${session}` }, body: JSON.stringify({ name: "e2e agent", expires_in_days: 1 }) });
  if (!tok.ok) throw new Error(`token: ${tok.status}`);
  return { token: (await tok.json()).secret, session };
}

/**
 * Starts graphicad-mcp against `url` with `token`. `call(name, args)` returns the parsed result and throws on
 * `ok: false` unless `{ allowFail: true }`; `stats` counts calls.
 */
export async function connectMcp(url, token) {
  const { Client } = await import(new URL("index.js", SDK).href);
  const { StdioClientTransport } = await import(new URL("stdio.js", SDK).href);
  const client = new Client({ name: "e2e", version: "1" });
  const bin = fileURLToPath(new URL("bin/graphicad-mcp.mjs", MCP));
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin], env: { ...process.env, GC_URL: url.replace(/\/$/, ""), GC_TOKEN: token }, stderr: "ignore" }));
  const stats = { calls: 0, ms: 0 };
  async function call(name, args = {}, { allowFail = false, keepImages = false } = {}) {
    const t0 = Date.now();
    const r = await client.callTool({ name, arguments: args });
    stats.calls++;
    stats.ms += Date.now() - t0;
    const text = (r.content ?? []).map((c) => c.text ?? "").join("\n");
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { ok: false, error: text };
    }
    if ((r.isError || data.ok === false) && !allowFail) throw new Error(`${name}: ${String(data.error ?? text).slice(0, 1200)}`);
    // R7-G: image content (view_canvas) as { mimeType, bytes }.
    const images = (r.content ?? []).filter((c) => c.type === "image").map((c) => ({ mimeType: c.mimeType, bytes: Buffer.from(c.data, "base64").length, ...(keepImages ? { data: c.data } : {}) }));
    if (images.length && data && typeof data === "object") data.images = images;
    return data;
  }
  return { call, stats, close: () => client.close(), tools: async () => (await client.listTools()).tools };
}

/** The REST head of a branch (seq and document), with a session token. */
export async function head(url, session, doc, branch = "main") {
  const r = await fetch(new URL(`api/documents/${doc}/branches/${encodeURIComponent(branch)}`, url), { headers: { authorization: `Bearer ${session}` } });
  if (!r.ok) throw new Error(`head: ${r.status}`);
  return r.json();
}

/**
 * R7-H: the hosted MCP endpoint (`<url>/api/mcp`, Streamable HTTP) with the official SDK client and `token` as
 * the Bearer. Same `call` and `stats` as connectMcp, plus `tools()` and `close()` (which ends the session).
 */
export async function connectRemoteMcp(url, token) {
  const { Client } = await import(new URL("index.js", SDK).href);
  const { StreamableHTTPClientTransport } = await import(new URL("streamableHttp.js", SDK).href);
  const transport = new StreamableHTTPClientTransport(new URL("api/mcp", url.endsWith("/") ? url : `${url}/`), { requestInit: { headers: { authorization: `Bearer ${token}` } } });
  const client = new Client({ name: "e2e-remote", version: "1" });
  await client.connect(transport);
  const stats = { calls: 0, ms: 0 };
  async function call(name, args = {}, { allowFail = false, keepImages = false } = {}) {
    const t0 = Date.now();
    const r = await client.callTool({ name, arguments: args });
    stats.calls++;
    stats.ms += Date.now() - t0;
    const text = (r.content ?? []).map((c) => c.text ?? "").join("\n");
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { ok: false, error: text };
    }
    if ((r.isError || data.ok === false) && !allowFail) throw new Error(`${name}: ${String(data.error ?? text).slice(0, 1200)}`);
    return data;
  }
  return {
    call,
    stats,
    session: () => transport.sessionId,
    tools: async () => (await client.listTools()).tools,
    close: async () => {
      await transport.terminateSession().catch(() => undefined);
      await client.close();
    },
  };
}
