/**
 * Keys typed for a new document's name before its name field exists. "New
 * document" creates the document on the server and opens it, which takes a
 * few seconds; someone who starts typing the name at once used to lose every
 * key until the field appeared (the title came out as its last letter). From
 * the click, keys that aren't aimed at a field are kept here, and the name
 * field starts with them.
 */

interface Buffer {
  text: string;
  /** Enter was pressed: the name is finished. */
  enter: boolean;
}

const MAX = 120;
/** Long enough for a slow open, short enough that a forgotten buffer never takes keys meant for something else. */
const EXPIRE_MS = 20_000;

let state: { buf: Buffer; off: () => void; timer: ReturnType<typeof setTimeout> } | null = null;

const inField = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el?.closest?.("input, textarea, select, [contenteditable=''], [contenteditable='true']");
};

/** What one key does to the buffer; null when the key is not for it. Pure, for the tests. */
export function typeaheadKey(buf: Buffer, e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "isComposing">): Buffer | null {
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || buf.enter) return null;
  if (e.key === "Backspace") return { ...buf, text: buf.text.slice(0, -1) };
  if (e.key === "Enter") return buf.text.trim() ? { ...buf, enter: true } : null;
  if (e.key.length === 1 && buf.text.length < MAX) return { ...buf, text: buf.text + e.key };
  return null;
}

/** Starts keeping keys (from the click on New document). */
export function startNameTypeahead(): void {
  if (typeof window === "undefined") return;
  stopNameTypeahead();
  const buf: Buffer = { text: "", enter: false };
  const onKey = (e: KeyboardEvent) => {
    if (!state || inField(e.target)) return;
    const next = typeaheadKey(state.buf, e);
    if (!next) return;
    // Kept for the name, so not a shortcut too (E would open Extrude in the new document).
    e.preventDefault();
    e.stopPropagation();
    state.buf = next;
  };
  window.addEventListener("keydown", onKey, true);
  state = { buf, off: () => window.removeEventListener("keydown", onKey, true), timer: setTimeout(stopNameTypeahead, EXPIRE_MS) };
}

export function stopNameTypeahead(): void {
  if (!state) return;
  state.off();
  clearTimeout(state.timer);
  state = null;
}

/** What was typed (null when nothing), and stops keeping keys: the name field takes over. */
export function takeNameTypeahead(): Buffer | null {
  const buf = state?.buf ?? null;
  stopNameTypeahead();
  return buf && buf.text ? buf : null;
}
