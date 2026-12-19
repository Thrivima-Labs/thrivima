/**
 * What the Relationships view changes, each as ops on the document so Undo,
 * history, branches and merges treat it like any other edit:
 * - a link's version: every instance (set_entry) or Derived feature
 *   (set_param) behind the edge, in one batch; an instance's part is checked
 *   in the version first, as the Source panel does;
 * - a variable's expression (set_doc_variable / set_variable), or a new one;
 * - a Component's Scaffold mark, and a rule warning's waiver (set_entry in
 *   the `relations` collection).
 */
import { RELATIONS_COLLECTION, ROLE_ENTRY, waiverEntry, type RelEdge } from "@graphicad/ai-core";
import type { DocSession } from "../doc/session";
import type { Document, Op } from "../doc/types";
import { isLinked, loadLinked, reloadLinked, switchProblem, type PartSource } from "../tabs/assembly/crossDoc";

export interface ActionResult {
  ok: boolean;
  message?: string;
}

const field = (v: unknown, key: string): unknown => (v && typeof v === "object" ? (v as Record<string, unknown>)[key] : undefined);

/** A link's target in words: "V5", "the main branch", "branch exp". */
export function targetWords(target: string | null, versionName?: string): string {
  if (!target) return "the main branch";
  if (target.startsWith("branch:")) return `branch ${target.slice(7)}`;
  return versionName ?? "that version";
}

/**
 * Points the link at `target`: a version id, `branch:<name>` (instances only),
 * or null for the other document's main branch (workspace).
 */
export async function repinEdge(session: DocSession, edge: RelEdge, target: string | null, names: { document: string; version?: string }): Promise<ActionResult> {
  const doc = session.doc();
  const ops: Op[] = [];
  if (edge.kind === "instance" || edge.kind === "subassembly") {
    const checked = new Set<string>();
    if (target) reloadLinked(edge.from.replace(/^doc:/, ""));
    for (const h of edge.holders) {
      const inst = doc.tabs[h.tab]?.kind.type === "assembly" ? (doc.tabs[h.tab].kind as { collections: Record<string, Record<string, unknown>> }).collections.instances?.[h.id] : undefined;
      const source = field(inst, "source") as PartSource | undefined;
      if (!inst || !source || !isLinked(source)) continue;
      const next = { ...(inst as object), source: { ...source, version: target } };
      // Check each distinct part once: it must exist in the version chosen.
      const key = `${source.tab}|${source.part ?? ""}|${source.configuration ?? ""}`;
      if (edge.kind === "instance" && !checked.has(key)) {
        checked.add(key);
        const r = await loadLinked(next.source);
        const problem = switchProblem(r, source.part, names.document, targetWords(target, names.version));
        if (problem) return { ok: false, message: problem.message };
      }
      ops.push({ op: "set_entry", tab: h.tab, collection: "instances", id: h.id, value: next });
    }
  } else if (edge.kind === "derived") {
    if (target?.startsWith("branch:")) return { ok: false, message: "A Derived feature reads a version or the main branch, not another branch." };
    for (const h of edge.holders) ops.push({ op: "set_param", tab: h.tab, feature: h.id, key: "version", value: { t: "text", v: target ?? "" } });
  } else return { ok: false, message: "This link has no version to change." };
  if (!ops.length) return { ok: false, message: "Nothing uses this link any more." };
  const label = `${names.document}: ${target ? (target.startsWith("branch:") ? `following ${targetWords(target)}` : `pinned to ${targetWords(target, names.version)}`) : "following the main branch"} (${ops.length} ${ops.length === 1 ? "link" : "links"})`;
  const ok = session.apply(ops.length === 1 ? ops[0] : { op: "batch", ops }, { label });
  return ok ? { ok, message: label } : { ok, message: "The change was not saved." };
}

/** Sets a variable: a document variable when `tab` is omitted, else the Component's own. */
export function setVariable(session: DocSession, name: string, expr: string | null, tab?: string): boolean {
  const op: Op = tab ? { op: "set_variable", tab, name, expr } : { op: "set_doc_variable", name, expr };
  return session.apply(op, { label: `${expr == null ? "Deleted" : "Set"} ${name}${expr == null ? "" : ` = ${expr}`}` });
}

export function setScaffold(session: DocSession, tab: string, on: boolean): boolean {
  const name = session.doc().tabs[tab]?.name ?? "Component";
  return session.apply({ op: "set_entry", tab, collection: RELATIONS_COLLECTION, id: ROLE_ENTRY, value: on ? { scaffold: true } : null }, { label: on ? `Marked ${name} as a Scaffold` : `${name} is no longer a Scaffold` });
}

/** Waives the rule warning on `edge` with `reason` (null removes the waiver). Kept on the consuming tab. */
export function waive(session: DocSession, edge: RelEdge, reason: string | null): boolean {
  const doc: Document = session.doc();
  if (!doc.tabs[edge.to] || doc.tabs[edge.to].kind.type === "scad") return false;
  return session.apply(
    { op: "set_entry", tab: edge.to, collection: RELATIONS_COLLECTION, id: waiverEntry(edge.id), value: reason ? { reason, at: new Date().toISOString() } : null },
    { label: reason ? `Waived a link warning on ${doc.tabs[edge.to].name}` : `Removed a waiver on ${doc.tabs[edge.to].name}` },
  );
}
