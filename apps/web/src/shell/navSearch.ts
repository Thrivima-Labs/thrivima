/**
 * Search for the Document navigator: an element matches by its name and kind,
 * and also by what is inside it, so "fillet" finds the Component with
 * "Fillet 2" and "hinge" the assembly with the "Hinge" joint, without the
 * person having to remember which element holds what.
 *
 * Everything searched is already in the document (no rebuild): feature and
 * variable names in a Component, the `name` or `label` of each entry in an
 * assembly, drawing, BOM or Manufacture collection, and the modules, functions
 * and top-level parameters of an OpenSCAD file. Part names come from a
 * rebuild, so they are not searched.
 */
import type { Tab } from "../doc/types";

export interface SearchEntry {
  /** What a person reads: the feature's or instance's name. */
  label: string;
  /** What it is, in a word or two: a feature's type ("fillet"), "joint", "sheet", "module", … */
  what: string;
  /** More words it is found by, not shown: "feature" for every feature. */
  also?: string;
  /** Set for a Component's feature: the navigator opens the element with it selected. */
  feature?: string;
}

export interface SearchMatch {
  /** The element's own name or kind matched. */
  byName: boolean;
  /** Matching things inside it, at most `limit`. */
  hits: SearchEntry[];
  /** How many matched inside it in all. */
  total: number;
}

/** Collection name → the word for one of its entries. Others are named from the collection. */
const ENTRY_WORD: Record<string, string> = {
  instances: "instance",
  mates: "joint",
  sheets: "sheet",
  views: "view",
  setups: "setup",
  operations: "operation",
  tools: "tool",
  annotations: "annotation",
  notes: "note",
  props: "prop",
  programs: "program",
  runs: "run",
};

const wordFor = (collection: string) => ENTRY_WORD[collection] ?? collection.replace(/_/g, " ").replace(/s$/, "");

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Everything inside an element that search looks at. */
export function searchEntries(tab: Pick<Tab, "kind">): SearchEntry[] {
  const k = tab.kind;
  const out: SearchEntry[] = [];
  if (k.type === "part_studio") {
    const features = Object.values(k.features ?? {}).sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
    // A feature is found by its type as well as its name: "fillet" finds one named "Round corners".
    for (const f of features) if (str(f.name)) out.push({ label: f.name, what: f.kind.replace(/_/g, " "), also: "feature", feature: f.id });
    for (const name of Object.keys(k.variables ?? {})) out.push({ label: name, what: "variable" });
  } else if (k.type === "scad") {
    out.push(...scadEntries(k.source ?? ""));
  } else {
    for (const [collection, entries] of Object.entries(k.collections ?? {})) {
      if (!entries || typeof entries !== "object") continue;
      for (const e of Object.values(entries)) {
        if (!e || typeof e !== "object") continue;
        const r = e as Record<string, unknown>;
        const label = str(r.name) ?? str(r.label) ?? str(r.title);
        if (label) out.push({ label, what: wordFor(collection) });
      }
    }
  }
  return out;
}

/**
 * Modules, functions and the top-level assignments (the Customizer's
 * parameters, mostly) of an OpenSCAD file. A line scan, not a parse: good
 * enough to find a name, and it never throws on a half-typed file.
 */
export function scadEntries(source: string): SearchEntry[] {
  const out: SearchEntry[] = [];
  const seen = new Set<string>();
  const add = (label: string, what: string) => {
    const key = `${what}:${label}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ label, what });
  };
  for (const line of source.split("\n")) {
    const m = /^\s*(module|function)\s+([A-Za-z_$][\w$]*)/.exec(line);
    if (m) add(m[2], m[1]);
    else {
      // Only unindented assignments: inside a module they are locals.
      const a = /^([A-Za-z_][\w]*)\s*=(?!=)/.exec(line);
      if (a && a[1] !== "$fn" && !a[1].startsWith("$")) add(a[1], "parameter");
    }
  }
  return out;
}

/** The query's words, lower-cased: every word has to match. */
export const queryWords = (q: string) => q.trim().toLowerCase().split(/\s+/).filter(Boolean);

const hasAll = (text: string, words: readonly string[]) => {
  const t = text.toLowerCase();
  return words.every((w) => t.includes(w));
};

/**
 * Whether an element matches, and what inside it does; null when nothing
 * does. An entry matches on its label, its words and the element's name
 * together ("bracket fillet": the fillets in Bracket), so a query can say
 * where to look.
 */
export function matchElement(name: string, kindWord: string, entries: readonly SearchEntry[], words: readonly string[], limit = 5): SearchMatch | null {
  if (!words.length) return null;
  const byName = hasAll(`${name} ${kindWord}`, words);
  const hits: SearchEntry[] = [];
  let total = 0;
  for (const e of entries) {
    // The element's name counts too, so "bracket sketch" means the sketches in Bracket.
    if (hasAll(`${name} ${e.label} ${e.what} ${e.also ?? ""}`, words)) {
      total++;
      if (hits.length < limit) hits.push(e);
    }
  }
  // A query that only names the element ("bracket") lists the element, not every feature in it.
  if (byName && total === entries.length) return { byName, hits: [], total: 0 };
  if (!byName && !total) return null;
  return { byName, hits, total };
}

/** The parts of `text` to mark for `words`: [plain, marked, plain, …], always odd in length. */
export function markParts(text: string, words: readonly string[]): string[] {
  if (!words.length) return [text];
  const lower = text.toLowerCase();
  const on = new Array<boolean>(text.length).fill(false);
  for (const w of words) {
    for (let i = lower.indexOf(w); i >= 0; i = lower.indexOf(w, i + 1)) on.fill(true, i, i + w.length);
  }
  const parts: string[] = [];
  let cur = "";
  let marked = false;
  for (let i = 0; i < text.length; i++) {
    if (on[i] !== marked) {
      parts.push(cur);
      cur = "";
      marked = on[i];
    }
    cur += text[i];
  }
  parts.push(cur);
  if (parts.length % 2 === 0) parts.push("");
  return parts;
}
