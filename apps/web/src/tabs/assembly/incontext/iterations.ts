/**
 * Iterations of a part (design: "Design in context", M1): alternative designs
 * of one Component, each a Component tab of its own. A fork copies the
 * feature ids, so every body keeps its id (`<feature>.<n>`) and an assembly
 * instance can swap between iterations without losing its part or its mates.
 *
 * The family is recorded on each fork in `collections.iteration.self`; the
 * original carries nothing, so documents made before iterations need no
 * migration. No React here, so the rules are unit-tested in Node.
 */
import { orderedTabs, type Document, type Op, type Tab } from "../../../doc/types";

export const ITERATION_COLLECTION = "iteration";
const SELF = "self";

export interface IterationMeta {
  /** Tab id of the original Component. */
  family: string;
  /** Short label shown on cards and chips ("B"). */
  label: string;
  /** Tab it was forked from. */
  parent: string;
  /** Optional note ("thicker wall"). */
  note?: string;
}

export interface Iteration {
  tabId: string;
  /** "Original" for the root, else the fork's label. */
  label: string;
  /** The tab's own name, as the tab bar shows it. */
  name: string;
  parent: string | null;
  note?: string;
  original: boolean;
}

export function iterationMeta(tab: Tab | undefined): IterationMeta | null {
  if (!tab || tab.kind.type !== "part_studio") return null;
  const raw = tab.kind.collections?.[ITERATION_COLLECTION]?.[SELF];
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Partial<IterationMeta>;
  return typeof m.family === "string" && typeof m.label === "string" ? { family: m.family, label: m.label, parent: typeof m.parent === "string" ? m.parent : m.family, note: m.note } : null;
}

/** The original Component's tab id for any member of a family. */
export function familyOf(doc: Document, tabId: string): string {
  const meta = iterationMeta(doc.tabs[tabId]);
  // A fork whose original was deleted heads its own family.
  return meta && doc.tabs[meta.family] ? meta.family : tabId;
}

/** Every iteration of `tabId`'s part, the original first, then in tab order. */
export function iterationsOf(doc: Document, tabId: string): Iteration[] {
  const root = familyOf(doc, tabId);
  const rootTab = doc.tabs[root];
  if (!rootTab || rootTab.kind.type !== "part_studio") return [];
  const out: Iteration[] = [{ tabId: root, label: "Original", name: rootTab.name, parent: null, original: true }];
  for (const t of orderedTabs(doc)) {
    if (t.id === root) continue;
    const m = iterationMeta(t);
    if (m && familyOf(doc, t.id) === root) out.push({ tabId: t.id, label: m.label, name: t.name, parent: m.parent, note: m.note, original: false });
  }
  return out;
}

/** True when `tabId` has forks, or is one. */
export const hasIterations = (doc: Document, tabId: string) => iterationsOf(doc, tabId).length > 1;

/** B, C, …, Z, AA, AB…: the next free label in a family ("Original" is A). */
export function nextIterationLabel(taken: readonly string[]): string {
  const used = new Set(taken.map((t) => t.toUpperCase()));
  for (let n = 2; ; n++) {
    const label = columnLabel(n);
    if (!used.has(label)) return label;
  }
}

function columnLabel(n: number): string {
  let s = "";
  for (let k = n; k > 0; k = Math.floor((k - 1) / 26)) s = String.fromCharCode(65 + ((k - 1) % 26)) + s;
  return s;
}

/** The tab name a fork gets: the original's name and its label, "Bracket · B". */
export const iterationTabName = (originalName: string, label: string) => `${originalName.replace(/ · [A-Z]+$/, "")} · ${label}`;

export interface Fork {
  tab: Tab;
  /** Create the tab and record its family, as one undoable step. */
  ops: Op[];
  label: string;
}

/**
 * A new iteration forked from `fromTabId`: a copy of its Component (same
 * feature ids, so the same body ids) placed right after the family's last tab.
 */
export function forkIteration(doc: Document, fromTabId: string, newTabId: string, between: (a: string | null, b: string | null) => string, note?: string): Fork | null {
  const from = doc.tabs[fromTabId];
  if (!from || from.kind.type !== "part_studio") return null;
  const family = iterationsOf(doc, fromTabId);
  const root = family[0];
  const label = nextIterationLabel(family.map((i) => (i.original ? "A" : i.label)));
  const tabs = orderedTabs(doc);
  const lastOfFamily = tabs.filter((t) => family.some((i) => i.tabId === t.id)).at(-1) ?? from;
  const next = tabs[tabs.findIndex((t) => t.id === lastOfFamily.id) + 1] ?? null;
  const kind = structuredClone(from.kind);
  // The copy describes itself; the parent's own record (if it is a fork) must not ride along.
  if (kind.collections?.[ITERATION_COLLECTION]) {
    delete kind.collections[ITERATION_COLLECTION];
    if (!Object.keys(kind.collections).length) delete kind.collections;
  }
  const tab: Tab = { id: newTabId, name: iterationTabName(doc.tabs[root.tabId].name, label), order: between(lastOfFamily.order, next?.order ?? null), kind };
  const meta: IterationMeta = { family: root.tabId, label, parent: fromTabId, ...(note ? { note } : {}) };
  return {
    tab,
    label,
    ops: [
      { op: "create_tab", tab },
      { op: "set_entry", tab: newTabId, collection: ITERATION_COLLECTION, id: SELF, value: meta },
    ],
  };
}

/** Renames an iteration's label (and its tab, when the tab still has the generated name). */
export function relabelIteration(doc: Document, tabId: string, label: string): Op[] {
  const tab = doc.tabs[tabId];
  const meta = iterationMeta(tab);
  if (!tab || !meta || !label.trim()) return [];
  const clean = label.trim();
  const ops: Op[] = [{ op: "set_entry", tab: tabId, collection: ITERATION_COLLECTION, id: SELF, value: { ...meta, label: clean } }];
  const root = doc.tabs[meta.family];
  if (root && tab.name === iterationTabName(root.name, meta.label)) ops.push({ op: "rename_tab", tab: tabId, name: iterationTabName(root.name, clean) });
  return ops;
}
