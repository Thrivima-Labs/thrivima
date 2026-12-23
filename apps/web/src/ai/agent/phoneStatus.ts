/**
 * The phone chat's status line (docs/design/mobile-chat.md §4.2): on a phone the chat sits collapsed at the bottom of
 * the screen so the model stays in view, and this one line above it says what the Assistant is doing, what it did,
 * or what it needs. Derived from the conversation and the running request alone; no React here, so vitest covers it.
 */
import { phrase } from "../../i18n";
import { refusalText } from "../limitWords";
import type { ChatEntry } from "./conversation";
import type { LiveRun } from "./runs";

export type ModelState = "ready" | "loading" | "none";

export interface StartChip {
  label: string;
  prompt: string;
}

/** With a geometry kernel: parts it builds in one request. */
export const SOLID_CHIPS: readonly StartChip[] = [
  { label: "Plate with 4 holes", prompt: "A 60 × 40 × 10 mm plate with four M5 holes 6 mm from the corners" },
  { label: "Rounded box", prompt: "A 50 × 30 × 20 mm box with 3 mm fillets on every edge" },
  { label: "Tube", prompt: "A tube 30 mm across with a 2 mm wall, 50 mm long" },
];

/** Without one (a local or guest document), the assistant sketches: nothing here asks for a solid. */
export const SKETCH_CHIPS: readonly StartChip[] = [
  { label: "Rectangle", prompt: "Sketch a 60 × 40 mm rectangle on Top, centred and fully defined" },
  { label: "Hexagon", prompt: "Sketch a 30 mm hexagon on Top, fully defined" },
  { label: "Slot", prompt: "Sketch a 40 mm long, 8 mm wide slot on Front" },
];

export type PhoneStatus =
  | { kind: "working"; title: string }
  | { kind: "done"; id: string; text: string; undo: boolean; undone: boolean }
  | { kind: "answer"; id: string; text: string; confirm: boolean; resume: boolean }
  | { kind: "error"; id: string; text: string; retry: boolean }
  | { kind: "idle"; chips: readonly StartChip[]; send: boolean; setup: boolean; note: string | null };

export interface StatusInput {
  entries: readonly ChatEntry[];
  live: LiveRun | null;
  /** Send is waiting for the models to load (§4.2). */
  waiting: boolean;
  /** The reply the user closed, or the last one before this panel opened: neither is news. */
  dismissed?: string;
  model: ModelState;
  /** A Component with nothing in it yet: the chips offer a start. */
  emptyModel: boolean;
  readOnly: boolean;
  /** No geometry kernel here (local, a guest without solids). */
  noKernel: boolean;
}

/** Markdown as one line of plain text: what the reply says, without its marks. */
export function plainLine(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|[-*+]|\d+[.)]|>)\s+/gm, "")
    .replace(/(\*\*|__|\*|~~)(\S(?:.*?\S)?)\1/g, "$2")
    .replace(/(^|\W)_(\S(?:.*?\S)?)_(?=\W|$)/g, "$1$2")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\$\$?([^$]+)\$\$?/g, "$1")
    // check-ui-allow glyph-icon: the multiplication sign LaTeX's \times stands for, as text
    .replace(/\\times/g, "×")
    .replace(/\s+/g, " ")
    .trim();
}

/** Longer than this, or on several lines, a reply needs the open chat to be read. */
export const ONE_LINE = 60;

/** Words are still arriving. Said a while ago, they are the last turn's, and the model is thinking about the next. */
export const isWriting = (l: Pick<LiveRun, "wroteAt">, now = Date.now()): boolean => l.wroteAt != null && now - l.wroteAt < 1500;

/** The step the request is on, as the status line names it. */
export function liveTitle(l: LiveRun): string {
  const running = l.steps.filter((s) => s.status === "running").at(-1);
  return running?.title ?? l.draft?.title ?? (isWriting(l) ? "Writing the reply" : "Thinking");
}

/**
 * Whether a finished request needs the open chat (§4.2 "Needs your answer"): a question, a limit, a failure, a
 * request cut short, or an answer that changed nothing and runs past one line. A short reply that changed the model
 * stays in the status line, so the canvas keeps the screen.
 */
export function needsSheet(e: ChatEntry): boolean {
  if (e.role !== "assistant") return false;
  if (e.confirm || e.continuePrompt || e.limit || e.retryPrompt) return true;
  return !e.changes && (/\n/.test(e.content.trim()) || plainLine(e.content).length > ONE_LINE);
}

/** What the status line has already dealt with in one chat: the reply the person closed, and the last that opened the chat. */
export interface Seen {
  dismissed?: string;
  opened?: string;
  /** What went wrong and was closed by hand (simpleTalk.ts). */
  closed?: ReadonlySet<string>;
  /** The last reply read to its end, in its card or in the open chat (the simple view): a later one puts a dot on Show chat. */
  read?: string;
}

// Outside the panel: on a phone it remounts with each element, and a reply that landed while another element was
// open is still news when the person comes back.
const seenByChat = new Map<string, Seen>();

/** The chat's record; the first time in this page, the reply already there is not news, so it counts as both. */
export function seenIn(key: string, entries: readonly ChatEntry[]): Seen {
  let s = seenByChat.get(key);
  if (!s) seenByChat.set(key, (s = { dismissed: entries.at(-1)?.id, opened: entries.at(-1)?.id, read: entries.at(-1)?.id }));
  return s;
}

const UNDO_TOLD = "graphicad.undoTold";
/** Whether to say now that undoing does not give coins back: the first time that a change which cost some is undone here. */
export function tellUndoOnce(e: Pick<ChatEntry, "coins">): boolean {
  if (!e.coins?.used || e.coins.refunded) return false;
  try {
    if (localStorage.getItem(UNDO_TOLD)) return false;
    localStorage.setItem(UNDO_TOLD, "1");
  } catch {
    /* storage off: said each time */
  }
  return true;
}

/** Whether the chat opens by itself for its last entry: a reply that needs the sheet, once, and not one the person closed. */
export function opensChat(last: ChatEntry | undefined, seen: Seen): boolean {
  return !!last && last.id !== seen.opened && last.id !== seen.dismissed && needsSheet(last);
}

/** Each chat's unsent words on a phone: the bar looks the same in every element, so leaving one must not lose them. */
export const phoneDrafts = new Map<string, string>();

const DRAFT_KEY = "graphicad.phone.draft.";
/** Signed out (shell/signedOut.ts). */
export function forgetMemory(): void {
  phoneDrafts.clear();
  seenByChat.clear();
}
/** The words left in a chat's box before this page was reloaded (a phone drops pages it needs the memory of). */
export function storedDraft(key: string): string {
  try {
    return sessionStorage.getItem(DRAFT_KEY + key) ?? "";
  } catch {
    return "";
  }
}
export function storeDraft(key: string, draft: string): void {
  try {
    if (draft.trim()) sessionStorage.setItem(DRAFT_KEY + key, draft);
    else sessionStorage.removeItem(DRAFT_KEY + key);
  } catch {
    /* storage off: they last until the reload, as before */
  }
}

export type DraftEdit = (draft: string) => string;
/** Phone panels showing each chat now, by what takes an edit to their box. */
const draftEditors = new Map<string, Set<(edit: DraftEdit) => void>>();

/**
 * A send's change to its chat's box on a phone (emptied once sent, the words back after a limit). The send outlives
 * the panel that started it: the bar remounts with each element, so the panel showing the chat when the send gets
 * there may be a new one that took its box from `phoneDrafts`. Edits must give the same result applied twice: the
 * sending panel, when still mounted, applies them itself as well.
 */
export function editChatDraft(key: string, edit: DraftEdit): void {
  const draft = edit(phoneDrafts.get(key) ?? storedDraft(key));
  phoneDrafts.set(key, draft);
  // No panel may be there to keep it: words given back while the home was in front went with a page the phone dropped.
  storeDraft(key, draft);
  for (const f of [...(draftEditors.get(key) ?? [])]) f(edit);
}

/** A panel showing chat `key` takes the edits sends make to its box; returns the unsubscribe. */
export function watchDraftEdits(key: string, f: (edit: DraftEdit) => void): () => void {
  let set = draftEditors.get(key);
  if (!set) draftEditors.set(key, (set = new Set()));
  const mine = set;
  mine.add(f);
  return () => {
    mine.delete(f);
    // Only this set: a later panel may have made a new one for the key after this one emptied.
    if (!mine.size && draftEditors.get(key) === mine) draftEditors.delete(key);
  };
}

/** Empties a box that still holds the words just sent, and only then: words typed meanwhile stay. */
export const clearIfSent = (prompt: string): DraftEdit => (d) => (d.trim() === prompt.trim() ? "" : d);
/** Gives back words a send could not deliver (a limit, no model), unless the box has others by now. */
export const restoreIfEmpty = (prompt: string): DraftEdit => (d) => (d.trim() ? d : prompt);

/**
 * The Enter that commits an IME's word, which must not send: WebKit sends its keydown after compositionend, no longer
 * composing, as key 229. No time window after compositionend: GBoard's Send commits the underlined word (compositionend)
 * and then sends an ordinary Enter (key 13) a few ms later, and that one must send.
 */
export function imeEnter(e: { isComposing: boolean; keyCode: number }): boolean {
  return e.isComposing || e.keyCode === 229;
}

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function phoneStatus(i: StatusInput): PhoneStatus | null {
  if (i.live) return { kind: "working", title: phrase(liveTitle(i.live)) };
  if (i.waiting) return { kind: "working", title: phrase("Connecting to the model") };
  const last = i.entries.at(-1);
  if (last?.role === "assistant" && last.id !== i.dismissed) {
    const { id } = last;
    if (last.limit) return { kind: "error", id, text: plainLine(refusalText(last.limit).text), retry: false };
    if (last.error) return { kind: "error", id, text: plainLine(last.error), retry: !!last.retryPrompt };
    const said = plainLine(last.content);
    if (last.confirm || last.continuePrompt) return { kind: "answer", id, text: said || phrase("The assistant needs your answer"), confirm: !!last.confirm, resume: !!last.continuePrompt };
    const change = last.changes && last.changes.items.length ? sentence(last.changes.title.replace(/^Assistant: /, "")) : "";
    const text = last.undone ? phrase("Undone") : change || said || plainLine(last.rolledBack ?? "");
    if (text) return { kind: "done", id, text, undo: !!change && !last.undone, undone: !!last.undone };
  }
  if (i.readOnly) return null;
  const chips = !i.entries.length && i.emptyModel ? (i.noKernel ? SKETCH_CHIPS : SOLID_CHIPS) : [];
  const setup = i.model === "none";
  if (!chips.length && !setup) return null;
  return { kind: "idle", chips, send: !setup, setup, note: chips.length && i.noKernel ? phrase("Solids need a Thrivima server.") : null };
}
