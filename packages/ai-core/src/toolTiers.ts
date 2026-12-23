/**
 * Tool tiers: what a client declares to its model in full, and how the model
 * reaches the rest. Every model step resends the whole tool list, and the
 * full list is hundreds of kilobytes of JSON Schema, so Talk
 * (apps/web/src/ai/voice/toolTiers.ts), the Assistant
 * (apps/web/src/ai/agent/tiers.ts) and the MCP server's everyday mode
 * (packages/mcp/src/tiers.ts) each declare a core set in a compact form and
 * reach every other tool through two tools:
 *
 * - tool_schema(names): the full declaration, exactly as it would have been
 *   declared, so the model never guesses parameters;
 * - use_tool(name, arguments): the call, run through the same checked path
 *   as a declared tool.
 *
 * This file holds what the three share; each surface keeps its own core set
 * and its own way of listing the other tools.
 */
import type { JsonSchema } from "./schema";

/** A tool declaration in any shape a surface sends: Gemini Live's, or the JSON Schema one. */
export interface Decl {
  name: string;
  description?: string;
  parameters?: unknown;
}

/**
 * A declaration with each description that repeats inside it (3 times or more) said once, in the tool's
 * own description, with the fields it applies to: create_sketch says "[x, y] on the sketch plane, in the
 * document unit" 52 times. Nothing is lost; the model reads it once instead of on every field. Only for
 * what is declared: the engine validates every call against the full schema regardless.
 */
export function compactDeclaration<D extends Decl>(d: D, min = 3): D {
  const uses = new Map<string, Set<string>>();
  const count = new Map<string, number>();
  const visit = (o: unknown, key: string, fn: (node: Record<string, unknown>, key: string) => void) => {
    if (Array.isArray(o)) return o.forEach((x) => visit(x, key, fn));
    if (!o || typeof o !== "object") return;
    const node = o as Record<string, unknown>;
    fn(node, key);
    for (const [k, v] of Object.entries(node)) {
      if (k === "properties" && v && typeof v === "object") for (const [pk, pv] of Object.entries(v)) visit(pv, pk, fn);
      else if (k !== "description") visit(v, key, fn);
    }
  };
  visit(d.parameters, "", (node, key) => {
    if (typeof node.description !== "string" || !key) return;
    count.set(node.description, (count.get(node.description) ?? 0) + 1);
    if (!uses.has(node.description)) uses.set(node.description, new Set());
    uses.get(node.description)!.add(key);
  });
  const shared = [...count].filter(([text, n]) => n >= min && text.length > 12).map(([text]) => text);
  if (!shared.length) return d;
  const drop = new Set(shared);
  const parameters = structuredClone(d.parameters) as D["parameters"];
  visit(parameters, "", (node, key) => {
    if (key && typeof node.description === "string" && drop.has(node.description)) delete node.description;
  });
  const notes = shared.map((text) => `- ${[...uses.get(text)!].sort().join(", ")}: ${text}`);
  return { ...d, description: `${d.description}\nFields that mean the same wherever they appear:\n${notes.join("\n")}`, parameters };
}

/** The sketch shapes and operations people ask for most; create_sketch's other 19 shapes, 17 operations and its constraints are one tool_schema away. */
const SKETCH_SHAPES = new Set(["point", "line", "circle", "arc", "rectangle", "rounded_rectangle", "slot", "polygon", "polyline", "bolt_circle"]);
const SKETCH_OPERATIONS = new Set(["linear_pattern", "circular_pattern", "offset", "mirror"]);

type Node = Record<string, unknown> & { properties?: Record<string, Node>; items?: Node; anyOf?: Node[]; required?: string[] };
// Gemini's schema says a variant's kind as a one-value enum; JSON Schema as const.
const kindOf = (n: Node) => {
  const t = n.properties?.type as Node | undefined;
  return (t?.const as string | undefined) ?? (t?.enum as string[] | undefined)?.[0];
};

/**
 * create_sketch as Talk declares it: the everyday shapes and operations, no constraints. A strict subset
 * of the real schema, so every call it allows is a valid call; for anything else the description sends
 * the model to tool_schema, which gives the full declaration, and use_tool, which runs the same tool.
 * `also`: more shapes a surface wants declared.
 */
export function everydaySketch<D extends Decl>(d: D, also: readonly string[] = []): D {
  const parameters = structuredClone(d.parameters) as Node | undefined;
  const props = parameters?.properties;
  if (!parameters || !props) return d;
  const keep = (list: Node | undefined, names: Set<string>) => {
    const items = list?.items;
    if (items?.anyOf) items.anyOf = items.anyOf.filter((v) => names.has(kindOf(v) ?? ""));
  };
  keep(props.entities, new Set([...SKETCH_SHAPES, ...also]));
  keep(props.operations, SKETCH_OPERATIONS);
  delete props.constraints;
  if (parameters.required) parameters.required = parameters.required.filter((r) => r !== "constraints");
  const note = `Declared here with the everyday shapes (${[...SKETCH_SHAPES].join(", ")}) and operations (${[...SKETCH_OPERATIONS].join(", ")}). For any other shape (ellipse, spline, conic, 3-point or tangent arcs and circles, text, airfoil, SVG, equation curves…), constraints or other operations: call tool_schema with ["create_sketch"] for the full parameters, then call it through use_tool.`;
  return { ...d, description: `${d.description}\n${note}`, parameters: parameters as D["parameters"] };
}

/** edit_sketch in its everyday form: the same everyday shapes and operations as create_sketch, under its own field names. */
export function everydayEditSketch<D extends Decl>(d: D): D {
  const params = d.parameters as Node | undefined;
  const props = params?.properties;
  if (!params || !props) return d;
  // Run the create_sketch filter over a stand-in with create_sketch's field names, then put them back.
  const standIn = { ...d, parameters: { ...params, properties: { entities: props.add_entities, operations: props.add_operations } } };
  const e = everydaySketch(standIn as D);
  const ep = (e.parameters as Node).properties ?? {};
  const properties = { ...props };
  if (props.add_entities) properties.add_entities = ep.entities as Node;
  if (props.add_operations) properties.add_operations = ep.operations as Node;
  const note = `Declared here with the everyday shapes and operations, as create_sketch. Other shapes, operations and constraints are accepted too (add_constraints is declared in full): call tool_schema with ["edit_sketch"] for their fields, then call edit_sketch with them.`;
  return { ...d, description: `${d.description}\n${note}`, parameters: { ...params, properties } as D["parameters"] };
}

/**
 * create_sketch's everyday form with its constraints kept, and a note saying the full one can be called
 * directly (the engine checks the full schema): what the text Assistant and the MCP server declare, since
 * parametric sketches lean on constraints and they are small once compacted.
 */
export function everydayCreateSketch<D extends Decl>(d: D): D {
  const full = d.parameters as Node | undefined;
  const e = everydaySketch(d);
  const ep = e.parameters as Node | undefined;
  if (full?.properties?.constraints && ep?.properties) {
    ep.properties.constraints = full.properties.constraints;
    if (full.required?.includes("constraints") && ep.required && !ep.required.includes("constraints")) ep.required.push("constraints");
  }
  const description = (e.description ?? "").replace(/For any other shape[\s\S]*$/, "For any other shape (ellipse, spline, conic, 3-point or tangent arcs and circles, text, airfoil, SVG, equation curves…) or operation (trim, extend, split, transform…): call tool_schema with [\"create_sketch\"] for its fields, then call create_sketch with them directly.");
  return { ...e, description };
}

/** Below this much declared JSON a surface declares everything: the split only pays on big toolsets. */
export const SPLIT_ABOVE_CHARS = 80_000;

export const SCHEMA_TOOL = "tool_schema";
export const USE_TOOL = "use_tool";

/** A tool's description cut to its first sentence, for a one-line listing. */
export function gist(description: string | undefined, max = 90): string {
  const d = (description ?? "").replace(/\s+/g, " ").trim();
  const first = d.match(/^.*?[.:;](\s|$)/)?.[0].trim().replace(/[.:;]$/, "") ?? d;
  return first.length > max ? `${first.slice(0, max - 1).trimEnd()}…` : first;
}

/** "name(a, b, c?, d?, …)": required parameters first, then up to `maxOptional` optional ones marked "?". */
export function signature(d: Decl, maxOptional = 5): string {
  const p = d.parameters as { properties?: Record<string, unknown>; required?: string[] } | undefined;
  const names = Object.keys(p?.properties ?? {});
  const req = names.filter((n) => p?.required?.includes(n));
  const opt = names.filter((n) => !p?.required?.includes(n));
  const shown = [...req, ...opt.slice(0, maxOptional).map((n) => `${n}?`)];
  if (opt.length > maxOptional) shown.push("…");
  return `${d.name}(${shown.join(", ")})`;
}

/** The tool_schema result: each asked-for tool's full declaration, or what it might have meant. */
export function schemaResult(more: ReadonlyMap<string, Decl>, declared: ReadonlySet<string>, args: Record<string, unknown>): Record<string, unknown> {
  // names, or the spellings models guess for it (agents sent `tools` and `name` in the MCP benchmark).
  const asked = args.names ?? args.tools ?? args.name ?? args.tool;
  const names = (Array.isArray(asked) ? asked : typeof asked === "string" ? [asked] : []).map(String).slice(0, 4);
  if (!names.length) return { ok: false, error: "Give names: the tools you want, as listed under More tools." };
  const tools: { name: string; description?: string; parameters?: JsonSchema }[] = [];
  const notes: string[] = [];
  for (const n of names) {
    const d = more.get(n);
    // A tool declared in a shorter form (create_sketch) gives its full declaration here.
    if (d) tools.push({ name: d.name, description: d.description, parameters: d.parameters as JsonSchema });
    else if (declared.has(n)) notes.push(`${n} is declared already: call it directly.`);
    else {
      const near = [...more.keys()].filter((k) => k.includes(n.replace(/^add_/, "")) || n.includes(k.replace(/^add_/, ""))).slice(0, 5);
      notes.push(`${n} is not a tool here.${near.length ? ` Did you mean ${near.join(", ")}?` : ""}`);
    }
  }
  return { ok: tools.length > 0, tools, ...(notes.length ? { notes } : {}), ...(tools.length ? { next: "Call use_tool with name and arguments (a JSON object as text)." } : { error: notes.join(" ") }) };
}

/** A use_tool call as the call it stands for, or why it is not one. */
export function unwrapUse(args: Record<string, unknown>): { name: string; args: Record<string, unknown> } | { error: string } {
  const name = typeof args.name === "string" ? args.name.trim() : "";
  if (!name) return { error: "use_tool needs name: the tool to call." };
  if (name === USE_TOOL || name === SCHEMA_TOOL) return { error: `${name} cannot be called through use_tool.` };
  let parsed: unknown = args.arguments ?? {};
  if (typeof parsed === "string") {
    try {
      parsed = parsed.trim() ? JSON.parse(parsed) : {};
    } catch {
      return { error: "arguments is not valid JSON: give the tool's arguments as a JSON object, as text." };
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { error: "arguments must be a JSON object." };
  return { name, args: parsed as Record<string, unknown> };
}
