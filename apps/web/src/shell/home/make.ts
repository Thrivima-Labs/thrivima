/**
 * The phone dashboard's "What do you want to make?" card (docs/design/mobile-chat.md §4.8):
 * a new document named after the request, which its Component's chat then sends.
 */

/** Short chip labels: three that fit one row of a 360 px screen. Each fills the box with a whole request. */
export const MAKE_EXAMPLES: readonly { label: string; prompt: string }[] = [
  { label: "Base plate", prompt: "A 60 × 40 × 10 mm plate with four 5 mm corner holes" },
  { label: "Phone stand", prompt: "A phone stand tilted 15°" },
  { label: "Cable clip", prompt: "A round cable clip for a 6 mm cable" },
];

const MAX = 40;

/**
 * The document's name from a request: the request without "make me a",
 * capitalised, and cut at a word to 40 characters so the header and the cards
 * show it whole. Skipping the name editor (no keyboard over the model) must not
 * fill the list with "Untitled document". No sentence cut: "dia.", "approx."
 * and "e.g." are common in requests and would end the name mid-phrase.
 */
export function nameFromPrompt(prompt: string): string {
  const s = prompt
    .replace(/\s+/g, " ")
    // List bullets and an ellipsis are not part of a name; a sign or point before a digit ("-5", "–5", ".5") and a
    // dot that starts a word (".NET") are.
    .replace(/^(?:[\s…•]|[*](?!\S*[*])|[\-–—](?![\d.])|\.{2,}|[.](?![\d\p{L}]))+/u, "")
    .trim()
    .replace(/^(please\s+)?((can|could) you\s+)?(make|create|design|build|model|draw)\s+(me\s+)?/i, "")
    .replace(/^(an?|the)(\s+|$)/i, "")
    .replace(/[\s.!?]+$/, "");
  if (!s) return "Untitled document";
  const name = s[0]!.toUpperCase() + s.slice(1);
  if (name.length <= MAX) return name;
  const cut = name.slice(0, MAX - 1);
  const space = cut.lastIndexOf(" ");
  // A word longer than half the room is cut mid-word rather than leaving a stub.
  const head = space >= MAX / 2 ? cut.slice(0, space) : cut;
  return `${head.replace(/[\ud800-\udbff]$/, "").replace(/(\s+(with|and|for|of|to|in|on|at|by|an?|the))+$/i, "").replace(/[\s,;:.\-–—(]+$/, "")}…`;
}

/** The document id in a route the home page opens: "d/<id>/main" (server) or "d/<id>" (this browser). */
export function docIdOf(path: string): string | null {
  return /^d\/([^/]+)/.exec(path)?.[1] ?? null;
}
