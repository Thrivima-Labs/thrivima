/**
 * A small TeX subset for assistant replies: CAD dimensions, fractions,
 * Greek, and the usual binary operators. Unknown commands stay visible.
 */

export type TexNode =
  | { t: "t"; v: string }
  | { t: "it"; v: string }
  | { t: "rm"; c: TexNode[] }
  | { t: "frac"; n: TexNode[]; d: TexNode[] }
  | { t: "sqrt"; c: TexNode[] }
  | { t: "sup"; c: TexNode[] }
  | { t: "sub"; c: TexNode[] };

// TeX commands to the characters they typeset: maths in the reply's text, not icons.
// check-ui flags a few of them as icon glyphs; each such line says so.
const SYMS: Record<string, string> = {
  times: "×", // check-ui-allow glyph-icon: a TeX maths symbol typeset in text
  cdot: "·",
  pm: "±",
  mp: "∓",
  circ: "∘",
  degree: "°",
  varnothing: "Ø",
  emptyset: "∅",
  diameter: "Ø",
  oslash: "Ø",
  infty: "∞",
  leq: "≤",
  le: "≤",
  geq: "≥",
  ge: "≥",
  neq: "≠",
  ne: "≠",
  approx: "≈",
  equiv: "≡",
  sim: "∼",
  rightarrow: "→", // check-ui-allow glyph-icon: a TeX maths symbol typeset in text
  leftarrow: "←", // check-ui-allow glyph-icon: a TeX maths symbol typeset in text
  to: "→", // check-ui-allow glyph-icon: a TeX maths symbol typeset in text
  ldots: "…",
  cdots: "⋯", // check-ui-allow glyph-icon: a TeX maths symbol typeset in text
  alpha: "α",
  beta: "β",
  gamma: "γ",
  delta: "δ",
  Delta: "Δ",
  theta: "θ",
  lambda: "λ",
  mu: "μ",
  pi: "π",
  sigma: "σ",
  phi: "φ",
  omega: "ω",
  Omega: "Ω",
  rho: "ρ",
  epsilon: "ε",
  ell: "ℓ",
  partial: "∂",
  nabla: "∇",
  mid: "∣",
  parallel: "∥",
  perp: "⊥",
  angle: "∠",
  triangle: "△", // check-ui-allow glyph-icon: a TeX maths symbol typeset in text
  percent: "%",
};

const SKIP = new Set(["left", "right", "displaystyle", "textstyle", "limits", "nolimits", "big", "Big", "left.", "right."]);

export function parseTex(src: string): TexNode[] {
  const s = src.replace(/\r\n?/g, "\n");
  let i = 0;
  const peek = () => s[i];
  const eat = () => s[i++];

  function parseGroup(stop: string | null): TexNode[] {
    const nodes: TexNode[] = [];
    while (i < s.length) {
      const c = peek();
      if (stop && c === stop) break;
      if (c === "}") break;
      if (c === "^") {
        i++;
        nodes.push({ t: "sup", c: parseAtom() });
        continue;
      }
      if (c === "_") {
        i++;
        nodes.push({ t: "sub", c: parseAtom() });
        continue;
      }
      if (c === "{") {
        i++;
        const inner = parseGroup("}");
        if (peek() === "}") i++;
        nodes.push(...inner);
        continue;
      }
      if (c === "\\") {
        nodes.push(...parseCommand());
        continue;
      }
      if (c === "\n" || c === "\r") {
        i++;
        continue;
      }
      if (c === "&") {
        i++;
        continue;
      }
      if (/[A-Za-z]/.test(c)) {
        let v = "";
        while (i < s.length && /[A-Za-z]/.test(peek())) v += eat();
        nodes.push({ t: "it", v });
        continue;
      }
      let v = "";
      while (i < s.length) {
        const n = peek();
        if (n === "\\" || n === "{" || n === "}" || n === "^" || n === "_" || n === "&" || n === "\n" || /[A-Za-z]/.test(n)) break;
        const ch = eat();
        v += ch === "~" ? "\u00a0" : ch;
      }
      if (v) nodes.push({ t: "t", v });
    }
    return nodes;
  }

  function parseAtom(): TexNode[] {
    skipSpace();
    if (peek() === "{") {
      i++;
      const g = parseGroup("}");
      if (peek() === "}") i++;
      return g;
    }
    if (peek() === "\\") return parseCommand();
    if (i >= s.length) return [];
    const c = eat();
    if (/[A-Za-z]/.test(c)) return [{ t: "it", v: c }];
    return [{ t: "t", v: c }];
  }

  function skipSpace() {
    while (i < s.length && (s[i] === " " || s[i] === "\t")) i++;
  }

  function parseCommand(): TexNode[] {
    eat(); // backslash
    if (i >= s.length) return [{ t: "t", v: "\\" }];
    const next = peek();
    if (!/[A-Za-z]/.test(next)) {
      const ch = eat();
      if (ch === ",") return [{ t: "t", v: "\u2009" }];
      if (ch === ";") return [{ t: "t", v: "\u2005" }];
      if (ch === ":") return [{ t: "t", v: "\u2004" }];
      if (ch === " ") return [{ t: "t", v: " " }];
      if (ch === "!") return [];
      if (ch === "\\" ) return [{ t: "t", v: "\n" }];
      const named = SYMS[ch];
      return [{ t: "t", v: named ?? ch }];
    }
    let name = "";
    while (i < s.length && /[A-Za-z]/.test(peek())) name += eat();
    if (SKIP.has(name)) {
      skipSpace();
      // Only consume TeX's invisible null delimiter (\left. / \right.); keep visible delimiters like (, [, |.
      if ((name === "left" || name === "right") && peek() === ".") eat();
      return [];
    }
    if (name === "frac") {
      skipSpace();
      return [{ t: "frac", n: parseAtom(), d: parseAtom() }];
    }
    if (name === "sqrt") {
      skipSpace();
      if (peek() === "[") {
        i++;
        parseGroup("]");
        if (peek() === "]") i++;
      }
      return [{ t: "sqrt", c: parseAtom() }];
    }
    if (name === "mathrm" || name === "text" || name === "textrm" || name === "operatorname" || name === "mathbf" || name === "textbf") {
      skipSpace();
      return [{ t: "rm", c: parseAtom() }];
    }
    if (name === "mathit" || name === "textit") {
      skipSpace();
      return parseAtom();
    }
    if (name === "quad") return [{ t: "t", v: "\u2003" }];
    if (name === "qquad") return [{ t: "t", v: "\u2003\u2003" }];
    const sym = SYMS[name];
    if (sym) return [{ t: "t", v: sym }];
    return [{ t: "rm", c: [{ t: "t", v: name }] }];
  }

  return parseGroup(null);
}
