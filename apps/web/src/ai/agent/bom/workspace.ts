/**
 * The assistant inside a Bill of Materials (BOM) tab: reads live BOM rollups,
 * bulk-updates part numbers, descriptions, materials, vendors, unit costs,
 * purchased/hardware flags, BOM display settings, runs manufacturability
 * checks, and can place the BOM table onto a Drawing sheet — all as one undo
 * step.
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

export interface BomAgentHost {
  tabId: string;
  tabName(): string;
  doc(): Document;
  apply(op: Op, label?: string): boolean;
  readOnlyReason(): string | null;
  regenTab?(tab: string, configuration: string | null): Promise<RegenResult>;
  bomSnapshot(): Record<string, unknown>;
  nextId(): string;
  onToggleDfm?(): void;
}

const BOM_TOOLS: ReadonlySet<string> = new Set([
  "list_tabs", "list_document_variables",
  "create_bom", "get_bom", "set_bom_properties", "add_bom_table",
  "get_assembly", "lookup_thread", "list_hole_sizes",
]);

const BOM_SYSTEM = `You are Thrivima's Bill of Materials (BOM) Assistant, helping an engineer organize part numbers, materials, vendors, make-vs-buy classification, mass/cost rollups, and drawing BOM tables directly inside the active BOM tab.

Rules:
- Default \`tab\` to the active BOM tab in <bom_context> unless the user names another BOM tab.
- Use \`set_bom_properties\` to update part_number, description, material, vendor, cost, mass, or purchased flags on BOM items; use \`set_bom_settings\` to switch view structure (flattened/structured/parts_only/top_level), filter, currency, or linked assembly.
- Use \`get_bom\` after edits to verify updated totals and extended costs.
- Keep answers concise, tabular when comparing costs/masses/vendors, and practical for procurement and manufacturing. All edits save as one undo step.`;

const BOM_VOICE_RULES = `## Voice
You are talking with the user out loud while they look at their Bill of Materials (BOM).
- Answer in one or two short spoken sentences. Never read out ids, JSON or long tables; state totals, part counts, costs or materials concisely.
- Act with the BOM tools (get_bom, set_bom_properties, set_bom_settings, create_bom, add_bom_table, open_dfm_rollup, open_tab), then say what you did in one sentence. Only say it is done when the tool returned ok.
- Confirm any large bulk changes or currency/cost updates that sound ambiguous before applying.`;

const BOM_VOICE_OFF = /^(list_tabs|list_attachments|read_attachment)$/;
export const bomVoiceTool = (name: string) => !BOM_VOICE_OFF.test(name);

const NOUNS: Record<string, [string, string]> = {
  properties: ["BOM item", "BOM items"],
  settings: ["BOM setting", "BOM settings"],
};

function bomContext(doc: Document, tabId: string, snapshot: Record<string, unknown>, prompt: string): string {
  const tab = doc.tabs[tabId];
  const otherTabs = orderedTabs(doc).map((t) => ({ id: t.id, name: t.name, type: t.kind.type }));
  return `<bom_context>\n${JSON.stringify({ tab_id: tabId, tab_name: tab?.name, units: doc.units ?? "mm", ...snapshot, document_tabs: otherTabs }, null, 2)}\n</bom_context>\n\n${prompt}`;
}

export async function bomWorkspace(h: BomAgentHost, o: { signal?: AbortSignal; allowDestructive: () => boolean; attachments?: readonly ChatAttachment[] }): Promise<AgentWorkspace> {
  const tx = new AgentTransaction(
    collectionTxHost({
      tabId: h.tabId,
      keyPrefix: "bom",
      tabName: () => h.tabName(),
      doc: () => h.doc(),
      apply: (op, label) => h.apply(op, label),
      readOnlyReason: () => h.readOnlyReason(),
      regenTab: h.regenTab,
      nextId: () => h.nextId(),
    }),
    { signal: o.signal, allowDestructive: o.allowDestructive },
  );
  const before = tx.doc();
  const after: (() => void)[] = [];

  const bomExtra: ToolDef[] = [
    {
      name: "set_bom_settings",
      description: "Update the BOM tab settings: view ('flattened' | 'structured' | 'parts_only' | 'top_level'), filter ('all' | 'purchased' | 'manufactured' | 'hardware' | 'parts'), currency (e.g. 'USD', 'EUR', 'INR'), or linked assembly tab id.",
      mutates: true,
      parameters: {
        type: "object",
        properties: {
          view: { type: "string", enum: ["flattened", "structured", "parts_only", "top_level"] },
          filter: { type: "string", enum: ["all", "purchased", "manufactured", "hardware", "parts"] },
          currency: { type: "string", minLength: 3, maxLength: 5 },
          assembly: { type: "string", minLength: 1 },
        },
        additionalProperties: false,
      },
      async run(args) {
        const colls = (tx.doc().tabs[h.tabId]?.kind as { collections?: Record<string, Record<string, Record<string, unknown>>> } | undefined)?.collections ?? {};
        const prev = colls.settings?.main ?? {};
        const next = { ...prev, ...args };
        const op: Op = { op: "set_entry", tab: h.tabId, collection: "settings", id: "main", value: next } as Op;
        const r = await tx.apply(op, { kind: "other", label: "Updated BOM settings" });
        return r.ok ? { ok: true, settings: next, summary: "Updated BOM settings." } : { ok: false, error: r.error ?? "Update failed" };
      },
    },
    {
      name: "open_dfm_rollup",
      description: "Toggle the Manufacturability (DFM) roll-up panel inside the BOM tab.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      async run() {
        after.push(() => h.onToggleDfm?.());
        return { ok: true, summary: "Opening the Manufacturability roll-up." };
      },
    },
    openTabTool({ doc: () => tx.doc(), currentTabId: h.tabId, after }),
  ];

  const tools = [...docTools(tx).filter((t) => BOM_TOOLS.has(t.name)), ...bomExtra, ...readAttachmentTools(o.attachments ?? []), ...accountTools(tx)];
  const byName = new Map(tools.map((t) => [t.name, t] as const));
  const runHost = { readOnlyReason: () => tx.readOnlyReason(), allowDestructive: () => o.allowDestructive() };
  const flush = () => {
    const list = after.splice(0);
    if (list.length) setTimeout(() => list.forEach((f) => f()), 80);
  };
  return {
    system: [BOM_SYSTEM, tx.readOnlyReason() ? "This document is view only: use read-only analysis and explain what edits would be needed." : ""].filter(Boolean).join("\n\n"),
    voice: { rules: BOM_VOICE_RULES, tool: bomVoiceTool },
    context: (prompt) => bomContext(tx.doc(), h.tabId, h.bomSnapshot(), prompt),
    stepTitle: (tool) => tool.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()),
    toolset: {
      functions: tools.map(asFunctionTool),
      isMutating: (name) => !!byName.get(name)?.mutates,
      async run(name, args): Promise<ToolResult> {
        const tool = byName.get(name);
        if (!tool) return { ok: false, error: `There is no tool ${JSON.stringify(name)} in BOM.` };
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
