/**
 * The phone dashboard's "What do you want to make?" card (docs/design/mobile-chat.md §4.8):
 * a new document named after the request, which its Component's chat then sends.
 */
import { phrase } from "../../i18n";

/** Where the home's box keeps its words for this tab (SimpleHome.tsx), and Stop puts them back (phone/makingStop.ts). */
export const HOME_DRAFT = "graphicad.home.draft";

/** Short chip labels: three that fit one row of a 360 px screen. Each fills the box with a whole request. */
export const MAKE_EXAMPLES: readonly { label: string; prompt: string }[] = [
  { label: "Base plate", prompt: "A 60 × 40 × 10 mm plate with four 5 mm corner holes" },
  { label: "Phone stand", prompt: "A phone stand tilted 15°" },
  { label: "Cable clip", prompt: "A round cable clip for a 6 mm cable" },
];

export type SimpleExampleId = "phone" | "pen" | "tag" | "hook";

export const pictureOf = (id: SimpleExampleId): string => `${import.meta.env.BASE_URL ?? "/"}examples/${id}.webp`;

/**
 * The simple view's examples: things people have at home, each finished already. A tap opens it as a design of the
 * person's own (examples/), free and at once; `ready` is what its card then says.
 *
 * Their pictures (public/examples/<id>.webp) are renders of these very designs from the app's own Picture
 * (`renderImage({ transparent: true, scale: 4 })` on the design screen at 390 × 844), cut to the design on a 15:8 canvas,
 * 750 × 400 (the tag 600 × 320: it is shown smaller): they sit on a dark or a light card, and one stands in for the design until it is drawn
 * (examples/ExamplePicture.tsx has its place). If a design changes, make its picture again.
 */
export const SIMPLE_EXAMPLES: readonly { id: SimpleExampleId; label: string; ready: string }[] = [
  { id: "phone", label: "Phone stand", ready: "Here's a phone stand. 7.5 cm wide and 9 cm tall. Want to change something?" },
  { id: "pen", label: "Pen holder", ready: "Here's a pen holder. 8 cm wide and 10 cm tall. Want to change something?" },
  { id: "tag", label: "Key ring tag", ready: "Here's a key ring tag. It's 6 cm long. Want your own name on it?" },
  { id: "hook", label: "Coat hook", ready: "Here's a coat hook. 4.6 cm wide and 7.6 cm tall. Want to change something?" },
];

/** What an opened example is called: a new one, and the one to look for before making a second. */
export const exampleName = (id: SimpleExampleId): string => phrase(SIMPLE_EXAMPLES.find((x) => x.id === id)!.label);

const MAX = 40;

/**
 * The document's name from a request: the request without "make me a",
 * capitalised, and cut at a word to 40 characters so the header and the cards
 * show it whole. Skipping the name editor (no keyboard over the model) must not
 * fill the list with "Untitled document". No sentence cut: "dia.", "approx."
 * and "e.g." are common in requests and would end the name mid-phrase.
 */
export function nameFromPrompt(prompt: string, { short = false }: { short?: boolean } = {}): string {
  const s = prompt
    .replace(/\s+/g, " ")
    // List bullets and an ellipsis are not part of a name; a sign or point before a digit ("-5", "–5", ".5") and a
    // dot that starts a word (".NET") are.
    .replace(/^(?:[\s…•]|[*](?!\S*[*])|[\-–—](?![\d.])|\.{2,}|[.](?![\d\p{L}]))+/u, "")
    .trim()
    .replace(short ? ASKING : /^$/, "")
    .replace(/^(please\s+)?((can|could) you\s+)?(make|create|design|build|model|draw)\s+(me\s+)?/i, "")
    .replace(/^(an?|the)(\s+|$)/i, "")
    .replace(/[\s.!?]+$/, "");
  if (short) return shortName(thingIn(s));
  if (!s) return "Untitled document";
  const name = s[0]!.toUpperCase() + s.slice(1);
  if (name.length <= MAX) return name;
  const cut = name.slice(0, MAX - 1);
  const space = cut.lastIndexOf(" ");
  // A word longer than half the room is cut mid-word rather than leaving a stub.
  const head = space >= MAX / 2 ? cut.slice(0, space) : cut;
  return `${head.replace(/[\ud800-\udbff]$/, "").replace(/(\s+(with|and|for|of|to|in|on|at|by|an?|the))+$/i, "").replace(/[\s,;:.\-–—(]+$/, "")}…`;
}

/** What a phone's header and the tiles at home have room for; a narrow phone ends the longest with "…". */
const SHORT_MAX = 30;

/** How people start when they ask out loud: "Hi! I want a …". Only the simple view expects it. */
const ASKING = /^((hi|hello|hey)\b[\s,.!]*)?(please\s+)?((i|we)\s+(want|need|would like)|(i|we)['’]d like|(i['’]?m|i am|we['’]?re|we are) looking for|(can|could|would|will) you(?=\s+(please\s+)?(make|create|design|build|model|draw)\s)|can (i|we) (have|get)|give me|let['’]?s)(\s+(you\s+)?to(\s+(have|get))?)?\s+(?=\S)/i;

const NUM = String.raw`\d+(?:[.,]\d+)?`;
const UNIT = String.raw`(?:mm|cm|dm|m|inch(?:es)?|in|ft|foot|feet|(?:milli|centi)?met(?:er|re)s?)(?![\p{L}\d])|["″'′]`;
/** Where a name stops: a comma, "with" or "that", a bracket, or a size ("8 cm", "60 × 40"). */
const NAME_ENDS = new RegExp(
  String.raw`\s*[,;:،、，。](?!\d)|\s+(?:with|that|which|who|where|when|while|if|so|but|because)(?=\s)|\s*[(\[]|\s+${NUM}\s*(?:${UNIT}|[x×*]\s*${NUM})`,
  "iu",
);
/** The end of a sentence, which an abbreviation ("dia. 5") is not. */
const SENTENCE_ENDS = /[.!?](?=\s+\p{Lu})/u;
/** A size the request starts with ("10 cm box"): part of the name, as there is nothing before it. */
const STARTS_WITH_SIZE = new RegExp(String.raw`^(?:${NUM}\s*(?:${UNIT}|[x×*])?\s*)+`, "iu");
/** Words that lead on to something: none ends a name. */
const LEADS_ON = /(\s+(with|and|or|for|of|to|in|on|at|by|from|like|an?|the|my|your|his|her|our|their|about|around|approx\.?|is|are))+$/i;
/** Left out when the name is too long with it, and right without it: "Box for grandmother's glasses". */
const WHOSE = /\s(?:my|our|your)(?=\s)/gi;
/** A part that says more about the thing: "for my grandmother", "on the desk". Cut in the middle it says nothing. */
const MORE = /\s+(for|of|to|in|on|at|by|from|like|under|over|and|or)\s/gi;

/** A word that stands for the thing and doesn't say what it is, up to what does: "something that holds my phone". */
const STANDS_FOR = /^(?:(?:something|anything|things?|objects?|items?|stuff)(?:\s+(?!for\b|like\b|that\b|which\b|to\b|i\b)\p{L}+)?\s+(?:(?:that|which|to)\s+|(?=i\s+can\s))|(?:parts?|pieces?|tool|device|gadget|one)\s+(?:that|which)\s+)(?:(?:i\s+)?(?:can|could|will|would|should)\s+)?(?=\S)/iu;
/** "holds my phone", "hang my keys on", "put my pens in": what it is for has a name of its own. */
const FOR_HOLDING = /^(?:holds?|(hangs?)|(?:keeps?|puts?|stores?)(?=.*\s(?:in|on|together|tidy|safe)(?:$|[\s,.])))\s+(?:(?:up|all|my|our|your|his|her|their|the|a|an|some)\s+)*(?!(?:it|them|this|that|things?|stuff|everything|something)(?:$|[\s,.]))(.+)$/iu;
/** Where the thing it holds ends. */
const HELD_ENDS = /\s+(?:in|on|at|for|from|to|by|of|and|or|up|down|open|closed|shut|still|steady|straight|upright|together|tidy|safe|under|over|near|next|behind)(?=$|\s)/i;
/** "keys" is "key" in "Key holder"; "glasses" stays. */
const ofOne = (w: string) => (/(?:glasses|scissors|pliers|clothes|lens)$/i.test(w) ? w : w.replace(/([^aeiou])ies$/i, "$1y").replace(/(ch|sh|x|ss)es$/i, "$1").replace(/([^sui'’])s$/i, "$1"));

/** The request from the first words that name the thing: "something that holds my phone while I cook" is a phone holder. */
function thingIn(s: string): string {
  if (/^(?:something|anything|things?|stuff)$/i.test(s)) return "";
  const lead = STANDS_FOR.exec(s)?.[0];
  if (!lead) return s;
  const does = s.slice(lead.length);
  // "Something that is round" says how it is: "Something round".
  const how = /^(?:is|are)\s+(?=\S)/i.exec(does)?.[0];
  if (how) return `something ${does.slice(how.length)}`;
  const looks = /^looks?\s+like\s+(?:(?:an?|the)\s+)?(?=\S)/i.exec(does)?.[0];
  if (looks) return does.slice(looks.length);
  const [, hangs, all = ""] = FOR_HOLDING.exec(does) ?? [];
  const held = all.slice(0, Math.min(...[NAME_ENDS, SENTENCE_ENDS, HELD_ENDS].map((r) => r.exec(all)?.index ?? all.length))).trim();
  const name = `${ofOne(held)} ${hangs ? "hanger" : "holder"}`;
  return held && held.split(" ").length <= 3 && name.length <= SHORT_MAX ? name : does;
}

/**
 * The simple view's name for a design: what it is, not its sizes, at most 30 characters and never cut in the middle of
 * a word. "A box for my earphones, 8 cm wide" is "Box for my earphones".
 */
function shortName(s: string): string {
  const from = STARTS_WITH_SIZE.exec(s)?.[0].length ?? 0;
  const rest = s.slice(from);
  const end = Math.min(...[NAME_ENDS, SENTENCE_ENDS].map((r) => r.exec(rest)?.index || rest.length));
  let name = s.slice(0, from + end).trim();
  const fewer = name.replace(WHOSE, "");
  if (name.length > SHORT_MAX && fewer.length <= SHORT_MAX) name = fewer;
  if (name.length > SHORT_MAX) {
    const cut = name.slice(0, SHORT_MAX + 1).lastIndexOf(" ");
    const whole = [...name.matchAll(MORE)].map((m) => m.index).filter((i) => i >= 3 && i <= SHORT_MAX);
    const said = whole.at(-1);
    name = said ? name.slice(0, said) : cut >= SHORT_MAX / 2 ? name.slice(0, cut) : name.slice(0, SHORT_MAX).replace(/[\ud800-\udbff]$/, "");
  }
  name = name.replace(LEADS_ON, "").replace(/[\s,;:.!?\-–—(]+$/, "");
  return name ? name[0]!.toUpperCase() + name.slice(1) : phrase("My design");
}

/**
 * The name of a copy: "Flat plate 2", then "Flat plate 3", instead of "Flat plate copy copy". A number at the end is a
 * copy's only where the design it counts from is there too: a copy of "Size 8" is "Size 8 2", not "Size 9".
 */
export function copyName(name: string, names: readonly string[]): string {
  const taken = new Set(names.map((n) => n.trim().toLowerCase()));
  const plain = name.trim().replace(/(\s+copy)+$/i, "") || name.trim();
  const counted = /^(.*\S)\s+[1-9]\d?$/.exec(plain)?.[1];
  const base = counted && taken.has(counted.toLowerCase()) ? counted : plain;
  let n = 2;
  while (taken.has(`${base} ${n}`.toLowerCase())) n++;
  return `${base} ${n}`;
}

/** The document id in a route the home page opens: "d/<id>/main" (server) or "d/<id>" (this browser). */
export function docIdOf(path: string): string | null {
  return /^d\/([^/]+)/.exec(path)?.[1] ?? null;
}
