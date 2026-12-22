/**
 * Document connections that outlive their page. An Assistant request takes
 * minutes; leaving the document (or switching its branch) used to close the
 * connection under it, so everything it had built was lost. While a request
 * is running its connection is held here instead, the request carries on and
 * saves as usual, and opening the document again takes the same connection
 * back: one collaborator in the presence list, one copy of the document.
 */
import type { RemoteSession } from "../../doc/session";
import { whenRunsEnd } from "../../ai/agent/runs";

type Held = Pick<RemoteSession, "closeWhenSaved" | "terminalError" | "onBranch" | "onError" | "onComment" | "onReview">;

const held = new Map<string, { session: Held; token: object }>();
const keyOf = (docId: string, branch: string) => `${docId}@${branch}`;

/** The page is done with `session`: close it, now or once the requests working in it have ended. */
export function releaseSession(docId: string, branch: string, session: Held): void {
  const ended = session.terminalError() == null ? whenRunsEnd(docId, branch) : null;
  if (!ended) {
    session.closeWhenSaved();
    return;
  }
  // The page's handlers act on the page (a renamed branch navigates to it): none may fire from the background.
  session.onBranch = session.onError = session.onComment = session.onReview = undefined;
  const key = keyOf(docId, branch);
  const token = {};
  held.set(key, { session, token });
  void ended.then(() => {
    // Taken back meanwhile: the page closes it when it is left again.
    if (held.get(key)?.token !== token) return;
    held.delete(key);
    session.closeWhenSaved();
  });
}

/** The connection a request kept open for this document and branch, now the caller's to release; null when there is none. */
export function takeHeldSession(docId: string, branch: string): RemoteSession | null {
  const key = keyOf(docId, branch);
  const h = held.get(key);
  if (!h) return null;
  held.delete(key);
  if (h.session.terminalError() != null) {
    h.session.closeWhenSaved();
    return null;
  }
  return h.session as RemoteSession;
}
