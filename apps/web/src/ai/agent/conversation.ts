/**
 * Conversations, by key: one per chat of a document item (chats.ts names
 * them `<item>~<chat id>`; the History list reopens old ones). They live in
 * memory while the app is open (switching tabs or closing the panel keeps
 * them, and a request still running there keeps writing to its own) and in
 * this browser's localStorage, so they outlast a reload and the browser tab.
 * chats.ts also saves them to the user's account on a server (persistHook);
 * they are never written to the document.
 */
import type { LimitInfo } from "../platform";
import type { ChangeSummary } from "./changes";
import type { ChatTurn, Step } from "./loop";
import { partsOf, type ChatAttachment } from "./attachments";
import { referencesBlock, type SentMention } from "./mentions";

import type { AdEntry } from "../ads/runAd";
import type { FeaCardSummary } from "../../partstudio/analysis/feaStore";

export interface ChatEntry {
  id: string;
  role: "user" | "assistant";
  content: string;
  steps?: Step[];
  changes?: ChangeSummary | null;
  /** Of these changes no shape has come yet (loop.ts): a start to carry on from, and nothing made. */
  outline?: true;
  /** What it cost, once the server has counted it (coins.ts). */
  coins?: { used: number; price: number; refunded: boolean };
  /** Why nothing was kept (stopped, failed, limit). */
  rolledBack?: string;
  /** Actionable tip when a run ended without edits (e.g. pick a face with @ or retry with another model). */
  noChangeHint?: string;
  /** The model asked to confirm a deletion. */
  confirm?: boolean;
  /** The change card's Undo was used. */
  undone?: boolean;
  /** Its card on the simple view was closed by hand: what it still offers waits in the open chat. */
  closed?: true;
  /** The request failed before finishing; Retry re-sends this prompt. */
  error?: string;
  /** Its page was closed, reloaded or dropped while it worked (unfinished.ts); `error` says so too, for the full view. */
  lost?: boolean;
  /** An AI limit on Thrivima's keys stopped it (platform.ts): shown as a card with the ways on. */
  limit?: LimitInfo;
  retryPrompt?: string;
  /** The step budget ran out with work kept: Continue re-sends this prompt. */
  continuePrompt?: string;
  /** R7-G: files attached to a user message (references to the document's file store). */
  attachments?: ChatAttachment[];
  /**
   * A photo sent to Gemini with a user message (voice/photo.ts): a small JPEG data URL for the chat only.
   * The full photo went to Gemini once and is not kept, so session storage stays small.
   */
  photo?: string;
  /** Model context sent with a user message ("Ask AI about this item", Capture window): kept so later turns still have it. */
  context?: { label: string; text: string; tokens: number };
  /** Items the user pointed at with @ (mentions.ts): each @name and its exact ref, for this turn and later ones. */
  mentions?: SentMention[];
  /** Generate image (ai/ads): four pictures of a part to choose from, or one the user described; the pictures themselves are kept in memory. */
  ad?: AdEntry;
  /** Structural FEA visual preview card (heatmap PNGs live in feaStore; compact verdict/metrics stay with the chat). */
  fea?: FeaCardSummary;
}

const memory = new Map<string, ChatEntry[]>();
/** Told of every save, after storage: chats.ts keeps the History list and the server copy. */
let persistHook: ((key: string, entries: ChatEntry[]) => void) | null = null;
export const setPersistHook = (f: typeof persistHook) => void (persistHook = f);
/** Frees room for a chat that did not fit (chats.ts drops the oldest); returns whether it freed any. */
let evictHook: (() => boolean) | null = null;
export const setEvictHook = (f: typeof evictHook) => void (evictHook = f);
const PREFIX = "graphicad.ai.chat.";
const MAX = 60;

/** `key`'s conversation; the same array until it changes (the panel reads it with useSyncExternalStore). */
export function loadConversation(key: string): ChatEntry[] {
  const hit = memory.get(key);
  if (hit) return hit;
  let v: ChatEntry[] = [];
  try {
    const raw = localStorage.getItem(PREFIX + key);
    const read: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(read)) v = read as ChatEntry[];
  } catch {
    /* private mode or bad data: start fresh */
  }
  memory.set(key, v);
  return v;
}

/** Writes `key`'s entries to this browser, making room once when storage is full. */
export function storeConversation(key: string, entries: readonly ChatEntry[]): void {
  try {
    if (!entries.length) return localStorage.removeItem(PREFIX + key);
    const raw = JSON.stringify(entries);
    try {
      localStorage.setItem(PREFIX + key, raw);
    } catch {
      if (evictHook?.()) localStorage.setItem(PREFIX + key, raw);
    }
  } catch {
    /* storage full or unavailable: memory (and the server) still have it */
  }
}

/** Forgets `key`'s entries here: memory and this browser. */
export function dropConversation(key: string): void {
  memory.delete(key);
  try {
    localStorage.removeItem(PREFIX + key);
  } catch {
    /* nothing stored */
  }
}

/** Signed out (shell/signedOut.ts): what is still in this browser is read again. */
export function forgetMemory(): void {
  memory.clear();
}

/** `key`'s entries as fetched from elsewhere (the server): kept and shown, not saved back. */
export function receiveConversation(key: string, entries: ChatEntry[]): void {
  const kept = entries.slice(-MAX);
  memory.set(key, kept);
  storeConversation(key, kept);
  for (const f of [...(watchers.get(key) ?? [])]) f();
}

export function saveConversation(key: string, entries: ChatEntry[]): void {
  const kept = entries.slice(-MAX);
  memory.set(key, kept);
  storeConversation(key, kept);
  persistHook?.(key, kept);
  for (const f of [...(watchers.get(key) ?? [])]) f();
}

/** Whether `key` has entries in memory or in this browser, without loading them. */
export function hasConversation(key: string): boolean {
  if (memory.get(key)?.length) return true;
  try {
    return localStorage.getItem(PREFIX + key) != null;
  } catch {
    return false;
  }
}

/** The storage key prefix of conversations (chats.ts walks them to free room). */
export const CONVERSATION_PREFIX = PREFIX;

/**
 * Changes `key`'s conversation from its latest state. A request keeps running
 * after its tab is left (runs.ts), so its reply is written here, not into the
 * panel that sent it: the panel showing that tab, if any, follows along.
 */
export function updateConversation(key: string, fn: (entries: ChatEntry[]) => ChatEntry[]): void {
  saveConversation(key, fn(loadConversation(key)));
}

const watchers = new Map<string, Set<() => void>>();

/** Another page has written to `key`'s conversation: what this one remembers of it is old. */
export function rereadConversation(key: string): void {
  if (!memory.delete(key)) return;
  for (const f of [...(watchers.get(key) ?? [])]) f();
}

/** Calls `f` after every change to `key`'s conversation; returns the unsubscribe. */
export function watchConversation(key: string, f: () => void): () => void {
  let set = watchers.get(key);
  if (!set) watchers.set(key, (set = new Set()));
  set.add(f);
  return () => {
    set.delete(f);
    if (!set.size) watchers.delete(key);
  };
}

let seq = 0;
export const entryId = () => `m${Date.now().toString(36)}${(++seq).toString(36)}`;

/** The text turns a model sees as history: user prompts and assistant replies, newest last. */
export function historyOf(entries: readonly ChatEntry[], max = 16): ChatTurn[] {
  return entries
    .filter((e) => e.content.trim() && !e.error)
    .slice(-max)
    .map((e): ChatTurn => {
      const content = e.role === "assistant" && e.changes ? `${e.content}\n(${e.changes.title}${e.undone ? "; the user undid this" : ""})` : withContext(e);
      // R7-G: earlier attachments stay in the conversation, as references.
      return { role: e.role, content: e.role === "user" && e.attachments?.length ? [{ type: "text", text: content }, ...partsOf(e.attachments)] : content };
    });
}

/** A user message as the model reads it: the words, then its model context block. */
export const withContext = (e: Pick<ChatEntry, "content" | "context" | "mentions">): string =>
  [e.content, e.mentions?.length ? referencesBlock(e.mentions) : "", e.context?.text ?? ""].filter(Boolean).join("\n\n");

/** Every attachment of the conversation, oldest first. */
export const attachmentsOf = (entries: readonly ChatEntry[]): ChatAttachment[] => entries.flatMap((e) => e.attachments ?? []);
