/**
 * Assistant requests in progress, one at most per conversation (per document
 * tab), kept outside the panel. Switching to another tab unmounts that tab's
 * panel; its request carries on here and writes its reply to its own
 * conversation (conversation.ts), and the panel shows it again on return.
 * A request ends when it finishes, when Stop is pressed, or when its
 * document closes (stopRunsOf).
 */
import { toast, type ToastTone } from "../../ui";
import type { Step } from "./loop";

/** What the chat shows while a request runs: its steps, the words so far, a tool call still arriving. */
export interface LiveRun {
  steps: Step[];
  text: string;
  draft?: { title: string; chars: number } | null;
  /** When it last showed progress (ms). */
  since: number;
}

export interface RunMeta {
  /** The document tab the request works on, for the tab strip's busy mark. */
  tabId?: string;
  /** The tab's name when the request started, for the notice when it ends elsewhere. */
  tabName?: string;
  /** The document: its requests stop when it closes. */
  docId?: string;
  /** The branch: switching branches stops requests on the old branch and keeps new runs isolated. */
  branch?: string | null;
}

interface Run {
  live: LiveRun;
  abort: AbortController;
  meta: RunMeta;
}

const runs = new Map<string, Run>();
const listeners = new Set<() => void>();
let busyTabs: readonly string[] = [];

function changed(): void {
  const tabs = [...new Set([...runs.values()].map((r) => r.meta.tabId).filter((t): t is string => !!t))].sort();
  // Same contents, same array: useSyncExternalStore re-renders only on a real change.
  if (tabs.join("\n") !== busyTabs.join("\n")) busyTabs = tabs;
  for (const f of [...listeners]) f();
}

export function subscribeRuns(f: () => void): () => void {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
}

/** The request running in conversation `key`, or null. The same object until it changes. */
export const liveRun = (key: string): LiveRun | null => runs.get(key)?.live ?? null;

/** Tabs with a request running, sorted; the same array until that set changes. */
export const busyTabIds = (): readonly string[] => busyTabs;

/** Starts conversation `key`'s request; null while one is already running there. */
export function startRun(key: string, meta: RunMeta): AbortController | null {
  if (runs.has(key)) return null;
  const abort = new AbortController();
  runs.set(key, { live: { steps: [], text: "", since: Date.now() }, abort, meta });
  changed();
  return abort;
}

/** Updates the live view of the request `abort` belongs to (a request that already ended is left alone). */
export function updateRun(key: string, abort: AbortController, fn: (l: LiveRun) => LiveRun): void {
  const r = runs.get(key);
  if (!r || r.abort !== abort) return;
  r.live = fn(r.live);
  changed();
}

export function endRun(key: string, abort: AbortController): void {
  if (runs.get(key)?.abort !== abort) return;
  runs.delete(key);
  changed();
}

/** Stop: nothing it staged is kept (the request rolls back and says so in its chat). */
export function stopRun(key: string): void {
  runs.get(key)?.abort.abort();
}

/** Stops every request on document `docId` (optionally scoped to one branch) when it closes or switches branches. */
export function stopRunsOf(docId: string, branch?: string | null): void {
  for (const r of runs.values()) {
    if (r.meta.docId !== docId) continue;
    if (branch !== undefined && (r.meta.branch ?? null) !== branch) continue;
    r.abort.abort();
  }
}

// ---------------------------------------------------------------- when a request ends out of sight

const shown = new Map<string, number>();

/** A panel shows conversation `key` until the returned function is called. */
export function showingConversation(key: string): () => void {
  shown.set(key, (shown.get(key) ?? 0) + 1);
  return () => {
    const n = (shown.get(key) ?? 1) - 1;
    if (n > 0) shown.set(key, n);
    else shown.delete(key);
  };
}

const openers = new Set<(tabId: string) => void>();

/** The document shell opens a tab and its Assistant when a notice's Open is pressed; returns the unsubscribe. */
export function onOpenRunTab(f: (tabId: string) => void): () => void {
  openers.add(f);
  return () => {
    openers.delete(f);
  };
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/**
 * Says that conversation `key`'s request ended ("finished", "stopped", "could not finish"), unless its chat is on
 * screen to show it. Call before endRun: the run's tab is read from it.
 */
export function noticeIfAway(key: string, n: { title: string; text?: string; tone?: ToastTone }): void {
  if (shown.get(key)) return;
  const meta = runs.get(key)?.meta;
  const tabId = meta?.tabId;
  toast({
    tone: n.tone ?? "success",
    title: `Assistant ${n.title} in ${meta?.tabName ?? "another tab"}`,
    ...(n.text?.trim() ? { description: clip(n.text.trim(), 160) } : {}),
    ...(tabId && openers.size ? { action: { label: "Open", run: () => openers.forEach((f) => f(tabId)) } } : {}),
  });
}
