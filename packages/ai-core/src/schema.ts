/**
 * A small JSON Schema validator for tool arguments. Models get the schema in
 * the tool list, but none of the providers enforce it (the OpenAI-compatible
 * endpoints ignore `strict`), so every call is checked here before anything
 * is applied. Errors name the exact path and say what would be accepted, in
 * words a model can act on: "params.depth: expected a length such as 10 or
 * \"10 mm\", got true".
 */

export interface JsonSchema {
  type?: string | readonly string[];
  description?: string;
  enum?: readonly unknown[];
  const?: unknown;
  properties?: Readonly<Record<string, JsonSchema>>;
  required?: readonly string[];
  additionalProperties?: boolean | JsonSchema;
  items?: JsonSchema;
  minItems?: number;
  maxItems?: number;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  minLength?: number;
  pattern?: string;
  anyOf?: readonly JsonSchema[];
  oneOf?: readonly JsonSchema[];
  default?: unknown;
  format?: string;
  /** GraphiCAD: the unit a bare number is read in ("mm", "deg"). */
  unit?: string;
  /** Free-form annotations other tools add (title, examples, …). */
  [extra: string]: unknown;
}

export interface SchemaIssue {
  /** Dotted path from the arguments root: "entities[2].center". Empty for the root. */
  path: string;
  message: string;
}

export interface ValidateOptions {
  /** Extra checks for `format` keywords ("expression", "ref"); return a message to fail. */
  formats?: Record<string, (value: unknown, path: string) => string | null>;
  /** Stop after this many issues (default 12): a model fixes the first few, then retries. */
  max?: number;
}

const typeOf = (v: unknown): string => {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
  return typeof v;
};

const matchesType = (v: unknown, t: string): boolean => {
  const actual = typeOf(v);
  if (t === actual) return true;
  if (t === "number" && actual === "integer") return true;
  return false;
};

/** A value as the model wrote it, shortened for error messages. */
export function show(v: unknown, limit = 60): string {
  let s: string;
  try {
    s = typeof v === "string" ? JSON.stringify(v) : JSON.stringify(v) ?? String(v);
  } catch {
    s = String(v);
  }
  return s.length > limit ? `${s.slice(0, limit - 1)}…` : s;
}

const join = (path: string, key: string | number) =>
  typeof key === "number" ? `${path}[${key}]` : path ? `${path}.${key}` : key;

/** Levenshtein distance, for "did you mean" hints on misspelled keys and enum values. */
export function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

/** The closest candidate when it is close enough to be a likely typo. */
export function didYouMean(word: string, candidates: Iterable<string>): string | null {
  const w = word.toLowerCase();
  let best: string | null = null;
  let score = Infinity;
  let raw = Infinity;
  for (const c of candidates) {
    const cl = c.toLowerCase();
    if (cl === w) return c;
    let prefix = 0;
    while (prefix < Math.min(cl.length, w.length) && cl[prefix] === w[prefix]) prefix++;
    // A long shared prefix ("extrusion" / "extrude") counts as closer than the raw edit distance says.
    const e = editDistance(w, cl);
    const d = ((cl.length >= 3 && w.includes(cl)) || (w.length >= 3 && cl.includes(w)) ? Math.min(1, e) : e) - (prefix >= 5 ? 2 : 0);
    // Ties go to the plainly closer spelling ("horizontal_dist" → horizontal_distance, not horizontal).
    if (d < score || (d === score && e < raw)) {
      score = d;
      raw = e;
      best = c;
    }
  }
  return best && score <= Math.max(2, Math.floor(word.length / 3)) ? best : null;
}

function typeWords(t: string | readonly string[]): string {
  const list = typeof t === "string" ? [t] : [...t];
  return list.map((x) => (x === "integer" ? "a whole number" : x === "array" ? "a list" : x === "object" ? "an object" : `a ${x}`)).join(" or ");
}

export function validate(schema: JsonSchema, value: unknown, opts: ValidateOptions = {}): SchemaIssue[] {
  const issues: SchemaIssue[] = [];
  const max = opts.max ?? 12;
  const add = (path: string, message: string) => {
    if (issues.length < max) issues.push({ path, message });
  };
  walk(schema, value, "", add, opts);
  return issues;
}

/** The values an alternative's `type` property takes (its const or enum), or null when it has none. */
function typeTags(alt: JsonSchema): readonly unknown[] | null {
  const t = alt.properties?.type;
  if (!t) return null;
  if (t.const !== undefined) return [t.const];
  return t.enum ?? null;
}

function walk(s: JsonSchema, v: unknown, path: string, add: (p: string, m: string) => void, opts: ValidateOptions): void {
  let alternatives = s.anyOf ?? s.oneOf;
  // Objects told apart by `type` (sketch shapes, constraints): judge the one the value names, so the message is about
  // its own fields, not the alternative that happened to fail least (R5F-07).
  if (alternatives && v && typeof v === "object" && !Array.isArray(v) && typeof (v as { type?: unknown }).type === "string" && alternatives.every((a) => typeTags(a))) {
    const t = (v as { type: string }).type;
    const named = alternatives.filter((a) => typeTags(a)!.includes(t));
    if (!named.length) {
      const all = alternatives.flatMap((a) => typeTags(a)!).filter((x): x is string => typeof x === "string");
      const hint = didYouMean(t, all);
      add(join(path, "type"), `${show(t)} is not a known type${hint ? `; did you mean ${show(hint)}?` : ""} Known: ${all.join(", ")}`);
      return;
    }
    if (named.length === 1) return walk(named[0], v, path, add, opts);
    alternatives = named;
  }
  if (alternatives) {
    const results = alternatives.map((alt) => validate(alt, v, { ...opts, max: 4 }).map((i) => ({ ...i, path: i.path ? join(path, i.path) : path })));
    if (results.some((r) => r.length === 0)) return;
    // Report the alternative that got furthest (fewest issues), and say there were others.
    const best = results.reduce((a, b) => (b.length < a.length ? b : a));
    const described = alternatives.map((a) => a.description ?? (a.type ? typeWords(a.type) : "")).filter(Boolean);
    if (described.length === alternatives.length && best.every((i) => i.path === path)) {
      add(path, `expected ${described.join(", or ")}; got ${show(v)}`);
    } else {
      for (const i of best) add(i.path, i.message);
    }
    return;
  }
  if (s.type !== undefined) {
    const types = typeof s.type === "string" ? [s.type] : s.type;
    if (!types.some((t) => matchesType(v, t))) {
      add(path, `expected ${s.description && !s.properties ? `${typeWords(s.type)} (${s.description.split(/[.;]/)[0].trim()})` : typeWords(s.type)}; got ${show(v)}`);
      return;
    }
  }
  if (s.const !== undefined && v !== s.const) {
    add(path, `must be ${show(s.const)}; got ${show(v)}`);
    return;
  }
  if (s.enum && !s.enum.some((e) => e === v)) {
    const hint = typeof v === "string" ? didYouMean(v, s.enum.filter((e): e is string => typeof e === "string")) : null;
    add(path, `${show(v)} is not one of ${s.enum.map((e) => show(e)).join(", ")}${hint ? ` (did you mean ${show(hint)}?)` : ""}`);
    return;
  }
  if (typeof v === "number") {
    if (!Number.isFinite(v)) add(path, "must be a finite number");
    if (s.minimum !== undefined && v < s.minimum) add(path, `must be at least ${s.minimum}; got ${v}`);
    if (s.exclusiveMinimum !== undefined && v <= s.exclusiveMinimum) add(path, `must be greater than ${s.exclusiveMinimum}; got ${v}`);
    if (s.maximum !== undefined && v > s.maximum) add(path, `must be at most ${s.maximum}; got ${v}`);
  }
  if (typeof v === "string") {
    if (s.minLength !== undefined && v.trim().length < s.minLength) add(path, s.minLength === 1 ? "must not be empty" : `must have at least ${s.minLength} characters`);
    if (s.pattern && !new RegExp(s.pattern).test(v)) add(path, `${show(v)} does not have the expected form${s.description ? ` (${s.description})` : ""}`);
  }
  if (s.format && opts.formats?.[s.format]) {
    const msg = opts.formats[s.format](v, path);
    if (msg) add(path, msg);
  }
  if (Array.isArray(v)) {
    if (s.minItems !== undefined && v.length < s.minItems) add(path, `needs at least ${s.minItems} item${s.minItems === 1 ? "" : "s"}; got ${v.length}`);
    if (s.maxItems !== undefined && v.length > s.maxItems) add(path, `takes at most ${s.maxItems} item${s.maxItems === 1 ? "" : "s"}; got ${v.length}`);
    if (s.items) v.forEach((item, i) => walk(s.items!, item, join(path, i), add, opts));
  }
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const obj = v as Record<string, unknown>;
    const props = s.properties ?? {};
    for (const key of s.required ?? []) {
      if (obj[key] === undefined) {
        const p = props[key];
        add(join(path, key), `is required${p?.description ? `: ${p.description}` : ""}`);
      }
    }
    for (const [key, val] of Object.entries(obj)) {
      const p = props[key];
      if (p) {
        if (val !== undefined) walk(p, val, join(path, key), add, opts);
        continue;
      }
      if (s.additionalProperties === false) {
        const hint = didYouMean(key, Object.keys(props));
        add(join(path, key), `is not a known argument${hint ? `; did you mean ${show(hint)}?` : `. Known: ${Object.keys(props).join(", ") || "none"}`}`);
      } else if (s.additionalProperties && typeof s.additionalProperties === "object") {
        walk(s.additionalProperties, val, join(path, key), add, opts);
      }
    }
  }
}

/** Issues as one message for the model: one line per issue, the path first. */
export function formatIssues(issues: readonly SchemaIssue[], prefix = "Invalid arguments"): string {
  if (!issues.length) return "";
  const lines = issues.map((i) => `- ${i.path || "(arguments)"}: ${i.message}`);
  return `${prefix}. Nothing was changed. Fix these and call again:\n${lines.join("\n")}`;
}
