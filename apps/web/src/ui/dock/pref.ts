/**
 * Default right-dock panel for desktop document sessions.
 *
 * Opening a document on desktop always opens the **Assistant** AI chat panel
 * by default — users can still close it (`Esc` / Close) or switch to another
 * dock panel during their session, and a previous close never leaves future
 * documents starting without the AI chat.
 */

export const DOCK_PREF_KEY = "graphicad.dock.panel";

/** Legacy sentinel previously written when the user closed the panel. */
export const DOCK_CLOSED = "-";

/** Panel opened by default on desktop when a document loads. */
export const DOCK_DEFAULT: string | null = "assistant";

type Readable = Pick<Storage, "getItem">;
type Writable = Pick<Storage, "setItem">;

/** Returns the default panel (`"assistant"`) so AI chat is always open on desktop document load. */
export function loadDockPreference(_storage: Readable | null = safeStorage()): string | null {
  return DOCK_DEFAULT;
}

/** Remember the last panel choice for diagnostics; desktop document loads still default to Assistant. */
export function saveDockPreference(active: string | null, storage: Writable | null = safeStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(DOCK_PREF_KEY, active ?? DOCK_CLOSED);
  } catch {
    // Same as above: a preference is not worth an exception.
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}
