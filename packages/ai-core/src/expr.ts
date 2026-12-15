/**
 * Expressions as models write them. gc-core evaluates "10 mm", "width * 2",
 * "30 deg"; models also write "#width" (a leading #), bare numbers, and
 * values with a unit glued on ("10mm"). This module turns all of those into
 * the form the document stores and checks the result with the host's
 * evaluator, so a bad expression is reported before it reaches the kernel.
 */
import type { EvalResult } from "./types";
import { mmPer, type LengthUnit } from "./units";

export type Dimension = "length" | "angle" | "scalar";

const UNIT_OF: Record<Dimension, string> = { length: "mm", angle: "deg", scalar: "" };

/** "#width * 2" → "width * 2": GraphiCAD variables have no sigil. */
export function normalizeExpr(text: string): string {
  return text.trim().replace(/#([A-Za-z_][A-Za-z0-9_]*)/g, "$1");
}

/**
 * A number or expression string as stored text: 10 → "10 mm" for a length
 * (or "10 in" in an inch document: a bare number means the document unit).
 */
export function exprText(value: number | string, dim: Dimension, lengthUnit: LengthUnit = "mm"): string {
  const unit = dim === "length" ? lengthUnit : UNIT_OF[dim];
  if (typeof value === "number") {
    const n = Number.isInteger(value) ? String(value) : String(Math.round(value * 1e9) / 1e9);
    return unit ? `${n} ${unit}` : n;
  }
  const text = normalizeExpr(value);
  // A bare number for a length or angle is read in the default unit, as a number argument would be.
  if (unit && /^-?\d+(?:\.\d+)?$/.test(text)) return `${text} ${unit}`;
  return text;
}

export type Evaluator = (expr: string, variables: Record<string, string>) => EvalResult;

const DIM_WORDS: Record<Dimension, string> = {
  length: 'a length such as 10, "10 mm" or "width / 2"',
  angle: 'an angle such as 30 or "30 deg"',
  scalar: 'a plain number such as 3 or "count + 1"',
};

export const dimensionWords = (dim: Dimension) => DIM_WORDS[dim];

/**
 * Check an expression against the document's variables. Returns null when it
 * is fine, else a sentence the model can act on. A bare number for a length
 * evaluates as a scalar in gc-core, which the kernel reads as millimetres, so
 * scalars pass where lengths and angles are expected.
 */
export function checkExpr(expr: string, dim: Dimension, variables: Record<string, string>, evaluate?: Evaluator): string | null {
  const text = normalizeExpr(expr);
  if (!text) return `expected ${DIM_WORDS[dim]}; got an empty string`;
  if (text === "auto") return null;
  if (!evaluate) return null;
  const r = evaluate(text, variables);
  if (r.error) {
    const unknown = /unknown variable `([^`]+)`/.exec(r.error)?.[1];
    if (unknown) {
      const known = Object.keys(variables);
      return `${JSON.stringify(expr)} uses the variable "${unknown}", which does not exist${known.length ? ` (variables: ${known.join(", ")})` : " (the document has no variables; create one with set_variable)"}`;
    }
    return `${JSON.stringify(expr)} is not a valid expression (${r.error}); expected ${DIM_WORDS[dim]}`;
  }
  if (r.dim && r.dim !== dim && r.dim !== "scalar") {
    return `${JSON.stringify(expr)} is ${r.dim === "angle" ? "an angle" : r.dim === "length" ? "a length" : `a ${r.dim}`}; expected ${DIM_WORDS[dim]}`;
  }
  if (dim === "scalar" && r.dim && r.dim !== "scalar") return `${JSON.stringify(expr)} has units; expected ${DIM_WORDS[dim]}`;
  return null;
}

/**
 * The value of an expression in mm, degrees or a plain number; null when it
 * does not evaluate. A bare length is in `lengthUnit`.
 */
export function evalNumber(expr: number | string, dim: Dimension, variables: Record<string, string>, evaluate?: Evaluator, lengthUnit: LengthUnit = "mm"): number | null {
  const k = dim === "length" ? mmPer(lengthUnit) : 1;
  if (typeof expr === "number") return Number.isFinite(expr) ? expr * k : null;
  if (!evaluate) {
    const m = /^\s*(-?\d+(?:\.\d+)?)\s*(mm|deg|°)?\s*$/.exec(expr);
    return m ? Number(m[1]) * (m[2] === "mm" ? 1 : k) : null;
  }
  const r = evaluate(exprText(expr, dim, lengthUnit), variables);
  return r.error || r.value == null || !Number.isFinite(r.value) ? null : r.value;
}

/**
 * "l_upper - 1" → "l_upper - 1 mm": bare numbers given the document unit, as the app's typed values read them
 * (apps/web partstudio/sketch/typedExpr.ts `withBareUnits`, R5-C1 F3). Numbers that already carry a unit, or that are
 * a function's argument or part of a name, are left alone.
 */
export function withBareUnits(text: string, unit: string): string {
  return text.replace(/(^|[^A-Za-z0-9_.])(\d+(?:\.\d*)?|\.\d+)(?![\d.]*\s*(?:[A-Za-z_°]|\())/g, (_m, pre: string, num: string) => `${pre}${num} ${unit}`);
}

/**
 * A length expression that mixes lengths with bare numbers ("l_upper - 1") read the way the app reads it: the bare
 * numbers in the document unit. Returns the text to store, or null when the original is fine or the retry fails too.
 */
export function lengthWithBareUnits(expr: string, variables: Record<string, string>, evaluate: Evaluator | undefined, lengthUnit: LengthUnit = "mm"): string | null {
  if (!evaluate) return null;
  const text = normalizeExpr(expr);
  const r = evaluate(text, variables);
  if (!r.error && r.value != null && (r.dim === "length" || r.dim === "scalar")) return null;
  if (r.error && /unknown variable/.test(r.error)) return null;
  const retry = withBareUnits(text, lengthUnit);
  if (retry === text) return null;
  const r2 = evaluate(retry, variables);
  return !r2.error && r2.value != null && r2.dim === "length" ? retry : null;
}

/** True when a string mentions a variable, so a dimension should keep its expression. */
export function mentionsVariable(expr: string, variables: Record<string, string>): boolean {
  const text = normalizeExpr(expr);
  return Object.keys(variables).some((name) => new RegExp(`(^|[^A-Za-z0-9_])${name}([^A-Za-z0-9_]|$)`).test(text));
}

/** Variable names gc-core accepts: a letter or underscore, then letters, digits, underscores. */
export const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
