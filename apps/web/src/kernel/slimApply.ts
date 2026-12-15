/**
 * Applying an op costs what the op touches, not what the document holds. Every op names the tabs it reads and
 * writes, so only those go through the kernel (as JSON, with the document's own fields); the result is put back
 * among the tabs it left alone. Sending the whole document meant 0.3 s on the main thread for each op of an
 * 8 MB document, a teammate's as much as one's own, and the untouched tabs all came back as new objects, so
 * nothing downstream could tell they were the same.
 *
 * The kernel still applies the op (gc-core `apply`): this only chooses what it is shown.
 */

/** `doc_apply` of gc-wasm: a document and an op as JSON, `{ doc, inverse }` or `{ error }` back. */
export type ApplyJson = (docJson: string, opJson: string) => string;

/** Ops whose reach is the tab they name (gc-core ops.rs). An op not listed here is applied to the whole document. */
const TAB_OPS = new Set([
  "delete_tab", "rename_tab", "move_tab", "add_feature", "delete_feature", "move_feature", "rename_feature",
  "set_suppressed", "set_param", "set_variable", "set_scad_source", "set_config_value", "set_entry",
]);

type AnyOp = { op?: unknown; tab?: unknown; ops?: unknown };

/** The tab ids `op` can read or write, or null when that cannot be told from the op. */
function reach(op: AnyOp, out: Set<string>): boolean {
  if (!op || typeof op !== "object") return false;
  if (op.op === "batch") return Array.isArray(op.ops) && op.ops.every((o) => reach(o as AnyOp, out));
  if (op.op === "set_doc_variable") return true;
  if (op.op === "create_tab") {
    const id = (op.tab as { id?: unknown } | null)?.id;
    if (typeof id !== "string") return false;
    out.add(id);
    return true;
  }
  if (typeof op.op !== "string" || !TAB_OPS.has(op.op) || typeof op.tab !== "string") return false;
  out.add(op.tab);
  return true;
}

const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

export function applyOp<D, O>(apply: ApplyJson, doc: D, op: O): { doc: D; inverse: O } {
  const tabs = (doc as { tabs?: unknown } | null)?.tabs;
  const ids = new Set<string>();
  const slim = !!tabs && typeof tabs === "object" && reach(op as AnyOp, ids);
  const all = tabs as Record<string, unknown>;
  let shown: unknown = doc;
  if (slim) {
    const some: Record<string, unknown> = {};
    for (const id of ids) if (own(all, id)) some[id] = all[id];
    shown = { ...doc, tabs: some };
  }
  const r = JSON.parse(apply(JSON.stringify(shown), JSON.stringify(op))) as { doc: D; inverse: O; error?: string };
  if (r.error) throw new Error(r.error);
  if (!slim) return r;
  const got = (r.doc as { tabs: Record<string, unknown> }).tabs;
  let next: Record<string, unknown> = { ...all };
  let added = false;
  for (const id of ids) {
    if (own(got, id)) {
      added ||= !own(next, id);
      next[id] = got[id];
    } else delete next[id];
  }
  // The kernel keeps tabs sorted by id (a BTreeMap), and so does every document it writes: a new tab goes in its place.
  if (added) next = Object.fromEntries(Object.entries(next).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return { doc: { ...r.doc, tabs: next }, inverse: r.inverse };
}
