/**
 * The relationship graph (relations/) as agent tools, for the Assistant and
 * the MCP server alike: get_relationships (the graph, compact), mark_scaffold
 * and waive_relation_issue (each one set_entry op), and the document scope of
 * get_dependencies (treeTools.ts).
 *
 * What the document alone cannot say (other documents' versions and names,
 * who uses this one) comes from the host's optional `relationOptions`; without
 * it the graph is still whole, only newer-version checks are skipped.
 *
 * Replies are compact on purpose: a model pays for every token on every step,
 * so node ids double as references, statuses that are fine say "ok" once, and
 * holder lists collapse to a count past three.
 */
import type { ChangeInfo, ToolDef, ToolResult } from "./engine";
import { buildRelations, downstream, upstream, isScaffold, RELATIONS_COLLECTION, ROLE_ENTRY, waiverEntry, type RelEdge, type RelGraph, type RelNode, type RelOptions, type RelVersion } from "./relations/graph";
import { relationIssues, rulesActive, RULE_WORDS, type RelIssue } from "./relations/rules";
import { variableTrace } from "./relations/trace";
import { didYouMean, show, type JsonSchema } from "./schema";
import type { Document, Op, Tab } from "./types";

export interface RelationHost {
  doc(): Document;
  apply(op: Op, change: ChangeInfo): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Other documents' versions and names, and who uses this one; absent: the graph from this document alone. */
  relationOptions?(doc: Document): Promise<RelOptions>;
}

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });

/** Options from the host, or none: a failing fetch must not cost the agent the graph. */
export async function relationOptionsOf(host: Pick<RelationHost, "relationOptions">, doc: Document): Promise<{ opts: RelOptions; known: boolean }> {
  if (!host.relationOptions) return { opts: {}, known: false };
  try {
    return { opts: await host.relationOptions(doc), known: true };
  } catch {
    return { opts: {}, known: false };
  }
}

// ---------------------------------------------------------------- compact forms

export const versionWords = (v: RelVersion): string =>
  v.mode === "live" ? "live" : v.mode === "workspace" ? "main" : v.mode === "branch" ? `branch ${v.branch}` : `${v.versionName ?? v.version} (pinned)`;

export interface CompactNode {
  id: string;
  kind: string;
  name: string;
  detail: string;
  /** true when marked; "suggested" when it only feeds other Components. */
  scaffold?: true | "suggested";
  owns?: string[];
  reads?: string[];
  shadows?: string[];
  configurations?: string[];
  parts?: string[];
}

export interface CompactEdge {
  from: string;
  to: string;
  kind: string;
  version: string;
  status: string;
  note?: string;
  /** Where the link is written: names when three or fewer, else how many. */
  holders?: string[] | number;
  /** Variable links: the names read. */
  names?: string[];
  configurations?: string[];
}

export interface CompactIssue {
  rule: string;
  level: string;
  message: string;
  /** The edge id to pass to waive_relation_issue. */
  edge?: string;
  node?: string;
  waived?: string;
}

export function compactNode(n: RelNode, includeParts = false): CompactNode {
  const out: CompactNode = { id: n.id, kind: n.kind, name: n.name, detail: n.detail };
  if (n.scaffold) out.scaffold = true;
  else if (n.scaffoldSuggested) out.scaffold = "suggested";
  const owns = Object.keys(n.vars?.owns ?? {});
  const reads = (n.vars?.reads ?? []).map((r) => r.name);
  if (owns.length) out.owns = owns;
  if (reads.length) out.reads = reads;
  if (n.vars?.shadows.length) out.shadows = n.vars.shadows;
  if (n.configurations?.length) out.configurations = n.configurations;
  if (includeParts && n.parts?.length) out.parts = n.parts;
  return out;
}

export function compactEdge(e: RelEdge): CompactEdge {
  const out: CompactEdge = { from: e.from, to: e.to, kind: e.kind, version: versionWords(e.version), status: e.status };
  if (e.note) out.note = e.note;
  if (e.holders.length) out.holders = e.holders.length <= 3 ? e.holders.map((h) => h.name) : e.holders.length;
  if (e.names?.length) out.names = e.names;
  if (e.configurations?.length) out.configurations = e.configurations;
  return out;
}

export function compactIssue(i: RelIssue): CompactIssue {
  return { rule: i.rule, level: i.level, message: i.message, ...(i.edge ? { edge: i.edge } : {}), ...(i.node && !i.edge ? { node: i.node } : {}), ...(i.waived ? { waived: i.waived.reason } : {}) };
}

/** A node by id, tab name or document name, case-insensitive; with a hint when it is not there. */
export function findNode(g: RelGraph, key: string): { node?: RelNode; error?: string } {
  const k = key.trim();
  const node = g.nodes.find((n) => n.id === k) ?? g.nodes.find((n) => n.name.toLowerCase() === k.toLowerCase());
  if (node) return { node };
  const hint = didYouMean(k, g.nodes.map((n) => n.name));
  return { error: `No tab or linked document ${show(key)} in the graph${hint ? `; did you mean ${show(hint)}?` : ""}. Nodes: ${g.nodes.map((n) => `${n.name} (${n.id})`).join(", ")}.` };
}

/** Node ids within `depth` links of `start`, either direction. */
function neighbourhood(g: RelGraph, start: string, depth: number): Set<string> {
  const keep = new Set([start]);
  let frontier = [start];
  for (let d = 0; d < depth && frontier.length; d++) {
    const next: string[] = [];
    for (const e of g.edges) {
      for (const [a, b] of [[e.from, e.to], [e.to, e.from]] as const) {
        if (frontier.includes(a) && !keep.has(b)) keep.add(b), next.push(b);
      }
    }
    frontier = next;
  }
  return keep;
}

/** Where a variable lives: a document variable, or a Component's own (by `tab`, else the first that owns it). */
function variableOwner(doc: Document, name: string, tab?: Tab): { tab?: Tab; error?: string } {
  const own = (t: Tab) => t.kind.type === "part_studio" && name in (t.kind.variables ?? {});
  if (tab) return own(tab) ? { tab } : name in (doc.variables ?? {}) ? {} : { error: `${tab.name} has no variable ${show(name)}${namesHint(name, Object.keys(tab.kind.type === "part_studio" ? tab.kind.variables : {}))}.` };
  if (name in (doc.variables ?? {})) return {};
  const owner = Object.values(doc.tabs).sort((a, b) => (a.order < b.order ? -1 : 1)).find(own);
  if (owner) return { tab: owner };
  const all = [...Object.keys(doc.variables ?? {}), ...Object.values(doc.tabs).flatMap((t) => (t.kind.type === "part_studio" ? Object.keys(t.kind.variables) : []))];
  return { error: `No variable ${show(name)} in this document${namesHint(name, all)}.` };
}
const namesHint = (name: string, names: string[]) => {
  const h = didYouMean(name, names);
  return h ? `; did you mean ${show(h)}?` : names.length ? `; variables: ${[...new Set(names)].slice(0, 30).join(", ")}` : "";
};

const nameOf = (g: RelGraph) => {
  const m = new Map(g.nodes.map((n) => [n.id, n.name]));
  return (id: string) => m.get(id) ?? id;
};

/** A variable's trace, compact: what names it and everything a change to it rebuilds. */
export function compactTrace(doc: Document, g: RelGraph, name: string, tab?: string) {
  const t = variableTrace(doc, g, name, tab);
  const nm = nameOf(g);
  return {
    name: t.name,
    ...(t.tab ? { tab: nm(t.tab) } : { owner: "document" }),
    expr: t.expr,
    summary: t.summary,
    uses: t.uses.slice(0, 20).map((u) => (u.tab ? `${nm(u.tab)}: ${u.label}` : u.label)),
    ...(t.uses.length > 20 ? { uses_omitted: t.uses.length - 20 } : {}),
    direct: t.direct.map(nm),
    rebuilds: t.reach.filter((id) => !t.direct.includes(id)).map(nm),
  };
}

// ---------------------------------------------------------------- get_dependencies, document scope

/**
 * get_dependencies with scope "document": a tab across links (its sources, what
 * consumes it, both transitively), a variable's trace, or "summary" (the
 * graph's roots and ends). Reads only.
 */
export async function documentDependencies(host: Pick<RelationHost, "relationOptions">, doc: Document, target: string, currentTab?: string): Promise<ToolResult> {
  const { opts } = await relationOptionsOf(host, doc);
  const g = buildRelations(doc, opts);
  const nm = nameOf(g);
  const issues = relationIssues(doc, g);
  const raw = target.trim();

  if (raw.toLowerCase() === "summary") {
    const into = new Set(g.edges.map((e) => e.to));
    const outOf = new Set(g.edges.map((e) => e.from));
    return {
      ok: true,
      scope: "document",
      nodes: g.nodes.length,
      links: g.edges.length,
      sources: g.nodes.filter((n) => !into.has(n.id) && outOf.has(n.id)).map((n) => `${n.name} (${n.id})`),
      ends: g.nodes.filter((n) => into.has(n.id) && !outOf.has(n.id)).map((n) => `${n.name} (${n.id})`),
      unlinked: g.nodes.filter((n) => !into.has(n.id) && !outOf.has(n.id)).map((n) => `${n.name} (${n.id})`),
      rules: rulesActive(g) ? "on" : "off (no Scaffold yet)",
      issues: issues.filter((i) => !i.waived && i.level !== "info").length,
      next: "get_dependencies({scope: \"document\", target: <tab or #variable>}) for one; get_relationships for the whole graph.",
    };
  }

  const varKey = raw.startsWith("#") ? raw.slice(1) : null;
  const node = varKey == null ? g.nodes.find((n) => n.id === raw) ?? g.nodes.find((n) => n.name.toLowerCase() === raw.toLowerCase()) : undefined;
  if (node) {
    const edgeOut = (e: RelEdge, other: string) => ({ id: other, name: nm(other), kind: e.kind, version: versionWords(e.version), status: e.status, ...(e.note ? { note: e.note } : {}), ...(e.holders.length ? { via: e.holders.length <= 3 ? e.holders.map((h) => h.name) : e.holders.length } : {}), ...(e.names?.length ? { names: e.names } : {}) });
    const up = g.edges.filter((e) => e.to === node.id);
    const down = g.edges.filter((e) => e.from === node.id);
    const upAll = [...upstream(g, [node.id])];
    const downAll = [...downstream(g, [node.id])];
    const mine = issues.filter((i) => i.node === node.id || (i.edge && [...up, ...down].some((e) => e.id === i.edge)));
    const v = compactNode(node);
    return {
      ok: true,
      scope: "document",
      tab: { id: node.id, name: node.name, kind: node.kind, detail: node.detail, ...(v.scaffold ? { scaffold: v.scaffold } : {}) },
      ...(v.owns || v.reads ? { variables: { ...(v.owns ? { owns: v.owns } : {}), ...(v.reads ? { reads: v.reads } : {}), ...(v.shadows ? { shadows: v.shadows } : {}) } } : {}),
      upstream: up.map((e) => edgeOut(e, e.from)),
      ...(upAll.length > up.length ? { upstream_all: upAll.map(nm) } : {}),
      downstream: down.map((e) => edgeOut(e, e.to)),
      ...(downAll.length > down.length ? { downstream_all: downAll.map(nm) } : {}),
      ...(mine.length ? { issues: mine.map(compactIssue) } : {}),
      safe_edit_note: downAll.length
        ? `A change here rebuilds ${downAll.length} downstream: ${downAll.slice(0, 8).map(nm).join(", ")}${downAll.length > 8 ? ", …" : ""}. Check them after editing.`
        : "Nothing in this document reads it.",
    };
  }

  // A variable: "#name", or a bare name that is not a tab.
  const name = varKey ?? raw;
  const cur = currentTab ? doc.tabs[currentTab] : undefined;
  // A bare name the current Component owns means that one; otherwise a document variable, then any Component's.
  const prefer = cur && cur.kind.type === "part_studio" && name in cur.kind.variables ? cur : undefined;
  const owner = variableOwner(doc, name, prefer);
  if (owner.error) {
    return { ok: false, error: varKey == null ? `No tab, linked document or variable ${show(raw)}. ${findNode(g, raw).error ?? ""}` : owner.error };
  }
  return { ok: true, scope: "document", kind: "variable", trace: compactTrace(doc, g, name, owner.tab?.id) };
}

// ---------------------------------------------------------------- the tools

export function relationTools(host: RelationHost, findTab: (doc: Document, key: unknown, type?: string | string[]) => { tab?: Tab; error?: string }): ToolDef[] {
  async function commit(op: Op, label: string, extra: Record<string, unknown> = {}): Promise<ToolResult> {
    const out = await host.apply(op, { kind: "other", label });
    if (!out.ok) return { ok: false, error: out.error };
    return { ok: true, summary: label, ...extra };
  }
  const openIssues = (doc: Document, g: RelGraph) => relationIssues(doc, g).filter((i) => !i.waived && i.level !== "info");

  return [
    {
      name: "get_relationships",
      description:
        "The document's relationship graph: every tab (Components, assemblies, drawings, BOMs…), linked documents and documents that use this one, with the links between them (kind, the version each link reads: live, main, a branch or a pinned version; status ok, newer, stale or broken), the variables each Component owns and reads, Scaffold marks and the top-down rule checks. Use it before a change that touches several Components, to see what a variable or Component change rebuilds (variable), and to find stale, broken or newer-version links.",
      help:
        "Nodes: id (a tab id; vars = document variables; doc:<id> = a linked document; used:<id> = a document using this one; missing:<id> = a source that is gone), kind, name, detail, scaffold (true, or \"suggested\" when it only feeds other Components), owns / reads / shadows (variable names). Edges: from → to in the direction data flows, kind (variable, derived, instance, subassembly, context, drawing, bom, cam, sim, uses_this), version, status, note, holders (where the link is written; a count past three). Issues: rule (broken, newer, stale, shadow, upward, context, sideways, skip), level, message, edge (pass it to waive_relation_issue), waived. The top-down rules run once a Component is marked a Scaffold (mark_scaffold). tab focuses on one tab and what is within depth links of it.",
      example: { tab: "Main assembly", depth: 1, variable: "wheel_d" },
      parameters: obj({
        tab: { type: "string", minLength: 1, description: "Focus: a tab id or name (or a node id such as doc:<id>); only nodes within depth links of it" },
        depth: { type: "integer", minimum: 1, maximum: 10, description: "With tab: how many links out (default 2)" },
        variable: { type: "string", minLength: 1, description: "Also trace this variable: where it is named and everything a change to it rebuilds" },
        variable_tab: { type: "string", minLength: 1, description: "With variable: the Component that owns it, for a Component's own variable (default: the document variable)" },
        include_parts: { type: "boolean", description: "List each Component's named parts (default false)" },
      }),
      async run(args) {
        const doc = host.doc();
        const { opts, known } = await relationOptionsOf(host, doc);
        const g = buildRelations(doc, opts);
        let keep: Set<string> | null = null;
        let focus: RelNode | undefined;
        if (typeof args.tab === "string") {
          const f = findNode(g, args.tab);
          if (!f.node) return { ok: false, error: f.error! };
          focus = f.node;
          keep = neighbourhood(g, focus.id, typeof args.depth === "number" ? args.depth : 2);
        }
        const nodes = g.nodes.filter((n) => !keep || keep.has(n.id));
        const edges = g.edges.filter((e) => !keep || (keep.has(e.from) && keep.has(e.to)));
        const edgeIds = new Set(edges.map((e) => e.id));
        const issues = relationIssues(doc, g).filter((i) => !keep || (i.edge ? edgeIds.has(i.edge) : !i.node || keep.has(i.node)));
        let trace: ReturnType<typeof compactTrace> | undefined;
        if (typeof args.variable === "string") {
          const name = args.variable.replace(/^#/, "").trim();
          let owner: Tab | undefined;
          if (typeof args.variable_tab === "string") {
            const t = findTab(doc, args.variable_tab, "part_studio");
            if (!t.tab) return { ok: false, error: `variable_tab: ${t.error}` };
            owner = t.tab;
            if (!(name in (owner.kind.type === "part_studio" ? owner.kind.variables : {}))) return { ok: false, error: variableOwner(doc, name, owner).error ?? `${owner.name} has no variable ${show(name)}.` };
          } else if (!(name in (doc.variables ?? {}))) {
            const o = variableOwner(doc, name);
            if (o.error) return { ok: false, error: o.error };
            owner = o.tab;
          }
          trace = compactTrace(doc, g, name, owner?.id);
        }
        const external = g.nodes.some((n) => n.kind === "external");
        return {
          ok: true,
          document: g.document,
          ...(focus ? { focus: focus.id, depth: typeof args.depth === "number" ? args.depth : 2, omitted: { nodes: g.nodes.length - nodes.length, links: g.edges.length - edges.length } } : {}),
          rules: rulesActive(g) ? "on" : "off (no Scaffold yet: mark_scaffold turns on the top-down checks)",
          nodes: nodes.map((n) => compactNode(n, args.include_parts === true)),
          edges: edges.map(compactEdge),
          issues: issues.map(compactIssue),
          ...(trace ? { trace } : {}),
          ...(external && !known ? { note: "The versions of linked documents are not known here, so newer-version checks were skipped." } : {}),
        };
      },
    },
    {
      name: "mark_scaffold",
      description:
        "Mark a Component as a Scaffold (or unmark it): a source of shared layout that other Components derive from. Once a document has a Scaffold, get_relationships checks the top-down rules: data flows down only, no sideways links between parts, no skipped levels. Changes only the mark, as one undo step.",
      parameters: obj({
        tab: { type: "string", minLength: 1, description: "The Component: its id or name" },
        scaffold: { type: "boolean", description: "true to mark it, false to remove the mark" },
      }, ["tab", "scaffold"]),
      example: { tab: "Top scaffold", scaffold: true },
      mutates: true,
      async run(args) {
        const doc = host.doc();
        const { tab, error } = findTab(doc, args.tab, "part_studio");
        if (!tab) return { ok: false, error: error! };
        const want = args.scaffold === true;
        if (isScaffold(tab) === want) return { ok: true, unchanged: true, summary: `${tab.name} is ${want ? "already" : "not"} a Scaffold.` };
        const op: Op = { op: "set_entry", tab: tab.id, collection: RELATIONS_COLLECTION, id: ROLE_ENTRY, value: want ? { scaffold: true } : null };
        const label = want ? `Marked ${tab.name} as a Scaffold` : `${tab.name} is no longer a Scaffold`;
        const out = await commit(op, label);
        if (!out.ok) return out;
        const after = host.doc();
        const { opts } = await relationOptionsOf(host, after);
        const g = buildRelations(after, opts);
        const open = openIssues(after, g);
        return {
          ...out,
          rules: rulesActive(g) ? "on" : "off (no Scaffold left)",
          open_issues: open.length,
          ...(open.length ? { issues: open.slice(0, 10).map(compactIssue) } : {}),
        };
      },
    },
    {
      name: "waive_relation_issue",
      description:
        "Accept one relationship issue (from get_relationships) with a reason, so it stops counting as a warning; an empty or null reason removes the waiver. edge is the issue's edge id. The waiver is kept on the tab that reads the link, as one undo step.",
      parameters: obj({
        edge: { type: "string", minLength: 1, description: "The issue's edge id (issues[].edge in get_relationships), or the issue id" },
        reason: { type: ["string", "null"], description: "Why it is acceptable; null or \"\" removes the waiver" },
      }, ["edge", "reason"]),
      example: { edge: "derived:plate->hook", reason: "The hook hangs on the plate edge by design" },
      mutates: true,
      async run(args) {
        const doc = host.doc();
        const { opts } = await relationOptionsOf(host, doc);
        const g = buildRelations(doc, opts);
        const issues = relationIssues(doc, g).filter((i) => i.edge && doc.tabs[g.edges.find((e) => e.id === i.edge)?.to ?? ""]);
        const key = String(args.edge).trim();
        const found = issues.find((i) => i.edge === key && i.rule !== "broken") ?? issues.find((i) => i.edge === key) ?? issues.find((i) => i.id === key);
        // A broken link is an error to fix, not a choice to accept: the graph never reads a waiver on one.
        if (found?.rule === "broken") return { ok: false, error: `${found.message} A broken link cannot be waived: point it at a source that exists, or remove it.` };
        const issue = found;
        if (!issue) {
          const ids = [...new Set(issues.filter((i) => i.rule !== "broken").map((i) => i.edge!))];
          return { ok: false, error: `No relationship issue on ${show(key)}. ${ids.length ? `Edges with issues: ${ids.join(", ")}.` : "This document has no issue that can be waived."}` };
        }
        const edge = g.edges.find((e) => e.id === issue.edge)!;
        const nm = nameOf(g);
        const reason = typeof args.reason === "string" ? args.reason.trim() : "";
        const words = `${RULE_WORDS[issue.rule]}: ${nm(edge.from)} → ${nm(edge.to)}`;
        if (!reason && !issue.waived) return { ok: true, unchanged: true, summary: `${words} is not waived.` };
        if (reason && issue.waived?.reason === reason) return { ok: true, unchanged: true, summary: `${words} is already waived with that reason.` };
        const op: Op = { op: "set_entry", tab: edge.to, collection: RELATIONS_COLLECTION, id: waiverEntry(edge.id), value: reason ? { reason, at: new Date().toISOString() } : null };
        return commit(op, reason ? `Waived ${words}` : `Removed the waiver on ${words}`, { edge: edge.id, rule: issue.rule, ...(reason ? { reason } : {}) });
      },
    },
  ];
}
