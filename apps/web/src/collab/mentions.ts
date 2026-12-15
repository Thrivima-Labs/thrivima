/**
 * @mentions in the comment composer (plan 4.10 task 5, CO-5): the text field
 * shows "@Ada Lovelace"; the people picked from the list are remembered and
 * written as gc-server's `@[Name](user:<id>)` when the comment is sent, so
 * the server notifies them. Pure, so vitest covers it.
 */

export interface Person {
  id: string;
  name: string;
  email?: string;
}

/** The "@query" the caret is in, if any: `start` is the index of "@". */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf("@");
  if (at < 0) return null;
  // "@" starts a mention at the start of the text or after a space, bracket or quote (not inside an email address).
  if (at > 0 && !/[\s([{"'“]/.test(before[at - 1])) return null;
  const query = before.slice(at + 1);
  if (query.length > 40 || /[\n@]/.test(query) || /\s\s/.test(query) || /^\s/.test(query)) return null;
  return { start: at, query };
}

/** Puts "@Name " in place of the "@query" at `start..caret`; returns the text and the caret after it. */
export function insertMention(text: string, start: number, caret: number, name: string): { text: string; caret: number } {
  const ins = `@${name} `;
  // Replace only trailing word characters and a single following space so punctuation like ")" or "?" is preserved.
  const after = text.slice(caret).replace(/^[\w-]*[ \t]?/, "");
  return { text: text.slice(0, start) + ins + after, caret: start + ins.length };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The text with each picked person's "@Name" written as `@[Name](user:<id>)`;
 * longest names first. When two distinct picked people share a display name,
 * occurrences are attributed in the order they were picked instead of collapsing
 * by name.
 */
export function encodeMentions(text: string, picked: readonly Person[]): string {
  const byName = new Map<string, Person[]>();
  for (const p of picked) {
    const list = byName.get(p.name);
    if (list) list.push(p);
    else byName.set(p.name, [p]);
  }
  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  let out = text;
  for (const name of names) {
    const list = byName.get(name)!;
    // Not already encoded, and not the start of a longer word ("@Ada" in "@Adam").
    const re = new RegExp(`(^|[^\\[\\w])@${escapeRe(name)}(?![\\w\\]])`, "g");
    let idx = 0;
    out = out.replace(re, (_m, pre: string) => {
      const p = list[Math.min(idx++, list.length - 1)];
      return `${pre}@[${p.name}](user:${p.id})`;
    });
  }
  return out;
}

/** A stored body made editable: `@[Ada](user:1)` reads "@Ada", and Ada is remembered as picked. */
export function decodeMentions(body: string): { text: string; people: Person[] } {
  const found: Person[] = [];
  const text = body.replace(/@\[([^\]\n]{1,100})\]\(user:([^)\s]{1,100})\)/g, (_m, name: string, id: string) => {
    found.push({ id, name });
    return `@${name}`;
  });
  const idsByName = new Map<string, Set<string>>();
  for (const p of found) {
    let ids = idsByName.get(p.name);
    if (!ids) idsByName.set(p.name, (ids = new Set()));
    ids.add(p.id);
  }
  const seen = new Set<string>();
  const people: Person[] = [];
  for (const p of found) {
    const duplicateName = (idsByName.get(p.name)?.size ?? 0) > 1;
    if (duplicateName || !seen.has(p.id)) {
      seen.add(p.id);
      people.push(p);
    }
  }
  return { text, people };
}

/** Ranks people for a query: name prefix, then word prefix, then anywhere in the name or email. */
export function rankPeople(people: readonly Person[], query: string, limit = 6): Person[] {
  const q = query.trim().toLowerCase();
  const score = (p: Person) => {
    const n = p.name.toLowerCase();
    if (!q) return 1;
    if (n.startsWith(q)) return 4;
    if (n.split(/\s+/).some((w) => w.startsWith(q))) return 3;
    if (n.includes(q)) return 2;
    if (p.email?.toLowerCase().startsWith(q)) return 1.5;
    return 0;
  };
  return people
    .map((p) => ({ p, s: score(p) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.p.name.localeCompare(b.p.name))
    .slice(0, limit)
    .map((x) => x.p);
}
