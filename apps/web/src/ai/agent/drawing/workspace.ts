/**
 * The assistant inside a Drawing tab: creates and edits sheets, views,
 * sections, details, breaks, dimensions, GD&T, datums, centerlines, hole & BOM
 * tables, title blocks, and runs ISO/ASME drawing reviews — all through the
 * shared ai-core drawing tools as one undoable transaction.
 */
import { asFunctionTool, runTool, type ToolDef, type ToolResult } from "@graphicad/ai-core";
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

export interface DrawingAgentHost {
  tabId: string;
  tabName(): string;
  doc(): Document;
  apply(op: Op, label?: string): boolean;
  readOnlyReason(): string | null;
  kernelReason(): string | null;
  regenTab(tab: string, configuration: string | null): Promise<RegenResult>;
  drawingViews?: (drawing: unknown, sheet: string | null, sources: unknown[]) => Promise<Record<string, unknown>>;
  activeSheetId(): string | null;
  selection?(): string[];
  nextId(): string;
  onSelectSheet?(id: string): void;
  onReviewToggle?(): void;
}

const DRAWING_TOOLS: ReadonlySet<string> = new Set([
  "list_tabs", "list_document_variables",
  "create_drawing", "get_drawing", "add_drawing_sheet", "add_drawing_view", "edit_drawing_view",
  "add_section_view", "add_detail_view", "add_view_break", "add_broken_out_section",
  "auto_dimension", "add_dimension", "add_gdt", "add_datum_symbol", "add_leader_note", "add_note",
  "add_center_mark", "add_centerline", "add_bolt_circle", "delete_annotation",
  "add_balloons", "add_hole_table", "add_bom_table", "add_cut_list_table", "add_inspection_balloons",
  "pmi_to_drawing", "get_view_edges", "get_drawing_layout", "arrange_annotations",
  "set_title_block", "check_drawing_references", "review_drawing",
  "lookup_thread", "list_hole_sizes", "get_hole_callouts",
]);

const DRAWING_SYSTEM = `You are Thrivima's Drawing Assistant, helping an engineer create, dimension, annotate, and review 2D engineering drawings directly inside the active Drawing tab.

Rules:
- Default \`tab\` to the active drawing tab shown in <drawing_context> unless the user names another drawing tab.
- Inspect the sheet first with \`get_drawing\` or \`get_view_edges\` before placing geometry-attached dimensions, GD&T frames, datums, or section cuts so every reference matches an existing view/edge/circle.
- When asked to clean up overlaps or improve readability, run \`get_drawing_layout\` / \`arrange_annotations\` and \`review_drawing\`.
- Follow ASME Y14.5 / ISO 129-1 best practices: avoid duplicate dimensions, keep views clear of the title block, add center marks on holes/circles, and explain engineering rationale clearly and concisely.
- All changes are staged and saved as one undo step.`;

const DRAWING_VOICE_RULES = `## Voice
You are talking with the user out loud while they look at their 2D engineering drawing.
- Answer in one or two short spoken sentences. Never read out ids, JSON or long lists; say sheet names, view names, dimensions and tolerances plainly.
- Inspect the sheet first with get_drawing or get_view_edges before adding dimensions, GD&T, datums, sections or tables.
- Act with the drawing tools (including add_bom_table, pmi_to_drawing, auto_dimension, review_drawing, switch_sheet, open_tab), then say what you did in one sentence. Only say it is done when the tool returned ok.
- Before deleting an annotation with delete_annotation, say what you will delete and wait for the user to say yes.`;

const DRAWING_VOICE_OFF = /^(list_tabs|list_attachments|read_attachment)$/;
export const drawingVoiceTool = (name: string) => !DRAWING_VOICE_OFF.test(name);

const NOUNS: Record<string, [string, string]> = {
  sheets: ["sheet", "sheets"],
  settings: ["drawing setting", "drawing settings"],
};

function drawingContext(doc: Document, tabId: string, activeSheetId: string | null, selection: string[], prompt: string): string {
  const tab = doc.tabs[tabId];
  const colls = (tab?.kind as { collections?: Record<string, Record<string, Record<string, unknown>>> } | undefined)?.collections ?? {};
  const settings = colls.settings?.main ?? {};
  const sheets = Object.values(colls.sheets ?? {}).map((s) => {
    const views = Array.isArray(s.views) ? (s.views as Record<string, unknown>[]) : [];
    const anns = Array.isArray(s.annotations) ? (s.annotations as Record<string, unknown>[]) : [];
    return {
      id: s.id,
      name: s.name,
      active: s.id === activeSheetId,
      size: s.size,
      landscape: s.landscape,
      views: views.map((v) => ({ id: v.id, type: (v.kind as { type?: string } | undefined)?.type, scale: v.scale, position: v.position })),
      annotations_count: anns.length,
    };
  });
  const otherTabs = orderedTabs(doc).map((t) => ({ id: t.id, name: t.name, type: t.kind.type }));
  return `<drawing_context>\n${JSON.stringify({ tab_id: tabId, tab_name: tab?.name, units: doc.units ?? "mm", standard: settings.standard ?? "iso", active_sheet: activeSheetId, sheets, selection, document_tabs: otherTabs }, null, 2)}\n</drawing_context>\n\n${prompt}`;
}

export async function drawingWorkspace(h: DrawingAgentHost, o: { signal?: AbortSignal; allowDestructive: () => boolean; attachments?: readonly ChatAttachment[] }): Promise<AgentWorkspace> {
  const tx = new AgentTransaction(
    collectionTxHost({
      tabId: h.tabId,
      keyPrefix: "drw",
      tabName: () => h.tabName(),
      doc: () => h.doc(),
      apply: (op, label) => h.apply(op, label),
      readOnlyReason: () => h.readOnlyReason(),
      kernelReason: () => h.kernelReason(),
      regenTab: (t, cfg) => h.regenTab(t, cfg),
      drawingViews: h.drawingViews,
      selection: () => h.selection?.() ?? [],
      nextId: () => h.nextId(),
    }),
    { signal: o.signal, allowDestructive: o.allowDestructive },
  );
  const before = tx.doc();
  const after: (() => void)[] = [];
  const viewTools: ToolDef[] = [
    {
      name: "switch_sheet",
      description: "Switch the Drawing viewport to show a sheet by id or name.",
      parameters: { type: "object", properties: { sheet: { type: "string", minLength: 1 } }, required: ["sheet"], additionalProperties: false },
      async run(args) {
        const colls = (tx.doc().tabs[h.tabId]?.kind as { collections?: Record<string, Record<string, { id?: string; name?: string }>> } | undefined)?.collections ?? {};
        const key = String(args.sheet).toLowerCase();
        const found = Object.values(colls.sheets ?? {}).find((s) => s.id?.toLowerCase() === key || s.name?.toLowerCase() === key);
        if (!found?.id) return { ok: false, error: `Sheet ${JSON.stringify(args.sheet)} not found.` };
        after.push(() => h.onSelectSheet?.(found.id!));
        return { ok: true, summary: `Showing sheet ${found.name ?? found.id}.` };
      },
    },
    openTabTool({ doc: () => tx.doc(), currentTabId: h.tabId, after }),
  ];
  const tools = [...docTools(tx).filter((t) => DRAWING_TOOLS.has(t.name)), ...readAttachmentTools(o.attachments ?? []), ...accountTools(tx), ...viewTools];
  const byName = new Map(tools.map((t) => [t.name, t] as const));
  const runHost = { readOnlyReason: () => tx.readOnlyReason(), allowDestructive: () => o.allowDestructive() };
  const flush = () => {
    const list = after.splice(0);
    if (list.length) setTimeout(() => list.forEach((f) => f()), 80);
  };
  return {
    system: [DRAWING_SYSTEM, tx.readOnlyReason() ? "This document is view only: answer using read-only tools and explain what changes would be needed." : ""].filter(Boolean).join("\n\n"),
    voice: { rules: DRAWING_VOICE_RULES, tool: drawingVoiceTool },
    context: (prompt) => drawingContext(tx.doc(), h.tabId, h.activeSheetId(), h.selection?.() ?? [], prompt),
    stepTitle: (tool) => tool.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()),
    toolset: {
      functions: tools.map(asFunctionTool),
      isMutating: (name) => !!byName.get(name)?.mutates,
      async run(name, args): Promise<ToolResult> {
        const tool = byName.get(name);
        if (!tool) return { ok: false, error: `There is no tool ${JSON.stringify(name)} in a drawing.` };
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
      if (ok) flush();
      else after.length = 0;
      return ok ? summary : false;
    },
  };
}
