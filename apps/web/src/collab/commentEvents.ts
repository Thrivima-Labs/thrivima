/**
 * Comment events from the document's WebSocket (`{"t": "comment", "event":
 * "created" | "updated" | "deleted", "comment"}`). RemoteSession has a single
 * `onComment` slot; this lets the rail badge and the Comments panel both
 * listen without replacing each other.
 */
import { RemoteSession, type DocSession } from "../doc/session";

export interface CommentEvent {
  t: "comment";
  event: "created" | "updated" | "deleted";
  comment: { id: string; parent_id: string | null; resolved: boolean };
}

const listeners = new WeakMap<RemoteSession, Set<(e: CommentEvent) => void>>();

/** Calls `fn` for every comment event on `session`; returns the unsubscribe function. Local sessions have none. */
export function onCommentEvent(session: DocSession | null | undefined, fn: (e: CommentEvent) => void): () => void {
  if (!(session instanceof RemoteSession)) return () => {};
  let set = listeners.get(session);
  if (!set) {
    const own = new Set<(e: CommentEvent) => void>();
    set = own;
    listeners.set(session, own);
    const before = session.onComment;
    session.onComment = (m) => {
      before?.(m);
      for (const l of [...own]) l(m as CommentEvent);
    };
  }
  set.add(fn);
  const mine = set;
  return () => {
    mine.delete(fn);
  };
}
