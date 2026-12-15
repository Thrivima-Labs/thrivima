/**
 * Drawing tools on assembly views, crops, rectangular details and broken-out
 * sections, against a fake kernel: an assembly of two parts side by side
 * (edges prefixed with their instance), a side view, and a broken-out cut
 * that hatches the region it is given when that region overlaps the parts.
 */
import { describe, expect, it } from "vitest";
import type { Op } from "./types";
import { drawingTools, outlineOf, type DrawingData } from "./drawingTools";

type Json = Record<string, any>;

function fake(opts: { bom?: boolean } = {}) {
  const sheet: Json = {
    id: "s1", name: "Sheet 1", order: "a", size: "a3",
    views: [
      { id: "front", position: [150, 100], scale: 1, kind: { type: "base", source: { document: "d1", tab: "asm" }, orientation: "front" } },
      { id: "side", position: [250, 100], scale: 1, kind: { type: "projected", parent: "front", direction: "right" } },
    ],
    annotations: [] as Json[],
  };
  const tab: Json = { id: "drw", name: "Drawing 1", order: "c", kind: { type: "drawing", collections: { settings: { main: { standard: "iso" } }, sheets: { s1: sheet } } } };
  const asm: Json = {
    id: "asm", name: "Assembly 1", order: "b",
    kind: { type: "assembly", collections: { instances: { i1: { id: "i1", name: "Plate <1>", source: { document: "d1", tab: "ps", part: "b1" } }, i2: { id: "i2", name: "Block <1>", source: { document: "d1", tab: "ps", part: "b2" } } } } },
  };
  const doc: Json = { id: "d1", name: "Rig", tabs: { drw: tab, asm, ps: { id: "ps", name: "Component 1", order: "a", kind: { type: "part_studio", features: {}, variables: {} } } } };
  let n = 0;
  const asked: (string | null)[] = [];
  const tools = Object.fromEntries(
    drawingTools({
      doc: () => doc as never,
      drawingTab: () => ({ tab: tab as never, drawing: { ...tab.kind.collections.settings.main, sheets: Object.values(tab.kind.collections.sheets) } as DrawingData }),
      newId: (p) => `${p}${++n}`,
      async commit(op: Op, label: string, extra = {}) {
        const o = op as Json;
        tab.kind.collections.sheets[o.id] = o.value;
        return { ok: true, summary: label, ...extra };
      },
      async bomItems(a) {
        asked.push(a);
        return opts.bom ? { "ps:b1": "7", "ps:b2": "8" } : null;
      },
      async drawingViews(drawing: any, sheetId) {
        const s = drawing.sheets.find((x: Json) => x.id === sheetId);
        const front = s.views.find((v: Json) => v.id === "front");
        // The cut hatches the part of its region inside the parts' box (x -30..30, y -5..5).
        const hatch = (front.broken_out ?? []).flatMap((b: Json) => {
          const r = b.region as [number, number][];
          const [x0, x1] = [Math.max(-30, Math.min(...r.map((p) => p[0]))), Math.min(30, Math.max(...r.map((p) => p[0])))];
          const [y0, y1] = [Math.max(-5, Math.min(...r.map((p) => p[1]))), Math.min(5, Math.max(...r.map((p) => p[1])))];
          return x1 > x0 && y1 > y0 ? [[[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]]] : [];
        });
        return {
          views: {
            front: {
              edges: [["i1/top", [[-30, 5], [0, 5]]], ["i1/left", [[-30, -5], [-30, 5]]], ["i2/top", [[0, 5], [30, 5]]], ["i2/right", [[30, -5], [30, 5]]]],
              bbox: [[-30, -5], [30, 5]],
              hatch,
            },
            side: { edges: [["i1/end", [[-10, -5], [10, -5]]]], circles: [["i2/bore", [0, 0], 2]], bbox: [[-10, -5], [10, 5]] },
          },
          section_areas: (hatch.length ? { front: [{ body: "i1", area: 50, outer: 1, holes: 0, closed: true }] } : {}) as Json,
        };
      },
    }).map((t) => [t.name, t]),
  );
  return { tools, asked, sheet: () => tab.kind.collections.sheets.s1 as Json };
}

describe("drawing tools on assemblies, crops and broken-out sections", () => {
  it("outlines: two corners span a rectangle, three or more an outline, a line nothing", () => {
    expect(outlineOf([[0, 0], [4, 2]])).toEqual([[0, 0], [4, 0], [4, 2], [0, 2]]);
    expect(outlineOf([[0, 0], [4, 0], [0, 3]])).toHaveLength(3);
    expect(outlineOf([[0, 0], [4, 0], [8, 0]])).toBeNull();
    expect(outlineOf([[0, 0]])).toBeNull();
  });

  it("balloons an assembly view's parts with the BOM's item numbers, once per part", async () => {
    const { tools, asked, sheet } = fake({ bom: true });
    const r = (await tools.add_balloons.run({ view: "front" })) as Json;
    expect(r.ok).toBe(true);
    expect(asked).toEqual(["asm"]);
    expect(r.added.map((a: Json) => [a.part, a.item, a.from]).sort()).toEqual([["ps:b1", "7", "bom"], ["ps:b2", "8", "bom"]]);
    const balloons = sheet().annotations.filter((a: Json) => a.type === "balloon");
    expect(balloons).toHaveLength(2);
    // Each on its part's outermost edge (the ends, not the shared top edges' middle).
    expect(balloons.map((b: Json) => b.attach.target.edge).sort()).toEqual(["i1/left", "i2/right"]);
    // The side view shows the same parts: nothing new to balloon.
    const again = (await tools.add_balloons.run({ view: "side" })) as Json;
    expect(again.added).toEqual([]);
  });

  it("numbers in order without a BOM, and says so", async () => {
    const { tools } = fake();
    const r = (await tools.add_balloons.run({ view: "front" })) as Json;
    expect(r.added.map((a: Json) => a.item).sort()).toEqual(["1", "2"]);
    expect(r.note).toContain("create_bom");
  });

  it("crops a view and removes the crop; explodes only an assembly view", async () => {
    const { tools, sheet } = fake();
    expect(((await tools.edit_drawing_view.run({ view: "front", crop: [[-10, -5], [10, 5]] })) as Json).ok).toBe(true);
    expect(sheet().views[0].crop).toEqual([[-10, -5], [10, -5], [10, 5], [-10, 5]]);
    expect(((await tools.edit_drawing_view.run({ view: "front", crop: [[0, 0], [1, 0]] })) as Json).ok).toBe(false);
    expect(((await tools.edit_drawing_view.run({ view: "front", crop: [] })) as Json).ok).toBe(true);
    expect(sheet().views[0].crop).toBeUndefined();
    expect(((await tools.edit_drawing_view.run({ view: "front", exploded: "all" })) as Json).ok).toBe(true);
    expect(sheet().views[0].exploded).toBe("all");
    expect(((await tools.edit_drawing_view.run({ view: "front", exploded: "none" })) as Json).ok).toBe(true);
    expect(sheet().views[0].exploded).toBeUndefined();
  });

  it("a rectangular detail keeps its width and height", async () => {
    const { tools, sheet } = fake();
    expect(((await tools.add_detail_view.run({ parent: "front", center: [0, 0], scale: 2, shape: "rectangle" })) as Json).ok).toBe(false);
    const r = (await tools.add_detail_view.run({ parent: "front", center: [5, 0], scale: 2, shape: "rectangle", width: 12, height: 6 })) as Json;
    expect(r.ok).toBe(true);
    expect(sheet().views.at(-1).kind).toMatchObject({ type: "detail", rect: [12, 6], radius: 6, center: [5, 0] });
  });

  it("a broken-out section: saved with its material area, refused when it cuts nothing", async () => {
    const { tools, sheet } = fake();
    const ask = (await tools.add_broken_out_section.run({ view: "front" })) as Json;
    expect(ask.view_extent).toEqual({ x: [-30, 30], y: [-5, 5] });
    const miss = (await tools.add_broken_out_section.run({ view: "front", region: [[100, 100], [120, 120]] })) as Json;
    expect(miss.ok).toBe(false);
    expect(sheet().views[0].broken_out).toBeUndefined();
    const r = (await tools.add_broken_out_section.run({ view: "front", region: [[-20, -10], [-10, 10]], depth_to: { view: "side", ref: "edge:i2/bore" } })) as Json;
    expect(r.ok).toBe(true);
    expect(r.section_areas).toEqual([{ body: "i1", area_mm2: 50, outer_loops: 1, holes: 0, closed: true }]);
    expect(sheet().views[0].broken_out).toEqual([{ region: [[-20, -10], [-10, -10], [-10, 10], [-20, 10]], depth: 0, to: { view: "side", target: { edge: "i2/bore" } } }]);
    // A depth feature the other view does not show is refused, with what it does show.
    const bad = (await tools.add_broken_out_section.run({ view: "front", region: [[-20, -10], [-10, 10]], depth_to: { view: "side", ref: "edge:nope" } })) as Json;
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain("edge:i1/end");
  });
});
