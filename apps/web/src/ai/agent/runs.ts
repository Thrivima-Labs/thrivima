/**
 * Assistant requests in progress, one at most per conversation (per document
 * tab), kept outside the panel. Switching to another tab unmounts that tab's
 * panel; its request carries on here and writes its reply to its own
 * conversation (conversation.ts), and the panel shows it again on return.
 * Leaving a server document does not end it either: its connection is held
 * open until it is done (shell/server/heldSessions.ts). On a phone's simple
 * view leaving a local guest document does not end it either (shell/heldSessions.ts).
 * A stopped request saves the steps it had finished, at once, as one undo step (loop.ts).
 */
import { toast, type ToastTone } from "../../ui";
import { isSimpleView } from "../../ui/layout/simpleView";
import type { Step, WaitSignal } from "./loop";

/** What the chat shows while a request runs: its steps, the words so far, a tool call still arriving. */
export interface LiveRun {
  steps: Step[];
  text: string;
  draft?: { title: string; chars: number } | null;
  /** What the wait is before an answer's first words: sent, in the host's queue, or thinking (loop.ts). */
  wait?: WaitSignal | null;
  /** When it last showed progress (ms). */
  since: number;
  /** When the last words arrived (ms): the status line says "Writing" only while they are still coming. */
  wroteAt?: number;
  /** When the request started (ms): the whole wait, where `since` is the current step's. */
  started?: number;
  /** The connection is gone and the step waits to be sent again (patient.ts). */
  offline?: boolean;
}

export interface RunMeta {
  /** The document tab the request works on, for the tab strip's busy mark. */
  tabId?: string;
  /** The tab's name when the request started, for the notice when it ends elsewhere. */
  tabName?: string;
  /** The document, so its connection stays open while the request runs. */
  docId?: string;
  /** The branch: each branch's requests are its own. */
  branch?: string | null;
  /** When the person asked for it (ms), if that was before the run could start: the home sends the first step itself. */
  started?: number;
}

interface Run {
  live: LiveRun;
  abort: AbortController;
  meta: RunMeta;
}

const runs = new Map<string, Run>();
const listeners = new Set<() => void>();
let busyTabs: readonly string[] = [];
let busyDocs: readonly string[] = [];

function changed(): void {
  const tabs = [...new Set([...runs.values()].map((r) => r.meta.tabId).filter((t): t is string => !!t))].sort();
  // Same contents, same array: useSyncExternalStore re-renders only on a real change.
  if (tabs.join("\n") !== busyTabs.join("\n")) busyTabs = tabs;
  const docs = [...new Set([...runs.values()].map((r) => r.meta.docId).filter((d): d is string => !!d))].sort();
  if (docs.join("\n") !== busyDocs.join("\n")) busyDocs = docs;
  for (const f of [...listeners]) f();
}

if (typeof window !== "undefined") {
  // Closing or reloading the page ends its requests. Ask first when one has work to lose; if the user goes anyway,
  // what is finished is saved on the way out.
  window.addEventListener("beforeunload", (e) => {
    if (![...runs.values()].some((r) => r.live.steps.some((s) => s.mutates && s.status === "ok"))) return;
    e.preventDefault();
    e.returnValue = "";
  });
  window.addEventListener("pagehide", () => stopAllRuns());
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

/** Documents with a request running, sorted, for the home's "Making…"; the same array until that set changes. */
export const busyDocIds = (): readonly string[] => busyDocs;

/** Whether a request works on document `docId` (on one branch, where one is given). */
export const hasRunOf = (docId: string, branch?: string | null): boolean =>
  [...runs.values()].some((r) => r.meta.docId === docId && (branch === undefined || (r.meta.branch ?? null) === branch));

/** Starts conversation `key`'s request; null while one is already running there. */
export function startRun(key: string, meta: RunMeta): AbortController | null {
  if (runs.has(key)) return null;
  const abort = new AbortController();
  runs.set(key, { live: { steps: [], text: "", since: Date.now(), started: meta.started ?? Date.now() }, abort, meta });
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

/** Stop: the steps already finished are saved as one undo step, and the chat offers Undo and Continue. */
export function stopRun(key: string): void {
  runs.get(key)?.abort.abort();
}

/** Stops every request on document `docId` (optionally of one branch). Each has saved its finished steps when this returns. */
export function stopRunsOf(docId: string, branch?: string | null): void {
  for (const r of runs.values()) {
    if (r.meta.docId !== docId) continue;
    if (branch !== undefined && (r.meta.branch ?? null) !== branch) continue;
    r.abort.abort();
  }
}

const cut = new WeakSet<AbortController>();
/** Whether this request was ended by somebody signing in or out, not by its Stop: "Stopped." would be news to them. */
export const wasCut = (abort: AbortController): boolean => cut.has(abort);

/**
 * Stops every request: the person signs in or out. `of`: only those on a design it is true for. Returns their designs,
 * the one asked for last at the end.
 */
export function stopAllRuns(of: (docId: string | undefined) => boolean = () => true): string[] {
  const docs: string[] = [];
  for (const { meta, abort } of [...runs.values()].filter((r) => of(r.meta.docId))) {
    cut.add(abort);
    abort.abort();
    if (meta.docId) docs.push(meta.docId);
  }
  return docs;
}

const runsOf = (docId: string, branch: string | null) => [...runs.values()].some((r) => r.meta.docId === docId && (r.meta.branch ?? null) === branch);

/** Resolves when no request is left running on this document and branch; null when none is running now. */
export function whenRunsEnd(docId: string, branch: string | null): Promise<void> | null {
  if (!runsOf(docId, branch)) return null;
  return new Promise((resolve) => {
    const off = subscribeRuns(() => {
      if (runsOf(docId, branch)) return;
      off();
      resolve();
    });
  });
}

// ---------------------------------------------------------------- which document the page shows

let openDoc: string | null | undefined;

/** The page shows document `docId` until the returned function is called. */
export function documentOpened(docId: string): () => void {
  openDoc = docId;
  return () => {
    if (openDoc === docId) openDoc = null;
  };
}

/** The page has left document `docId`: a tool that acts on the page would act on something else. */
export const documentAway = (docId: string): boolean => openDoc !== undefined && openDoc !== docId;

const endings = new Set<Promise<unknown>>();
/** A request has stopped and its coins are being asked for: `p` ends with the answer. */
export function noteEnding<T>(p: Promise<T>): Promise<T> {
  endings.add(p);
  const over = () => void endings.delete(p);
  p.then(over, over);
  return p;
}

/** Until no request runs and none is owed its coins any more, `ms` at the longest: only the person who sent it can ask for them. */
export async function runsOver(ms: number): Promise<void> {
  const until = Date.now() + ms;
  for (let quiet = 0; quiet < 2 && Date.now() < until; ) {
    quiet = runs.size || endings.size ? 0 : quiet + 1;
    if (quiet < 2) await new Promise((f) => setTimeout(f, 40));
  }
}

/** Its page was left, or shows another branch: its requests stop. On a phone's simple view they go on, and end by themselves. */
export function documentLeft(docId: string, branch?: string | null): void {
  if (!isSimpleView()) stopRunsOf(docId, branch);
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

/** Whether a panel shows conversation `key` now. */
export const isShowing = (key: string): boolean => !!shown.get(key);

const openers = new Set<(tabId: string) => void>();

/** The document shell opens a tab and its Assistant when a notice's Open is pressed; returns the unsubscribe. */
export function onOpenRunTab(f: (tabId: string) => void): () => void {
  openers.add(f);
  return () => {
    openers.delete(f);
  };
}

export interface RunPlace {
  docId: string;
  branch: string | null;
  tabId?: string;
}
const docOpeners = new Set<(d: RunPlace) => void>();

/** The app opens a document when the notice of a request in one that was left is pressed; returns the unsubscribe. */
export function onOpenRunDocument(f: (d: RunPlace) => void): () => void {
  docOpeners.add(f);
  return () => {
    docOpeners.delete(f);
  };
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/**
 * Says that conversation `key`'s request ended ("finished", "stopped", "could not finish"), unless its chat is on
 * screen to show it. Call before endRun: the run's tab is read from it. The simple view has its own words (awayNews.ts).
 */
export function noticeIfAway(key: string, n: { title: string; text?: string; tone?: ToastTone }): void {
  if (shown.get(key)) return;
  const meta = runs.get(key)?.meta;
  const tabId = meta?.tabId;
  const away = meta?.docId && documentAway(meta.docId) ? meta.docId : null;
  const open = away
    ? docOpeners.size ? () => docOpeners.forEach((f) => f({ docId: away, branch: meta?.branch ?? null, tabId })) : null
    : tabId && openers.size ? () => openers.forEach((f) => f(tabId)) : null;
  toast({
    tone: n.tone ?? "success",
    title: `Assistant ${n.title} in ${meta?.tabName ?? "another tab"}`,
    ...(n.text?.trim() ? { description: clip(n.text.trim(), 160) } : {}),
    ...(open ? { action: { label: "Open", run: open } } : {}),
  });
}
