/**
 * What the document's Undo would revert, for its label and the header's
 * tooltip ("Undo: Delete Fillet 1", plan 2.6.3). Sessions keep no "next undo"
 * accessor, so it is read off their history: each edit pushes its summary,
 * each "Undo: …" entry pops one, as both undo stacks do. In server mode only
 * this user's edits count (the server keeps one stack per user), and only
 * those seen since the document opened: earlier ones give a plain "Undo".
 *
 * Tabs that register their own document-level Undo (Component, Assembly,
 * Drawing, BOM) can label it with `documentUndoLabel` too.
 */
import type { HistoryEntry } from "../doc/types";

const PAST_TO_IMPERATIVE: [RegExp, string][] = [
  [/^Added\b/, "Add"],
  [/^Deleted\b/, "Delete"],
  [/^Renamed\b/, "Rename"],
  [/^Unsuppressed\b/, "Unsuppress"],
  [/^Suppressed\b/, "Suppress"],
  [/^Reordered\b/, "Reorder"],
  [/^Edited\b/, "Edit"],
  [/^Removed\b/, "Remove"],
  [/^Moved\b/, "Move"],
];

/** "Deleted Fillet 1" → "Delete Fillet 1": a label says what the button will do. */
export function imperative(summary: string): string {
  for (const [re, verb] of PAST_TO_IMPERATIVE) if (re.test(summary)) return summary.replace(re, verb);
  return summary;
}

/** The summary of the edit the next Undo reverts, or null when the history does not say. */
export function nextUndoSummary(history: readonly HistoryEntry[], userId?: string): string | null {
  const stack: string[] = [];
  for (const h of history) {
    if (userId && h.user !== userId) continue;
    const s = h.summary ?? "";
    if (s.startsWith("Undo: ")) stack.pop();
    else stack.push(s.startsWith("Redo: ") ? s.slice(6) : s);
  }
  return stack.at(-1) || null;
}

/** Whether the history says something was undone and may be done again: an edit made since then ends that. */
export function hasUndone(history: readonly HistoryEntry[], userId?: string): boolean {
  let n = 0;
  for (const h of history) {
    if (userId && h.user !== userId) continue;
    const s = h.summary ?? "";
    n = s.startsWith("Undo: ") ? n + 1 : s.startsWith("Redo: ") ? Math.max(0, n - 1) : 0;
  }
  return n > 0;
}

/** "Undo: Delete Fillet 1", or "Undo" when the history does not say what. */
export function documentUndoLabel(session: { history(): readonly HistoryEntry[] }, userId?: string): string {
  let summary: string | null = null;
  try {
    summary = nextUndoSummary(session.history(), userId);
  } catch {
    summary = null;
  }
  return summary ? `Undo: ${imperative(summary)}` : "Undo";
}
