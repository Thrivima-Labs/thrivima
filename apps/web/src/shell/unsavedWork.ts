/**
 * Work on screen that the document does not hold yet, such as a sketch being
 * edited (arm report F1). While there is any, the header's save chip says so
 * instead of "Saved", and closing or reloading the tab asks first.
 */
import { useSyncExternalStore } from "react";

const items = new Map<string, string>();
const listeners = new Set<() => void>();
let snapshot: readonly string[] = [];

function onBeforeUnload(e: BeforeUnloadEvent) {
  // Browsers show their own wording; setting returnValue is what asks.
  e.preventDefault();
  e.returnValue = "";
}

function changed() {
  snapshot = [...items.values()];
  if (typeof window !== "undefined") {
    if (items.size) window.addEventListener("beforeunload", onBeforeUnload);
    else window.removeEventListener("beforeunload", onBeforeUnload);
  }
  for (const l of listeners) l();
}

/** Marks `key` as unsaved work, described by `label` ("Sketch 1"). */
export function markUnsaved(key: string, label: string): void {
  if (items.get(key) === label) return;
  items.set(key, label);
  changed();
}

export function clearUnsaved(key: string): void {
  if (!items.delete(key)) return;
  changed();
}

/** The labels of the unsaved work, in the order it began. */
export function unsavedWork(): readonly string[] {
  return snapshot;
}

export function useUnsavedWork(): readonly string[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    unsavedWork,
    unsavedWork,
  );
}
