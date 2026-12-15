/**
 * How the BOM reads and writes its numbers: money in the BOM's currency,
 * masses with their unit, and what people type into a number cell.
 */
import { formatMass, uiLocale } from "../../ui/format";

/** Currencies a BOM can be priced in (ISO 4217). The first is the default. */
export const CURRENCIES = ["USD", "EUR", "GBP", "JPY", "CNY", "INR", "CAD", "AUD", "CHF", "SEK"] as const;
export const DEFAULT_CURRENCY = CURRENCIES[0];

const moneyFormats = new Map<string, Intl.NumberFormat>();

/** "$1,234.50", "1.234,50 €", "¥1,235": a cost as money, in the reader's locale. Empty for no cost. */
export function formatMoney(value: number | null | undefined, currency: string = DEFAULT_CURRENCY, locale = uiLocale()): string {
  if (value == null || !Number.isFinite(value) || value === 0) return "";
  const id = `${locale}|${currency}`;
  let f = moneyFormats.get(id);
  if (!f) {
    try {
      // The toolbar names the currency, so the cells use its narrow symbol ("$", not "US$").
      f = new Intl.NumberFormat(locale, { style: "currency", currency, currencyDisplay: "narrowSymbol" });
    } catch {
      f = new Intl.NumberFormat(locale, { style: "currency", currency: DEFAULT_CURRENCY, currencyDisplay: "narrowSymbol" });
    }
    moneyFormats.set(id, f);
  }
  return f.format(value);
}

/** The symbol a currency is written with here ("$", "€"), for the cost editor's prefix. */
export function currencySymbol(currency: string = DEFAULT_CURRENCY, locale = uiLocale()): string {
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency, currencyDisplay: "narrowSymbol" }).formatToParts(0).find((p) => p.type === "currency")?.value ?? currency;
  } catch {
    return currency;
  }
}

/** A mass held in kilograms, as people read it: "56.7 g", "1.250 kg". Empty for none. */
export function massText(kg: number | null | undefined): string {
  return kg == null || !Number.isFinite(kg) || kg === 0 ? "" : formatMass(kg * 1000);
}

/**
 * A number as typed into a cell: currency signs, spaces and digit grouping are
 * ignored, and either "." or "," may be the decimal mark ("1,234.50",
 * "1.234,50", "3,5", "$12"). Null for an empty cell, NaN for text that is
 * not a number.
 */
export function parseNumber(text: string): number | null {
  let s = text.replace(/[\s  ']/g, "").replace(/[^\d.,+\-eE]/g, "");
  if (!text.trim()) return null;
  if (!s || !/\d/.test(s)) return Number.NaN;
  const dot = s.lastIndexOf("."), comma = s.lastIndexOf(",");
  if (dot >= 0 && comma >= 0) {
    // Both marks: the later one is the decimal mark, the other groups digits.
    s = dot > comma ? s.replace(/,/g, "") : s.replace(/\./g, "").replace(",", ".");
  } else if (comma >= 0) {
    // "1,234" and "12,345,678" group thousands; "3,5" and "0,25" are decimals.
    s = /^[+-]?\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, "") : s.replace(",", ".");
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : Number.NaN;
}

const MASS_UNITS: Record<string, number> = { mg: 1e-6, g: 1e-3, kg: 1, t: 1000, oz: 0.028349523125, lb: 0.45359237, lbs: 0.45359237 };

/**
 * A mass as typed, in kilograms: "56.7 g", "1.2 kg", "3 lb". A bare number is
 * in grams, the unit the column shows for most parts. Null for an empty cell,
 * NaN for anything else.
 */
export function parseMass(text: string): number | null {
  const t = text.trim().toLowerCase();
  if (!t) return null;
  const m = t.match(/^(.*?)\s*(mg|kg|g|t|oz|lbs?)$/);
  const n = parseNumber(m ? m[1] : t);
  if (n == null) return Number.NaN;
  return n * (m ? MASS_UNITS[m[2]] : MASS_UNITS.g);
}
