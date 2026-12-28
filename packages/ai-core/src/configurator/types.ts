/**
 * Parametric Configurator / Plugin SDK types and icLogic design-rule types.
 *
 * Configurators compile typed user parameters + design rules into a
 * `ConfiguratorPlan` consisting of parametric variables and standard GraphiCAD
 * tool calls (`set_variables`, `create_sketch`, `add_extrude`, `add_hole`,
 * `add_fillet`, `add_shell`, etc.) so both MCP agents and the Web UI produce
 * clean, fully editable parametric feature trees.
 */

export type ConfiguratorParamType = "number" | "integer" | "boolean" | "enum" | "string";

export interface ConfiguratorEnumOption {
  value: string;
  label: string;
}

export interface ConfiguratorParam {
  /** Parameter identifier (also used as variable/rule key). */
  name: string;
  type: ConfiguratorParamType;
  label: string;
  description?: string;
  group?: string;
  unit?: string;
  default: number | boolean | string;
  min?: number;
  max?: number;
  step?: number;
  /** Allowed values when `type === "enum"`. */
  options?: readonly (string | ConfiguratorEnumOption)[];
}

export type DesignRuleAction =
  | { type: "set_variable"; target: string; expr: string }
  | { type: "warn"; message: string }
  | { type: "clamp"; target: string; min?: number; max?: number };

export interface DesignRule {
  id: string;
  name: string;
  description?: string;
  /** Safe boolean/comparison expression evaluated against numeric variables (e.g. "width_mm > 150"). */
  when: string;
  actions: readonly DesignRuleAction[];
  /** Defaults to true when omitted. */
  enabled?: boolean;
}

export interface ConfiguratorStep {
  /** GraphiCAD tool name (e.g. "set_variables", "create_sketch", "add_extrude"). */
  tool: string;
  /** Validated tool arguments. */
  args: Record<string, unknown>;
  /** Short human-readable description of what this step builds. */
  note?: string;
}

export interface ConfiguratorPlan {
  configuratorId: string;
  configuratorName: string;
  /** Parametric variable expressions (name -> expression string, e.g. "42 mm"). */
  variables: Record<string, string>;
  /** Ordered GraphiCAD tool calls to execute in a Component. */
  steps: ConfiguratorStep[];
  /** Human-readable summary of the generated design. */
  summary: string;
  /** Engineering or manufacturing warnings emitted by the generator or design rules. */
  warnings: string[];
  /** IDs of design rules that triggered during plan generation. */
  appliedRules?: string[];
  /** Optional structured output such as woodworking cut lists or grid metrics. */
  metadata?: Record<string, unknown>;
}

export type ConfiguratorValues = Record<string, number | boolean | string>;

export interface ConfiguratorGenerateOptions {
  /** Optional variable/feature name prefix to avoid collisions in an existing Component. */
  prefix?: string;
  /** Base sketch plane reference (default "plane:top"). */
  plane?: string;
}

export interface ConfiguratorSpec {
  id: string;
  name: string;
  category: string;
  version: string;
  description: string;
  tags?: readonly string[];
  params: readonly ConfiguratorParam[];
  rules?: readonly DesignRule[];
  generate(values: ConfiguratorValues, options?: ConfiguratorGenerateOptions): ConfiguratorPlan;
}

/**
 * JSON-serializable custom configurator persisted in document `collections["configurators"]`.
 * String values inside `variables`, `steps[].args`, and `summaryTemplate` may interpolate
 * parameter values via `{{param_name}}`.
 */
export interface StoredConfigurator {
  id: string;
  name: string;
  category: string;
  version: string;
  description: string;
  tags?: string[];
  params: ConfiguratorParam[];
  rules?: DesignRule[];
  variables?: Record<string, string>;
  steps?: ConfiguratorStep[];
  summaryTemplate?: string;
}

export interface ConfiguratorSummary {
  id: string;
  name: string;
  category: string;
  version: string;
  description: string;
  tags: readonly string[];
  paramCount: number;
  ruleCount: number;
  source: "builtin" | "document";
}

export interface ParamValidationIssue {
  param: string;
  message: string;
}

export interface ParamValidationResult {
  ok: boolean;
  values: ConfiguratorValues;
  issues: ParamValidationIssue[];
}

export interface DesignRuleEvalResult {
  /** Variables whose numeric values were updated by `set_variable` or `clamp` actions. */
  updates: Record<string, number>;
  /** Final variable map after iterative rule evaluation. */
  values: Record<string, number>;
  /** Deduplicated warning messages produced by `warn` actions or cycle caps. */
  warnings: string[];
  /** IDs of rules whose `when` condition evaluated truthy at least once. */
  triggered: string[];
  /** Number of propagation passes performed. */
  iterations: number;
  /** True if rule updates were still changing when the iteration cap was reached. */
  cycleCapped: boolean;
}

/** Card-style assembly manual step input & rendered card structure. */
export interface AssemblyManualStepInput {
  title: string;
  instruction: string;
  parts: readonly { id: string; name: string; quantity?: number }[];
  fasteners?: readonly { label: string; quantity: number; torqueNm?: number }[];
  cameraView?: "isometric" | "front" | "top" | "right" | "exploded";
  tip?: string;
  caution?: string;
}

export interface AssemblyManualCard {
  stepNumber: number;
  totalSteps: number;
  badge: string;
  title: string;
  instruction: string;
  parts: readonly { id: string; name: string; quantity: number }[];
  fasteners: readonly { label: string; quantity: number; torqueNm?: number }[];
  cameraView: "isometric" | "front" | "top" | "right" | "exploded";
  callouts: readonly string[];
  tip?: string;
  caution?: string;
}
