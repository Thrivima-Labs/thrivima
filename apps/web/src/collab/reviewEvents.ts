/**
 * Design review events from the document's WebSocket (`{"t": "review",
 * "event": "created" | "updated" | "verdict" | "status", "review",
 * "verdict"?}`), pushed by gc-server whenever a review of the document
 * changes, including a verdict given without a comment. Like
 * commentEvents.ts, several listeners share RemoteSession's single slot.
 */
import { RemoteSession, type DocSession } from "../doc/session";

export interface ReviewEvent {
  t: "review";
  event: "created" | "updated" | "verdict" | "status";
  review: { id: string; status: string };
  verdict?: { id: string; user: { id: string; name: string }; verdict: "approved" | "changes_requested"; comment_id: string | null; created_at: number };
}

const listeners = new WeakMap<RemoteSession, Set<(e: ReviewEvent) => void>>();

/** Calls `fn` for every review event on `session`; returns the unsubscribe function. Local sessions have none. */
export function onReviewEvent(session: DocSession | null | undefined, fn: (e: ReviewEvent) => void): () => void {
  if (!(session instanceof RemoteSession)) return () => {};
  let set = listeners.get(session);
  if (!set) {
    const own = new Set<(e: ReviewEvent) => void>();
    set = own;
    listeners.set(session, own);
    const before = session.onReview;
    session.onReview = (m) => {
      before?.(m);
      for (const l of [...own]) l(m as ReviewEvent);
    };
  }
  set.add(fn);
  const mine = set;
  return () => {
    mine.delete(fn);
  };
}
