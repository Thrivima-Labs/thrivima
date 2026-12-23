/**
 * Requests in progress, written down in this browser from the send to the end.
 *
 * A phone drops pages it needs the memory of, people reload, and children close tabs; the request dies with its page
 * and nobody is there to give its coins back. Each request leaves a small record: when a page finds one whose page is
 * gone, it asks for the coins, puts the words back in that design's box and says so in its chat, with Try again.
 * A request that ended with nothing made keeps its record until the server has answered about its coins, so an answer
 * lost to a bad connection is asked for again.
 *
 * The rule: a request that made and changed nothing gives its coins back, whatever ended it (Stop, a double tap, a
 * failure, a lost connection, a closed page). It is never said before the server has said it.
 *
 * Whose it was is written down with it (requestOwner.ts): one of somebody else's waits here until they are back, as
 * long as its coins can still be had.
 *
 * Two tabs: the page of a running request holds a Web Lock named after its record, so another one that reads the
 * record knows it is alive. Without Web Locks (a page not on https) a record that is touched every few seconds says so.
 */
import { platformState, coinsUsed, refreshPlatform, refundCoins, refundOnClose, UNFINISHED } from "../platform";
import { chatKeyOf, openChat } from "./chats";
import { entryId, loadConversation, rereadConversation, updateConversation, type ChatEntry } from "./conversation";
import { editChatDraft, phoneDrafts, restoreIfEmpty, seenIn, storedDraft, storeDraft } from "./phoneStatus";
import { ownerNow } from "./requestOwner";
import { noteEnding } from "./runs";
import { isCarryOn } from "./simpleTalk";

/** What a request needs for being settled by another page. */
export interface Unfinished {
  id: string;
  /** The page that runs it, and its tab: a reloaded page is a new page in the same tab. */
  page: string;
  tab: string;
  at: number;
  /** When its page last said it is there. */
  beat: number;
  /** The conversation it answers in (conversation.ts), and the person's message there. */
  chat: string;
  user: string;
  docId?: string;
  /** Who sent it: an account's id, or "guest"; absent where nobody signs in. */
  owner?: string;
  /** Empty once they have signed out. */
  words: string;
  /** Sent from the simple view: its words go back in the box. */
  simple: boolean;
  /** On Thrivima's own keys: it costs coins. */
  pays: boolean;
  /** The id it goes by on the server, once its first step is sent. */
  request: string | null;
  /** It has ended, and this entry of the chat says how: only its coins are still open. */
  told?: string;
}

export interface UnfinishedRecord {
  /** The first step is on its way under this id. */
  sent(request: string): void;
  /** It ended, and nothing is owed. */
  done(): void;
  /** It ended with nothing made: its coins back, said in entry `id` once the server has said so. */
  giveBack(entry: string): Promise<void>;
}

const newId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
const PAGE = newId();
const BEAT_MS = 4000;
/** How long after its last sign of life a request's page counts as gone: at once is wrong, its lock may be on the way. */
const GONE_MS = { locks: 3000, sameTab: 12_000, otherTab: 90_000 };

const TAB_KEY = "graphicad.tab";
function tabId(): string {
  try {
    const known = sessionStorage.getItem(TAB_KEY);
    if (known) return known;
    sessionStorage.setItem(TAB_KEY, PAGE);
  } catch {
    /* private mode: every page is a tab of its own */
  }
  return PAGE;
}

const locks = (): LockManager | null => globalThis.navigator?.locks ?? null;
const LOCK = "graphicad.request.";
const lockName = (id: string) => LOCK + id;

/** The server gives coins back for 30 minutes from the first step; this counts from a little before that. */
const COINS_MS = 35 * 60_000;
const theirs = (r: Unfinished) => !r.owner || r.owner === ownerNow();

function write(r: Unfinished): void {
  try {
    // Its person has signed out meanwhile (shell/signedOut.ts): their words stay gone.
    if (read(r.id)?.words === "") r.words = "";
    localStorage.setItem(UNFINISHED + r.id, JSON.stringify(r));
  } catch {
    /* storage full or off: this page still settles its own */
  }
}
function read(id: string): Unfinished | null {
  try {
    const r = JSON.parse(localStorage.getItem(UNFINISHED + id) ?? "null") as Unfinished | null;
    return r && typeof r === "object" && r.id === id && typeof r.chat === "string" ? r : null;
  } catch {
    return null;
  }
}
function forget(id: string): void {
  try {
    localStorage.removeItem(UNFINISHED + id);
  } catch {
    /* nothing stored */
  }
}
function all(): Unfinished[] {
  const out: Unfinished[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      const r = k?.startsWith(UNFINISHED) ? read(k.slice(UNFINISHED.length)) : null;
      if (r) out.push(r);
    }
  } catch {
    /* no storage */
  }
  return out;
}

/** Records this page runs, or is settling. */
const mine = new Set<string>();

/** Writes a request down; the page keeps it alive until it has ended and its coins are settled. */
export function keepRequest(o: Pick<Unfinished, "chat" | "user" | "docId" | "words" | "simple" | "pays">): UnfinishedRecord {
  const r: Unfinished = { ...o, id: newId(), owner: ownerNow() ?? undefined, page: PAGE, tab: tabId(), at: Date.now(), beat: Date.now(), request: null };
  mine.add(r.id);
  write(r);
  let free: (() => void) | null = null;
  void locks()?.request(lockName(r.id), () => (mine.has(r.id) ? new Promise<void>((f) => void (free = f)) : undefined)).catch(() => undefined);
  const beat = locks() ? undefined : setInterval(() => write(Object.assign(r, { beat: Date.now() })), BEAT_MS);
  // Not a page that may come back as it was (Back): its request goes on then.
  const bye = (e: PageTransitionEvent) => void (!e.persisted && r.pays && r.request && refundOnClose(r.request));
  globalThis.addEventListener?.("pagehide", bye as EventListener);
  const end = () => {
    clearInterval(beat);
    globalThis.removeEventListener?.("pagehide", bye as EventListener);
    mine.delete(r.id);
    free?.();
  };
  return {
    sent(request) {
      r.request = request;
      write(r);
    },
    done() {
      forget(r.id);
      end();
    },
    async giveBack(entry) {
      if (!r.pays) return this.done();
      r.told = entry;
      write(r);
      try {
        if (await noteEnding(settleCoins(r, true))) forget(r.id);
        else askWhenBack();
      } finally {
        end();
      }
    },
  };
}

/** Stands for the person's message while it is not in the chat yet. */
const EARLY = "early";
/**
 * The same for a request sent before its design is open (ai/agent/early.ts), when its chat does not have the person's
 * message yet. `done`: the panel's own record has it now. `giveBack`: stopped before that; the words are the caller's.
 */
export function keepEarly(o: { docId: string; words: string; request: string }): { done(): void; giveBack(): Promise<void> } {
  const item = `doc:${o.docId}`;
  const r = keepRequest({ chat: chatKeyOf(item, openChat(item)), user: EARLY, docId: o.docId, words: o.words, simple: true, pays: true });
  r.sent(o.request);
  return { done: () => r.done(), giveBack: () => r.giveBack("") };
}

const say = (r: Unfinished, change: Partial<ChatEntry>) => updateConversation(r.chat, (list) => list.map((e) => (e.id === r.told ? { ...e, ...change } : e)));
const sleep = (ms: number) => new Promise<void>((f) => setTimeout(f, ms));

/** Asks for a request's coins and says in its entry what became of them. False: the server could not be asked. */
async function settleCoins(r: Unfinished, own: boolean): Promise<boolean> {
  // A server that counts no coins: there is nothing to give back, and nothing to say about it.
  const known = platformState().allowance;
  if (known && !known.coins) return true;
  const none = { used: 0, price: 0, refunded: false };
  if (!r.request) return say(r, { coins: none }), true;
  // Its person has left meanwhile: whoever is here now would only hear that there is no such request.
  if (!theirs(r)) return false;
  let a = await refundCoins(r.request);
  if (a.why === "unknown") {
    // Stopped so soon that the question may have overtaken it: a moment later the server knows it, or never will.
    await sleep(1500);
    a = await refundCoins(r.request);
  }
  if (a.why === "no_answer" || (a.why === "unknown" && !theirs(r))) return false;
  if (a.back) say(r, { coins: { ...none, refunded: true } });
  // Another person's by now (a guest who has signed in since), unless it is this very page's: then it never arrived.
  else if (a.why === "unknown") own && say(r, { coins: none });
  else {
    const use = await coinsUsed(r.request);
    if (use) say(r, { coins: { used: use.used, price: use.price, refunded: use.refunded } });
  }
  void refreshPlatform();
  return true;
}

/** What the full view's chat says of it; the simple view has its own words (simpleTalk.ts). */
const CLOSED = "The page was closed before this was finished. Nothing was changed.";

/** A request whose page is gone: said in its chat, the words back in its box, then its coins. */
async function settle(r: Unfinished): Promise<void> {
  if (!r.told) {
    // Its page may have written since this one read the chat.
    rereadConversation(r.chat);
    const chat = loadConversation(r.chat);
    const last = chat.at(-1);
    const words = r.words || (last?.role === "user" ? last.content : "");
    const early = r.user === EARLY && !chat.length && !!words;
    // Only while the person's words are still the last thing there: with anything after them it had come to an end.
    if (early || last?.id === r.user) {
      r.told = entryId();
      // What was there until now is old; this is news to the panel that opens the chat next.
      seenIn(r.chat, chat);
      updateConversation(r.chat, (list) => [...list, ...(early ? [{ id: entryId(), role: "user" as const, content: words }] : []), { id: r.told!, role: "assistant", content: "", error: CLOSED, lost: true, retryPrompt: words }]);
      if (r.simple && !isCarryOn(words)) {
        if (!phoneDrafts.has(r.chat)) phoneDrafts.set(r.chat, storedDraft(r.chat));
        editChatDraft(r.chat, restoreIfEmpty(words));
        storeDraft(r.chat, phoneDrafts.get(r.chat) ?? "");
      }
    } else r.told = "";
    write(r);
  }
  if (!r.pays || (await settleCoins(r, false))) forget(r.id);
  else askWhenBack();
}

let timer: ReturnType<typeof setTimeout> | undefined;
const later = (ms: number) => {
  clearTimeout(timer);
  timer = setTimeout(() => void settleUnfinished(), ms);
};
let listening = false;
/** The server could not be asked: again once there is a connection. */
function askWhenBack(): void {
  later(30_000);
  if (listening) return;
  listening = true;
  globalThis.addEventListener?.("online", () => void settleUnfinished());
}

/** Settles every request whose page is gone. Called by every page once it knows who is there (platform.ts). */
export async function settleUnfinished(now = Date.now()): Promise<void> {
  for (const seen of all()) {
    if (mine.has(seen.id)) continue;
    if (!theirs(seen)) {
      if (now - seen.at > COINS_MS) forget(seen.id);
      continue;
    }
    const need = seen.told !== undefined ? 0 : locks() ? GONE_MS.locks : seen.tab === tabId() ? GONE_MS.sameTab : GONE_MS.otherTab;
    const wait = need - (now - seen.beat);
    if (wait > 0) {
      later(wait + 50);
      continue;
    }
    mine.add(seen.id);
    const go = async () => {
      const r = read(seen.id);
      if (r) await settle(r);
    };
    try {
      const l = locks();
      await (l ? l.request(lockName(seen.id), { ifAvailable: true }, (lock) => (lock ? go() : undefined)) : go());
    } catch {
      /* the next page tries again */
    } finally {
      mine.delete(seen.id);
    }
  }
}

/** Until no page of this browser works on a request any more, `ms` at the longest: what they finish is in storage then. */
export async function requestsOver(ms: number): Promise<void> {
  const l = locks();
  if (!l?.query) return;
  for (const until = Date.now() + ms; Date.now() < until; await sleep(100)) {
    const { held = [] } = await l.query();
    if (!held.some((h) => h.name?.startsWith(LOCK))) return;
  }
}

const elsewhere = (chat: string) => all().find((r) => r.chat === chat && r.told === undefined && r.page !== PAGE);

/** Whether another page is at work on this chat, or its last request is about to be settled: not the moment to say it stopped. */
export const workingElsewhere = (chat: string): boolean => !!elsewhere(chat);

/** When the request began that another tab is working on in this chat; 0 for one of this tab's page before this one, about to be settled; null for none. */
export function workingSince(chat: string): number | null {
  const r = elsewhere(chat);
  return !r ? null : r.tab === tabId() ? 0 : r.at;
}

/** Calls `f` when that may have changed, and settles the request should the other tab be gone. */
export function watchElsewhere(f: () => void): () => void {
  globalThis.addEventListener?.("storage", f);
  const look = setInterval(() => void settleUnfinished().finally(f), 5000);
  return () => {
    globalThis.removeEventListener?.("storage", f);
    clearInterval(look);
  };
}
