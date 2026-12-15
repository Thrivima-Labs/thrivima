/**
 * Number-field arithmetic for NumberInput (plan section 2.5): parsing typed
 * text with an optional unit, arrow-key stepping (1, Shift 10, Alt 0.1) and
 * formatting without floating-point noise, so 0.2 stepped by 0.1 reads 0.3.
 */

export interface StepModifiers {
  shiftKey?: boolean;
  altKey?: boolean;
}

export interface StepOptions {
  /** Base step for the arrow keys (default 1). Shift multiplies it by 10, Alt by 0.1. */
  step?: number;
  min?: number;
  max?: number;
  /** Whole numbers only: Alt then steps by a tenth of the base step, but never less than 1. */
  integer?: boolean;
  /** Most decimals a stepped value keeps (default 6). */
  precision?: number;
}

const NUMBER = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i;
// A Unicode minus or a dash pasted from a document means minus.
const DASHES = /[−‒–—]/g;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Splits "10 mm" into ["10", " mm"] when `unit` is "mm"; otherwise returns the trimmed text and "". */
function splitUnit(text: string, unit?: string): [body: string, suffix: string] {
  const t = text.trim();
  const u = unit?.trim();
  if (!u) return [t, ""];
  const m = new RegExp(`\\s*${escapeRe(u)}$`, "i").exec(t);
  return m && m.index > 0 ? [t.slice(0, m.index), m[0]] : [t, ""];
}

/** The number in `text`, allowing the field's own unit after it; null for anything else (an expression, a different unit, empty). */
export function parseNumber(text: string, unit?: string): number | null {
  const [body] = splitUnit(text.replace(DASHES, "-"), unit);
  if (!NUMBER.test(body)) return null;
  const n = Number(body);
  return Number.isFinite(n) ? n : null;
}

/** Arrow-key multiplier: 1, Shift 10, Alt 0.1 (both together: 1). */
export function stepFactor(m: StepModifiers): number {
  return (m.shiftKey ? 10 : 1) * (m.altKey ? 0.1 : 1);
}

/** Decimal places in the shortest form of `n` (1.25 has 2, 1e-7 has 7). */
export function decimals(n: number): number {
  if (!Number.isFinite(n) || Number.isInteger(n)) return 0;
  const m = /(?:\.(\d+))?(?:e([-+]\d+))?$/i.exec(String(n));
  const frac = m?.[1]?.length ?? 0;
  const exp = m?.[2] ? Number(m[2]) : 0;
  return Math.max(0, frac - exp);
}

/** `n` with at most `precision` decimals, no trailing zeros and never "-0". */
export function formatNumber(n: number, precision = 6): string {
  if (!Number.isFinite(n)) return "";
  const v = Number(n.toFixed(Math.min(Math.max(precision, 0), 20)));
  return String(v === 0 ? 0 : v);
}

/** One arrow-key step from `value`, rounded to the decimals in play and clamped to [min, max]. */
export function stepValue(value: number, direction: 1 | -1, mods: StepModifiers = {}, o: StepOptions = {}): number {
  const base = Math.abs(o.step ?? 1) || 1;
  let delta = Number((base * stepFactor(mods)).toPrecision(12));
  if (o.integer) delta = Math.max(1, Math.round(delta));
  const places = Math.min(o.precision ?? 6, Math.max(decimals(value), decimals(delta)));
  let next = Number((value + direction * delta).toFixed(places));
  if (o.integer) next = Math.round(next);
  if (o.min != null && next < o.min) next = o.min;
  if (o.max != null && next > o.max) next = o.max;
  return next === 0 ? 0 : next;
}

/**
 * The field text after one arrow-key step, keeping the unit the user typed
 * ("10 mm" becomes "11 mm"). Empty text steps from 0. Returns null when the
 * text is not a plain number, such as an expression, which arrows leave alone.
 */
export function stepText(text: string, direction: 1 | -1, mods: StepModifiers = {}, o: StepOptions & { unit?: string } = {}): string | null {
  const [body, suffix] = splitUnit(text.replace(DASHES, "-"), o.unit);
  let current: number;
  if (body === "") current = 0;
  else if (NUMBER.test(body)) current = Number(body);
  else return null;
  if (!Number.isFinite(current)) return null;
  return formatNumber(stepValue(current, direction, mods, o), o.precision) + suffix;
}

/** True when the text ends in a unit or symbol of its own ("1 in", "45°"), so the field's unit suffix would repeat or contradict it. */
export function hasOwnUnit(text: string): boolean {
  return /[a-zµ°"'′″%]\s*$/i.test(text.trim());
}

/** Angle marks that sit against the number ("45°"); other units follow a space ("10 mm"). */
const TIGHT_UNIT = /^[°′″'"]$/;

/** True for units written against the number, without a space ("45°"). */
export function isTightUnit(unit?: string): boolean {
  return !!unit && TIGHT_UNIT.test(unit.trim());
}

/** `body` followed by the unit as the field shows it: "10 mm", "45°"; `body` alone without a unit. */
export function withUnit(body: string, unit?: string): string {
  const u = unit?.trim();
  return u ? `${body}${isTightUnit(u) ? "" : " "}${u}` : body;
}

/**
 * A plain number in the form a field shows committed values, unit included:
 * "010" and "10mm" become "10 mm", "1." becomes "1 mm". Every typed decimal is
 * kept. Anything else (an expression, another unit, empty) comes back as is.
 */
export function tidyNumberText(text: string, unit?: string, precision = 6): string {
  const n = parseNumber(text, unit);
  return n === null ? text : withUnit(formatNumber(n, Math.max(precision, decimals(n))), unit);
}
