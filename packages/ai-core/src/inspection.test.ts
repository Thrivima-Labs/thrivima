import { describe, expect, it } from "vitest";
import { characteristics, inspectionBalloons, inspectionCsv, parseDimension } from "./inspection";

describe("inspection", () => {
  it("reads nominal, limits and fits from printed dimensions", () => {
    expect(parseDimension("40 ±0.1")).toEqual({ nominal: 40, upper: 40.1, lower: 39.9, note: "" });
    expect(parseDimension("⌀6.5 H7")).toMatchObject({ nominal: 6.5, upper: null, note: "H7" });
    const dev = parseDimension("25 +0.05 −0.02");
    expect(dev.nominal).toBe(25);
    expect(dev.upper).toBeCloseTo(25.05, 9);
    expect(dev.lower).toBeCloseTo(24.98, 9);
    expect(parseDimension("4× ⌀3.4 THRU")).toMatchObject({ nominal: 3.4 });
    expect(parseDimension("25.05 24.98")).toMatchObject({ upper: 25.05, lower: 24.98, note: "limits" });
    expect(parseDimension("R5")).toMatchObject({ nominal: 5 });
  });

  it("numbers characteristics in reading order and balloons each beside its text", () => {
    const sheet = {
      views: [{ id: "front", position: [100, 100] as [number, number], scale: 2 }],
      annotations: [
        { type: "dimension", id: "low", refs: [{ view: "front" }] },
        { type: "dimension", id: "high", refs: [{ view: "front" }] },
        { type: "gdt", id: "g", attach: { view: "front" } },
        { type: "note", id: "n" },
      ],
    };
    const dl = {
      items: [
        { type: "line" }, { type: "text", text: "40 ±0.1", pos: [120, 60] as [number, number] },
        { type: "text", text: "⌀6.5", pos: [90, 160] as [number, number] }, { type: "text", text: "H7", pos: [96, 160] as [number, number] },
        { type: "text", text: "4× ⌀10", pos: [148, 166] as [number, number] },
        { type: "text", text: "⌖ ⌀0.1 A", pos: [150, 161] as [number, number] },
        { type: "text", text: "BREAK EDGES", pos: [10, 10] as [number, number] },
      ],
      groups: [{ id: "low", start: 0, end: 2 }, { id: "high", start: 2, end: 4 }, { id: "g", start: 4, end: 6 }, { id: "n", start: 6, end: 7 }],
    };
    const c = characteristics(sheet, dl);
    expect(c.map((x) => [x.n, x.annotation, x.text])).toEqual([[1, "high", "⌀6.5 H7"], [2, "g", "4× ⌀10 ⌖ ⌀0.1 A"], [3, "low", "40 ±0.1"]]);
    expect(c[1]).toMatchObject({ kind: "gdt", upper: 0.1, lower: 0 });
    const b = inspectionBalloons(sheet, c);
    expect(b[0]).toMatchObject({ type: "balloon", id: "ib_1", item: "1", attach: { view: "front", target: { point: [-3.5, 30] } } });
    const csv = inspectionCsv(c, { part: "Bracket", sheet: "Sheet 1" }).split("\n");
    expect(csv[0]).toBe("# Inspection report: Bracket");
    expect(csv[1]).toBe("Char,Sheet,View,Type,Characteristic,Nominal,Upper limit,Lower limit,Note,Measured,Result");
    expect(csv[4]).toBe("3,Sheet 1,front,dimension,40 ±0.1,40,40.1,39.9,,,");
  });
});

describe("add_inspection_balloons", () => {
  it("numbers the sheet, balloons it, returns the CSV, and renumbers on a rerun", async () => {
    const { drawingTools } = await import("./drawingTools");
    const sheet: Record<string, any> = { id: "s1", name: "Sheet 1", size: "a3", views: [{ id: "front", position: [100, 100], scale: 1, kind: { type: "base" } }], annotations: [{ type: "dimension", id: "d1", refs: [{ view: "front", target: { edge: "e" } }], text_position: [100, 130] }] };
    const tab: Record<string, any> = { id: "drw", name: "Drawing 1", kind: { type: "drawing", collections: { settings: { main: {} }, sheets: { s1: sheet } } } };
    const tools = Object.fromEntries(drawingTools({
      doc: () => ({ id: "d", name: "D", tabs: { drw: tab } }) as never,
      drawingTab: () => ({ tab: tab as never, drawing: { sheets: Object.values(tab.kind.collections.sheets) } as never }),
      newId: (p) => `${p}1`,
      async commit(op, label, extra = {}) {
        tab.kind.collections.sheets.s1 = (op as any).value;
        return { ok: true, summary: label, ...extra };
      },
      drawingViews: async () => ({ views: { front: { edges: [["e", [[0, 0], [10, 0]]]] } } }),
      displayList: (d: any) => {
        const s = d.sheets[0];
        const items = s.annotations.map((a: any) => ({ type: "text", text: a.type === "balloon" ? a.item : "40 ±0.1", pos: a.text_position ?? a.position }));
        return { items, groups: s.annotations.map((a: any, i: number) => ({ id: a.id, start: i, end: i + 1 })) };
      },
    }).map((t) => [t.name, t]));
    const r = (await tools.add_inspection_balloons.run({})) as Record<string, any>;
    expect(r.ok).toBe(true);
    expect(r.characteristics).toEqual([{ n: 1, type: "dimension", text: "40 ±0.1", nominal: 40, upper: 40.1, lower: 39.9, view: "front" }]);
    expect(r.csv.split("\n").slice(0, 3)).toEqual(["# Inspection report: Drawing 1", "Char,Sheet,View,Type,Characteristic,Nominal,Upper limit,Lower limit,Note,Measured,Result", "1,Sheet 1,front,dimension,40 ±0.1,40,40.1,39.9,,,"]);
    await tools.add_inspection_balloons.run({});
    expect(tab.kind.collections.sheets.s1.annotations.filter((a: any) => a.type === "balloon")).toHaveLength(1);
  });
});
