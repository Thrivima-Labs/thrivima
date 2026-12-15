/**
 * Deep links into a document's collaboration panels (plan 4.10 task 7): a
 * notification opens the review, comment thread or release it announces.
 *
 * The router (S4) only knows documents, so the link waits here until the
 * document page that shows it has mounted its panels, or is consumed at once
 * when that page is already open. Module state, so it survives the route
 * change between the dashboard and the document.
 */

export type CollabPanelId = "versions" | "reviews" | "releases" | "comments";

export interface DeepLink {
  docId: string;
  panel?: CollabPanelId;
  reviewId?: string;
  commentId?: string;
  releaseId?: string;
}

let pending: DeepLink | null = null;
const listeners = new Set<() => void>();

/** Asks the document page for `link.docId` to open the panel and item. */
export function requestDeepLink(link: DeepLink): void {
  pending = link;
  for (const l of [...listeners]) l();
}

/** The pending link for `docId`, once: a second call returns null. */
export function takeDeepLink(docId: string): DeepLink | null {
  if (!pending || pending.docId !== docId) return null;
  const link = pending;
  pending = null;
  return link;
}

/** Called whenever a link is requested; returns the unsubscribe function. */
export function onDeepLink(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** The document the address bar shows (`#/d/<id>/…`), or null. */
export function currentDocId(hash: string = typeof location === "undefined" ? "" : location.hash): string | null {
  const m = /^#\/d\/([^/?#]+)/.exec(hash);
  return m ? decodeURIComponent(m[1]) : null;
}
