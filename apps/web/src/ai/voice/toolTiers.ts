/**
 * Which tools a Talk session declares in full, and how it reaches the rest.
 *
 * Gemini Live re-reads the whole session for every response it makes, tool
 * declarations included, and a Component's full toolset is ~420 KB of JSON
 * (~105k tokens: create_sketch and edit_sketch alone are 61 KB each). That
 * was most of what Talk cost. So a session declares the tools people use by
 * voice in full (CORE), lists every other one by name with one line on what
 * it does, and reaches those through two tools:
 *
 * - tool_schema(names): the full declaration, exactly as it would have been
 *   declared, so the model never guesses parameters;
 * - use_tool(name, arguments): the call, run through the same checked path
 *   as a declared tool (voiceSession.ts unwraps it before anything else).
 *
 * A rarely used tool costs one extra step, and its schema enters the session
 * only when it is needed.
 *
 * What Talk shares with the Assistant and the MCP server (the compact and
 * everyday declarations, tool_schema's answer, use_tool's unwrapping) lives in
 * ai-core's toolTiers.ts and is re-exported here.
 */
import { compactDeclaration, everydaySketch, gist, SCHEMA_TOOL, SPLIT_ABOVE_CHARS, USE_TOOL } from "@graphicad/ai-core";
import type { GeminiFunctionDeclaration as FunctionDeclaration } from "./geminiSchema";

export { compactDeclaration, everydaySketch, gist, schemaResult, SCHEMA_TOOL, SPLIT_ABOVE_CHARS, unwrapUse, USE_TOOL, type Decl } from "@graphicad/ai-core";

/** Declared in full: what people ask for out loud, and what those requests read first. */
export const VOICE_CORE: ReadonlySet<string> = new Set([
  // pointing at the model
  "get_pointed", "sketch_at_mark",
  // reading the model
  "get_feature_catalog", "list_features", "get_feature", "list_bodies", "find_faces", "find_edges", "measure", "list_variables", "list_tabs",
  // changing features and variables
  "add_feature", "edit_feature", "delete_feature", "move_feature", "set_variable", "delete_variable",
  // sketches and the everyday features
  "create_sketch", "sketch_vocabulary", "add_extrude", "add_revolve", "add_fillet", "add_chamfer", "add_shell", "add_hole", "add_thread",
  "add_linear_pattern", "add_circular_pattern", "add_mirror", "add_boolean", "add_transform", "press_pull",
  // one-step shortcuts
  "create_box", "create_hole", "create_cutout", "extrude_profile", "chamfer", "fillet",
  // parts, the app, pictures
  "set_part", "set_part_properties", "set_feature_color", "list_commands", "run_command", "open_tab", "generate_image",
]);

/** Declared in a shorter form, the full declaration kept for tool_schema. */
const EVERYDAY: Record<string, (d: FunctionDeclaration) => FunctionDeclaration> = { create_sketch: everydaySketch };

const SCHEMA_DECL: FunctionDeclaration = {
  name: SCHEMA_TOOL,
  description: "The full parameters of tools listed under \"More tools\" in your instructions, before you call one with use_tool. Ask for up to 4 at once.",
  parameters: {
    type: "OBJECT",
    properties: { names: { type: "ARRAY", items: { type: "STRING" }, description: "Tool names exactly as listed" } },
    required: ["names"],
  },
  behavior: "BLOCKING",
};

const USE_DECL: FunctionDeclaration = {
  name: USE_TOOL,
  description: "Call a tool listed under \"More tools\" (get its parameters with tool_schema first). It runs exactly as if it were declared, with the same checks and the same result.",
  parameters: {
    type: "OBJECT",
    properties: {
      name: { type: "STRING", description: "The tool's name" },
      arguments: { type: "STRING", description: "Its arguments: a JSON object, as text, following its tool_schema parameters" },
    },
    required: ["name", "arguments"],
  },
  behavior: "BLOCKING",
};

export interface ToolTiers {
  /** What the session declares. */
  declared: FunctionDeclaration[];
  /** Every other tool's full declaration, by name, for tool_schema. */
  more: Map<string, FunctionDeclaration>;
  /** The "More tools" section for the system prompt; empty when nothing was held back. */
  catalogue: string;
}

/** Splits a session's declarations into those declared in full and those reached through tool_schema / use_tool. */
export function tierTools(all: FunctionDeclaration[], o: { full?: boolean } = {}): ToolTiers {
  const size = JSON.stringify(all).length;
  if (o.full || size <= SPLIT_ABOVE_CHARS) return { declared: all, more: new Map(), catalogue: "" };
  const core = all.filter((d) => VOICE_CORE.has(d.name));
  const declared = core.map((d) => compactDeclaration(EVERYDAY[d.name]?.(d) ?? d));
  const rest = all.filter((d) => !VOICE_CORE.has(d.name));
  // A tool declared in its everyday form keeps its full declaration for tool_schema.
  const fuller = core.filter((d) => EVERYDAY[d.name]);
  if (!rest.length) return { declared: all, more: new Map(), catalogue: "" };
  const catalogue = [
    "## More tools",
    "Only the common tools are declared. These are available too: call tool_schema with the names you need to get their parameters, then use_tool with name and arguments (a JSON object as text). Use one whenever it fits the request better than the declared tools; never guess its parameters.",
    ...rest.map((d) => `- ${d.name}: ${gist(d.description)}`),
  ].join("\n");
  return { declared: [...declared, SCHEMA_DECL, USE_DECL], more: new Map([...rest, ...fuller].map((d) => [d.name, d])), catalogue };
}
