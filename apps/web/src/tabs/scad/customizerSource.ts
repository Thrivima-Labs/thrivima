/**
 * "Apply to code" for the Customizer (D-24): the values changed in the
 * Customizer written into the top-level assignments they override, so the
 * code holds them and every other user sees them. Only the value between
 * `=` and `;` changes; the comment that makes the control (`// [10:1:50]`)
 * and the description above it stay as they are.
 */

/** A Customizer value as OpenSCAD code: `12.5`, `true`, `"text"`, `[1, 2, 3]`. */
export function formatScadValue(v: unknown): string {
  if (typeof v === "number") return Number.isFinite(v) ? String(+v.toPrecision(12)) : "0";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "string") {
    return `"${v
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/\r/g, "\\r")
      .replace(/\n/g, "\\n")
      .replace(/\t/g, "\\t")}"`;
  }
  if (Array.isArray(v)) return `[${v.map(formatScadValue).join(", ")}]`;
  return "undef";
}

/** Where a top-level `name = value;` keeps its value: offsets of the trimmed value. */
export function findAssignment(source: string, name: string): { from: number; to: number } | null {
  const n = source.length;
  let depth = 0;
  let i = 0;
  let atStatement = true;
  while (i < n) {
    const c = source[i];
    if (source.startsWith("//", i)) {
      while (i < n && source[i] !== "\n") i++;
      continue;
    }
    if (source.startsWith("/*", i)) {
      const end = source.indexOf("*/", i + 2);
      i = end < 0 ? n : end + 2;
      continue;
    }
    if (c === '"') {
      i++;
      while (i < n && source[i] !== '"') i += source[i] === "\\" ? 2 : 1;
      i++;
      atStatement = false;
      continue;
    }
    if (depth === 0 && atStatement) {
      const inc = /^(?:include|use)\s*<[^>\r\n]*>/.exec(source.slice(i));
      if (inc) {
        i += inc[0].length;
        atStatement = true;
        continue;
      }
      if (source.startsWith(name, i) && !/[A-Za-z0-9_$]/.test(source[i + name.length] ?? "")) {
        const m = /^\s*=(?!=)/.exec(source.slice(i + name.length));
        if (m) return valueRange(source, i + name.length + m[0].length);
      }
    }
    if (c === "{" || c === "(" || c === "[") depth++;
    else if (c === "}" || c === ")" || c === "]") depth = Math.max(0, depth - 1);
    if (c === ";" || c === "{" || c === "}") atStatement = true;
    else if (!/\s/.test(c)) atStatement = false;
    i++;
  }
  return null;
}

/** The value after `=`: up to the `;` at depth 0, without the spaces around it. */
function valueRange(source: string, from: number): { from: number; to: number } | null {
  let i = from;
  let depth = 0;
  while (i < source.length) {
    const c = source[i];
    if (source.startsWith("//", i)) {
      while (i < source.length && source[i] !== "\n") i++;
      continue;
    }
    if (source.startsWith("/*", i)) {
      const end = source.indexOf("*/", i + 2);
      i = end < 0 ? source.length : end + 2;
      continue;
    }
    if (c === '"') {
      i++;
      while (i < source.length && source[i] !== '"') i += source[i] === "\\" ? 2 : 1;
    } else if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === ";" && depth <= 0) break;
    i++;
  }
  if (i >= source.length) return null;
  let a = from, b = i;
  while (a < b && /\s/.test(source[a])) a++;
  while (b > a && /\s/.test(source[b - 1])) b--;
  return { from: a, to: b };
}

/**
 * The code with each overridden variable's value replaced. `applied` lists
 * the variables written, `missing` those with no top-level assignment to
 * write to (the caller keeps them as overrides).
 */
export function applyOverrides(source: string, overrides: Readonly<Record<string, unknown>>): { source: string; applied: string[]; missing: string[] } {
  const edits: { from: number; to: number; text: string; name: string }[] = [];
  const missing: string[] = [];
  for (const [name, value] of Object.entries(overrides)) {
    const r = findAssignment(source, name);
    if (r) edits.push({ ...r, text: formatScadValue(value), name });
    else missing.push(name);
  }
  // Back to front, so earlier offsets stay right.
  edits.sort((a, b) => b.from - a.from);
  let out = source;
  for (const e of edits) out = out.slice(0, e.from) + e.text + out.slice(e.to);
  return { source: out, applied: edits.map((e) => e.name).reverse(), missing };
}

/** The values of `names` as the code writes them now, for an Undo that puts back exactly those. */
export function valueTexts(source: string, names: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const n of names) {
    const r = findAssignment(source, n);
    if (r) out[n] = source.slice(r.from, r.to);
  }
  return out;
}

/** The code with each named value replaced by `texts[name]` as written; other edits stay. */
export function writeValueTexts(source: string, texts: Readonly<Record<string, string>>): string {
  const edits = Object.entries(texts).flatMap(([n, text]) => {
    const r = findAssignment(source, n);
    return r ? [{ ...r, text }] : [];
  });
  edits.sort((a, b) => b.from - a.from);
  let out = source;
  for (const e of edits) out = out.slice(0, e.from) + e.text + out.slice(e.to);
  return out;
}
