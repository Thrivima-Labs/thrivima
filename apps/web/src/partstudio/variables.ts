/**
 * Variables in expressions (plan §4.6 item 14, PS-15): which names an
 * expression uses, the word being typed (for completion), what a new name
 * may be, and which features use a variable.
 */
import type { Feature, ParamValue } from "../doc/types";

/** Unit words the expression language reads after a number ("10 mm", "30 deg"): never variables. */
const UNIT_WORDS = new Set(["mm", "cm", "m", "um", "in", "inch", "ft", "deg", "rad", "turn"]);
/** Functions and constants of the expression language. */
const BUILTINS = new Set(["pi", "sqrt", "sin", "cos", "tan", "asin", "acos", "atan", "atan2", "abs", "min", "max", "floor", "ceil", "round", "exp", "ln", "log", "pow", "e"]);

const IDENT = /[A-Za-z_][A-Za-z0-9_]*/g;

/** The identifiers an expression mentions, in order, without numbers' unit words. */
export function identifiersIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(IDENT)) {
    const before = text.slice(0, m.index).trimEnd();
    // "10 mm", "2.5in": a unit after a number, not a name.
    if (UNIT_WORDS.has(m[0]) && /[\d.)]$/.test(before)) continue;
    // Part of a number such as "1e5".
    if (m.index && /[\d.]/.test(text[m.index - 1])) continue;
    out.push(m[0]);
  }
  return out;
}

/** The variables of `names` that `text` uses, each once. */
export function variablesIn(text: string, names: Iterable<string>): string[] {
  const set = new Set(names);
  return [...new Set(identifiersIn(text).filter((w) => set.has(w)))];
}

/** The identifier the caret is in or right after: what completion replaces. */
export function wordAt(text: string, caret: number): { start: number; end: number; prefix: string } | null {
  let start = caret;
  while (start > 0 && /[A-Za-z0-9_]/.test(text[start - 1])) start--;
  let end = caret;
  while (end < text.length && /[A-Za-z0-9_]/.test(text[end])) end++;
  const prefix = text.slice(start, caret);
  // A word starts with a letter or "_"; "12" is a number being typed, and "10 m" a unit.
  if (!prefix || !/^[A-Za-z_]/.test(prefix)) return null;
  if (UNIT_WORDS.has(text.slice(start, end)) && /[\d.)]\s*$/.test(text.slice(0, start))) return null;
  return { start, end, prefix };
}

/** Names that complete `prefix`: those starting with it first, then those containing it; never the word itself alone. */
export function completions(names: Iterable<string>, prefix: string, limit = 8): string[] {
  const p = prefix.toLowerCase();
  const all = [...names].sort((a, b) => a.localeCompare(b));
  const starts = all.filter((n) => n.toLowerCase().startsWith(p));
  const within = all.filter((n) => !n.toLowerCase().startsWith(p) && n.toLowerCase().includes(p));
  const out = [...starts, ...within].slice(0, limit);
  return out.length === 1 && out[0] === prefix ? [] : out;
}

/** `text` with the word at `caret` replaced by `name`, and where the caret goes. */
export function complete(text: string, caret: number, name: string): { text: string; caret: number } {
  const w = wordAt(text, caret) ?? { start: caret, end: caret, prefix: "" };
  return { text: text.slice(0, w.start) + name + text.slice(w.end), caret: w.start + name.length };
}

/** Why `name` can't be a new variable, or null when it can. */
export function nameProblem(name: string, existing: Iterable<string>): string | null {
  if (!name) return "Name it first.";
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return "Start with a letter; use letters, digits and _.";
  if (UNIT_WORDS.has(name) || BUILTINS.has(name)) return `“${name}” is a unit or function name.`;
  if ([...existing].includes(name)) return "A variable has this name.";
  return null;
}

/** Expression strings inside a parameter: expressions, and sketch dimensions in a sketch's geometry. */
function expressionsOf(v: ParamValue | undefined): string[] {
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

/** The features whose values use variable `name`. */
export function usersOf(features: readonly Feature[], name: string): Feature[] {
  return features.filter((f) => Object.values(f.params).some((v) => expressionsOf(v).some((e) => identifiersIn(e).includes(name))));
}

/** The variables of `names` that feature `f` uses in its values, each once, in the order they appear. */
export function variablesUsedBy(f: Feature, names: Iterable<string>): string[] {
  const set = new Set(names);
  const out = new Set<string>();
  for (const v of Object.values(f.params)) for (const e of expressionsOf(v)) for (const w of identifiersIn(e)) if (set.has(w)) out.add(w);
  return [...out];
}

/** A variable's value as the table shows it: the number and its unit apart. */
export function valueParts(value: number | null | undefined, dim: string | undefined): { number: string; unit: string } {
  if (value == null || !Number.isFinite(value)) return { number: "", unit: "" };
  const number = String(Number(value.toFixed(4)));
  return { number, unit: dim === "length" ? "mm" : dim === "angle" ? "°" : "" };
}

const BARE_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const NUMBER_WITH_UNIT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)\s*([A-Za-z]+)$/;

/**
 * When editing an existing length or angle variable, keep its unit if the user
 * types a bare number (e.g. typing "200" into `width = 170 mm` becomes "200 mm").
 * Expressions, explicit units, and dimensionless (scalar) variables are kept as typed.
 */
export function normalizeVariableExpr(
  next: string,
  prevExpr: string,
  prevDim?: string,
  defaultLengthUnit = "mm",
): string {
  const trimmed = next.trim();
  if (!trimmed || !BARE_NUMBER.test(trimmed)) return trimmed;
  const prevUnit = NUMBER_WITH_UNIT.exec(prevExpr.trim())?.[1]?.toLowerCase();
  if (prevUnit && UNIT_WORDS.has(prevUnit)) return `${trimmed} ${prevUnit}`;
  if (prevDim === "length") {
    const unit = UNIT_WORDS.has(defaultLengthUnit.toLowerCase()) ? defaultLengthUnit.toLowerCase() : "mm";
    return `${trimmed} ${unit}`;
  }
  if (prevDim === "angle") return `${trimmed} deg`;
  return trimmed;
}
