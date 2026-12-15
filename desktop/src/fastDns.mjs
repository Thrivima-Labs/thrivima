/**
 * Fast, resilient DNS lookup, keep-alive Agents, and HTTP fetch helper for Thrivima Desktop.
 *
 * Why this exists:
 *  1. Node's built-in `fetch` (undici) enforces a strict 10s connect timeout
 *     that includes DNS lookup, and throws a bare `TypeError("fetch failed")`
 *     hiding `err.cause` (`UND_ERR_CONNECT_TIMEOUT`, `EAI_AGAIN`, etc.).
 *  2. On Linux machines with `systemd-resolved` / Tailscale / split-DNS, an
 *     uncached lookup can wait 15–20s on a slow primary upstream before
 *     falling back — causing undici's 10s timer to abort with "fetch failed".
 *
 * Solution (pure Node built-ins, zero extra dependencies):
 *  - Caches resolved IPs in memory (5 min TTL).
 *  - For public hostnames, gives OS `dns.lookup` a 2.5s head start and then
 *    races direct DNS resolvers (`1.1.1.1`, `8.8.8.8`) so lookups complete in
 *    <2.6s instead of timing out at 10s or stalling 19s.
 *  - Exports keep-alive `httpAgent` & `httpsAgent` shared across REST sync,
 *    the `/api/*` HTTP reverse proxy, and `/api/ws/*` WebSockets.
 *  - Formats network errors into clear, actionable sentences.
 */
import dns from "node:dns";
import { Resolver } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { createGunzip, createInflate, createBrotliDecompress } from "node:zlib";

const CACHE_TTL_MS = 5 * 60 * 1000;
const OS_LOOKUP_HEADSTART_MS = 2000;
const dnsCache = new Map(); // hostname -> { address, family, expiresAt }

const fallbackResolver = new Resolver({ timeout: 3000, tries: 2 });
try {
  fallbackResolver.setServers(["1.1.1.1", "8.8.8.8", "1.0.0.1"]);
} catch {
  // Ignore if environment forbids custom DNS servers.
}

function isLocalHostname(hostname) {
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".ts.net") ||
    hostname.endsWith(".internal") ||
    /^\d+\.\d+\.\d+\.\d+$/.test(hostname)
  );
}

function osLookupPromise(hostname) {
  return new Promise((resolve, reject) => {
    dns.lookup(hostname, { family: 4, all: false }, (err, address, family) => {
      if (err || !address) {
        dns.lookup(hostname, { all: false }, (err2, addr2, fam2) => {
          if (err2 || !addr2) reject(err || err2 || new Error(`Could not resolve ${hostname}`));
          else resolve({ address: addr2, family: fam2 || 4 });
        });
      } else {
        resolve({ address, family: family || 4 });
      }
    });
  });
}

async function resolveHost(hostname) {
  if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) {
    return { address: hostname, family: 4 };
  }
  if (hostname === "::1") {
    return { address: "::1", family: 6 };
  }

  const now = Date.now();
  const cached = dnsCache.get(hostname);
  if (cached && cached.expiresAt > now) {
    return { address: cached.address, family: cached.family };
  }

  let result;
  if (isLocalHostname(hostname)) {
    result = await osLookupPromise(hostname);
  } else {
    const osPromise = osLookupPromise(hostname);
    let fallbackStarted = false;
    const fallbackPromise = new Promise((resolve, reject) => {
      const startFallback = () => {
        if (fallbackStarted) return;
        fallbackStarted = true;
        fallbackResolver.resolve4(hostname).then(
          (ips) => {
            if (ips?.length) resolve({ address: ips[0], family: 4 });
            else reject(new Error(`No IPv4 record for ${hostname}`));
          },
          (e) => reject(e),
        );
      };
      const timer = setTimeout(startFallback, OS_LOOKUP_HEADSTART_MS);
      osPromise.then(
        () => clearTimeout(timer),
        () => {
          clearTimeout(timer);
          startFallback();
        },
      );
    });

    try {
      result = await Promise.any([osPromise, fallbackPromise]);
    } catch (aggErr) {
      throw aggErr?.errors?.[0] || aggErr;
    }
  }

  dnsCache.set(hostname, {
    address: result.address,
    family: result.family,
    expiresAt: Date.now() + CACHE_TTL_MS,
  });
  return result;
}

/** Node `net.connect` / `http.Agent` compatible `lookup` function. */
export function fastLookup(hostname, options, callback) {
  const cb = typeof options === "function" ? options : callback;
  const opts = typeof options === "object" && options !== null ? options : {};
  const wantAll = Boolean(opts.all);

  resolveHost(hostname).then(
    ({ address, family }) => {
      if (wantAll) {
        cb(null, [{ address, family }]);
      } else {
        cb(null, address, family);
      }
    },
    (err) => cb(err),
  );
}

export const httpAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 15_000,
  maxSockets: 32,
  maxFreeSockets: 8,
  lookup: fastLookup,
});

export const httpsAgent = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 15_000,
  maxSockets: 32,
  maxFreeSockets: 8,
  lookup: fastLookup,
});

export function agentForUrl(urlObj) {
  return urlObj.protocol === "https:" ? httpsAgent : httpAgent;
}

export function describeNetworkError(err, targetOrigin) {
  const cause = err?.cause;
  const code = cause?.code || err?.code || "";
  const detail = cause?.message || err?.message || String(err);

  if (code === "UND_ERR_CONNECT_TIMEOUT" || code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT") {
    if (err?.timeoutMs && err.timeoutMs >= 60_000) {
      const secs = Math.round(err.timeoutMs / 1000);
      return `Transfer with ${targetOrigin} timed out after ${secs}s without data. Check your internet connection and retry.`;
    }
    return `Connection to ${targetOrigin} timed out. Check your internet connection or Cloud server URL.`;
  }
  if (code === "ECONNRESET" || code === "EPIPE") {
    return `Connection to ${targetOrigin} was interrupted (${code}). Retry the sync.`;
  }
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
    return `Could not resolve ${targetOrigin} (DNS lookup failed). Check your internet connection or Cloud server URL.`;
  }
  if (code === "ECONNREFUSED") {
    return `Connection refused by ${targetOrigin}. Verify the server is running and the URL is right.`;
  }
  if (/certificate|ssl|tls/i.test(detail)) {
    return `TLS/SSL error connecting to ${targetOrigin}: ${detail}`;
  }
  if (detail === "fetch failed") {
    return `Could not reach ${targetOrigin}. Check your internet connection or Cloud server URL.`;
  }
  return detail;
}

const UPLOAD_CHUNK_BYTES = 256 * 1024;

function runDesktopFetchOnce(urlObj, init, maxRedirects, useFreshSocket = false) {
  const isHttps = urlObj.protocol === "https:";
  const doReq = isHttps ? https.request : http.request;
  const method = (init.method || "GET").toUpperCase();
  const timeoutMs = Number.isFinite(init.timeoutMs) && init.timeoutMs > 0 ? init.timeoutMs : 45_000;

  const headers = {};
  if (init.headers) {
    for (const [k, v] of Object.entries(init.headers)) {
      if (v != null) headers[k.toLowerCase()] = String(v);
    }
  }
  headers["accept-encoding"] ??= "gzip, br, deflate";

  let bodyBuf = null;
  if (init.body != null) {
    if (typeof init.body === "string") {
      bodyBuf = Buffer.from(init.body, "utf8");
    } else if (Buffer.isBuffer(init.body)) {
      bodyBuf = init.body;
    } else if (init.body instanceof Uint8Array) {
      bodyBuf = Buffer.from(init.body.buffer, init.body.byteOffset, init.body.byteLength);
    } else {
      bodyBuf = Buffer.from(String(init.body), "utf8");
    }
    headers["content-length"] ??= String(bodyBuf.byteLength);
  }

  return new Promise((resolve, reject) => {
    const req = doReq(
      urlObj,
      {
        method,
        headers,
        agent: useFreshSocket ? false : isHttps ? httpsAgent : httpAgent,
        ...(useFreshSocket ? { lookup: fastLookup } : {}),
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode || 500;
        const loc = res.headers.location;
        if ([301, 302, 303, 307, 308].includes(status) && loc && maxRedirects > 0) {
          res.resume();
          const nextUrl = new URL(loc, urlObj).toString();
          const nextMethod = status === 303 ? "GET" : method;
          const nextBody = status === 303 ? undefined : init.body;
          desktopFetch(nextUrl, { ...init, method: nextMethod, body: nextBody }, maxRedirects - 1).then(resolve, reject);
          return;
        }

        const totalBytes = Number(res.headers["content-length"] || 0) || 0;
        let wireBytes = 0;

        const enc = (res.headers["content-encoding"] || "").toLowerCase();
        let stream = res;
        if (enc === "gzip") stream = res.pipe(createGunzip());
        else if (enc === "br") stream = res.pipe(createBrotliDecompress());
        else if (enc === "deflate") stream = res.pipe(createInflate());

        if (init.onDownloadProgress) {
          res.on("data", (chunk) => {
            wireBytes += chunk.length;
            init.onDownloadProgress(wireBytes, totalBytes);
          });
        }

        const chunks = [];
        stream.on("data", (c) => chunks.push(c));
        stream.on("error", (err) => {
          const wrapped = new Error(describeNetworkError(err, urlObj.origin));
          wrapped.cause = err;
          wrapped.code = err?.code;
          reject(wrapped);
        });
        stream.on("end", () => {
          const buffer = Buffer.concat(chunks);
          resolve({
            ok: status >= 200 && status < 300,
            status,
            statusText: res.statusMessage || "",
            headers: {
              get: (name) => {
                const v = res.headers[name.toLowerCase()];
                return Array.isArray(v) ? v.join(", ") : (v ?? null);
              },
            },
            text: async () => buffer.toString("utf8"),
            json: async () => JSON.parse(buffer.toString("utf8")),
            arrayBuffer: async () => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
          });
        });
      },
    );

    req.on("timeout", () => {
      const err = new Error(`Connection to ${urlObj.origin} timed out`);
      err.code = "ETIMEDOUT";
      err.timeoutMs = timeoutMs;
      req.destroy(err);
    });

    req.on("error", (err) => {
      const wrapped = new Error(describeNetworkError(err, urlObj.origin));
      wrapped.cause = err;
      wrapped.code = err?.code;
      wrapped.reusedSocket = Boolean(req.reusedSocket);
      reject(wrapped);
    });

    if (bodyBuf && bodyBuf.byteLength > 0) {
      if (init.onUploadProgress && bodyBuf.byteLength > UPLOAD_CHUNK_BYTES) {
        let offset = 0;
        const total = bodyBuf.byteLength;
        const pump = () => {
          while (offset < total) {
            if (req.destroyed) return;
            const end = Math.min(offset + UPLOAD_CHUNK_BYTES, total);
            const slice = bodyBuf.subarray(offset, end);
            offset = end;
            init.onUploadProgress(offset, total);
            const ok = req.write(slice);
            if (!ok) {
              req.once("drain", pump);
              return;
            }
          }
          if (!req.destroyed) req.end();
        };
        pump();
      } else {
        if (init.onUploadProgress) init.onUploadProgress(bodyBuf.byteLength, bodyBuf.byteLength);
        req.write(bodyBuf);
        req.end();
      }
    } else {
      req.end();
    }
  });
}

/**
 * Fetch-compatible HTTP/HTTPS helper backed by `httpAgent` / `httpsAgent`
 * (`fastLookup`, configurable idle timeout, live upload/download progress,
 * automatic retry on stale keep-alive sockets for idempotent GETs, redirect
 * following, gzip/br decompression, and clear human-readable errors).
 */
export async function desktopFetch(rawUrl, init = {}, maxRedirects = 4) {
  const urlObj = new URL(String(rawUrl));
  const method = (init.method || "GET").toUpperCase();
  try {
    return await runDesktopFetchOnce(urlObj, init, maxRedirects, false);
  } catch (err) {
    const code = err?.code || err?.cause?.code || "";
    const retriable = code === "ECONNRESET" || code === "EPIPE" || code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT";
    const safePostRetry = Boolean(err?.reusedSocket) && (code === "ECONNRESET" || code === "EPIPE");
    if ((method === "GET" && retriable) || safePostRetry) {
      // Retry once over a brand-new socket in case the pooled keep-alive connection went stale.
      dnsCache.delete(urlObj.hostname);
      return await runDesktopFetchOnce(urlObj, init, maxRedirects, true);
    }
    throw err;
  }
}
