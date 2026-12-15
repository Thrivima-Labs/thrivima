/**
 * Which dock panel is open, remembered per browser.
 *
 * The first time somebody opens a document the dock shows the **Assistant** —
 * describing a part and having it built is the way most people start — and from
 * then on it opens on whatever they left open, including nothing at all. Closing
 * is therefore a remembered choice, stored as a sentinel rather than as "unset",
 * so the panel does not reopen itself on the next visit.
 */

export const DOCK_PREF_KEY = "graphicad.dock.panel";

/** Stored when the user closed the panel: "nothing open", as a decision. */
export const DOCK_CLOSED = "-";

/** Panel opened by default on a desktop browser that has never made a choice. */
export const DOCK_DEFAULT: string | null = "assistant";

type Readable = Pick<Storage, "getItem">;
type Writable = Pick<Storage, "setItem">;

/** The remembered panel id, `null` for "the user closed it", or the Assistant on a first run. */
export function loadDockPreference(storage: Readable | null = safeStorage()): string | null {
  if (!storage) return DOCK_DEFAULT;
  try {
    const raw = storage.getItem(DOCK_PREF_KEY);
    if (raw == null) return DOCK_DEFAULT;
    return raw === DOCK_CLOSED ? null : raw;
  } catch {
    // A blocked storage (private mode, disabled cookies) must not break the app.
    return DOCK_DEFAULT;
  }
}

/** Remember the open panel; `null` records that the user closed it. */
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
