/**
 * R7-B: add_drawing_view with flat: true puts a sheet-metal part's flat
 * pattern on the sheet (orientation top, source.flat) with its bend table, as
 * the server's drawing-views reports it; a view without bends adds no table.
 */
import * as gc from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { createDocEngine, type DocHost, type DrawingDoc } from "./docEngine";
import { runTool } from "./engine";
import { docApply, loadWasm } from "./testing/wasmHost";
import type { Document, Op } from "./types";

beforeAll(() => loadWasm());

function host(bends: boolean) {
  let doc: Document = {
    id: "d1", name: "Doc", units: "mm",
    tabs: { ps1: { id: "ps1", name: "Bracket", order: "a", kind: { type: "part_studio", variables: {}, features: {} } } },
  };
  const sheet = { id: "s1", name: "Sheet 1", order: "a", size: "a3", landscape: true, views: [], annotations: [] };
  doc = docApply(doc, { op: "create_tab", tab: { id: "dr1", name: "Drawing", order: "b", kind: { type: "drawing", collections: { settings: { main: { standard: "iso" } }, sheets: { s1: sheet } } } } } as Op);
  let n = 0;
  const h: DocHost & { working: Document } = {
    working: doc,
    doc: () => h.working,
    async apply(op) {
      h.working = docApply(h.working, op);
      return { ok: true };
    },
    regenTab: async () => ({ bodies: [], features: {} }),
    orderKeyBetween: (a, b) => gc.order_key_between(a ?? "", b ?? ""),
    newId: (p) => `${p}${++n}`,
    drawing: {} as DocHost["drawing"],
    async drawingViews(d) {
      const s = (d as DrawingDoc).sheets[0];
      const v = s.views.at(-1)!;
      return {
        views: { [v.id]: {} },
        bboxes: [],
        ...(bends ? { bend_tables: { [v.id]: [{ id: "B1", direction: "up", angle: 90, radius: 2, allowance: 4.4925, length: 60 }, { id: "B2", direction: "down", angle: 90, radius: 2, allowance: 4.4925, length: 60 }] } } : {}),
      };
    },
  };
  return h;
}

const sheetOf = (d: Document) => {
  const t = d.tabs.dr1;
  if (t.kind.type !== "drawing") throw new Error("not a drawing");
  return (t.kind.collections as { sheets: Record<string, DrawingDoc["sheets"][number]> }).sheets.s1;
};

describe("flat-pattern drawing views", () => {
  it("adds the flat seen from the top, with the bend table", async () => {
    const h = host(true);
    const tool = createDocEngine(h).tools().find((t) => t.name === "add_drawing_view")!;
    const r = await runTool(h, tool, { tab: "Drawing", part_studio: "Bracket", flat: true, position: [150, 150] });
    expect(r.error).toBeUndefined();
    const s = sheetOf(h.working);
    expect(s.views[0].kind).toMatchObject({ type: "base", orientation: "top", source: { tab: "ps1", flat: true } });
    expect(s.views[0].show_hidden).toBe(false);
    const table = s.annotations.find((a) => a.type === "bom_table") as unknown as { columns: { header: string }[]; rows: string[][] };
    expect(table.columns.map((c) => c.header)).toEqual(["BEND", "DIRECTION", "ANGLE", "RADIUS", "ALLOWANCE", "LENGTH"]);
    expect(table.rows).toEqual([["B1", "UP", "90°", "2", "4.493", "60"], ["B2", "DOWN", "90°", "2", "4.493", "60"]]);
  });

  it("adds no table without bends, or when asked not to", async () => {
    for (const [bends, args] of [[false, {}], [true, { bend_table: false }]] as const) {
      const h = host(bends);
      const tool = createDocEngine(h).tools().find((t) => t.name === "add_drawing_view")!;
      expect((await runTool(h, tool, { tab: "Drawing", part_studio: "Bracket", flat: true, ...args })).ok).toBe(true);
      expect(sheetOf(h.working).annotations).toEqual([]);
    }
  });
});
