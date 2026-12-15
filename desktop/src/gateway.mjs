/**
 * Desktop Loopback Gateway (`127.0.0.1:<port>`).
 *
 * - Serves `apps/web/dist` unmodified, injecting `/__desktop/overlay.css` and
 *   `/__desktop/overlay.js` into `index.html` at response time so `apps/web`
 *   and the web workflow stay 100% untouched.
 * - Exposes `/__desktop/api/*` endpoints for Cloud Sign-In, 2FA, Mode Switching,
 *   and Bidirectional Document Sync (protected by a per-process desktop secret).
 * - Answers only the app's own windows (see `_allowed`). The gateway adds the
 *   signed-in account's token to every proxied request, so without that check
 *   any web page in the user's ordinary browser could reach 127.0.0.1:<port>
 *   and act as the user.
 * - Reverse-proxies `/api/*`, `/scim/*` (including streaming SSE) and `/api/ws/*`
 *   WebSocket upgrades to either:
 *     1. Local `gc-server` sidecar (default when not signed into Cloud, or in Offline Mode)
 *     2. Cloud `gc-server` (`https://thrivima.com` or custom URL) when signed into Cloud
 */
import { createServer } from "node:http";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import { agentForUrl, describeNetworkError, desktopFetch } from "./fastDns.mjs";

const srcDir = dirname(fileURLToPath(import.meta.url));
const desktopDir = join(srcDir, "..");
const overlayDir = join(srcDir, "overlay");

export function resolveWebDist() {
  const candidates = [
    process.env.THRIVIMA_WEB_DIST,
    process.resourcesPath ? join(process.resourcesPath, "web-dist") : null,
    join(desktopDir, "web-dist"),
    join(desktopDir, "..", "apps", "web", "dist"),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (existsSync(join(dir, "index.html"))) return dir;
  }
  return candidates[candidates.length - 1];
}

const defaultWebDist = resolveWebDist();

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

function readBodyJson(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (c) => {
      total += c.length;
      if (total > maxBytes) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

/** The cookie that proves a request comes from one of the app's own windows. */
export const SESSION_COOKIE = "thrivima_desktop";

function cookieValue(header, name) {
  if (typeof header !== "string") return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

function sameSecret(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

export class DesktopGateway {
  constructor({ configStore, localSidecar, syncEngine, updates = null, onUpdatePrompt = null, webDist = defaultWebDist, onStateChange }) {
    this.configStore = configStore;
    this.localSidecar = localSidecar;
    this.syncEngine = syncEngine;
    this.updates = updates;
    this.onUpdatePrompt = onUpdatePrompt;
    this.webDist = webDist;
    this.onStateChange = onStateChange;
    this.desktopNonce = randomBytes(24).toString("base64url");
    // Electron puts this in its own cookie jar (main.mjs) before the first window
    // loads; the user's ordinary browser never has it.
    this.sessionSecret = randomBytes(32).toString("base64url");
    this.port = 0;
    this.server = null;
    this.wss = new WebSocketServer({ noServer: true });
    this.activeWsPairs = new Set();
  }

  origin() {
    return `http://127.0.0.1:${this.port}`;
  }

  /** `name=value`, for clients outside Electron (the tests). */
  sessionCookie() {
    return `${SESSION_COOKIE}=${this.sessionSecret}`;
  }

  /**
   * Whether a request may use the gateway. Three checks:
   * - `Host` must name the loopback address and port, which defeats DNS
   *   rebinding (a hostile name re-pointed at 127.0.0.1 keeps its own Host);
   * - an `Origin`, when sent, must be the gateway's own, so pages elsewhere
   *   cannot post forms or open WebSockets here;
   * - the session cookie must match, so only the app's windows qualify.
   */
  _allowed(req) {
    const host = String(req.headers.host || "").toLowerCase();
    if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`) return false;
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== this.origin() && origin !== `http://localhost:${this.port}`) {
      return false;
    }
    return sameSecret(cookieValue(req.headers.cookie, SESSION_COOKIE), this.sessionSecret);
  }

  statusSnapshot() {
    const cloud = this.configStore.state.cloud;
    const scope = cloud ? this.configStore.getLinks(cloud.url, cloud.user.id) : null;
    const pendingLocalDocs = this.syncEngine.pendingLocalDocs || [];
    return {
      mode: this.configStore.activeMode(),
      cloudSignedIn: Boolean(cloud),
      offlineMode: Boolean(cloud?.offlineMode),
      autoSync: this.configStore.isAutoSync(),
      syncModeChosen: Boolean(this.configStore.state.syncModeChosen),
      cloudUrl: cloud?.url || this.configStore.state.lastCloudUrl,
      cloudUser: cloud?.user || null,
      cloudOrgs: cloud?.orgs || [],
      syncing: this.syncEngine.syncing,
      progress: this.syncEngine.progress,
      linkedDocuments: scope?.links?.length ?? 0,
      linkedLocalIds: scope ? scope.links.map((l) => l.localId) : [],
      linkedCloudIds: scope ? scope.links.map((l) => l.cloudId) : [],
      localDocCount: this.syncEngine.localDocCount ?? 0,
      pendingLocalCount: pendingLocalDocs.length,
      pendingLocalDocs,
      lastSyncedAt: scope?.lastSyncedAt ?? null,
      lastSummary: this.syncEngine.lastSummary,
      lastError: this.syncEngine.lastError,
      localDataDir: this.configStore.dataDir,
      update: this.updates?.snapshot() ?? null,
    };
  }

  _notifyChange() {
    this.onStateChange?.(this.statusSnapshot());
  }

  closeActiveWebSockets() {
    for (const ws of this.activeWsPairs) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    this.activeWsPairs.clear();
  }

  async start(preferredPort = 0) {
    if (this.server) return;
    this.server = createServer((req, res) => {
      if (!this._allowed(req)) {
        sendJson(res, 403, { error: { code: "forbidden", message: "Only Thrivima Desktop windows may use this address" } });
        return;
      }
      this._handleHttp(req, res).catch((err) => {
        console.error("[thrivima-desktop] Gateway error:", err);
        if (!res.headersSent) {
          sendJson(res, 502, { error: { code: "upstream_error", message: err.message || "Gateway error" } });
        } else {
          res.end();
        }
      });
    });
    // Allow large CAD archive sync/upload requests without premature server-side timeouts.
    this.server.requestTimeout = 0;
    this.server.headersTimeout = 60_000;

    this.server.on("upgrade", (req, socket, head) => {
      if (!this._allowed(req)) {
        socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      this._handleUpgrade(req, socket, head).catch((err) => {
        console.error("[thrivima-desktop] WebSocket upgrade error:", err);
        socket.destroy();
      });
    });

    await new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(preferredPort, "127.0.0.1", () => {
        const addr = this.server.address();
        this.port = typeof addr === "object" && addr ? addr.port : preferredPort;
        resolve();
      });
    });
  }

  async stop() {
    this.closeActiveWebSockets();
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    await new Promise((resolve) => srv.close(() => resolve()));
  }

  _targetConfig() {
    const cloud = this.configStore.state.cloud;
    if (cloud && !cloud.offlineMode) {
      return {
        mode: "cloud",
        origin: cloud.url,
        token: cloud.token,
      };
    }
    return {
      mode: "local",
      origin: this.localSidecar.origin(),
      token: this.localSidecar.token(),
    };
  }

  async _handleHttp(req, res) {
    const u = new URL(req.url || "/", this.origin());

    // 1. Desktop overlay static assets.
    if (u.pathname === "/__desktop/overlay.css") {
      const css = readFileSync(join(overlayDir, "overlay.css"), "utf8");
      res.writeHead(200, { "content-type": "text/css; charset=utf-8", "cache-control": "no-store" });
      res.end(css);
      return;
    }
    if (u.pathname === "/__desktop/overlay.js") {
      const js = readFileSync(join(overlayDir, "overlay.js"), "utf8").replace(
        "__THRIVIMA_DESKTOP_NONCE__",
        this.desktopNonce,
      );
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
      res.end(js);
      return;
    }

    // 2. Desktop control API (`/__desktop/api/*`).
    if (u.pathname.startsWith("/__desktop/api/")) {
      if (req.headers["x-thrivima-desktop-nonce"] !== this.desktopNonce) {
        sendJson(res, 403, { error: "Forbidden" });
        return;
      }
      await this._handleDesktopApi(u.pathname, req, res);
      return;
    }

    // 3. GraphiCAD / Thrivima REST & SSE proxy (`/api/*`, `/scim/*`).
    if (u.pathname.startsWith("/api/") || u.pathname === "/api" || u.pathname.startsWith("/scim/")) {
      // Intercept web UI logout so signing out in Cloud Mode cleanly returns to Local Mode,
      // and clicking sign-out in Local Mode never locks the user out of their local database.
      if (req.method === "POST" && u.pathname === "/api/auth/logout") {
        const target = this._targetConfig();
        if (target.mode === "cloud") {
          await desktopFetch(`${target.origin}/api/auth/logout`, {
            method: "POST",
            headers: { authorization: `Bearer ${target.token}` },
          }).catch(() => null);
          this.configStore.clearCloudSession();
          this.closeActiveWebSockets();
          this._notifyChange();
        }
        res.writeHead(204, { "set-cookie": "gc_session=; Path=/; Max-Age=0; HttpOnly" });
        res.end();
        return;
      }

      await this._proxyHttp(req, res);
      return;
    }

    // 4. Static web application (`apps/web/dist`) with SPA fallback & desktop overlay injection.
    this._serveStaticOrSpa(u.pathname, res);
  }

  async _handleDesktopApi(pathname, req, res) {
    if (req.method === "GET" && pathname === "/__desktop/api/status") {
      if (!this.syncEngine.syncing) {
        await this.syncEngine.inspectPendingLocal();
      }
      sendJson(res, 200, this.statusSnapshot());
      return;
    }

    if (req.method === "POST" && pathname === "/__desktop/api/cloud/login") {
      try {
        const body = await readBodyJson(req);
        const result = await this.syncEngine.loginWithPassword(body.url, body.email, body.password);
        if (result.mfaRequired) {
          sendJson(res, 200, result);
          return;
        }
        const autoSync =
          typeof body.autoSync === "boolean"
            ? body.autoSync
            : body.pushLocal === false
              ? false
              : this.configStore.isAutoSync();
        this.configStore.setCloudSession({
          url: result.url,
          token: result.token,
          user: result.user,
          orgs: result.orgs,
          offlineMode: false,
          autoSync,
          ...(typeof body.autoSync === "boolean" ? { syncModeChosen: true } : {}),
        });
        this.closeActiveWebSockets();
        await this.syncEngine.inspectPendingLocal({ force: true });
        this._notifyChange();
        // Only run automatic initial sync when Auto-sync is enabled (or caller explicitly asked to push).
        if (autoSync || body.pushLocal === true) {
          this.syncEngine
            .syncAll({ pushLocal: body.pushLocal !== false, pullCloud: body.pullCloud !== false })
            .then(
              () => this._notifyChange(),
              () => this._notifyChange(),
            );
        }
        sendJson(res, 200, { mfaRequired: false, status: this.statusSnapshot() });
      } catch (err) {
        sendJson(res, err.status || 400, { error: err.message || "Sign-in failed" });
      }
      return;
    }

    if (req.method === "POST" && pathname === "/__desktop/api/cloud/login-2fa") {
      try {
        const body = await readBodyJson(req);
        const result = await this.syncEngine.loginWithTwoFactor(body.url, body.pendingToken, body.code);
        const autoSync =
          typeof body.autoSync === "boolean"
            ? body.autoSync
            : body.pushLocal === false
              ? false
              : this.configStore.isAutoSync();
        this.configStore.setCloudSession({
          url: result.url,
          token: result.token,
          user: result.user,
          orgs: result.orgs,
          offlineMode: false,
          autoSync,
          ...(typeof body.autoSync === "boolean" ? { syncModeChosen: true } : {}),
        });
        this.closeActiveWebSockets();
        await this.syncEngine.inspectPendingLocal({ force: true });
        this._notifyChange();
        if (autoSync || body.pushLocal === true) {
          this.syncEngine
            .syncAll({ pushLocal: body.pushLocal !== false, pullCloud: body.pullCloud !== false })
            .then(
              () => this._notifyChange(),
              () => this._notifyChange(),
            );
        }
        sendJson(res, 200, { status: this.statusSnapshot() });
      } catch (err) {
        sendJson(res, err.status || 400, { error: err.message || "Verification failed" });
      }
      return;
    }

    if (req.method === "POST" && pathname === "/__desktop/api/cloud/login-token") {
      try {
        const body = await readBodyJson(req);
        const result = await this.syncEngine.loginWithToken(body.url, body.token);
        const autoSync =
          typeof body.autoSync === "boolean"
            ? body.autoSync
            : body.pushLocal === false
              ? false
              : this.configStore.isAutoSync();
        this.configStore.setCloudSession({
          url: result.url,
          token: result.token,
          user: result.user,
          orgs: result.orgs,
          offlineMode: false,
          autoSync,
          ...(typeof body.autoSync === "boolean" ? { syncModeChosen: true } : {}),
        });
        this.closeActiveWebSockets();
        await this.syncEngine.inspectPendingLocal({ force: true });
        this._notifyChange();
        if (autoSync || body.pushLocal === true) {
          this.syncEngine
            .syncAll({ pushLocal: body.pushLocal !== false, pullCloud: body.pullCloud !== false })
            .then(
              () => this._notifyChange(),
              () => this._notifyChange(),
            );
        }
        sendJson(res, 200, { status: this.statusSnapshot() });
      } catch (err) {
        sendJson(res, err.status || 400, { error: err.message || "Token sign-in failed" });
      }
      return;
    }

    if (req.method === "POST" && pathname === "/__desktop/api/cloud/logout") {
      const cloud = this.configStore.state.cloud;
      if (cloud?.token && cloud?.url) {
        await desktopFetch(`${cloud.url}/api/auth/logout`, {
          method: "POST",
          headers: { authorization: `Bearer ${cloud.token}` },
        }).catch(() => null);
      }
      this.configStore.clearCloudSession();
      this.closeActiveWebSockets();
      await this.syncEngine.inspectPendingLocal({ force: true });
      this._notifyChange();
      sendJson(res, 200, { status: this.statusSnapshot() });
      return;
    }

    if (req.method === "POST" && pathname === "/__desktop/api/mode") {
      const body = await readBodyJson(req);
      this.configStore.setOfflineMode(Boolean(body.offlineMode));
      this.closeActiveWebSockets();
      await this.syncEngine.inspectPendingLocal({ force: true });
      this._notifyChange();
      if (!body.offlineMode && this.configStore.state.cloud && this.configStore.isAutoSync()) {
        this.syncEngine.syncAll({ pushLocal: true, pullCloud: true }).then(
          () => this._notifyChange(),
          () => this._notifyChange(),
        );
      }
      sendJson(res, 200, { status: this.statusSnapshot() });
      return;
    }

    if (req.method === "POST" && pathname === "/__desktop/api/sync-prefs") {
      try {
        const body = await readBodyJson(req);
        const autoSync = Boolean(body.autoSync);
        this.configStore.setAutoSync(autoSync);
        const shouldSync =
          autoSync && body.syncNow !== false && this.configStore.state.cloud && !this.configStore.state.cloud.offlineMode;
        if (shouldSync && body.async === true) {
          this.syncEngine.syncAll({ pushLocal: true, pullCloud: true }).then(
            () => this._notifyChange(),
            () => this._notifyChange(),
          );
          this._notifyChange();
          sendJson(res, 202, { started: true, status: this.statusSnapshot() });
          return;
        }
        let sync = null;
        if (shouldSync) {
          this._notifyChange();
          sync = await this.syncEngine.syncAll({ pushLocal: true, pullCloud: true });
        } else {
          await this.syncEngine.inspectPendingLocal({ force: true });
        }
        this._notifyChange();
        sendJson(res, 200, { status: this.statusSnapshot(), ...(sync ? { sync } : {}) });
      } catch (err) {
        this._notifyChange();
        sendJson(res, err.status || 500, { error: err.message || "Failed to update sync preference", status: this.statusSnapshot() });
      }
      return;
    }

    if (req.method === "POST" && pathname === "/__desktop/api/sync-doc") {
      try {
        const body = await readBodyJson(req);
        const hasLocal = typeof body.localId === "string" && body.localId.length > 0;
        const hasCloud = typeof body.cloudId === "string" && body.cloudId.length > 0;
        if (!hasLocal && !hasCloud) {
          sendJson(res, 400, { error: "localId or cloudId is required" });
          return;
        }
        const runSingle = () =>
          hasLocal ? this.syncEngine.syncSingleLocalDoc(body.localId) : this.syncEngine.syncSingleCloudDoc(body.cloudId);
        if (body.async === true) {
          if (!this.configStore.state.cloud?.token || !this.configStore.state.cloud?.url) {
            sendJson(res, 400, { error: "Not signed in to a Thrivima Cloud account.", status: this.statusSnapshot() });
            return;
          }
          runSingle().then(
            () => this._notifyChange(),
            () => this._notifyChange(),
          );
          this._notifyChange();
          sendJson(res, 202, { started: true, status: this.statusSnapshot() });
          return;
        }
        this._notifyChange();
        const result = await runSingle();
        this._notifyChange();
        sendJson(res, 200, { status: this.statusSnapshot(), result });
      } catch (err) {
        this._notifyChange();
        sendJson(res, err.status || 500, { error: err.message || "Document sync failed", status: this.statusSnapshot() });
      }
      return;
    }

    if (req.method === "POST" && pathname === "/__desktop/api/sync") {
      try {
        const body = await readBodyJson(req);
        const opts = {
          pushLocal: body.pushLocal !== false,
          pullCloud: body.pullCloud !== false,
        };
        if (body.async === true) {
          if (!this.configStore.state.cloud?.token || !this.configStore.state.cloud?.url) {
            sendJson(res, 400, { error: "Not signed in to a Thrivima Cloud account.", status: this.statusSnapshot() });
            return;
          }
          this.syncEngine.syncAll(opts).then(
            () => this._notifyChange(),
            () => this._notifyChange(),
          );
          this._notifyChange();
          sendJson(res, 202, { started: true, status: this.statusSnapshot() });
          return;
        }
        this._notifyChange();
        const summary = await this.syncEngine.syncAll(opts);
        this._notifyChange();
        sendJson(res, 200, { status: this.statusSnapshot(), sync: summary });
      } catch (err) {
        this._notifyChange();
        sendJson(res, err.status || 500, { error: err.message || "Sync failed", status: this.statusSnapshot() });
      }
      return;
    }

    // Update notifications (updates.mjs): the overlay's "Update" pill opens the
    // native update dialog, or puts the offer off.
    if (req.method === "POST" && pathname.startsWith("/__desktop/api/update/") && this.updates) {
      const action = pathname.slice("/__desktop/api/update/".length);
      if (action === "prompt") {
        this.onUpdatePrompt?.();
      } else if (action === "check") {
        await this.updates.check({ manual: true });
      } else if (action === "later") {
        this.updates.later();
      } else if (action === "skip") {
        this.updates.skip();
      } else {
        sendJson(res, 404, { error: "Unknown desktop API route" });
        return;
      }
      sendJson(res, 200, { status: this.statusSnapshot() });
      return;
    }

    sendJson(res, 404, { error: "Unknown desktop API route" });
  }

  async _proxyHttp(req, res) {
    let target = this._targetConfig();
    if (target.mode === "local" && !target.token) {
      await this.localSidecar.ensureLocalSession();
      target = this._targetConfig();
    }

    const upstreamUrl = new URL(req.url || "/", target.origin);
    const isHttps = upstreamUrl.protocol === "https:";
    const doReq = isHttps ? httpsRequest : httpRequest;

    const headers = { ...req.headers };
    delete headers.host;
    delete headers.cookie;
    delete headers.origin;
    delete headers.referer;
    headers.host = upstreamUrl.host;
    headers.origin = `${upstreamUrl.protocol}//${upstreamUrl.host}`;
    if (target.token && !headers.authorization) {
      headers.authorization = `Bearer ${target.token}`;
    }

    await new Promise((resolve, reject) => {
      const upstreamReq = doReq(
        upstreamUrl,
        {
          method: req.method,
          headers,
          agent: agentForUrl(upstreamUrl),
        },
        (upstreamRes) => {
          const outHeaders = { ...upstreamRes.headers };
          // Prevent upstream Secure/SameSite cookies and foreign-origin CORS headers
          // from interfering with same-origin loopback requests inside Electron.
          delete outHeaders["set-cookie"];
          delete outHeaders["access-control-allow-origin"];
          delete outHeaders["access-control-allow-credentials"];
          delete outHeaders["access-control-allow-headers"];
          delete outHeaders["access-control-allow-methods"];
          res.writeHead(upstreamRes.statusCode || 502, outHeaders);
          upstreamRes.pipe(res);
          upstreamRes.on("end", resolve);
          upstreamRes.on("error", reject);
        },
      );

      upstreamReq.on("error", (err) => reject(new Error(describeNetworkError(err, upstreamUrl.origin))));
      req.on("aborted", () => upstreamReq.destroy());
      req.pipe(upstreamReq);
    });
  }

  async _handleUpgrade(req, socket, head) {
    const reqUrl = req.url || "/";
    if (!reqUrl.startsWith("/api/ws/")) {
      socket.destroy();
      return;
    }

    let target = this._targetConfig();
    if (target.mode === "local" && !target.token) {
      await this.localSidecar.ensureLocalSession();
      target = this._targetConfig();
    }

    const targetBase = new URL(target.origin);
    const wsProto = targetBase.protocol === "https:" ? "wss:" : "ws:";
    const upstreamUrl = new URL(reqUrl, `${wsProto}//${targetBase.host}`);
    if (target.token && !upstreamUrl.searchParams.has("token") && !upstreamUrl.searchParams.has("share")) {
      upstreamUrl.searchParams.set("token", target.token);
    }

    this.wss.handleUpgrade(req, socket, head, (clientWs) => {
      const upstreamWs = new WebSocket(upstreamUrl.toString(), {
        agent: agentForUrl(targetBase),
        headers: {
          origin: `${targetBase.protocol}//${targetBase.host}`,
          ...(target.token ? { authorization: `Bearer ${target.token}` } : {}),
        },
        maxPayload: 32 * 1024 * 1024,
      });

      this.activeWsPairs.add(clientWs);
      this.activeWsPairs.add(upstreamWs);

      const pendingToUpstream = [];
      let upstreamOpen = false;

      upstreamWs.on("open", () => {
        upstreamOpen = true;
        for (const item of pendingToUpstream) {
          upstreamWs.send(item.data, { binary: item.isBinary });
        }
        pendingToUpstream.length = 0;
      });

      clientWs.on("message", (data, isBinary) => {
        if (upstreamOpen && upstreamWs.readyState === WebSocket.OPEN) {
          upstreamWs.send(data, { binary: isBinary });
        } else if (pendingToUpstream.length < 256) {
          pendingToUpstream.push({ data, isBinary });
        }
      });

      upstreamWs.on("message", (data, isBinary) => {
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(data, { binary: isBinary });
        }
      });

      const cleanup = () => {
        this.activeWsPairs.delete(clientWs);
        this.activeWsPairs.delete(upstreamWs);
        if (clientWs.readyState === WebSocket.OPEN || clientWs.readyState === WebSocket.CONNECTING) {
          try {
            clientWs.close();
          } catch {
            // ignore
          }
        }
        if (upstreamWs.readyState === WebSocket.OPEN || upstreamWs.readyState === WebSocket.CONNECTING) {
          try {
            upstreamWs.close();
          } catch {
            // ignore
          }
        }
      };

      clientWs.on("close", cleanup);
      clientWs.on("error", cleanup);
      upstreamWs.on("close", cleanup);
      upstreamWs.on("error", cleanup);
    });
  }

  _serveStaticOrSpa(pathname, res) {
    const cleanPath = decodeURIComponent(pathname);
    const rel = normalize(cleanPath).replace(/^(\.\.(\/|\\|$))+/, "");
    const candidate = join(this.webDist, rel);

    if (
      cleanPath !== "/" &&
      candidate.startsWith(this.webDist) &&
      existsSync(candidate) &&
      statSync(candidate).isFile()
    ) {
      const ext = extname(candidate).toLowerCase();
      const mime = MIME_TYPES[ext] || "application/octet-stream";
      const immutable = cleanPath.startsWith("/assets/");
      res.writeHead(200, {
        "content-type": mime,
        "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
      });
      createReadStream(candidate).pipe(res);
      return;
    }

    // SPA index.html with injected Desktop Cloud Sync overlay.
    const indexPath = join(this.webDist, "index.html");
    if (!existsSync(indexPath)) {
      res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      res.end("apps/web/dist/index.html not found. Run `pnpm --filter @graphicad/web build` first.");
      return;
    }
    let html = readFileSync(indexPath, "utf8");
    const injection =
      `<link rel="stylesheet" href="/__desktop/overlay.css" />` +
      `<script type="module" src="/__desktop/overlay.js"></script>`;
    html = html.includes("</body>")
      ? html.replace("</body>", `${injection}</body>`)
      : `${html}${injection}`;
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end(html);
  }
}
