/**
 * One overlaid dock at a time on phones and tablets (mobile pass): the
 * feature tree's drawer and the right panel both cover the model there, so
 * opening one closes the other. Docks announce themselves when they open and
 * close when another announces. A floating dialog (a feature dialog) opening
 * announces itself as a "dialog": phone sheets then drop to peek, so the
 * dialog and the model above it stay in view, and nothing closes.
 */
export type SheetKind = "sheet" | "dialog";

const bus = typeof EventTarget === "undefined" ? null : new EventTarget();

export function announceSheet(id: string, kind: SheetKind = "sheet"): void {
  bus?.dispatchEvent(new CustomEvent("sheet-open", { detail: { id, kind } }));
}

/** Calls `other(kind)` whenever something other than `id` opens; returns the unsubscribe. */
export function onOtherSheet(id: string, other: (kind: SheetKind) => void): () => void {
  if (!bus) return () => {};
  const on = (e: Event) => {
    const d = (e as CustomEvent<{ id: string; kind: SheetKind }>).detail;
    if (d.id !== id) other(d.kind);
  };
  bus.addEventListener("sheet-open", on);
  return () => bus.removeEventListener("sheet-open", on);
}
