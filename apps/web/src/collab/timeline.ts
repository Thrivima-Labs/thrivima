/**
 * The history as a timeline (R6): each change carries a badge that says what kind of change
 * it was, with the same marks the review's Changes list uses (R5-C2's added,
 * removed and changed), plus undo, redo, merge and restore; and saved
 * versions sit in the timeline at the change they were saved after, so the
 * list reads "V2 · Extrude 1 depth · V1 · …": versions and changes in one
 * sequence, so it is clear which changes a version holds.
 * Pure, so vitest covers it.
 */
import type { Version } from "../api/types";
import type { HistoryGroup, HistoryItem } from "./history";

export type BadgeKind = "add" | "del" | "mod" | "undo" | "redo" | "merge" | "restore";

export const BADGE_WORDS: Record<BadgeKind, string> = {
  add: "Added",
  del: "Removed",
  mod: "Changed",
  undo: "Undo",
  redo: "Redo",
  merge: "Merge",
  restore: "Restore",
};

type AnyOp = { op?: string; ops?: unknown[]; expr?: unknown; value?: unknown };

const ADDS = new Set(["add_feature", "create_tab"]);
const DELETES = new Set(["delete_feature", "delete_tab"]);
/** Ops whose null value deletes what they name. */
const SETTERS = new Set(["set_variable", "set_doc_variable", "set_config_value", "set_entry", "set_param"]);

function flat(op: unknown): AnyOp[] {
  const o = op as AnyOp | null;
  if (!o || typeof o !== "object") return [];
  return o.op === "batch" && Array.isArray(o.ops) ? o.ops.flatMap(flat) : [o];
}

const removes = (o: AnyOp) => DELETES.has(o.op ?? "") || (SETTERS.has(o.op ?? "") && ("expr" in o ? o.expr == null : "value" in o && o.value == null));

/** What kind of change an entry is, from its op when the server sent it, else from its words. */
export function changeBadge(e: Pick<HistoryItem, "kind" | "summary">, op?: unknown): BadgeKind {
  if (e.kind === "undo") return "undo";
  if (e.kind === "redo") return "redo";
  if (/^Merged\b/.test(e.summary)) return "merge";
  if (/^Restored\b/.test(e.summary)) return "restore";
  const ops = flat(op);
  if (ops.length) {
    if (ops.every((o) => ADDS.has(o.op ?? ""))) return "add";
    if (ops.every(removes)) return "del";
    // A rename is a removal and an addition of the same thing: a change.
    return "mod";
  }
  if (/^(Added|Created|Inserted|New)\b/.test(e.summary)) return "add";
  if (/^(Deleted|Removed)\b/.test(e.summary)) return "del";
  return "mod";
}

export type TimelineEntry = { t: "version"; version: Version } | { t: "group"; group: HistoryGroup };

/**
 * Groups of changes (newest first) with this branch's versions placed among
 * them: a version saved at seq S sits just above change S, splitting a group
 * there. `complete` says the list reaches the branch's first change; until
 * then a version older than every loaded change waits for its page.
 * When `branchId` is provided, versions with a `branch_id` match by id so
 * versions from a deleted branch never collide with a new branch of the same name.
 */
export function withVersions(groups: readonly HistoryGroup[], versions: readonly Version[], branch: string, complete: boolean, branchId?: string): TimelineEntry[] {
  const pending = versions
    .filter((v) => {
      if (v.branch_deleted) return false;
      if (branchId && v.branch_id) return v.branch_id === branchId;
      return v.branch_name === branch;
    })
    .slice()
    .sort((a, b) => b.seq - a.seq || b.created_at - a.created_at);
  const out: TimelineEntry[] = [];
  let k = 0;
  const flush = (seq: number) => {
    while (k < pending.length && pending[k].seq >= seq) out.push({ t: "version", version: pending[k++] });
  };
  for (const g of groups) {
    let current: HistoryItem[] = [];
    let part = 0;
    const close = () => {
      if (current.length) out.push({ t: "group", group: { ...g, key: part ? `${g.key}.${part}` : g.key, items: current } });
      current = [];
      part++;
    };
    for (const item of g.items) {
      if (k < pending.length && pending[k].seq >= item.seq) {
        close();
        flush(item.seq);
      }
      current.push(item);
    }
    close();
  }
  if (complete) while (k < pending.length) out.push({ t: "version", version: pending[k++] });
  return out;
}
