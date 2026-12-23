/**
 * Sessions of designs whose page was left while a request still works on them, on a phone's simple view.
 *
 * A request writes its result through the session its page had open. The page closes that session when it is left, so
 * the request had to stop with it, and going Back to one's designs for a moment cost the work. Here the page hands its
 * session over instead (`leaveSession`): it stays until the request has ended and its edit is saved, and a page that
 * opens the design again meanwhile takes the same one (`heldSession`, `takeSession`). Two sessions of one design would
 * be worse than none: a guest's are saved whole in this browser, so the older copy would write over the newer.
 *
 * Elsewhere (desktop, tablet, the expert view) leaving ends the request as before, and nothing is ever held.
 */
import { noteOwner } from "../ai/agent/requestOwner";
import { hasRunOf, stopAllRuns, stopRunsOf, subscribeRuns } from "../ai/agent/runs";
import type { DocSession } from "../doc/session";
import { isSimpleView } from "../ui/layout/simpleView";
import { isLocalDocPath, noteGuestLeft } from "./guest";

/** The longest a session is held: a request still running then is stopped, and its coins come back. */
export const HOLD_MS = 15 * 60_000;

interface Held {
  docId: string;
  session: DocSession;
  /** Lets go of it, closed or not. */
  drop(close: boolean): void;
}

const held = new Map<string, Held>();
const keyOf = (docId: string, branch: string | null) => `${docId}@${branch ?? ""}`;

/** Its page is done with `session`: closed now, or once the request that needs it has ended. `changed`: told of each edit made meanwhile. */
export function leaveSession(session: DocSession, docId: string, branch: string | null, changed?: () => void): void {
  if (!isSimpleView() || !hasRunOf(docId, branch)) return session.close();
  const key = keyOf(docId, branch);
  held.get(key)?.drop(held.get(key)?.session !== session);
  const look = () => {
    // The edit goes to the server after the request has ended; closing before it is there would lose it.
    if (!hasRunOf(docId, branch) && !session.saving()) held.get(key)?.drop(true);
  };
  const stops = [subscribeRuns(look), session.subscribe(() => (changed?.(), look()))];
  const timer = setTimeout(() => {
    stopRunsOf(docId, branch);
    held.get(key)?.drop(true);
  }, HOLD_MS);
  held.set(key, {
    docId,
    session,
    drop(close) {
      clearTimeout(timer);
      for (const stop of stops) stop();
      held.delete(key);
      if (close) session.close();
    },
  });
}

/** The session a request holds for this design, still held; null for none. */
export const heldSession = (docId: string, branch: string | null): DocSession | null => held.get(keyOf(docId, branch))?.session ?? null;

/** The same, handed over to a page that opens the design again and closes it itself. */
export function takeSession(docId: string, branch: string | null): DocSession | null {
  const h = held.get(keyOf(docId, branch));
  h?.drop(false);
  return h?.session ?? null;
}

/** Signed out: nothing of that person's stays open. `of`: only the designs it is true for. */
export function dropSessions(of: (docId: string) => boolean = () => true): void {
  for (const h of [...held.values()]) if (of(h.docId)) h.drop(true);
}

/**
 * A guest session has ended, by a sign-in here or in another tab. What still works on a guest's design would go on
 * with the account's coins, and finish in a copy nobody opens any more. The design goes along with what was asked in
 * it, and is the first thing they see in their account: from the home, nothing else would tell them it stopped.
 */
export function endGuestWork(): void {
  noteOwner(null);
  const guests = (docId: string | undefined) => isLocalDocPath(["d", docId ?? ""]);
  const last = stopAllRuns(guests).at(-1);
  if (last) noteGuestLeft(last);
  dropSessions(guests);
}
