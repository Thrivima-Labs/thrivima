/**
 * What the bottom strip says about each element of a document (docs/design/
 * IA.md section 4): what is in it, what it draws from, what draws from it,
 * and whether it has trouble. Read from the document as it is, with no field
 * added to it: an assembly's instances name their Component, a drawing's
 * views name theirs, a BOM names its assembly, a Manufacture setup its part.
 *
 * The one thing a document does not hold is whether a Component rebuilds:
 * that takes the kernel. A Component reports it while it is open
 * (`reportElement`), and the strip keeps the last report for the session, so
 * a tab opened once keeps its mark after you leave it. A tab not opened yet
 * has no mark and says so.
 */
import { useSyncExternalStore } from "react";
import { type Document, orderedTabs, type Tab } from "../doc/types";

export interface ElementFacts {
  /** "14 features", "2 parts", "1 sheet, 3 views". */
  detail: string;
  /** Nothing in it yet. */
  empty: boolean;
  /** Ids of the tabs it draws from, in tab order. */
  uses: string[];
  /** Ids of the tabs that draw from it, in tab order. */
  usedBy: string[];
  /** Sources it names that are no longer in the document. */
  missing: number;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const values = (v: unknown): unknown[] => (v && typeof v === "object" ? Object.values(v as Record<string, unknown>) : []);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const field = (v: unknown, key: string): unknown => (v && typeof v === "object" ? (v as Record<string, unknown>)[key] : undefined);

/** A source `{ document, tab }` as an assembly instance, a drawing view or a setup records it: the tab, when it is in this document. */
function sourceTab(source: unknown, docId: string): string | null {
  const tab = str(field(source, "tab"));
  const doc = str(field(source, "document"));
  return tab && (!doc || doc === docId) ? tab : null;
}

/** What one tab holds and the tabs it names, before those are checked against the document. */
function read(tab: Tab, docId: string): { detail: string; empty: boolean; sources: string[] } {
  const k = tab.kind;
  switch (k.type) {
    case "part_studio": {
      const n = Object.keys(k.features).length;
      // A Derived feature names the Component it came from in its `tab` and `document` params; an empty document means this one.
      const sources = Object.values(k.features).flatMap((f) => (f.kind === "derived" ? [sourceTab({ tab: field(f.params.tab, "v"), document: field(f.params.document, "v") }, docId)] : [])).filter((s): s is string => !!s);
      return { detail: count(n, "feature", "features"), empty: n === 0, sources };
    }
    case "scad": {
      const lines = k.source.split("\n").filter((l) => l.trim() && !l.trim().startsWith("//")).length;
      return { detail: count(lines, "line of code", "lines of code"), empty: lines === 0, sources: [] };
    }
    case "assembly": {
      const instances = values(k.collections.instances);
      return { detail: count(instances.length, "part", "parts"), empty: instances.length === 0, sources: instances.map((i) => sourceTab(field(i, "source"), docId)).filter((s): s is string => !!s) };
    }
    case "drawing": {
      const sheets = values(k.collections.sheets);
      const views = sheets.flatMap((s) => (Array.isArray(field(s, "views")) ? (field(s, "views") as unknown[]) : []));
      const sources = views.map((v) => sourceTab(field(field(v, "kind"), "source") ?? field(v, "source"), docId)).filter((s): s is string => !!s);
      return { detail: `${count(sheets.length, "sheet", "sheets")}, ${count(views.length, "view", "views")}`, empty: views.length === 0, sources };
    }
    case "bom": {
      const assembly = str(field(field(k.collections.settings, "main"), "assembly"));
      return { detail: "Bill of materials", empty: !assembly, sources: assembly ? [assembly] : [] };
    }
    case "cam": {
      const setups = values(k.collections.setups);
      return { detail: count(setups.length, "setup", "setups"), empty: setups.length === 0, sources: setups.map((s) => sourceTab(field(s, "source"), docId)).filter((s): s is string => !!s) };
    }
    case "sim": {
      const assembly = str(field(field(k.collections.config, "main"), "assembly_tab"));
      const props = values(k.collections.props);
      const runs = values(k.collections.runs);
      return {
        detail: `${count(props.length, "prop", "props")}, ${count(runs.length, "run", "runs")}`,
        empty: !assembly && props.length === 0 && runs.length === 0,
        sources: assembly ? [assembly] : [],
      };
    }
  }
}

/** Every tab's contents and links. */
export function elementFacts(doc: Document): Map<string, ElementFacts> {
  const tabs = orderedTabs(doc);
  const at = new Map(tabs.map((t, i) => [t.id, i]));
  const out = new Map<string, ElementFacts>();
  for (const t of tabs) {
    const r = read(t, doc.id);
    const named = [...new Set(r.sources)].filter((s) => s !== t.id);
    const uses = named.filter((s) => at.has(s)).sort((a, b) => at.get(a)! - at.get(b)!);
    out.set(t.id, { detail: r.detail, empty: r.empty, uses, usedBy: [], missing: named.length - uses.length });
  }
  for (const t of tabs) for (const u of out.get(t.id)!.uses) out.get(u)!.usedBy.push(t.id);
  return out;
}

// ---------------------------------------------------------------- what an open element reports

export interface ElementReport {
  /** Features that fail to rebuild (a Component), or problems of the element's own kind. */
  errors: number;
  /** A rebuild is running. */
  busy?: boolean;
}

const reports = new Map<string, ElementReport>();
const listeners = new Set<() => void>();
let version = 0;

/** `key` is "<document id>:<tab id>". Kept until the page closes; null forgets it. */
export function reportElement(key: string, report: ElementReport | null): void {
  const had = reports.get(key);
  if (report ? had?.errors === report.errors && !!had.busy === !!report.busy : !had) return;
  if (report) reports.set(key, report);
  else reports.delete(key);
  version++;
  for (const l of listeners) l();
}

export const elementReport = (key: string): ElementReport | undefined => reports.get(key);

/** Re-renders the caller when any element reports. */
export function useElementReports(): number {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => version,
    () => 0,
  );
}

// ---------------------------------------------------------------- what the strip shows

export type ElementChip =
  /** It has failing features. */
  | { kind: "errors"; n: number }
  /** Something it draws from has failing features. */
  | { kind: "upstream"; names: string[] }
  /** It names a source that is gone. */
  | { kind: "missing"; n: number }
  /** Other elements draw from it. */
  | { kind: "usedBy"; n: number }
  /** Nothing in it yet. */
  | { kind: "empty" }
  /** The Assistant is working on it (its request carries on while another tab is open). */
  | { kind: "assistant" };

export interface ElementState {
  detail: string;
  chips: ElementChip[];
  /** One line for the tooltip and for assistive technology: "Component · 14 features · 2 features fail · used by Shelf assembly". */
  describe: string;
  /** Rebuilding now. */
  busy: boolean;
}

export const KIND_WORD: Record<Tab["kind"]["type"], string> = { part_studio: "Component", assembly: "Assembly", drawing: "Drawing", bom: "Bill of materials", cam: "Manufacture", scad: "OpenSCAD file", sim: "Simulation" };

const list = (names: string[]) => (names.length <= 2 ? names.join(" and ") : `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`);

/** The state of every tab of `doc`, from its facts and the reports of the tabs opened this session. */
export function elementStates(
  doc: Document,
  report: (tabId: string) => ElementReport | undefined = () => undefined,
  precomputedFacts?: Map<string, ElementFacts>,
  /** Tabs the Assistant is working on (ai/agent/runs.ts). */
  assistantBusy: readonly string[] = [],
): Map<string, ElementState> {
  const facts = precomputedFacts ?? elementFacts(doc);
  const out = new Map<string, ElementState>();
  for (const t of orderedTabs(doc)) {
    const f = facts.get(t.id)!;
    const name = (id: string) => doc.tabs[id]?.name ?? "a tab";
    const own = report(t.id);
    const failingSources = f.uses.filter((id) => (report(id)?.errors ?? 0) > 0);
    const chips: ElementChip[] = [];
    const words = [KIND_WORD[t.kind.type], ...(t.kind.type === "bom" ? [] : [f.detail])];
    if (assistantBusy.includes(t.id)) {
      chips.push({ kind: "assistant" });
      words.push("the Assistant is working on it");
    }
    if (own?.errors) {
      chips.push({ kind: "errors", n: own.errors });
      words.push(own.errors === 1 ? "1 feature fails" : `${own.errors} features fail`);
    }
    if (failingSources.length) {
      chips.push({ kind: "upstream", names: failingSources.map(name) });
      words.push(`${list(failingSources.map(name))} ${failingSources.length === 1 ? "has" : "have"} failing features`);
    }
    if (f.missing) {
      chips.push({ kind: "missing", n: f.missing });
      words.push(f.missing === 1 ? "its source is gone" : `${f.missing} of its sources are gone`);
    }
    if (f.uses.length) words.push(`uses ${list(f.uses.map(name))}`);
    if (f.usedBy.length) {
      chips.push({ kind: "usedBy", n: f.usedBy.length });
      words.push(`used by ${list(f.usedBy.map(name))}`);
    }
    if (f.empty) {
      chips.push({ kind: "empty" });
      words.push("nothing in it yet");
    } else if (t.kind.type === "part_studio" && !own) words.push("not opened yet in this session, so not checked");
    out.set(t.id, { detail: f.detail, chips, describe: words.join(" · "), busy: !!own?.busy });
  }
  return out;
}
