/**
 * CustomToolsPanel — Selection-aware Custom Tool Builder & Runtime Panel.
 *
 * Lets users run built-in, document-saved, or personal custom CAD tools directly
 * against live 3D viewport selections (faces, edges, bodies, planes), pin favorites
 * to the Studio Toolbar, and author new tools via:
 *   1. AI Builder ("Ask AI to Build Tool")
 *   2. Declarative Macro Pipeline (typed inputs + parameterized tool steps)
 *   3. GraphiScript Code (QuickJS → OCCT procedural geometry)
 */
import type { Document } from "@graphicad/ai-core";
import {
  buildAiAuthorPrompt,
  isSelectionInputKind,
  resolveCustomToolPlan,
  selectionKindsOf,
  validateCustomToolDef,
  type CustomToolDef,
  type CustomToolInput,
  type CustomToolInputKind,
  type CustomToolPlanResult,
  type CustomToolScriptOperation,
  type CustomToolStep,
  type SelectionContext,
} from "@graphicad/ai-core/src/customTools";
import {
  Box,
  Code2,
  Cog,
  Disc,
  Grid2x2,
  Hexagon,
  Layers,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plus,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Wand2,
  Workflow,
  Wrench,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useCustomTools, type CustomToolEntry } from "../customTools/store";
import { offWhen } from "../tabs/offWhen";
import {
  Badge,
  Button,
  Checkbox,
  Input,
  NumberInput,
  Segmented,
  Select,
  Textarea,
  type IconComponent,
} from "../ui";
import "./customTools.css";

export interface CustomToolsPanelProps {
  /** Current document (merges collections["custom_tools"] with starters & personal tools). */
  doc?: Document | null;
  /** Live 3D viewport selection used to auto-fill face/edge/body/plane inputs. */
  selection?: SelectionContext | null;
  /** Disable execution when the active document is read-only. */
  readOnly?: boolean;
  /** Optional tooltip explanation when read-only. */
  readOnlyReason?: string | null;
  /** External loading state while a custom tool plan is executing. */
  busy?: boolean;
  /** Executed when the user runs a validated pipeline or graphiscript tool. */
  onRunTool?: (tool: CustomToolDef, plan: CustomToolPlanResult) => void | Promise<void>;
  /** Executed when the user asks the AI assistant to author a new tool or run an ai_prompt tool. */
  onAskAi?: (prompt: string, context?: { mode: "create" | "run"; tool?: CustomToolDef }) => void | Promise<void>;
  /** Optional hook to also persist a saved custom tool into document collections["custom_tools"]. */
  onSaveToDocument?: (tool: CustomToolDef) => void | Promise<void>;
  /** Optional hook to delete a custom tool from document collections["custom_tools"]. */
  onDeleteFromDocument?: (toolId: string) => void | Promise<void>;
  /** Optional tool id to auto-expand in the runner (e.g. when triggered from a pinned toolbar button). */
  activeToolId?: string | null;
  className?: string;
}

type PanelView = "tools" | "create";
type BuilderPath = "ai" | "pipeline" | "graphiscript";
type ToolFilter = "all" | "pinned" | "face" | "edge" | "script";

const ICON_MAP: Record<string, IconComponent> = {
  hexagon: Hexagon,
  disc: Disc,
  scissors: Scissors,
  cog: Cog,
  sparkles: Sparkles,
  grid: Grid2x2,
  layers: Layers,
  sliders: SlidersHorizontal,
  code: Code2,
  box: Box,
  workflow: Workflow,
  wand: Wand2,
  wrench: Wrench,
};

const ICON_OPTIONS = [
  { value: "hexagon", label: "Hexagon" },
  { value: "disc", label: "Boss / Disc" },
  { value: "scissors", label: "Edge / Bevel" },
  { value: "cog", label: "Gear / Script" },
  { value: "grid", label: "Grid / Pattern" },
  { value: "layers", label: "Layers / Rib" },
  { value: "box", label: "Solid / Body" },
  { value: "sparkles", label: "AI / Smart" },
  { value: "wrench", label: "Wrench" },
];

const CATEGORY_OPTIONS = [
  { value: "face_tools", label: "Face Tools" },
  { value: "edge_tools", label: "Edge Tools" },
  { value: "scripts", label: "Scripts" },
  { value: "structural", label: "Structural" },
  { value: "custom", label: "Custom" },
];

const INPUT_KIND_OPTIONS: { value: CustomToolInputKind; label: string }[] = [
  { value: "selection_face", label: "Face Selection" },
  { value: "selection_edge", label: "Edge Selection" },
  { value: "selection_body", label: "Body Selection" },
  { value: "selection_plane", label: "Plane Selection" },
  { value: "length", label: "Length (mm)" },
  { value: "angle", label: "Angle (deg)" },
  { value: "integer", label: "Integer" },
  { value: "number", label: "Number" },
  { value: "boolean", label: "Boolean" },
  { value: "enum", label: "Choice (Enum)" },
  { value: "string", label: "Text" },
];

const SCRIPT_OP_OPTIONS: { value: CustomToolScriptOperation; label: string }[] = [
  { value: "new", label: "New body" },
  { value: "add", label: "Add (union)" },
  { value: "remove", label: "Remove (cut)" },
  { value: "intersect", label: "Intersect" },
];

const AI_EXAMPLE_PROMPTS = [
  "Cut a radial cooling slot pattern on any selected planar face with configurable slot count and width",
  "Add a reinforced M3 screw boss with 4 gussets and an optional entry chamfer on a selected face",
  "Round all selected edges with a variable fillet radius and optional corner relief chamfer",
];

const STARTER_GRAPHISCRIPT = `// GraphiScript: declare parameters, return exact OCCT geometry.
const params = [
  { key: "outer_r", label: "Outer Radius", type: "length", default: "24 mm" },
  { key: "inner_r", label: "Bore Radius", type: "length", default: "8 mm" },
  { key: "height", label: "Height", type: "length", default: "10 mm" },
  { key: "spokes", label: "Spokes", type: "count", default: "6" },
];

function feature(p) {
  const hub = cylinder({ r: p.inner_r * 1.5, h: p.height });
  const rim = difference(
    cylinder({ r: p.outer_r, h: p.height }),
    translate([0, 0, -1], cylinder({ r: p.outer_r * 0.82, h: p.height + 2 })),
  );
  const arms = range(p.spokes).map((i) =>
    rotate((i * 360) / p.spokes, translate([0, -1.5, 0], cube([p.outer_r * 0.9, 3, p.height]))),
  );
  const body = union(hub, rim, ...arms);
  return difference(body, translate([0, 0, -1], cylinder({ r: p.inner_r, h: p.height + 2 })));
}
`;

interface DraftStep {
  tool: string;
  label: string;
  when: string;
  argsJson: string;
}

function slugifyId(name: string): string {
  const clean = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!clean) return "custom_tool";
  return /^[a-z]/.test(clean) ? clean.slice(0, 48) : `tool_${clean.slice(0, 42)}`;
}

function resolveIcon(name: string): IconComponent {
  return ICON_MAP[name.toLowerCase()] ?? Wrench;
}

function primaryBadgeOf(tool: CustomToolDef): { label: string; tone: "neutral" | "accent" | "merged" } {
  if (tool.mode === "graphiscript") return { label: "Script", tone: "merged" };
  if (tool.mode === "ai_prompt") return { label: "AI Prompt", tone: "accent" };
  const kinds = selectionKindsOf(tool);
  if (kinds.includes("selection_face")) return { label: "Face Tool", tone: "neutral" };
  if (kinds.includes("selection_edge")) return { label: "Edge Tool", tone: "neutral" };
  if (kinds.includes("selection_body")) return { label: "Body Tool", tone: "neutral" };
  if (kinds.includes("selection_plane")) return { label: "Plane Tool", tone: "neutral" };
  return { label: "Macro", tone: "neutral" };
}

function defaultsForTool(tool: CustomToolDef): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const inp of tool.inputs) {
    if (inp.default !== undefined) {
      out[inp.key] = inp.default;
    } else if (inp.kind === "boolean") {
      out[inp.key] = false;
    } else if (inp.kind === "enum" && inp.options?.length) {
      const first = inp.options[0];
      out[inp.key] = typeof first === "string" ? first : first.value;
    }
  }
  return out;
}

function selectionSummaryParts(selection?: SelectionContext | null): string[] {
  if (!selection) return [];
  const parts: string[] = [];
  if (selection.faces?.length) {
    parts.push(`${selection.faces.length} ${selection.faces.length === 1 ? "face" : "faces"}`);
  }
  if (selection.edges?.length) {
    parts.push(`${selection.edges.length} ${selection.edges.length === 1 ? "edge" : "edges"}`);
  }
  if (selection.bodies?.length) {
    parts.push(`${selection.bodies.length} ${selection.bodies.length === 1 ? "body" : "bodies"}`);
  }
  if (selection.planes?.length) {
    parts.push(`${selection.planes.length} ${selection.planes.length === 1 ? "plane" : "planes"}`);
  }
  return parts;
}

function autoBoundSelectionLabel(kind: CustomToolInputKind, multi: boolean | undefined, selection?: SelectionContext | null): string {
  if (!selection) return "";
  const pool =
    kind === "selection_face"
      ? selection.faces ?? []
      : kind === "selection_edge"
        ? selection.edges ?? []
        : kind === "selection_body"
          ? selection.bodies ?? []
          : kind === "selection_plane"
            ? selection.planes ?? []
            : [];
  if (pool.length === 0) return "";
  return multi ? pool.join(", ") : pool[0];
}

export function CustomToolsPanel({
  doc,
  selection,
  readOnly = false,
  readOnlyReason,
  busy = false,
  onRunTool,
  onAskAi,
  onSaveToDocument,
  onDeleteFromDocument,
  activeToolId,
  className,
}: CustomToolsPanelProps) {
  const { tools, saveTool, deleteTool, togglePin } = useCustomTools(doc);

  const [view, setView] = useState<PanelView>("tools");
  const [filter, setFilter] = useState<ToolFilter>("all");
  const [expandedId, setExpandedId] = useState<string | null>(activeToolId ?? null);
  const [runnerValues, setRunnerValues] = useState<Record<string, Record<string, unknown>>>({});
  const [runStatus, setRunStatus] = useState<{ id: string; message: string; isError?: boolean } | null>(null);

  // Builder state
  const [builderPath, setBuilderPath] = useState<BuilderPath>("ai");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [aiRequest, setAiRequest] = useState("");
  const [draftName, setDraftName] = useState("Custom Face Pattern");
  const [draftId, setDraftId] = useState("custom_face_pattern");
  const [idTouched, setIdTouched] = useState(false);
  const [draftDesc, setDraftDesc] = useState("Reusable selection-aware CAD tool.");
  const [draftIcon, setDraftIcon] = useState("hexagon");
  const [draftCategory, setDraftCategory] = useState("face_tools");
  const [draftPinned, setDraftPinned] = useState(true);
  const [draftInputs, setDraftInputs] = useState<CustomToolInput[]>([
    { key: "face", label: "Target Face", kind: "selection_face", required: true },
    { key: "depth_mm", label: "Cut Depth", kind: "length", default: 4, min: 0.5, max: 50, step: 0.5, unit: "mm" },
  ]);
  const [draftSteps, setDraftSteps] = useState<DraftStep[]>([
    {
      tool: "add_vent_grill",
      label: "Apply pattern on selected face",
      when: "",
      argsJson: JSON.stringify(
        {
          face: ["{{face}}"],
          pattern: "hex",
          width: "36 mm",
          height: "24 mm",
          opening_size: "4.5 mm",
          bar_width: "1.6 mm",
          depth: "{{depth_mm}} mm",
        },
        null,
        2,
      ),
    },
  ]);
  const [draftScript, setDraftScript] = useState(STARTER_GRAPHISCRIPT);
  const [draftScriptOp, setDraftScriptOp] = useState<CustomToolScriptOperation>("new");
  const [saveAlsoToDoc, setSaveAlsoToDoc] = useState(Boolean(onSaveToDocument));
  const [builderError, setBuilderError] = useState<string | null>(null);

  useEffect(() => {
    if (activeToolId) {
      setView("tools");
      setExpandedId(activeToolId);
    }
  }, [activeToolId]);

  const selParts = useMemo(() => selectionSummaryParts(selection), [selection]);
  const hasSelection = selParts.length > 0;

  const filteredTools = useMemo(() => {
    return tools.filter((t) => {
      if (filter === "pinned") return t.pinned;
      if (filter === "face") return selectionKindsOf(t).includes("selection_face");
      if (filter === "edge") return selectionKindsOf(t).includes("selection_edge");
      if (filter === "script") return t.mode === "graphiscript";
      return true;
    });
  }, [tools, filter]);

  const disabledRunReason = readOnly
    ? readOnlyReason || "Document is read-only."
    : busy
      ? "Running tool…"
      : null;

  const getValuesFor = (tool: CustomToolDef): Record<string, unknown> => {
    return runnerValues[tool.id] ?? defaultsForTool(tool);
  };

  const setInputValue = (tool: CustomToolDef, key: string, value: unknown) => {
    setRunnerValues((prev) => ({
      ...prev,
      [tool.id]: {
        ...(prev[tool.id] ?? defaultsForTool(tool)),
        [key]: value,
      },
    }));
    setRunStatus(null);
  };

  const handleRun = async (tool: CustomToolEntry) => {
    const raw = getValuesFor(tool);
    const plan = resolveCustomToolPlan(tool, raw, selection);
    if (!plan.ok) {
      setRunStatus({ id: tool.id, message: plan.errors.join(" "), isError: true });
      return;
    }
    setRunStatus(null);
    if (tool.mode === "ai_prompt") {
      if (onAskAi && plan.aiPrompt) {
        await onAskAi(plan.aiPrompt, { mode: "run", tool });
        setRunStatus({ id: tool.id, message: "Sent brief to AI Assistant." });
      }
      return;
    }
    if (onRunTool) {
      await onRunTool(tool, plan);
      setRunStatus({
        id: tool.id,
        message: `Ran ${plan.steps.length} ${plan.steps.length === 1 ? "step" : "steps"}.`,
      });
    }
  };

  const openEditorFor = (tool: CustomToolEntry) => {
    setEditingId(tool.id);
    setDraftName(tool.name);
    setDraftId(tool.id);
    setIdTouched(true);
    setDraftDesc(tool.description);
    setDraftIcon(tool.icon || "wrench");
    setDraftCategory(tool.category || "custom");
    setDraftPinned(tool.pinned);
    setDraftInputs(tool.inputs.map((inp) => ({ ...inp })));
    if (tool.mode === "graphiscript") {
      setBuilderPath("graphiscript");
      setDraftScript(tool.script ?? STARTER_GRAPHISCRIPT);
      setDraftScriptOp(tool.script_operation ?? "new");
    } else if (tool.mode === "ai_prompt") {
      setBuilderPath("ai");
      setAiRequest(tool.prompt_template ?? tool.description);
    } else {
      setBuilderPath("pipeline");
      setDraftSteps(
        (tool.steps ?? []).map((st) => ({
          tool: st.tool,
          label: st.label ?? "",
          when: st.when ?? "",
          argsJson: JSON.stringify(st.args, null, 2),
        })),
      );
    }
    setBuilderError(null);
    setView("create");
  };

  const resetBuilder = () => {
    setEditingId(null);
    setIdTouched(false);
    setBuilderError(null);
  };

  const handleDelete = async (tool: CustomToolEntry) => {
    if (tool.source === "local") {
      deleteTool(tool.id);
    }
    if (tool.source === "document" && onDeleteFromDocument) {
      await onDeleteFromDocument(tool.id);
    }
    if (expandedId === tool.id) setExpandedId(null);
  };

  const handleAskAiBuild = async () => {
    if (!aiRequest.trim()) {
      setBuilderError("Describe the tool you want to build first.");
      return;
    }
    setBuilderError(null);
    const prompt = buildAiAuthorPrompt(aiRequest, selection);
    if (onAskAi) {
      await onAskAi(prompt, { mode: "create" });
    }
  };

  const buildCandidateDef = (): { def: CustomToolDef } | { error: string } => {
    const id = (idTouched ? draftId : slugifyId(draftName)).trim();
    if (builderPath === "graphiscript") {
      return {
        def: {
          id,
          name: draftName.trim(),
          description: draftDesc.trim() || draftName.trim(),
          icon: draftIcon,
          category: draftCategory,
          mode: "graphiscript",
          inputs: draftInputs,
          script: draftScript,
          script_operation: draftScriptOp,
          pinned: draftPinned,
          created_by: "user",
          version: "1.0.0",
        },
      };
    }

    const parsedSteps: CustomToolStep[] = [];
    for (let i = 0; i < draftSteps.length; i++) {
      const s = draftSteps[i];
      let args: Record<string, unknown>;
      try {
        const parsed = JSON.parse(s.argsJson || "{}");
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return { error: `Step ${i + 1} arguments must be a JSON object.` };
        }
        args = parsed as Record<string, unknown>;
      } catch (err) {
        return {
          error: `Step ${i + 1} JSON error: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
      parsedSteps.push({
        tool: s.tool.trim(),
        args,
        ...(s.label.trim() ? { label: s.label.trim() } : {}),
        ...(s.when.trim() ? { when: s.when.trim() } : {}),
      });
    }

    return {
      def: {
        id,
        name: draftName.trim(),
        description: draftDesc.trim() || draftName.trim(),
        icon: draftIcon,
        category: draftCategory,
        mode: "pipeline",
        inputs: draftInputs,
        steps: parsedSteps,
        pinned: draftPinned,
        created_by: "user",
        version: "1.0.0",
      },
    };
  };

  const handleSaveBuiltTool = async () => {
    const candidate = buildCandidateDef();
    if ("error" in candidate) {
      setBuilderError(candidate.error);
      return;
    }
    const check = validateCustomToolDef(candidate.def);
    if (!check.ok) {
      setBuilderError(check.issues.map((i) => `${i.path || "tool"}: ${i.message}`).join(" "));
      return;
    }
    setBuilderError(null);
    saveTool(candidate.def);
    if (saveAlsoToDoc && onSaveToDocument && !readOnly) {
      await onSaveToDocument(candidate.def);
    }
    resetBuilder();
    setView("tools");
    setExpandedId(candidate.def.id);
  };

  const addDraftInput = () => {
    const idx = draftInputs.length + 1;
    setDraftInputs((prev) => [
      ...prev,
      { key: `param_${idx}`, label: `Parameter ${idx}`, kind: "length", default: 10, unit: "mm" },
    ]);
  };

  const updateDraftInput = (index: number, patch: Partial<CustomToolInput>) => {
    setDraftInputs((prev) =>
      prev.map((item, i) => {
        if (i !== index) return item;
        const next: CustomToolInput = { ...item, ...patch };
        if (patch.kind === "length" && !next.unit) next.unit = "mm";
        if (patch.kind === "angle" && !next.unit) next.unit = "deg";
        if (patch.kind && isSelectionInputKind(patch.kind)) {
          delete next.unit;
          next.required = next.required ?? true;
        }
        return next;
      }),
    );
  };

  const removeDraftInput = (index: number) => {
    setDraftInputs((prev) => prev.filter((_, i) => i !== index));
  };

  const addDraftStep = () => {
    setDraftSteps((prev) => [
      ...prev,
      {
        tool: "add_chamfer",
        label: "Finish edges",
        when: "",
        argsJson: '{\n  "edges": "{{edges}}",\n  "distance": "1.5 mm"\n}',
      },
    ]);
  };

  const updateDraftStep = (index: number, patch: Partial<DraftStep>) => {
    setDraftSteps((prev) => prev.map((st, i) => (i === index ? { ...st, ...patch } : st)));
  };

  const removeDraftStep = (index: number) => {
    setDraftSteps((prev) => prev.filter((_, i) => i !== index));
  };

  return (
    <div className={className ? `ct-panel ${className}` : "ct-panel"}>
      <header className="ct-header">
        <div className="ct-header-top">
          <div className="ct-title-group">
            <Wrench size={15} strokeWidth={1.75} />
            <h2 className="ct-title">Custom Tools</h2>
            <Badge size="sm" tone="neutral" variant="soft">
              {tools.length}
            </Badge>
          </div>
          <Segmented
            aria-label="Custom tools view"
            size={24}
            value={view}
            onValueChange={(v) => {
              const next = v as PanelView;
              setView(next);
              if (next === "tools") resetBuilder();
            }}
            options={[
              { value: "tools", label: "My Tools" },
              { value: "create", label: editingId ? "Edit Tool" : "Create Tool" },
            ]}
          />
        </div>

        <div className={`ct-selection-pill${hasSelection ? " is-active" : ""}`}>
          <span className="ct-selection-dot" aria-hidden="true" />
          <span className="ct-selection-text">
            {hasSelection
              ? `Selected: ${selParts.join(" · ")}`
              : "Select a face, edge, or body to auto-fill selection tools"}
          </span>
          {hasSelection && <span className="ct-selection-hint">Auto-fill ready</span>}
        </div>
      </header>

      <div className="ct-body">
        {view === "tools" ? (
          <>
            <div className="ct-filter-row" role="tablist" aria-label="Filter custom tools">
              {(
                [
                  ["all", "All"],
                  ["pinned", "Pinned"],
                  ["face", "Face"],
                  ["edge", "Edge"],
                  ["script", "Scripts"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={filter === id}
                  className={`ct-filter-chip${filter === id ? " is-active" : ""}`}
                  onClick={() => setFilter(id)}
                >
                  {label}
                </button>
              ))}
            </div>

            {filteredTools.length === 0 ? (
              <div className="ct-empty">
                <span className="ct-empty-title">No custom tools match this filter</span>
                <span>Create a tool with AI, a macro pipeline, or GraphiScript.</span>
                <Button size="sm" variant="secondary" icon={Plus} onClick={() => setView("create")}>
                  Create Tool
                </Button>
              </div>
            ) : (
              <div className="ct-list">
                {filteredTools.map((tool) => {
                  const IconComp = resolveIcon(tool.icon);
                  const badge = primaryBadgeOf(tool);
                  const expanded = expandedId === tool.id;
                  const values = getValuesFor(tool);
                  const previewPlan = expanded ? resolveCustomToolPlan(tool, values, selection) : null;
                  const canDelete = tool.source === "local" || (tool.source === "document" && Boolean(onDeleteFromDocument));

                  return (
                    <article key={tool.id} className={`ct-card${expanded ? " is-expanded" : ""}`}>
                      <div className="ct-card-main">
                        <div className="ct-icon-tile" aria-hidden="true">
                          <IconComp size={16} strokeWidth={1.75} />
                        </div>
                        <div className="ct-card-info">
                          <div className="ct-card-title-row">
                            <span className="ct-card-name">{tool.name}</span>
                            <Badge size="sm" tone={badge.tone} variant="soft">
                              {badge.label}
                            </Badge>
                            {tool.source !== "builtin" && (
                              <Badge size="sm" tone="neutral" variant="outline">
                                {tool.source === "document" ? "Document" : "Personal"}
                              </Badge>
                            )}
                          </div>
                          <p className="ct-card-desc">{tool.description}</p>
                        </div>
                      </div>

                      <div className="ct-card-actions">
                        <div className="ct-card-actions-left">
                          <button
                            type="button"
                            className={`ct-pin-btn${tool.pinned ? " is-pinned" : ""}`}
                            title={tool.pinned ? "Unpin from toolbar" : "Pin to toolbar"}
                            onClick={() => togglePin(tool.id)}
                          >
                            {tool.pinned ? <Pin size={12} /> : <PinOff size={12} />}
                            <span>{tool.pinned ? "Pinned" : "Pin"}</span>
                          </button>
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={Pencil}
                            onClick={() => openEditorFor(tool)}
                          >
                            Edit
                          </Button>
                          {canDelete && (
                            <Button
                              size="sm"
                              variant="danger-subtle"
                              icon={Trash2}
                              onClick={() => void handleDelete(tool)}
                              aria-label={`Delete ${tool.name}`}
                            />
                          )}
                        </div>
                        <div className="ct-card-actions-right">
                          <Button
                            size="sm"
                            variant={expanded ? "secondary" : "primary"}
                            icon={Play}
                            onClick={() => setExpandedId(expanded ? null : tool.id)}
                          >
                            {expanded ? "Close" : "Run"}
                          </Button>
                        </div>
                      </div>

                      {expanded && (
                        <div className="ct-runner">
                          <div className="ct-field-grid">
                            {tool.inputs.map((inp) => {
                              const currentVal = values[inp.key];
                              if (isSelectionInputKind(inp.kind)) {
                                const bound =
                                  (typeof currentVal === "string" && currentVal) ||
                                  (Array.isArray(currentVal) && currentVal.length > 0 ? currentVal.join(", ") : "") ||
                                  autoBoundSelectionLabel(inp.kind, inp.multi, selection);
                                return (
                                  <div key={inp.key} className="ct-field">
                                    <div className="ct-field-head">
                                      <span className="ct-field-label">{inp.label}</span>
                                      <span className="ct-field-help">
                                        {inp.required === false ? "Optional" : "Selection"}
                                      </span>
                                    </div>
                                    <div className={`ct-selection-box${bound ? " is-bound" : ""}`}>
                                      <span className="ct-selection-box-value">
                                        {bound || `Pick ${inp.kind.replace("selection_", "")}${inp.multi ? "(s)" : ""} in 3D view`}
                                      </span>
                                      {bound && (
                                        <Badge size="sm" tone="success" variant="soft">
                                          Bound
                                        </Badge>
                                      )}
                                    </div>
                                  </div>
                                );
                              }

                              if (inp.kind === "boolean") {
                                return (
                                  <Checkbox
                                    key={inp.key}
                                    checked={Boolean(currentVal)}
                                    onCheckedChange={(checked) => setInputValue(tool, inp.key, checked)}
                                    label={inp.label}
                                    description={inp.description}
                                  />
                                );
                              }

                              if (inp.kind === "enum") {
                                const opts = (inp.options ?? []).map((o) =>
                                  typeof o === "string" ? { value: o, label: o } : o,
                                );
                                return (
                                  <div key={inp.key} className="ct-field">
                                    <span className="ct-field-label">{inp.label}</span>
                                    <Select
                                      size={28}
                                      aria-label={inp.label}
                                      value={typeof currentVal === "string" ? currentVal : opts[0]?.value}
                                      onValueChange={(v) => setInputValue(tool, inp.key, v)}
                                      options={opts}
                                    />
                                  </div>
                                );
                              }

                              if (inp.kind === "string") {
                                return (
                                  <div key={inp.key} className="ct-field">
                                    <span className="ct-field-label">{inp.label}</span>
                                    <Input
                                      size={28}
                                      value={typeof currentVal === "string" ? currentVal : ""}
                                      onChange={(e) => setInputValue(tool, inp.key, e.target.value)}
                                      placeholder={inp.description}
                                    />
                                  </div>
                                );
                              }

                              return (
                                <div key={inp.key} className="ct-field">
                                  <div className="ct-field-head">
                                    <span className="ct-field-label">{inp.label}</span>
                                    {inp.min !== undefined && inp.max !== undefined && (
                                      <span className="ct-field-help">
                                        {inp.min}–{inp.max}
                                        {inp.unit ? ` ${inp.unit}` : ""}
                                      </span>
                                    )}
                                  </div>
                                  <NumberInput
                                    size={28}
                                    value={typeof currentVal === "number" ? currentVal : Number(inp.default ?? 0)}
                                    unit={inp.unit ?? (inp.kind === "length" ? "mm" : inp.kind === "angle" ? "deg" : undefined)}
                                    min={inp.min}
                                    max={inp.max}
                                    step={inp.step ?? (inp.kind === "integer" ? 1 : 0.5)}
                                    integer={inp.kind === "integer"}
                                    onChange={(_text, num) => {
                                      if (num !== null) setInputValue(tool, inp.key, num);
                                    }}
                                  />
                                </div>
                              );
                            })}
                          </div>

                          {previewPlan && !previewPlan.ok && (
                            <div className="ct-feedback ct-feedback--error" role="alert">
                              {previewPlan.errors.map((err, i) => (
                                <span key={i}>{err}</span>
                              ))}
                            </div>
                          )}

                          {previewPlan && previewPlan.ok && previewPlan.warnings.length > 0 && (
                            <div className="ct-feedback ct-feedback--warning">
                              {previewPlan.warnings.map((w, i) => (
                                <span key={i}>{w}</span>
                              ))}
                            </div>
                          )}

                          {runStatus && runStatus.id === tool.id && (
                            <div
                              className={`ct-feedback ${runStatus.isError ? "ct-feedback--error" : "ct-feedback--info"}`}
                            >
                              {runStatus.message}
                            </div>
                          )}

                          <div className="ct-runner-footer">
                            <span className="ct-step-summary">
                              {tool.mode === "ai_prompt"
                                ? "Runs via AI Assistant"
                                : previewPlan?.ok
                                  ? `${previewPlan.steps.length} ${previewPlan.steps.length === 1 ? "step" : "steps"} ready`
                                  : "Check inputs"}
                            </span>
                            <Button
                              size="sm"
                              variant="primary"
                              icon={tool.mode === "ai_prompt" ? Sparkles : Play}
                              loading={busy}
                              {...offWhen(
                                disabledRunReason ||
                                  (previewPlan && !previewPlan.ok ? previewPlan.errors[0] : null),
                              )}
                              onClick={() => void handleRun(tool)}
                            >
                              {tool.mode === "ai_prompt" ? "Run with AI" : "Run Tool"}
                            </Button>
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </>
        ) : (
          <div className="ct-builder">
            <Segmented
              aria-label="Tool authoring mode"
              size={28}
              fullWidth
              value={builderPath}
              onValueChange={(v) => {
                setBuilderPath(v as BuilderPath);
                setBuilderError(null);
              }}
              options={[
                { value: "ai", label: "AI Builder", icon: Sparkles },
                { value: "pipeline", label: "Macro Pipeline", icon: Workflow },
                { value: "graphiscript", label: "GraphiScript", icon: Code2 },
              ]}
            />

            {builderPath === "ai" ? (
              <div className="ct-section">
                <div className="ct-section-head">
                  <h3 className="ct-section-title">Describe Your Custom Tool</h3>
                  <Badge size="sm" tone="accent" variant="soft">
                    AI Author
                  </Badge>
                </div>
                <Textarea
                  rows={4}
                  autoGrow
                  value={aiRequest}
                  onChange={(e) => setAiRequest(e.target.value)}
                  placeholder="Describe what your tool should do on a selected face, edge, or body…"
                />
                <div className="ct-ai-examples">
                  <span className="ct-field-help">Try an example:</span>
                  {AI_EXAMPLE_PROMPTS.map((sample) => (
                    <button
                      key={sample}
                      type="button"
                      className="ct-ai-example-btn"
                      onClick={() => setAiRequest(sample)}
                    >
                      {sample}
                    </button>
                  ))}
                </div>
                {builderError && <div className="ct-feedback ct-feedback--error">{builderError}</div>}
                <div className="ct-builder-footer">
                  <Button
                    variant="primary"
                    icon={Sparkles}
                    {...offWhen(!onAskAi ? "Connect an AI assistant to build tools automatically." : null)}
                    onClick={() => void handleAskAiBuild()}
                  >
                    Ask AI to Build Tool
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <div className="ct-section">
                  <h3 className="ct-section-title">Tool Identity</h3>
                  <div className="ct-row-2">
                    <div className="ct-field">
                      <span className="ct-field-label">Name</span>
                      <Input
                        size={28}
                        value={draftName}
                        onChange={(e) => {
                          const v = e.target.value;
                          setDraftName(v);
                          if (!idTouched) setDraftId(slugifyId(v));
                        }}
                        placeholder="e.g. Radial Slot Cutout"
                      />
                    </div>
                    <div className="ct-field">
                      <span className="ct-field-label">Tool ID</span>
                      <Input
                        size={28}
                        value={draftId}
                        onChange={(e) => {
                          setIdTouched(true);
                          setDraftId(e.target.value);
                        }}
                        placeholder="radial_slot_cutout"
                      />
                    </div>
                  </div>
                  <div className="ct-field">
                    <span className="ct-field-label">Description</span>
                    <Input
                      size={28}
                      value={draftDesc}
                      onChange={(e) => setDraftDesc(e.target.value)}
                      placeholder="Short summary shown on the tool card"
                    />
                  </div>
                  <div className="ct-row-2">
                    <div className="ct-field">
                      <span className="ct-field-label">Icon</span>
                      <Select
                        size={28}
                        aria-label="Tool icon"
                        value={draftIcon}
                        onValueChange={setDraftIcon}
                        options={ICON_OPTIONS}
                      />
                    </div>
                    <div className="ct-field">
                      <span className="ct-field-label">Category</span>
                      <Select
                        size={28}
                        aria-label="Tool category"
                        value={draftCategory}
                        onValueChange={setDraftCategory}
                        options={CATEGORY_OPTIONS}
                      />
                    </div>
                  </div>
                  <Checkbox
                    checked={draftPinned}
                    onCheckedChange={setDraftPinned}
                    label="Pin to Studio Toolbar"
                    description="Show a 1-click button in the workspace toolbar."
                  />
                  {onSaveToDocument && (
                    <Checkbox
                      checked={saveAlsoToDoc}
                      onCheckedChange={setSaveAlsoToDoc}
                      disabled={readOnly}
                      label="Also save into this document"
                      description="Share this tool with collaborators opening this model."
                    />
                  )}
                </div>

                <div className="ct-section">
                  <div className="ct-section-head">
                    <h3 className="ct-section-title">Typed Inputs ({draftInputs.length})</h3>
                    <Button size="sm" variant="ghost" icon={Plus} onClick={addDraftInput}>
                      Add Input
                    </Button>
                  </div>
                  {draftInputs.map((inp, idx) => (
                    <div key={idx} className="ct-subcard">
                      <div className="ct-subcard-head">
                        <span className="ct-subcard-index">{`{{${inp.key}}}`}</span>
                        <Button
                          size="sm"
                          variant="danger-subtle"
                          icon={Trash2}
                          aria-label={`Remove input ${inp.key}`}
                          onClick={() => removeDraftInput(idx)}
                        />
                      </div>
                      <div className="ct-row-3">
                        <Input
                          size={24}
                          value={inp.key}
                          onChange={(e) => updateDraftInput(idx, { key: e.target.value })}
                          placeholder="key"
                        />
                        <Input
                          size={24}
                          value={inp.label}
                          onChange={(e) => updateDraftInput(idx, { label: e.target.value })}
                          placeholder="Label"
                        />
                        <Select
                          size={24}
                          aria-label="Input kind"
                          value={inp.kind}
                          onValueChange={(v) => updateDraftInput(idx, { kind: v as CustomToolInputKind })}
                          options={INPUT_KIND_OPTIONS}
                        />
                      </div>
                      {isSelectionInputKind(inp.kind) ? (
                        <Checkbox
                          checked={Boolean(inp.multi)}
                          onCheckedChange={(multi) => updateDraftInput(idx, { multi })}
                          label="Allow multiple selections"
                        />
                      ) : inp.kind === "length" || inp.kind === "angle" || inp.kind === "number" || inp.kind === "integer" ? (
                        <div className="ct-row-2">
                          <NumberInput
                            size={24}
                            value={typeof inp.default === "number" ? inp.default : 0}
                            unit={inp.unit}
                            integer={inp.kind === "integer"}
                            onChange={(_t, num) => {
                              if (num !== null) updateDraftInput(idx, { default: num });
                            }}
                          />
                          <Input
                            size={24}
                            value={inp.unit ?? ""}
                            onChange={(e) => updateDraftInput(idx, { unit: e.target.value || undefined })}
                            placeholder="unit (mm, deg)"
                          />
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>

                {builderPath === "pipeline" ? (
                  <div className="ct-section">
                    <div className="ct-section-head">
                      <h3 className="ct-section-title">Tool Steps ({draftSteps.length})</h3>
                      <Button size="sm" variant="ghost" icon={Plus} onClick={addDraftStep}>
                        Add Step
                      </Button>
                    </div>
                    {draftSteps.map((st, idx) => (
                      <div key={idx} className="ct-subcard">
                        <div className="ct-subcard-head">
                          <span className="ct-subcard-index">Step {idx + 1}</span>
                          {draftSteps.length > 1 && (
                            <Button
                              size="sm"
                              variant="danger-subtle"
                              icon={Trash2}
                              aria-label={`Remove step ${idx + 1}`}
                              onClick={() => removeDraftStep(idx)}
                            />
                          )}
                        </div>
                        <div className="ct-row-2">
                          <Input
                            size={24}
                            value={st.tool}
                            onChange={(e) => updateDraftStep(idx, { tool: e.target.value })}
                            placeholder="add_vent_grill"
                          />
                          <Input
                            size={24}
                            value={st.when}
                            onChange={(e) => updateDraftStep(idx, { when: e.target.value })}
                            placeholder="when (optional, e.g. depth_mm > 0)"
                          />
                        </div>
                        <Textarea
                          mono
                          rows={5}
                          className="ct-code-editor"
                          value={st.argsJson}
                          onChange={(e) => updateDraftStep(idx, { argsJson: e.target.value })}
                          placeholder='{"face": ["{{face}}"], "depth": "{{depth_mm}} mm"}'
                        />
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="ct-section">
                    <div className="ct-section-head">
                      <h3 className="ct-section-title">GraphiScript Source</h3>
                      <Select
                        size={24}
                        aria-label="Boolean operation"
                        value={draftScriptOp}
                        onValueChange={(v) => setDraftScriptOp(v as CustomToolScriptOperation)}
                        options={SCRIPT_OP_OPTIONS}
                      />
                    </div>
                    {draftInputs.length > 0 && (
                      <div className="ct-param-pills">
                        {draftInputs.map((inp) => (
                          <Badge key={inp.key} size="sm" tone="neutral" variant="outline">
                            p.{inp.key}
                          </Badge>
                        ))}
                      </div>
                    )}
                    <Textarea
                      mono
                      rows={12}
                      className="ct-code-editor"
                      value={draftScript}
                      onChange={(e) => setDraftScript(e.target.value)}
                    />
                  </div>
                )}

                {builderError && <div className="ct-feedback ct-feedback--error">{builderError}</div>}

                <div className="ct-builder-footer">
                  <Button
                    variant="ghost"
                    onClick={() => {
                      resetBuilder();
                      setView("tools");
                    }}
                  >
                    Cancel
                  </Button>
                  <Button variant="primary" onClick={() => void handleSaveBuiltTool()}>
                    {editingId ? "Save Changes" : "Save Custom Tool"}
                  </Button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
