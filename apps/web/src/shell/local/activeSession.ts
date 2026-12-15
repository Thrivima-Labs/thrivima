/**
 * The local document open on the page, for code outside it that acts on it
 * (the guest tour, shell/tour): its session and id. LocalDocumentPage sets it
 * while it is mounted.
 */
import type { LocalSession } from "../../doc/session";

let active: { docId: string; session: LocalSession } | null = null;
const listeners = new Set<() => void>();

export function setActiveLocal(a: { docId: string; session: LocalSession } | null): void {
  active = a;
  for (const f of listeners) f();
}
export const activeLocal = () => active;
export function subscribeActiveLocal(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}
