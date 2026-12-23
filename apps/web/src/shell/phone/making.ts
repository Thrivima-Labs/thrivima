/**
 * A new design on its way, from the tap on "Make it" until its own screen shows the request at work. On a cheap phone
 * and a slow line that screen is seconds away: its code, the kernel, the 3D view. The person sees their words at once
 * instead (MakingStage.tsx), the request leaves at once (ai/agent/early.ts), and both can be stopped.
 *
 * Tiny, and free of the Assistant's code: the home's first load has it.
 */
import type { Early } from "../../ai/agent/early";
import type { LiveRun } from "../../ai/agent/runs";
import { lineLost } from "../../ui/lib/parts";

export interface Making {
  words: string;
  /** What the design is called. */
  name: string;
  /** The tap (ms). The design's own stage counts from it too, so the words under the cube go on where they were. */
  started: number;
  docId: string | null;
  /** The request as the design's stage will know it (ai/agent/runs.ts). */
  live: LiveRun;
  /** The design's own screen has it, and comes into sight in a moment: what is tapped is for that one. */
  over?: boolean;
  /** Back was tapped: the home, as soon as the design's screen has taken the request over. Leaving stops nothing. */
  home?: boolean;
}

/** What the home knows of the request, for sending it ahead. */
export interface EarlyAsk {
  docId: string;
  words: string;
  /** A signed-in person's design is on the server, on this branch; a guest's is in this browser. */
  branch: string | null;
  started: number;
}

/** The request sent ahead: asked for, sent, taken over by the design's chat, or not wanted any more. */
export interface Ticket {
  ask: EarlyAsk;
  early: Early | null;
  /** No more: its chat asks by itself, or nobody does. */
  off: boolean;
}

/** After this long nothing is coming, and whatever is under the card has to be seen. Without internet it says so, and waits. */
const GIVE_UP_MS = 60_000;
const giveUp = () => (lineLost() ? void (timer = setTimeout(giveUp, 5000)) : endMaking());

let now: Making | null = null;
let ticket: Ticket | null = null;
let undo: (() => Promise<unknown>) | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
/** Designs whose making was stopped before their chat had the request, and when: it must not start there after all. */
const stopped = new Map<string, number>();
const listeners = new Set<() => void>();
const discarded = new Set<() => void>();
const set = (next: Making | null) => {
  now = next;
  for (const l of [...listeners]) l();
};

export const makingNow = (): Making | null => now;
export const subscribeMaking = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** What was set has been drawn; or it is drawn later, on a page that is not in front. */
export const painted = (): Promise<void> => new Promise((f) => (setTimeout(f, 120), requestAnimationFrame(() => setTimeout(f, 0))));

/** The tap. */
export function beginMaking(words: string, name: string): void {
  const started = Date.now();
  clearTimeout(timer);
  timer = setTimeout(giveUp, GIVE_UP_MS);
  set({ words, name, started, docId: null, live: { steps: [], text: "", since: started, started } });
}

/** Its document exists. `discard` takes the document away again, for a Stop before anything was made in it. */
export function makingIn(docId: string, discard: () => Promise<unknown>): void {
  if (!now) return;
  undo = discard;
  set({ ...now, docId });
}

/** Until the words of the design's own stage have faded in under the card (phone.css): then nothing is seen of the change. */
const OVER_MS = 260;

/** The design's own screen has the request from here. */
export function handOver(docId: string | undefined): void {
  if (!now || now.over || now.docId !== docId) return;
  clearTimeout(timer);
  timer = setTimeout(endMaking, OVER_MS);
  set({ ...now, over: true });
}

/** The way back, before there is a request that would go on without this page. */
export function wantHome(): void {
  if (now && !now.over && !now.home) set({ ...now, home: true });
}

/** It is over, or something else has to be seen. */
export function endMaking(): void {
  clearTimeout(timer);
  undo = null;
  if (now) set(null);
}

/** News of the request while its design is not there yet (null: not even its document). */
export function noteMaking(docId: string | null, change: Partial<LiveRun>): void {
  if (now && now.docId === docId) set({ ...now, live: { ...now.live, ...change } });
}

/** Nobody takes the request sent ahead any more. */
function dropTicket(): void {
  if (!ticket) return;
  ticket.off = true;
  ticket.early?.stop();
  ticket = null;
}

/** Stop, or Back: as if it had never been asked. What to do with the words is the caller's. */
export function stopMaking(): void {
  const { docId } = now ?? {};
  const discard = undo;
  dropTicket();
  if (docId) stopped.set(docId, performance.now());
  endMaking();
  void discard?.().catch(() => undefined).then(() => {
    for (const l of [...discarded]) l();
  });
}
/** A stopped design's empty document is gone: a list that had it leaves it out. */
export const onDiscarded = (l: () => void): (() => void) => {
  discarded.add(l);
  return () => void discarded.delete(l);
};
/** `since`: when the chat that asks was opened. One opened after the Stop is of a design that was put back, and answers as any other. */
export const makingStopped = (docId: string | undefined, since = 0): boolean => (stopped.get(docId ?? "") ?? -1) >= since;

/** Sends the request ahead. Settles once it is on its way, or it is clear that the design's chat has to send it. */
export async function sendEarly(ask: EarlyAsk): Promise<void> {
  dropTicket();
  const mine: Ticket = (ticket = { ask, early: null, off: false });
  try {
    await (await import("../../ai/agent/early")).askEarly(mine);
  } catch {
    /* its code did not come: the design's chat asks, as it does without all this */
  }
}

/** The chat of `docId` begins with these words: the request sent ahead for them is its own from here. */
export function takeEarly(docId: string | undefined, words: string): { early: Early | null; started: number; wait?: LiveRun["wait"] } | null {
  const t = ticket;
  if (!t || t.ask.docId !== docId) return null;
  ticket = null;
  // Not sent yet: too late for that now. Other words: not this request.
  t.off = true;
  if (t.ask.words !== words) t.early?.stop();
  // Waited too long for this chat, it has given its coins back: the chat asks anew, under an id of its own.
  const early = t.ask.words === words && t.early?.take() ? t.early : null;
  return { early, started: t.ask.started, wait: now?.docId === docId ? now?.live.wait : undefined };
}
