/**
 * Which variables a document's expressions name, for the relationship graph:
 * what each Component owns, which document variables it reads, what its
 * configurations override and which document variables it shadows, and the
 * single uses of one variable (a feature, another variable, a configuration).
 *
 * Mirrors apps/web/src/partstudio/variables.ts (`identifiersIn`) so the graph
 * counts a use exactly where the Variables panels do: a unit word after a
 * number ("10 mm") and the digits of "1e5" are not names.
 */
import type { Document, Feature, ParamValue, PartStudio, Tab } from "../types";

const UNIT_WORDS = new Set(["mm", "cm", "m", "um", "in", "inch", "ft", "deg", "rad", "turn"]);
const IDENT = /[A-Za-z_][A-Za-z0-9_]*/g;

/** The identifiers an expression mentions, in order, without numbers' unit words. */
export function exprIdentifiers(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(IDENT)) {
    const before = text.slice(0, m.index).trimEnd();
    if (UNIT_WORDS.has(m[0]) && /[\d.)]$/.test(before)) continue;
    if (m.index && /[\d.]/.test(text[m.index - 1])) continue;
    out.push(m[0]);
  }
  return out;
}

/** Expression strings inside a parameter: expressions, and sketch dimensions in a sketch's geometry. */
export function paramExpressions(v: ParamValue | undefined): string[] {
  if (!v) return [];
  if (v.t === "expr") return [v.v];
  if (v.t === "json") {
    const out: string[] = [];
    JSON.stringify(v.v ?? null, (k, x) => {
      if (k === "expr" && typeof x === "string") out.push(x);
      return x;
    });
    return out;
  }
  return [];
}

const ordered = (ps: PartStudio): Feature[] =>
  Object.values(ps.features).sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : a.id.localeCompare(b.id)));

/** One place a variable is named. */
export interface VarUse {
  /** "feature", "variable" (a Component's), "doc_variable", "configuration". */
  kind: "feature" | "variable" | "doc_variable" | "configuration";
  /** The tab it is in; none for a document variable. */
  tab?: string;
  /** Feature id, variable name, or "<configuration>/<variable>". */
  id: string;
  /** "Extrude 1", "variable plate_w", "plate_w in Long". */
  label: string;
}

/** Variables a Component's own text (variables, configurations, features) names, with how many times each. */
function namedIn(ps: PartStudio): Map<string, number> {
  const n = new Map<string, number>();
  const add = (text: string) => {
    for (const id of new Set(exprIdentifiers(text))) n.set(id, (n.get(id) ?? 0) + 1);
  };
  for (const e of Object.values(ps.variables)) add(e);
  for (const over of Object.values(ps.configurations ?? {})) for (const e of Object.values(over)) add(e);
  for (const f of ordered(ps)) {
    if (f.suppressed) continue;
    for (const v of Object.values(f.params)) for (const e of paramExpressions(v)) add(e);
  }
  return n;
}

/** What one Component does with variables, as the graph shows it on its node. */
export interface NodeVariables {
  /** Its own variables: name → expression. */
  owns: Record<string, string>;
  /** Document variables it reads (not shadowed), with how many features, variables and overrides name each. */
  reads: { name: string; uses: number }[];
  /** Variables its configurations change. */
  overrides: { configuration: string; name: string; expr: string }[];
  /** Its own variables that have the name of a document variable: its value wins silently in this Component. */
  shadows: string[];
}

export function componentVariables(doc: Document, ps: PartStudio): NodeVariables {
  const docVars = doc.variables ?? {};
  const named = namedIn(ps);
  // A document variable used only through another document variable still reaches here: follow them.
  const reached = new Map<string, number>();
  const visit = (name: string, uses: number, seen: Set<string>) => {
    if (seen.has(name) || !(name in docVars) || name in ps.variables) return;
    seen.add(name);
    reached.set(name, (reached.get(name) ?? 0) + uses);
    for (const id of new Set(exprIdentifiers(docVars[name]))) visit(id, 0, seen);
  };
  for (const [name, uses] of named) visit(name, uses, new Set());
  return {
    owns: { ...ps.variables },
    reads: [...reached].map(([name, uses]) => ({ name, uses })).sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name)),
    overrides: Object.entries(ps.configurations ?? {}).flatMap(([configuration, over]) => Object.entries(over).filter(([n]) => !!n && !n.startsWith("@")).map(([name, expr]) => ({ configuration, name, expr }))),
    shadows: Object.keys(ps.variables).filter((n) => n in docVars).sort(),
  };
}

/**
 * Every place variable `name` is named. A document variable (`tab` omitted) is
 * used by other document variables and by every Component that does not
 * shadow it; a Component's variable only inside its Component.
 */
export function variableUses(doc: Document, name: string, tab?: string): VarUse[] {
  const out: VarUse[] = [];
  const has = (text: string) => exprIdentifiers(text).includes(name);
  if (!tab) for (const [other, expr] of Object.entries(doc.variables ?? {})) if (other !== name && has(expr)) out.push({ kind: "doc_variable", id: other, label: `variable ${other}` });
  const studios = Object.values(doc.tabs)
    .filter((t): t is Tab & { kind: { type: "part_studio" } & PartStudio } => t.kind.type === "part_studio")
    .filter((t) => (tab ? t.id === tab : !(name in t.kind.variables)))
    .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
  for (const t of studios) {
    const ps = t.kind;
    for (const [v, expr] of Object.entries(ps.variables)) if (v !== name && has(expr)) out.push({ kind: "variable", tab: t.id, id: v, label: `variable ${v}` });
    for (const [c, over] of Object.entries(ps.configurations ?? {})) for (const [v, expr] of Object.entries(over)) if (v && has(expr)) out.push({ kind: "configuration", tab: t.id, id: `${c}/${v}`, label: `${v} in ${c}` });
    for (const f of ordered(ps)) if (Object.values(f.params).some((p) => paramExpressions(p).some(has))) out.push({ kind: "feature", tab: t.id, id: f.id, label: f.name });
  }
  return out;
}

/**
 * Tabs whose result a change to `name` reaches directly (before following
 * links): the Components that name it, through any chain of document
 * variables that name it.
 */
export function variableTabs(doc: Document, name: string, tab?: string): string[] {
  if (tab) return variableUses(doc, name, tab).length || name in ((doc.tabs[tab]?.kind as PartStudio | undefined)?.variables ?? {}) ? [tab] : [];
  const docVars = doc.variables ?? {};
  // Document variables that depend on `name`, transitively: a Component reading any of them rebuilds too.
  const names = new Set([name]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [v, expr] of Object.entries(docVars)) if (!names.has(v) && exprIdentifiers(expr).some((id) => names.has(id))) names.add(v), (grew = true);
  }
  const out: string[] = [];
  for (const t of Object.values(doc.tabs)) {
    if (t.kind.type !== "part_studio") continue;
    const ps = t.kind;
    if ([...names].some((n) => !(n in ps.variables) && namedIn(ps).has(n))) out.push(t.id);
  }
  return out;
}
