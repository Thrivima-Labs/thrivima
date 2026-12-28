/**
 * MCP tools for Selection-Aware Custom User Tools:
 *  - `create_custom_tool`
 *  - `list_custom_tools`
 *  - `edit_custom_tool`
 *  - `delete_custom_tool`
 *  - `run_custom_tool`
 */
import type { Document, JsonSchema, Op, PartStudio, Tab, ToolDef } from "@graphicad/ai-core";
import {
  CUSTOM_TOOLS_COLLECTION,
  documentCustomTools,
  getCustomTool,
  listCustomTools,
  resolveCustomToolPlan,
  validateCustomToolDef,
  type CustomToolCreator,
  type CustomToolDef,
  type CustomToolInput,
  type CustomToolMode,
  type CustomToolResolvedStep,
  type CustomToolScriptOperation,
  type CustomToolStep,
  type SelectionContext,
} from "@graphicad/ai-core/src/customTools";

export interface LoadedCustomToolsDocument {
  doc: Document;
  branch: string;
  role?: string | null;
}

export interface CustomToolsHost {
  loadDocument(documentId: string, branch?: string): Promise<LoadedCustomToolsDocument>;
  applyOp(
    documentId: string,
    branch: string,
    op: Op,
    label: string,
  ): Promise<{ ok: true; seq?: number } | { ok: false; error: string }>;
  /** Executes one resolved GraphiCAD tool step against the target Component tab. */
  executeStep?(
    documentId: string,
    branch: string,
    tabId: string,
    step: CustomToolResolvedStep,
  ): Promise<{ ok: boolean; error?: string; result?: Record<string, unknown> }>;
}

export const CUSTOM_TOOL_NAMES = [
  "create_custom_tool",
  "list_custom_tools",
  "edit_custom_tool",
  "delete_custom_tool",
  "run_custom_tool",
] as const;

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

function parseSelectionContext(raw: unknown): SelectionContext | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const toStrArray = (v: unknown): string[] | undefined => {
    if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
    if (typeof v === "string" && v.trim()) return [v.trim()];
    return undefined;
  };
  return {
    faces: toStrArray(r.faces ?? r.face),
    edges: toStrArray(r.edges ?? r.edge),
    bodies: toStrArray(r.bodies ?? r.body),
    planes: toStrArray(r.planes ?? r.plane),
  };
}

export function customToolsMcp(host: CustomToolsHost): ToolDef[] {
  return [
    {
      name: "create_custom_tool",
      description:
        "Create and save a reusable, selection-aware custom CAD tool (mode: pipeline, graphiscript, or ai_prompt) into collections['custom_tools'] of a Component.",
      parameters: obj(
        {
          document_id: DOC_PROP,
          branch: BRANCH_PROP,
          tab: TAB_PROP,
          id: {
            type: "string",
            minLength: 2,
            description: "Unique lowercase snake_case identifier (e.g. radial_face_slots)",
          },
          name: { type: "string", minLength: 1, description: "Display name shown in toolbar and panel" },
          description: { type: "string", minLength: 1, description: "Short description of what the tool does" },
          icon: { type: "string", description: "Icon name (e.g. hexagon, disc, scissors, cog, sparkles, wrench)" },
          category: { type: "string", description: "Category tag (e.g. face_tools, edge_tools, scripts, custom)" },
          mode: {
            type: "string",
            enum: ["pipeline", "graphiscript", "ai_prompt"],
            description: "Execution mode: declarative pipeline, GraphiScript JS, or AI prompt brief",
          },
          inputs: {
            type: "array",
            description:
              "Typed input definitions ({ key, label, kind, required?, default?, min?, max?, step?, unit?, options?, multi? })",
          },
          steps: {
            type: "array",
            description: "Ordered tool steps for mode='pipeline' ({ tool, args, when?, label? })",
          },
          script: {
            type: "string",
            description: "GraphiScript JavaScript source defining `function feature(p)` for mode='graphiscript'",
          },
          script_operation: {
            type: "string",
            enum: ["new", "add", "remove", "intersect"],
            description: "Boolean operation for mode='graphiscript' (default 'new')",
          },
          prompt_template: {
            type: "string",
            description: "Template brief supporting {{param}}, {{expr: ...}}, and {{selection}} for mode='ai_prompt'",
          },
          pinned: { type: "boolean", description: "Pin this tool to the Studio toolbar for 1-click access" },
          created_by: {
            type: "string",
            enum: ["user", "ai", "mcp", "builtin"],
            description: "Author provenance (defaults to 'mcp')",
          },
          version: { type: "string", description: "Semantic version string (defaults to '1.0.0')" },
          overwrite: {
            type: "boolean",
            description: "Overwrite an existing document tool with the same id (default false)",
          },
        },
        ["document_id", "id", "name", "description", "mode", "inputs"],
      ),
      mutates: true,
      async run(args) {
        const documentId = String(args.document_id).trim();
        const loaded = await host.loadDocument(documentId, args.branch as string | undefined);
        const ro = readOnlyError(loaded.role);
        if (ro) return { ok: false, error: ro };

        const tabRes = resolvePartStudioTab(loaded.doc, args.tab);
        if ("error" in tabRes) return { ok: false, error: tabRes.error };

        const id = String(args.id).trim();
        const existingInDoc = documentCustomTools(loaded.doc, tabRes.tab.id).find((t) => t.id === id);
        if (existingInDoc && !args.overwrite) {
          return {
            ok: false,
            error: `Custom tool "${id}" already exists in this tab. Use edit_custom_tool to modify it or pass overwrite: true.`,
          };
        }

        const def: CustomToolDef = {
          id,
          name: String(args.name).trim(),
          description: String(args.description).trim(),
          icon: typeof args.icon === "string" && args.icon.trim() ? args.icon.trim() : "wrench",
          category: typeof args.category === "string" && args.category.trim() ? args.category.trim() : "custom",
          mode: args.mode as CustomToolMode,
          inputs: Array.isArray(args.inputs) ? (args.inputs as CustomToolInput[]) : [],
          ...(Array.isArray(args.steps) ? { steps: args.steps as CustomToolStep[] } : {}),
          ...(typeof args.script === "string" ? { script: args.script } : {}),
          ...(typeof args.script_operation === "string"
            ? { script_operation: args.script_operation as CustomToolScriptOperation }
            : {}),
          ...(typeof args.prompt_template === "string" ? { prompt_template: args.prompt_template } : {}),
          pinned: Boolean(args.pinned),
          created_by: (typeof args.created_by === "string" ? args.created_by : "mcp") as CustomToolCreator,
          version: typeof args.version === "string" && args.version.trim() ? args.version.trim() : "1.0.0",
        };

        const check = validateCustomToolDef(def);
        if (!check.ok) {
          return {
            ok: false,
            error: `Invalid custom tool definition: ${check.issues.map((i) => `${i.path}: ${i.message}`).join("; ")}`,
            issues: check.issues,
          };
        }

        const op: Op = {
          op: "set_entry",
          tab: tabRes.tab.id,
          collection: CUSTOM_TOOLS_COLLECTION,
          id: def.id,
          value: def,
        };
        const applied = await host.applyOp(documentId, loaded.branch, op, `Create custom tool ${def.name}`);
        if (!applied.ok) return { ok: false, error: applied.error };

        return {
          ok: true,
          tab_id: tabRes.tab.id,
          tool: def,
          document: { id: documentId, branch: loaded.branch },
        };
      },
    },
    {
      name: "list_custom_tools",
      description:
        "List all built-in starter and document-saved custom CAD tools, optionally filtered by category or selection_kind (e.g. 'face', 'edge', 'body', 'plane').",
      parameters: obj({
        document_id: DOC_PROP,
        branch: BRANCH_PROP,
        category: { type: "string", description: "Optional category filter (e.g. face_tools, edge_tools, scripts)" },
        selection_kind: {
          type: "string",
          description: "Optional selection filter: face, edge, body, plane (or selection_face, etc.)",
        },
      }),
      async run(args) {
        let doc: Document | null = null;
        if (typeof args.document_id === "string" && args.document_id.trim()) {
          const loaded = await host.loadDocument(args.document_id.trim(), args.branch as string | undefined);
          doc = loaded.doc;
        }
        const tools = listCustomTools({
          doc,
          category: typeof args.category === "string" ? args.category : undefined,
          selectionKind: typeof args.selection_kind === "string" ? args.selection_kind : undefined,
        });
        return {
          ok: true,
          count: tools.length,
          tools,
        };
      },
    },
    {
      name: "edit_custom_tool",
      description:
        "Update an existing custom tool's inputs, steps, script, prompt_template, metadata, or pinned status in collections['custom_tools'] (editing a built-in starter saves a customized document override).",
      parameters: obj(
        {
          document_id: DOC_PROP,
          branch: BRANCH_PROP,
          tab: TAB_PROP,
          tool_id: { type: "string", minLength: 1, description: "Id of the custom tool to update" },
          name: { type: "string", minLength: 1 },
          description: { type: "string", minLength: 1 },
          icon: { type: "string" },
          category: { type: "string" },
          mode: { type: "string", enum: ["pipeline", "graphiscript", "ai_prompt"] },
          inputs: { type: "array" },
          steps: { type: "array" },
          script: { type: "string" },
          script_operation: { type: "string", enum: ["new", "add", "remove", "intersect"] },
          prompt_template: { type: "string" },
          pinned: { type: "boolean" },
          version: { type: "string" },
        },
        ["document_id", "tool_id"],
      ),
      mutates: true,
      async run(args) {
        const documentId = String(args.document_id).trim();
        const toolId = String(args.tool_id).trim();
        const loaded = await host.loadDocument(documentId, args.branch as string | undefined);
        const ro = readOnlyError(loaded.role);
        if (ro) return { ok: false, error: ro };

        const tabRes = resolvePartStudioTab(loaded.doc, args.tab);
        if ("error" in tabRes) return { ok: false, error: tabRes.error };

        const existing = getCustomTool(toolId, { doc: loaded.doc });
        if (!existing) {
          return { ok: false, error: `Unknown custom tool "${toolId}".` };
        }

        const updated: CustomToolDef = {
          ...existing,
          ...(typeof args.name === "string" ? { name: args.name.trim() } : {}),
          ...(typeof args.description === "string" ? { description: args.description.trim() } : {}),
          ...(typeof args.icon === "string" ? { icon: args.icon.trim() } : {}),
          ...(typeof args.category === "string" ? { category: args.category.trim() } : {}),
          ...(typeof args.mode === "string" ? { mode: args.mode as CustomToolMode } : {}),
          ...(Array.isArray(args.inputs) ? { inputs: args.inputs as CustomToolInput[] } : {}),
          ...(Array.isArray(args.steps) ? { steps: args.steps as CustomToolStep[] } : {}),
          ...(typeof args.script === "string" ? { script: args.script } : {}),
          ...(typeof args.script_operation === "string"
            ? { script_operation: args.script_operation as CustomToolScriptOperation }
            : {}),
          ...(typeof args.prompt_template === "string" ? { prompt_template: args.prompt_template } : {}),
          ...(typeof args.pinned === "boolean" ? { pinned: args.pinned } : {}),
          ...(typeof args.version === "string" ? { version: args.version.trim() } : {}),
        };

        const check = validateCustomToolDef(updated);
        if (!check.ok) {
          return {
            ok: false,
            error: `Updated custom tool "${toolId}" is invalid: ${check.issues.map((i) => `${i.path}: ${i.message}`).join("; ")}`,
            issues: check.issues,
          };
        }

        const op: Op = {
          op: "set_entry",
          tab: tabRes.tab.id,
          collection: CUSTOM_TOOLS_COLLECTION,
          id: toolId,
          value: updated,
        };
        const applied = await host.applyOp(documentId, loaded.branch, op, `Edit custom tool ${updated.name}`);
        if (!applied.ok) return { ok: false, error: applied.error };

        return {
          ok: true,
          tab_id: tabRes.tab.id,
          tool: updated,
          document: { id: documentId, branch: loaded.branch },
        };
      },
    },
    {
      name: "delete_custom_tool",
      description: "Delete a document-saved custom tool from collections['custom_tools'].",
      parameters: obj(
        {
          document_id: DOC_PROP,
          branch: BRANCH_PROP,
          tab: TAB_PROP,
          tool_id: { type: "string", minLength: 1, description: "Id of the document custom tool to delete" },
        },
        ["document_id", "tool_id"],
      ),
      mutates: true,
      async run(args) {
        const documentId = String(args.document_id).trim();
        const toolId = String(args.tool_id).trim();
        const loaded = await host.loadDocument(documentId, args.branch as string | undefined);
        const ro = readOnlyError(loaded.role);
        if (ro) return { ok: false, error: ro };

        const tabRes = resolvePartStudioTab(loaded.doc, args.tab);
        if ("error" in tabRes) return { ok: false, error: tabRes.error };

        const saved = documentCustomTools(loaded.doc, tabRes.tab.id).find((t) => t.id === toolId);
        if (!saved) {
          return {
            ok: false,
            error: `Custom tool "${toolId}" is not saved in tab "${tabRes.tab.name}" (built-in starter tools cannot be deleted).`,
          };
        }

        const op: Op = {
          op: "set_entry",
          tab: tabRes.tab.id,
          collection: CUSTOM_TOOLS_COLLECTION,
          id: toolId,
          value: null,
        };
        const applied = await host.applyOp(documentId, loaded.branch, op, `Delete custom tool ${toolId}`);
        if (!applied.ok) return { ok: false, error: applied.error };

        return {
          ok: true,
          tab_id: tabRes.tab.id,
          deleted_tool_id: toolId,
          document: { id: documentId, branch: loaded.branch },
        };
      },
    },
    {
      name: "run_custom_tool",
      description:
        "Resolve and run a custom CAD tool with live selections and parameters. Pass dry_run: true to preview the resolved step plan or AI brief without mutating the document.",
      parameters: obj(
        {
          tool_id: { type: "string", minLength: 1, description: "Custom tool id from list_custom_tools" },
          inputs: {
            type: "object",
            description: "Input parameter values; omitted selection inputs auto-bind from selection_context",
          },
          selection_context: {
            type: "object",
            description: "Optional live viewport selection ({ faces?: string[], edges?: string[], bodies?: string[], planes?: string[] })",
          },
          document_id: DOC_PROP,
          branch: BRANCH_PROP,
          tab: TAB_PROP,
          dry_run: {
            type: "boolean",
            description: "When true, validate and return the resolved step plan without mutating",
          },
        },
        ["tool_id"],
      ),
      mutates: true,
      async run(args) {
        const toolId = String(args.tool_id).trim();
        const dryRun = Boolean(args.dry_run);
        const rawInputs = (args.inputs && typeof args.inputs === "object" ? args.inputs : {}) as Record<string, unknown>;
        const selectionContext = parseSelectionContext(args.selection_context);

        let loaded: LoadedCustomToolsDocument | null = null;
        if (typeof args.document_id === "string" && args.document_id.trim()) {
          loaded = await host.loadDocument(args.document_id.trim(), args.branch as string | undefined);
        }

        const def = getCustomTool(toolId, { doc: loaded?.doc });
        if (!def) {
          const available = listCustomTools({ doc: loaded?.doc }).map((t) => t.id);
          return {
            ok: false,
            error: `Unknown custom tool "${toolId}". Available: ${available.join(", ")}.`,
          };
        }

        const plan = resolveCustomToolPlan(def, rawInputs, selectionContext);
        if (!plan.ok) {
          return {
            ok: false,
            error: `Cannot run "${def.name}": ${plan.errors.join("; ")}`,
            errors: plan.errors,
            resolved_inputs: plan.resolvedInputs,
          };
        }

        if (dryRun || def.mode === "ai_prompt") {
          return {
            ok: true,
            dry_run: dryRun,
            tool_id: def.id,
            mode: def.mode,
            resolved_inputs: plan.resolvedInputs,
            steps: plan.steps,
            ...(plan.aiPrompt ? { ai_prompt: plan.aiPrompt } : {}),
            warnings: plan.warnings,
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
        if (host.executeStep) {
          const executed: Array<{
            tool: string;
            label?: string;
            ok: boolean;
            result?: Record<string, unknown>;
            error?: string;
          }> = [];
          for (const step of plan.steps) {
            const res = await host.executeStep(documentId, loaded.branch, tabRes.tab.id, step);
            executed.push({
              tool: step.tool,
              ...(step.label ? { label: step.label } : {}),
              ok: res.ok,
              ...(res.result ? { result: res.result } : {}),
              ...(res.error ? { error: res.error } : {}),
            });
            if (!res.ok) {
              return {
                ok: false,
                error: `Custom tool step "${step.tool}" failed: ${res.error ?? "unknown error"}`,
                executed_steps: executed,
                steps: plan.steps,
              };
            }
          }
          return {
            ok: true,
            dry_run: false,
            tab_id: tabRes.tab.id,
            tool_id: def.id,
            mode: def.mode,
            resolved_inputs: plan.resolvedInputs,
            executed_count: executed.length,
            executed_steps: executed,
            warnings: plan.warnings,
            document: { id: documentId, branch: loaded.branch },
          };
        }

        return {
          ok: true,
          dry_run: false,
          tab_id: tabRes.tab.id,
          tool_id: def.id,
          mode: def.mode,
          resolved_inputs: plan.resolvedInputs,
          pending_steps: plan.steps,
          warnings: plan.warnings,
          document: { id: documentId, branch: loaded.branch },
        };
      },
    },
  ];
}
