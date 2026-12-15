import { uiLocale } from "./locale";

// The strings passed to plural() are English, so the category must come from
// English rules whatever the user's locale: French rules would make 0 "one".
// Both round the same way, so 1.004 prints "1 edge", not "1 edges".
const DIGITS = { maximumFractionDigits: 2 };
const english = new Intl.PluralRules("en", DIGITS);
const counters = new Map<string, Intl.NumberFormat>();

/**
 * "1 edge", "3 edges", "1,204 faces": the count plus the right form of the noun.
 *
 * `one` and `other` are the singular and plural phrases, which may carry more
 * words: `plural(n, "open review", "open reviews")`.
 */
export function plural(n: number, one: string, other: string, opts: { locale?: string } = {}): string {
  const locale = opts.locale ?? uiLocale();
  let f = counters.get(locale);
  if (!f) counters.set(locale, (f = new Intl.NumberFormat(locale, DIGITS)));
  return `${f.format(n)} ${english.select(n) === "one" ? one : other}`;
}

export type LengthUnit = "mm" | "in";

const DEFAULT_DIGITS: Record<LengthUnit, number> = { mm: 2, in: 3 };
const MM_PER_INCH = 25.4;

/**
 * A length for readouts and tables: "12.50 mm", "0.492 in", "-3.00 mm".
 *
 * The decimals are fixed (2 for mm and 3 for inches by default), so values line
 * up when right-aligned with tabular numerals (the `.num` class). The output is
 * also a valid expression for gc-core, so people can copy a readout into a
 * field: "." decimals whatever the locale, no digit grouping, an ASCII minus
 * and a plain space before the unit (gc-core's lexer reads a no-break space as
 * part of the unit name). Keep it from wrapping with CSS `white-space: nowrap`.
 */
export function formatLength(mm: number, units: LengthUnit = "mm", digits?: number): string {
  if (!Number.isFinite(mm)) return "—";
  const d = digits === undefined || !Number.isFinite(digits) ? DEFAULT_DIGITS[units] : Math.min(10, Math.max(0, Math.round(digits)));
  return `${toFixedHalfUp(units === "in" ? mm / MM_PER_INCH : mm, d)} ${units}`;
}

/**
 * A mass for readouts: grams below a kilogram, kilograms above.
 * 56.7 g for a 21 cm³ aluminium block; 1.250 kg once the part is large.
 */
export function formatMass(grams: number): string {
  if (!Number.isFinite(grams)) return "—";
  const abs = Math.abs(grams);
  if (abs >= 1000) return `${toFixedHalfUp(grams / 1000, 3)} kg`;
  if (abs > 0 && abs < 1) return `${toFixedHalfUp(grams, 2)} g`;
  return `${toFixedHalfUp(grams, 1)} g`;
}

/**
 * A volume for readouts, never a non-zero one as 0 (fifteen Ø0.3 grille holes read
 * "0.00 cm³"): from 1 cm³ in cm³ to 4 places, so a 0.5 mm³ change in a 3.8 cm³ part
 * moves the number; below that in mm³ to 3 significant figures, and under 0.001 mm³
 * in µm³. Inches: in³ to 4 places from 1 in³, else 3 significant figures. Mirrors
 * gc-features booleans.rs `fmt_volume`, so the app and the kernel's messages agree.
 */
export function formatVolume(mm3: number, units: LengthUnit = "mm"): string {
  if (!Number.isFinite(mm3)) return "—";
  const sig = (x: number) => toFixedHalfUp(x, Math.min(12, Math.max(0, 2 - Math.floor(Math.log10(Math.abs(x))))));
  if (mm3 === 0) return units === "in" ? "0 in³" : "0 mm³";
  if (units === "in") {
    const v = mm3 / (MM_PER_INCH * MM_PER_INCH * MM_PER_INCH);
    return `${Math.abs(v) >= 1 ? toFixedHalfUp(v, 4) : sig(v)} in³`;
  }
  const a = Math.abs(mm3);
  if (a >= 1000) return `${toFixedHalfUp(mm3 / 1000, 4)} cm³`;
  if (a >= 1e-3) return `${a >= 100 ? toFixedHalfUp(mm3, 1) : sig(mm3)} mm³`;
  return `${sig(mm3 * 1e9)} µm³`;
}

/**
 * Rounds half away from zero on the decimal digits people see. `toFixed` and
 * Intl round the binary value instead, so 1.005 (stored as 1.00499…) would
 * print "1.00" where a person expects "1.01".
 */
function toFixedHalfUp(v: number, digits: number): string {
  // Beyond 1e15 the scaled integer no longer prints as plain digits.
  if (Math.abs(v) >= 1e15) return v.toFixed(digits);
  const [mantissa, exp = "0"] = String(Math.abs(v)).split("e");
  const scaled = Math.round(Number(`${mantissa}e${Number(exp) + digits}`));
  if (scaled === 0) return (0).toFixed(digits); // never "-0.00"
  const s = Number(`${scaled}e-${digits}`).toFixed(digits);
  return v < 0 ? `-${s}` : s;
}
