/**
 * The ready-made design being opened: from the tap on the home until it is drawn, its picture stands where it will be
 * (ExamplePicture.tsx), over the home, the loading screen and the empty canvas alike. And what the design's card says
 * then (ai/agent/simpleTalk.ts): it is no message in the chat, because nobody asked the Assistant for anything.
 */
import { SIMPLE_EXAMPLES, type SimpleExampleId } from "../make";

export interface Opening {
  id: SimpleExampleId;
  /** The document, once there is one. */
  docId: string | null;
}

let now: Opening | null = null;
const listeners = new Set<() => void>();
const set = (next: Opening | null) => {
  now = next;
  for (const l of [...listeners]) l();
};

export const openingExample = (): Opening | null => now;
export const subscribeOpening = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** False while one is on its way: the second tap of a double tap makes nothing. */
export function startOpening(id: SimpleExampleId): boolean {
  if (now) return false;
  set({ id, docId: null });
  return true;
}
export const endOpening = (): void => void (now && set(null));

let n = 0;
const cards = new Map<string, { id: string; example: SimpleExampleId }>();
/** It has a document now. Opened once more it is said once more, so the card gets a name of its own each time. */
export function openedAs(docId: string): void {
  if (!now) return;
  cards.set(docId, { id: `example-${++n}`, example: now.id });
  set({ ...now, docId });
}
/** What to say about `docId` when it was opened as a ready-made design on this visit (English: it goes through phrase()). */
export function madeReady(docId: string | undefined): { id: string; text: string } | null {
  const c = docId ? cards.get(docId) : undefined;
  return c ? { id: c.id, text: SIMPLE_EXAMPLES.find((x) => x.id === c.example)!.ready } : null;
}
