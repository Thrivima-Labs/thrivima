/**
 * Which tools one Assistant request declares in full, and how it reaches the
 * rest. Every model step resends the whole tool list, and a Component's full
 * list is 251 tools, ~517 KB of JSON Schema (~130k tokens; create_sketch and
 * edit_sketch are 62 KB each). That was about three quarters of every step's
 * input. So, as Talk does (voice/toolTiers.ts):
 *
 * - The tools most requests use are declared in full, their repeated field
 *   descriptions said once (compactDeclaration), and the two sketch tools in
 *   their everyday form: the common shapes and operations declared, every
 *   other one still accepted (the engine validates against the full schema)
 *   and one tool_schema call away.
 * - Every other tool is one line in the system prompt: its name, its
 *   parameters (required ones first) and what it does, so the model can pick
 *   it without reading its schema.
 * - tool_schema gives any tool's full declaration; use_tool calls a listed
 *   tool through the same checked path as a declared one. A use_tool call
 *   whose arguments do not fit gets the schema back with the error, so a
 *   guess costs one step at most.
 *
 * The declared list and the system prompt are the same on every step of a
 * request and between requests: providers cache a repeated prefix (Gemini
 * implicitly, Claude through the proxy's cache_control), so a stable prefix
 * is billed at the cached rate after the first step.
 *
 * An everyday request (everyday.ts: a phone's new or small design) declares
 * a smaller set still, with every other tool listed by name alone.
 */
import type { JsonSchema, ToolResult } from "@graphicad/ai-core";
import { compactDeclaration, everydayCreateSketch, everydayEditSketch, gist, schemaResult, SCHEMA_TOOL, signature, unwrapUse, USE_TOOL, type Decl } from "@graphicad/ai-core";

// The sketch tools' everyday forms and the one-line signature are shared with the MCP server (ai-core's toolTiers.ts).
export { everydayEditSketch, SCHEMA_TOOL, signature, USE_TOOL };
import { everydayCatalogue, everydayTool, EVERYDAY_TOOLS } from "./everyday";

export interface FunctionTool {
  type: "function";
  function: { name: string; description: string; parameters: JsonSchema };
}

/**
 * Declared in full in every request: reading the model, the everyday
 * features and sketches, parts, variables and the app's commands; ~35
 * tools, the size the providers advise (Google 10–20 active, OpenAI under
 * 20, Anthropic: selection degrades past 30–50). Anything else is one
 * tool_schema away. A workspace with a small toolset (an assembly's 41
 * tools, ~48 KB) declares everything.
 */
export const ASSISTANT_CORE: ReadonlySet<string> = new Set([
  // reading and verifying the model
  "get_feature_catalog", "list_features", "get_feature", "list_bodies", "find_faces", "find_edges", "measure", "list_variables", "verify_geometry",
  // changing features and variables
  "add_feature", "edit_feature", "delete_feature", "move_feature", "set_variable", "set_variables",
  // sketches
  "create_sketch", "edit_sketch", "sketch_vocabulary",
  // the everyday features
  "add_extrude", "add_revolve", "add_sweep", "add_loft", "deform", "inspect_face_uv", "add_fillet", "add_chamfer", "add_shell", "add_hole", "add_thread",
  "add_linear_pattern", "add_circular_pattern", "add_mirror", "add_boolean", "add_transform", "add_plane",
  // one-step shortcuts (ai/tools.ts), parts, visual self-inspection, and the app
  "create_box", "create_hole", "set_part", "inspect_design_views", "list_commands", "run_command", "open_tab", "work_in_component",
]);

/** Below this much declared JSON a request declares everything: the split only pays on big toolsets. */
export const SPLIT_ABOVE_CHARS = 80_000;

/** Declared in a shorter form; the full declaration stays for tool_schema. */
const EVERYDAY: Record<string, <D extends Decl>(d: D) => D> = { create_sketch: everydayCreateSketch, edit_sketch: everydayEditSketch };

const SCHEMA_FN: FunctionTool = {
  type: "function",
  function: {
    name: SCHEMA_TOOL,
    description: 'The full parameters of tools listed under "More tools" in your instructions (or the full create_sketch / edit_sketch). Ask for up to 4 at once.',
    parameters: { type: "object", properties: { names: { type: "array", items: { type: "string" }, description: "Tool names exactly as listed" } }, required: ["names"], additionalProperties: false },
  },
};

const USE_FN: FunctionTool = {
  type: "function",
  function: {
    name: USE_TOOL,
    description: 'Call a tool listed under "More tools". It runs exactly as if it were declared: the same checks, the same result. Its parameters are in its line; call tool_schema first when you are not sure of a parameter\'s form. If the arguments do not fit, the error comes with its full parameters.',
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "The tool's name" },
        arguments: { type: "string", description: "Its arguments: one JSON object, as text" },
      },
      required: ["name", "arguments"],
      additionalProperties: false,
    },
  },
};

export interface AgentTiers {
  /** What every step of the request declares. */
  tools: FunctionTool[];
  /** The "More tools" section for the system prompt; empty when everything is declared. */
  catalogue: string;
  /** Full declarations by name for tool_schema: the listed tools and the sketch tools' full forms. */
  more: Map<string, Decl>;
  /** Names declared directly (callable without use_tool). */
  declared: Set<string>;
}

/** Splits a request's tools into those declared in full and those reached through tool_schema / use_tool. */
export function tierAgentTools(all: readonly FunctionTool[], o: { full?: boolean; core?: ReadonlySet<string>; everyday?: boolean } = {}): AgentTiers {
  const declaredAll = (): AgentTiers => ({ tools: [...all], catalogue: "", more: new Map(), declared: new Set(all.map((t) => t.function.name)) });
  if (o.full || JSON.stringify(all).length <= SPLIT_ABOVE_CHARS) return declaredAll();
  if (o.everyday) {
    const mine = all.filter((t) => EVERYDAY_TOOLS.has(t.function.name));
    const others = all.filter((t) => !EVERYDAY_TOOLS.has(t.function.name)).map((t) => t.function.name);
    return {
      tools: [...mine.map(everydayTool), SCHEMA_FN, USE_FN],
      catalogue: everydayCatalogue(others),
      // A declared tool shows its everyday fields; tool_schema gives the rest of it.
      more: new Map(all.map((t) => [t.function.name, t.function as Decl])),
      declared: new Set(mine.map((t) => t.function.name)),
    };
  }
  const core = o.core ?? ASSISTANT_CORE;
  const inCore = all.filter((t) => core.has(t.function.name));
  const rest = all.filter((t) => !core.has(t.function.name));
  if (!rest.length) return declaredAll();
  const tools: FunctionTool[] = inCore.map((t) => {
    const f = t.function;
    return { type: "function", function: compactDeclaration(EVERYDAY[f.name]?.(f) ?? f) };
  });
  const fuller = inCore.filter((t) => EVERYDAY[t.function.name]).map((t) => t.function);
  const catalogue = [
    "## More tools",
    "Only the common tools are declared. Every tool below is available too, through use_tool (name, and its arguments as one JSON object in text). Each line gives its parameters (? = optional) and what it does; call tool_schema with its name first when you are not sure of a parameter's form. Use one whenever it fits the request better than a declared tool; never guess a ref or id.",
    ...rest.map((t) => `- ${signature(t.function)}: ${gist(t.function.description, 110)}`),
  ].join("\n");
  return {
    tools: [...tools, SCHEMA_FN, USE_FN],
    catalogue,
    more: new Map([...rest.map((t) => t.function), ...fuller].map((d) => [d.name, d as Decl])),
    declared: new Set(tools.map((t) => t.function.name)),
  };
}

export type Dispatch =
  /** tool_schema, or a use_tool that is not a call: answered here, no tool runs. */
  | { kind: "answer"; result: ToolResult }
  /** A call to run: the tool it names and its arguments. */
  | { kind: "call"; name: string; args: unknown; viaUse: boolean };

/** What a model's tool call stands for. */
export function dispatch(t: AgentTiers, name: string, rawArgs: string): Dispatch {
  if (name !== SCHEMA_TOOL && name !== USE_TOOL) return { kind: "call", name, args: rawArgs, viaUse: false };
  let args: Record<string, unknown> = {};
  try {
    const v = rawArgs.trim() ? JSON.parse(rawArgs) : {};
    if (v && typeof v === "object" && !Array.isArray(v)) args = v as Record<string, unknown>;
  } catch {
    return { kind: "answer", result: { ok: false, error: `The ${name} arguments are not valid JSON. Send one JSON object.` } };
  }
  if (name === SCHEMA_TOOL) return { kind: "answer", result: schemaResult(t.more, t.declared, args) as ToolResult };
  const u = unwrapUse(args);
  if ("error" in u) return { kind: "answer", result: { ok: false, error: u.error } };
  return { kind: "call", name: u.name, args: u.args, viaUse: true };
}

/**
 * A listed tool's call that did not pass its checks comes back with the
 * tool's full parameters, once per request, so the model fixes it in one step.
 */
export function withSchemaOnMisfit(t: AgentTiers, name: string, result: ToolResult, shown: Set<string>): ToolResult {
  if (result.ok || shown.has(name) || t.declared.has(name)) return result;
  const d = t.more.get(name);
  if (!d || !/was not run|not valid JSON|must be a JSON object/.test(String(result.error ?? ""))) return result;
  shown.add(name);
  return { ...result, parameters: d.parameters as JsonSchema, next: `These are ${name}'s full parameters: call use_tool again with arguments that fit them.` };
}
