/**
 * The relationship graph of a document (docs: "Relationship graph: PRD"):
 * one node per element and one edge per link, pointing the way data flows,
 * from the source to what consumes it. Same-document links are live; links
 * to another document carry the version they use.
 *
 * Pure: everything it needs that the document does not hold (other
 * documents' names and versions, whether an in-context snapshot is stale,
 * who uses this document) comes in through `RelOptions`, so the web view, the
 * Assistant and the MCP server build the same graph.
 */
import type { Document, Tab } from "../types";
import { componentVariables, type NodeVariables } from "./vars";

export type RelNodeKind = "variables" | "part_studio" | "part" | "assembly" | "drawing" | "bom" | "cam" | "sim" | "canvas" | "scad" | "external" | "consumer" | "missing";

export interface RelNode {
  /** A tab id; "vars" for the document variables; "doc:<id>" for another document this one uses; "used:<id>" for one that uses this one; "missing:<id>" for a source that is gone. */
  id: string;
  kind: RelNodeKind;
  name: string;
  /** "14 features", "6 instances", "linked document". */
  detail: string;
  tab?: string;
  /** Another document's id (external, consumer). */
  document?: string;
  /** Components: their variables. The document-variables node: `owns` is the document's table. */
  vars?: NodeVariables;
  /** Components marked as a Scaffold (Phase 3). */
  scaffold?: boolean;
  /** Not marked, but it only feeds other Components: worth marking. */
  scaffoldSuggested?: boolean;
  /** Part names a Component has named (its `parts` collection), for the node's expanded list. */
  parts?: string[];
  /** Parts of a Component with their ids (from `collections.parts` and same-document assembly instances). */
  partRefs?: { id: string; name: string }[];
  /** Configurations of a Component. */
  configurations?: string[];
}

export type RelEdgeKind = "variable" | "derived" | "instance" | "subassembly" | "context" | "drawing" | "bom" | "cam" | "sim" | "canvas" | "uses_this";

/** What version of its source a link reads. */
export interface RelVersion {
  /** live: this document's branch as viewed; workspace: another document's main branch; branch: a named branch; pinned: one version. */
  mode: "live" | "workspace" | "branch" | "pinned";
  /** The pinned version id. */
  version?: string;
  /** Its name, when the versions of its document are known. */
  versionName?: string;
  branch?: string;
}

/** Where a link is written down, so an action can change it. */
export interface RelHolder {
  tab: string;
  kind: "instance" | "feature" | "view" | "setting" | "context";
  id: string;
  name: string;
  /** The tab inside the source (this document or a linked document) that this holder reads. */
  sourceTab?: string;
  /** The part id inside `sourceTab` that an instance holder reads. */
  sourcePart?: string;
}

export type RelStatus = "ok" | "newer" | "stale" | "broken";

export interface RelEdge {
  /** `${kind}:${from}->${to}` plus the version for links to another document, so two pins of one document are two edges. */
  id: string;
  from: string;
  to: string;
  kind: RelEdgeKind;
  version: RelVersion;
  status: RelStatus;
  /** Why the status is what it is: "v5 is newer", "the assembly moved since 12 Dec". */
  note?: string;
  /** Latest version of the source document, when pinned and known. */
  latest?: { id: string; name: string };
  holders: RelHolder[];
  /** Variable edges: the names read. */
  names?: string[];
  /** Configurations of the source that the link asks for. */
  configurations?: string[];
}

export interface RelGraph {
  document: { id: string; name: string };
  nodes: RelNode[];
  edges: RelEdge[];
}

export interface VersionRow {
  id: string;
  name: string;
  created_at: number;
}

/** A document that uses this one, from the server's used-by index (Phase 2). */
export interface UsedByRow {
  document: string;
  name: string;
  /** The tab of this document it reads; empty when unknown. */
  source_tab: string;
  /** Its tab that reads it. */
  consumer_tab: string;
  consumer_tab_name?: string;
  kind: "instance" | "subassembly" | "derived";
  /** What it reads of this document: a version id, `branch:<name>`, or "" for the main branch. */
  version: string;
}

/** What `GET /documents/{id}/used-by` answers. */
export interface UsedByResponse {
  used_by: UsedByRow[];
  /** Documents that use this one but the caller cannot open: counted, never named. */
  hidden: number;
}

export interface RelOptions {
  /** Versions of other documents, by id (newest is the one with the latest created_at). */
  versions?: Record<string, readonly VersionRow[]>;
  /** Names of other documents, by id. */
  documentNames?: Record<string, string>;
  /** Whether an in-context snapshot of a Component is out of date: "stale", "synced", or undefined when it cannot be told. */
  contextState?: (studio: string, contextId: string, ctx: unknown) => "stale" | "synced" | undefined;
  /** Documents that use this one (the server's used-by index). */
  usedBy?: readonly UsedByRow[];
  /** How many more use it that the caller cannot open. */
  usedByHidden?: number;
  /** This document's own versions, to name what a consumer pins. */
  ownVersions?: readonly VersionRow[];
}

const values = (v: unknown): unknown[] => (v && typeof v === "object" ? Object.values(v as Record<string, unknown>) : []);
const entries = (v: unknown): [string, unknown][] => (v && typeof v === "object" ? Object.entries(v as Record<string, unknown>) : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const field = (v: unknown, key: string): unknown => (v && typeof v === "object" ? (v as Record<string, unknown>)[key] : undefined);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const ordered = (d: Document): Tab[] => Object.values(d.tabs).sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : a.id.localeCompare(b.id)));

export const latestOf = (rows: readonly VersionRow[] | undefined): VersionRow | null =>
  (rows ?? []).reduce<VersionRow | null>((best, v) => (!best || v.created_at > best.created_at || (v.created_at === best.created_at && v.id > best.id) ? v : best), null);

/** The collection the graph keeps its own marks in, on a Component (`role`) or on any consuming tab (`waive:<edge id>`). */
export const RELATIONS_COLLECTION = "relations";
export const ROLE_ENTRY = "role";
export const waiverEntry = (edgeId: string) => `waive:${edgeId}`;

export function isScaffold(tab: Tab | undefined): boolean {
  if (!tab || tab.kind.type !== "part_studio") return false;
  return field(tab.kind.collections?.[RELATIONS_COLLECTION]?.[ROLE_ENTRY], "scaffold") === true;
}

/** A link's version as stored: `version` key present = another document's link. */
function linkVersion(version: unknown, versions: readonly VersionRow[] | undefined): RelVersion {
  const v = str(version);
  if (!v) return { mode: "workspace" };
  if (v.startsWith("branch:")) return { mode: "branch", branch: v.slice(7) };
  const row = versions?.find((r) => r.id === v);
  return { mode: "pinned", version: v, ...(row ? { versionName: row.name } : {}) };
}

function versionStatus(ver: RelVersion, versions: readonly VersionRow[] | undefined): Pick<RelEdge, "status" | "note" | "latest"> {
  if (ver.mode !== "pinned" || !versions) return { status: "ok" };
  const latest = latestOf(versions);
  const pinned = versions.find((v) => v.id === ver.version);
  if (!pinned) return { status: "broken", note: "the pinned version no longer exists", ...(latest ? { latest: { id: latest.id, name: latest.name } } : {}) };
  if (latest && latest.id !== pinned.id && latest.created_at >= pinned.created_at) return { status: "newer", note: `${latest.name} is newer than ${pinned.name}`, latest: { id: latest.id, name: latest.name } };
  return { status: "ok", ...(latest ? { latest: { id: latest.id, name: latest.name } } : {}) };
}

const versionKey = (v: RelVersion) => (v.mode === "pinned" ? `@${v.version}` : v.mode === "branch" ? `@branch:${v.branch}` : v.mode === "workspace" ? "@main" : "");

/** Builds the graph. */
export function buildRelations(doc: Document, opts: RelOptions = {}): RelGraph {
  const nodes = new Map<string, RelNode>();
  const edges = new Map<string, RelEdge>();
  const tabs = ordered(doc);
  const docName = (id: string, fallback = "") => opts.documentNames?.[id] || fallback || "Another document";

  // ---- nodes for this document's elements
  const docVars = doc.variables ?? {};
  if (Object.keys(docVars).length) nodes.set("vars", { id: "vars", kind: "variables", name: "Document variables", detail: plural(Object.keys(docVars).length, "variable"), vars: { owns: { ...docVars }, reads: [], overrides: [], shadows: [] } });
  for (const t of tabs) {
    const k = t.kind;
    const base = { id: t.id, tab: t.id, name: t.name };
    switch (k.type) {
      case "part_studio": {
        const n = Object.keys(k.features).length;
        const partEntries = entries(k.collections?.parts);
        const parts = partEntries
          .map(([, p]) => str(field(p, "name")))
          .filter(Boolean);
        const partRefs = partEntries.map(([id, p]) => ({ id, name: str(field(p, "name")) || id }));
        nodes.set(t.id, {
          ...base,
          kind: "part_studio",
          detail: plural(n, "feature"),
          vars: componentVariables(doc, k),
          scaffold: isScaffold(t),
          ...(parts.length ? { parts } : {}),
          ...(partRefs.length ? { partRefs } : {}),
          configurations: Object.keys(k.configurations ?? {}),
        });
        break;
      }
      case "scad":
        nodes.set(t.id, { ...base, kind: "scad", detail: "OpenSCAD" });
        break;
      case "assembly":
        nodes.set(t.id, { ...base, kind: "assembly", detail: plural(values(k.collections.instances).length, "instance") });
        break;
      case "drawing": {
        const sheets = values(k.collections.sheets);
        nodes.set(t.id, { ...base, kind: "drawing", detail: plural(sheets.length, "sheet") });
        break;
      }
      case "bom":
        nodes.set(t.id, { ...base, kind: "bom", detail: "Bill of materials" });
        break;
      case "cam":
        nodes.set(t.id, { ...base, kind: "cam", detail: plural(values(k.collections.setups).length, "setup") });
        break;
      case "sim":
        nodes.set(t.id, { ...base, kind: "sim", detail: "Simulation" });
        break;
      case "canvas": {
        const items = values(k.collections.items);
        nodes.set(t.id, { ...base, kind: "canvas", detail: plural(items.length, "item") });
        break;
      }
    }
  }

  // ---- edges
  const sourceNode = (tab: string, document: string, versionRaw: unknown, linked: boolean): { id: string; version: RelVersion; versions?: readonly VersionRow[] } => {
    if (!linked || !document || document === doc.id) {
      if (!nodes.has(tab)) nodes.set(`missing:${tab}`, { id: `missing:${tab}`, kind: "missing", name: "Missing source", detail: "deleted or renamed" });
      return { id: nodes.has(tab) ? tab : `missing:${tab}`, version: { mode: "live" } };
    }
    const id = `doc:${document}`;
    if (!nodes.has(id)) nodes.set(id, { id, kind: "external", name: docName(document), detail: "linked document", document });
    const versions = opts.versions?.[document];
    return { id, version: linkVersion(versionRaw, versions), versions };
  };
  const link = (from: { id: string; version: RelVersion; versions?: readonly VersionRow[] }, to: string, kind: RelEdgeKind, holder: RelHolder | null, extra: Partial<RelEdge> = {}) => {
    const id = `${kind}:${from.id}->${to}${versionKey(from.version)}`;
    let e = edges.get(id);
    if (!e) {
      const st = from.id.startsWith("missing:") ? { status: "broken" as const, note: "its source is gone" } : versionStatus(from.version, from.versions);
      e = { id, from: from.id, to, kind, version: from.version, ...st, holders: [], ...extra };
      edges.set(id, e);
    }
    if (holder && !e.holders.some((h) => h.tab === holder.tab && h.id === holder.id)) e.holders.push(holder);
    return e;
  };

  for (const t of tabs) {
    const k = t.kind;
    if (k.type === "part_studio") {
      // Document variables it reads.
      const reads = nodes.get(t.id)?.vars?.reads.map((r) => r.name) ?? [];
      if (reads.length && nodes.has("vars")) link({ id: "vars", version: { mode: "live" } }, t.id, "variable", null, { names: reads });
      for (const f of Object.values(k.features)) {
        if (f.kind !== "derived" || f.suppressed) continue;
        const p = f.params;
        const text = (key: string) => (p[key]?.t === "text" ? (p[key].v as string).trim() : "");
        const src = text("tab");
        if (!src) continue;
        const document = text("document");
        const other = !!document && document !== doc.id;
        const from = sourceNode(src, document, text("version"), other);
        const e = link(from, t.id, "derived", { tab: t.id, kind: "feature", id: f.id, name: f.name, sourceTab: src });
        const cfg = text("configuration");
        if (cfg && !(e.configurations ?? []).includes(cfg)) e.configurations = [...(e.configurations ?? []), cfg];
        if (other && !opts.documentNames?.[document] && text("source_name")) {
          const n = nodes.get(from.id);
          if (n && n.name === "Another document") n.name = text("source_name");
        }
      }
      for (const [cid, ctx] of entries(k.collections?.contexts)) {
        const assembly = str(field(ctx, "assembly"));
        if (!assembly) continue;
        const from = sourceNode(assembly, "", undefined, false);
        const state = opts.contextState?.(t.id, cid, ctx);
        const captured = str(field(ctx, "captured"));
        const e = link(from, t.id, "context", { tab: t.id, kind: "context", id: cid, name: str(field(ctx, "name")) || "Context" });
        if (state === "stale" && e.status === "ok") {
          e.status = "stale";
          e.note = `the assembly changed since the context was captured${captured ? ` (${captured.slice(0, 10)})` : ""}`;
        }
      }
      continue;
    }
    if (k.type === "scad") continue;
    const colls = k.collections;
    if (k.type === "assembly") {
      for (const [iid, inst] of entries(colls.instances)) {
        const s = field(inst, "source");
        const tab = str(field(s, "tab"));
        if (!tab) continue;
        const document = str(field(s, "document"));
        const linked = !!document && document !== doc.id;
        const from = sourceNode(tab, document, field(s, "version"), linked);
        if (linked && !opts.documentNames?.[document]) {
          const n = nodes.get(from.id);
          const named = str(field(s, "document_name"));
          if (n && named && n.name === "Another document") n.name = named;
        }
        const part = str(field(s, "part"));
        const instName = str(field(inst, "name")) || iid;
        const sub = str(field(inst, "kind")) === "assembly";
        const e = link(from, t.id, sub ? "subassembly" : "instance", { tab: t.id, kind: "instance", id: iid, name: instName, sourceTab: tab, ...(part ? { sourcePart: part } : {}) });
        if (!linked && part) {
          const srcNode = nodes.get(from.id);
          if (srcNode && srcNode.kind === "part_studio") {
            const refs = (srcNode.partRefs ??= []);
            if (!refs.some((r) => r.id === part)) refs.push({ id: part, name: instName });
          }
        }
        const cfg = str(field(s, "configuration"));
        if (cfg && !(e.configurations ?? []).includes(cfg)) e.configurations = [...(e.configurations ?? []), cfg];
      }
    } else if (k.type === "drawing") {
      for (const sheet of values(colls.sheets)) {
        const views = field(sheet, "views");
        for (const v of Array.isArray(views) ? views : []) {
          const s = field(field(v, "kind"), "source") ?? field(v, "source");
          const tab = str(field(s, "tab"));
          if (!tab) continue;
          link(sourceNode(tab, "", undefined, false), t.id, "drawing", { tab: t.id, kind: "view", id: str(field(v, "id")), name: str(field(v, "name")) || str(field(sheet, "name")) || "View", sourceTab: tab });
        }
      }
    } else if (k.type === "bom") {
      const tab = str(field(field(colls.settings, "main"), "assembly"));
      if (tab) link(sourceNode(tab, "", undefined, false), t.id, "bom", { tab: t.id, kind: "setting", id: "main", name: "Assembly" });
    } else if (k.type === "cam") {
      for (const [sid, setup] of entries(colls.setups)) {
        const s = field(setup, "source");
        const tab = str(field(s, "tab"));
        const document = str(field(s, "document"));
        if (tab && (!document || document === doc.id)) link(sourceNode(tab, "", undefined, false), t.id, "cam", { tab: t.id, kind: "setting", id: sid, name: str(field(setup, "name")) || "Setup", sourceTab: tab });
      }
    } else if (k.type === "sim") {
      const tab = str(field(field(colls.config, "main"), "assembly_tab"));
      if (tab) link(sourceNode(tab, "", undefined, false), t.id, "sim", { tab: t.id, kind: "setting", id: "main", name: "Assembly" });
    } else if (k.type === "canvas") {
      for (const [iid, item] of entries(colls.items)) {
        if (str(field(item, "kind")) !== "cad_ref") continue;
        const target = str(field(item, "targetTabId"));
        if (target && nodes.has(target)) {
          link({ id: t.id, version: { mode: "live" } }, target, "canvas", { tab: t.id, kind: "setting", id: iid, name: str(field(item, "targetName")) || "Canvas link", sourceTab: target });
        }
      }
    }
  }

  // ---- documents that use this one
  const hidden = opts.usedByHidden ?? 0;
  for (const u of opts.usedBy ?? []) {
    const id = `used:${u.document}`;
    if (!nodes.has(id)) nodes.set(id, { id, kind: "consumer", name: u.name || "Another document", detail: "uses this document", document: u.document });
    const from = u.source_tab && nodes.has(u.source_tab) ? u.source_tab : nodes.has("vars") ? "vars" : (tabs[0]?.id ?? "vars");
    const ver = linkVersion(u.version, opts.ownVersions);
    const e = link({ id: from, version: ver, versions: opts.ownVersions }, id, "uses_this", { tab: u.consumer_tab, kind: u.kind === "derived" ? "feature" : "instance", id: u.consumer_tab, name: u.consumer_tab_name || u.consumer_tab });
    // Their pin is theirs to update: say it, but it is not this document's problem.
    if (e.status === "newer") e.note = `pins ${ver.versionName ?? "an older version"}; ${e.latest?.name ?? "a newer one"} exists`;
  }
  if (hidden) nodes.set("used:hidden", { id: "used:hidden", kind: "consumer", name: plural(hidden, "document") + " you cannot open", detail: "also use this document" });

  // ---- suggestions: a Component that only feeds other Components is a scaffold in all but name
  const out = [...edges.values()];
  for (const n of nodes.values()) {
    if (n.kind !== "part_studio" || n.scaffold) continue;
    const consumers = out.filter((e) => e.from === n.id);
    if (consumers.length && consumers.every((e) => e.kind === "derived")) n.scaffoldSuggested = true;
  }

  return { document: { id: doc.id, name: doc.name }, nodes: [...nodes.values()], edges: out };
}

// ---------------------------------------------------------------- walking the graph

/** Node ids downstream of `start` (not including it). */
export function downstream(g: Pick<RelGraph, "edges">, start: Iterable<string>, kinds?: ReadonlySet<RelEdgeKind>): Set<string> {
  const out = new Set<string>();
  const queue = [...start];
  const from = new Map<string, RelEdge[]>();
  for (const e of g.edges) if (!kinds || kinds.has(e.kind)) (from.get(e.from) ?? from.set(e.from, []).get(e.from)!).push(e);
  while (queue.length) {
    const id = queue.shift()!;
    for (const e of from.get(id) ?? []) if (!out.has(e.to)) out.add(e.to), queue.push(e.to);
  }
  for (const s of start) out.delete(s);
  return out;
}

/** Node ids upstream of `start` (not including it). */
export function upstream(g: Pick<RelGraph, "edges">, start: Iterable<string>): Set<string> {
  const out = new Set<string>();
  const queue = [...start];
  const to = new Map<string, RelEdge[]>();
  for (const e of g.edges) (to.get(e.to) ?? to.set(e.to, []).get(e.to)!).push(e);
  while (queue.length) {
    const id = queue.shift()!;
    for (const e of to.get(id) ?? []) if (!out.has(e.from)) out.add(e.from), queue.push(e.from);
  }
  for (const s of start) out.delete(s);
  return out;
}

/** Every simple path from `a` to `b`, as edge-id lists (at most `limit`). */
export function pathsBetween(g: Pick<RelGraph, "edges">, a: string, b: string, limit = 20): string[][] {
  const from = new Map<string, RelEdge[]>();
  for (const e of g.edges) (from.get(e.from) ?? from.set(e.from, []).get(e.from)!).push(e);
  const out: string[][] = [];
  const walk = (at: string, seen: Set<string>, path: string[]) => {
    if (out.length >= limit) return;
    if (at === b) return void out.push(path);
    for (const e of from.get(at) ?? []) if (!seen.has(e.to)) walk(e.to, new Set([...seen, e.to]), [...path, e.id]);
  };
  walk(a, new Set([a]), []);
  return out;
}
