/**
 * Checks of a relationship graph: broken links, newer versions, stale
 * contexts, shadowed variables, and the top-down rules (Phase 3).
 *
 * The rules hold against the Scaffold role (a flag on a Component):
 * - Down only: nothing but document variables and other Scaffolds feeds a
 *   Scaffold; an in-context link (data from an assembly back into a
 *   Component) is shown, as info, since it is a supported workflow.
 * - No sideways links: a Derived link between two Components that are not
 *   Scaffolds.
 * - No skipped levels: a direct link A → C when A → Scaffold B → … → C
 *   exists too.
 * They run only once the document has a Scaffold, and they warn: nothing is
 * refused. A warning can be waived with a reason, kept on the consuming tab
 * (`relations` collection, `waive:<edge id>`), so it undoes and merges as an op.
 */
import type { Document } from "../types";
import { RELATIONS_COLLECTION, waiverEntry, type RelEdge, type RelGraph } from "./graph";

export type RelRule = "broken" | "newer" | "stale" | "shadow" | "upward" | "context" | "sideways" | "skip";

export interface RelIssue {
  /** `${rule}:${edge or node id}`. */
  id: string;
  rule: RelRule;
  level: "info" | "warning" | "error";
  edge?: string;
  node?: string;
  message: string;
  /** Waived by someone, with their reason. */
  waived?: { reason: string; at?: string };
}

export const RULE_WORDS: Record<RelRule, string> = {
  broken: "Broken link",
  newer: "Newer version",
  stale: "Stale context",
  shadow: "Shadowed variable",
  upward: "Data flows up",
  context: "In-context link",
  sideways: "Sideways link",
  skip: "Skipped level",
};

/** Whether rule checks are on: the document has at least one Scaffold. */
export const rulesActive = (g: RelGraph) => g.nodes.some((n) => n.scaffold);

const field = (v: unknown, key: string): unknown => (v && typeof v === "object" ? (v as Record<string, unknown>)[key] : undefined);

function waiverOf(doc: Document, e: RelEdge): RelIssue["waived"] | undefined {
  const tab = doc.tabs[e.to];
  if (!tab || tab.kind.type === "scad") return undefined;
  const colls = (tab.kind as { collections?: Record<string, Record<string, unknown>> }).collections;
  const w = colls?.[RELATIONS_COLLECTION]?.[waiverEntry(e.id)];
  const reason = field(w, "reason");
  return typeof reason === "string" ? { reason, ...(typeof field(w, "at") === "string" ? { at: field(w, "at") as string } : {}) } : undefined;
}

export function relationIssues(doc: Document, g: RelGraph): RelIssue[] {
  const out: RelIssue[] = [];
  const node = new Map(g.nodes.map((n) => [n.id, n]));
  const name = (id: string) => node.get(id)?.name ?? id;
  const push = (i: Omit<RelIssue, "waived">, e?: RelEdge) => {
    const waived = e ? waiverOf(doc, e) : undefined;
    out.push(waived ? { ...i, waived } : i);
  };

  for (const e of g.edges) {
    if (e.status === "broken") push({ id: `broken:${e.id}`, rule: "broken", level: "error", edge: e.id, message: `${name(e.to)}: ${e.note ?? "its source is gone"}.` });
    else if (e.status === "newer" && e.kind !== "uses_this") push({ id: `newer:${e.id}`, rule: "newer", level: "warning", edge: e.id, message: `${name(e.to)} uses ${e.version.versionName ?? "an older version"} of ${name(e.from)}; ${e.latest?.name ?? "a newer one"} exists.` }, e);
    else if (e.status === "stale") push({ id: `stale:${e.id}`, rule: "stale", level: "warning", edge: e.id, message: `${name(e.to)}: ${e.note ?? "its context is out of date"}.` }, e);
  }
  for (const n of g.nodes) for (const s of n.vars?.shadows ?? []) out.push({ id: `shadow:${n.id}:${s}`, rule: "shadow", level: "info", node: n.id, message: `${n.name} has its own ${s}, so the document's ${s} does not reach it.` });

  if (!rulesActive(g)) return out;
  const scaffold = (id: string) => !!node.get(id)?.scaffold;
  const component = (id: string) => node.get(id)?.kind === "part_studio";
  const derived = g.edges.filter((e) => e.kind === "derived");

  for (const e of g.edges) {
    if (e.kind === "context") {
      push({ id: `context:${e.id}`, rule: "context", level: "info", edge: e.id, message: `${name(e.to)} takes geometry from ${name(e.from)} in context: data flows up from the assembly.` }, e);
      continue;
    }
    if (scaffold(e.to) && e.kind !== "variable" && !scaffold(e.from) && node.get(e.from)?.kind !== "external") {
      push({ id: `upward:${e.id}`, rule: "upward", level: "warning", edge: e.id, message: `Scaffold ${name(e.to)} reads ${name(e.from)}, which is not a Scaffold: data should flow down only.` }, e);
      continue;
    }
    if (e.kind === "derived" && component(e.from) && component(e.to) && !scaffold(e.from) && !scaffold(e.to)) {
      push({ id: `sideways:${e.id}`, rule: "sideways", level: "warning", edge: e.id, message: `${name(e.to)} derives from ${name(e.from)}: two parts reading each other is a sideways link. Move what they share to a Scaffold.` }, e);
    }
  }

  // Skipped levels: A → C directly, and A → B (Scaffold) → … → C through Derived links.
  const out1 = new Map<string, RelEdge[]>();
  for (const e of derived) (out1.get(e.from) ?? out1.set(e.from, []).get(e.from)!).push(e);
  for (const e of derived) {
    if (!scaffold(e.from)) continue;
    // Is C reachable from A through a Scaffold other than A, without this edge?
    const seen = new Set<string>([e.from]);
    const queue = (out1.get(e.from) ?? []).filter((x) => x !== e && scaffold(x.to)).map((x) => x.to);
    let via: string | null = null;
    for (const q of queue) seen.add(q);
    while (queue.length && !via) {
      const at = queue.shift()!;
      for (const x of out1.get(at) ?? []) {
        if (x.to === e.to) {
          via = at;
          break;
        }
        if (!seen.has(x.to) && scaffold(x.to)) seen.add(x.to), queue.push(x.to);
      }
    }
    if (via) push({ id: `skip:${e.id}`, rule: "skip", level: "warning", edge: e.id, message: `${name(e.to)} reads ${name(e.from)} directly, skipping ${name(via)}: take it from ${name(via)} instead.` }, e);
  }
  return out;
}
