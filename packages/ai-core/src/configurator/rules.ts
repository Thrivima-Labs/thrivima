/**
 * Safe sandboxed expression parser & icLogic design-rule engine.
 *
 * Strictly NO `eval`, NO `new Function`, and NO access to JS objects/prototypes.
 * Supports numbers, variables, `+ - * / %`, comparisons `< <= > >= == !=`,
 * boolean logic `&& || !`, ternary `? :`, and whitelisted math helpers
 * (`min`, `max`, `abs`, `round`, `ceil`, `floor`, `clamp`, `sqrt`).
 */
import type { DesignRule, DesignRuleEvalResult } from "./types";

type TokenKind =
  | "number"
  | "ident"
  | "op"
  | "lparen"
  | "rparen"
  | "comma"
  | "question"
  | "colon"
  | "eof";

interface Token {
  kind: TokenKind;
  value: string;
  pos: number;
}

export type ExprNode =
  | { type: "number"; value: number }
  | { type: "var"; name: string }
  | { type: "unary"; op: "+" | "-" | "!"; arg: ExprNode }
  | {
      type: "binary";
      op: "+" | "-" | "*" | "/" | "%" | "<" | "<=" | ">" | ">=" | "==" | "!=" | "&&" | "||";
      left: ExprNode;
      right: ExprNode;
    }
  | { type: "ternary"; test: ExprNode; consequent: ExprNode; alternate: ExprNode }
  | { type: "call"; fn: string; args: ExprNode[] };

const ALLOWED_FUNCTIONS: Record<string, { minArgs: number; maxArgs: number; fn: (...args: number[]) => number }> = {
  min: { minArgs: 2, maxArgs: Infinity, fn: (...a) => Math.min(...a) },
  max: { minArgs: 2, maxArgs: Infinity, fn: (...a) => Math.max(...a) },
  abs: { minArgs: 1, maxArgs: 1, fn: (x) => Math.abs(x) },
  round: { minArgs: 1, maxArgs: 1, fn: (x) => Math.round(x) },
  ceil: { minArgs: 1, maxArgs: 1, fn: (x) => Math.ceil(x) },
  floor: { minArgs: 1, maxArgs: 1, fn: (x) => Math.floor(x) },
  clamp: {
    minArgs: 3,
    maxArgs: 3,
    fn: (x, lo, hi) => (lo > hi ? Math.min(lo, Math.max(hi, x)) : Math.min(hi, Math.max(lo, x))),
  },
  sqrt: {
    minArgs: 1,
    maxArgs: 1,
    fn: (x) => {
      if (x < 0) throw new Error(`sqrt() requires a non-negative input, got ${x}`);
      return Math.sqrt(x);
    },
  },
};

const RESERVED_DISALLOWED = new Set([
  "constructor",
  "__proto__",
  "prototype",
  "globalThis",
  "window",
  "process",
  "eval",
  "Function",
  "require",
  "import",
]);

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    const start = i;
    // Two-character operators
    const two = src.slice(i, i + 2);
    if (two === "<=" || two === ">=" || two === "==" || two === "!=" || two === "&&" || two === "||") {
      tokens.push({ kind: "op", value: two, pos: start });
      i += 2;
      continue;
    }
    // Single-character operators and punctuation
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "%" || ch === "<" || ch === ">" || ch === "!") {
      tokens.push({ kind: "op", value: ch, pos: start });
      i++;
      continue;
    }
    if (ch === "(") {
      tokens.push({ kind: "lparen", value: ch, pos: start });
      i++;
      continue;
    }
    if (ch === ")") {
      tokens.push({ kind: "rparen", value: ch, pos: start });
      i++;
      continue;
    }
    if (ch === ",") {
      tokens.push({ kind: "comma", value: ch, pos: start });
      i++;
      continue;
    }
    if (ch === "?") {
      tokens.push({ kind: "question", value: ch, pos: start });
      i++;
      continue;
    }
    if (ch === ":") {
      tokens.push({ kind: "colon", value: ch, pos: start });
      i++;
      continue;
    }
    // Numbers: 123, 12.34, .5, 1e-3
    if (/[0-9]/.test(ch) || (ch === "." && i + 1 < n && /[0-9]/.test(src[i + 1]))) {
      let seenDot = false;
      while (i < n && (/[0-9]/.test(src[i]) || (src[i] === "." && !seenDot))) {
        if (src[i] === ".") seenDot = true;
        i++;
      }
      if (i < n && (src[i] === "e" || src[i] === "E")) {
        i++;
        if (i < n && (src[i] === "+" || src[i] === "-")) i++;
        if (i >= n || !/[0-9]/.test(src[i])) {
          throw new Error(`Invalid numeric exponent at position ${start}`);
        }
        while (i < n && /[0-9]/.test(src[i])) i++;
      }
      const raw = src.slice(start, i);
      if (!Number.isFinite(Number(raw))) {
        throw new Error(`Invalid number "${raw}" at position ${start}`);
      }
      tokens.push({ kind: "number", value: raw, pos: start });
      continue;
    }
    // Identifiers
    if (/[A-Za-z_]/.test(ch)) {
      while (i < n && /[A-Za-z0-9_]/.test(src[i])) i++;
      const ident = src.slice(start, i);
      if (RESERVED_DISALLOWED.has(ident)) {
        throw new Error(`Disallowed identifier "${ident}" at position ${start}`);
      }
      tokens.push({ kind: "ident", value: ident, pos: start });
      continue;
    }
    throw new Error(`Unexpected character "${ch}" at position ${start}`);
  }
  tokens.push({ kind: "eof", value: "", pos: n });
  return tokens;
}

class Parser {
  private readonly tokens: Token[];
  private idx = 0;

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private peek(): Token {
    return this.tokens[this.idx];
  }

  private consume(): Token {
    return this.tokens[this.idx++];
  }

  private matchOp(ops: readonly string[]): string | null {
    const t = this.peek();
    if (t.kind === "op" && ops.includes(t.value)) {
      this.idx++;
      return t.value;
    }
    return null;
  }

  parse(): ExprNode {
    const node = this.parseTernary();
    if (this.peek().kind !== "eof") {
      throw new Error(`Unexpected token "${this.peek().value}" at position ${this.peek().pos}`);
    }
    return node;
  }

  private parseTernary(): ExprNode {
    const test = this.parseOr();
    if (this.peek().kind === "question") {
      this.consume();
      const consequent = this.parseTernary();
      if (this.peek().kind !== "colon") {
        throw new Error(`Expected ":" in conditional expression at position ${this.peek().pos}`);
      }
      this.consume();
      const alternate = this.parseTernary();
      return { type: "ternary", test, consequent, alternate };
    }
    return test;
  }

  private parseOr(): ExprNode {
    let left = this.parseAnd();
    while (this.matchOp(["||"])) {
      const right = this.parseAnd();
      left = { type: "binary", op: "||", left, right };
    }
    return left;
  }

  private parseAnd(): ExprNode {
    let left = this.parseEquality();
    while (this.matchOp(["&&"])) {
      const right = this.parseEquality();
      left = { type: "binary", op: "&&", left, right };
    }
    return left;
  }

  private parseEquality(): ExprNode {
    let left = this.parseRelational();
    for (;;) {
      const op = this.matchOp(["==", "!="]);
      if (!op) break;
      const right = this.parseRelational();
      left = { type: "binary", op: op as "==" | "!=", left, right };
    }
    return left;
  }

  private parseRelational(): ExprNode {
    let left = this.parseAdditive();
    for (;;) {
      const op = this.matchOp(["<", "<=", ">", ">="]);
      if (!op) break;
      const right = this.parseAdditive();
      left = { type: "binary", op: op as "<" | "<=" | ">" | ">=", left, right };
    }
    return left;
  }

  private parseAdditive(): ExprNode {
    let left = this.parseMultiplicative();
    for (;;) {
      const op = this.matchOp(["+", "-"]);
      if (!op) break;
      const right = this.parseMultiplicative();
      left = { type: "binary", op: op as "+" | "-", left, right };
    }
    return left;
  }

  private parseMultiplicative(): ExprNode {
    let left = this.parseUnary();
    for (;;) {
      const op = this.matchOp(["*", "/", "%"]);
      if (!op) break;
      const right = this.parseUnary();
      left = { type: "binary", op: op as "*" | "/" | "%", left, right };
    }
    return left;
  }

  private parseUnary(): ExprNode {
    const op = this.matchOp(["+", "-", "!"]);
    if (op) {
      return { type: "unary", op: op as "+" | "-" | "!", arg: this.parseUnary() };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): ExprNode {
    const tok = this.peek();
    if (tok.kind === "number") {
      this.consume();
      return { type: "number", value: Number(tok.value) };
    }
    if (tok.kind === "ident") {
      this.consume();
      if (tok.value === "true") return { type: "number", value: 1 };
      if (tok.value === "false") return { type: "number", value: 0 };
      if (this.peek().kind === "lparen") {
        this.consume();
        const spec = ALLOWED_FUNCTIONS[tok.value];
        if (!spec) {
          throw new Error(`Unknown or disallowed function "${tok.value}" at position ${tok.pos}`);
        }
        const args: ExprNode[] = [];
        if (this.peek().kind !== "rparen") {
          for (;;) {
            args.push(this.parseTernary());
            if (this.peek().kind === "comma") {
              this.consume();
            } else {
              break;
            }
          }
        }
        if (this.peek().kind !== "rparen") {
          throw new Error(`Expected ")" after arguments to ${tok.value}() at position ${this.peek().pos}`);
        }
        this.consume();
        if (args.length < spec.minArgs || args.length > spec.maxArgs) {
          const expected =
            spec.maxArgs === Infinity
              ? `at least ${spec.minArgs}`
              : spec.minArgs === spec.maxArgs
                ? `${spec.minArgs}`
                : `${spec.minArgs}..${spec.maxArgs}`;
          throw new Error(`Function ${tok.value}() expects ${expected} argument(s), got ${args.length}`);
        }
        return { type: "call", fn: tok.value, args };
      }
      return { type: "var", name: tok.value };
    }
    if (tok.kind === "lparen") {
      this.consume();
      const expr = this.parseTernary();
      if (this.peek().kind !== "rparen") {
        throw new Error(`Expected ")" at position ${this.peek().pos}`);
      }
      this.consume();
      return expr;
    }
    throw new Error(`Unexpected token "${tok.value || "end of expression"}" at position ${tok.pos}`);
  }
}

/** Parses a rule expression into an AST, throwing on any syntax or disallowed construct. */
export function parseRuleExpr(expr: string): ExprNode {
  if (typeof expr !== "string" || !expr.trim()) {
    throw new Error("Rule expression must be a non-empty string");
  }
  const tokens = tokenize(expr);
  return new Parser(tokens).parse();
}

/** Validates a rule expression without evaluating it. */
export function validateRuleExpr(expr: string): { ok: true } | { ok: false; error: string } {
  try {
    parseRuleExpr(expr);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function evalNode(node: ExprNode, vars: Readonly<Record<string, number>>): number {
  switch (node.type) {
    case "number":
      return node.value;
    case "var": {
      if (!Object.prototype.hasOwnProperty.call(vars, node.name)) {
        throw new Error(`Unknown variable "${node.name}"`);
      }
      const v = vars[node.name];
      if (!Number.isFinite(v)) {
        throw new Error(`Variable "${node.name}" is not a finite number`);
      }
      return v;
    }
    case "unary": {
      const v = evalNode(node.arg, vars);
      if (node.op === "+") return v;
      if (node.op === "-") return -v;
      return v === 0 ? 1 : 0;
    }
    case "binary": {
      if (node.op === "&&") {
        return evalNode(node.left, vars) !== 0 && evalNode(node.right, vars) !== 0 ? 1 : 0;
      }
      if (node.op === "||") {
        return evalNode(node.left, vars) !== 0 || evalNode(node.right, vars) !== 0 ? 1 : 0;
      }
      const l = evalNode(node.left, vars);
      const r = evalNode(node.right, vars);
      switch (node.op) {
        case "+":
          return l + r;
        case "-":
          return l - r;
        case "*":
          return l * r;
        case "/":
          if (r === 0) throw new Error("Division by zero in rule expression");
          return l / r;
        case "%":
          if (r === 0) throw new Error("Modulo by zero in rule expression");
          return l % r;
        case "<":
          return l < r ? 1 : 0;
        case "<=":
          return l <= r ? 1 : 0;
        case ">":
          return l > r ? 1 : 0;
        case ">=":
          return l >= r ? 1 : 0;
        case "==":
          return Math.abs(l - r) <= 1e-12 ? 1 : 0;
        case "!=":
          return Math.abs(l - r) > 1e-12 ? 1 : 0;
      }
    }
    case "ternary":
      return evalNode(node.test, vars) !== 0
        ? evalNode(node.consequent, vars)
        : evalNode(node.alternate, vars);
    case "call": {
      const spec = ALLOWED_FUNCTIONS[node.fn];
      if (!spec) throw new Error(`Unknown function "${node.fn}"`);
      const evaluated = node.args.map((a) => evalNode(a, vars));
      const out = spec.fn(...evaluated);
      if (!Number.isFinite(out)) {
        throw new Error(`Function ${node.fn}() produced a non-finite number`);
      }
      return out;
    }
  }
}

/** Evaluates a sandboxed expression against a numeric variable map. */
export function evalRuleExpr(expr: string, vars: Readonly<Record<string, number>>): number {
  return evalNode(parseRuleExpr(expr), vars);
}

function formatMessage(template: string, vars: Readonly<Record<string, number>>): string {
  return template.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, key: string) => {
    if (!Object.prototype.hasOwnProperty.call(vars, key)) return match;
    const v = vars[key];
    return Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000);
  });
}

/**
 * Evaluates icLogic-style design rules iteratively until convergence or cycle cap.
 *
 * Rules whose `when` condition evaluates non-zero run their actions in order:
 * - `set_variable`: computes `expr` and writes `target`
 * - `clamp`: constrains `target` to `[min, max]`
 * - `warn`: emits a deduplicated warning message (supports `{var}` interpolation)
 */
export function evaluateDesignRules(
  rules: readonly DesignRule[],
  vars: Readonly<Record<string, number>>,
  options?: { maxIterations?: number },
): DesignRuleEvalResult {
  const maxIterations = Math.max(1, options?.maxIterations ?? 16);
  const current: Record<string, number> = { ...vars };
  const updates: Record<string, number> = {};
  const warnings: string[] = [];
  const warningSet = new Set<string>();
  const triggered: string[] = [];
  const triggeredSet = new Set<string>();

  const activeRules = rules.filter((r) => r.enabled !== false);
  let iterations = 0;
  let cycleCapped = false;

  for (let pass = 0; pass < maxIterations; pass++) {
    iterations = pass + 1;
    let changed = false;

    for (const rule of activeRules) {
      const condVal = evalRuleExpr(rule.when, current);
      if (condVal === 0) continue;

      if (!triggeredSet.has(rule.id)) {
        triggeredSet.add(rule.id);
        triggered.push(rule.id);
      }

      for (const action of rule.actions) {
        if (action.type === "set_variable") {
          const next = evalRuleExpr(action.expr, current);
          const prev = current[action.target];
          if (prev === undefined || Math.abs(next - prev) > 1e-9) {
            current[action.target] = next;
            updates[action.target] = next;
            changed = true;
          }
        } else if (action.type === "clamp") {
          if (!Object.prototype.hasOwnProperty.call(current, action.target)) continue;
          let next = current[action.target];
          if (action.min !== undefined && next < action.min) next = action.min;
          if (action.max !== undefined && next > action.max) next = action.max;
          if (Math.abs(next - current[action.target]) > 1e-9) {
            current[action.target] = next;
            updates[action.target] = next;
            changed = true;
          }
        } else if (action.type === "warn") {
          const msg = formatMessage(action.message, current);
          if (!warningSet.has(msg)) {
            warningSet.add(msg);
            warnings.push(msg);
          }
        }
      }
    }

    if (!changed) {
      break;
    }
    if (pass === maxIterations - 1) {
      cycleCapped = true;
      const msg = `Design rule propagation reached iteration cap (${maxIterations}); check for cyclic rules.`;
      if (!warningSet.has(msg)) {
        warningSet.add(msg);
        warnings.push(msg);
      }
    }
  }

  return {
    updates,
    values: current,
    warnings,
    triggered,
    iterations,
    cycleCapped,
  };
}
