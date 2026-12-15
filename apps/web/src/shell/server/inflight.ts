/**
 * The API requests still running, so signing out can stop them first. One
 * that came back after the session ended would answer 401, which the browser
 * logs as an error, and nobody wants its result any more.
 *
 * The API client (api/http.ts) takes no AbortSignal yet, so this wraps
 * fetch for same-origin `/api/` requests that bring no signal of their own;
 * everything else passes through untouched.
 */
const running = new Set<AbortController>();
let installed = false;

function apiUrl(input: RequestInfo | URL): boolean {
  if (typeof input !== "string" && !(input instanceof URL)) return false;
  try {
    const u = new URL(String(input), window.location.href);
    return u.origin === window.location.origin && u.pathname.startsWith("/api/");
  } catch {
    return false;
  }
}

export function trackApiRequests(): void {
  if (installed || typeof window === "undefined" || typeof window.fetch !== "function") return;
  installed = true;
  const fetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.signal || !apiUrl(input)) return fetch(input, init);
    const controller = new AbortController();
    running.add(controller);
    return fetch(input, { ...init, signal: controller.signal }).finally(() => running.delete(controller));
  };
}

/** Aborts every tracked request; their callers see an AbortError. */
export function abortApiRequests(): void {
  for (const c of running) c.abort();
  running.clear();
}
