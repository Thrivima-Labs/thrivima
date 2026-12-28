/**
 * MCP tools for Parametric Configurators and icLogic Design Rules:
 *  - `list_configurators`
 *  - `get_configurator_schema`
 *  - `run_configurator`
 *  - `save_configurator`
 *  - `run_design_rules`
 */
import type { Document, JsonSchema, Op, PartStudio, Tab, ToolDef } from "@graphicad/ai-core";
import {
  CONFIGURATORS_COLLECTION,
  DESIGN_RULES_COLLECTION,
  buildConfiguratorPlan,
  documentDesignRules,
  evalRuleExpr,
  evaluateDesignRules,
  getConfigurator,
  listConfigurators,
  validateRuleExpr,
  type ConfiguratorStep,
  type DesignRule,
  type StoredConfigurator,
} from "@graphicad/ai-core/src/configurator";

export interface LoadedDocument {
  doc: Document;
  branch: string;
  role?: string | null;
}

export interface ConfiguratorHost {
  loadDocument(documentId: string, branch?: string): Promise<LoadedDocument>;
  applyOp(
    documentId: string,
    branch: string,
    op: Op,
    label: string,
  ): Promise<{ ok: true; seq?: number } | { ok: false; error: string }>;
  /** Executes one generated GraphiCAD tool step against the target Component tab. */
  executeStep?(
    documentId: string,
    branch: string,
    tabId: string,
    step: ConfiguratorStep,
  ): Promise<{ ok: boolean; error?: string; result?: Record<string, unknown> }>;
}

const DOC_PROP: JsonSchema = {
  type: "string",
  minLength: 1,
  description: "Document id (from list_documents or create_document)",
};
const BRANCH_PROP: JsonSchema = {
  type: "string",
  minLength: 1,
  description: "Branch name; defaults to the document's default branch (main)",
};
const TAB_PROP: JsonSchema = {
  type: "string",
  minLength: 1,
  description: "Target Component tab id or name; defaults to the first Component tab",
};

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

function readOnlyError(role?: string | null): string | null {
  if (role === "viewer" || role === "commenter") {
    return `You have ${role} access to this document, so it cannot be changed.`;
  }
  return null;
}

function resolvePartStudioTab(doc: Document, tabKey?: unknown): { tab: Tab; studio: PartStudio } | { error: string } {
  const studios = Object.values(doc.tabs).filter(
    (t): t is Tab & { kind: { type: "part_studio" } & PartStudio } => t.kind.type === "part_studio",
  );
  if (studios.length === 0) {
    return { error: "Document has no Component (part_studio) tabs." };
  }
  if (typeof tabKey === "string" && tabKey.trim()) {
    const k = tabKey.trim();
    const hit = studios.find((t) => t.id === k || t.name.toLowerCase() === k.toLowerCase());
    if (!hit) {
      return {
        error: `No Component tab "${k}". Available: ${studios.map((s) => `${s.name} (${s.id})`).join(", ")}.`,
      };
    }
    return { tab: hit, studio: hit.kind };
  }
  return { tab: studios[0], studio: studios[0].kind };
}

const UNIT_SUFFIX_RE = /^\s*(.+?)\s*(mm|cm|m|in|inch|ft|deg|rad)\s*$/i;

/**
 * Parses a Component variable table into numeric values + preserved unit suffixes.
 * Evaluates dependent expressions (e.g. `"width / 2"`) in topological passes using the safe rule parser.
 */
export function parseComponentVariables(
  rawVars: Readonly<Record<string, string>>,
): { numeric: Record<string, number>; units: Record<string, string>; skipped: string[] } {
  const numeric: Record<string, number> = {};
  const units: Record<string, string> = {};
  const pending = new Map<string, { expr: string; unit?: string }>();

  for (const [name, raw] of Object.entries(rawVars)) {
    const trimmed = String(raw).trim();
    const m = UNIT_SUFFIX_RE.exec(trimmed);
    const exprBody = m ? m[1].trim() : trimmed;
    const unit = m ? m[2] : undefined;
    if (unit) units[name] = unit;
    // Strip inline unit tokens inside compound expressions like "2 * 42 mm" -> "2 * 42"
    const normalized = exprBody.replace(/\b(\d+(?:\.\d+)?)\s*(mm|cm|m|in|deg|rad)\b/gi, "$1");
    pending.set(name, { expr: normalized, unit });
  }

  for (let pass = 0; pass < pending.size + 1; pass++) {
    let resolvedAny = false;
    for (const [name, item] of [...pending.entries()]) {
      try {
        const val = evalRuleExpr(item.expr, numeric);
        if (Number.isFinite(val)) {
          numeric[name] = val;
          pending.delete(name);
          resolvedAny = true;
        }
      } catch {
        // Wait for dependent variable or skip if unparseable
      }
    }
    if (!resolvedAny) break;
  }

  return { numeric, units, skipped: [...pending.keys()] };
}

function formatUpdatedVar(val: number, unit?: string): string {
  const clean = Number.isInteger(val) ? String(val) : String(Math.round(val * 10000) / 10000);
  return unit ? `${clean} ${unit}` : clean;
}

function validateRulesArray(rules: readonly DesignRule[]): string | null {
  for (const r of rules) {
    if (!r || typeof r.id !== "string" || !r.id.trim()) {
      return "Every design rule must have a non-empty string id.";
    }
    if (typeof r.when !== "string" || !r.when.trim()) {
      return `Design rule "${r.id}" must have a non-empty "when" expression.`;
    }
    const whenCheck = validateRuleExpr(r.when);
    if (!whenCheck.ok) {
      return `Design rule "${r.id}" has invalid "when" expression: ${whenCheck.error}`;
    }
    if (!Array.isArray(r.actions) || r.actions.length === 0) {
      return `Design rule "${r.id}" must specify at least one action.`;
    }
    for (const a of r.actions) {
      if (a.type === "set_variable") {
        if (!a.target || typeof a.target !== "string") {
          return `Design rule "${r.id}" set_variable action needs a target variable name.`;
        }
        const exprCheck = validateRuleExpr(a.expr);
        if (!exprCheck.ok) {
          return `Design rule "${r.id}" set_variable(${a.target}) has invalid expr: ${exprCheck.error}`;
        }
      } else if (a.type === "clamp") {
        if (!a.target || typeof a.target !== "string") {
          return `Design rule "${r.id}" clamp action needs a target variable name.`;
        }
      } else if (a.type === "warn") {
        if (typeof a.message !== "string" || !a.message.trim()) {
          return `Design rule "${r.id}" warn action needs a message.`;
        }
      } else {
        return `Design rule "${r.id}" has unsupported action type.`;
      }
    }
  }
  return null;
}

export function configuratorMcpTools(host: ConfiguratorHost): ToolDef[] {
  return [
    {
      name: "list_configurators",
      description:
        "List available parametric configurators (built-in generators such as Gridfinity, enclosures, cabinets, and steel connections, plus any custom configurators saved in a document).",
      parameters: obj({
        category: { type: "string", description: "Optional category filter (e.g. storage, electronics, woodworking, structural)" },
        document_id: DOC_PROP,
        branch: BRANCH_PROP,
      }),
      async run(args) {
        let doc: Document | null = null;
        if (typeof args.document_id === "string" && args.document_id.trim()) {
          const loaded = await host.loadDocument(args.document_id.trim(), args.branch as string | undefined);
          doc = loaded.doc;
        }
        const configurators = listConfigurators({
          category: typeof args.category === "string" ? args.category : undefined,
          doc,
        });
        return {
          ok: true,
          count: configurators.length,
          configurators,
        };
      },
    },
    {
      name: "get_configurator_schema",
      description:
        "Return the full parameter schema, defaults, bounds, units, and attached icLogic design rules for a parametric configurator.",
      parameters: obj(
        {
          configurator_id: { type: "string", minLength: 1, description: "Configurator id from list_configurators" },
          document_id: DOC_PROP,
          branch: BRANCH_PROP,
        },
        ["configurator_id"],
      ),
      async run(args) {
        const id = String(args.configurator_id);
        let doc: Document | null = null;
        if (typeof args.document_id === "string" && args.document_id.trim()) {
          const loaded = await host.loadDocument(args.document_id.trim(), args.branch as string | undefined);
          doc = loaded.doc;
        }
        const spec = getConfigurator(id, doc);
        if (!spec) {
          const available = listConfigurators({ doc }).map((c) => c.id);
          return {
            ok: false,
            error: `Unknown configurator "${id}". Available: ${available.join(", ")}.`,
          };
        }
        return {
          ok: true,
          configurator: {
            id: spec.id,
            name: spec.name,
            category: spec.category,
            version: spec.version,
            description: spec.description,
            tags: spec.tags ?? [],
            params: spec.params,
            rules: spec.rules ?? [],
          },
        };
      },
    },
    {
      name: "run_configurator",
      description:
        "Validate parameters, evaluate attached icLogic design rules, build a parametric feature plan, and execute it into a Component (or return the plan without mutating when dry_run is true).",
      parameters: obj(
        {
          configurator_id: { type: "string", minLength: 1, description: "Configurator id from list_configurators" },
          params: { type: "object", description: "Parameter values matching get_configurator_schema; omitted fields use defaults" },
          document_id: DOC_PROP,
          branch: BRANCH_PROP,
          tab: TAB_PROP,
          prefix: { type: "string", description: "Optional prefix for variable and feature names" },
          plane: { type: "string", description: "Base sketch plane reference (default plane:top)" },
          dry_run: { type: "boolean", description: "When true, validate and return the plan without applying changes" },
        },
        ["configurator_id"],
      ),
      mutates: true,
      async run(args) {
        const id = String(args.configurator_id);
        const dryRun = Boolean(args.dry_run);
        const rawParams = (args.params && typeof args.params === "object" ? args.params : {}) as Record<string, unknown>;

        let loaded: LoadedDocument | null = null;
        if (typeof args.document_id === "string" && args.document_id.trim()) {
          loaded = await host.loadDocument(args.document_id.trim(), args.branch as string | undefined);
        }

        const spec = getConfigurator(id, loaded?.doc);
        if (!spec) {
          return { ok: false, error: `Unknown configurator "${id}".` };
        }

        const built = buildConfiguratorPlan(spec, rawParams, {
          prefix: typeof args.prefix === "string" ? args.prefix : undefined,
          plane: typeof args.plane === "string" ? args.plane : undefined,
        });

        if (!built.ok) {
          return {
            ok: false,
            error: `Invalid parameters for "${id}": ${built.issues.map((i) => `${i.param}: ${i.message}`).join("; ")}`,
            issues: built.issues,
          };
        }

        if (dryRun) {
          return {
            ok: true,
            dry_run: true,
            resolved_params: built.values,
            plan: built.plan,
          };
        }

        if (!loaded || typeof args.document_id !== "string" || !args.document_id.trim()) {
          return {
            ok: false,
            error: "document_id is required when dry_run is false (pass dry_run: true to preview without a document).",
          };
        }

        const ro = readOnlyError(loaded.role);
        if (ro) return { ok: false, error: ro };

        const tabRes = resolvePartStudioTab(loaded.doc, args.tab);
        if ("error" in tabRes) return { ok: false, error: tabRes.error };

        const documentId = args.document_id.trim();
        const executed: Array<{ tool: string; note?: string; ok: boolean; result?: Record<string, unknown>; error?: string }> = [];

        if (host.executeStep) {
          for (const step of built.plan.steps) {
            const res = await host.executeStep(documentId, loaded.branch, tabRes.tab.id, step);
            executed.push({
              tool: step.tool,
              ...(step.note ? { note: step.note } : {}),
              ok: res.ok,
              ...(res.result ? { result: res.result } : {}),
              ...(res.error ? { error: res.error } : {}),
            });
            if (!res.ok) {
              return {
                ok: false,
                error: `Configurator step "${step.tool}" failed: ${res.error ?? "unknown error"}`,
                executed_steps: executed,
                plan: built.plan,
              };
            }
          }
          return {
            ok: true,
            dry_run: false,
            tab_id: tabRes.tab.id,
            resolved_params: built.values,
            executed_count: executed.length,
            executed_steps: executed,
            plan: built.plan,
            document: { id: documentId, branch: loaded.branch },
          };
        }

        // Fallback when host only exposes raw Op persistence: apply parametric variables directly
        const varOps: Op[] = Object.entries(built.plan.variables).map(([name, expr]) => ({
          op: "set_variable",
          tab: tabRes.tab.id,
          name,
          expr,
        }));
        if (varOps.length > 0) {
          const applied = await host.applyOp(
            documentId,
            loaded.branch,
            varOps.length === 1 ? varOps[0] : { op: "batch", ops: varOps },
            `Configurator ${spec.name}: set variables`,
          );
          if (!applied.ok) return { ok: false, error: applied.error };
        }
        return {
          ok: true,
          dry_run: false,
          tab_id: tabRes.tab.id,
          resolved_params: built.values,
          applied_variables: Object.keys(built.plan.variables),
          pending_steps: built.plan.steps.filter((s) => s.tool !== "set_variables"),
          plan: built.plan,
          document: { id: documentId, branch: loaded.branch },
        };
      },
    },
    {
      name: "save_configurator",
      description:
        "Save a custom parametric configurator into collections['configurators'] and/or icLogic design rules into collections['design_rules'] of a document.",
      parameters: obj(
        {
          document_id: DOC_PROP,
          branch: BRANCH_PROP,
          tab: TAB_PROP,
          configurator: {
            type: "object",
            description: "Custom StoredConfigurator definition (id, name, category, version, description, params, rules?, variables?, steps?)",
          },
          rules: {
            type: "array",
            description: "Optional list of icLogic DesignRule objects to save in collections['design_rules']",
          },
        },
        ["document_id"],
      ),
      mutates: true,
      async run(args) {
        const documentId = String(args.document_id).trim();
        const loaded = await host.loadDocument(documentId, args.branch as string | undefined);
        const ro = readOnlyError(loaded.role);
        if (ro) return { ok: false, error: ro };

        const tabRes = resolvePartStudioTab(loaded.doc, args.tab);
        if ("error" in tabRes) return { ok: false, error: tabRes.error };

        const configurator = args.configurator as StoredConfigurator | undefined;
        const rules = args.rules as DesignRule[] | undefined;
        if (!configurator && (!rules || rules.length === 0)) {
          return { ok: false, error: "Provide at least one of 'configurator' or 'rules' to save." };
        }

        const ops: Op[] = [];
        let savedConfiguratorId: string | undefined;
        const savedRuleIds: string[] = [];

        if (configurator) {
          if (!configurator.id || !configurator.name || !Array.isArray(configurator.params)) {
            return {
              ok: false,
              error: "configurator must include id, name, and params array.",
            };
          }
          if (configurator.rules && configurator.rules.length > 0) {
            const ruleErr = validateRulesArray(configurator.rules);
            if (ruleErr) return { ok: false, error: ruleErr };
          }
          ops.push({
            op: "set_entry",
            tab: tabRes.tab.id,
            collection: CONFIGURATORS_COLLECTION,
            id: configurator.id,
            value: {
              ...configurator,
              category: configurator.category || "custom",
              version: configurator.version || "1.0.0",
              description: configurator.description || configurator.name,
            },
          });
          savedConfiguratorId = configurator.id;
        }

        if (rules && rules.length > 0) {
          const ruleErr = validateRulesArray(rules);
          if (ruleErr) return { ok: false, error: ruleErr };
          for (const rule of rules) {
            ops.push({
              op: "set_entry",
              tab: tabRes.tab.id,
              collection: DESIGN_RULES_COLLECTION,
              id: rule.id,
              value: rule,
            });
            savedRuleIds.push(rule.id);
          }
        }

        const op: Op = ops.length === 1 ? ops[0] : { op: "batch", ops };
        const label = savedConfiguratorId
          ? `Save configurator ${savedConfiguratorId}`
          : `Save ${savedRuleIds.length} design rule(s)`;
        const applied = await host.applyOp(documentId, loaded.branch, op, label);
        if (!applied.ok) return { ok: false, error: applied.error };

        return {
          ok: true,
          tab_id: tabRes.tab.id,
          ...(savedConfiguratorId ? { configurator_id: savedConfiguratorId } : {}),
          ...(savedRuleIds.length > 0 ? { rule_ids: savedRuleIds } : {}),
          document: { id: documentId, branch: loaded.branch },
        };
      },
    },
    {
      name: "run_design_rules",
      description:
        "Evaluate saved icLogic design rules (collections['design_rules']) against a Component's current variables, returning warnings and suggested updates, and optionally applying updates when apply is true.",
      parameters: obj(
        {
          document_id: DOC_PROP,
          branch: BRANCH_PROP,
          tab: TAB_PROP,
          apply: { type: "boolean", description: "When true, write updated variable values back to the Component (default false)" },
          extra_rules: { type: "array", description: "Optional ad-hoc DesignRule entries evaluated alongside saved rules" },
        },
        ["document_id"],
      ),
      mutates: true,
      async run(args) {
        const documentId = String(args.document_id).trim();
        const apply = Boolean(args.apply);
        const loaded = await host.loadDocument(documentId, args.branch as string | undefined);
        if (apply) {
          const ro = readOnlyError(loaded.role);
          if (ro) return { ok: false, error: ro };
        }

        const tabRes = resolvePartStudioTab(loaded.doc, args.tab);
        if ("error" in tabRes) return { ok: false, error: tabRes.error };

        const savedRules = documentDesignRules(loaded.doc, tabRes.tab.id);
        const extraRules = Array.isArray(args.extra_rules) ? (args.extra_rules as DesignRule[]) : [];
        if (extraRules.length > 0) {
          const ruleErr = validateRulesArray(extraRules);
          if (ruleErr) return { ok: false, error: ruleErr };
        }

        const allRules = [...savedRules, ...extraRules];
        const mergedRawVars: Record<string, string> = {
          ...(loaded.doc.variables ?? {}),
          ...tabRes.studio.variables,
        };
        const { numeric, units, skipped } = parseComponentVariables(mergedRawVars);

        const evalResult = evaluateDesignRules(allRules, numeric);
        const formattedUpdates: Record<string, string> = {};
        for (const [key, val] of Object.entries(evalResult.updates)) {
          formattedUpdates[key] = formatUpdatedVar(val, units[key]);
        }

        let appliedCount = 0;
        if (apply && Object.keys(formattedUpdates).length > 0) {
          const ops: Op[] = Object.entries(formattedUpdates).map(([name, expr]) => ({
            op: "set_variable",
            tab: tabRes.tab.id,
            name,
            expr,
          }));
          const op: Op = ops.length === 1 ? ops[0] : { op: "batch", ops };
          const res = await host.applyOp(
            documentId,
            loaded.branch,
            op,
            `Apply ${ops.length} design rule variable update(s)`,
          );
          if (!res.ok) return { ok: false, error: res.error };
          appliedCount = ops.length;
        }

        return {
          ok: true,
          tab_id: tabRes.tab.id,
          rule_count: allRules.length,
          triggered: evalResult.triggered,
          warnings: evalResult.warnings,
          updates: evalResult.updates,
          formatted_updates: formattedUpdates,
          applied: apply && appliedCount > 0,
          applied_count: appliedCount,
          iterations: evalResult.iterations,
          cycle_capped: evalResult.cycleCapped,
          ...(skipped.length > 0 ? { skipped_variables: skipped } : {}),
          document: { id: documentId, branch: loaded.branch },
        };
      },
    },
  ];
}
