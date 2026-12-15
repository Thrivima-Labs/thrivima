/**
 * The locale for dates and counts.
 *
 * Formatted parts must be in the interface's language: "Nov 3", not
 * "3. Nov.", next to English "Yesterday". The user's region still decides day
 * order and the 12/24-hour clock, so in English a de-DE browser gets en-DE
 * ("3 Nov 2026, 14:05") and an en-IN browser keeps en-IN. When the interface
 * is in another language (i18n/), dates follow it: Japanese gets "11月3日".
 */

let cached: string | undefined;
/** The interface language when it isn't English (set by i18n/), else null. */
let uiLanguage: string | null = null;

/** Called by i18n/ when the interface language changes; null means English. */
export function setUiLanguage(lang: string | null): void {
  uiLanguage = lang;
  cached = undefined;
}

/** The interface language when it isn't English, for formatters that write words ("yesterday"). */
export function uiNonEnglish(): string | null {
  return uiLanguage;
}

export function uiLocale(languages?: readonly string[]): string {
  if (!languages && cached) return cached;
  const langs = languages ?? browserLanguages();
  if (uiLanguage) {
    const picked = supported(localeFor(uiLanguage, langs));
    if (!languages) cached = picked;
    return picked;
  }
  const english = langs.find((l) => /^en(-|$)/i.test(l));
  let picked = "en-US";
  if (english && regionOf(english, false)) picked = english;
  else {
    // A bare "en" (or no English at all) takes the region of the first language: ["de-DE", "en"] -> en-DE.
    const region = langs.map((l) => regionOf(l, true)).find(Boolean);
    if (region) picked = `en-${region}`;
  }
  picked = supported(picked);
  if (!languages) cached = picked;
  return picked;
}

/** "ja" with a ["ja-JP"] browser is ja-JP; with no matching tag the language's likely region. */
function localeFor(lang: string, browser: readonly string[]): string {
  if (lang.includes("-")) return lang;
  const own = browser.find((l) => l.toLowerCase().split("-")[0] === lang && regionOf(l, false));
  if (own) return own;
  const region = regionOf(lang, true);
  return region ? `${lang}-${region}` : lang;
}

function browserLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  return navigator.languages?.length ? navigator.languages : navigator.language ? [navigator.language] : [];
}

function regionOf(tag: string, likely: boolean): string | undefined {
  try {
    const l = new Intl.Locale(tag);
    // maximize() supplies the likely region of a bare language ("de" -> DE).
    return (likely ? l.maximize() : l).region;
  } catch {
    return undefined;
  }
}

function supported(tag: string): string {
  try {
    const [canonical] = Intl.getCanonicalLocales(tag);
    if (canonical && Intl.DateTimeFormat.supportedLocalesOf([canonical]).length) return canonical;
  } catch {
    /* malformed tag from the browser: fall through */
  }
  return "en-US";
}
