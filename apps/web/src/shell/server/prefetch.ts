/**
 * Speculative parallel preloading for server boot (App -> ServerApp -> ServerDocument).
 * Eliminates the 4-stage serial waterfall (health + WASM -> /auth/me -> chunk -> /documents/:id)
 * by overlapping auth, document chunk, and document detail fetches with kernel WASM load.
 */
import { api } from "../../api/http";
import type { DocDetail, Me } from "../../api/types";
import { trackApiRequests } from "./inflight";

let mePromise: Promise<Me | null> | null = null;
const docPromises = new Map<string, Promise<DocDetail>>();

/** Start fetching `/api/auth/me` once so ServerApp consumes it immediately on mount. */
export function prefetchMe(): Promise<Me | null> {
  if (!mePromise) {
    trackApiRequests();
    mePromise = api<Me>("GET", "/auth/me").catch(() => null);
  }
  return mePromise;
}

/** Consume a warm `/api/auth/me` promise if one is warm (returns null once consumed). */
export function takePrefetchedMe(): Promise<Me | null> | null {
  const p = mePromise;
  mePromise = null;
  return p;
}

/** Drop the cached `/api/auth/me` prefetch (called when auth state changes outside ServerApp). */
export function clearPrefetchedMe(): void {
  mePromise = null;
}

/** Start fetching `/api/documents/:id` once (call only when signed in to avoid spurious 401s). */
export function prefetchDocDetail(docId: string): Promise<DocDetail> {
  let p = docPromises.get(docId);
  if (!p) {
    p = api<DocDetail>("GET", `/documents/${docId}`);
    // Clear failed promises so a manual Retry in ServerDocument always re-fetches.
    p.catch(() => {
      if (docPromises.get(docId) === p) docPromises.delete(docId);
    });
    docPromises.set(docId, p);
  }
  return p;
}

/** Consume a warm `/api/documents/:id` fetch if present. */
export function takePrefetchedDocDetail(docId: string): Promise<DocDetail> | null {
  const p = docPromises.get(docId) ?? null;
  if (p) docPromises.delete(docId);
  return p;
}

/** Drop all cached prefetches (called on sign-out). */
export function clearPrefetch(): void {
  mePromise = null;
  docPromises.clear();
}
