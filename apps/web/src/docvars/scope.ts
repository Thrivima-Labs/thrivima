/**
 * Document variables in a Component (F18): every Component reads the document's
 * variables by name, and a studio's own variable of the same name shadows
 * one. Document variables are evaluated among themselves (gc-core's
 * `eval_scoped_variables`), so `half = pitch / 2` keeps the document's
 * pitch even in a Component that has a `pitch` of its own.
 *
 * The kernel's expression call takes one flat map, so `studioScope` builds
 * the flat map that evaluates exactly like that: a document variable whose
 * expression would see a shadowed name is replaced by its value. Pure (the
 * evaluator is passed in), so vitest covers it without the WASM kernel.
 */
import type { Document } from "../doc/types";
import { orderedFeatures, orderedTabs } from "../doc/types";
import { identifiersIn, usersOf } from "../partstudio/variables";

export type Vars = Record<string, string>;
export type Evaluated = { value?: number; dim?: string; error?: string };
/** What `local.expr` does: `text` evaluated with `vars`. */
export type EvaluateWith = (text: string, vars: Vars) => Evaluated;

const EMPTY: Vars = {};

export const docVariables = (doc: Pick<Document, "variables">): Vars => doc.variables ?? EMPTY;

/** Whether `name`'s expression, followed through the document variables it uses, reaches a name outside them or one the Component shadows. */
function seesOutside(name: string, docVars: Vars, local: Vars, seen = new Set<string>()): boolean {
  if (seen.has(name)) return false;
  seen.add(name);
  for (const id of identifiersIn(docVars[name] ?? "")) {
    if (id in local) return true;
    if (id in docVars && seesOutside(id, docVars, local, seen)) return true;
  }
  return false;
}

/** A value as expression text that evaluates to exactly it (canonical units: mm and degrees). */
export function literal(value: number, dim: string | undefined): string | null {
  if (!Number.isFinite(value)) return null;
  const v = String(value);
  switch (dim) {
    case "scalar":
    case undefined:
      return v;
    case "length":
      return `${v} mm`;
    case "area":
      return `${v} mm * 1 mm`;
    case "volume":
      return `${v} mm * 1 mm * 1 mm`;
    case "angle":
      return `${v} deg`;
    default:
      return null;
  }
}

/**
 * The names a Component's expressions can use: its own variables, and the
 * document's that it does not shadow. Configurations override `local` before
 * it gets here, as in gc-features.
 */
export function studioScope(docVars: Vars, local: Vars, evaluate: EvaluateWith): Vars {
  const names = Object.keys(docVars).filter((n) => !(n in local));
  if (!names.length) return local;
  const out: Vars = { ...local };
  for (const n of names) {
    if (!seesOutside(n, docVars, local)) {
      out[n] = docVars[n];
      continue;
    }
    const r = evaluate(n, docVars);
    out[n] = (r.error == null && r.value != null && literal(r.value, r.dim)) || docVars[n];
  }
  return out;
}

/** Where a document variable is used: by Component features, by Component and document variables, and by configurations. */
export interface DocVarUse {
  /** "Extrude 1 · Component 1", "variable plate_w · Component 1", "variable half". */
  label: string;
  tabId?: string;
}

const usesName = (text: string, name: string) => identifiersIn(text).includes(name);

export function docVariableUsers(doc: Document, name: string): DocVarUse[] {
  const out: DocVarUse[] = [];
  for (const [other, expr] of Object.entries(docVariables(doc))) if (other !== name && usesName(expr, name)) out.push({ label: `variable ${other}` });
  for (const tab of orderedTabs(doc)) {
    if (tab.kind.type !== "part_studio") continue;
    const ps = tab.kind;
    // The studio's own variable of this name hides the document's everywhere in it.
    if (name in ps.variables) continue;
    for (const [v, expr] of Object.entries(ps.variables)) if (usesName(expr, name)) out.push({ label: `variable ${v} · ${tab.name}`, tabId: tab.id });
    for (const [c, over] of Object.entries(ps.configurations ?? {})) {
      for (const [v, expr] of Object.entries(over)) if (v && usesName(expr, name)) out.push({ label: `${v} in ${c} · ${tab.name}`, tabId: tab.id });
    }
    for (const f of usersOf(orderedFeatures(ps), name)) out.push({ label: `${f.name} · ${tab.name}`, tabId: tab.id });
  }
  return out;
}

/** The Components with a variable that shadows document variable `name`. */
export function shadowingStudios(doc: Document, name: string): string[] {
  return orderedTabs(doc).flatMap((t) => (t.kind.type === "part_studio" && name in t.kind.variables ? [t.name] : []));
}
