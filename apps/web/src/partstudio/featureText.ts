/**
 * The feature catalogue as the user reads it. gc-core sends it in English
 * (names, fields, help, choices); these show each piece in the interface
 * language through i18n's phrasebook, keyed by the English text, so the
 * catalogue itself (and gc_wasm, at its size budget) stays as it is.
 *
 * Only for display. Anything that names a feature for the document or a
 * model (default feature names, the assistant's tools) keeps the English.
 */
import { catalogPhrase as phrase } from "../i18n";
import type { FeatureDef, ParamSpec } from "./catalog";

export const featureLabel = (def: Pick<FeatureDef, "label">): string => phrase(def.label);
export const featureSummary = (def: Pick<FeatureDef, "summary">): string => phrase(def.summary);
export const categoryLabel = (category: string): string => phrase(category);
export const paramLabel = (spec: Pick<ParamSpec, "label" | "key">): string => phrase(spec.label, spec.key);
export const paramHelp = (spec: Pick<ParamSpec, "help">): string | undefined => phrase(spec.help);
/**
 * A choice's label ("Through all"); the value it stands for ("through_all")
 * never changes. `field` is the parameter's key, for words that mean
 * something else elsewhere (a fit's "Close" and "Normal").
 */
export const choiceLabel = (english: string, field?: string): string => phrase(english, field);

/**
 * Every piece of English text the catalogue shows, once each: what a
 * language's phrasebook must cover (i18n/phrases.test.ts) and what a
 * translator is handed.
 */
export function catalogStrings(defs: readonly FeatureDef[]): string[] {
  const out = new Set<string>();
  for (const d of defs) {
    out.add(d.label);
    out.add(d.category);
    if (d.summary) out.add(d.summary);
    for (const p of d.params) {
      out.add(p.label);
      if (p.help) out.add(p.help);
      if (p.kind.type === "choice") for (const [, l] of p.kind.options) out.add(l);
    }
  }
  return [...out].filter((s) => s.trim()).sort();
}
