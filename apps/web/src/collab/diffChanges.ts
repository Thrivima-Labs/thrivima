/**
 * A document diff (gc-server `DocDiff`) as a list of changes an engineer
 * would write in a change note: "Extrude 1 · Depth: 15 mm → 30 mm". Each
 * item keeps the tab and feature it is about, so the 3D diff can light up
 * that feature's faces when the pointer is on its row (plan 4.10 task 11).
 * Pure: the readable diff (DiffView) and the 3D diff's change list both
 * render these.
 */
import type { Document, Tab } from "../doc/types";
import { anyValueText, featureOf, humanize, isParamValue, type ParamLabeler, paramText, truncate } from "./format";
import { type EntryChange, entryWords } from "./entryWords";
import { sketchChange } from "./sketchDiff";

type Ref = { tab_id?: string; id: string; name: string; type?: string };
export interface DocDiff {
  identical: boolean;
  tabs: { added: Ref[]; removed: Ref[]; renamed: { id: string; old: string; new: string }[]; moved: Ref[] };
  features: {
    added: Ref[];
    removed: Ref[];
    moved: { tab_id: string; id: string; name: string; old_index: number; new_index: number }[];
    renamed: { tab_id: string; id: string; old: string; new: string }[];
    suppressed: { tab_id: string; id: string; name: string; suppressed: boolean }[];
  };
  params: { tab_id: string; feature_id: string; feature_name: string; key: string; old: unknown; new: unknown }[];
  variables: { tab_id: string; tab_name: string; name: string; old: string | null; new: string | null }[];
  scad: { tab_id: string; tab_name: string; added_lines: number; removed_lines: number; unified: string }[];
  /** Component configuration values; an empty `name` is the configuration itself. Absent from older servers. */
  configurations?: { tab_id: string; tab_name: string; configuration: string; name: string; old: string | null; new: string | null }[];
  /** Assembly, drawing, BOM and part-property entities, whole. Absent from older servers. */
  entries?: EntryChange[];
  /** Document variables. Absent from older servers. */
  doc_variables?: { name: string; old: string | null; new: string | null }[];
  [extra: string]: unknown;
}

export type ChangeKind = "add" | "del" | "mod";

/**
 * One change. It reads `lead` (in bold: the feature, tab or variable), then
 * `text`; `before` and `after` are values shown as chips with an arrow.
 */
export interface ChangeItem {
  key: string;
  kind: ChangeKind;
  lead: string;
  text: string;
  before?: string;
  after?: string;
  tabId?: string;
  featureId?: string;
  /** An OpenSCAD source change; the readable diff shows its lines instead of a row. */
  scad?: true;
}

const value = (v: unknown) => (v == null ? "none" : isParamValue(v) ? paramText(v) : anyValueText(v));

/**
 * The diff's changes, in the order a reader expects: document variables,
 * tabs, features, parameters, variables, configurations, then assembly,
 * drawing and BOM entities, then OpenSCAD sources.
 */
export function changeItems(diff: DocDiff, doc: Document | null | undefined, label: ParamLabeler): ChangeItem[] {
  if (diff.identical) return [];
  const out: ChangeItem[] = [];
  const push = (c: Omit<ChangeItem, "key">) => out.push({ ...c, key: `${out.length}:${c.kind}:${c.lead}` });
  for (const v of diff.doc_variables ?? []) {
    push({ kind: v.old == null ? "add" : v.new == null ? "del" : "mod", lead: `Document variable ${v.name}`, text: "", before: v.old ?? "none", after: v.new ?? "none" });
  }
  const kindWord = (t: Ref) => (t.type ? ` (${TAB_KIND[t.type] ?? humanize(t.type)})` : "");
  for (const t of diff.tabs.added) push({ kind: "add", lead: t.name, text: `tab added${kindWord(t)}`, tabId: t.id });
  for (const t of diff.tabs.removed) push({ kind: "del", lead: t.name, text: `tab removed${kindWord(t)}`, tabId: t.id });
  for (const t of diff.tabs.renamed) push({ kind: "mod", lead: t.old, text: `tab renamed to ${t.new}`, tabId: t.id });
  for (const f of diff.features.added) push({ kind: "add", lead: f.name, text: "added", tabId: f.tab_id, featureId: f.id });
  for (const f of diff.features.removed) push({ kind: "del", lead: f.name, text: "removed", tabId: f.tab_id, featureId: f.id });
  for (const f of diff.features.renamed) push({ kind: "mod", lead: f.old, text: `renamed to ${f.new}`, tabId: f.tab_id, featureId: f.id });
  for (const f of diff.features.moved) push({ kind: "mod", lead: f.name, text: `moved from position ${f.old_index + 1} to ${f.new_index + 1}`, tabId: f.tab_id, featureId: f.id });
  for (const f of diff.features.suppressed) push({ kind: "mod", lead: f.name, text: f.suppressed ? "suppressed" : "unsuppressed", tabId: f.tab_id, featureId: f.id });
  for (const p of diff.params) {
    const where = { tabId: p.tab_id, featureId: p.feature_id };
    // A sketch is one JSON value: list the dimensions that changed, then anything else.
    const sketch = sketchChange(p.old, p.new);
    if (sketch && (sketch.dimensions.length || sketch.other)) {
      for (const d of sketch.dimensions) push({ kind: "mod", lead: p.feature_name, text: d.name, before: d.before, after: d.after, ...where });
      if (sketch.other) push({ kind: "mod", lead: p.feature_name, text: sketch.other, ...where });
      continue;
    }
    const kind = featureOf(doc, p.tab_id, p.feature_id)?.kind ?? (diff.features.added.find((f) => f.id === p.feature_id) as { kind?: string } | undefined)?.kind;
    push({ kind: "mod", lead: p.feature_name, text: label(kind, p.key), before: value(p.old), after: value(p.new), ...where });
  }
  for (const v of diff.variables) {
    push({ kind: v.old == null ? "add" : v.new == null ? "del" : "mod", lead: `Variable ${v.name}`, text: `in ${v.tab_name}`, before: v.old ?? "none", after: v.new ?? "none", tabId: v.tab_id });
  }
  for (const c of diff.configurations ?? []) {
    const kind: ChangeKind = c.old == null ? "add" : c.new == null ? "del" : "mod";
    if (!c.name) push({ kind, lead: `Configuration ${c.configuration}`, text: `${kind === "add" ? "added" : kind === "del" ? "removed" : "changed"} in ${c.tab_name}`, tabId: c.tab_id });
    else push({ kind: "mod", lead: `Configuration ${c.configuration}`, text: `${c.name} in ${c.tab_name}`, before: c.old ?? "default", after: c.new ?? "default", tabId: c.tab_id });
  }
  for (const e of entryWords(diff.entries ?? [], doc)) push({ kind: e.kind, lead: e.lead, text: e.text, before: e.before, after: e.after, tabId: e.tabId });
  for (const s of diff.scad) push({ kind: "mod", lead: s.tab_name, text: `${s.added_lines} lines added, ${s.removed_lines} removed`, tabId: s.tab_id, scad: true });
  // Sections from newer servers are shown generically, by name only.
  for (const [k, val] of Object.entries(diff)) {
    if (KNOWN.has(k) || !Array.isArray(val)) continue;
    for (const item of val as Record<string, unknown>[]) {
      const where = typeof item.tab_name === "string" ? ` in ${item.tab_name}` : "";
      const what = [item.name, item.configuration, item.collection].find((x): x is string => typeof x === "string") ?? "";
      const ins = item.old == null && item.new != null;
      const del = item.new == null && item.old != null;
      push({ kind: ins ? "add" : del ? "del" : "mod", lead: what ? `${humanize(k)} ${truncate(what)}` : humanize(k), text: `${ins ? "added" : del ? "removed" : "changed"}${where}` });
    }
  }
  return out;
}

const KNOWN = new Set(["identical", "tabs", "features", "params", "variables", "scad", "from", "to", "configurations", "entries", "doc_variables"]);

const TAB_KIND: Record<string, string> = { part_studio: "Component", scad: "OpenSCAD", assembly: "Assembly", drawing: "Drawing", bom: "BOM", cam: "Manufacture" };

/**
 * The Components whose geometry a diff changes, in tab order (F33): their
 * features, parameters, variables or configurations changed, they were
 * added, or they read a document variable that changed (`#name`). Part
 * properties (material, colour) do not change geometry and do not count.
 */
export function changedStudios(diff: DocDiff | null | undefined, studios: readonly Tab[]): string[] {
  if (!diff || diff.identical) return [];
  const hit = new Set<string>();
  for (const t of [...diff.tabs.added, ...diff.tabs.removed]) hit.add(t.id);
  for (const f of [...diff.features.added, ...diff.features.removed]) if (f.tab_id) hit.add(f.tab_id);
  for (const f of [...diff.features.moved, ...diff.features.renamed, ...diff.features.suppressed]) hit.add(f.tab_id);
  for (const x of [...diff.params, ...diff.variables, ...(diff.configurations ?? [])]) hit.add(x.tab_id);
  const docVars = (diff.doc_variables ?? []).map((v) => v.name);
  if (docVars.length) {
    const reads = new RegExp(`#(${docVars.map((n) => n.replace(/[^\w]/g, "")).join("|")})\\b`);
    for (const t of studios) if (t.kind.type === "part_studio" && reads.test(JSON.stringify([t.kind.features, t.kind.variables, t.kind.configurations ?? {}]))) hit.add(t.id);
  }
  return studios.filter((t) => hit.has(t.id)).map((t) => t.id);
}

/** The Component a 3D diff opens on: `wanted` when it is one, else the first that changed, else the first. */
export function defaultStudio(diff: DocDiff | null | undefined, studios: readonly Tab[], wanted?: string | null): string {
  if (wanted && studios.some((t) => t.id === wanted)) return wanted;
  return changedStudios(diff, studios)[0] ?? studios[0]?.id ?? "";
}

/** The plain sentence of a change, for tooltips, screen readers and tests. */
export function changeText(c: ChangeItem): string {
  return `${c.lead}${c.text ? ` · ${c.text}` : ""}${c.before != null || c.after != null ? `: ${c.before ?? "none"} → ${c.after ?? "none"}` : ""}`;
}

/** Counts per kind, for a summary ("2 added, 1 changed"). */
export function changeCounts(items: readonly ChangeItem[]): Record<ChangeKind, number> {
  const n = { add: 0, del: 0, mod: 0 };
  for (const i of items) n[i.kind]++;
  return n;
}
