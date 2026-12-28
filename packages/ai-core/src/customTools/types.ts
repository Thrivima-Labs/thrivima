/**
 * Selection-aware Custom User Tools types for GraphiCAD.
 *
 * Users and AI agents can author reusable custom CAD tools in three modes:
 * - `pipeline`: Declarative sequence of parameterized GraphiCAD tool calls with
 *   `{{param}}` and safe `{{expr: ...}}` templates plus conditional `when` guards.
 * - `graphiscript`: JavaScript/QuickJS procedural geometry script compiled to `add_script`.
 * - `ai_prompt`: Structured prompt brief resolved with live selections and parameters
 *   for the in-app AI assistant to execute or compile into a deterministic pipeline.
 */

/** Document collection key where saved custom tools live on a PartStudio tab. */
export const CUSTOM_TOOLS_COLLECTION = "custom_tools";

export type CustomToolSelectionKind =
  | "selection_face"
  | "selection_edge"
  | "selection_body"
  | "selection_plane";

export type CustomToolInputKind =
  | CustomToolSelectionKind
  | "length"
  | "angle"
  | "number"
  | "integer"
  | "boolean"
  | "enum"
  | "string";

export type CustomToolMode = "pipeline" | "graphiscript" | "ai_prompt";

export type CustomToolCreator = "user" | "ai" | "mcp" | "builtin";

export type CustomToolScriptOperation = "new" | "add" | "remove" | "intersect";

export interface CustomToolEnumOption {
  value: string;
  label: string;
}

export interface CustomToolInput {
  /** Input identifier used inside templates (`{{key}}`) and expressions (`{{expr: ...}}`). */
  key: string;
  /** Human-readable label shown in the tool form. */
  label: string;
  /** Typed input kind (selection pickers, dimensioned quantities, scalars, enums, strings). */
  kind: CustomToolInputKind;
  /** Whether a value or viewport selection is required before running (defaults to true for selection inputs). */
  required?: boolean;
  /** Default value when omitted by caller. */
  default?: number | boolean | string | readonly string[];
  min?: number;
  max?: number;
  step?: number;
  /** Optional unit label (e.g. "mm", "deg"). */
  unit?: string;
  /** Allowed choices when `kind === "enum"`. */
  options?: readonly (string | CustomToolEnumOption)[];
  /** Short helper copy displayed beneath the control. */
  description?: string;
  /** For selection inputs: accept multiple entity refs (`string[]`) instead of a single ref (`string`). */
  multi?: boolean;
}

export interface CustomToolStep {
  /** GraphiCAD tool name to invoke (e.g. "add_vent_grill", "add_screw_boss", "add_chamfer"). */
  tool: string;
  /** Parameterized arguments; string values may contain `{{key}}` and `{{expr: ...}}` templates. */
  args: Record<string, unknown>;
  /** Optional safe expression evaluated via `evalRuleExpr`; step is skipped when result is 0. */
  when?: string;
  /** Short human-readable label describing what this step performs. */
  label?: string;
}

export interface CustomToolDef {
  id: string;
  name: string;
  description: string;
  icon: string;
  category: string;
  mode: CustomToolMode;
  inputs: readonly CustomToolInput[];
  /** Ordered tool steps when `mode === "pipeline"`. */
  steps?: readonly CustomToolStep[];
  /** GraphiScript JS source when `mode === "graphiscript"`. */
  script?: string;
  /** Boolean operation for `mode === "graphiscript"` (`add_script.operation`, default `"new"`). */
  script_operation?: CustomToolScriptOperation;
  /** Prompt template when `mode === "ai_prompt"`. */
  prompt_template?: string;
  /** Whether the tool should appear pinned in the quick-access Studio toolbar. */
  pinned?: boolean;
  created_by?: CustomToolCreator;
  version?: string;
}

/** Live 3D viewport selection state passed into `resolveCustomToolPlan`. */
export interface SelectionContext {
  faces?: readonly string[];
  edges?: readonly string[];
  bodies?: readonly string[];
  planes?: readonly string[];
}

export interface CustomToolResolvedStep {
  tool: string;
  args: Record<string, unknown>;
  label?: string;
}

export interface CustomToolValidationIssue {
  path: string;
  message: string;
}

export interface CustomToolValidationResult {
  ok: boolean;
  issues: CustomToolValidationIssue[];
}

export interface CustomToolPlanResult {
  ok: boolean;
  toolId: string;
  toolName: string;
  mode: CustomToolMode;
  steps: CustomToolResolvedStep[];
  resolvedInputs: Record<string, unknown>;
  /** Populated when `mode === "ai_prompt"` with the resolved execution brief. */
  aiPrompt?: string;
  warnings: string[];
  errors: string[];
}

export interface CustomToolSummary {
  id: string;
  name: string;
  description: string;
  icon: string;
  category: string;
  mode: CustomToolMode;
  pinned: boolean;
  created_by: CustomToolCreator;
  version: string;
  source: "builtin" | "document" | "local";
  inputCount: number;
  selectionKinds: CustomToolSelectionKind[];
}
