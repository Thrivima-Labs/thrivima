/**
 * Opens "Deleted designs" from anywhere (the end of the home's list, the Menu); the home shows it (DeletedSheet.tsx).
 * From another page it goes home first, and the home finds the wish waiting.
 */
import { navigateHash } from "../router";

const listeners = new Set<() => void>();
let waiting = false;

export function openDeleted(): void {
  if (listeners.size) {
    for (const f of [...listeners]) f();
    return;
  }
  waiting = true;
  navigateHash("");
}

export function onOpenDeleted(f: () => void): () => void {
  listeners.add(f);
  if (waiting) {
    waiting = false;
    f();
  }
  return () => void listeners.delete(f);
}
