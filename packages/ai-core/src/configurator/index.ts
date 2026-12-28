/**
 * Parametric Configurator / Plugin SDK registry, validation, plan builder,
 * custom document-stored configurators, and card-style assembly manual helpers.
 */
import type { Document } from "../types";
import { BUILTIN_CONFIGURATORS } from "./builtins";
import { evaluateDesignRules } from "./rules";
import type {
  AssemblyManualCard,
  AssemblyManualStepInput,
  ConfiguratorGenerateOptions,
  ConfiguratorParam,
  ConfiguratorPlan,
  ConfiguratorSpec,
  ConfiguratorStep,
  ConfiguratorSummary,
  ConfiguratorValues,
  DesignRule,
  ParamValidationIssue,
  ParamValidationResult,
  StoredConfigurator,
} from "./types";

export * from "./types";
export * from "./rules";
export * from "./builtins";

/** Document collection key where custom saved configurators live. */
export const CONFIGURATORS_COLLECTION = "configurators";
/** Document collection key where icLogic design rule sets live. */
export const DESIGN_RULES_COLLECTION = "design_rules";
/** Assembly collection key where associative cross-part adaptive references live. */
export const ADAPTIVE_REFS_COLLECTION = "adaptive_refs";

// ------------------------------------------------------------------ template interpolation

function interpolateString(template: string, values: ConfiguratorValues): string {
  return template.replace(/\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}/g, (match, key: string) => {
    if (!Object.prototype.hasOwnProperty.call(values, key)) return match;
    return String(values[key]);
  });
}

function interpolateUnknown(val: unknown, values: ConfiguratorValues): unknown {
  if (typeof val === "string") return interpolateString(val, values);
  if (Array.isArray(val)) return val.map((item) => interpolateUnknown(item, values));
  if (val && typeof val === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = interpolateUnknown(v, values);
    }
    return out;
  }
  return val;
}

/** Converts a JSON-serializable `StoredConfigurator` from a document into a runnable `ConfiguratorSpec`. */
export function storedToConfiguratorSpec(stored: StoredConfigurator): ConfiguratorSpec {
  return {
    id: stored.id,
    name: stored.name,
    category: stored.category,
    version: stored.version || "1.0.0",
    description: stored.description,
    tags: stored.tags ?? [],
    params: stored.params,
    rules: stored.rules,
    generate(values): ConfiguratorPlan {
      const variables: Record<string, string> = {};
      if (stored.variables) {
        for (const [k, expr] of Object.entries(stored.variables)) {
          variables[k] = interpolateString(expr, values);
        }
      } else {
        for (const p of stored.params) {
          const v = values[p.name];
          if (typeof v === "number") {
            variables[p.name] = p.unit ? `${v} ${p.unit}` : String(v);
          } else if (typeof v === "boolean") {
            variables[p.name] = v ? "1" : "0";
          } else if (typeof v === "string") {
            variables[p.name] = v;
          }
        }
      }

      const steps: ConfiguratorStep[] = [];
      const rawSteps = stored.steps ?? [];
      if (Object.keys(variables).length > 0 && !rawSteps.some((s) => s.tool === "set_variables")) {
        steps.push({
          tool: "set_variables",
          args: { variables },
          note: `Set variables for ${stored.name}`,
        });
      }
      for (const st of rawSteps) {
        steps.push({
          tool: st.tool,
          args: interpolateUnknown(st.args, values) as Record<string, unknown>,
          ...(st.note ? { note: interpolateString(st.note, values) } : {}),
        });
      }

      const summary = stored.summaryTemplate
        ? interpolateString(stored.summaryTemplate, values)
        : `Generated ${stored.name} with ${Object.keys(values).length} parameters.`;

      return {
        configuratorId: stored.id,
        configuratorName: stored.name,
        variables,
        steps,
        summary,
        warnings: [],
      };
    },
  };
}

/** Extracts any custom configurators stored in a document's tab collections. */
export function documentConfigurators(doc?: Document | null): StoredConfigurator[] {
  if (!doc) return [];
  const out: StoredConfigurator[] = [];
  const seen = new Set<string>();
  for (const tab of Object.values(doc.tabs)) {
    const collections =
      "collections" in tab.kind && tab.kind.collections ? tab.kind.collections : undefined;
    const bag = collections?.[CONFIGURATORS_COLLECTION];
    if (!bag || typeof bag !== "object") continue;
    for (const entry of Object.values(bag)) {
      if (entry && typeof entry === "object" && typeof (entry as StoredConfigurator).id === "string") {
        const sc = entry as StoredConfigurator;
        if (!seen.has(sc.id)) {
          seen.add(sc.id);
          out.push(sc);
        }
      }
    }
  }
  return out;
}

/** Extracts any icLogic design rules saved in a document (optionally scoped to one tab). */
export function documentDesignRules(doc?: Document | null, tabId?: string): DesignRule[] {
  if (!doc) return [];
  const out: DesignRule[] = [];
  const seen = new Set<string>();
  const tabs = tabId ? (doc.tabs[tabId] ? [doc.tabs[tabId]] : []) : Object.values(doc.tabs);
  for (const tab of tabs) {
    const collections =
      "collections" in tab.kind && tab.kind.collections ? tab.kind.collections : undefined;
    const bag = collections?.[DESIGN_RULES_COLLECTION];
    if (!bag || typeof bag !== "object") continue;
    for (const entry of Object.values(bag)) {
      if (entry && typeof entry === "object" && typeof (entry as DesignRule).id === "string") {
        const rule = entry as DesignRule;
        if (!seen.has(rule.id)) {
          seen.add(rule.id);
          out.push(rule);
        }
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------ registry

export function listConfigurators(options?: {
  category?: string;
  doc?: Document | null;
}): ConfiguratorSummary[] {
  const categoryFilter = options?.category?.trim().toLowerCase();
  const entries: { spec: ConfiguratorSpec; source: "builtin" | "document" }[] = [
    ...BUILTIN_CONFIGURATORS.map((spec) => ({ spec, source: "builtin" as const })),
    ...documentConfigurators(options?.doc).map((s) => ({
      spec: storedToConfiguratorSpec(s),
      source: "document" as const,
    })),
  ];

  // Document configurators override built-ins with the same id if present.
  const byId = new Map<string, { spec: ConfiguratorSpec; source: "builtin" | "document" }>();
  for (const e of entries) byId.set(e.spec.id, e);

  const list: ConfiguratorSummary[] = [];
  for (const { spec, source } of byId.values()) {
    if (categoryFilter && spec.category.toLowerCase() !== categoryFilter) continue;
    list.push({
      id: spec.id,
      name: spec.name,
      category: spec.category,
      version: spec.version,
      description: spec.description,
      tags: spec.tags ?? [],
      paramCount: spec.params.length,
      ruleCount: spec.rules?.length ?? 0,
      source,
    });
  }
  return list;
}

export function getConfigurator(id: string, doc?: Document | null): ConfiguratorSpec | undefined {
  const custom = documentConfigurators(doc).find((s) => s.id === id);
  if (custom) return storedToConfiguratorSpec(custom);
  return BUILTIN_CONFIGURATORS.find((c) => c.id === id);
}

// ------------------------------------------------------------------ validation & plan builder

function optionValues(param: ConfiguratorParam): string[] {
  return (param.options ?? []).map((o) => (typeof o === "string" ? o : o.value));
}

export function validateConfiguratorParams(
  spec: ConfiguratorSpec,
  rawValues?: Readonly<Record<string, unknown>>,
): ParamValidationResult {
  const issues: ParamValidationIssue[] = [];
  const resolved: ConfiguratorValues = {};
  const input = rawValues ?? {};

  const known = new Set(spec.params.map((p) => p.name));
  for (const key of Object.keys(input)) {
    if (!known.has(key)) {
      issues.push({ param: key, message: `Unknown parameter "${key}" for configurator "${spec.id}".` });
    }
  }

  for (const param of spec.params) {
    const raw = Object.prototype.hasOwnProperty.call(input, param.name) ? input[param.name] : param.default;
    switch (param.type) {
      case "number": {
        if (typeof raw !== "number" || !Number.isFinite(raw)) {
          issues.push({ param: param.name, message: `Expected a finite number, got ${JSON.stringify(raw)}.` });
          continue;
        }
        if (param.min !== undefined && raw < param.min) {
          issues.push({ param: param.name, message: `Value ${raw} is below minimum ${param.min}.` });
          continue;
        }
        if (param.max !== undefined && raw > param.max) {
          issues.push({ param: param.name, message: `Value ${raw} exceeds maximum ${param.max}.` });
          continue;
        }
        resolved[param.name] = raw;
        break;
      }
      case "integer": {
        if (typeof raw !== "number" || !Number.isInteger(raw)) {
          issues.push({ param: param.name, message: `Expected an integer, got ${JSON.stringify(raw)}.` });
          continue;
        }
        if (param.min !== undefined && raw < param.min) {
          issues.push({ param: param.name, message: `Value ${raw} is below minimum ${param.min}.` });
          continue;
        }
        if (param.max !== undefined && raw > param.max) {
          issues.push({ param: param.name, message: `Value ${raw} exceeds maximum ${param.max}.` });
          continue;
        }
        resolved[param.name] = raw;
        break;
      }
      case "boolean": {
        if (typeof raw !== "boolean") {
          issues.push({ param: param.name, message: `Expected a boolean, got ${JSON.stringify(raw)}.` });
          continue;
        }
        resolved[param.name] = raw;
        break;
      }
      case "enum": {
        const allowed = optionValues(param);
        if (typeof raw !== "string" || !allowed.includes(raw)) {
          issues.push({
            param: param.name,
            message: `Expected one of [${allowed.join(", ")}], got ${JSON.stringify(raw)}.`,
          });
          continue;
        }
        resolved[param.name] = raw;
        break;
      }
      case "string": {
        if (typeof raw !== "string") {
          issues.push({ param: param.name, message: `Expected a string, got ${JSON.stringify(raw)}.` });
          continue;
        }
        resolved[param.name] = raw;
        break;
      }
    }
  }

  return { ok: issues.length === 0, values: resolved, issues };
}

/**
 * Validates parameters, runs attached icLogic design rules (plus any extra rules),
 * applies numeric updates back into resolved values, and builds the `ConfiguratorPlan`.
 */
export function buildConfiguratorPlan(
  spec: ConfiguratorSpec,
  rawValues?: Readonly<Record<string, unknown>>,
  options?: ConfiguratorGenerateOptions & { extraRules?: readonly DesignRule[] },
):
  | { ok: true; plan: ConfiguratorPlan; values: ConfiguratorValues }
  | { ok: false; issues: ParamValidationIssue[] } {
  const validation = validateConfiguratorParams(spec, rawValues);
  if (!validation.ok) {
    return { ok: false, issues: validation.issues };
  }

  const finalValues: ConfiguratorValues = { ...validation.values };
  const rules = [...(spec.rules ?? []), ...(options?.extraRules ?? [])];
  const warnings: string[] = [];
  let appliedRules: string[] = [];

  if (rules.length > 0) {
    const numericVars: Record<string, number> = {};
    for (const [key, val] of Object.entries(finalValues)) {
      if (typeof val === "number") numericVars[key] = val;
      else if (typeof val === "boolean") numericVars[key] = val ? 1 : 0;
    }
    const evalResult = evaluateDesignRules(rules, numericVars);
    appliedRules = evalResult.triggered;
    warnings.push(...evalResult.warnings);
    for (const [key, updated] of Object.entries(evalResult.updates)) {
      const param = spec.params.find((p) => p.name === key);
      if (param?.type === "boolean") {
        finalValues[key] = updated !== 0;
      } else if (param?.type === "integer") {
        finalValues[key] = Math.round(updated);
      } else {
        finalValues[key] = updated;
      }
    }
  }

  const plan = spec.generate(finalValues, options);
  const mergedWarnings = [...warnings];
  for (const w of plan.warnings) {
    if (!mergedWarnings.includes(w)) mergedWarnings.push(w);
  }

  return {
    ok: true,
    values: finalValues,
    plan: {
      ...plan,
      warnings: mergedWarnings,
      appliedRules,
    },
  };
}

// ------------------------------------------------------------------ Card-style Assembly Manual helpers

/**
 * Builds structured, IKEA/Lego-inspired card-style assembly manual cards from
 * step inputs, complete with step numbering, quantity badges, fastener callouts,
 * and recommended camera views.
 */
export function buildAssemblyManualCards(steps: readonly AssemblyManualStepInput[]): AssemblyManualCard[] {
  const totalSteps = steps.length;
  return steps.map((step, index) => {
    const stepNumber = index + 1;
    const parts = step.parts.map((p) => ({
      id: p.id,
      name: p.name,
      quantity: Math.max(1, Math.round(p.quantity ?? 1)),
    }));
    const fasteners = (step.fasteners ?? []).map((f) => ({
      label: f.label,
      quantity: Math.max(1, Math.round(f.quantity)),
      ...(f.torqueNm !== undefined ? { torqueNm: f.torqueNm } : {}),
    }));
    const callouts: string[] = [
      ...parts.map((p) => `${p.quantity}× ${p.name}`),
      ...fasteners.map((f) =>
        f.torqueNm !== undefined ? `${f.quantity}× ${f.label} (${f.torqueNm} N·m)` : `${f.quantity}× ${f.label}`,
      ),
    ];
    return {
      stepNumber,
      totalSteps,
      badge: `Step ${stepNumber} of ${totalSteps}`,
      title: step.title,
      instruction: step.instruction,
      parts,
      fasteners,
      cameraView: step.cameraView ?? "isometric",
      callouts,
      ...(step.tip ? { tip: step.tip } : {}),
      ...(step.caution ? { caution: step.caution } : {}),
    };
  });
}
