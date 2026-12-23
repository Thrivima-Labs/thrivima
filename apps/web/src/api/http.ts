/** REST client for gc-server (`/api`, cookie auth). */

export class ApiError extends Error {
  constructor(public status: number, message: string, public body?: unknown) {
    super(message);
  }
}

/** Dispatched on window when the server answers 402 `payment_required`. */
export const PLAN_REQUIRED_EVENT = "gc:plan-required";

export interface ApiOptions {
  /** Cancels the request (a superseded preview, signing out); the promise rejects with an AbortError. */
  signal?: AbortSignal;
  headers?: Record<string, string>;
}

/**
 * What the page asked before its code was here (index.html): who this is. It answers the first call about the account,
 * whichever that is, and is gone with it: after a sign-in it would be wrong.
 */
export function askedAhead(method: string, path: string): Promise<Response> | undefined {
  if (!path.startsWith("/auth/")) return undefined;
  const w = globalThis as { __gcMe?: Promise<Response> };
  const sent = w.__gcMe;
  delete w.__gcMe;
  return method === "GET" && path === "/auth/me" ? sent : undefined;
}

export async function api<T>(method: string, path: string, body?: unknown, opts: ApiOptions = {}): Promise<T> {
  const headers = { ...(body !== undefined ? { "content-type": "application/json" } : null), ...opts.headers };
  const r = await (askedAhead(method, path) ??
    fetch(`/api${path}`, {
      method,
      credentials: "include",
      headers: Object.keys(headers).length ? headers : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: opts.signal,
    }));
  if (r.status === 204) return undefined as T;
  const text = await r.text();
  let json: unknown = undefined;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    /* non-JSON */
  }
  if (!r.ok) {
    const msg = (json as { error?: { message?: string }; message?: string })?.error?.message ?? (json as { message?: string })?.message ?? r.statusText;
    // The free trial is over (gc-server api/billing.rs): billing/PlanRequired offers the plans,
    // whichever screen tried to create the document.
    // An AI allowance or voice-minutes refusal (details.kind or details.reason === "voice_minutes")
    // is answered where the AI/voice runs, not with the document plans dialog.
    const details = (json as { error?: { details?: { kind?: unknown; reason?: unknown } } })?.error?.details;
    const aiLimit = !!(details?.kind || details?.reason === "voice_minutes");
    if (r.status === 402 && !aiLimit && typeof window !== "undefined") window.dispatchEvent(new CustomEvent(PLAN_REQUIRED_EVENT, { detail: json }));
    throw new ApiError(r.status, msg, json);
  }
  return json as T;
}

let geometryWorkers: number | null = null;
/** How many regenerations the server runs at once (`geometry_workers` in /api/health), once detectServer has asked. */
export const serverGeometryWorkers = () => geometryWorkers;

/** Is a GraphiCAD server answering on this origin? */
export async function detectServer(): Promise<boolean> {
  return (await probeServer()) === "up";
}

const SERVER_SEEN_KEY = "graphicad.serverSeen";

let said: Record<string, unknown> | null = null;
/** What this server is and offers (/api/health), asked for once per page load; null when it did not say. */
export async function serverHealth(): Promise<Record<string, unknown> | null> {
  if (said) return said;
  const r = await fetch("/api/health", { credentials: "omit" });
  return (said = r.ok ? ((await r.json()) as Record<string, unknown> | null) : null);
}

/**
 * Whether this origin has a server: "up", "none" (a static or local-only
 * deployment answers /api/health with a page or a 404), or "unreachable"
 * (the request failed, or a proxy in front of the server answered 5xx: the
 * server is restarting or down, not absent).
 */
export async function probeServer(): Promise<"up" | "none" | "unreachable"> {
  let r: Response;
  try {
    // The first one was sent by the page itself (index.html).
    const w = globalThis as { __gcHealth?: Promise<Response> };
    const sent = w.__gcHealth;
    delete w.__gcHealth;
    r = await (sent ?? fetch("/api/health", { credentials: "include" }));
  } catch {
    return "unreachable";
  }
  if (r.status >= 500) return "unreachable";
  if (!r.ok) return "none";
  try {
    // A static host answers with its page: no server here.
    const j = (await r.json()) as { status?: string; geometry_workers?: unknown } | null;
    if (typeof j?.geometry_workers === "number" && j.geometry_workers >= 1) geometryWorkers = j.geometry_workers;
    if (j?.status !== "ok") return "none";
    said = j as Record<string, unknown>;
    try {
      localStorage.setItem(SERVER_SEEN_KEY, "1");
    } catch {
      // Blocked storage: a later outage falls back to local mode, as before.
    }
    return "up";
  } catch {
    return "none";
  }
}

/** Local mode chosen while the server was down: later outages here fall back to it again. */
export function forgetServer(): void {
  try {
    localStorage.removeItem(SERVER_SEEN_KEY);
  } catch {
    // Nothing remembered when storage is blocked.
  }
}

/** Whether a server has answered on this origin before (in this browser). */
export function serverSeenBefore(): boolean {
  try {
    return localStorage.getItem(SERVER_SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

// Geometry arrives as base64 little-endian typed arrays.
export function b64ToBuffer(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}
export const f32 = (b64: string) => new Float32Array(b64ToBuffer(b64));
export const u32 = (b64: string) => new Uint32Array(b64ToBuffer(b64));

export const wsUrl = (docId: string, branch: string) => {
  const qs = typeof DecompressionStream !== "undefined" ? "?compress=1" : "";
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/ws/documents/${docId}/branches/${encodeURIComponent(branch)}${qs}`;
};
