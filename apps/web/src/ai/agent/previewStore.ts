/**
 * What the Assistant is drawing in a tab while a request runs, held outside
 * the tab's component. A request outlives the component it started in (the
 * user switches tabs and back, runs.ts), and its host still reaches the old
 * component: with the preview in that component's state, the new one drew
 * the saved model until the request ended. Keyed by document, branch and tab,
 * so whichever component shows the tab now draws the same preview.
 */
import { useSyncExternalStore } from "react";

export interface AiPreview<T> {
  value: T;
  /**
   * The request has committed: the preview stays on screen until the tab's
   * own rebuild replaces it (no flash of the old model), and only then goes.
   */
  settling: boolean;
}

const entries = new Map<string, AiPreview<unknown>>();
const listeners = new Set<() => void>();

const emit = () => {
  for (const l of listeners) l();
};

export function aiPreviewKey(docId: string, branch: string | null | undefined, tab: string): string {
  return `${docId}|${branch ?? ""}|${tab}`;
}

/** Shows `value` as the request's work so far; null takes the preview away. */
export function setAiPreview<T>(key: string, value: T | null): void {
  if (value == null) {
    if (!entries.delete(key)) return;
  } else {
    entries.set(key, { value, settling: false });
  }
  emit();
}

/** The request committed: keep the preview until the tab's next rebuild. */
export function settleAiPreview(key: string): void {
  const e = entries.get(key);
  if (!e || e.settling) return;
  entries.set(key, { ...e, settling: true });
  emit();
}

/** The tab's own rebuild arrived: a committed request's preview has done its job. */
export function rebuiltUnderAiPreview(key: string): void {
  if (entries.get(key)?.settling) setAiPreview(key, null);
}

export function peekAiPreview<T>(key: string): AiPreview<T> | null {
  return (entries.get(key) as AiPreview<T> | undefined) ?? null;
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useAiPreview<T>(key: string): T | null {
  return useSyncExternalStore(subscribe, () => (entries.get(key) as AiPreview<T> | undefined)?.value ?? null);
}

/** Active branch per open document, maintained by DocumentShell so studios without a branch prop can scope previews and runs. */
const activeBranches = new Map<string, string | null>();
const branchListeners = new Set<() => void>();

export function setActiveBranch(docId: string, branch: string | null): void {
  const prev = activeBranches.get(docId);
  if (prev === branch && activeBranches.has(docId)) return;
  activeBranches.set(docId, branch);
  for (const l of branchListeners) l();
}

export function activeBranchOf(docId: string | undefined): string | null {
  return docId ? (activeBranches.get(docId) ?? null) : null;
}

function subscribeBranch(l: () => void): () => void {
  branchListeners.add(l);
  return () => branchListeners.delete(l);
}

export function useActiveBranch(docId: string | undefined): string | null {
  return useSyncExternalStore(subscribeBranch, () => activeBranchOf(docId), () => null);
}
