/**
 * "Looking at" for the status strip: the open studio's direction of view, in
 * words ("top-front-right"). The orientation block's frame publishes it when
 * the nearest facet changes, never per frame. On its own, with no import from
 * the viewport: the status strip reads it without pulling three.js into the
 * chunk it lives in.
 */
import { useSyncExternalStore } from "react";

let looking: string | null = null;
const listeners = new Set<() => void>();

/** The view control says which way the open studio looks (null when it goes away). */
export function publishLooking(words: string | null) {
  if (words === looking) return;
  looking = words;
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** "top-front-right", or null when no studio with an orientation block is open. */
export function useLooking(): string | null {
  return useSyncExternalStore(subscribe, () => looking, () => null);
}
