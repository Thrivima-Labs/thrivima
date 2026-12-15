/**
 * Which context each Component is being edited in (R6). Set by the
 * assembly's Edit in context, cleared by the Component's Exit; kept for the
 * browser tab's session so a reload stays in context.
 */
import { useSyncExternalStore } from "react";

const KEY = "graphicad.activeContext";
let state: Record<string, string> = load();
const listeners = new Set<() => void>();

function load(): Record<string, string> {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

/** Edit `studio` in context `ctx` (null leaves context). */
export function setActiveContext(studio: string, ctx: string | null): void {
  const next = { ...state };
  if (ctx) next[studio] = ctx;
  else delete next[studio];
  state = next;
  try {
    sessionStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // Private windows may refuse storage; the context still holds for this page.
  }
  for (const l of listeners) l();
}

export const activeContext = (studio: string): string | null => state[studio] ?? null;

export function useActiveContext(studio: string): string | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state[studio] ?? null,
  );
}
