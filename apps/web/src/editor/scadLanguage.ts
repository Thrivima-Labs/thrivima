import { StreamLanguage, type StreamParser } from "@codemirror/language";
import type { CompletionContext, CompletionResult } from "@codemirror/autocomplete";

const KEYWORDS = new Set(["module", "function", "if", "else", "for", "let", "each", "use", "include", "intersection_for", "assert", "echo"]);
const ATOMS = new Set(["true", "false", "undef", "PI"]);
export const BUILTIN_MODULES = [
  "cube", "sphere", "cylinder", "polyhedron", "square", "circle", "polygon", "text",
  "translate", "rotate", "scale", "mirror", "multmatrix", "color", "resize", "offset",
  "hull", "minkowski", "union", "difference", "intersection", "render", "children",
  "linear_extrude", "rotate_extrude", "projection", "import", "surface",
];
export const BUILTIN_FUNCTIONS = [
  "abs", "sign", "sin", "cos", "tan", "asin", "acos", "atan", "atan2", "floor", "ceil", "round",
  "ln", "log", "exp", "pow", "sqrt", "min", "max", "norm", "cross", "len", "concat", "lookup",
  "str", "chr", "ord", "search", "rands", "version", "version_num", "is_undef", "is_bool",
  "is_num", "is_string", "is_list", "is_function",
];
const MODULE_SET = new Set(BUILTIN_MODULES);
const FUNCTION_SET = new Set(BUILTIN_FUNCTIONS);

interface State {
  inComment: boolean;
}

const parser: StreamParser<State> = {
  name: "openscad",
  startState: () => ({ inComment: false }),
  token(stream, state) {
    if (state.inComment) {
      if (stream.skipTo("*/")) {
        stream.match("*/");
        state.inComment = false;
      } else stream.skipToEnd();
      return "comment";
    }
    if (stream.eatSpace()) return null;
    if (stream.match("//")) {
      stream.skipToEnd();
      return "comment";
    }
    if (stream.match("/*")) {
      state.inComment = true;
      return "comment";
    }
    if (stream.match(/^"(?:[^"\\]|\\.)*"?/)) return "string";
    if (stream.match(/^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/)) return "number";
    if (stream.match(/^\$[A-Za-z_]\w*/)) return "special";
    if (stream.match(/^[A-Za-z_]\w*/)) {
      const w = stream.current();
      if (KEYWORDS.has(w)) return "keyword";
      if (ATOMS.has(w)) return "atom";
      if (MODULE_SET.has(w)) return "typeName";
      if (FUNCTION_SET.has(w)) return "function";
      return "variableName";
    }
    if (stream.match(/^[<>!=]=|^&&|^\|\||^[-+*/%^<>=!?:#]/)) return "operator";
    stream.next();
    return null;
  },
  languageData: { commentTokens: { line: "//", block: { open: "/*", close: "*/" } } },
};

export const openscad = StreamLanguage.define(parser);

const SNIPPETS: Record<string, string> = {
  cube: "cube([10, 10, 10], center = false);",
  sphere: "sphere(r = 5);",
  cylinder: "cylinder(h = 10, r = 5);",
  translate: "translate([0, 0, 0])",
  rotate: "rotate([0, 0, 0])",
  linear_extrude: "linear_extrude(height = 10)",
  rotate_extrude: "rotate_extrude(angle = 360)",
  difference: "difference() {\n  \n}",
};

export function scadCompletions(ctx: CompletionContext): CompletionResult | null {
  const word = ctx.matchBefore(/\$?\w*/);
  if (!word || (word.from === word.to && !ctx.explicit)) return null;
  return {
    from: word.from,
    options: [
      ...BUILTIN_MODULES.map((m) => ({ label: m, type: "class", detail: "module", apply: SNIPPETS[m] ?? m })),
      ...BUILTIN_FUNCTIONS.map((f) => ({ label: f, type: "function", detail: "function" })),
      ...[...KEYWORDS].map((k) => ({ label: k, type: "keyword" })),
      ...["$fn", "$fa", "$fs", "$t", "$preview", "$children"].map((s) => ({ label: s, type: "variable", detail: "special" })),
    ],
  };
}
