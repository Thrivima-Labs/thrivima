import { uiLocale, uiNonEnglish } from "./locale";
import { plural } from "./numbers";

/** Milliseconds since the Unix epoch (what gc-server sends), an ISO 8601 string, or a Date. */
export type TimeInput = number | string | Date;

export interface TimeFormatOptions {
  /** Defaults to `uiLocale()`. */
  locale?: string;
  /** An IANA zone such as "Europe/Berlin"; defaults to the browser's. */
  timeZone?: string;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * "just now", "2 min ago", "3 hours ago", "Yesterday", "Nov 3", "Nov 3, 2025",
 * and the same for future times ("in 5 min", "Tomorrow"), e.g. link expiry.
 *
 * Pair it with `absoluteTime` in a tooltip (plan section 2.6). The text goes
 * stale, so lists that stay open should re-render about once a minute.
 * Returns "" for an invalid time.
 */
export function relativeTime(ts: TimeInput, now: TimeInput = Date.now(), opts: TimeFormatOptions = {}): string {
  const t = toMillis(ts);
  const n = toMillis(now);
  if (!Number.isFinite(t) || !Number.isFinite(n)) return "";
  const past = t <= n;
  const abs = Math.abs(n - t);
  if (uiNonEnglish()) return relativeIntl(t, n, past, abs, opts);
  // Under a minute also absorbs small clock differences between server and browser.
  if (abs < MINUTE) return "just now";
  if (abs < HOUR) {
    const m = Math.floor(abs / MINUTE);
    return past ? `${m} min ago` : `in ${m} min`;
  }
  const locale = opts.locale ?? uiLocale();
  const days = dayNumber(n, opts.timeZone) - dayNumber(t, opts.timeZone);
  if (days === 0) {
    const h = plural(Math.floor(abs / HOUR), "hour", "hours", { locale });
    return past ? `${h} ago` : `in ${h}`;
  }
  if (days === 1) return "Yesterday";
  if (days === -1) return "Tomorrow";
  const sameYear = calendar(t, opts.timeZone).year === calendar(n, opts.timeZone).year;
  return formatter(locale, opts.timeZone, sameYear ? "day" : "date").format(t);
}

/**
 * relativeTime in the interface's language when it isn't English: the same
 * steps, with the words from Intl ("昨日", "3 часа назад") instead of English.
 */
function relativeIntl(t: number, n: number, past: boolean, abs: number, opts: TimeFormatOptions): string {
  const locale = opts.locale ?? uiLocale();
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const sign = past ? -1 : 1;
  if (abs < MINUTE) return rtf.format(0, "second");
  if (abs < HOUR) return rtf.format(sign * Math.floor(abs / MINUTE), "minute");
  const days = dayNumber(n, opts.timeZone) - dayNumber(t, opts.timeZone);
  if (days === 0) return rtf.format(sign * Math.floor(abs / HOUR), "hour");
  if (days === 1 || days === -1) return rtf.format(-days, "day");
  const sameYear = calendar(t, opts.timeZone).year === calendar(n, opts.timeZone).year;
  return formatter(locale, opts.timeZone, sameYear ? "day" : "date").format(t);
}

/** "Nov 3, 2026, 2:05 PM" (en-US) or "3 Nov 2026, 14:05" (en-GB): for tooltips and audit logs. */
export function absoluteTime(ts: TimeInput, opts: TimeFormatOptions = {}): string {
  const t = toMillis(ts);
  if (!Number.isFinite(t)) return "";
  return formatter(opts.locale ?? uiLocale(), opts.timeZone, "full").format(t);
}

function toMillis(t: TimeInput): number {
  if (t instanceof Date) return t.getTime();
  return typeof t === "number" ? t : Date.parse(t);
}

type Style = "day" | "date" | "full" | "parts";
const STYLES: Record<Style, Intl.DateTimeFormatOptions> = {
  day: { month: "short", day: "numeric" },
  date: { month: "short", day: "numeric", year: "numeric" },
  full: { dateStyle: "medium", timeStyle: "short" },
  // Machine-readable calendar fields: fixed locale, Gregorian, Latin digits.
  parts: { year: "numeric", month: "numeric", day: "numeric", calendar: "gregory", numberingSystem: "latn" },
};
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(locale: string, timeZone: string | undefined, style: Style): Intl.DateTimeFormat {
  const key = `${locale}|${timeZone ?? ""}|${style}`;
  let f = formatters.get(key);
  if (!f) formatters.set(key, (f = new Intl.DateTimeFormat(locale, { ...STYLES[style], timeZone })));
  return f;
}

function calendar(ms: number, timeZone: string | undefined): { year: number; month: number; day: number } {
  const out = { year: 0, month: 0, day: 0 };
  for (const p of formatter("en-US", timeZone, "parts").formatToParts(ms)) {
    if (p.type === "year" || p.type === "month" || p.type === "day") out[p.type] = Number(p.value);
  }
  return out;
}

/** Days since the epoch of the calendar date in `timeZone`, so DST days of 23 or 25 hours still count once. */
function dayNumber(ms: number, timeZone: string | undefined): number {
  const c = calendar(ms, timeZone);
  return Math.round(Date.UTC(c.year, c.month - 1, c.day) / DAY);
}
