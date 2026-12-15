/**
 * A small, sandboxed expression compiler for equation curves: x(t), y(t).
 * It reads numbers, the parameter `t`, the constants `pi` and `e`, + - * / ^
 * (power, right-associative), unary minus, parentheses and a fixed set of
 * functions; nothing else is reachable (no `eval`, no globals). Angles in
 * trigonometric functions are radians.
 *
 * Pure; the MCP server runs it from source (Node type stripping), so plain
 * TypeScript only.
 */

export type Compiled = (t: number) => number;

const FUNCS: Record<string, { n: number; f: (...a: number[]) => number }> = {
  sin: { n: 1, f: Math.sin },
  cos: { n: 1, f: Math.cos },
  tan: { n: 1, f: Math.tan },
  asin: { n: 1, f: Math.asin },
  acos: { n: 1, f: Math.acos },
  atan: { n: 1, f: Math.atan },
  atan2: { n: 2, f: Math.atan2 },
  sinh: { n: 1, f: Math.sinh },
  cosh: { n: 1, f: Math.cosh },
  tanh: { n: 1, f: Math.tanh },
  sqrt: { n: 1, f: Math.sqrt },
  abs: { n: 1, f: Math.abs },
  exp: { n: 1, f: Math.exp },
  ln: { n: 1, f: Math.log },
  log: { n: 1, f: Math.log10 },
  pow: { n: 2, f: Math.pow },
  min: { n: 2, f: Math.min },
  max: { n: 2, f: Math.max },
  floor: { n: 1, f: Math.floor },
  ceil: { n: 1, f: Math.ceil },
  sign: { n: 1, f: Math.sign },
};
const CONSTS: Record<string, number> = { pi: Math.PI, e: Math.E, tau: 2 * Math.PI };

export const EXPR_FUNCTIONS = Object.keys(FUNCS);

type Tok = { k: "num"; v: number; at: number } | { k: "id"; v: string; at: number } | { k: "op"; v: string; at: number };

function tokenize(src: string): Tok[] | { error: string } {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    const num = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(src.slice(i));
    if (num) {
      out.push({ k: "num", v: Number(num[0]), at: i });
      i += num[0].length;
      continue;
    }
    const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
    if (id) {
      out.push({ k: "id", v: id[0], at: i });
      i += id[0].length;
      continue;
    }
    if (src.startsWith("**", i)) {
      out.push({ k: "op", v: "^", at: i });
      i += 2;
      continue;
    }
    if ("+-*/^(),".includes(ch)) {
      out.push({ k: "op", v: ch, at: i });
      i++;
      continue;
    }
    return { error: `unexpected ${JSON.stringify(ch)} at position ${i + 1}` };
  }
  return out;
}

/** Compiles `src` (in the variable `param`, default t) to a function, or says what is wrong. */
export function compileExpr(src: string, param = "t"): Compiled | { error: string } {
  const lexed = tokenize(src);
  if ("error" in lexed) return lexed;
  if (!lexed.length) return { error: "the expression is empty" };
  const toks: Tok[] = lexed;
  let pos = 0;
  const peek = () => toks[pos];
  const fail = (msg: string): never => {
    throw new Error(msg);
  };
  const expectOp = (v: string) => {
    const t = toks[pos];
    if (!t || t.k !== "op" || t.v !== v) fail(`expected ${JSON.stringify(v)}${t ? ` at position ${t.at + 1}` : " at the end"}`);
    pos++;
  };
  // expr := term (('+'|'-') term)*
  function expr(): Compiled {
    let left = term();
    for (let t = peek(); t && t.k === "op" && (t.v === "+" || t.v === "-"); t = peek()) {
      pos++;
      const r = term();
      const l = left;
      left = t.v === "+" ? (x) => l(x) + r(x) : (x) => l(x) - r(x);
    }
    return left;
  }
  // term := unary (('*'|'/') unary)*
  function term(): Compiled {
    let left = unary();
    for (let t = peek(); t && t.k === "op" && (t.v === "*" || t.v === "/"); t = peek()) {
      pos++;
      const r = unary();
      const l = left;
      left = t.v === "*" ? (x) => l(x) * r(x) : (x) => l(x) / r(x);
    }
    return left;
  }
  // unary := '-' unary | power   (so -t^2 is -(t^2))
  function unary(): Compiled {
    const t = peek();
    if (t && t.k === "op" && (t.v === "-" || t.v === "+")) {
      pos++;
      const u = unary();
      return t.v === "-" ? (x) => -u(x) : u;
    }
    return power();
  }
  // power := atom ('^' unary)?
  function power(): Compiled {
    const base = atom();
    const t = peek();
    if (t && t.k === "op" && t.v === "^") {
      pos++;
      const ex = unary();
      return (x) => Math.pow(base(x), ex(x));
    }
    return base;
  }
  function atom(): Compiled {
    const t = toks[pos++];
    if (!t) return fail("the expression ends too early");
    if (t.k === "num") {
      const v = t.v;
      return () => v;
    }
    if (t.k === "op" && t.v === "(") {
      const e = expr();
      expectOp(")");
      return e;
    }
    if (t.k === "id") {
      const name = t.v;
      const next = peek();
      if (next && next.k === "op" && next.v === "(") {
        const fn = Object.hasOwn(FUNCS, name.toLowerCase()) ? FUNCS[name.toLowerCase()] : undefined;
        if (!fn) return fail(`unknown function ${name} (known: ${EXPR_FUNCTIONS.join(", ")})`);
        pos++;
        const args: Compiled[] = [expr()];
        while (peek()?.k === "op" && peek()!.v === ",") {
          pos++;
          args.push(expr());
        }
        expectOp(")");
        if (args.length !== fn.n) return fail(`${name} takes ${fn.n} argument${fn.n > 1 ? "s" : ""}, not ${args.length}`);
        const f = fn.f;
        return args.length === 1 ? (x) => f(args[0](x)) : (x) => f(args[0](x), args[1](x));
      }
      if (name === param) return (x) => x;
      // Own properties only: "constructor" must not reach Object.prototype.
      const c = Object.hasOwn(CONSTS, name.toLowerCase()) ? CONSTS[name.toLowerCase()] : undefined;
      if (c != null) return () => c;
      return fail(`unknown name ${name}: use ${param}, pi, e or a function`);
    }
    return fail(`unexpected ${JSON.stringify(t.v)} at position ${t.at + 1}`);
  }
  try {
    const f = expr();
    if (pos < toks.length) return { error: `unexpected ${JSON.stringify((toks[pos] as { v: unknown }).v)} at position ${toks[pos].at + 1}` };
    return f;
  } catch (e) {
    return { error: (e as Error).message };
  }
}
