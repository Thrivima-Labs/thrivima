import type { Document } from "../../../doc/types";

/** An assembly's content: Undo on a change card is safe only while the tab still matches it. */
export function asmFingerprint(doc: Document, tab: string): string {
  const t = doc.tabs[tab];
  return t?.kind.type === "assembly" ? JSON.stringify((t.kind as { collections?: unknown }).collections ?? null) : "";
}
