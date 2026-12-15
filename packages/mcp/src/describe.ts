/**
 * `--describe <tool>` and `--list-tools --schemas`: a tool's contract from the
 * command line, without connecting an MCP client. The schema printed is the
 * one `tools/list` sends (aliases included), and the example call is built
 * from it: its required arguments, plus `tab` where the tool has one so the
 * canonical spelling is what an agent copies. `describe.test.ts` checks every
 * tool's example against its own validator, so an example cannot drift.
 */
import { didYouMean, type JsonSchema, type ToolDef } from "@graphicad/ai-core";

/** A value `s` accepts; `name` makes placeholder strings readable ("<document_id>"). */
function exampleValue(s: JsonSchema, name: string): unknown {
  if (s.const !== undefined) return s.const;
  if (s.default !== undefined) return s.default;
  if (s.enum?.length) return s.enum[0];
  const alt = s.oneOf?.[0] ?? s.anyOf?.[0];
  if (alt) return exampleValue({ ...alt, description: alt.description ?? s.description }, name);
  const type = Array.isArray(s.type) ? s.type[0] : s.type;
  switch (type) {
    case "integer":
    case "number": {
      const lo = s.minimum ?? (s.exclusiveMinimum !== undefined ? s.exclusiveMinimum + 1 : undefined);
      const v = lo !== undefined ? Math.max(lo, Math.min(10, s.maximum ?? 10)) : Math.min(10, s.maximum ?? 10);
      return type === "integer" ? Math.ceil(v) : v;
    }
    case "boolean":
      return true;
    case "array": {
      const n = Math.max(1, s.minItems ?? 1);
      return Array.from({ length: n }, () => (s.items ? exampleValue(s.items, name) : "x"));
    }
    case "object": {
      const o: Record<string, unknown> = {};
      for (const k of s.required ?? []) o[k] = exampleValue(s.properties?.[k] ?? {}, k);
      return o;
    }
    default:
      if (s.pattern) return patternExample(s.pattern);
      // Long enough for minLength (hashes need 8), still readable as a placeholder.
      return `<${name.padEnd(Math.max(0, (s.minLength ?? 0) - 2), "_")}>`;
  }
}

/** The simple patterns the catalogue uses: ids, hex colours. Anything else gets a placeholder the pattern accepts if it can. */
function patternExample(pattern: string): string {
  for (const guess of ["example_1", "#336699", "a1", "1"]) if (new RegExp(pattern).test(guess)) return guess;
  return "<value>";
}

/** What `tab` names in this tool, for a readable example value. */
function tabExample(s: JsonSchema): string {
  const d = s.description ?? "";
  const first = ["Component", "Assembly", "Drawing", "BOM", "Manufacture", "OpenSCAD"].map((k) => [k, d.indexOf(k)] as const).filter(([, i]) => i >= 0).sort((a, b) => a[1] - b[1])[0];
  return `${first?.[0] ?? "Component"} 1`;
}

/**
 * The arguments of a minimal, valid call: the required ones, and `tab` when
 * the tool takes it; a tool's own worked example (`example`) fills in real
 * values over those placeholders.
 */
export function exampleArgs(t: Pick<ToolDef, "parameters" | "example">): Record<string, unknown> {
  const props = t.parameters.properties ?? {};
  const args: Record<string, unknown> = {};
  for (const k of t.parameters.required ?? []) args[k] = exampleValue(props[k] ?? {}, k);
  if (props.tab && args.tab === undefined) args.tab = props.tab.pattern ? patternExample(props.tab.pattern) : tabExample(props.tab);
  return { ...args, ...(t.example ?? {}) };
}

/** One line: the MCP `tools/call` params for the example. */
export function exampleCall(t: Pick<ToolDef, "name" | "parameters" | "example">): string {
  return JSON.stringify({ name: t.name, arguments: exampleArgs(t) });
}

const access = (t: ToolDef) => (t.mutates ? (t.destructive ? "destructive" : "changes") : "read-only");

/** The full contract of one tool, for a terminal: description, schema, example. */
export function describeTool(t: ToolDef): string {
  return [
    `## ${t.name} (${access(t)})`,
    "",
    t.description,
    "",
    ...(t.help ? [t.help, ""] : []),
    "input schema:",
    JSON.stringify(t.parameters, null, 2),
    "",
    t.example ? "worked example:" : "example call:",
    exampleCall(t),
    "",
  ].join("\n");
}

/** `--describe a,b`: each named tool, or an error naming the closest one. */
export function describeTools(tools: readonly ToolDef[], names: string[]): { ok: true; text: string } | { ok: false; error: string } {
  const out: string[] = [];
  for (const n of names) {
    const t = tools.find((x) => x.name === n);
    if (!t) {
      const hint = didYouMean(n, tools.map((x) => x.name));
      return { ok: false, error: `There is no tool ${JSON.stringify(n)}${hint ? `; did you mean ${JSON.stringify(hint)}?` : ""} (--list-tools lists them).` };
    }
    out.push(describeTool(t));
  }
  return { ok: true, text: out.join("\n") };
}
