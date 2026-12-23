/**
 * Chats of a document item: each Component, Assembly or file tab keeps every
 * chat its user had with the Assistant there, not just the latest. New chat
 * starts another (fresh context); the History list reopens an old one to
 * read it or carry on where it stopped.
 *
 * An item is its conversation key (`<doc>:<tab>`, AgentSurface.key); a chat
 * is `<item>~<chat id>`, the key conversation.ts stores its entries under.
 * This module keeps, per item:
 * - the list (id, title, when, how many messages) in localStorage, so it
 *   shows at once and in local mode;
 * - which chat is open, so a reload or a return to the tab opens it again;
 * - on a server, a copy of every chat in the user's account
 *   (`/api/ai/chats`, gc-server api/ai_chats.rs), merged into the list when
 *   the item opens: the history follows the user to other browsers. A local
 *   document (the server answers 404) or a guest (401) stays in this browser.
 */
import { api } from "../../api/http";
import { storedDraft } from "./phoneStatus";
import { CONVERSATION_PREFIX, dropConversation, hasConversation, loadConversation, receiveConversation, setEvictHook, setPersistHook, type ChatEntry } from "./conversation";

export interface ChatMeta {
  id: string;
  title: string;
  /** Last change, ms. */
  updated: number;
  /** Messages in it. */
  count: number;
}

const LIST = "graphicad.ai.chats.";
const OPEN = "graphicad.ai.openChat.";
/** The chat key of the one-conversation-per-tab days (sessionStorage), moved into a chat once. */
const OLD = "graphicad.ai.chat.";
const KEEP = 50;
const SEP = "~";

export const chatKeyOf = (item: string, chat: string) => `${item}${SEP}${chat}`;
const split = (key: string): { item: string; chat: string } | null => {
  const at = key.lastIndexOf(SEP);
  return at > 0 ? { item: key.slice(0, at), chat: key.slice(at + 1) } : null;
};

let seq = 0;
export const newChatId = () => `c${Date.now().toString(36)}${(++seq).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** The title a chat is listed by: its first message, shortened. */
export function chatTitle(entries: readonly ChatEntry[]): string {
  const first = entries.find((e) => e.role === "user" && e.content.trim())?.content.trim() ?? "";
  const line = first.split("\n")[0].replace(/\s+/g, " ");
  return line.length > 60 ? `${line.slice(0, 57).trimEnd()}…` : line || "New chat";
}

function read<T>(k: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(k);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function write(k: string, v: unknown): void {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* full or blocked: memory still has it */
  }
}

const lists = new Map<string, ChatMeta[]>();
const opened = new Map<string, string>();
/** Items whose open chat is only a blank one, made because this browser knew of none. */
const blank = new Set<string>();
const watchers = new Map<string, Set<() => void>>();
const notify = (item: string) => {
  for (const f of [...(watchers.get(item) ?? [])]) f();
};

/** Calls `f` when `item`'s list or open chat changes; returns the unsubscribe. */
export function watchChats(item: string, f: () => void): () => void {
  let set = watchers.get(item);
  if (!set) watchers.set(item, (set = new Set()));
  set.add(f);
  return () => {
    set.delete(f);
    if (!set.size) watchers.delete(item);
  };
}

/** `item`'s chats, newest first; the same array until it changes. */
export function chatList(item: string): ChatMeta[] {
  let l = lists.get(item);
  if (!l) lists.set(item, (l = read<ChatMeta[]>(LIST + item, [])));
  return l;
}

function setList(item: string, l: ChatMeta[]): void {
  const sorted = [...l].sort((a, b) => b.updated - a.updated);
  // Past the limit the oldest go, here and in storage (the server keeps its own).
  for (const gone of sorted.slice(KEEP)) dropConversation(chatKeyOf(item, gone.id));
  const kept = sorted.slice(0, KEEP);
  lists.set(item, kept);
  write(LIST + item, kept);
  notify(item);
}

/** The chat open in `item`: the one last opened, or a new empty one (listed once it has a message). */
export function openChat(item: string): string {
  const known = opened.get(item);
  if (known) return known;
  let id = read<string | null>(OPEN + item, null);
  if (!id) {
    id = newChatId();
    blank.add(item);
    // A conversation from before chats were kept: it becomes the first chat.
    try {
      const raw = sessionStorage.getItem(OLD + item);
      const old: unknown = raw ? JSON.parse(raw) : null;
      if (Array.isArray(old) && old.length) {
        receiveConversation(chatKeyOf(item, id), old as ChatEntry[]);
        setList(item, [...chatList(item), { id, title: chatTitle(old as ChatEntry[]), updated: Date.now(), count: old.length }]);
      }
      sessionStorage.removeItem(OLD + item);
    } catch {
      /* nothing to move */
    }
  }
  opened.set(item, id);
  write(OPEN + item, id);
  return id;
}

function setOpen(item: string, id: string): void {
  blank.delete(item);
  opened.set(item, id);
  write(OPEN + item, id);
  notify(item);
}

/** Starts a new chat in `item` (the old one stays in History). */
export function startNewChat(item: string): string {
  const id = newChatId();
  setOpen(item, id);
  return id;
}

// ------------------------------------------------------------------ the server copy

/** Documents the server has no chats for us on (local documents): skipped until auth or permissions change. */
const localOnly = new Set<string>();
const docOf = new Map<string, string>();
/** Saves to the account that wait for the words to settle. */
const pending = new Map<string, { timer: number; save(): Promise<unknown> }>();

/** Clears the local-only cache so server chat sync resumes after sign-in or permission changes. */
export function clearLocalOnlyChats(docId?: string): void {
  if (docId) localOnly.delete(docId);
  else localOnly.clear();
}

/** Ties `item` to its document, so its chats are saved to the account. Call when the panel opens. */
export function bindItem(item: string, docId: string | undefined): void {
  if (docId) docOf.set(item, docId);
}

// 401 may be a guest or an expired session before sign-in, so never poison localOnly permanently on 401.
const offServer = (e: unknown) => {
  const s = (e as { status?: number } | null)?.status;
  return s === 403 || s === 404;
};

function upload(item: string, chat: string, entries: readonly ChatEntry[]): void {
  const docId = docOf.get(item);
  if (!docId || localOnly.has(docId)) return;
  const k = chatKeyOf(item, chat);
  window.clearTimeout(pending.get(k)?.timer);
  const save = () => {
    pending.delete(k);
    const body = { document_id: docId, key: item, title: chatTitle(entries), entries: forServer(entries) };
    return api("PUT", `/ai/chats/${encodeURIComponent(chat)}`, body).catch((e: unknown) => {
      if (offServer(e)) localOnly.add(docId);
    });
  };
  // Saved a moment after the last change: a reply streams in as many saves.
  pending.set(k, { timer: window.setTimeout(() => void save(), 1200), save });
}

/** Saves what is waiting now: the person is about to sign out. */
export async function flushChats(): Promise<void> {
  const waiting = [...pending.values()];
  for (const p of waiting) window.clearTimeout(p.timer);
  await Promise.all(waiting.map((p) => p.save()));
}

/** Signed out (shell/signedOut.ts): what is still in this browser is read again. */
export function forgetMemory(): void {
  lists.clear();
  opened.clear();
  blank.clear();
  docOf.clear();
}

/** What the server keeps of a chat: the words, steps and change cards; generated pictures stay in this browser. */
const forServer = (entries: readonly ChatEntry[]): ChatEntry[] => entries.map((e) => (e.ad ? { ...e, ad: undefined } : e));

setPersistHook((key, entries) => {
  const at = split(key);
  if (!at || !entries.length) return;
  const { item, chat } = at;
  const meta: ChatMeta = { id: chat, title: chatTitle(entries), updated: Date.now(), count: entries.length };
  setList(item, [meta, ...chatList(item).filter((c) => c.id !== chat)]);
  upload(item, chat, entries);
});

// Storage full: the least recently changed chat of any item goes (the server still has it).
setEvictHook(() => {
  let oldest: { item: string; meta: ChatMeta } | null = null;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k?.startsWith(LIST)) continue;
      const item = k.slice(LIST.length);
      for (const meta of chatList(item)) {
        if (meta.id === opened.get(item) || !hasConversation(chatKeyOf(item, meta.id))) continue;
        if (!oldest || meta.updated < oldest.meta.updated) oldest = { item, meta };
      }
    }
    if (!oldest) return false;
    localStorage.removeItem(CONVERSATION_PREFIX + chatKeyOf(oldest.item, oldest.meta.id));
    return true;
  } catch {
    return false;
  }
});

interface ServerMeta {
  id: string;
  title: string;
  count: number;
  updated_at: number;
}

/** Merges the account's chats of `item` into its list: chats from other browsers appear. */
export async function refreshChats(item: string): Promise<void> {
  const docId = docOf.get(item);
  if (!docId || localOnly.has(docId)) return;
  try {
    const query = item === `doc:${docId}`
      ? `/ai/chats?document=${encodeURIComponent(docId)}`
      : `/ai/chats?document=${encodeURIComponent(docId)}&key=${encodeURIComponent(item)}`;
    const remote = await api<ServerMeta[]>("GET", query);
    const mine = new Map(chatList(item).map((c) => [c.id, c]));
    for (const r of remote) {
      const here = mine.get(r.id);
      if (!here || here.updated < r.updated_at) mine.set(r.id, { id: r.id, title: r.title, updated: r.updated_at, count: r.count });
    }
    setList(item, [...mine.values()]);
  } catch (e) {
    if (offServer(e)) localOnly.add(docId);
  }
}

/**
 * Opens chat `id` of `item`, fetching it from the account when this browser
 * doesn't have it (or has an older copy). Rejects with the reason when it
 * can't be read.
 */
export async function resumeChat(item: string, id: string): Promise<void> {
  const key = chatKeyOf(item, id);
  const meta = chatList(item).find((c) => c.id === id);
  const docId = docOf.get(item);
  const have = hasConversation(key) ? loadConversation(key).length : 0;
  if (docId && !localOnly.has(docId) && (!have || (meta && meta.count > have))) {
    const c = await api<{ entries: ChatEntry[] }>("GET", `/ai/chats/${encodeURIComponent(id)}`);
    receiveConversation(key, Array.isArray(c.entries) ? c.entries : []);
  } else if (!have) {
    throw new Error("This chat isn't saved in this browser.");
  }
  setOpen(item, id);
}

/**
 * Goes on with the newest chat when this browser had none of its own: it is another one, or the person has signed out
 * and in again (shell/signedOut.ts). For the simple view, which has no list to open it from. Not over words typed meanwhile.
 */
export async function takeUpChat(item: string): Promise<void> {
  const newest = chatList(item)[0];
  const free = () => blank.has(item) && !loadConversation(chatKeyOf(item, openChat(item))).length && !storedDraft(chatKeyOf(item, openChat(item))).trim();
  if (!newest || !free()) return;
  try {
    const c = await api<{ entries: ChatEntry[] }>("GET", `/ai/chats/${encodeURIComponent(newest.id)}`);
    if (!free() || !Array.isArray(c.entries) || !c.entries.length) return;
    receiveConversation(chatKeyOf(item, newest.id), c.entries);
    setOpen(item, newest.id);
  } catch {
    /* the design is there without it */
  }
}

/** Forgets chat `id` of `item`: here and in the account. An open chat is replaced by a new one. */
export async function deleteChat(item: string, id: string): Promise<void> {
  const key = chatKeyOf(item, id);
  window.clearTimeout(pending.get(key)?.timer);
  pending.delete(key);
  dropConversation(key);
  setList(item, chatList(item).filter((c) => c.id !== id));
  if (opened.get(item) === id) startNewChat(item);
  const docId = docOf.get(item);
  if (docId && !localOnly.has(docId)) await api("DELETE", `/ai/chats/${encodeURIComponent(id)}`).catch(() => undefined);
}
