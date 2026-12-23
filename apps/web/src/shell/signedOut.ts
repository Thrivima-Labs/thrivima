/**
 * Signing out on a phone or a school computer that others use too: what the person typed and said goes with them. The
 * next one, a guest or another account, finds empty boxes and no chats but those of the guest's own designs.
 *
 * - Chats of the account's designs are in the account (ai/agent/chats.ts) and are fetched again when they are back.
 *   A guest's design that went along into the account (guestCarry.ts) stays in this browser; its chat went along too.
 * - Requests in progress keep their record without its words: their coins may still be asked for (ai/agent/unfinished.ts).
 * - Other tabs hold boxes and pages of their own. They start afresh when they hear of it, or are looked at again.
 *
 * Small, because the first load has it.
 */
import { UNFINISHED } from "../ai/platform";

/** Words in a box, not sent yet: the home's, each chat's, and those kept across signing up. */
const TYPED = ["graphicad.home.draft", "graphicad.phone.draft.", "graphicad.ai.pendingDraft", "graphicad.ai.chat."];
const CHATS = ["graphicad.ai.chat.", "graphicad.ai.chats.", "graphicad.ai.openChat."];
/** What each request made, by the design's name, which is made of the person's words (phone/coinsPage.ts). */
const COIN_NAMES = "graphicad.coinNames";
/** What this person has been told about coins (agent/phoneStatus.ts); the next one has not. */
const TOLD = "graphicad.undoTold";
/** The feedback they had begun, and the number they pay with (cloud/web feedback/FeedbackPage.tsx, billing/PlanSettings.tsx). */
const FORMS = ["graphicad.feedback.linkDraft", "graphicad.billing.phone"];
const CARRIED = "graphicad.guestCarried";

/** Who last signed out here, and when; each tab keeps the one it knows of, and so does each page: Back can bring an old one up. */
const STAMP = "graphicad.signedOut";
let known: string | null = null;

const keysOf = (s: Storage) => Array.from({ length: s.length }, (_, i) => s.key(i) ?? "");
const json = <T,>(s: string | null): T | null => {
  try {
    return JSON.parse(s ?? "null") as T | null;
  } catch {
    return null;
  }
};

function forgetTyped(): void {
  for (const k of keysOf(sessionStorage)) if (TYPED.some((p) => k.startsWith(p))) sessionStorage.removeItem(k);
}

function forgetSaid(userId: string): void {
  const carried = json<Record<string, { user?: string; half?: boolean; noChats?: boolean; at?: number }>>(localStorage.getItem(CARRIED)) ?? {};
  // In the account too, unless a guest went on with the chat here afterwards.
  const there = Object.entries(carried).filter(([doc, c]) => c.user === userId && !c.half && !c.noChats && !(json<{ updated: number }[]>(localStorage.getItem(`graphicad.ai.chats.doc:${doc}`)) ?? []).some((m) => c.at && m.updated > c.at)).map(([doc]) => doc);
  for (const k of keysOf(localStorage)) {
    if (k.startsWith(UNFINISHED)) {
      const r = json<{ words?: string }>(localStorage.getItem(k));
      if (r?.words) localStorage.setItem(k, JSON.stringify({ ...r, words: "" }));
      continue;
    }
    const prefix = CHATS.find((p) => k.startsWith(p));
    if (!prefix) continue;
    // `<doc>:<tab>`, `asm:<doc>:<tab>` or `doc:<doc>`, a chat with `~<id>` after it.
    const doc = k.slice(prefix.length).replace(/^(?:asm|doc):/, "").split(/[:~]/)[0]!;
    if (!doc.startsWith("local-") || there.includes(doc)) localStorage.removeItem(k);
  }
  for (const k of [COIN_NAMES, TOLD, ...FORMS]) localStorage.removeItem(k);
}

/** While the session is still there: the last words of a chat may not have reached the account yet. */
export async function forgetPerson(userId: string): Promise<void> {
  const code = await Promise.all([import("../ai/agent/chats"), import("../ai/agent/conversation"), import("../ai/agent/phoneStatus")]).catch(() => null);
  if (code) await Promise.race([code[0].flushChats(), new Promise((f) => setTimeout(f, 3000))]);
  try {
    forgetTyped();
    forgetSaid(userId);
  } catch {
    /* no storage: nothing was kept */
  }
  // What this page remembers of it; the rest is read again.
  for (const m of code ?? []) m.forgetMemory();
}

/** The session has ended: the other tabs may know. */
export function tellSignedOut(userId: string): void {
  try {
    known = `${Date.now()} ${userId}`;
    sessionStorage.setItem(STAMP, known);
    localStorage.setItem(STAMP, known);
  } catch {
    /* no storage */
  }
}

/** Before a page draws anything: a tab the phone had put away brings its words back with it. */
export function settleSignOut(): void {
  try {
    known = localStorage.getItem(STAMP);
    if (known === sessionStorage.getItem(STAMP)) return;
    forgetTyped();
    sessionStorage.setItem(STAMP, known!);
  } catch {
    /* no storage */
  }
}

/** The person signed out in another tab, or before Back brought this page up again as it was: it starts afresh. */
export function watchSignOut(): () => void {
  const heard = (e: StorageEvent) => {
    if (e.key !== STAMP || !e.newValue || e.newValue === known) return;
    try {
      // This tab may have written since the other one cleared up.
      forgetTyped();
      forgetSaid(e.newValue.split(" ")[1] ?? "");
    } catch {
      /* no storage */
    }
    location.reload();
  };
  const back = (e: PageTransitionEvent) => {
    if (!e.persisted) return;
    const was = known;
    settleSignOut();
    if (known !== was) location.reload();
  };
  addEventListener("storage", heard);
  addEventListener("pageshow", back);
  return () => {
    removeEventListener("storage", heard);
    removeEventListener("pageshow", back);
  };
}
