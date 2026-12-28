/**
 * Verification MCP tools:
 * - Persistent Document Design Requirements (add, edit, delete, list, check)
 * - Read-Only Pre-Edit Impact Analysis (analyze_impact)
 * - 1D Tolerance Stack-Up Calculator (create, evaluate, list, delete)
 *
 * CRUD tools persist items into `PartStudio.collections["requirements"]` and
 * `PartStudio.collections["stackups"]` via `Op::SetEntry` (`set_entry`), giving
 * full undo/redo, branching, and real-time collaboration sync with zero DB schema
 * changes.
 */
import type { Document, JsonSchema, Op, PartStudio, ToolDef } from "@graphicad/ai-core";
import { RestError } from "./rest";

export const REQUIREMENTS_COLLECTION = "requirements";
export const STACKUPS_COLLECTION = "stackups";

/** Minimal structural REST surface satisfied by `Rest` and unit test mocks. */
export interface VerificationRest {
  document(id: string): Promise<{ id: string; name: string; default_branch?: string }>;
  head(id: string, branch: string): Promise<{ id: string; name: string; seq: number; doc: Document }>;
  postOp(id: string, branch: string, op: Op, label?: string): Promise<{ seq: number; summary: string }>;
  request<T>(method: string, path: string, body?: unknown): Promise<T>;
}

const DOC_ARGS: Record<string, JsonSchema> = {
  document_id: { type: "string", minLength: 1, description: "Document id (from list_documents or create_document)" },
  branch: { type: "string", minLength: 1, description: "Branch name; default the document's default branch (main)" },
  tab: { type: "string", minLength: 1, description: "Component tab id or name; default the first Component" },
};

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

const METRIC_SCHEMA: JsonSchema = {
  type: "object",
  description:
    "Metric to evaluate: { kind: 'mass_g' | 'volume_mm3' | 'bbox_extent' | 'body_count' | 'clearance_mm' | 'hole_count' | 'parameter' | 'min_wall_mm' | 'zero_errors', ... }",
  properties: {
    kind: {
      type: "string",
      enum: ["mass_g", "volume_mm3", "bbox_extent", "body_count", "clearance_mm", "hole_count", "parameter", "min_wall_mm", "zero_errors"],
    },
    body: { type: "string", description: "Body id or name (for mass_g, volume_mm3, bbox_extent, min_wall_mm)" },
    density_g_cm3: { type: "number", exclusiveMinimum: 0, description: "Override density in g/cm³ (for mass_g)" },
    axis: { type: "string", enum: ["x", "y", "z", "max", "min"], description: "Axis for bbox_extent" },
    body_a: { type: "string", description: "First body id or name (for clearance_mm)" },
    body_b: { type: "string", description: "Second body id or name (for clearance_mm)" },
    diameter_mm: { type: "number", exclusiveMinimum: 0, description: "Optional hole diameter filter in mm (for hole_count)" },
    tolerance_mm: { type: "number", minimum: 0, description: "Diameter match tolerance in mm (for hole_count; default 0.25)" },
    name: { type: "string", minLength: 1, description: "Variable name (for parameter, e.g. 'wall' or '#wall')" },
  },
  required: ["kind"],
  additionalProperties: false,
};

const COMPARISON_OP_SCHEMA: JsonSchema = {
  type: "string",
  enum: ["lte", "gte", "eq", "between"],
  description: "Comparison operator: lte (<=), gte (>=), eq (within tolerance), between (target <= actual <= target_max)",
};

const CONTRIBUTOR_SCHEMA: JsonSchema = obj(
  {
    name: { type: "string", minLength: 1, description: "Contributor label (e.g. 'Housing pocket')" },
    nominal_mm: { type: "number", description: "Nominal dimension in mm (fallback if variable not linked/found)" },
    variable: { type: "string", minLength: 1, description: "Optional linked #variable name from Component/Document variables" },
    sign: { type: "integer", enum: [1, -1], description: "Direction in 1D loop: +1 increases gap, -1 decreases gap (default 1)" },
    plus_tol: { type: "number", minimum: 0, description: "Upper tolerance magnitude in mm (e.g. 0.1)" },
    minus_tol: { type: "number", minimum: 0, description: "Lower tolerance magnitude in mm (e.g. 0.1)" },
    distribution: { type: "string", enum: ["normal", "uniform"], description: "Distribution model (default normal)" },
    sigma: { type: "number", exclusiveMinimum: 0, description: "Half-band sigma for normal distribution (default 3.0)" },
  },
  ["name", "nominal_mm", "plus_tol", "minus_tol"],
);

const IMPACT_ACTION_SCHEMA: JsonSchema = {
  type: "object",
  description:
    "Proposed edit to analyze read-only: { kind: 'delete_feature' | 'suppress_feature' | 'edit_variable' | 'edit_feature', ... }",
  properties: {
    kind: {
      type: "string",
      enum: ["delete_feature", "suppress_feature", "edit_variable", "edit_feature"],
    },
    feature_id: { type: "string", minLength: 1, description: "Feature id (for delete_feature, suppress_feature, edit_feature)" },
    name: { type: "string", minLength: 1, description: "Variable name (for edit_variable)" },
    expression: { type: "string", minLength: 1, description: "New expression (for edit_variable, e.g. '12 mm')" },
    params: {
      type: "object",
      description: "Map of parameter key -> ParamValue ({ t, v }) for edit_feature",
      additionalProperties: true,
    },
  },
  required: ["kind"],
  additionalProperties: false,
};

function failure(e: unknown): { ok: false; error: string } {
  if (e instanceof RestError) {
    const m = /failed \(\d+\): (.*)\.$/s.exec(e.message);
    return { ok: false, error: m ? m[1] : e.message };
  }
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

let idCounter = 0;
function makeId(prefix: string): string {
  idCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${idCounter.toString(36)}`;
}

async function resolveStudio(
  rest: VerificationRest,
  args: Record<string, unknown>,
): Promise<{
  docId: string;
  branch: string;
  tabId: string;
  tabName: string;
  studio: PartStudio;
}> {
  const docId = String(args.document_id);
  const info = await rest.document(docId);
  const branch = typeof args.branch === "string" && args.branch.trim() ? args.branch.trim() : info.default_branch ?? "main";
  const head = await rest.head(info.id, branch);
  const tabs = Object.values(head.doc.tabs).sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
  const want = typeof args.tab === "string" && args.tab.trim() ? args.tab.trim() : undefined;
  const tab = want
    ? tabs.find((t) => t.id === want || t.name.toLowerCase() === want.toLowerCase())
    : tabs.find((t) => t.kind.type === "part_studio");
  if (!tab) {
    throw new Error(
      want
        ? `No Component tab ${JSON.stringify(want)}; available tabs: ${tabs.map((t) => `${t.name} (${t.id})`).join(", ")}`
        : "This document has no Component tab.",
    );
  }
  if (tab.kind.type !== "part_studio") {
    throw new Error(`Tab ${JSON.stringify(tab.name)} (${tab.id}) is a ${tab.kind.type} tab, not a Component.`);
  }
  return { docId: info.id, branch, tabId: tab.id, tabName: tab.name, studio: tab.kind };
}

function validateMetric(metric: Record<string, unknown>): string | null {
  const kind = metric.kind;
  if (kind === "bbox_extent" && typeof metric.axis !== "string") return "metric.axis is required for bbox_extent (x, y, z, max, or min)";
  if (kind === "clearance_mm" && (typeof metric.body_a !== "string" || typeof metric.body_b !== "string")) {
    return "metric.body_a and metric.body_b are required for clearance_mm";
  }
  if (kind === "parameter" && typeof metric.name !== "string") return "metric.name is required for parameter";
  return null;
}

function validateImpactAction(action: Record<string, unknown>): string | null {
  const kind = action.kind;
  if ((kind === "delete_feature" || kind === "suppress_feature") && typeof action.feature_id !== "string") {
    return `action.feature_id is required for ${kind}`;
  }
  if (kind === "edit_variable" && (typeof action.name !== "string" || typeof action.expression !== "string")) {
    return "action.name and action.expression are required for edit_variable";
  }
  if (kind === "edit_feature" && (typeof action.feature_id !== "string" || !action.params || typeof action.params !== "object")) {
    return "action.feature_id and action.params are required for edit_feature";
  }
  return null;
}

export function verificationMcpTools(rest: VerificationRest): ToolDef[] {
  return [
    {
      name: "add_requirement",
      description:
        "Add a persistent design requirement to a Component (stored in PartStudio.collections['requirements'] via undoable set_entry op). Supports mass_g, volume_mm3, bbox_extent, body_count, clearance_mm, hole_count, parameter, min_wall_mm, and zero_errors.",
      parameters: obj(
        {
          ...DOC_ARGS,
          id: { type: "string", minLength: 1, description: "Optional requirement id (auto-generated if omitted)" },
          name: { type: "string", minLength: 1, description: "Human-readable requirement name" },
          description: { type: "string", description: "Optional rationale or spec reference" },
          enabled: { type: "boolean", description: "Whether this requirement is active (default true)" },
          metric: METRIC_SCHEMA,
          op: COMPARISON_OP_SCHEMA,
          target: { type: "number", description: "Target value (or lower bound for 'between')" },
          target_max: { type: "number", description: "Upper bound (required when op is 'between')" },
          tolerance: { type: "number", minimum: 0, description: "Tolerance for 'eq' (default 1e-3)" },
          unit: { type: "string", description: "Optional display unit override" },
        },
        ["document_id", "name", "metric", "op", "target"],
      ),
      mutates: true,
      async run(args) {
        try {
          const metric = args.metric as Record<string, unknown>;
          const metricErr = validateMetric(metric);
          if (metricErr) return { ok: false, error: metricErr };
          if (args.op === "between" && typeof args.target_max !== "number") {
            return { ok: false, error: "target_max is required when op is 'between'" };
          }
          const target = await resolveStudio(rest, args);
          const id = typeof args.id === "string" && args.id.trim() ? args.id.trim() : makeId("req");
          const requirement: Record<string, unknown> = {
            id,
            name: String(args.name),
            ...(typeof args.description === "string" ? { description: args.description } : {}),
            enabled: args.enabled !== false,
            metric,
            op: args.op,
            target: Number(args.target),
            ...(typeof args.target_max === "number" ? { target_max: args.target_max } : {}),
            ...(typeof args.tolerance === "number" ? { tolerance: args.tolerance } : {}),
            ...(typeof args.unit === "string" ? { unit: args.unit } : {}),
          };
          const op: Op = {
            op: "set_entry",
            tab: target.tabId,
            collection: REQUIREMENTS_COLLECTION,
            id,
            value: requirement,
          };
          const applied = await rest.postOp(target.docId, target.branch, op, `Agent: add requirement ${requirement.name}`);
          return {
            ok: true,
            requirement,
            seq: applied.seq,
            document: { id: target.docId, branch: target.branch, tab: target.tabId },
          };
        } catch (e) {
          return failure(e);
        }
      },
    },
    {
      name: "edit_requirement",
      description: "Edit an existing persistent design requirement on a Component (undoable set_entry op).",
      parameters: obj(
        {
          ...DOC_ARGS,
          id: { type: "string", minLength: 1, description: "Requirement id to update" },
          name: { type: "string", minLength: 1 },
          description: { type: "string" },
          enabled: { type: "boolean" },
          metric: METRIC_SCHEMA,
          op: COMPARISON_OP_SCHEMA,
          target: { type: "number" },
          target_max: { type: "number" },
          tolerance: { type: "number", minimum: 0 },
          unit: { type: "string" },
        },
        ["document_id", "id"],
      ),
      mutates: true,
      async run(args) {
        try {
          if (args.metric) {
            const metricErr = validateMetric(args.metric as Record<string, unknown>);
            if (metricErr) return { ok: false, error: metricErr };
          }
          const target = await resolveStudio(rest, args);
          const id = String(args.id);
          const existing = (target.studio.collections?.[REQUIREMENTS_COLLECTION]?.[id] ?? null) as Record<string, unknown> | null;
          if (!existing) {
            return { ok: false, error: `Requirement ${JSON.stringify(id)} not found in tab ${target.tabName}.` };
          }
          const updated: Record<string, unknown> = {
            ...existing,
            id,
            ...(args.name !== undefined ? { name: args.name } : {}),
            ...(args.description !== undefined ? { description: args.description } : {}),
            ...(args.enabled !== undefined ? { enabled: args.enabled } : {}),
            ...(args.metric !== undefined ? { metric: args.metric } : {}),
            ...(args.op !== undefined ? { op: args.op } : {}),
            ...(args.target !== undefined ? { target: args.target } : {}),
            ...(args.target_max !== undefined ? { target_max: args.target_max } : {}),
            ...(args.tolerance !== undefined ? { tolerance: args.tolerance } : {}),
            ...(args.unit !== undefined ? { unit: args.unit } : {}),
          };
          if (updated.op === "between" && typeof updated.target_max !== "number") {
            return { ok: false, error: "target_max is required when op is 'between'" };
          }
          const op: Op = {
            op: "set_entry",
            tab: target.tabId,
            collection: REQUIREMENTS_COLLECTION,
            id,
            value: updated,
          };
          const applied = await rest.postOp(target.docId, target.branch, op, `Agent: edit requirement ${updated.name ?? id}`);
          return {
            ok: true,
            requirement: updated,
            seq: applied.seq,
            document: { id: target.docId, branch: target.branch, tab: target.tabId },
          };
        } catch (e) {
          return failure(e);
        }
      },
    },
    {
      name: "delete_requirement",
      description: "Delete a persistent design requirement from a Component (undoable set_entry null op).",
      parameters: obj(
        {
          ...DOC_ARGS,
          id: { type: "string", minLength: 1, description: "Requirement id to delete" },
        },
        ["document_id", "id"],
      ),
      mutates: true,
      async run(args) {
        try {
          const target = await resolveStudio(rest, args);
          const id = String(args.id);
          const existing = target.studio.collections?.[REQUIREMENTS_COLLECTION]?.[id];
          if (!existing) {
            return { ok: false, error: `Requirement ${JSON.stringify(id)} not found in tab ${target.tabName}.` };
          }
          const op: Op = {
            op: "set_entry",
            tab: target.tabId,
            collection: REQUIREMENTS_COLLECTION,
            id,
            value: null,
          };
          const applied = await rest.postOp(target.docId, target.branch, op, `Agent: delete requirement ${id}`);
          return {
            ok: true,
            deleted: id,
            seq: applied.seq,
            document: { id: target.docId, branch: target.branch, tab: target.tabId },
          };
        } catch (e) {
          return failure(e);
        }
      },
    },
    {
      name: "list_requirements",
      description: "List all persistent design requirements stored on a Component. Read-only.",
      parameters: obj({ ...DOC_ARGS }, ["document_id"]),
      async run(args) {
        try {
          const target = await resolveStudio(rest, args);
          const raw = target.studio.collections?.[REQUIREMENTS_COLLECTION] ?? {};
          const requirements = Object.entries(raw)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([id, v]) => ({ id, ...(v as Record<string, unknown>) }));
          return {
            ok: true,
            count: requirements.length,
            requirements,
            document: { id: target.docId, branch: target.branch, tab: target.tabId },
          };
        } catch (e) {
          return failure(e);
        }
      },
    },
    {
      name: "check_requirements",
      description:
        "Evaluate all persistent design requirements (or ad-hoc override items) against the exact regenerated OCCT B-Rep geometry of a Component. Returns pass/fail, actual values, and signed margins. Read-only.",
      parameters: obj(
        {
          ...DOC_ARGS,
          configuration: { type: "string", minLength: 1, description: "Optional configuration name" },
          items: {
            type: "array",
            description: "Optional ad-hoc requirements list to evaluate instead of the stored requirements",
            items: obj(
              {
                id: { type: "string", minLength: 1 },
                name: { type: "string", minLength: 1 },
                description: { type: "string" },
                enabled: { type: "boolean" },
                metric: METRIC_SCHEMA,
                op: COMPARISON_OP_SCHEMA,
                target: { type: "number" },
                target_max: { type: "number" },
                tolerance: { type: "number", minimum: 0 },
                unit: { type: "string" },
              },
              ["id", "name", "metric", "op", "target"],
            ),
          },
        },
        ["document_id"],
      ),
      async run(args) {
        try {
          const target = await resolveStudio(rest, args);
          const body: Record<string, unknown> = {
            tab: target.tabId,
            ...(typeof args.configuration === "string" ? { configuration: args.configuration } : {}),
            ...(Array.isArray(args.items) ? { items: args.items } : {}),
          };
          const report = await rest.request<Record<string, unknown>>(
            "POST",
            `/documents/${target.docId}/branches/${encodeURIComponent(target.branch)}/requirements/check`,
            body,
          );
          return {
            ok: typeof report.ok === "boolean" ? report.ok : true,
            ...report,
            document: { id: target.docId, branch: target.branch, tab: target.tabId },
          };
        } catch (e) {
          return failure(e);
        }
      },
    },
    {
      name: "analyze_impact",
      description:
        "Read-only pre-edit impact analysis: predicts direct and transitive downstream dependents, runs an in-memory dry-run OCCT rebuild for a proposed delete_feature, suppress_feature, edit_variable, or edit_feature action, and reports broken features, volume/bbox deltas, requirement regressions/fixes, and risk_level (low|medium|high|breaking). Never modifies the document.",
      parameters: obj(
        {
          ...DOC_ARGS,
          configuration: { type: "string", minLength: 1, description: "Optional configuration name" },
          action: IMPACT_ACTION_SCHEMA,
        },
        ["document_id", "action"],
      ),
      async run(args) {
        try {
          const action = args.action as Record<string, unknown>;
          const actionErr = validateImpactAction(action);
          if (actionErr) return { ok: false, error: actionErr };
          const target = await resolveStudio(rest, args);
          const body: Record<string, unknown> = {
            tab: target.tabId,
            ...(typeof args.configuration === "string" ? { configuration: args.configuration } : {}),
            action,
          };
          const report = await rest.request<Record<string, unknown>>(
            "POST",
            `/documents/${target.docId}/branches/${encodeURIComponent(target.branch)}/impact`,
            body,
          );
          return {
            ok: typeof report.ok === "boolean" ? report.ok : true,
            ...report,
            document: { id: target.docId, branch: target.branch, tab: target.tabId },
          };
        } catch (e) {
          return failure(e);
        }
      },
    },
    {
      name: "create_tolerance_stackup",
      description:
        "Create (or replace) a persistent 1D tolerance stack-up on a Component (stored in PartStudio.collections['stackups'] via undoable set_entry op). Contributors can link to #variables for live nominal updates.",
      parameters: obj(
        {
          ...DOC_ARGS,
          id: { type: "string", minLength: 1, description: "Optional stack-up id (auto-generated if omitted)" },
          name: { type: "string", minLength: 1, description: "Stack-up name (e.g. 'Shaft axial clearance')" },
          description: { type: "string" },
          target_min: { type: "number", description: "Lower specification limit (LSL) in mm" },
          target_max: { type: "number", description: "Upper specification limit (USL) in mm" },
          contributors: { type: "array", minItems: 1, items: CONTRIBUTOR_SCHEMA, description: "Ordered 1D tolerance loop contributors" },
          monte_carlo_samples: { type: "integer", minimum: 100, maximum: 1_000_000, description: "Monte Carlo sample count (default 10000)" },
          seed: { type: "integer", minimum: 0, description: "Deterministic PRNG seed (default 42)" },
        },
        ["document_id", "name", "contributors"],
      ),
      mutates: true,
      async run(args) {
        try {
          const target = await resolveStudio(rest, args);
          const id = typeof args.id === "string" && args.id.trim() ? args.id.trim() : makeId("stk");
          const contributors = (args.contributors as Record<string, unknown>[]).map((c) => ({
            sign: 1,
            distribution: "normal",
            sigma: 3.0,
            ...c,
          }));
          const stackup: Record<string, unknown> = {
            id,
            name: String(args.name),
            ...(typeof args.description === "string" ? { description: args.description } : {}),
            ...(typeof args.target_min === "number" ? { target_min: args.target_min } : {}),
            ...(typeof args.target_max === "number" ? { target_max: args.target_max } : {}),
            contributors,
            monte_carlo_samples: typeof args.monte_carlo_samples === "number" ? args.monte_carlo_samples : 10_000,
            seed: typeof args.seed === "number" ? args.seed : 42,
          };
          const op: Op = {
            op: "set_entry",
            tab: target.tabId,
            collection: STACKUPS_COLLECTION,
            id,
            value: stackup,
          };
          const applied = await rest.postOp(target.docId, target.branch, op, `Agent: create tolerance stackup ${stackup.name}`);
          return {
            ok: true,
            stackup,
            seq: applied.seq,
            document: { id: target.docId, branch: target.branch, tab: target.tabId },
          };
        } catch (e) {
          return failure(e);
        }
      },
    },
    {
      name: "evaluate_tolerance_stackup",
      description:
        "Evaluate a stored (stackup_id) or inline 1D tolerance stack-up with Worst-Case, RSS (3σ), Modified RSS (Bender k=1.5), deterministic seeded Monte Carlo (Cpk, DPMO, p01/p99), and contributor variance sensitivity breakdown. Read-only.",
      parameters: obj(
        {
          ...DOC_ARGS,
          configuration: { type: "string", minLength: 1, description: "Optional configuration name for linked #variables" },
          stackup_id: { type: "string", minLength: 1, description: "Stored stack-up id to evaluate" },
          stackup: obj(
            {
              id: { type: "string", minLength: 1 },
              name: { type: "string", minLength: 1 },
              description: { type: "string" },
              target_min: { type: "number" },
              target_max: { type: "number" },
              contributors: { type: "array", minItems: 1, items: CONTRIBUTOR_SCHEMA },
              monte_carlo_samples: { type: "integer", minimum: 100, maximum: 1_000_000 },
              seed: { type: "integer", minimum: 0 },
            },
            ["name", "contributors"],
          ),
        },
        ["document_id"],
      ),
      async run(args) {
        try {
          if (!args.stackup_id && !args.stackup) {
            return { ok: false, error: "Provide either stackup_id or an inline stackup definition." };
          }
          const target = await resolveStudio(rest, args);
          const inline = args.stackup
            ? { id: "inline", ...(args.stackup as Record<string, unknown>) }
            : undefined;
          const body: Record<string, unknown> = {
            tab: target.tabId,
            ...(typeof args.configuration === "string" ? { configuration: args.configuration } : {}),
            ...(typeof args.stackup_id === "string" ? { stackup_id: args.stackup_id } : {}),
            ...(inline ? { stackup: inline } : {}),
          };
          const report = await rest.request<Record<string, unknown>>(
            "POST",
            `/documents/${target.docId}/branches/${encodeURIComponent(target.branch)}/stackup/evaluate`,
            body,
          );
          return {
            ok: true,
            report,
            document: { id: target.docId, branch: target.branch, tab: target.tabId },
          };
        } catch (e) {
          return failure(e);
        }
      },
    },
    {
      name: "list_tolerance_stackups",
      description: "List all persistent 1D tolerance stack-ups stored on a Component. Read-only.",
      parameters: obj({ ...DOC_ARGS }, ["document_id"]),
      async run(args) {
        try {
          const target = await resolveStudio(rest, args);
          const raw = target.studio.collections?.[STACKUPS_COLLECTION] ?? {};
          const stackups = Object.entries(raw)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([id, v]) => ({ id, ...(v as Record<string, unknown>) }));
          return {
            ok: true,
            count: stackups.length,
            stackups,
            document: { id: target.docId, branch: target.branch, tab: target.tabId },
          };
        } catch (e) {
          return failure(e);
        }
      },
    },
    {
      name: "delete_tolerance_stackup",
      description: "Delete a persistent 1D tolerance stack-up from a Component (undoable set_entry null op).",
      parameters: obj(
        {
          ...DOC_ARGS,
          id: { type: "string", minLength: 1, description: "Stack-up id to delete" },
        },
        ["document_id", "id"],
      ),
      mutates: true,
      async run(args) {
        try {
          const target = await resolveStudio(rest, args);
          const id = String(args.id);
          const existing = target.studio.collections?.[STACKUPS_COLLECTION]?.[id];
          if (!existing) {
            return { ok: false, error: `Tolerance stack-up ${JSON.stringify(id)} not found in tab ${target.tabName}.` };
          }
          const op: Op = {
            op: "set_entry",
            tab: target.tabId,
            collection: STACKUPS_COLLECTION,
            id,
            value: null,
          };
          const applied = await rest.postOp(target.docId, target.branch, op, `Agent: delete tolerance stackup ${id}`);
          return {
            ok: true,
            deleted: id,
            seq: applied.seq,
            document: { id: target.docId, branch: target.branch, tab: target.tabId },
          };
        } catch (e) {
          return failure(e);
        }
      },
    },
  ];
}
