/**
 * Custom User Tools runtime engine:
 * - Built-in starter custom tools (`STARTER_CUSTOM_TOOLS`)
 * - Strict definition validation (`validateCustomToolDef`)
 * - Selection-aware template & safe-expression plan resolution (`resolveCustomToolPlan`)
 * - Document collection extraction (`documentCustomTools`)
 * - AI author prompt builder (`buildAiAuthorPrompt`)
 *
 * Strictly NO `eval` or `new Function`: all `{{expr: ...}}` templates and `when`
 * step guards run through the sandboxed parser in `../configurator/rules.ts`.
 */
import { evalRuleExpr, validateRuleExpr } from "../configurator/rules";
import type { Document } from "../types";
import {
  CUSTOM_TOOLS_COLLECTION,
  type CustomToolDef,
  type CustomToolInput,
  type CustomToolInputKind,
  type CustomToolMode,
  type CustomToolPlanResult,
  type CustomToolResolvedStep,
  type CustomToolSelectionKind,
  type CustomToolSummary,
  type CustomToolValidationIssue,
  type CustomToolValidationResult,
  type SelectionContext,
} from "./types";

const ID_RE = /^[a-z][a-z0-9_-]{1,63}$/;
const INPUT_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const TEMPLATE_TOKEN_RE = /\{\{([^{}]+)\}\}/g;
const EXACT_TEMPLATE_RE = /^\{\{([^{}]+)\}\}$/;

const VALID_MODES: ReadonlySet<CustomToolMode> = new Set(["pipeline", "graphiscript", "ai_prompt"]);
const SELECTION_KINDS: ReadonlySet<CustomToolInputKind> = new Set([
  "selection_face",
  "selection_edge",
  "selection_body",
  "selection_plane",
]);
const ALL_INPUT_KINDS: ReadonlySet<CustomToolInputKind> = new Set([
  "selection_face",
  "selection_edge",
  "selection_body",
  "selection_plane",
  "length",
  "angle",
  "number",
  "integer",
  "boolean",
  "enum",
  "string",
]);

export function isSelectionInputKind(kind: CustomToolInputKind): kind is CustomToolSelectionKind {
  return SELECTION_KINDS.has(kind);
}

/** Returns the distinct selection input kinds required or accepted by a tool. */
export function selectionKindsOf(def: CustomToolDef): CustomToolSelectionKind[] {
  const seen = new Set<CustomToolSelectionKind>();
  const out: CustomToolSelectionKind[] = [];
  for (const inp of def.inputs) {
    if (isSelectionInputKind(inp.kind) && !seen.has(inp.kind)) {
      seen.add(inp.kind);
      out.push(inp.kind);
    }
  }
  return out;
}

// ------------------------------------------------------------------ Built-in starter custom tools

const PARAMETRIC_GEAR_SCRIPT = `// GraphiScript: Parametric Toothed Wheel / Spacer
const params = [
  { key: "teeth", label: "Teeth", type: "count", default: "16" },
  { key: "module_mm", label: "Module", type: "length", default: "2 mm" },
  { key: "thickness_mm", label: "Thickness", type: "length", default: "6 mm" },
  { key: "bore_mm", label: "Center bore", type: "length", default: "8 mm" },
];

function feature(p) {
  const pitchR = (p.teeth * p.module_mm) / 2;
  const rootR = Math.max(2, pitchR - 1.15 * p.module_mm);
  const toothW = p.module_mm * 1.45;
  const toothL = p.module_mm * 2.15;

  const blank = cylinder({ r: rootR, h: p.thickness_mm });
  const teeth = range(p.teeth).map((i) =>
    rotate(
      (i * 360) / p.teeth,
      translate([rootR - p.module_mm * 0.2, -toothW / 2, 0], cube([toothL, toothW, p.thickness_mm])),
    ),
  );
  const wheel = union(blank, ...teeth);
  if (p.bore_mm > 0 && p.bore_mm < rootR * 1.7) {
    const bore = translate([0, 0, -1], cylinder({ r: p.bore_mm / 2, h: p.thickness_mm + 2 }));
    return difference(wheel, bore);
  }
  return wheel;
}
`;

export const STARTER_CUSTOM_TOOLS: readonly CustomToolDef[] = [
  {
    id: "hex_face_pattern",
    name: "Hex Face Pattern",
    description: "Cut a parametric honeycomb ventilation or weight-reduction pattern directly into a selected planar face.",
    icon: "hexagon",
    category: "face_tools",
    mode: "pipeline",
    pinned: true,
    created_by: "builtin",
    version: "1.0.0",
    inputs: [
      {
        key: "face",
        label: "Target Face",
        kind: "selection_face",
        required: true,
        description: "Planar face where the hexagonal grill pattern will be cut.",
      },
      {
        key: "width_mm",
        label: "Pattern Width",
        kind: "length",
        default: 40,
        min: 8,
        max: 400,
        step: 1,
        unit: "mm",
      },
      {
        key: "height_mm",
        label: "Pattern Height",
        kind: "length",
        default: 25,
        min: 8,
        max: 400,
        step: 1,
        unit: "mm",
      },
      {
        key: "cell_size_mm",
        label: "Hex Cell Size",
        kind: "length",
        default: 5,
        min: 1.5,
        max: 40,
        step: 0.5,
        unit: "mm",
      },
      {
        key: "wall_mm",
        label: "Web Thickness",
        kind: "length",
        default: 1.6,
        min: 0.8,
        max: 12,
        step: 0.2,
        unit: "mm",
      },
      {
        key: "depth_mm",
        label: "Cut Depth",
        kind: "length",
        default: 4,
        min: 0.5,
        max: 60,
        step: 0.5,
        unit: "mm",
      },
    ],
    steps: [
      {
        tool: "add_vent_grill",
        label: "Cut hexagonal pattern into selected face",
        args: {
          name: "Hex Face Pattern",
          face: ["{{face}}"],
          pattern: "hex",
          width: "{{width_mm}} mm",
          height: "{{height_mm}} mm",
          opening_size: "{{cell_size_mm}} mm",
          bar_width: "{{wall_mm}} mm",
          depth: "{{depth_mm}} mm",
        },
      },
    ],
  },
  {
    id: "face_screw_boss_grid",
    name: "Face Screw Boss",
    description: "Add a reinforced screw boss with auto-sized radial gusset ribs and pilot bore onto a selected planar face.",
    icon: "disc",
    category: "face_tools",
    mode: "pipeline",
    pinned: true,
    created_by: "builtin",
    version: "1.0.0",
    inputs: [
      {
        key: "face",
        label: "Mount Face",
        kind: "selection_face",
        required: true,
        description: "Planar face where the screw boss will be built.",
      },
      {
        key: "outer_d",
        label: "Outer Diameter",
        kind: "length",
        default: 8,
        min: 3,
        max: 40,
        step: 0.5,
        unit: "mm",
      },
      {
        key: "hole_d",
        label: "Pilot / Insert Bore",
        kind: "length",
        default: 3.2,
        min: 1.2,
        max: 25,
        step: 0.2,
        unit: "mm",
      },
      {
        key: "height",
        label: "Boss Height",
        kind: "length",
        default: 10,
        min: 2,
        max: 80,
        step: 0.5,
        unit: "mm",
      },
      {
        key: "gussets",
        label: "Gusset Ribs",
        kind: "integer",
        default: 4,
        min: 0,
        max: 8,
        step: 1,
      },
    ],
    steps: [
      {
        tool: "add_screw_boss",
        label: "Add reinforced screw boss on selected face",
        args: {
          name: "Screw Boss",
          face: ["{{face}}"],
          outer_diameter: "{{outer_d}} mm",
          hole_diameter: "{{hole_d}} mm",
          height: "{{height}} mm",
          gussets: "{{gussets}}",
          gusset_thickness: "{{expr: max(1.2, (outer_d - hole_d) * 0.3)}} mm",
          gusset_length: "{{expr: outer_d * 0.65}} mm",
          operation: "add",
        },
      },
    ],
  },
  {
    id: "edge_chamfer_finish",
    name: "Edge Chamfer Finish",
    description: "Apply a crisp uniform bevel chamfer finish across all selected edges in one click.",
    icon: "scissors",
    category: "edge_tools",
    mode: "pipeline",
    pinned: true,
    created_by: "builtin",
    version: "1.0.0",
    inputs: [
      {
        key: "edges",
        label: "Target Edges",
        kind: "selection_edge",
        required: true,
        multi: true,
        description: "One or more edges (or faces) to bevel.",
      },
      {
        key: "distance_mm",
        label: "Chamfer Distance",
        kind: "length",
        default: 1.5,
        min: 0.1,
        max: 25,
        step: 0.1,
        unit: "mm",
      },
    ],
    steps: [
      {
        tool: "add_chamfer",
        label: "Apply chamfer finish to selected edges",
        args: {
          name: "Edge Chamfer Finish",
          edges: "{{edges}}",
          distance: "{{distance_mm}} mm",
        },
      },
    ],
  },
  {
    id: "parametric_gear_script",
    name: "Parametric Gear / Spacer",
    description: "Editable GraphiScript procedural feature that generates a parametric toothed wheel or keyed spacer via QuickJS → OCCT.",
    icon: "cog",
    category: "scripts",
    mode: "graphiscript",
    pinned: false,
    created_by: "builtin",
    version: "1.0.0",
    script_operation: "new",
    inputs: [
      {
        key: "teeth",
        label: "Tooth Count",
        kind: "integer",
        default: 16,
        min: 6,
        max: 72,
        step: 1,
      },
      {
        key: "module_mm",
        label: "Tooth Module",
        kind: "length",
        default: 2,
        min: 0.5,
        max: 10,
        step: 0.25,
        unit: "mm",
      },
      {
        key: "thickness_mm",
        label: "Thickness",
        kind: "length",
        default: 6,
        min: 1,
        max: 60,
        step: 0.5,
        unit: "mm",
      },
      {
        key: "bore_mm",
        label: "Center Bore",
        kind: "length",
        default: 8,
        min: 0,
        max: 120,
        step: 0.5,
        unit: "mm",
      },
      {
        key: "face",
        label: "Reference Face (Optional)",
        kind: "selection_face",
        required: false,
        description: "Optional planar face reference passed to the script context.",
      },
    ],
    script: PARAMETRIC_GEAR_SCRIPT,
  },
];

// ------------------------------------------------------------------ Validation

function checkTemplateExpressions(
  value: unknown,
  path: string,
  knownKeys: ReadonlySet<string>,
  issues: CustomToolValidationIssue[],
): void {
  if (typeof value === "string") {
    // Check for unbalanced braces like "{{foo" or "foo}}"
    let idx = 0;
    while (idx < value.length) {
      const open = value.indexOf("{{", idx);
      if (open === -1) break;
      const close = value.indexOf("}}", open + 2);
      if (close === -1) {
        issues.push({ path, message: `Unclosed template placeholder "{{" in "${value}".` });
        return;
      }
      const inner = value.slice(open + 2, close).trim();
      if (!inner) {
        issues.push({ path, message: `Empty template placeholder "{{}}" in "${value}".` });
      } else if (inner.startsWith("expr:")) {
        const exprBody = inner.slice("expr:".length).trim();
        const check = validateRuleExpr(exprBody);
        if (!check.ok) {
          issues.push({ path, message: `Invalid expression in "{{${inner}}}": ${check.error}` });
        }
      } else if (inner !== "selection" && !INPUT_KEY_RE.test(inner)) {
        issues.push({
          path,
          message: `Invalid template reference "{{${inner}}}"; use "{{input_key}}" or "{{expr: ...}}".`,
        });
      } else if (inner !== "selection" && knownKeys.size > 0 && !knownKeys.has(inner)) {
        issues.push({
          path,
          message: `Template references unknown input "${inner}".`,
        });
      }
      idx = close + 2;
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      checkTemplateExpressions(value[i], `${path}[${i}]`, knownKeys, issues);
    }
    return;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      checkTemplateExpressions(v, `${path}.${k}`, knownKeys, issues);
    }
  }
}

function enumValuesOf(input: CustomToolInput): string[] {
  return (input.options ?? []).map((o) => (typeof o === "string" ? o : o.value));
}

/**
 * Validates a `CustomToolDef` structurally and checks all `when` expressions,
 * `{{expr: ...}}` templates, input definitions, and mode-specific payloads.
 */
export function validateCustomToolDef(def: CustomToolDef): CustomToolValidationResult {
  const issues: CustomToolValidationIssue[] = [];

  if (!def || typeof def !== "object") {
    return { ok: false, issues: [{ path: "", message: "Custom tool definition must be an object." }] };
  }

  if (typeof def.id !== "string" || !ID_RE.test(def.id)) {
    issues.push({
      path: "id",
      message: 'Tool id must start with a lowercase letter and contain 2-64 characters of [a-z0-9_-].',
    });
  }
  if (typeof def.name !== "string" || !def.name.trim()) {
    issues.push({ path: "name", message: "Tool name must be a non-empty string." });
  }
  if (typeof def.description !== "string" || !def.description.trim()) {
    issues.push({ path: "description", message: "Tool description must be a non-empty string." });
  }
  if (!VALID_MODES.has(def.mode)) {
    issues.push({ path: "mode", message: `Unsupported mode "${String(def.mode)}"; expected pipeline, graphiscript, or ai_prompt.` });
  }

  const seenKeys = new Set<string>();
  if (!Array.isArray(def.inputs)) {
    issues.push({ path: "inputs", message: "inputs must be an array." });
  } else {
    for (let i = 0; i < def.inputs.length; i++) {
      const inp = def.inputs[i];
      const p = `inputs[${i}]`;
      if (!inp || typeof inp !== "object") {
        issues.push({ path: p, message: "Input entry must be an object." });
        continue;
      }
      if (typeof inp.key !== "string" || !INPUT_KEY_RE.test(inp.key)) {
        issues.push({ path: `${p}.key`, message: `Invalid input key "${String(inp.key)}".` });
      } else if (seenKeys.has(inp.key)) {
        issues.push({ path: `${p}.key`, message: `Duplicate input key "${inp.key}".` });
      } else {
        seenKeys.add(inp.key);
      }
      if (typeof inp.label !== "string" || !inp.label.trim()) {
        issues.push({ path: `${p}.label`, message: "Input label must be a non-empty string." });
      }
      if (!ALL_INPUT_KINDS.has(inp.kind)) {
        issues.push({ path: `${p}.kind`, message: `Unknown input kind "${String(inp.kind)}".` });
      }
      if (inp.kind === "enum") {
        const opts = enumValuesOf(inp);
        if (opts.length === 0) {
          issues.push({ path: `${p}.options`, message: `Enum input "${inp.key}" must specify at least one option.` });
        }
      }
      if (inp.min !== undefined && inp.max !== undefined && inp.min > inp.max) {
        issues.push({ path: `${p}.min`, message: `min (${inp.min}) cannot exceed max (${inp.max}).` });
      }
    }
  }

  if (def.mode === "pipeline") {
    if (!Array.isArray(def.steps) || def.steps.length === 0) {
      issues.push({ path: "steps", message: 'Pipeline tools must define at least one step in "steps".' });
    } else {
      for (let i = 0; i < def.steps.length; i++) {
        const step = def.steps[i];
        const sp = `steps[${i}]`;
        if (!step || typeof step.tool !== "string" || !step.tool.trim()) {
          issues.push({ path: `${sp}.tool`, message: "Step tool name must be a non-empty string." });
        }
        if (!step.args || typeof step.args !== "object" || Array.isArray(step.args)) {
          issues.push({ path: `${sp}.args`, message: "Step args must be a plain object." });
        } else {
          checkTemplateExpressions(step.args, `${sp}.args`, seenKeys, issues);
        }
        if (step.when !== undefined) {
          const whenCheck = validateRuleExpr(step.when);
          if (!whenCheck.ok) {
            issues.push({ path: `${sp}.when`, message: `Invalid "when" expression: ${whenCheck.error}` });
          }
        }
      }
    }
  } else if (def.mode === "graphiscript") {
    if (typeof def.script !== "string" || !def.script.trim()) {
      issues.push({ path: "script", message: 'GraphiScript tools must provide non-empty "script" source.' });
    } else if (!/\bfunction\s+feature\s*\(/.test(def.script)) {
      issues.push({
        path: "script",
        message: 'GraphiScript source must define "function feature(p) { ... }".',
      });
    }
  } else if (def.mode === "ai_prompt") {
    if (typeof def.prompt_template !== "string" || !def.prompt_template.trim()) {
      issues.push({ path: "prompt_template", message: 'AI prompt tools must provide a non-empty "prompt_template".' });
    } else {
      checkTemplateExpressions(def.prompt_template, "prompt_template", seenKeys, issues);
    }
  }

  return { ok: issues.length === 0, issues };
}

// ------------------------------------------------------------------ Resolution & Compilation

function selectionPoolFor(kind: CustomToolSelectionKind, ctx?: SelectionContext | null): readonly string[] {
  if (!ctx) return [];
  switch (kind) {
    case "selection_face":
      return ctx.faces ?? [];
    case "selection_edge":
      return ctx.edges ?? [];
    case "selection_body":
      return ctx.bodies ?? [];
    case "selection_plane":
      return ctx.planes ?? [];
  }
}

function formatNumberClean(v: number): string {
  if (Number.isInteger(v)) return String(v);
  return String(Math.round(v * 10000) / 10000);
}

function summarizeSelection(ctx?: SelectionContext | null, resolvedInputs?: Record<string, unknown>, def?: CustomToolDef): string {
  const parts: string[] = [];
  if (def && resolvedInputs) {
    for (const inp of def.inputs) {
      if (!isSelectionInputKind(inp.kind)) continue;
      const val = resolvedInputs[inp.key];
      if (typeof val === "string" && val.trim()) {
        parts.push(`${inp.label}: ${val}`);
      } else if (Array.isArray(val) && val.length > 0) {
        parts.push(`${inp.label}: ${val.join(", ")}`);
      }
    }
  }
  if (parts.length > 0) return parts.join("; ");
  if (!ctx) return "none";
  if (ctx.faces?.length) parts.push(`faces=[${ctx.faces.join(", ")}]`);
  if (ctx.edges?.length) parts.push(`edges=[${ctx.edges.join(", ")}]`);
  if (ctx.bodies?.length) parts.push(`bodies=[${ctx.bodies.join(", ")}]`);
  if (ctx.planes?.length) parts.push(`planes=[${ctx.planes.join(", ")}]`);
  return parts.length > 0 ? parts.join("; ") : "none";
}

function resolveTemplateString(
  template: string,
  resolvedInputs: Readonly<Record<string, unknown>>,
  numericVars: Readonly<Record<string, number>>,
  selectionSummary: string,
): unknown {
  const exact = EXACT_TEMPLATE_RE.exec(template.trim());
  if (exact && template.trim() === template) {
    const inner = exact[1].trim();
    if (inner === "selection") return selectionSummary;
    if (inner.startsWith("expr:")) {
      const exprBody = inner.slice("expr:".length).trim();
      return evalRuleExpr(exprBody, numericVars);
    }
    if (Object.prototype.hasOwnProperty.call(resolvedInputs, inner)) {
      return resolvedInputs[inner];
    }
    return template;
  }

  return template.replace(TEMPLATE_TOKEN_RE, (match, rawInner: string) => {
    const inner = rawInner.trim();
    if (inner === "selection") return selectionSummary;
    if (inner.startsWith("expr:")) {
      const exprBody = inner.slice("expr:".length).trim();
      const val = evalRuleExpr(exprBody, numericVars);
      return formatNumberClean(val);
    }
    if (!Object.prototype.hasOwnProperty.call(resolvedInputs, inner)) {
      return match;
    }
    const v = resolvedInputs[inner];
    if (typeof v === "number") return formatNumberClean(v);
    if (Array.isArray(v)) return v.join(", ");
    if (v === undefined || v === null) return "";
    return String(v);
  });
}

function resolveTemplateValue(
  value: unknown,
  resolvedInputs: Readonly<Record<string, unknown>>,
  numericVars: Readonly<Record<string, number>>,
  selectionSummary: string,
): unknown {
  if (typeof value === "string") {
    return resolveTemplateString(value, resolvedInputs, numericVars, selectionSummary);
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      const resolved = resolveTemplateValue(item, resolvedInputs, numericVars, selectionSummary);
      // Flatten if a single-element placeholder inside an array expanded to an array (e.g. ["{{edges}}"])
      if (typeof item === "string" && EXACT_TEMPLATE_RE.test(item.trim()) && Array.isArray(resolved)) {
        out.push(...resolved);
      } else {
        out.push(resolved);
      }
    }
    return out;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = resolveTemplateValue(v, resolvedInputs, numericVars, selectionSummary);
    }
    return out;
  }
  return value;
}

/**
 * Merges defaults, caller inputs, and live viewport selections, validates all
 * constraints, evaluates `when` guards and `{{expr: ...}}` templates, and
 * produces an executable step plan (or AI brief for `ai_prompt` tools).
 */
export function resolveCustomToolPlan(
  def: CustomToolDef,
  rawInputs?: Readonly<Record<string, unknown>>,
  selectionContext?: SelectionContext | null,
): CustomToolPlanResult {
  const defCheck = validateCustomToolDef(def);
  if (!defCheck.ok) {
    return {
      ok: false,
      toolId: def?.id ?? "",
      toolName: def?.name ?? "",
      mode: def?.mode ?? "pipeline",
      steps: [],
      resolvedInputs: {},
      warnings: [],
      errors: defCheck.issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)),
    };
  }

  const inputMap = rawInputs ?? {};
  const resolvedInputs: Record<string, unknown> = {};
  const numericVars: Record<string, number> = {};
  const warnings: string[] = [];
  const errors: string[] = [];

  for (const inp of def.inputs) {
    const hasExplicit =
      Object.prototype.hasOwnProperty.call(inputMap, inp.key) &&
      inputMap[inp.key] !== undefined &&
      inputMap[inp.key] !== null &&
      inputMap[inp.key] !== "";

    if (isSelectionInputKind(inp.kind)) {
      const required = inp.required ?? true;
      let raw: unknown = hasExplicit ? inputMap[inp.key] : undefined;

      // Auto-bind from live viewport selection when omitted
      if (raw === undefined || (Array.isArray(raw) && raw.length === 0)) {
        const pool = selectionPoolFor(inp.kind, selectionContext);
        if (pool.length > 0) {
          raw = inp.multi ? [...pool] : pool[0];
        } else if (inp.default !== undefined) {
          raw = inp.default;
        }
      }

      if (inp.multi) {
        const refs = Array.isArray(raw)
          ? raw.map((r) => String(r).trim()).filter(Boolean)
          : typeof raw === "string" && raw.trim()
            ? raw.split(",").map((s) => s.trim()).filter(Boolean)
            : [];
        if (refs.length === 0) {
          if (required) {
            errors.push(`Missing required selection "${inp.label}" (${inp.key}). Select ${inp.kind.replace("selection_", "")}(s) first.`);
          } else {
            resolvedInputs[inp.key] = [];
          }
        } else {
          resolvedInputs[inp.key] = refs;
          numericVars[`${inp.key}_count`] = refs.length;
        }
      } else {
        const ref = Array.isArray(raw)
          ? (raw[0] ? String(raw[0]).trim() : "")
          : typeof raw === "string"
            ? raw.trim()
            : "";
        if (!ref) {
          if (required) {
            errors.push(`Missing required selection "${inp.label}" (${inp.key}). Select a ${inp.kind.replace("selection_", "")} first.`);
          } else {
            resolvedInputs[inp.key] = "";
          }
        } else {
          resolvedInputs[inp.key] = ref;
          numericVars[`${inp.key}_count`] = 1;
        }
      }
      continue;
    }

    const raw = hasExplicit ? inputMap[inp.key] : inp.default;
    if (raw === undefined) {
      if (inp.required) {
        errors.push(`Missing required input "${inp.label}" (${inp.key}).`);
      }
      continue;
    }

    switch (inp.kind) {
      case "length":
      case "angle":
      case "number": {
        const num = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
        if (!Number.isFinite(num)) {
          errors.push(`Input "${inp.key}" expects a finite number, got ${JSON.stringify(raw)}.`);
          continue;
        }
        if (inp.min !== undefined && num < inp.min) {
          errors.push(`Input "${inp.key}" (${num}) is below minimum ${inp.min}.`);
          continue;
        }
        if (inp.max !== undefined && num > inp.max) {
          errors.push(`Input "${inp.key}" (${num}) exceeds maximum ${inp.max}.`);
          continue;
        }
        resolvedInputs[inp.key] = num;
        numericVars[inp.key] = num;
        break;
      }
      case "integer": {
        const num = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
        if (!Number.isInteger(num)) {
          errors.push(`Input "${inp.key}" expects an integer, got ${JSON.stringify(raw)}.`);
          continue;
        }
        if (inp.min !== undefined && num < inp.min) {
          errors.push(`Input "${inp.key}" (${num}) is below minimum ${inp.min}.`);
          continue;
        }
        if (inp.max !== undefined && num > inp.max) {
          errors.push(`Input "${inp.key}" (${num}) exceeds maximum ${inp.max}.`);
          continue;
        }
        resolvedInputs[inp.key] = num;
        numericVars[inp.key] = num;
        break;
      }
      case "boolean": {
        if (typeof raw !== "boolean") {
          errors.push(`Input "${inp.key}" expects a boolean, got ${JSON.stringify(raw)}.`);
          continue;
        }
        resolvedInputs[inp.key] = raw;
        numericVars[inp.key] = raw ? 1 : 0;
        break;
      }
      case "enum": {
        const allowed = enumValuesOf(inp);
        if (typeof raw !== "string" || !allowed.includes(raw)) {
          errors.push(`Input "${inp.key}" expects one of [${allowed.join(", ")}], got ${JSON.stringify(raw)}.`);
          continue;
        }
        resolvedInputs[inp.key] = raw;
        break;
      }
      case "string": {
        if (typeof raw !== "string") {
          errors.push(`Input "${inp.key}" expects a string, got ${JSON.stringify(raw)}.`);
          continue;
        }
        if (inp.required && !raw.trim()) {
          errors.push(`Input "${inp.key}" cannot be empty.`);
          continue;
        }
        resolvedInputs[inp.key] = raw;
        break;
      }
    }
  }

  if (errors.length > 0) {
    return {
      ok: false,
      toolId: def.id,
      toolName: def.name,
      mode: def.mode,
      steps: [],
      resolvedInputs,
      warnings,
      errors,
    };
  }

  const selectionSummary = summarizeSelection(selectionContext, resolvedInputs, def);

  if (def.mode === "pipeline") {
    const steps: CustomToolResolvedStep[] = [];
    for (let i = 0; i < (def.steps ?? []).length; i++) {
      const step = def.steps![i];
      if (step.when !== undefined) {
        try {
          const cond = evalRuleExpr(step.when, numericVars);
          if (cond === 0) continue;
        } catch (err) {
          errors.push(
            `Step ${i} (${step.tool}) "when" evaluation failed: ${err instanceof Error ? err.message : String(err)}`,
          );
          continue;
        }
      }

      try {
        const resolvedArgs = resolveTemplateValue(
          step.args,
          resolvedInputs,
          numericVars,
          selectionSummary,
        ) as Record<string, unknown>;
        const resolvedLabel = step.label
          ? String(resolveTemplateString(step.label, resolvedInputs, numericVars, selectionSummary))
          : undefined;
        steps.push({
          tool: step.tool,
          args: resolvedArgs,
          ...(resolvedLabel ? { label: resolvedLabel } : {}),
        });
      } catch (err) {
        errors.push(
          `Step ${i} (${step.tool}) template resolution failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (errors.length > 0) {
      return {
        ok: false,
        toolId: def.id,
        toolName: def.name,
        mode: def.mode,
        steps: [],
        resolvedInputs,
        warnings,
        errors,
      };
    }

    if (steps.length === 0) {
      warnings.push(`All steps in "${def.name}" were skipped by their conditional "when" guards.`);
    }

    return {
      ok: true,
      toolId: def.id,
      toolName: def.name,
      mode: def.mode,
      steps,
      resolvedInputs,
      warnings,
      errors: [],
    };
  }

  if (def.mode === "graphiscript") {
    const scriptValues: Record<string, unknown> = {};
    let anchorFace: string | undefined;
    let targetBody: string | undefined;

    for (const inp of def.inputs) {
      const val = resolvedInputs[inp.key];
      if (val === undefined || val === "") continue;
      if (inp.kind === "length") {
        scriptValues[inp.key] = `${formatNumberClean(val as number)} ${inp.unit ?? "mm"}`;
      } else if (inp.kind === "angle") {
        scriptValues[inp.key] = `${formatNumberClean(val as number)} ${inp.unit ?? "deg"}`;
      } else {
        scriptValues[inp.key] = val;
      }
      if (inp.kind === "selection_face" && typeof val === "string" && !anchorFace) {
        anchorFace = val;
      }
      if (inp.kind === "selection_body" && typeof val === "string" && !targetBody) {
        targetBody = val;
      }
    }

    const args: Record<string, unknown> = {
      name: def.name,
      source: def.script!,
      values: scriptValues,
      operation: def.script_operation ?? "new",
    };
    if (anchorFace) args.target_face = anchorFace;
    if (targetBody) args.target_body = targetBody;

    const label = anchorFace
      ? `Run GraphiScript "${def.name}" on ${anchorFace}`
      : `Run GraphiScript "${def.name}"`;

    return {
      ok: true,
      toolId: def.id,
      toolName: def.name,
      mode: def.mode,
      steps: [{ tool: "add_script", label, args }],
      resolvedInputs,
      warnings,
      errors: [],
    };
  }

  // mode === "ai_prompt"
  try {
    const resolvedBody = String(
      resolveTemplateString(def.prompt_template!, resolvedInputs, numericVars, selectionSummary),
    );
    const paramLines = Object.entries(resolvedInputs)
      .map(([k, v]) => `- ${k}: ${Array.isArray(v) ? v.join(", ") : String(v)}`)
      .join("\n");
    const aiPrompt = [
      `Execute custom tool "${def.name}" (${def.id}).`,
      "",
      resolvedBody,
      "",
      `Active Selection: ${selectionSummary}`,
      ...(paramLines ? ["Resolved Parameters:", paramLines] : []),
      "",
      "After verifying the geometry, you may optionally compile this workflow into a deterministic pipeline custom tool via `edit_custom_tool`.",
    ].join("\n");

    return {
      ok: true,
      toolId: def.id,
      toolName: def.name,
      mode: def.mode,
      steps: [],
      resolvedInputs,
      aiPrompt,
      warnings,
      errors: [],
    };
  } catch (err) {
    return {
      ok: false,
      toolId: def.id,
      toolName: def.name,
      mode: def.mode,
      steps: [],
      resolvedInputs,
      warnings,
      errors: [
        `AI prompt template resolution failed: ${err instanceof Error ? err.message : String(err)}`,
      ],
    };
  }
}

// ------------------------------------------------------------------ Document Extraction & Registry

/** Extracts saved `CustomToolDef` entries from all PartStudio tabs' `collections["custom_tools"]`. */
export function documentCustomTools(doc?: Document | null, tabId?: string): CustomToolDef[] {
  if (!doc) return [];
  const out: CustomToolDef[] = [];
  const seen = new Set<string>();
  const tabs = tabId ? (doc.tabs[tabId] ? [doc.tabs[tabId]] : []) : Object.values(doc.tabs);

  for (const tab of tabs) {
    const collections =
      "collections" in tab.kind && tab.kind.collections ? tab.kind.collections : undefined;
    const bag = collections?.[CUSTOM_TOOLS_COLLECTION];
    if (!bag || typeof bag !== "object") continue;
    for (const entry of Object.values(bag)) {
      if (
        entry &&
        typeof entry === "object" &&
        typeof (entry as CustomToolDef).id === "string" &&
        typeof (entry as CustomToolDef).name === "string"
      ) {
        const tool = entry as CustomToolDef;
        if (!seen.has(tool.id)) {
          seen.add(tool.id);
          out.push(tool);
        }
      }
    }
  }
  return out;
}

function normalizeSelectionFilter(filter?: string): CustomToolSelectionKind | undefined {
  if (!filter) return undefined;
  const f = filter.trim().toLowerCase();
  if (f === "face" || f === "selection_face") return "selection_face";
  if (f === "edge" || f === "selection_edge") return "selection_edge";
  if (f === "body" || f === "selection_body") return "selection_body";
  if (f === "plane" || f === "selection_plane") return "selection_plane";
  return undefined;
}

/** Merges built-in starters, document-saved tools, and optional local tools into summaries. */
export function listCustomTools(options?: {
  doc?: Document | null;
  localTools?: readonly CustomToolDef[];
  category?: string;
  selectionKind?: string;
}): CustomToolSummary[] {
  const categoryFilter = options?.category?.trim().toLowerCase();
  const selFilter = normalizeSelectionFilter(options?.selectionKind);

  const byId = new Map<string, { def: CustomToolDef; source: "builtin" | "document" | "local" }>();
  for (const def of STARTER_CUSTOM_TOOLS) {
    byId.set(def.id, { def, source: "builtin" });
  }
  for (const def of documentCustomTools(options?.doc)) {
    byId.set(def.id, { def, source: "document" });
  }
  for (const def of options?.localTools ?? []) {
    byId.set(def.id, { def, source: "local" });
  }

  const out: CustomToolSummary[] = [];
  for (const { def, source } of byId.values()) {
    if (categoryFilter && def.category.toLowerCase() !== categoryFilter) continue;
    const selectionKinds = selectionKindsOf(def);
    if (selFilter && !selectionKinds.includes(selFilter)) continue;
    out.push({
      id: def.id,
      name: def.name,
      description: def.description,
      icon: def.icon,
      category: def.category,
      mode: def.mode,
      pinned: Boolean(def.pinned),
      created_by: def.created_by ?? (source === "builtin" ? "builtin" : "user"),
      version: def.version ?? "1.0.0",
      source,
      inputCount: def.inputs.length,
      selectionKinds,
    });
  }
  return out;
}

/** Looks up a custom tool by id (local > document > built-in starter). */
export function getCustomTool(
  id: string,
  options?: { doc?: Document | null; localTools?: readonly CustomToolDef[] },
): CustomToolDef | undefined {
  const localHit = (options?.localTools ?? []).find((t) => t.id === id);
  if (localHit) return localHit;
  const docHit = documentCustomTools(options?.doc).find((t) => t.id === id);
  if (docHit) return docHit;
  return STARTER_CUSTOM_TOOLS.find((t) => t.id === id);
}

// ------------------------------------------------------------------ AI Author Prompt Builder

/**
 * Builds a structured instruction prompt for the in-app AI assistant to design
 * and persist a valid, selection-aware `CustomToolDef` via `create_custom_tool`.
 */
export function buildAiAuthorPrompt(
  requestDescription: string,
  selectionContext?: SelectionContext | null,
): string {
  const desc = requestDescription.trim() || "Create a reusable parametric CAD tool.";
  const selSummary = summarizeSelection(selectionContext);

  return [
    "Create a reusable GraphiCAD custom tool by calling `create_custom_tool` with a complete, validated `CustomToolDef`.",
    "",
    `User Request: ${desc}`,
    `Current Viewport Selection: ${selSummary}`,
    "",
    "Requirements:",
    "1. Choose a lowercase snake_case `id` (e.g. `radial_face_slots`), clear `name`, `description`, `icon`, and `category`.",
    "2. Prefer `mode: \"pipeline\"` using standard GraphiCAD tools (`add_vent_grill`, `add_screw_boss`, `add_chamfer`, `add_fillet`, `create_sketch`, `add_extrude`, `add_hole`, `add_rib`, `add_lightening_window`, etc.), or `mode: \"graphiscript\"` with `const params = [...]` and `function feature(p) { ... }` when custom procedural geometry is needed.",
    "3. Declare typed `inputs` including selection pickers (`selection_face`, `selection_edge`, `selection_body`, `selection_plane`) when the tool operates on selected geometry, plus bounded dimensioned inputs (`length`, `angle`, `integer`, `number`, `boolean`, `enum`) with sensible defaults.",
    "4. Use `{{input_key}}` placeholders and safe `{{expr: ...}}` math expressions (supports `+ - * / %`, `min`, `max`, `abs`, `round`, `ceil`, `floor`, `clamp`, `sqrt`, comparisons, and ternary `? :`), and optional `when` conditions on steps.",
    "5. Set `pinned: true` if this is a frequently used workflow tool and `created_by: \"ai\"`.",
  ].join("\n");
}
