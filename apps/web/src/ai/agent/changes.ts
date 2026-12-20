/**
 * The change summary a request leaves behind: what was added, changed and
 * deleted, in the order it happened, and a one-line title in the history's
 * voice ("Assistant: added a sketch, an extrude and 4 holes").
 */
import type { Document, Feature, Op, PartStudio } from "../../doc/types";

export type ChangeVerb = "added" | "changed" | "deleted" | "variable" | "configuration";

export interface ChangeItem {
  verb: ChangeVerb;
  /** Feature id, for glyphs and "Show in tree". */
  id?: string;
  name: string;
  kind?: string;
  /** For holes: how many. Variables: "= 80 mm". */
  detail?: string;
  /** The feature's operation (extrude remove = a cut), for its glyph. */
  operation?: string;
}

export interface ChangeSummary {
  title: string;
  items: ChangeItem[];
  /** Features that still exist after the request (for "Show in tree"). */
  featureIds: string[];
  /** Component tab id owning `featureIds`, when different from the open tab. */
  tabId?: string;
  /** The tab's content right after the commit: Undo is safe only while the document still matches it. */
  fingerprint: string;
  /** Compact hash of the whole document right after commit (tabs + doc variables), for cross-tab Undo safety. */
  docFingerprint?: string;
  /** OpenSCAD: the first changed line, where "Show in code" goes. */
  line?: number;
}

const psOf = (doc: Document, tab: string): PartStudio | null => {
  const t = doc.tabs[tab];
  return t?.kind.type === "part_studio" ? t.kind : null;
};

/** What the tab holds that a change can touch; equal fingerprints mean nothing changed since. */
export function fingerprint(doc: Document, tab: string): string {
  const ps = psOf(doc, tab);
  return ps ? JSON.stringify([ps.features, ps.variables, ps.configurations ?? null]) : "";
}

/** Deterministic compact hash of the whole document (two 32-bit FNV-1a hashes, ~22 chars). */
export function docFingerprint(doc: Document): string {
  const s = JSON.stringify([
    doc.variables ?? null,
    Object.values(doc.tabs)
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((t) => [t.id, t.name, t.order, t.kind]),
  ]);
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193);
    h2 = Math.imul(h2 ^ ch, 0x85ebca6b);
  }
  return `doc:${(h1 >>> 0).toString(16)}:${(h2 >>> 0).toString(16)}`;
}

/** Check whether Undo is still safe against the current document, preferring `docFingerprint` for cross-tab requests. */
export function undoFingerprintMatches(doc: Document | undefined, c: ChangeSummary, fallback: () => boolean): boolean {
  if (c.docFingerprint && doc) return docFingerprint(doc) === c.docFingerprint;
  return fallback();
}

const TAB_WORDS: Record<string, string> = { part_studio: "Component", assembly: "Assembly", drawing: "Drawing", bom: "BOM", scad: "OpenSCAD tab", sim: "Simulation", canvas: "Canvas" };

/** What a document-tool entry is, in the change card's words; collections not listed (connectors, settings) are plumbing. */
const ENTRY_NOUNS: Record<string, string> = {
  instances: "part", mates: "mate", relations: "relation", path_drives: "path drive", explode_steps: "explode step", sheets: "drawing sheet", properties: "BOM property", parts: "part property", items: "canvas item",
};

function entryOf(doc: Document, tab: string, collection: string, id: string): unknown {
  const k = doc.tabs[tab]?.kind as { collections?: Record<string, Record<string, unknown>> } | undefined;
  return k?.collections?.[collection]?.[id];
}

const flatten = (op: Op): Op[] => (op.op === "batch" ? op.ops.flatMap(flatten) : [op]);

const holeCount = (f: Feature | undefined) => (f?.kind === "hole" && f.params.points?.t === "refs" ? Math.max(1, f.params.points.v.length) : 1);

/** A count and a noun: "a sketch", "an extrude", "4 holes". */
function phrase(n: number, noun: string): string {
  if (n !== 1) return `${n} ${/(s|x|z|ch|sh)$/.test(noun) ? `${noun}es` : `${noun}s`}`;
  return `${/^[aeiou]/i.test(noun) ? "an" : "a"} ${noun}`;
}

function nounOf(f: Feature, label: (kind: string) => string): string {
  if (f.kind === "extrude" && f.params.operation?.t === "choice" && f.params.operation.v === "remove") return "cut";
  return label(f.kind).toLowerCase().replace(/^cosmetic /, "");
}

function list(parts: string[]): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

export function summarizeChanges(ops: readonly Op[], before: Document, after: Document, tab: string, label: (kind: string) => string = (k) => k.replace(/_/g, " ")): ChangeSummary {
  const added = new Map<string, ChangeItem>();
  const changed = new Map<string, ChangeItem>();
  const deleted = new Map<string, ChangeItem>();
  const vars = new Map<string, ChangeItem>();
  const configs: ChangeItem[] = [];
  const featureMeta = new Map<string, { tab: string; id: string }>();
  const touchedTabs = new Set<string>();
  const tabNameOf = (t: string) => after.tabs[t]?.name ?? before.tabs[t]?.name ?? t;
  const whereSuffix = (t: string) => (t !== tab ? ` in ${tabNameOf(t)}` : "");
  // Beyond this Component (the document tools): tabs, and entries of assemblies, drawings and BOMs.
  const tabs: ChangeItem[] = [];
  const entries = new Map<string, ChangeItem>();
  const entryCounts = new Map<string, number>();
  for (const op of ops.flatMap(flatten)) {
    switch (op.op) {
      case "add_feature": {
        const key = `${op.tab}/${op.feature.id}`;
        touchedTabs.add(op.tab);
        featureMeta.set(key, { tab: op.tab, id: op.feature.id });
        added.set(key, { verb: "added", id: op.feature.id, name: op.feature.name, kind: op.feature.kind, ...(op.tab !== tab ? { detail: tabNameOf(op.tab) } : {}) });
        break;
      }
      case "delete_feature": {
        const key = `${op.tab}/${op.feature}`;
        touchedTabs.add(op.tab);
        if (added.delete(key)) {
          featureMeta.delete(key);
          break;
        }
        changed.delete(key);
        const f = psOf(before, op.tab)?.features[op.feature];
        if (f) {
          featureMeta.set(key, { tab: op.tab, id: f.id });
          deleted.set(key, { verb: "deleted", id: f.id, name: f.name, kind: f.kind, ...(op.tab !== tab ? { detail: tabNameOf(op.tab) } : {}) });
        }
        break;
      }
      case "set_param":
      case "rename_feature":
      case "set_suppressed":
      case "move_feature": {
        const key = `${op.tab}/${op.feature}`;
        touchedTabs.add(op.tab);
        if (added.has(key)) break;
        const f = psOf(after, op.tab)?.features[op.feature] ?? psOf(before, op.tab)?.features[op.feature];
        if (f) {
          featureMeta.set(key, { tab: op.tab, id: f.id });
          changed.set(key, { verb: "changed", id: f.id, name: f.name, kind: f.kind, ...(op.tab !== tab ? { detail: tabNameOf(op.tab) } : {}) });
        }
        break;
      }
      case "set_variable": {
        touchedTabs.add(op.tab);
        const vDetail = op.expr == null ? "removed" : `= ${op.expr}`;
        vars.set(`${op.tab}/${op.name}`, { verb: "variable", name: op.name, detail: `${vDetail}${whereSuffix(op.tab)}` });
        break;
      }
      case "set_config_value": {
        touchedTabs.add(op.tab);
        const cDetail = op.expr == null ? "cleared" : `= ${op.expr}`;
        configs.push({ verb: "configuration", name: `${op.configuration}: ${op.name}`, detail: `${cDetail}${whereSuffix(op.tab)}` });
        break;
      }
      case "set_doc_variable":
        vars.set(`doc:${op.name}`, { verb: "variable", name: op.name, detail: op.expr == null ? "removed from the document" : `= ${op.expr} (document)` });
        break;
      case "create_tab":
        tabs.push({ verb: "added", name: op.tab.name, detail: TAB_WORDS[op.tab.kind.type] ?? op.tab.kind.type });
        break;
      case "delete_tab":
        tabs.push({ verb: "deleted", name: before.tabs[op.tab]?.name ?? op.tab, detail: TAB_WORDS[before.tabs[op.tab]?.kind.type ?? ""] });
        break;
      case "rename_tab":
        tabs.push({ verb: "changed", name: op.name, detail: `renamed from ${before.tabs[op.tab]?.name ?? op.tab}` });
        break;
      case "set_entry": {
        const noun = ENTRY_NOUNS[op.collection];
        if (!noun) break;
        const key = `${op.tab}/${op.collection}/${op.id}`;
        const existed = !!entryOf(before, op.tab, op.collection, op.id);
        const verb: ChangeVerb = op.value == null ? "deleted" : existed ? "changed" : "added";
        if (!entries.has(key) || verb === "deleted") {
          const v = (op.value ?? entryOf(before, op.tab, op.collection, op.id)) as { name?: unknown } | null;
          const where = after.tabs[op.tab]?.name ?? before.tabs[op.tab]?.name ?? "";
          entries.set(key, { verb, name: typeof v?.name === "string" && v.name ? v.name : noun, detail: `${noun}${where ? `, ${where}` : ""}` });
        }
        break;
      }
      default:
        break;
    }
  }
  // Names and kinds as they ended up (a feature renamed after it was added).
  for (const [key, item] of [...added.entries(), ...changed.entries()]) {
    const meta = featureMeta.get(key);
    const f = meta ? psOf(after, meta.tab)?.features[meta.id] : undefined;
    if (!meta || !f) continue;
    item.name = f.name;
    item.kind = f.kind;
    if (f.params.operation?.t === "choice") item.operation = f.params.operation.v;
    const where = whereSuffix(meta.tab);
    if (f.kind === "hole") {
      const n = holeCount(f);
      item.detail = `${n} hole${n === 1 ? "" : "s"}${where}`;
    } else if (meta.tab !== tab) {
      item.detail = tabNameOf(meta.tab);
    }
  }
  for (const item of entries.values()) {
    const noun = (item.detail ?? "").split(",")[0];
    const k = `${item.verb === "added" ? (noun === "part" ? "inserted" : "added") : item.verb} ${noun}`;
    entryCounts.set(k, (entryCounts.get(k) ?? 0) + 1);
  }
  const items = [...added.values(), ...changed.values(), ...deleted.values(), ...vars.values(), ...configs, ...tabs, ...entries.values()];

  const parts: string[] = [];
  if (added.size) {
    const counts = new Map<string, number>();
    for (const [key] of added.entries()) {
      const meta = featureMeta.get(key);
      const f = meta ? psOf(after, meta.tab)?.features[meta.id] : undefined;
      if (!f) continue;
      const noun = nounOf(f, label);
      counts.set(noun, (counts.get(noun) ?? 0) + (f.kind === "hole" ? holeCount(f) : 1));
    }
    parts.push(`added ${list([...counts].map(([noun, n]) => phrase(n, noun)))}`);
  }
  if (changed.size) parts.push(`changed ${list([...changed.values()].map((c) => c.name))}`);
  if (deleted.size) parts.push(`deleted ${list([...deleted.values()].map((c) => c.name))}`);
  if (vars.size) parts.push(`set ${list([...vars.values()].map((v) => (v.detail === "removed" ? `removed ${v.name}` : `${v.name} ${v.detail}`)))}`);
  if (configs.length) parts.push(`changed ${phrase(configs.length, "configuration value")}`);
  for (const t of tabs) parts.push(`${t.verb === "changed" ? "renamed" : t.verb} ${t.detail ? `${t.detail} ` : ""}${t.name}`);
  for (const [k, n] of entryCounts) {
    const [verb, ...noun] = k.split(" ");
    parts.push(`${verb} ${phrase(n, noun.join(" "))}`);
  }
  const title = parts.length ? `Assistant: ${list(parts)}` : "Assistant: no changes";
  // Prefer surviving features in the open tab; if none, point at the first touched Component with surviving features.
  const hostNow = psOf(after, tab);
  const hostFeatureIds = [...added.entries(), ...changed.entries()]
    .map(([key, item]) => ({ meta: featureMeta.get(key), item }))
    .filter(({ meta, item }) => meta?.tab === tab && item.id && hostNow?.features[item.id])
    .map(({ item }) => item.id!);
  let featureIds = hostFeatureIds;
  let ownerTabId: string | undefined;
  if (!featureIds.length) {
    for (const t of touchedTabs) {
      if (t === tab) continue;
      const ps = psOf(after, t);
      if (!ps) continue;
      const ids = [...added.entries(), ...changed.entries()]
        .map(([key, item]) => ({ meta: featureMeta.get(key), item }))
        .filter(({ meta, item }) => meta?.tab === t && item.id && ps.features[item.id])
        .map(({ item }) => item.id!);
      if (ids.length) {
        featureIds = ids;
        ownerTabId = t;
        break;
      }
    }
  }
  return {
    title,
    items,
    featureIds,
    ...(ownerTabId ? { tabId: ownerTabId } : {}),
    fingerprint: fingerprint(after, tab),
    docFingerprint: docFingerprint(after),
  };
}
