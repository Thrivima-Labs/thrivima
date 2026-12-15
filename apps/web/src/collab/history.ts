/**
 * The Versions & history change list (CO-3, SH-19): the server's persisted
 * history (`GET /documents/{id}/branches/{b}/history`, newest first, paged)
 * plus the ops that arrive live over the session, merged by sequence number
 * and grouped by author. Pure, so vitest covers it.
 */

import type { Document } from "../doc/types";
import { changesFromOps, rewordHistory } from "./entryWords";
import { type BadgeKind, changeBadge } from "./timeline";

/** One change as the panel shows it. */
export interface HistoryItem {
  seq: number;
  /** Null when the author is unknown (local mode is always "You"). */
  userId: string | null;
  userName: string;
  /** Epoch milliseconds. */
  time: number;
  summary: string;
  kind: "do" | "undo" | "redo";
  /** What kind of change it was (timeline.ts); from the op when the server sent it. */
  badge?: BadgeKind;
}

/** Consecutive changes by one person, newest first. */
export interface HistoryGroup {
  key: string;
  userId: string | null;
  userName: string;
  items: HistoryItem[];
}

/** One entry of gc-server's HistoryResponse (`ops`). */
export interface ServerHistoryEntry {
  seq: number;
  user: { id: string; name: string };
  client: number;
  time_ms: number;
  kind: "do" | "undo" | "redo";
  undo_of: number | null;
  summary: string;
  /** The op itself; batches get a better summary than the server's "N changes". */
  op?: unknown;
  /** Its inverse, for entity edits (`set_entry`): their old values, to word the change. */
  inverse?: unknown;
}

/** Looks up a feature's name by tab and feature id (the document as it is now). */
export type FeatureNamer = (tab: string, feature: string) => string | undefined;

export interface ServerHistoryPage {
  branch: string;
  head_seq: number;
  ops: ServerHistoryEntry[];
  next_before: number | null;
}

/**
 * gc-server's words, tidied where they repeat themselves (design critic):
 * "Created Component Component 3" reads "Added Component 3", and
 * "Created SCAD file model.scad" reads "Added OpenSCAD file model.scad".
 */
export function tidySummary(summary: string): string {
  const m = /^Created (Component|SCAD file|Assembly|Drawing|BOM|Manufacture) (.+)$/.exec(summary);
  if (!m) return summary;
  const [, kind, tab] = m;
  if (kind === "SCAD file") return `Added OpenSCAD file ${tab}`;
  return tab.toLowerCase().startsWith(kind.toLowerCase()) ? `Added ${tab}` : `Added ${kind} ${tab}`;
}

/**
 * One persisted change for the panel. Entity edits (assemblies, drawings,
 * BOMs, part properties) are worded from their op and inverse with names
 * from `doc`, the document as it is now (F31).
 */
export function fromServer(e: ServerHistoryEntry, name?: FeatureNamer, doc?: Document | null): HistoryItem {
  // An undo's op is the inverse of the change it undoes.
  const entities = e.inverse != null ? (e.kind === "undo" ? changesFromOps(e.inverse, e.op) : changesFromOps(e.op, e.inverse)) : null;
  // Only the server's generic "N changes" is replaced; a merge or other named batch keeps its words.
  const summary =
    rewordHistory(e.summary, entities, doc) ?? ((e.kind === "do" && /^\d+ changes$/.test(e.summary) && batchSummary(e.op, name)) || tidySummary(e.summary));
  return { seq: e.seq, userId: e.user.id, userName: e.user.name, time: e.time_ms, summary, kind: e.kind, badge: changeBadge({ kind: e.kind, summary }, e.op) };
}

type AnyOp = { op?: string; ops?: unknown[]; tab?: string; feature?: unknown; name?: unknown };

/**
 * A batch in words, where gc-server says only "N changes": "Edited Sketch 1"
 * when every op touches one feature, "Added Sketch 1 and Extrude 1" when it
 * adds features. Null when no such summary fits (the server's stands).
 */
export function batchSummary(op: unknown, name?: FeatureNamer): string | null {
  const root = op as AnyOp | null;
  if (!root || root.op !== "batch" || !Array.isArray(root.ops)) return null;
  const flat: AnyOp[] = [];
  const walk = (o: AnyOp) => (o.op === "batch" && Array.isArray(o.ops) ? o.ops.forEach((x) => walk(x as AnyOp)) : flat.push(o));
  walk(root);
  if (flat.length < 2) return null;
  const added = flat.filter((o) => o.op === "add_feature").map((o) => (o.feature as { name?: unknown } | undefined)?.name).filter((n): n is string => typeof n === "string");
  if (added.length) {
    const list = added.length === 1 ? added[0] : added.length === 2 ? `${added[0]} and ${added[1]}` : `${added[0]} and ${added.length - 1} more`;
    return `Added ${list}`;
  }
  // A batch that makes tabs (a template, an assistant's set-up) names them.
  const tabs = flat.filter((o) => o.op === "create_tab").map((o) => (o.tab as unknown as { name?: unknown } | undefined)?.name).filter((n): n is string => typeof n === "string");
  if (tabs.length) {
    const rest = flat.length - tabs.length;
    const list = tabs.length <= 3 ? tabs.join(tabs.length === 2 ? " and " : ", ").replace(/, ([^,]*)$/, " and $1") : `${tabs[0]}, ${tabs[1]} and ${tabs.length - 2} more tabs`;
    return `Added ${list}${rest ? `; ${rest === 1 ? "1 more change" : `${rest} more changes`}` : ""}`;
  }
  const perFeature = new Set(flat.map((o) => (typeof o.feature === "string" && typeof o.tab === "string" ? `${o.tab}\u0000${o.feature}` : "")));
  if (perFeature.size === 1 && !perFeature.has("")) {
    const [tab, feature] = [...perFeature][0].split("\u0000");
    const n = name?.(tab, feature);
    if (n) return `Edited ${n}`;
  }
  if (flat.every((o) => o.op === "set_variable")) return `Changed ${flat.length} variables`;
  if (flat.every((o) => o.op === "set_doc_variable")) {
    // The Document variables panel renames as a delete and an add in one batch.
    const gone = flat.filter((o) => (o as { expr?: unknown }).expr == null);
    if (flat.length === 2 && gone.length === 1) return `Renamed document variable ${gone[0].name} to ${flat.find((o) => o !== gone[0])!.name}`;
    return `Changed ${flat.length} document variables`;
  }
  return null;
}

/**
 * Persisted and live changes in one newest-first list. A change the server
 * already returned wins over its live copy: the server's time and author name
 * are the record.
 */
export function mergeHistory(persisted: readonly HistoryItem[], live: readonly HistoryItem[]): HistoryItem[] {
  const bySeq = new Map<number, HistoryItem>();
  for (const e of live) bySeq.set(e.seq, e);
  for (const e of persisted) bySeq.set(e.seq, e);
  return [...bySeq.values()].sort((a, b) => b.seq - a.seq);
}

/** Changes further apart than this start a new group even when one person made both. */
export const GROUP_GAP_MS = 30 * 60_000;

/**
 * Groups consecutive changes by the same person (newest first) while each is
 * within `gapMs` of the one after it, so one sitting reads as one block.
 */
export function groupHistory(items: readonly HistoryItem[], gapMs = GROUP_GAP_MS): HistoryGroup[] {
  const groups: HistoryGroup[] = [];
  for (const item of items) {
    const g = groups.at(-1);
    const prev = g?.items.at(-1);
    const sameAuthor = g && (g.userId ?? g.userName) === (item.userId ?? item.userName);
    if (g && prev && sameAuthor && Math.abs(prev.time - item.time) <= gapMs) g.items.push(item);
    else groups.push({ key: `g${item.seq}`, userId: item.userId, userName: item.userName, items: [item] });
  }
  return groups;
}
