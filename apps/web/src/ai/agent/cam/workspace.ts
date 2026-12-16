/**
 * The assistant inside a Manufacture (CAM) tab: creates setups, runs hole
 * recognition and auto-programming, adds/edits/suppresses milling and drilling
 * operations, generates toolpaths, runs stock-removal simulation and posts
 * G-code — all staged as one undoable step.
 */
import { asFunctionTool, camData, orderedSetups, runTool, setupOperations, type ToolDef, type ToolResult } from "@graphicad/ai-core";
import { orderedTabs, type Document, type Op } from "../../../doc/types";
import type { RegenResult } from "../../../partstudio/regen";
import { accountTools } from "../accountTools";
import { readAttachmentTools, type ChatAttachment } from "../attachments";
import type { ChangeSummary } from "../changes";
import type { AgentWorkspace } from "../loop";
import { collectionTxHost, summarizeCollectionChanges } from "../tabHost";
import { openTabTool } from "../openTabTool";
import { docTools } from "../toolset";
import { AgentTransaction } from "../transaction";

export interface CamAgentHost {
  tabId: string;
  tabName(): string;
  doc(): Document;
  apply(op: Op, label?: string): boolean;
  readOnlyReason(): string | null;
  kernelReason(): string | null;
  regenTab(tab: string, configuration: string | null): Promise<RegenResult>;
  genServer(): { docId: string; branch: string } | null;
  activeSetupId(): string | null;
  selectedOpId(): string | null;
  selection?(): string[];
  nextId(): string;
  onCommitted?(): void;
  onStartSim?(): void;
  onOpenPost?(): void;
}

const CAM_TOOLS: ReadonlySet<string> = new Set([
  "list_tabs", "list_document_variables",
  "create_setup", "add_cam_operation", "generate_toolpaths", "simulate", "post_gcode",
  "recognize_holes", "auto_program", "import_tool_library",
  "lookup_thread", "list_hole_sizes", "get_hole_callouts",
]);

const CAM_SYSTEM = `You are Thrivima's Manufacture (CAM) Assistant, helping a machinist or engineer set up stock, WCS, tooling, milling/drilling operations, simulation, and G-code inside the active Manufacture tab.

Rules:
- Default \`tab\` to the active Manufacture tab in <cam_context> and \`setup\` to \`active_setup\` unless the user names another setup.
- Always check \`recognize_holes\` or \`generate_toolpaths\` and \`simulate\` after creating or modifying operations to catch gouges, rapid collisions, holder collisions, or insufficient flute length.
- Use \`edit_cam_operation\` or \`delete_cam_operation\` to modify/suppress/remove existing operations instead of duplicating them.
- Use \`start_simulation_animation\` when the user asks to watch or animate stock removal in the 3D viewport.
- Give practical machinist numbers (material, tool diameter, RPM, feed, stepdown, cycle time, gouge/collision verdict). All edits save as one undo step.`;

const CAM_VOICE_RULES = `## Voice
You are talking with the user out loud while they look at their Manufacture (CAM) setup.
- Answer in one or two short spoken sentences. Never read out ids, G-code lines, JSON or long lists; say setup and operation names and practical numbers (tool, stepdown, cycle time, gouge/collision status).
- Numbers you heard may be misheard: when a tool size, speed, feed or depth sounds unusual, confirm it before applying.
- Act with the CAM tools, then say what you did in one sentence. Only say it is done when the tool returned ok.
- Before deleting an operation with delete_cam_operation, say which operation you will delete and wait for the user to say yes.
- Use start_simulation_animation or open_post_processor when asked to animate stock removal or post G-code, and open_tab to switch to another tab.`;

const CAM_VOICE_OFF = /^(list_tabs|list_attachments|read_attachment|import_tool_library)$/;
export const camVoiceTool = (name: string) => !CAM_VOICE_OFF.test(name);

const NOUNS: Record<string, [string, string]> = {
  setups: ["setup", "setups"],
  operations: ["operation", "operations"],
  tools: ["tool", "tools"],
};

function camContext(doc: Document, tabId: string, activeSetupId: string | null, selectedOpId: string | null, prompt: string): string {
  const tab = doc.tabs[tabId];
  const raw = (tab?.kind as { collections?: Record<string, Record<string, unknown>> } | undefined)?.collections;
  const data = camData(raw);
  const setups = orderedSetups(data).map((s) => ({
    id: s.id,
    name: s.name,
    active: s.id === activeSetupId,
    material: s.material,
    source: s.source,
    work_offset: s.work_offset,
    post: s.post,
    operations: setupOperations(data, s.id).map((o) => ({
      id: o.id,
      name: o.name,
      kind: o.kind,
      tool: o.tool,
      suppressed: !!o.suppressed,
      selected: o.id === selectedOpId,
    })),
  }));
  const otherTabs = orderedTabs(doc).map((t) => ({ id: t.id, name: t.name, type: t.kind.type }));
  return `<cam_context>\n${JSON.stringify({ tab_id: tabId, tab_name: tab?.name, units: doc.units ?? "mm", active_setup: activeSetupId, selected_op: selectedOpId, setups, custom_tools: Object.keys(data.tools).length, document_tabs: otherTabs }, null, 2)}\n</cam_context>\n\n${prompt}`;
}

export async function camWorkspace(h: CamAgentHost, o: { signal?: AbortSignal; allowDestructive: () => boolean; attachments?: readonly ChatAttachment[] }): Promise<AgentWorkspace> {
  const tx = new AgentTransaction(
    collectionTxHost({
      tabId: h.tabId,
      keyPrefix: "cam",
      tabName: () => h.tabName(),
      doc: () => h.doc(),
      apply: (op, label) => h.apply(op, label),
      readOnlyReason: () => h.readOnlyReason(),
      kernelReason: () => h.kernelReason(),
      regenTab: (t, cfg) => h.regenTab(t, cfg),
      genServer: () => h.genServer(),
      selection: () => h.selection?.() ?? [],
      nextId: () => h.nextId(),
    }),
    { signal: o.signal, allowDestructive: o.allowDestructive },
  );
  const before = tx.doc();
  const after: (() => void)[] = [];

  const camExtra: ToolDef[] = [
    {
      name: "edit_cam_operation",
      description: "Update fields on an existing CAM operation (name, suppressed, tool, stepdown, stepover, stock_to_leave, rpm, feed, plunge, coolant, top, bottom, tabs).",
      mutates: true,
      parameters: {
        type: "object",
        properties: {
          operation: { type: "string", minLength: 1, description: "Operation id or exact name" },
          patch: { type: "object", description: "Fields to update on the operation" },
        },
        required: ["operation", "patch"],
        additionalProperties: false,
      },
      async run(args) {
        const colls = (tx.doc().tabs[h.tabId]?.kind as { collections?: Record<string, Record<string, Record<string, unknown>>> } | undefined)?.collections ?? {};
        const ops = colls.operations ?? {};
        const key = String(args.operation).toLowerCase();
        const found = Object.values(ops).find((x) => String(x.id ?? "").toLowerCase() === key || String(x.name ?? "").toLowerCase() === key);
        if (!found?.id) return { ok: false, error: `Operation ${JSON.stringify(args.operation)} not found.` };
        const patch = (args.patch ?? {}) as Record<string, unknown>;
        const next: Record<string, unknown> = { ...found, ...patch, id: found.id, setup: found.setup };
        const op: Op = { op: "set_entry", tab: h.tabId, collection: "operations", id: String(found.id), value: next } as Op;
        const r = await tx.apply(op, { kind: "other", label: `Updated operation ${String(next.name ?? found.id)}` });
        return r.ok ? { ok: true, id: found.id, summary: `Updated operation ${String(next.name ?? found.id)}.` } : { ok: false, error: r.error ?? "Update failed" };
      },
    },
    {
      name: "delete_cam_operation",
      description: "Delete an existing CAM operation by id or name.",
      mutates: true,
      destructive: true,
      parameters: {
        type: "object",
        properties: { operation: { type: "string", minLength: 1, description: "Operation id or exact name" } },
        required: ["operation"],
        additionalProperties: false,
      },
      async run(args) {
        const colls = (tx.doc().tabs[h.tabId]?.kind as { collections?: Record<string, Record<string, Record<string, unknown>>> } | undefined)?.collections ?? {};
        const ops = colls.operations ?? {};
        const key = String(args.operation).toLowerCase();
        const found = Object.values(ops).find((x) => String(x.id ?? "").toLowerCase() === key || String(x.name ?? "").toLowerCase() === key);
        if (!found?.id) return { ok: false, error: `Operation ${JSON.stringify(args.operation)} not found.` };
        const op: Op = { op: "set_entry", tab: h.tabId, collection: "operations", id: String(found.id), value: null } as Op;
        const r = await tx.apply(op, { kind: "other", label: `Deleted operation ${String(found.name ?? found.id)}` });
        return r.ok ? { ok: true, summary: `Deleted operation ${String(found.name ?? found.id)}.` } : { ok: false, error: r.error ?? "Delete failed" };
      },
    },
    {
      name: "start_simulation_animation",
      description: "Launch the interactive 3D stock-removal simulation animation in the Manufacture viewport.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      async run() {
        after.push(() => h.onStartSim?.());
        return { ok: true, summary: "Starting live 3D stock-removal simulation in the viewport." };
      },
    },
    {
      name: "open_post_processor",
      description: "Open the Post Process G-code dialog in the Manufacture tab.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      async run() {
        after.push(() => h.onOpenPost?.());
        return { ok: true, summary: "Opening the Post Process dialog." };
      },
    },
    openTabTool({ doc: () => tx.doc(), currentTabId: h.tabId, after }),
  ];

  const tools = [...docTools(tx).filter((t) => CAM_TOOLS.has(t.name)), ...camExtra, ...readAttachmentTools(o.attachments ?? []), ...accountTools(tx)];
  const byName = new Map(tools.map((t) => [t.name, t] as const));
  const runHost = { readOnlyReason: () => tx.readOnlyReason(), allowDestructive: () => o.allowDestructive() };
  const flush = () => {
    const list = after.splice(0);
    if (list.length) setTimeout(() => list.forEach((f) => f()), 140);
  };
  return {
    system: [CAM_SYSTEM, tx.readOnlyReason() ? "This document is view only: use read-only tools and explain what setup or operation changes would be needed." : ""].filter(Boolean).join("\n\n"),
    voice: { rules: CAM_VOICE_RULES, tool: camVoiceTool },
    context: (prompt) => camContext(tx.doc(), h.tabId, h.activeSetupId(), h.selectedOpId(), prompt),
    stepTitle: (tool) => tool.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()),
    toolset: {
      functions: tools.map(asFunctionTool),
      isMutating: (name) => !!byName.get(name)?.mutates,
      async run(name, args): Promise<ToolResult> {
        const tool = byName.get(name);
        if (!tool) return { ok: false, error: `There is no tool ${JSON.stringify(name)} in Manufacture.` };
        return runTool(runHost, tool, args);
      },
    },
    syncExternal: () => tx.syncExternal(),
    rollback: () => {
      after.length = 0;
      tx.rollback();
    },
    commit: (): ChangeSummary | null | false => {
      const staged = tx.changes;
      if (!staged.length) {
        tx.commit();
        flush();
        return null;
      }
      const summary = summarizeCollectionChanges(staged.map((s) => s.op), before, tx.result, h.tabId, NOUNS);
      const ok = tx.commit(summary.title);
      if (ok) {
        h.onCommitted?.();
        flush();
      } else {
        after.length = 0;
      }
      return ok ? summary : false;
    },
  };
}
