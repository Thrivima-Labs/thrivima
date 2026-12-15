/**
 * The languages the interface is offered in. English is the source: every
 * phrase is written in English first (messages/en.ts), and any phrase a
 * translation lacks falls back to it.
 */

export type Language = "en" | "hi" | "ml" | "zh-CN" | "ru" | "ja" | "es";

export interface LanguageInfo {
  code: Language;
  /** The language's name in its own script, so a reader finds it without knowing English. */
  native: string;
  /** Its English name: what the assistant is told to answer in. */
  english: string;
}

export const LANGUAGES: readonly LanguageInfo[] = [
  { code: "en", native: "English", english: "English" },
  { code: "hi", native: "हिन्दी", english: "Hindi" },
  { code: "ml", native: "മലയാളം", english: "Malayalam" },
  { code: "zh-CN", native: "简体中文", english: "Simplified Chinese" },
  { code: "ru", native: "Русский", english: "Russian" },
  { code: "ja", native: "日本語", english: "Japanese" },
  { code: "es", native: "Español", english: "Spanish" },
];

export const isLanguage = (v: unknown): v is Language => LANGUAGES.some((l) => l.code === v);

export const languageInfo = (code: Language): LanguageInfo => LANGUAGES.find((l) => l.code === code) ?? LANGUAGES[0];

/** The picker's label: the native name, with the English one beside it so either reader can find it. */
export const languageLabel = (l: LanguageInfo): string => (l.native === l.english ? l.native : `${l.native} · ${l.english}`);

/**
 * The first browser language we offer, else English. Any Chinese tag counts as
 * Simplified for now; "zh-TW" readers can still read it and switch to English.
 */
export function detectLanguage(browser: readonly string[]): Language {
  for (const tag of browser) {
    const base = tag.toLowerCase().split("-")[0];
    if (base === "zh") return "zh-CN";
    const hit = LANGUAGES.find((l) => l.code === base);
    if (hit) return hit.code;
  }
  return "en";
}
