/** AI Assistant workspace for Canvas tabs: dual-channel PNG + spatial mm graph -> parametric CAD. */
import { asFunctionTool, createEngine, runTool, type ToolDef, type ToolResult } from "@graphicad/ai-core";
import { orderedTabs, type Document, type Op, type Tab } from "../../../doc/types";
import type { RegenResult } from "../../../partstudio/regen";
import { buildCanvasGraph, compactCanvasGraph } from "../../../tabs/canvas/graph";
import { readCanvasTab } from "../../../tabs/canvas/model";
import { renderCanvasForAi } from "../../../tabs/canvas/render";
import type { StudioSnapshot } from "../../context";
import { accountTools } from "../accountTools";
import { readAttachmentTools, type ChatAttachment } from "../attachments";
import { docFingerprint, summarizeChanges } from "../changes";
import type { AgentHost } from "../host";
import type { ContentPart } from "../llm";
import type { AgentWorkspace } from "../loop";
import { openTabTool } from "../openTabTool";
import { tabFingerprint } from "../tabHost";
import { cotsToolsFor, docTools, libraryToolsFor, workInComponentTool } from "../toolset";
import { AgentTransaction } from "../transaction";
import { canvasWriteTools, readCanvasTool } from "./tools";

export interface CanvasAgentHost {
  tabId: string;
  tabName(): string;
  doc(): Document;
  apply(op: Op, label?: string): boolean;
  readOnlyReason(): string | null;
  regenFor(tab: string, configuration: string | null): Promise<RegenResult>;
  regenPreviewFor?(tab: string, configuration: string | null, ops: Op[], signal?: AbortSignal): Promise<RegenResult>;
  nextId(): string;
  onOpenTab?(tabId: string): void;
  renderSnapshot?(tab: Tab, doc: Document): { media_type: "image/png"; data: string } | null;
}

const DOC_TOOL_NAMES = new Set([
  "list_tabs", "create_tab", "list_document_variables", "set_document_variable", "delete_document_variable",
  "get_relationships", "get_assembly", "insert_instance", "set_instance", "add_mate_connector", "add_mate",
  "fix_instances", "solve_assembly",
]);

const COMPONENT_TOOL_NAMES = new Set([
  "get_feature_catalog", "list_features", "get_feature", "list_bodies", "find_faces", "find_edges", "measure", "list_variables",
  "add_feature", "edit_feature", "delete_feature", "create_sketch", "edit_sketch", "set_variable", "delete_variable",
  "set_part", "set_feature_color", "add_derived",
]);

const CORE_TOOLS = new Set([
  "read_canvas", "annotate_canvas", "link_canvas_to_cad",
  "list_tabs", "create_tab", "set_document_variable", "work_in_component",
  "create_sketch", "add_feature", "list_bodies", "insert_instance", "add_mate", "fix_instances", "open_tab",
  "search_cots_parts", "get_cots_datasheet", "import_cots_part", "inspect_vendor_url", "search_india_vendors",
]);

const CANVAS_SYSTEM = `You are Thrivima's Sketch-to-CAD Assistant working inside a free-space Canvas ideation board.
On every turn you receive BOTH:
1. An annotated PNG snapshot of the Canvas with high-contrast #1, #2, ... badges matching object tags, plane label, and a mm scale bar.
2. A structured <canvas_context> JSON graph with recognized rough shapes (straight_segment, circle, rectangle, polygon, freeform_curve), calibrated mm coordinates, bound text/dimension labels, containment (e.g. circles inside a rectangle = holes), explicit joint connectors (revolute, slider, fixed, arrow), and kinematic chains.

How to translate a user's drawing to real CAD:
- Cross-reference the image and <canvas_context> using the #1, #2, ... tags. Trust explicit dimensions over hand-drawn proportions.
- If the user asks to understand/plan OR if key dimensions, DOF, or tolerances are ambiguous, briefly summarize what you recognized (#1 Base, #2 Link 1, joints, dimensions) and ask 2–4 concise questions OR state sensible default assumptions clearly.
- When the user asks to build/design it:
  1. Put shared dimensions in document variables (set_document_variable).
  2. Create Components (create_tab type "part_studio"), switch into each with work_in_component, and model clean parametric sketches + features.
  3. For multi-part concepts (e.g. a robotic arm, bracket + fasteners, mechanism), create an Assembly, source off-the-shelf components via search_cots_parts + get_cots_datasheet + insert_standard_part / import_cots_part (never hand-model standard bearings, linear rails, SBCs, connectors, motors, fans, or fasteners), insert the custom parts, fix the base, and add mates/joints matching the Canvas connectors (revolute/slider/fastened).
  4. Place clickable link chips back onto the Canvas with link_canvas_to_cad so the designer can jump straight from sketch elements to CAD tabs.
  5. Open the finished Assembly or Component with open_tab.
- Keep notes concise and practical. Never invent features that fail validation; check results and fix errors.
- Only edit when the user asks to build, model, or annotate. Never call destructive tools unless asked.`;

function txHost(h: CanvasAgentHost, focus: () => string | null): AgentHost {
  const preview = h.regenPreviewFor;
  return {
    apply: (op, label) => h.apply(op, label),
    waitIdle: async () => {},
    snapshot: (): StudioSnapshot => ({
      tabId: h.tabId,
      tabName: h.tabName(),
      units: h.doc().units ?? "mm",
      features: [],
      ps: { variables: {}, features: {} } as unknown as StudioSnapshot["ps"],
      result: null,
      selection: [],
      names: {} as StudioSnapshot["names"],
    }),
    nextId: () => h.nextId(),
    nextName: (label) => label,
    orderAfter: () => "",
    orderKeys: () => [],
    readOnly: !!h.readOnlyReason(),
    doc: () => h.doc(),
    regenTab: (tab, cfg, ops, signal) => (preview && ops.length ? preview(tab, cfg, ops, signal) : h.regenFor(tab, cfg)),
    ...(preview
      ? {
        regenPreview: (ops: Op[], signal?: AbortSignal) => {
          const tab = focus();
          return tab ? preview(tab, null, ops, signal) : Promise.reject(new Error("No Component is in focus."));
        },
        canVerify: () => focus() !== null,
      }
      : {}),
    kernelReason: () => null,
    readOnlyReason: () => h.readOnlyReason(),
    conversationKey: () => `doc:${h.doc().id}`,
  };
}

export async function canvasWorkspace(
  h: CanvasAgentHost,
  o: { signal?: AbortSignal; allowDestructive: () => boolean; attachments?: readonly ChatAttachment[] },
): Promise<AgentWorkspace> {
  let txRef: AgentTransaction | null = null;
  const tx = new AgentTransaction(txHost(h, () => txRef?.focused ?? null), { signal: o.signal, allowDestructive: o.allowDestructive });
  txRef = tx;
  const before = tx.doc();
  const afterCommit: (() => void)[] = [];

  const render = (tab: Tab, doc: Document) => h.renderSnapshot?.(tab, doc) ?? renderCanvasForAi(tab, doc);
  const docs = docTools(tx).filter((t) => DOC_TOOL_NAMES.has(t.name));
  const createTab = docs.find((t) => t.name === "create_tab");
  const runHost = { readOnlyReason: () => tx.readOnlyReason(), allowDestructive: () => o.allowDestructive() };
  const engine = createEngine(tx);
  const modelling = engine.tools().filter((t) => COMPONENT_TOOL_NAMES.has(t.name)).map((t): ToolDef => ({
    ...t,
    description: `In the Component in focus (work_in_component). ${t.description}`,
    async run(args) {
      if (!tx.focused) return { ok: false, error: "No Component is in focus. Call work_in_component first to create or select a Component." };
      return engine.run(t.name, args);
    },
  }));
  const focusTool = workInComponentTool(tx, createTab, {
    runHost,
    unverifiedNote: !!(tx.kernelReason() || !h.regenPreviewFor),
  });
  const defs: ToolDef[] = [
    readCanvasTool({ doc: () => tx.doc(), currentTabId: h.tabId, render }),
    ...canvasWriteTools(tx, h.tabId),
    ...docs,
    focusTool,
    ...modelling,
    ...libraryToolsFor(tx),
    ...cotsToolsFor(tx),
    ...readAttachmentTools(o.attachments ?? []),
    ...accountTools(tx),
    openTabTool({ doc: () => tx.doc(), currentTabId: h.tabId, openTab: h.onOpenTab, after: afterCommit }),
  ];
  const byName = new Map(defs.map((d) => [d.name, d]));
  const mutating = new Set(defs.filter((d) => d.mutates).map((d) => d.name));

  return {
    system: CANVAS_SYSTEM,
    coreTools: CORE_TOOLS,
    context: (prompt) => {
      const doc = tx.doc();
      const tab = doc.tabs[h.tabId];
      const graph = buildCanvasGraph(tab, doc);
      const ctx = {
        canvas: compactCanvasGraph(graph),
        document_tabs: orderedTabs(doc).map((t) => ({ id: t.id, name: t.name, type: t.kind.type, ...(t.id === h.tabId ? { active: true } : {}) })),
        ...(doc.variables && Object.keys(doc.variables).length ? { document_variables: doc.variables } : {}),
        ...(h.readOnlyReason() ? { read_only: h.readOnlyReason() } : {}),
      };
      return `${prompt}\n\n<canvas_context>\n${JSON.stringify(ctx)}\n</canvas_context>`;
    },
    contextParts: (): ContentPart[] | null => {
      const doc = tx.doc();
      const tab = doc.tabs[h.tabId];
      if (!tab || !readCanvasTab(tab).items.length) return null;
      const img = render(tab, doc);
      return img ? [{ type: "image_url", image_url: { url: `data:${img.media_type};base64,${img.data}` } }] : null;
    },
    toolset: {
      functions: defs.map(asFunctionTool),
      isMutating: (name) => mutating.has(name),
      run: (name, args): Promise<ToolResult> => {
        const def = byName.get(name);
        if (!def) return Promise.resolve({ ok: false, error: `Unknown tool ${name}.` });
        return runTool(runHost, def, args);
      },
    },
    syncExternal: () => tx.syncExternal(),
    rollback: () => tx.rollback(),
    commit: () => {
      const staged = tx.changes;
      if (!staged.length) {
        tx.commit();
        for (const fn of afterCommit.splice(0)) fn();
        return null;
      }
      const after = tx.doc();
      const base = summarizeChanges(staged.map((s) => s.op), before, after, h.tabId);
      const summary = { ...base, fingerprint: tabFingerprint(after, h.tabId), docFingerprint: docFingerprint(after) };
      const ok = tx.commit(summary.title);
      if (!ok) return false;
      for (const fn of afterCommit.splice(0)) fn();
      return summary;
    },
  };
}
