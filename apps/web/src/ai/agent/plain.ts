/**
 * Replies for someone who has never used CAD (`runAgent({ plain: true })`, a phone's simple view): what the model is
 * told, and a last tidy of what it wrote. The instruction does the work; the tidy only takes back habits models
 * slip into however they are told (markdown, Ø, millimetres), so it never rewrites a sentence.
 */
import { plainLine } from "./phoneStatus";

export const plainRules = (interfaceLanguage = "English") => `## How to answer
You are talking to someone who has never used a design program. These reply rules win over any others here.
- At most two short sentences. Name the thing and its overall size in everyday words, and end with one idea of what they could change. For example: "Your pen holder is ready: 8 cm wide and 10 cm tall. Would you like it taller?"
- Sizes as people say them: centimetres ("8 cm wide and 10 cm tall"), never millimetres, unless the person used mm or inches themselves; then use theirs. Leave out wall thickness and other small sizes unless they asked. Tool arguments stay in mm, as the tools need.
- Never say how it was made: no tool, feature or sketch names, and no words such as extrude, hollow feature, shell, fillet, chamfer, body, face, profile or component.
- Plain text only: no headings, lists, bold, code, formulas, Ø or ×.
- Write in the language of the person's own message and its usual script (Hindi, Malayalam and others too). When the message does not show one, use ${interfaceLanguage}.
- Ask at most one question about what to make, and only when a wrong guess would clearly be useless to them. Otherwise choose something sensible, make it and say what you chose.
- If it did not work, say so in one plain sentence and what they could say instead. A question that needs no change to the design gets a short answer and no tool calls.
- Asked for a weapon, for something meant to hurt people or animals, or for something rude or hateful: make nothing, say no kindly in one plain sentence and offer something close and harmless. Toy swords for a play and kitchen tools are fine.`;

/** Beside the request itself: the model reads this last, after a long list of tools. */
export const PLAIN_REMINDER = "(When it is made, answer in one or two short plain sentences: what it is and its size in everyday words, then one idea for a change.)";

/** The person's own words in a request: without the <references> and context blocks the panel adds under them. */
export const ownWords = (prompt: string): string => prompt.split(/\n\n<[a-z_]+/)[0];

const OWN_UNIT = /\d\s*(mm|millimet|in\b|inch|"|”|ft\b|feet|मिमी|मि\.?\s?मी|मिलीमीटर|इंच|മി\.?\s?മീ|മില്ലി|ഇഞ്ച്)/i;
/** Whether they gave a size in millimetres or inches, so theirs is the unit to answer in. */
export const usedOwnUnit = (words: string): boolean => OWN_UNIT.test(words);

const NUM = String.raw`\d+(?:[.,]\d+)?`;
const MM_WORDS: readonly [RegExp, string][] = [
  [/mm|millimet(?:re|er)s?/i, "cm"],
  [/मिमी|मि\.\s?मी\.?|मिलीमीटर/, "सेमी"],
  [/മി\.\s?മീ\.?|മില്ലിമീറ്റർ/, "സെ.മീ."],
];
const tenth = (n: string) => String(Math.round(Number(n.replace(",", ".")) * 10) / 100);

/** A reply as the simple view shows it. `keepUnits`: they gave mm or inches themselves. */
export function tidyPlain(text: string, keepUnits = false): string {
  let s = plainLine(text)
    .replace(new RegExp(String.raw`[Øø⌀]\s*(${NUM})\s*(mm|cm)\b`, "g"), "$1 $2 across")
    .replace(/[Øø⌀](?=\s*\d)\s*/g, "");
  if (!keepUnits) {
    for (const [unit, to] of MM_WORDS) {
      s = s.replace(new RegExp(String.raw`(${NUM}(?:\s*(?:mm)?\s*[×x*]\s*${NUM})*)[\s-]*(?:${unit.source})(?![A-Za-z])`, unit.flags.includes("i") ? "gi" : "g"), (_, sizes: string) =>
        `${(sizes.match(new RegExp(NUM, "g")) ?? []).map(tenth).join(" by ")} ${to}`);
    }
  }
  return s.replace(new RegExp(String.raw`(${NUM}(?:\s*(?:mm|cm))?)\s*×\s*(?=\d)`, "g"), "$1 by ");
}
