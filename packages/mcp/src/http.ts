/**
 * MCP over Streamable HTTP, many sessions in one process: the hosted
 * endpoint. gc-server runs this (`graphicad-mcp --http`) as a sidecar on a
 * loopback port and reverse-proxies `/api/mcp` to it after checking the
 * caller's personal access token (docs/adr/0011-hosted-mcp-endpoint.md).
 *
 * Each MCP session gets its own server and its own REST client holding the
 * token that opened it, so every tool call reaches gc-server's REST API as
 * that user and is checked there exactly as the app's own requests are. A
 * session answers only to the token that opened it.
 *
 * Tools never touch this machine's files here (localFiles.ts): the paths a
 * remote client names would be the server's.
 */
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer as createHttpServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { disableLocalFiles } from "./localFiles";
import { Rest } from "./rest";
import { createServer, INSTRUCTIONS } from "./server";
import { EVERYDAY_INSTRUCTIONS, everydayTools } from "./tiers";
import { buildTools, type McpTools } from "./tools";

export interface HttpOptions {
  /** Interface to listen on; default 127.0.0.1 (gc-server proxies to it). */
  host?: string;
  /** Port; 0 picks a free one (printed on stdout as JSON). */
  port?: number;
  /** gc-server root the tools call, e.g. http://127.0.0.1:8080. */
  url: string;
  /** When set, every request must carry it in `x-gc-mcp-key` (gc-server's proxy sends it). */
  key?: string;
  /** Close sessions idle this long; default 30 minutes. */
  idleMs?: number;
  /** Sessions per token before the least recently used one is closed; default 16. */
  perToken?: number;
  /** All sessions; default 1000. */
  maxSessions?: number;
  /** Tests: the tools for a token (default: the real tools over REST). */
  toolsFor?: (rest: Rest) => McpTools;
  /** List the everyday tools by default (tiers.ts); a session's `?tools=all` or `?tools=everyday` overrides it. */
  everyday?: boolean;
  /** Tests: REST fetch. */
  fetch?: typeof fetch;
  log?: (line: string) => void;
}

interface Session {
  transport: StreamableHTTPServerTransport;
  tokenHash: string;
  user: string;
  lastSeen: number;
}

export interface HttpHandle {
  port: number;
  sessions(): number;
  close(): Promise<void>;
}

const MAX_BODY = 16 << 20;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(sha(a), "hex");
  const y = Buffer.from(sha(b), "hex");
  return timingSafeEqual(x, y);
}

function bearer(req: IncomingMessage): string | null {
  const h = req.headers.authorization;
  const m = typeof h === "string" ? /^Bearer\s+(\S+)\s*$/i.exec(h) : null;
  return m ? m[1] : null;
}

function rpcError(res: ServerResponse, status: number, code: number, message: string, extra: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": "application/json", ...extra }).end(JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null }));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > MAX_BODY) throw Object.assign(new Error("request body too large"), { status: 413 });
    chunks.push(c as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    return text ? JSON.parse(text) : undefined;
  } catch {
    throw Object.assign(new Error("Parse error: the body is not JSON"), { status: 400, rpc: -32700 });
  }
}

export async function startHttp(opts: HttpOptions): Promise<HttpHandle> {
  disableLocalFiles();
  const log = opts.log ?? ((line: string) => process.stderr.write(`graphicad-mcp: ${line}\n`));
  const idleMs = opts.idleMs ?? 30 * 60_000;
  const perToken = opts.perToken ?? 16;
  const maxSessions = opts.maxSessions ?? 1000;
  const sessions = new Map<string, Session>();

  const closeSession = (id: string, why: string) => {
    const s = sessions.get(id);
    if (!s) return;
    sessions.delete(id);
    log(`session ${id.slice(0, 8)} closed (${why}) for ${s.user}`);
    void s.transport.close().catch(() => undefined);
  };

  /** A new session for this token: checks the token against gc-server first, so a bad one is a 401 here too. */
  async function open(token: string, req: IncomingMessage, res: ServerResponse, body: unknown): Promise<void> {
    const rest = new Rest({ url: opts.url, token, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
    let user: string;
    try {
      const me = await Promise.race([
        rest.me(),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("token verification timed out after 10 s")), 10_000)),
      ]);
      user = me.user.email || me.user.id;
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 401) return rpcError(res, 401, -32001, "The access token is invalid, expired or revoked.", { "www-authenticate": 'Bearer realm="graphicad", error="invalid_token"' });
      return rpcError(res, 502, -32603, `Thrivima server unavailable: ${e instanceof Error ? e.message : String(e)}`);
    }
    const tokenHash = sha(token);
    const mine = [...sessions.entries()].filter(([, s]) => s.tokenHash === tokenHash).sort((a, b) => a[1].lastSeen - b[1].lastSeen);
    while (mine.length >= perToken) closeSession(mine.shift()![0], "too many sessions for this token");
    if (sessions.size >= maxSessions) return rpcError(res, 503, -32603, "The MCP endpoint has too many open sessions; try again shortly.", { "retry-after": "30" });

    const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        sessions.set(id, { transport, tokenHash, user, lastSeen: Date.now() });
        log(`session ${id.slice(0, 8)} opened for ${user}`);
      },
    });
    transport.onclose = () => {
      const id = transport.sessionId;
      if (id && sessions.has(id)) closeSession(id, "ended");
    };
    const all = opts.toolsFor ? opts.toolsFor(rest) : buildTools(rest);
    // ?tools=everyday (or all) on the session's first request overrides the server's default list (tiers.ts).
    const asked = new URL(req.url ?? "/", "http://localhost").searchParams.get("tools");
    const everyday = asked ? asked === "everyday" || asked === "core" : !!opts.everyday;
    const server = everyday ? createServer({ url: opts.url, token }, everydayTools(all), INSTRUCTIONS + EVERYDAY_INSTRUCTIONS) : createServer({ url: opts.url, token }, all);
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? "/").split("?")[0].replace(/\/+$/, "");
    if (path === "/health" && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, sessions: sessions.size }));
      return;
    }
    if (path !== "/mcp" && path !== "/api/mcp") return rpcError(res, 404, -32601, "Not found: the MCP endpoint is /mcp.");
    if (opts.key) {
      const k = req.headers["x-gc-mcp-key"];
      if (typeof k !== "string" || !sameSecret(k, opts.key)) return rpcError(res, 403, -32600, "Forbidden.");
    }
    const token = bearer(req);
    if (!token) return rpcError(res, 401, -32001, "Authorization: Bearer <personal access token> is required.", { "www-authenticate": 'Bearer realm="graphicad"' });

    const sid = req.headers["mcp-session-id"];
    const body = req.method === "POST" ? await readBody(req) : undefined;
    if (typeof sid === "string" && sid) {
      const s = sessions.get(sid);
      // Another token's session is as unknown as an expired one: no hint that it exists.
      if (!s || s.tokenHash !== sha(token)) return rpcError(res, 404, -32001, "Session not found; initialize a new one.");
      s.lastSeen = Date.now();
      await s.transport.handleRequest(req, res, body);
      return;
    }
    if (req.method === "POST" && isInitializeRequest(body)) return open(token, req, res, body);
    if (req.method === "POST" && Array.isArray(body) && body.some(isInitializeRequest)) return rpcError(res, 400, -32600, "Bad Request: initialize must not be batched.");
    return rpcError(res, 400, -32000, "Bad Request: no Mcp-Session-Id; send initialize first.");
  }

  const http: HttpServer = createHttpServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      const err = e as { status?: number; rpc?: number; message?: string };
      if (!res.headersSent) rpcError(res, err.status ?? 500, err.rpc ?? -32603, err.message ?? "Internal error");
      else res.end();
      if (!err.status) log(`error: ${err.message ?? String(e)}`);
    });
  });
  // Long tool calls (a rebuild of a big model) and the GET event stream outlive Node's default timeouts.
  http.requestTimeout = 0;
  // gc-server pools its connections to this sidecar for 30 s. Node's default 5 s keep-alive closed them
  // under the pool, so any request arriving more than 5 s after the last one hit a dead socket (a 503).
  // Idle sockets must outlive that pool, and headersTimeout must exceed keepAliveTimeout.
  http.keepAliveTimeout = 75_000;
  http.headersTimeout = 80_000;

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [id, s] of sessions) if (now - s.lastSeen > idleMs) closeSession(id, "idle");
  }, Math.min(60_000, Math.max(1000, idleMs / 4)));
  sweep.unref();

  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(opts.port ?? 0, opts.host ?? "127.0.0.1", () => resolve());
  });
  const port = (http.address() as AddressInfo).port;
  return {
    port,
    sessions: () => sessions.size,
    async close() {
      clearInterval(sweep);
      for (const id of [...sessions.keys()]) closeSession(id, "shutdown");
      http.closeAllConnections();
      await new Promise<void>((r) => http.close(() => r()));
    },
  };
}
