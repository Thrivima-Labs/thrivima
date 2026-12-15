/**
 * Ranking for the command palette (plan 4.8 M2 task 5): the label counts
 * most, a label that starts with what was typed beats one that only contains
 * it, so "fil" finds Fillet before "New OpenSCAD file". Every typed word must
 * match somewhere (label, keywords, description). Pure, for vitest.
 */

export interface Searchable {
  label: string;
  keywords?: readonly string[];
  description?: string;
}

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");
const words = (s: string) => norm(s).split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean);

/** The words of a query; punctuation separates them like spaces. */
export function queryWords(q: string): string[] {
  return words(q);
}

/** How well one typed word matches a label: 0 when it does not. */
function labelScore(w: string, label: string): number {
  const l = norm(label);
  if (l === w) return 100;
  if (l.startsWith(w)) return 90;
  const ws = words(label);
  const at = ws.findIndex((x) => x.startsWith(w));
  if (at >= 0) return 76 - Math.min(at, 5);
  if (l.includes(w)) return 55;
  return subsequence(w, l);
}

/**
 * Letters of `w` in order inside one word of `s` ("flt" in "fillet"),
 * starting at that word's first letter; fewer gaps score higher. Short words
 * need a real match, and letters scattered over several words ("fil" in
 * "bill of materials") are not one.
 */
function subsequence(w: string, s: string): number {
  if (w.length < 3) return 0;
  let best = 0;
  for (const word of words(s)) {
    if (word[0] !== w[0]) continue;
    let i = 0;
    let gaps = 0;
    let last = -1;
    for (let j = 0; j < word.length && i < w.length; j++) {
      if (word[j] !== w[i]) continue;
      if (last >= 0 && j > last + 1) gaps++;
      last = j;
      i++;
    }
    if (i === w.length) best = Math.max(best, Math.max(5, 35 - gaps * 8));
  }
  return best;
}

function wordScore(w: string, s: Searchable): number {
  let best = labelScore(w, s.label);
  for (const k of s.keywords ?? []) {
    const kw = norm(k);
    if (kw === w) best = Math.max(best, 72);
    else if (kw.startsWith(w)) best = Math.max(best, 62);
    else if (words(kw).some((x) => x.startsWith(w))) best = Math.max(best, 50);
    else if (kw.includes(w)) best = Math.max(best, 40);
  }
  if (best < 30 && s.description) {
    const ds = words(s.description);
    if (ds.some((x) => x.startsWith(w))) best = Math.max(best, 28);
    else if (norm(s.description).includes(w)) best = Math.max(best, 16);
  }
  return best;
}

/**
 * 0 when `query` does not match; otherwise a score, higher is better. The
 * whole query as a label prefix adds a bonus, and a shorter label wins a tie.
 */
export function score(query: string, s: Searchable): number {
  const ws = queryWords(query);
  if (!ws.length) return 1;
  let total = 0;
  for (const w of ws) {
    const v = wordScore(w, s);
    if (!v) return 0;
    total += v;
  }
  const q = norm(query.trim());
  const bonus = norm(s.label).startsWith(q) ? 20 : 0;
  return total / ws.length + bonus - Math.min(s.label.length, 60) * 0.05;
}

/** Orders scored entries, best first; equal scores keep their input order. */
export function rank<T>(items: readonly T[], query: string, view: (t: T) => Searchable, boost: (t: T) => number = () => 0): { item: T; score: number }[] {
  return items
    .map((item, i) => ({ item, i, base: score(query, view(item)) }))
    .filter((r) => r.base > 0)
    .map((r) => ({ item: r.item, i: r.i, score: r.base + boost(r.item) }))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map(({ item, score: s }) => ({ item, score: s }));
}
