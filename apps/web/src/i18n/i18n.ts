/**
 * The interface language: which one is on, its phrases, and `t` to look
 * them up.
 *
 * The state lives outside React, like the other preferences, so menus built
 * on open, toasts and the assistant's prompt can read it too. Components
 * that show translated text call `useI18n()`, which re-renders them when the
 * language changes. English ships with the app; every other language is its
 * own chunk, fetched when chosen, so the first-load bundle does not grow.
 */
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { setUiLanguage } from "../ui/format/locale";
import { detectLanguage, isLanguage, type Language, languageInfo } from "./languages";
import { en, type MessageKey, type Messages, type PluralKey } from "./messages/en";

type Vars = Record<string, string | number>;

/**
 * Two parts per language, each its own chunk: `messages` for text the app's
 * own screens show by key (t("home.newDocument")), and `phrases` for text that
 * arrives as English data, looked up by that English: the feature catalogue
 * from gc-core (names, fields, help, choices) and command labels.
 */
type Phrases = Readonly<Record<string, string>>;
type Phrasebook = { ui: Phrases; catalog: Phrases };
const loaders: Record<Exclude<Language, "en">, () => Promise<[{ default: Messages }, { default: Phrasebook }]>> = {
  hi: () => Promise.all([import("./messages/hi"), import("./phrases/hi")]),
  ml: () => Promise.all([import("./messages/ml"), import("./phrases/ml")]),
  "zh-CN": () => Promise.all([import("./messages/zh-CN"), import("./phrases/zh-CN")]),
  ru: () => Promise.all([import("./messages/ru"), import("./phrases/ru")]),
  ja: () => Promise.all([import("./messages/ja"), import("./phrases/ja")]),
  es: () => Promise.all([import("./messages/es"), import("./phrases/es")]),
};

/**
 * Learn's lessons and guides (about 66,000 words) are a third part, fetched
 * only once Learn or a lesson is on screen (useLearnText), so working in the
 * editor never downloads them.
 */
const learnLoaders: Record<Exclude<Language, "en">, () => Promise<{ default: Phrases }>> = {
  hi: () => import("./learn/hi"),
  ml: () => import("./learn/ml"),
  "zh-CN": () => import("./learn/zh-CN"),
  ru: () => import("./learn/ru"),
  ja: () => import("./learn/ja"),
  es: () => import("./learn/es"),
};
let learn: Phrases = {};
let learnFor: Language = "en";
let learnWanted = false;

async function ensureLearn(): Promise<void> {
  const lang = language;
  if (!learnWanted || learnFor === lang) return;
  let next: Phrases = {};
  if (lang !== "en") {
    try {
      next = (await learnLoaders[lang]()).default;
    } catch {
      return;
    }
  }
  // The language changed while this loaded: that change loads its own.
  if (lang !== language) return;
  learn = next;
  learnFor = lang;
  version++;
  for (const l of listeners) l();
}

/** Same key and JSON format as the other preferences (shell/prefs.ts). */
const PREF_KEY = "graphicad.pref.language";

let language: Language = "en";
let messages: Messages = en;
let phrases: Phrasebook = { ui: {}, catalog: {} };
let version = 0;
let pending = 0;
const listeners = new Set<() => void>();

function readPref(): Language | null {
  try {
    const raw = localStorage.getItem(PREF_KEY);
    const v: unknown = raw ? JSON.parse(raw) : null;
    return isLanguage(v) ? v : null;
  } catch {
    return null;
  }
}

function writePref(lang: Language) {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(lang));
  } catch {
    // Private windows and blocked storage: the choice lasts for this visit only.
  }
}

function browserLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  return navigator.languages?.length ? navigator.languages : navigator.language ? [navigator.language] : [];
}

/** The language a visitor starts in: what they chose before, else their browser's, else English. */
export function startLanguage(): Language {
  return readPref() ?? detectLanguage(browserLanguages());
}

/**
 * Switches the interface to `lang`, fetching its phrases first so nothing
 * shows half-translated. `remember` stores the choice; the start-up call
 * passes false so a browser-detected language is not pinned.
 */
export async function setLanguage(lang: Language, { remember = true }: { remember?: boolean } = {}): Promise<void> {
  const mine = ++pending;
  let next: Messages = en;
  let nextPhrases: Phrasebook = { ui: {}, catalog: {} };
  if (lang !== "en") {
    try {
      const [m, p] = await loaders[lang]();
      next = m.default;
      nextPhrases = p.default;
    } catch {
      // Offline or a stale deploy without the chunk: stay as we are rather than show a mix.
      return;
    }
  }
  // A later choice made while this one was loading wins.
  if (mine !== pending) return;
  if (remember) writePref(lang);
  if (lang === language && next === messages) return;
  language = lang;
  messages = next;
  phrases = nextPhrases;
  version++;
  if (typeof document !== "undefined") document.documentElement.lang = lang;
  setUiLanguage(lang === "en" ? null : lang);
  for (const l of listeners) l();
  void ensureLearn();
}

/** Loads the start language before the first render, so the page never flashes English. */
export function initI18n(): Promise<void> {
  return setLanguage(startLanguage(), { remember: false });
}

export function currentLanguage(): Language {
  return language;
}

/** "Japanese": for telling the assistant which language to answer in. */
export function currentLanguageName(): string {
  return languageInfo(language).english;
}

function fill(s: string, vars?: Vars): string {
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;
}

/** The phrase for `key` in the current language, English when it has none. */
export function t(key: MessageKey, vars?: Vars): string {
  return fill(messages[key] ?? en[key], vars);
}

const pluralRules = new Map<string, Intl.PluralRules>();
const numberFormats = new Map<string, Intl.NumberFormat>();

/**
 * A counted phrase: the form the current language's plural rules pick for
 * `count` ("1 document", "3 documents"; Russian's few and many), with
 * `{count}` written in the language's digits and grouping.
 */
export function tn(key: PluralKey, count: number, vars?: Vars): string {
  let rules = pluralRules.get(language);
  if (!rules) pluralRules.set(language, (rules = new Intl.PluralRules(language)));
  let nf = numberFormats.get(language);
  if (!nf) numberFormats.set(language, (nf = new Intl.NumberFormat(language)));
  const form = rules.select(count);
  const own = messages as Record<string, string | undefined>;
  const base = en as Record<string, string | undefined>;
  // The current language's form, then its "other", then English's matching form.
  const s = own[`${key}_${form}`] ?? own[`${key}_other`] ?? base[`${key}_${form === "one" ? "one" : "other"}`] ?? key;
  return fill(s, { ...vars, count: nf.format(count) });
}

/** Whole sentences one after another; empty ones are left out. Chinese and Japanese put no space between them. */
export const sentences = (...said: readonly (string | false | null | undefined)[]): string => said.filter(Boolean).join(language === "ja" || language === "zh-CN" ? "" : " ");

/** A number inside a phrase, with the digits grouped as the language does. English groups the Indian way, as prices here do. */
export const numText = (n: number): string => n.toLocaleString(language === "en" ? "en-IN" : language);

/**
 * English text that came as data (a feature's name, a field's help, a
 * command's label) in the current language; itself when there is no
 * translation, which is always the case in English.
 */
export function phrase(english: string): string;
export function phrase(english: string | undefined): string | undefined;
export function phrase(english: string | undefined): string | undefined {
  return english === undefined ? undefined : (phrases.ui[english] ?? phrases.catalog[english] ?? (learnFor === language ? learn[english] : undefined) ?? english);
}

/** phrase() for a sentence with a name or a number in it: `phraseWith("Pay {price}", { price })`. Counted words need tn(). */
export const phraseWith = (english: string, vars: Vars): string => fill(phrase(english), vars);

/**
 * phrase() for the feature catalogue's own words (a field, a choice, a
 * feature's help): its meaning first, so the fit class "Close" is not the
 * button "Close".
 */
export function catalogPhrase(english: string, field?: string): string;
export function catalogPhrase(english: string | undefined, field?: string): string | undefined;
export function catalogPhrase(english: string | undefined, field?: string): string | undefined {
  if (english === undefined) return undefined;
  // "fit:Normal" (a hole's fit class) is not "Normal" (a face's normal): a field's own entry wins.
  const own = field ? phrases.catalog[`${field}:${english}`] : undefined;
  return own ?? phrases.catalog[english] ?? phrases.ui[english] ?? english;
}

let reverse: { version: number; map: Map<string, string[]> } | null = null;

/**
 * The English text(s) a shown label was translated from: [] in English, or
 * for text that is not a translation. Lessons find controls by their English
 * names (learn/coach.ts), and in another language the label on screen is the
 * translation.
 */
export function englishOf(shown: string): string[] {
  if (language === "en") return [];
  if (reverse?.version !== version) {
    const map = new Map<string, string[]>();
    const add = (book: Phrases) => {
      for (const [en, tr] of Object.entries(book)) {
        const key = tr.replace(/\s+/g, " ").trim();
        const list = map.get(key);
        if (list) list.push(en);
        else map.set(key, [en]);
      }
    };
    add(phrases.ui);
    add(phrases.catalog);
    if (learnFor === language) add(learn);
    add(messages as Phrases);
    reverse = { version, map };
  }
  return reverse.map.get(shown.replace(/\s+/g, " ").trim()) ?? [];
}

/** Whether `english` has a translation now: callers that keep the English for search ask this. */
export const hasPhrase = (english: string): boolean => english in phrases.ui || english in phrases.catalog;

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/**
 * For Learn's screens and the lesson panel: fetches the lesson text for the
 * current language (once) and re-renders when it arrives or the language changes.
 */
export function useLearnText(): void {
  const v = useSyncExternalStore(subscribe, getVersion, getVersion);
  useEffect(() => {
    learnWanted = true;
    void ensureLearn();
  }, [v]);
}

/** For code outside React (the command registry) that must redraw on a language change. */
export const onLanguageChange = subscribe;

const getVersion = () => version;

/** For components: re-renders on a language change and hands back the lookups. */
export function useI18n(): { t: typeof t; tn: typeof tn; phrase: typeof phrase; language: Language; setLanguage: typeof setLanguage } {
  const v = useSyncExternalStore(subscribe, getVersion, getVersion);
  // A new object per language, so a memoised child that takes it re-renders too.
  return useMemo(() => ({ t, tn, phrase, language, setLanguage }), [v]);
}
