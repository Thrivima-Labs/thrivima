import { dropAsk } from "../../ai/ask";
import { HOME_DRAFT } from "../home/make";
import { makingNow, stopMaking, wantHome } from "./making";

/** Stop on the card of a design on its way: the home again, with the words in its box, as before the tap. */
export function stopMakingByHand(): void {
  const m = makingNow();
  if (!m) return;
  try {
    sessionStorage.setItem(HOME_DRAFT, m.words);
  } catch {
    /* storage off: the words are typed again */
  }
  if (m.docId) dropAsk(m.docId);
  const there = !!m.docId && window.location.hash.startsWith(`#/d/${m.docId}`);
  stopMaking();
  // Back, and not the home once more: the phone's own Back must not lead to a design that is gone.
  if (there) window.history.back();
}

/**
 * Back, from the card. The request goes on without this page (making.ts wantHome). Without internet there is nothing to go
 * on with, and Back would do nothing until it returns: it is the same as Stop then. True: the home is there again.
 */
export function leaveMaking(): boolean {
  const stops = !!makingNow()?.live.offline;
  if (stops) stopMakingByHand();
  else wantHome();
  return stops;
}
