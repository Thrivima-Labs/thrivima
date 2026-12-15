/**
 * Expressions in the drawing readout (arm report F3): which keys start typing
 * a value, and how a typed expression such as `#body_w / 2` stays on the
 * dimension it made, so the shape keeps following the variable. Pure, shared
 * by the basic tools (SketchSession) and S3b's click tools (useSketchTools).
 *
 * Modelled on Fusion 360: once a shape is under way, everything
 * typed goes to its value box (letters included, for variable names), and
 * the tool shortcuts wait until the shape is done or Esc backs out.
 */
import { dimensionValue, isDimension, type SConstraint, type Sketch } from "./sketchModel";

/**
 * Does `e` start typing a value? Digits, a decimal point, a minus, `#` (a
 * variable) and `(` always do. Letters do only while a shape is under way
 * (`midShape`): before the first click they are still tool shortcuts.
 */
export function startsTyping(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">, midShape: boolean): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return false;
  if (/^[0-9.#(@]$/.test(e.key)) return true;
  if (e.key === "-" && !e.shiftKey) return true;
  return midShape && /^[A-Za-z_]$/.test(e.key);
}

/** The functions and constants a typed value can use (gc-core expr.rs), lower case as it reads them. */
const NAMES = ["sin", "cos", "tan", "asin", "acos", "atan", "atan2", "sqrt", "abs", "floor", "ceil", "round", "min", "max", "pow", "ln", "log", "exp", "pi"];
const FUNCTIONS = new Set(NAMES.filter((n) => n !== "pi"));
/** Keys that can follow a constant in an expression: `pi*20`, `pi/4`, `(pi)`. */
const AFTER_CONSTANT = /^[*/+\-)^, ]$/;

/** Time between keys of a name typed as one word; slower, the letters are separate shortcuts. */
export const NAME_GAP_MS = 600;

/**
 * Does letter `key` begin a function or constant name? Before a shape's first
 * click letters are tool shortcuts, so such a letter still runs as one; the
 * keys after it (nameRun) say whether it was the start of a name instead.
 */
export const beginsName = (key: string): boolean => /^[a-z]$/.test(key) && NAMES.some((n) => n.startsWith(key));

/**
 * `run` (the letters typed so far, the first of which ran as a shortcut)
 * followed by `key`: "hold" keeps a second letter back while it may still be
 * a name (`sq`, `pi`), "type" means the run was a name (three letters of one,
 * a function followed by `(`, `pi` followed by an operator) and goes to the
 * value box, "none" lets the keys be shortcuts. Two letters never decide it,
 * so a quick pair of tool keys (F then L) only waits a moment.
 */
export function nameRun(run: string, key: string): "hold" | "type" | "none" {
  if (run.length === 1) return /^[a-z]$/.test(key) && NAMES.some((n) => n.length > 1 && n.startsWith(run + key)) ? "hold" : "none";
  if (run.length !== 2) return "none";
  if (/^[a-z]$/.test(key)) return NAMES.some((n) => n.length > 2 && n.startsWith(run + key)) ? "type" : "none";
  if (key === "(" && FUNCTIONS.has(run)) return "type";
  if (run === "pi" && AFTER_CONSTANT.test(key)) return "type";
  return "none";
}

const close = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** An angle as the solver keeps it, in (-180, 180]. */
const wrap = (deg: number) => {
  const d = ((deg % 360) + 360) % 360;
  return d > 180 ? d - 360 : d;
};

/**
 * `after` with each typed expression put on the dimension its value made.
 * The dimensions a shape adds are the constraints after `before`'s; each
 * typed key claims the first new dimension whose value is the typed value
 * (for an angle, the same angle), in the order the keys were typed.
 */
export function withTypedExprs(before: Sketch, after: Sketch, values: Readonly<Record<string, number | undefined>>, exprs: Readonly<Record<string, string | undefined>>): Sketch {
  const keys = Object.keys(exprs).filter((k) => exprs[k] && values[k] != null);
  if (!keys.length) return after;
  const first = before.constraints.length;
  const taken = new Set<number>();
  const constraints = [...after.constraints];
  for (const k of keys) {
    const v = values[k]!;
    const i = constraints.findIndex((c, idx) => {
      if (idx < first || taken.has(idx) || !isDimension(c)) return false;
      const d = dimensionValue(c);
      if (d == null) return false;
      return c.type === "angle" ? close(wrap(d), wrap(v)) || close(wrap(d), wrap(-v)) : close(Math.abs(d), Math.abs(v));
    });
    if (i < 0) continue;
    taken.add(i);
    const withExpr: SConstraint & { expr?: string } = { ...constraints[i]! };
    withExpr.expr = exprs[k];
    constraints[i] = withExpr;
  }
  return taken.size ? { ...after, constraints } : after;
}

/**
 * `text` with a unit on every bare number: "20 mm + 3" → "20 mm + 3 mm".
 * gc-core refuses to add a length to a plain number, but in a length box a
 * bare number means the document's unit, so a refused expression is tried
 * once more this way. Numbers inside names (`m3_len`) and numbers that
 * already carry a unit are left alone.
 */
export function withBareUnits(text: string, unit: string): string {
  return text.replace(/(^|[^A-Za-z0-9_.])(\d+(?:\.\d*)?|\.\d+)(?![\d.]*\s*(?:[A-Za-z_°]|\())/g, (_m, pre: string, num: string) => `${pre}${num} ${unit}`);
}
