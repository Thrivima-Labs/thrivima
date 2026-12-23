/**
 * What a phone's simple view says when a request ends while its design is not in front: people go back to their
 * designs to look, and it goes on without its page (runs.ts, documentLeft). In two short lines, what its own card
 * would say there (simpleTalk.ts), so that nobody is told a design is ready when nothing was made.
 */
import { phrase, sentences } from "../../i18n";
import { isGuest, isLocalDocPath, watchGuest } from "../../shell/guest";
import { dismissToast, toast, type ToastTone } from "../../ui";
import { type ChatEntry, loadConversation } from "./conversation";
import { isShowing } from "./runs";
import { asksSomething, coinWords, troubleOf } from "./simpleTalk";

/** What a request that somebody signing in or out has ended says in the full view's chat. */
export const LEFT = "You signed in or out before this was finished. Nothing was changed.";

interface News {
  tone: ToastTone;
  title: string;
  description: string;
  /** The word on the button that opens the design. */
  open?: string;
}

const AGAIN = "Try again";

/** Null: nothing to tell. Whoever stopped it by hand knows. `wish`: a thing was asked for in an empty design, so words alone are not what they wanted. */
export function awayNews(e: ChatEntry, wish = false): News | null {
  const unfinished = "Your design didn't finish";
  // The words are in its box, and its button says what sending them again costs.
  const nothing: News = { tone: "warning", title: "That didn't work", description: coinWords(e) ?? "Open it to try again.", open: AGAIN };
  if (e.lost) return { tone: "warning", title: unfinished, description: sentences(coinWords(e), phrase("Your words are kept.")), open: "Open" };
  if (e.limit) return { tone: "warning", title: unfinished, description: sentences(coinWords(e), phrase("Open it to see why.")), open: "Open" };
  if (e.continuePrompt) return { tone: "warning", title: unfinished, description: "Open it to carry on.", open: "Open" };
  const trouble = troubleOf(e);
  if (trouble?.calm) return null;
  if (trouble) return nothing;
  if (e.changes) return { tone: "success", title: "Your design is ready", description: "Open it to see it." };
  if (e.confirm || asksSomething(e)) return { tone: "neutral", title: "There's a question for you", description: "Open it to answer.", open: "Open" };
  return wish ? nothing : { tone: "success", title: "Your answer is ready", description: "Open it to read it.", open: "Open" };
}

/** Someone who goes to sign in is back from there by then, or stays signed in. */
const BACK_MS = 10 * 60_000;

/**
 * Signing in has ended a guest's request. In their account its design opens with its own card (guestCarry.ts); one who
 * comes back as a guest hears of it at home, where they can open it. The sign-in page has no use for it.
 */
function backAsGuest(): Promise<boolean> {
  if (isGuest()) return Promise.resolve(true);
  return new Promise((f) => {
    const end = (back: boolean) => (stop(), clearTimeout(timer), f(back));
    const stop = watchGuest(() => isGuest() && end(true));
    const timer = setTimeout(() => end(false), BACK_MS);
  });
}

/** Nobody waits longer than this to hear what became of it; its coins are then said in its design. */
const COINS_MS = 6000;

/** The notice has gone by itself by then, also where a finger held it for a while. */
const GONE_MS = 60_000;

/**
 * Tells of entry `id`, the end of the request in chat `chat`, unless that is on screen. `coins`: ends once the server
 * has said what became of them, because a promise about coins is only made when it is kept. `giveBack`: puts the words
 * back in its box, where there is something to try again.
 */
export async function tellAway(o: { run: string; chat: string; id: string; docId?: string; branch?: string | null; coins: Promise<unknown>; wish: boolean; giveBack(): void }): Promise<void> {
  if (isShowing(o.run)) return;
  const look = () => {
    // Gone with its design, if that was deleted meanwhile.
    const e = loadConversation(o.chat).find((x) => x.id === o.id);
    return e ? awayNews(e, o.wish) : null;
  };
  if (look()?.open === AGAIN) o.giveBack();
  await Promise.race([o.coins.catch(() => undefined), new Promise((f) => setTimeout(f, COINS_MS))]);
  const { docId } = o;
  const local = !!docId && isLocalDocPath(["d", docId]);
  // An account's design is behind the sign-in now: its card says it when they are back.
  if (loadConversation(o.chat).find((x) => x.id === o.id)?.lost && !(local && (await backAsGuest()))) return;
  const news = look();
  // On screen by now, or about to be: its card says it.
  if (!news || isShowing(o.run) || (docId && location.hash.includes(docId))) return;
  const { open, ...said } = news;
  const path = docId && (local ? docId : `${docId}/${encodeURIComponent(o.branch ?? "main")}`);
  const shown = toast({ ...said, ...(open && path ? { action: { label: open, run: () => void (location.hash = `#/d/${path}`) } } : {}) });
  if (!docId) return;
  // Opened from its picture instead: there its card says it, and this would lie over the words in the box.
  const opened = () => {
    if (!location.hash.includes(docId)) return;
    dismissToast(shown);
    globalThis.removeEventListener?.("hashchange", opened);
  };
  globalThis.addEventListener?.("hashchange", opened);
  setTimeout(() => globalThis.removeEventListener?.("hashchange", opened), GONE_MS);
}
