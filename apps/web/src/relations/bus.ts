/**
 * Opening the Relationships view from anywhere (the navigator's button, the
 * command palette, a Component's Variables panel, the Relations card): one
 * request at a time, held until the view closes.
 */
import { useSyncExternalStore } from "react";

export interface RelationsRequest {
  /** A node to select and centre (a tab id). */
  focus?: string;
  /** A variable to trace; `tab` for a Component's own. */
  variable?: { name: string; tab?: string };
  n: number;
}

let current: RelationsRequest | null = null;
let n = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function openRelations(req: Omit<RelationsRequest, "n"> = {}) {
  current = { ...req, n: ++n };
  emit();
}

export function closeRelations() {
  if (!current) return;
  current = null;
  emit();
}

export function useRelationsRequest(): RelationsRequest | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
    () => null,
  );
}
