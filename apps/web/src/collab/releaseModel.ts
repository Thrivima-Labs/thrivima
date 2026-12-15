/**
 * Release candidates (plan 4.10 task 10, CO-11): what can be released, the
 * part number and revision each item gets, and what would go wrong. Pure, so
 * the rules are tested without a server.
 *
 * Revisions follow gc-server (store/releases.rs): letter revisions count A …
 * Z, AA, AB …, ordered by length then alphabetically; the next one comes
 * after the highest non-rejected letter revision the item had (rejected
 * revisions are freed, matching gc-server). A custom revision is 1–20
 * letters, digits, ".", "-" or "_" and must be new for the item.
 */

export type ReleaseState = "pending" | "approved" | "released" | "rejected" | "obsolete";

export interface RevisionEntry {
  item_key: string;
  tab_id: string;
  part_id: string | null;
  part_number: string | null;
  revision: string;
  state: ReleaseState;
  release_id: string;
  release_title: string;
  version_id: string;
  created_by: { id: string; name: string };
  created_at: number;
  released_at: number | null;
  obsoleted_at: number | null;
}

export const isLetterRevision = (s: string) => /^[A-Z]{1,6}$/.test(s);
export const cmpRevision = (a: string, b: string) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

/** The revision after `prev`: A after nothing, B after A, AA after Z. */
export function nextRevision(prev: string | null | undefined): string {
  if (!prev || !isLetterRevision(prev)) return "A";
  const b = [...prev];
  for (let i = b.length - 1; i >= 0; i--) {
    if (b[i] < "Z") {
      b[i] = String.fromCharCode(b[i].charCodeAt(0) + 1);
      return b.join("");
    }
    b[i] = "A";
  }
  return "A".repeat(prev.length + 1);
}

export const itemKey = (tabId: string, partId?: string | null) => (partId ? `${tabId}/${partId}` : tabId);

/** What a release can carry: a whole tab, or one part of a Component. */
export interface Candidate {
  key: string;
  tabId: string;
  partId: string | null;
  name: string;
  /** The tab's name for a part ("Component 1"). */
  parent?: string;
  kind: string;
}

/** An item's past: its revisions newest first, the latest released one and the next letter. */
export interface ItemPast {
  revisions: RevisionEntry[];
  current: RevisionEntry | null;
  last: RevisionEntry | null;
  next: string;
  used: Set<string>;
}

export function pastOf(key: string, history: readonly RevisionEntry[]): ItemPast {
  const revisions = history.filter((h) => h.item_key === key).sort((a, b) => b.created_at - a.created_at);
  const active = revisions.filter((r) => r.state !== "rejected");
  const letters = active.map((r) => r.revision).filter(isLetterRevision).sort(cmpRevision);
  return {
    revisions,
    current: revisions.find((r) => r.state === "released") ?? null,
    last: revisions[0] ?? null,
    next: nextRevision(letters.at(-1)),
    used: new Set(active.map((r) => r.revision)),
  };
}

/** A row of the candidate table as the person filled it in. */
export interface Pick {
  on: boolean;
  partNumber: string;
  /** Empty: the next letter revision. */
  revision: string;
}

/** The part number a row starts with: the one its last revision carried. */
export const defaultPartNumber = (past: ItemPast) => past.last?.part_number ?? "";

export interface RowCheck {
  error?: string;
  warning?: string;
}

/**
 * Problems per chosen row: a malformed or reused revision, a part number
 * used twice in this release or belonging to another item, a tab released
 * together with one of its own parts, and (a warning) releasing an item
 * again from the version its current revision already comes from.
 */
export function checkRows(
  candidates: readonly Candidate[],
  picks: Readonly<Record<string, Pick>>,
  history: readonly RevisionEntry[],
  versionId: string | null,
): Record<string, RowCheck> {
  const out: Record<string, RowCheck> = {};
  const chosen = candidates.filter((c) => picks[c.key]?.on);
  const numbers = new Map<string, string[]>();
  for (const c of chosen) {
    const pn = picks[c.key].partNumber.trim();
    if (pn) numbers.set(pn.toLowerCase(), [...(numbers.get(pn.toLowerCase()) ?? []), c.key]);
  }
  const owners = new Map<string, string>();
  for (const h of history) if (h.part_number) owners.set(h.part_number.trim().toLowerCase(), h.item_key);
  const names = new Map(candidates.map((c) => [c.key, c.parent ? `${c.name} (${c.parent})` : c.name]));
  for (const c of chosen) {
    const p = picks[c.key];
    const past = pastOf(c.key, history);
    const rev = p.revision.trim();
    const pn = p.partNumber.trim();
    const check: RowCheck = {};
    if (rev && !/^[A-Za-z0-9._-]{1,20}$/.test(rev)) check.error = "A revision is 1–20 letters, digits, . - or _";
    else if (rev && past.used.has(rev)) check.error = `Revision ${rev} already exists for this item`;
    else if (pn.length > 200) check.error = "Part numbers are at most 200 characters";
    else if (pn && (numbers.get(pn.toLowerCase())?.length ?? 0) > 1) check.error = `${pn} is used twice in this release`;
    else if (c.partId && picks[c.tabId]?.on) check.error = `${c.parent ?? "Its tab"} is released as a whole too; choose one`;
    if (!check.error) {
      const owner = pn ? owners.get(pn.toLowerCase()) : undefined;
      if (owner && owner !== c.key) check.warning = `${pn} was used for ${names.get(owner) ?? "another item"}`;
      else if (versionId && past.current?.version_id === versionId) check.warning = `Rev ${past.current.revision} is already released from this version; this makes Rev ${rev || past.next} of the same geometry`;
    }
    if (check.error || check.warning) out[c.key] = check;
  }
  return out;
}

/** Releases grouped by item for the "By part" view: newest revision first in each. */
export function byItem(history: readonly RevisionEntry[]): { key: string; tabId: string; partId: string | null; partNumber: string | null; revisions: RevisionEntry[]; current: RevisionEntry | null }[] {
  const keys = [...new Set(history.map((h) => h.item_key))];
  return keys
    .map((key) => {
      const past = pastOf(key, history);
      const first = past.revisions[0];
      return { key, tabId: first.tab_id, partId: first.part_id, partNumber: past.current?.part_number ?? first.part_number, revisions: past.revisions, current: past.current };
    })
    .sort((a, b) => (b.revisions[0]?.created_at ?? 0) - (a.revisions[0]?.created_at ?? 0));
}
