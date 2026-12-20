/** Shared AI tools for reading, annotating, and linking Canvas ideation boards to CAD tabs. */
import type { ToolDef } from "@graphicad/ai-core";
import { orderedTabs, type Document, type Tab } from "../../../doc/types";
import { buildCanvasGraph, compactCanvasGraph } from "../../../tabs/canvas/graph";
import { newCanvasId, nextZ, readCanvasTab, setCanvasItemOp, type CanvasColorToken, type CanvasItem } from "../../../tabs/canvas/model";
import { renderCanvasForAi } from "../../../tabs/canvas/render";
import type { AgentTransaction } from "../transaction";

export function findCanvasTab(doc: Document, ref?: string, fallbackTabId?: string): Tab | null {
  const tabs = orderedTabs(doc).filter((t) => t.kind.type === "canvas");
  if (!tabs.length) return null;
  const q = ref?.trim().toLowerCase();
  if (q) return tabs.find((t) => t.id === ref?.trim() || t.name.toLowerCase() === q) ?? tabs.find((t) => t.name.toLowerCase().includes(q)) ?? null;
  return (fallbackTabId ? tabs.find((t) => t.id === fallbackTabId) : undefined) ?? tabs[0];
}

export interface CanvasToolContext {
  doc: () => Document;
  currentTabId?: string;
  render?: (tab: Tab, doc: Document) => { media_type: "image/png"; data: string } | null;
}

/** Read-only tool usable from ANY tab (Canvas, Component, or Assembly) to inspect a Canvas board + its annotated PNG. */
export function readCanvasTool(ctx: CanvasToolContext): ToolDef {
  return {
    name: "read_canvas",
    description:
      "Read a Canvas ideation tab: returns its structured spatial graph (recognized rough shapes, calibrated mm coordinates, dimensions, labels, containment/holes, kinematic chains, and CAD links) plus an annotated PNG snapshot with matching #1, #2, ... badges.",
    parameters: {
      type: "object",
      properties: {
        tab: { type: "string", description: "Canvas tab id or name (defaults to the active or first Canvas tab)." },
      },
      additionalProperties: false,
    },
    async run(args) {
      const doc = ctx.doc();
      const tab = findCanvasTab(doc, typeof args.tab === "string" ? args.tab : undefined, ctx.currentTabId);
      if (!tab) return { ok: false, error: "No Canvas tab found in this document." };
      const graph = buildCanvasGraph(tab, doc);
      const image = ctx.render ? ctx.render(tab, doc) : renderCanvasForAi(tab, doc, graph);
      return {
        ok: true,
        summary: `Read Canvas "${tab.name}" (${graph.summary.total} items, ${graph.connections.length} connections).`,
        graph: compactCanvasGraph(graph),
        ...(image ? { image } : {}),
      };
    },
  };
}

/** Mutating Canvas tools used inside the Canvas Assistant workspace (`tx` stages ops as one undo step). */
export function canvasWriteTools(tx: AgentTransaction, defaultTabId: string): ToolDef[] {
  const pxFromMm = (tab: Tab, doc: Document, pt?: [number, number]): [number, number] => {
    const g = buildCanvasGraph(tab, doc);
    if (!pt) return [g.originPx[0] + 20, g.originPx[1] + 40];
    return [g.originPx[0] + pt[0] * g.scale.px_per_mm, g.originPx[1] - pt[1] * g.scale.px_per_mm];
  };
  return [
    {
      name: "annotate_canvas",
      description: "Add a clarifying note, text label, dimension callout, or frame onto a Canvas tab.",
      parameters: {
        type: "object",
        properties: {
          tab: { type: "string", description: "Canvas tab id or name (default current)." },
          kind: { type: "string", enum: ["note", "label", "dimension", "frame"] },
          text: { type: "string", minLength: 1, description: "Note/label text, dimension value (e.g. '120 mm'), or frame title." },
          at_mm: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2, description: "[x_mm, y_mm] position in the Canvas graph coordinate frame." },
          to_mm: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2, description: "Second point [x_mm, y_mm] for dimension or frame corner." },
          color: { type: "string", enum: ["ink", "blue", "red", "green", "amber", "violet"] },
        },
        required: ["kind", "text"],
        additionalProperties: false,
      },
      mutates: true,
      async run(args) {
        const doc = tx.doc();
        const tab = findCanvasTab(doc, typeof args.tab === "string" ? args.tab : undefined, defaultTabId);
        if (!tab) return { ok: false, error: "No Canvas tab found." };
        const { items } = readCanvasTab(tab);
        const [x, y] = pxFromMm(tab, doc, Array.isArray(args.at_mm) ? (args.at_mm as [number, number]) : undefined);
        const color = (typeof args.color === "string" ? args.color : "blue") as CanvasColorToken;
        const id = newCanvasId("ai");
        const z = nextZ(items);
        let item: CanvasItem;
        if (args.kind === "dimension") {
          const [x2, y2] = pxFromMm(tab, doc, Array.isArray(args.to_mm) ? (args.to_mm as [number, number]) : undefined);
          item = { id, kind: "dimension", x1: x, y1: y, x2: x2 === x && y2 === y ? x + 120 : x2, y2, value: String(args.text), color, z };
        } else if (args.kind === "frame") {
          const [x2, y2] = pxFromMm(tab, doc, Array.isArray(args.to_mm) ? (args.to_mm as [number, number]) : undefined);
          item = { id, kind: "shape", shape: "frame", x, y, w: Math.max(80, x2 - x || 180), h: Math.max(60, y - y2 || 120), color, width: 1.5, label: String(args.text), z };
        } else {
          item = { id, kind: "text", style: args.kind === "label" ? "label" : "note", x, y, text: String(args.text), color, z };
        }
        const applied = await tx.apply(setCanvasItemOp(tab.id, item), { kind: "add", label: `Annotated Canvas "${tab.name}"` });
        if (!applied.ok) return { ok: false, error: applied.error ?? "Failed to annotate canvas." };
        return { ok: true, summary: `Added ${args.kind} "${args.text}" to ${tab.name}.`, item_id: id };
      },
    },
    {
      name: "link_canvas_to_cad",
      description: "Place a clickable CAD link chip on a Canvas tab pointing to a built Component or Assembly tab.",
      parameters: {
        type: "object",
        properties: {
          canvas: { type: "string", description: "Canvas tab id or name (default current)." },
          target_tab: { type: "string", minLength: 1, description: "Built Component or Assembly tab id or name." },
          near_tag: { type: "string", description: "Optional Canvas tag (e.g. '#2') to place the chip beside." },
          at_mm: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 },
          note: { type: "string", description: "Optional short note on the link." },
        },
        required: ["target_tab"],
        additionalProperties: false,
      },
      mutates: true,
      async run(args) {
        const doc = tx.doc();
        const tab = findCanvasTab(doc, typeof args.canvas === "string" ? args.canvas : undefined, defaultTabId);
        if (!tab) return { ok: false, error: "No Canvas tab found." };
        const q = String(args.target_tab).trim().toLowerCase();
        const target = orderedTabs(doc).find((t) => t.id === args.target_tab || t.name.toLowerCase() === q);
        if (!target) return { ok: false, error: `No tab matches ${JSON.stringify(args.target_tab)}.` };
        const { items } = readCanvasTab(tab);
        const g = buildCanvasGraph(tab, doc);
        let pos: [number, number];
        if (typeof args.near_tag === "string" && g.idByTag[args.near_tag]) {
          const near = g.items.find((it) => it.tag === args.near_tag);
          pos = near ? pxFromMm(tab, doc, [near.bbox_mm[2] + 4, near.bbox_mm[3]]) : pxFromMm(tab, doc);
        } else {
          pos = pxFromMm(tab, doc, Array.isArray(args.at_mm) ? (args.at_mm as [number, number]) : undefined);
        }
        const id = newCanvasId("ref");
        const item: CanvasItem = {
          id,
          kind: "cad_ref",
          x: pos[0],
          y: pos[1],
          targetTabId: target.id,
          targetName: target.name,
          targetKind: target.kind.type,
          ...(typeof args.note === "string" && args.note.trim() ? { note: args.note.trim() } : {}),
          z: nextZ(items),
        };
        const applied = await tx.apply(setCanvasItemOp(tab.id, item), { kind: "add", label: `Linked ${target.name} on Canvas` });
        if (!applied.ok) return { ok: false, error: applied.error ?? "Failed to link tab on canvas." };
        return { ok: true, summary: `Linked ${target.name} on ${tab.name}.`, item_id: id, target: { id: target.id, name: target.name, type: target.kind.type } };
      },
    },
  ];
}
