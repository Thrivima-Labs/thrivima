/**
 * @-mentions in the Assistant's message box: type @ and pick a part, a
 * feature, a plane or what is selected (an instance or a mate in an
 * assembly). The message keeps the words ("fillet @Part 2"); the model also
 * gets a <references> block that maps each @name to its exact ref, so it acts
 * on that item and nothing else.
 *
 * Accepting an item also selects it in the app through the surface's own
 * selection path (AgentSurface.selectMention), so the user sees what the
 * @name points at. A name whose item was deleted since is kept and marked
 * stale, for the user and for the model, never silently dropped.
 *
 * Pure: the panel (AgentPanel.tsx) owns the list and the keys.
 */
import type { IconComponent } from "../../ui";
import type { FeatureClass } from "../../ui/icons/featureClass";

export interface Mention {
  /** The exact ref the tools take: "body:b1", "feature:f3", "face:…", "instance:i2", "mate:m1", "plane:top". */
  ref: string;
  /** What the message shows after the @: the item's name, made unique in the list. */
  label: string;
  /** "Part", "Fillet", "Face", "Instance", "Mate"… */
  kind: string;
  /** The list's section: "Selected", "Parts", "Features", "Faces", "Planes", "Variables", "Studios", "Instances", "Mates". */
  group: string;
  icon?: IconComponent;
  /** A feature's or mate's class: its glyph wears the class colour, as in the tree (featureClass.ts). */
  fc?: FeatureClass;
  /** What the model reads beside the ref, in a few words: "Ø6 · through · 4 instances", "= 40 mm", "3 features". */
  detail?: string;
}

/** A mention as it travels with a message (ChatEntry.mentions). */
export interface SentMention {
  label: string;
  ref: string;
  kind: string;
  detail?: string;
  /** The item was gone when the message was sent: the model is told so instead of guessing. */
  stale?: boolean;
}

/**
 * Whether `caret` sits in Markdown code: a ``` fence opened above it and not
 * closed, or an odd number of backticks before it on its line. An @ there is
 * code (a decorator, an address), not a reference.
 */
export function inCode(text: string, caret: number): boolean {
  const before = text.slice(0, caret);
  const fences = before.match(/^ {0,3}(`{3,}|~{3,})/gm)?.length ?? 0;
  if (fences % 2 === 1) return true;
  const line = before.slice(before.lastIndexOf("\n") + 1);
  if (/^ {0,3}(`{3,}|~{3,})/.test(line)) return true;
  return (line.match(/`/g)?.length ?? 0) % 2 === 1;
}

/** The @word being typed before the caret: where its @ is and what follows it, or null. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  if (inCode(text, caret)) return null;
  const before = text.slice(0, caret);
  // An @ at the start or after a space or bracket, then anything but a line break (names have spaces), at most 40 characters.
  const m = /(^|[\s(\[{,;])@([^\n@]{0,40})$/.exec(before);
  if (!m) return null;
  return { start: before.length - m[2].length - 1, query: m[2] };
}

/**
 * How well `query` (lower case) names `m`; lower is better, -1 is no match.
 * 0 the name starts with it, 1 a word of the name does, 2 the name contains
 * it, 3 the kind or group does ("hole", "variables"), then 4 + the spread of
 * a fuzzy match: the query's characters in order ("hl3" finds "Hole 3"),
 * tighter first.
 */
export function mentionScore(m: Pick<Mention, "label" | "kind" | "group">, query: string): number {
  const q = query;
  const l = m.label.toLowerCase();
  if (l.startsWith(q)) return 0;
  if (l.split(/[\s_·()-]+/).some((w) => w.startsWith(q))) return 1;
  if (l.includes(q)) return 2;
  if (m.kind.toLowerCase().includes(q) || m.group.toLowerCase().includes(q)) return 3;
  const compact = q.replace(/\s+/g, "");
  if (compact.length < 2) return -1;
  let at = -1;
  let first = -1;
  for (const ch of compact) {
    at = l.indexOf(ch, at + 1);
    if (at < 0) return -1;
    if (first < 0) first = at;
  }
  // Characters spread over more of the name match less well; never beyond 0.99 so tiers stay apart.
  return 4 + Math.min(0.99, (at - first + 1 - compact.length) / Math.max(1, l.length));
}

/**
 * The items matching the query, grouped: groups in the order of their best
 * match, best first inside each, list order breaking ties. An empty query
 * lists the selection and the first few items of each group.
 */
export function filterMentions(all: readonly Mention[], query: string, limit = 12): Mention[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    const seen = new Map<string, number>();
    return all.filter((m) => {
      const n = seen.get(m.group) ?? 0;
      seen.set(m.group, n + 1);
      return m.group === "Selected" || n < 3;
    }).slice(0, limit);
  }
  const hits = all
    .map((m, i) => ({ m, i, s: mentionScore(m, q) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => a.s - b.s || a.i - b.i)
    .slice(0, limit);
  const rank = new Map<string, number>();
  for (const h of hits) if (!rank.has(h.m.group)) rank.set(h.m.group, rank.size);
  return hits.sort((a, b) => rank.get(a.m.group)! - rank.get(b.m.group)! || a.s - b.s || a.i - b.i).map((x) => x.m);
}

/** The open @ list: where its @ is, the caret, what it offers and which row is active. */
export interface AtMenu {
  start: number;
  caret: number;
  items: Mention[];
  active: number;
}

/**
 * A key pressed in the message box while the @ list is open: ↑/↓ move
 * (wrapping), Enter or Tab accept the active row, Escape closes. Ctrl/Cmd+Enter
 * is left alone: it sends. `handled` false: the key does what it always does.
 */
export function atMenuKey(menu: AtMenu, e: { key: string; ctrlKey?: boolean; metaKey?: boolean }): { handled: boolean; menu: AtMenu | null; accept?: Mention } {
  const n = menu.items.length;
  if (e.key === "Escape") return { handled: true, menu: null };
  if (!n) return { handled: false, menu };
  if (e.key === "ArrowDown" || e.key === "ArrowUp") return { handled: true, menu: { ...menu, active: (menu.active + (e.key === "ArrowDown" ? 1 : n - 1)) % n } };
  if ((e.key === "Enter" && !e.metaKey && !e.ctrlKey) || e.key === "Tab") return { handled: true, menu: null, accept: menu.items[Math.min(menu.active, n - 1)] };
  return { handled: false, menu };
}

/** Labels made unique: a second "Part 1" (a feature named like a part) reads "Part 1 (feature)". */
export function uniqueLabels(all: readonly Mention[]): Mention[] {
  // The selection repeats items listed below it: one entry per ref, the first.
  const firstOf = new Set<string>();
  const list = all.filter((m) => (firstOf.has(m.ref) ? false : (firstOf.add(m.ref), true)));
  const count = new Map<string, number>();
  for (const m of list) count.set(m.label, (count.get(m.label) ?? 0) + 1);
  const taken = new Set<string>();
  const byRef = new Map<string, Mention>();
  const out: Mention[] = [];
  for (const m of list) {
    let label = m.label;
    if ((count.get(label) ?? 0) > 1) label = `${m.label} (${m.kind.toLowerCase()})`;
    for (let n = 2; taken.has(label); n++) label = `${m.label} (${m.kind.toLowerCase()} ${n})`;
    taken.add(label);
    const u = { ...m, label };
    byRef.set(m.ref, u);
    out.push(u);
  }
  return out;
}

/** The text with the @query at `start..caret` replaced by "@label ", and where the caret goes. */
export function insertMention(text: string, start: number, caret: number, label: string): { text: string; caret: number } {
  const after = text.slice(caret).replace(/^[^\s]*/, "");
  const token = `@${label}`;
  const glue = after.startsWith(" ") ? "" : " ";
  const next = `${text.slice(0, start)}${token}${glue}${after}`;
  return { text: next, caret: start + token.length + 1 };
}

/** The mentions still in the text, in the order they appear, each once. Longer labels win ("@Part 10" over "@Part 1"). */
export function mentionsIn(text: string, known: readonly Mention[]): Mention[] {
  const byLength = [...known].sort((a, b) => b.label.length - a.label.length);
  const hits: { at: number; m: Mention }[] = [];
  const used: [number, number][] = [];
  for (const m of byLength) {
    const token = `@${m.label}`;
    for (let i = text.indexOf(token); i >= 0; i = text.indexOf(token, i + 1)) {
      const end = i + token.length;
      // Whole names only: "@Part 1" is not in "@Part 12".
      if (end < text.length && /[\w]/.test(text[end]) && /[\w]$/.test(token)) continue;
      if (used.some(([a, b]) => i < b && end > a)) continue;
      used.push([i, end]);
      hits.push({ at: i, m });
    }
  }
  const seen = new Set<string>();
  return hits.sort((a, b) => a.at - b.at).map((h) => h.m).filter((m) => (seen.has(m.ref) ? false : (seen.add(m.ref), true)));
}

/**
 * Backspace right after an @name takes the whole name out, as deleting a chip
 * would: "fillet @Part 2|" becomes "fillet |". Null when the caret does not
 * end a known mention, so Backspace deletes one character as usual.
 */
export function deleteMentionBefore(text: string, caret: number, known: readonly Mention[]): { text: string; caret: number } | null {
  const before = text.slice(0, caret);
  const hit = [...known].sort((a, b) => b.label.length - a.label.length).find((m) => before.endsWith(`@${m.label}`));
  if (!hit) return null;
  const start = caret - hit.label.length - 1;
  return { text: text.slice(0, start) + text.slice(caret), caret: start };
}

/** The text with one mention's tokens taken out. */
export function withoutMention(text: string, m: Mention): string {
  return text.split(`@${m.label}`).join("").replace(/ {2,}/g, " ").replace(/^ +| +$/gm, "");
}

/**
 * One line per @name for the model: the canonical ref, then what it is in a
 * few words, "- @Hole 1 = feature:f3 (Hole, Ø6 · through, 4 instances)". A
 * stale one says it is gone rather than vanishing from the block.
 */
export function referenceLine(m: SentMention): string {
  const what = [m.kind, m.detail].filter(Boolean).join(", ");
  const gone = m.stale ? " [STALE: no longer in the model when this was sent; do not act on it, say so and ask]" : "";
  return `- @${m.label} = ${m.ref} (${what})${gone}`;
}

/** What the model reads after the message: each @name and the exact ref to use for it. */
export function referencesBlock(list: readonly SentMention[]): string {
  if (!list.length) return "";
  return `<references>\nThe user pointed at these items with @. Use exactly these refs for them, and act only on what they name.\n${list.map(referenceLine).join("\n")}\n</references>`;
}

/**
 * The mentions as they go with a message: each @name still in the text, its
 * detail, and `stale` when `exists` no longer finds its ref (deleted since it
 * was picked).
 */
export function sentMentions(text: string, picked: readonly Mention[], exists: (ref: string) => boolean): SentMention[] {
  return mentionsIn(text, picked).map((m) => ({
    label: m.label,
    ref: m.ref,
    kind: m.kind,
    ...(m.detail ? { detail: m.detail } : {}),
    ...(exists(m.ref) ? {} : { stale: true }),
  }));
}

/** A ref's kind in words, from its prefix. */
export function refKind(ref: string): string {
  const k = ref.split(":")[0];
  return ({ body: "Part", feature: "Feature", face: "Face", edge: "Edge", vertex: "Vertex", plane: "Plane", axis: "Axis", instance: "Instance", mate: "Mate", region: "Region", spoint: "Sketch point", sline: "Sketch line", variable: "Variable", tab: "Tab" } as Record<string, string>)[k] ?? "Item";
}
