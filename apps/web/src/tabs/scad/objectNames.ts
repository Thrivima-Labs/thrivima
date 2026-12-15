/**
 * Names for the OpenSCAD tab's objects (DT-11). The geometry kernel returns
 * one part per top-level statement that makes geometry, in order, with its
 * colour but without a name. The code says more: `color("steelblue") shell();`
 * is the object `shell`. This reads the top-level statements as a reader
 * would and pairs them with the parts; where the pairing is not certain the
 * objects keep plain names rather than wrong ones.
 */

export type Rgba = readonly [number, number, number, number];

export interface TopStatement {
  /** 1-based line where the statement starts. */
  line: number;
  /** The statement's first line, trimmed, for tooltips. */
  text: string;
  /** The first call of a user module in the statement's chain (`shell`), else null. */
  module: string | null;
  /** The last call of the chain (`cube`, `difference`, `shell`), else null. */
  primitive: string | null;
  /** The colour argument as written: "steelblue", a hex string or "[1, 0, 0]". */
  colour: string | null;
  /** Starts with `if`: it may make nothing. */
  optional: boolean;
  /** `*` turns it off; `!` makes it the only one shown. */
  modifier: "" | "*" | "!" | "%" | "#";
}

/** OpenSCAD's own modules and statements; anything else called is a user module. */
const BUILTIN = new Set([
  "translate", "rotate", "scale", "mirror", "multmatrix", "color", "offset", "hull", "minkowski", "union", "difference", "intersection", "render",
  "linear_extrude", "rotate_extrude", "projection", "resize", "cube", "sphere", "cylinder", "polyhedron", "square", "circle", "polygon", "text",
  "import", "surface", "if", "for", "let", "intersection_for", "echo", "assert", "children", "each", "group",
]);
const NO_GEOMETRY = new Set(["module", "function", "include", "use", "echo", "assert"]);

/**
 * Splits code into its top-level statements, skipping comments and strings,
 * and keeps those that may make geometry: module calls and `if`/`for`/`let`
 * blocks. Definitions, assignments, `include` and `use` are left out; an
 * `else` stays with its `if`.
 */
export function topLevelStatements(source: string): TopStatement[] {
  const out: TopStatement[] = [];
  let i = 0;
  let line = 1;
  const n = source.length;
  const skipSpace = () => {
    for (;;) {
      while (i < n && /\s/.test(source[i])) {
        if (source[i] === "\n") line++;
        i++;
      }
      if (source.startsWith("//", i)) {
        while (i < n && source[i] !== "\n") i++;
      } else if (source.startsWith("/*", i)) {
        const end = source.indexOf("*/", i + 2);
        const stop = end < 0 ? n : end + 2;
        for (; i < stop; i++) if (source[i] === "\n") line++;
      } else return;
    }
  };
  while (i < n) {
    skipSpace();
    if (i >= n) break;
    const start = i;
    const startLine = line;
    // include <file> and use <file> end at the closing bracket, without a semicolon.
    const inc = /^(include|use)\s*</.exec(source.slice(i, i + 12));
    if (inc) {
      const end = source.indexOf(">", i);
      i = end < 0 ? n : end + 1;
      continue;
    }
    // Read one statement: up to a `;` or a closing `}` at depth 0.
    let depth = 0;
    while (i < n) {
      const c = source[i];
      if (c === "\n") line++;
      if (c === '"') {
        i++;
        while (i < n && source[i] !== '"') {
          if (source[i] === "\\") i++;
          else if (source[i] === "\n") line++;
          i++;
        }
        i++;
        continue;
      }
      if (source.startsWith("//", i)) {
        while (i < n && source[i] !== "\n") i++;
        continue;
      }
      if (source.startsWith("/*", i)) {
        const end = source.indexOf("*/", i + 2);
        const stop = end < 0 ? n : end + 2;
        for (; i < stop; i++) if (source[i] === "\n") line++;
        continue;
      }
      if (c === "(" || c === "[" || c === "{") {
        depth++;
      } else if (c === ")" || c === "]" || c === "}") {
        depth--;
        if (c === "}" && depth <= 0) {
          i++;
          // `if (…) { … } else …` goes on; `module m() { … }` is done.
          const save = i, saveLine = line;
          skipSpace();
          if (/^else\b/.test(source.slice(i, i + 5))) continue;
          i = save;
          line = saveLine;
          break;
        }
      } else if (c === ";" && depth <= 0) {
        i++;
        const save = i, saveLine = line;
        skipSpace();
        if (/^else\b/.test(source.slice(i, i + 5))) continue;
        i = save;
        line = saveLine;
        break;
      }
      i++;
    }
    const text = source.slice(start, i);
    const st = describe(text, startLine);
    if (st) out.push(st);
  }
  return out;
}

function describe(text: string, line: number): TopStatement | null {
  const m = /^[!#%*\s]*/.exec(text)!;
  const mods = m[0].replace(/\s/g, "");
  const body = text.slice(m[0].length);
  const head = /^([A-Za-z_$][A-Za-z0-9_$]*)/.exec(body)?.[1];
  if (!head || NO_GEOMETRY.has(head)) return null;
  // `x = …;` is an assignment.
  if (/^[A-Za-z_$][A-Za-z0-9_$]*\s*=(?!=)/.test(body)) return null;
  // The chain of calls before the first `;`, `{` or the end: `if (c) color("red") lid();`.
  const calls: { name: string; args: string }[] = [];
  let k = 0;
  while (k < body.length) {
    const cm = /^\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/.exec(body.slice(k));
    if (!cm) break;
    let j = k + cm[0].length;
    let depth = 1;
    const argStart = j;
    while (j < body.length && depth > 0) {
      const c = body[j];
      if (c === '"') {
        j++;
        while (j < body.length && body[j] !== '"') j += body[j] === "\\" ? 2 : 1;
      } else if (c === "(") depth++;
      else if (c === ")") depth--;
      j++;
    }
    calls.push({ name: cm[1], args: body.slice(argStart, j - 1) });
    k = j;
    // Modifiers may sit inside the chain too: `translate(…) #cube(1);`.
    const sm = /^\s*[!#%*]*/.exec(body.slice(k));
    k += sm ? sm[0].length : 0;
  }
  if (!calls.length) return null;
  const colourCall = calls.find((c) => c.name === "color");
  const colourArg = colourCall ? firstArg(colourCall.args) : null;
  const user = calls.find((c) => !BUILTIN.has(c.name));
  const last = calls.at(-1)!;
  const modifier = (["*", "!", "%", "#"] as const).find((c) => mods.includes(c)) ?? "";
  return {
    line,
    text: text.split("\n")[0].trim(),
    module: user?.name ?? null,
    primitive: last.name === "if" || last.name === "for" || last.name === "let" ? null : last.name,
    colour: colourArg,
    optional: calls[0].name === "if",
    modifier,
  };
}

/** The first argument of a call, or its `c = …` argument: `"red", 0.5` → `"red"`. */
function firstArg(args: string): string | null {
  const named = /\bc\s*=\s*("[^"]*"|\[[^\]]*\])/.exec(args);
  const m = named ?? /^\s*("[^"]*"|\[[^\]]*\])/.exec(args);
  if (!m) return null;
  const v = m[1];
  return v.startsWith('"') ? v.slice(1, -1) : v.replace(/\s+/g, " ");
}

/** A colour as written in the code, as RGBA from 0 to 1; `resolveNamed` turns CSS names and hex into RGBA. */
export function parseColour(colour: string, resolveNamed: (css: string) => Rgba | null): Rgba | null {
  if (colour.startsWith("[")) {
    const v = colour.slice(1, -1).split(",").map((x) => Number(x.trim()));
    if (v.length < 3 || v.some((x) => !Number.isFinite(x))) return null;
    return [v[0], v[1], v[2], v[3] ?? 1];
  }
  return resolveNamed(colour);
}

const close = (a: Rgba, b: Rgba) => a.slice(0, 3).every((v, k) => Math.abs(v - b[k]) < 0.02);

export interface PartLike {
  color: Rgba | readonly number[] | null;
  is2d: boolean;
}

export interface ObjectName {
  name: string;
  /** Where the object is made, when it is known. */
  line: number | null;
  /** The statement that makes it, for a tooltip. */
  statement: string | null;
}

/**
 * Pairs parts with the statements that made them. Statements turned off
 * with `*` make nothing; with a `!` only those count. An `if` may make
 * nothing, and a colour written as a literal must match the part's colour.
 * Returns null when no pairing fits.
 */
export function pairStatements(parts: readonly PartLike[], statements: readonly TopStatement[], resolveNamed: (css: string) => Rgba | null): (TopStatement | null)[] | null {
  const root = statements.filter((s) => s.modifier === "!");
  const live = (root.length ? root : statements).filter((s) => s.modifier !== "*");
  const fits = (p: PartLike, s: TopStatement) => {
    if (!s.colour) return true;
    const want = parseColour(s.colour, resolveNamed);
    if (!want) return true;
    return p.color != null && close(p.color as Rgba, want);
  };
  // Small inputs: a depth-first search over skipping optional statements.
  const memo = new Map<string, (TopStatement | null)[] | null>();
  const go = (pi: number, si: number): (TopStatement | null)[] | null => {
    if (pi === parts.length) return live.slice(si).every((s) => s.optional) ? [] : null;
    if (si === live.length) return null;
    const key = `${pi}:${si}`;
    if (memo.has(key)) return memo.get(key)!;
    let r: (TopStatement | null)[] | null = null;
    if (fits(parts[pi], live[si])) {
      const rest = go(pi + 1, si + 1);
      if (rest) r = [live[si], ...rest];
    }
    if (!r && live[si].optional) r = go(pi, si + 1);
    memo.set(key, r);
    return r;
  };
  return parts.length > 200 ? null : go(0, 0);
}

/** A colour in a word, for objects the code does not name: "red", "grey". */
export function colourWord([r, g, b]: Rgba | readonly number[]): string {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const s = max === min ? 0 : l > 0.5 ? (max - min) / (2 - max - min) : (max - min) / (max + min);
  if (s < 0.15) return l > 0.85 ? "white" : l < 0.15 ? "black" : "grey";
  let h = 0;
  if (max === r) h = ((g - b) / (max - min) + 6) % 6;
  else if (max === g) h = (b - r) / (max - min) + 2;
  else h = (r - g) / (max - min) + 4;
  h *= 60;
  if (h < 15 || h >= 345) return l < 0.3 ? "maroon" : "red";
  if (h < 45) return l < 0.35 ? "brown" : "orange";
  if (h < 70) return "yellow";
  if (h < 160) return "green";
  if (h < 200) return "cyan";
  if (h < 255) return "blue";
  if (h < 290) return "purple";
  return "pink";
}

/**
 * One name per part: the user module that makes it (`shell`), else its
 * colour and shape (`red cube`), else its shape (`cube`), else "Body 2" or
 * "Sketch 1". Repeated names are numbered: `cube`, `cube 2`.
 */
export function nameObjects(parts: readonly PartLike[], source: string, resolveNamed: (css: string) => Rgba | null): ObjectName[] {
  const pairs = pairStatements(parts, topLevelStatements(source), resolveNamed);
  const raw = parts.map((p, i): ObjectName => {
    const s = pairs?.[i] ?? null;
    const colour = s?.colour && !s.colour.startsWith("[") && !s.colour.startsWith("#") ? s.colour.toLowerCase() : p.color ? colourWord(p.color) : null;
    const shape = s?.primitive && !BUILTIN.has(s.primitive) ? null : s?.primitive ?? null;
    const name = s?.module ?? (colour ? `${colour} ${shape ?? (p.is2d ? "sketch" : "body")}` : shape) ?? `${p.is2d ? "Sketch" : "Body"} ${i + 1}`;
    return { name, line: s?.line ?? null, statement: s?.text ?? null };
  });
  const seen = new Map<string, number>();
  return raw.map((o) => {
    const k = (seen.get(o.name) ?? 0) + 1;
    seen.set(o.name, k);
    return k > 1 ? { ...o, name: `${o.name} ${k}` } : o;
  });
}

/** CSS colour → RGBA through a 2D canvas (the browser knows every CSS name); null when it is not a colour. */
export function browserColour(): (css: string) => Rgba | null {
  const cache = new Map<string, Rgba | null>();
  let ctx: CanvasRenderingContext2D | null | undefined;
  return (css) => {
    const key = css.trim().toLowerCase();
    if (cache.has(key)) return cache.get(key)!;
    ctx ??= typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
    let out: Rgba | null = null;
    if (ctx) {
      // An invalid colour leaves fillStyle as it was: two sentinels tell it apart.
      ctx.fillStyle = "rgb(1 2 3)";
      ctx.fillStyle = key;
      const a = String(ctx.fillStyle);
      ctx.fillStyle = "rgb(3 2 1)";
      ctx.fillStyle = key;
      const b = String(ctx.fillStyle);
      if (a === b) out = hexToRgba(a);
    }
    cache.set(key, out);
    return out;
  };
}

function hexToRgba(v: string): Rgba | null {
  const m = /^#([0-9a-f]{6})$/i.exec(v);
  if (m) {
    const x = parseInt(m[1], 16);
    return [(x >> 16) / 255, ((x >> 8) & 255) / 255, (x & 255) / 255, 1];
  }
  const r = /^rgba?\(([^)]+)\)$/.exec(v);
  if (!r) return null;
  const p = r[1].split(",").map((s) => Number(s.trim()));
  return [p[0] / 255, p[1] / 255, p[2] / 255, p[3] ?? 1];
}

/** A part's colour as CSS for its swatch, or null for the default model colour. */
export const swatchCss = (c: readonly number[] | null) =>
  c ? `rgb(${Math.round(c[0] * 255)} ${Math.round(c[1] * 255)} ${Math.round(c[2] * 255)})` : null;
