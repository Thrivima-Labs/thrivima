/**
 * Renaming a document variable together with what uses it (R5-C2 leftover),
 * as Fusion's Parameters dialog does: every expression that reads the old
 * name is rewritten to the new one, in the same batch as the rename, so the
 * whole change is one undo step and every op has its exact inverse.
 *
 * A Component with a variable of its own named like the new name would
 * capture the rewritten references, so its uses are left alone and named in
 * `skipped`. A Component that shadows the old name never read the document's
 * variable, so nothing in it changes. Pure, so vitest covers it.
 */
import type { Document, Op, ParamValue } from "../doc/types";
import { orderedFeatures, orderedTabs } from "../doc/types";
import { identifiersIn } from "../partstudio/variables";
import { docVariables } from "./scope";

/** `text` with every use of identifier `from` (as `identifiersIn` reads them) replaced by `to`. */
export function rewriteIdentifier(text: string, from: string, to: string): string {
  if (!identifiersIn(text).includes(from)) return text;
  let out = "";
  let last = 0;
  const re = /[A-Za-z_][A-Za-z0-9_]*/g;
  for (const m of text.matchAll(re)) {
    if (m[0] !== from) continue;
    const at = m.index ?? 0;
    // The same exclusions as identifiersIn: part of a number ("1e5") is not a name.
    if (at && /[\d.]/.test(text[at - 1])) continue;
    out += text.slice(last, at) + to;
    last = at + m[0].length;
  }
  return out + text.slice(last);
}

function rewriteParam(v: ParamValue, from: string, to: string): ParamValue | null {
  if (v.t === "expr") {
    const next = rewriteIdentifier(v.v, from, to);
    return next === v.v ? null : { t: "expr", v: next };
  }
  if (v.t === "json") {
    let changed = false;
    const next = JSON.parse(JSON.stringify(v.v ?? null), (k, x) => {
      if (k === "expr" && typeof x === "string") {
        const y = rewriteIdentifier(x, from, to);
        if (y !== x) changed = true;
        return y;
      }
      return x;
    }) as unknown;
    return changed ? { t: "json", v: next } : null;
  }
  return null;
}

export interface RenamePlan {
  /** The rename and every rewrite, in one batch. */
  op: Op;
  /** How many expressions were rewritten. */
  rewritten: number;
  /** Uses left as they are, with why: "Component 2 has its own hole_pitch". */
  skipped: string[];
}

/** The batch that renames document variable `from` to `to` and, when `rewrite`, every expression that reads it. */
export function renameDocVariable(doc: Document, from: string, to: string, rewrite: boolean): RenamePlan {
  const vars = docVariables(doc);
  const ops: Op[] = [
    { op: "set_doc_variable", name: from, expr: null },
    { op: "set_doc_variable", name: to, expr: vars[from] ?? "0" },
  ];
  const skipped: string[] = [];
  let rewritten = 0;
  if (rewrite) {
    for (const [name, expr] of Object.entries(vars)) {
      if (name === from) continue;
      const next = rewriteIdentifier(expr, from, to);
      if (next !== expr) {
        ops.push({ op: "set_doc_variable", name, expr: next });
        rewritten++;
      }
    }
    for (const tab of orderedTabs(doc)) {
      if (tab.kind.type !== "part_studio") continue;
      const ps = tab.kind;
      // Its own variable of the old name hid the document's: nothing there read it.
      if (from in ps.variables) continue;
      const tabOps: Op[] = [];
      for (const [name, expr] of Object.entries(ps.variables)) {
        const next = rewriteIdentifier(expr, from, to);
        if (next !== expr) tabOps.push({ op: "set_variable", tab: tab.id, name, expr: next });
      }
      for (const [configuration, over] of Object.entries(ps.configurations ?? {})) {
        for (const [name, expr] of Object.entries(over)) {
          // The empty name is the configuration's own row, not a value.
          if (!name) continue;
          const next = rewriteIdentifier(expr, from, to);
          if (next !== expr) tabOps.push({ op: "set_config_value", tab: tab.id, configuration, name, expr: next });
        }
      }
      for (const f of orderedFeatures(ps)) {
        for (const [key, value] of Object.entries(f.params)) {
          const next = rewriteParam(value, from, to);
          if (next) tabOps.push({ op: "set_param", tab: tab.id, feature: f.id, key, value: next });
        }
      }
      if (!tabOps.length) continue;
      if (to in ps.variables) {
        skipped.push(`${tab.name} has its own ${to}`);
        continue;
      }
      ops.push(...tabOps);
      rewritten += tabOps.length;
    }
  }
  return { op: { op: "batch", ops }, rewritten, skipped };
}
