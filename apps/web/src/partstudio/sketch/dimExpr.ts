/**
 * What the dimension editor shows about the text typed in it (plan 4.7 M3
 * task 10): the value an expression evaluates to, the variables that drive
 * it (shown with Σ), and the variables that complete the word being typed.
 * Variables may be written `#width`, as the variable table names them; the
 * `#` is dropped before evaluating, so the stored expression is what the
 * server's regeneration reads.
 */
export interface DimExprInfo {
  /** "= 84.00 mm" when the text is more than a plain number and evaluates; null otherwise. */
  evaluated: string | null;
  /** Variables the text uses, in the order they appear. */
  vars: string[];
  /** Variables that complete the word at the end of the text, with their values. */
  suggestions: { name: string; value: string }[];
}

const WORD = /#?([A-Za-z_][A-Za-z0-9_]*)$/;

/** `#width * 2` → `width * 2`. */
export const withoutHashes = (text: string): string => text.replace(/#(?=[A-Za-z_])/g, "");

const isPlainNumber = (t: string) => /^\s*[-+]?(\d+\.?\d*|\.\d+)(\s*(mm|°|deg))?\s*$/.test(t);

export function describeDimText(
  text: string,
  variables: Record<string, string>,
  evaluate: (expr: string) => number | null,
  format: (v: number) => string,
): DimExprInfo {
  const plain = withoutHashes(text);
  const names = Object.keys(variables);
  const vars = names
    .map((n) => ({ n, at: plain.search(new RegExp(`\\b${escape(n)}\\b`)) }))
    .filter((x) => x.at >= 0)
    .sort((a, b) => a.at - b.at)
    .map((x) => x.n);
  let evaluated: string | null = null;
  if (plain.trim() && !isPlainNumber(plain)) {
    const v = evaluate(plain.trim().replace(/°/g, " deg"));
    if (v != null && Number.isFinite(v)) evaluated = `= ${format(v)}`;
  }
  const word = text.match(WORD);
  const hash = /#$/.test(text);
  let suggestions: DimExprInfo["suggestions"] = [];
  if (hash || word) {
    const prefix = hash ? "" : word![1].toLowerCase();
    // A bare word with no '#' is only a completion once it is not a whole name already.
    const typedHash = hash || word![0].startsWith("#");
    suggestions = names
      .filter((n) => n.toLowerCase().startsWith(prefix) && (typedHash || n.toLowerCase() !== prefix))
      .slice(0, 6)
      .map((name) => {
        const v = evaluate(name);
        return { name, value: v == null ? variables[name] : format(v) };
      });
  }
  return { evaluated, vars, suggestions };
}

/** `text` with the word being typed replaced by variable `name`. */
export function completeVariable(text: string, name: string): string {
  if (/#$/.test(text)) return `${text}${name}`;
  const m = text.match(WORD);
  // Written the way it was started: "#wi" completes to "#width", "wi" to "width".
  return m ? `${text.slice(0, text.length - m[0].length)}${m[0].startsWith("#") ? "#" : ""}${name}` : `${text}${name}`;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
