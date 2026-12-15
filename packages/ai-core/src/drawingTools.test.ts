/**
 * Release-drawing tools against a fake kernel whose drawing-views stands in for
 * the server: a front view of a plate with faces ex.start / ex.end, two edges
 * and a ⌀6 hole, a section cut on x = 30 with 100 mm² of material, and the
 * server's refusal when a plane is not seen edge-on.
 */
import { describe, expect, it } from "vitest";
import type { Op } from "./types";
import { drawingTools, preferredScale, reviewSheet, sheetSize, targetOf, type DrawingData, type DrawingSheet } from "./drawingTools";

type Json = Record<string, any>;

function fake(opts: { holes?: boolean; pmi?: Record<string, Json> } = {}) {
  const sheet: Json = {
    id: "s1", name: "Sheet 1", order: "a", size: "a3",
    views: [{ id: "front", position: [150, 100], scale: 2, kind: { type: "base", source: { document: "d1", tab: "ps" }, orientation: "front" } }],
    annotations: [] as Json[],
  };
  const tab: Json = { id: "drw", name: "Drawing 1", order: "b", kind: { type: "drawing", collections: { settings: { main: { standard: "iso" } }, sheets: { s1: sheet } } } };
  const doc: Json = { id: "d1", name: "Plate", tabs: { drw: tab, ps: { id: "ps", name: "Component 1", order: "a", kind: { type: "part_studio", features: {}, variables: {}, collections: { pmi: opts.pmi ?? {} } } } } };
  const posted: Json[] = [];
  let n = 0;
  const drawingTab = () => {
    const c = tab.kind.collections;
    return { tab: tab as never, drawing: { ...c.settings.main, sheets: Object.values(c.sheets) } as DrawingData };
  };
  const tools = Object.fromEntries(
    drawingTools({
      doc: () => doc as never,
      drawingTab,
      newId: (p) => `${p}${++n}`,
      async commit(op: Op, label: string, extra = {}) {
        posted.push({ op, label });
        const ops = (op as Json).op === "batch" ? (op as Json).ops : [op];
        for (const o of ops) tab.kind.collections.sheets[o.id] = o.value;
        return { ok: true, summary: label, ...extra };
      },
      titleProps: async () => ({ name: "Plate", material: "6061-T6" }),
      async drawingViews(drawing: any, sheetId) {
        const s = drawing.sheets.find((x: Json) => x.id === sheetId);
        const views: Json = {
          front: {
            visible: [[[-20, -5], [20, -5], [20, 5], [-20, 5], [-20, -5]]],
            edges: [["ex.start.l1", [[-20, 5], [20, 5]]], ["ex.end.l1", [[-20, -5], [20, -5]]], ["ex.left", [[-20, -5], [-20, 5]]], ["ex.right", [[20, -5], [20, 5]]]],
            circles: [["hole.c1", [0, 0], 3]],
            faces: [
              { id: "ex.start", edges: ["ex.start.l1"], point: [0, 5] },
              { id: "ex.end", edges: ["ex.end.l1"], point: [0, -5] },
              { id: "datum:A", edges: ["ex.start.l1"], point: [0, 5] },
              { id: "bore", edges: ["hole.c1"], point: [0, 0] },
            ],
            bbox: [[-20, -5], [20, 5]],
          },
        };
        const areas: Json = {};
        for (const v of s.views) {
          if (v.kind.type === "detail") {
            views[v.id] = { bbox: [[-4, -4], [4, 4]], edges: [["det.e1", [[-4, -4], [4, -4]]]] };
            continue;
          }
          if (v.kind.type !== "section") continue;
          const nrm = v.kind.plane?.normal;
          if (nrm && Math.abs(nrm[1]) > 0.5) throw new Error(`view ${v.id}: the cutting plane is not seen edge-on in the parent view`);
          views[v.id] = { hatch: [[[[0, 0], [10, 0], [10, 10], [0, 10]]]], cut_line: [[10, -9], [10, 9]], bbox: [[0, 0], [10, 10]] };
          areas[v.id] = [{ body: "", area: 100, outer: 1, holes: 0, closed: true }];
        }
        return { views, section_areas: areas, ...(opts.holes ? { holes: { front: [{ feature: "hole1", callout: "⌀6 THRU", count: 1, edge: "hole.c1", center: [0, 0] as [number, number] }] } } : {}) };
      },
    }).map((t) => [t.name, t]),
  );
  return { tools, posted, sheet: () => tab.kind.collections.sheets.s1 as Json };
}

describe("release-drawing tools", () => {
  it("refs map to model targets, datums to datum faces", () => {
    expect(targetOf("face:ex.end")).toEqual({ target: { face: "ex.end" } });
    expect(targetOf("datum:A")).toEqual({ target: { face: "datum:A" } });
    expect(targetOf("edge:e1")).toEqual({ target: { edge: "e1" } });
    expect("error" in targetOf("[10, 20]")).toBe(true);
  });

  it("a section on a model plane: saved once, with its material area", async () => {
    const { tools, posted, sheet } = fake();
    const r = (await tools.add_section_view.run({ parent: "front", point: [30, 0, 0], normal: [1, 0, 0], hatch: { pattern: "steel" } })) as Json;
    expect(r.ok).toBe(true);
    expect(r.section_areas).toEqual([{ body: null, area_mm2: 100, outer_loops: 1, holes: 0, closed: true }]);
    expect(r.cutting_line).toEqual([[10, -9], [10, 9]]);
    expect(posted).toHaveLength(1);
    expect(posted[0].op).toMatchObject({ op: "set_entry", tab: "drw", collection: "sheets", id: "s1" });
    expect(sheet().views[1].kind).toMatchObject({ type: "section", parent: "front", label: "A", plane: { point: [30, 0, 0], normal: [1, 0, 0] }, hatches: { "*": { pattern: "steel" } } });
  });

  it("a plane the parent does not see edge-on is refused and nothing is saved", async () => {
    const { tools, posted } = fake();
    const r = (await tools.add_section_view.run({ parent: "front", point: [0, 0, 0], normal: [0, 1, 0] })) as Json;
    expect(r.ok).toBe(false);
    expect(r.error).toContain("edge-on");
    expect(posted).toHaveLength(0);
  });

  it("GD&T and datums attach to model faces, not to the page", async () => {
    const { tools, sheet } = fake();
    expect(((await tools.add_datum_symbol.run({ view: "front", ref: "datum:A" })) as Json).ok).toBe(true);
    const g = (await tools.add_gdt.run({
      view: "front", ref: "face:ex.end",
      frames: [{ symbol: "position", tolerance: 0.1, diameter_zone: true, material_modifier: "mmc", datums: [{ letter: "a" }, { letter: "B" }] }],
    })) as Json;
    expect(g.ok).toBe(true);
    expect(g.warnings?.[0]).toContain("datum B");
    const anns = sheet().annotations;
    expect(anns[0]).toMatchObject({ type: "datum", letter: "A", attach: { view: "front", target: { face: "datum:A" } } });
    expect(anns[1]).toMatchObject({ type: "gdt", attach: { view: "front", target: { face: "ex.end" }, offset: [15, 12] } });
    const bad = (await tools.add_gdt.run({ view: "front", ref: "face:ex.side", frames: [{ symbol: "flatness", tolerance: 0.05 }] })) as Json;
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain("face:ex.start");
  });

  it("breaks report the view extent; the reference check finds dangling callouts", async () => {
    const { tools, sheet } = fake();
    const ask = (await tools.add_view_break.run({ view: "front" })) as Json;
    expect(ask.ok).toBe(false);
    expect(ask.view_extent).toEqual({ x: [-20, 20], y: [-5, 5] });
    expect(((await tools.add_view_break.run({ view: "front", from: -10, to: 10, style: "curve" })) as Json).ok).toBe(true);
    expect(sheet().views[0].breaks).toEqual([{ axis: "horizontal", from: -10, to: 10, gap: 6, style: "curve" }]);
    await tools.add_leader_note.run({ view: "front", ref: "face:ex.start", text: "BEARING SEAT" });
    sheet().annotations.push({ type: "gdt", id: "old", frames: [], position: [0, 0], attach: { view: "front", target: { face: "gone" } } });
    const c = (await tools.check_drawing_references.run({})) as Json;
    expect(c.dangling).toEqual([{ id: "old", type: "gdt", view: "front", ref: { face: "gone" } }]);
  });

  it("dimensions of every kind, placed outside the view on the measured side", async () => {
    const { tools, sheet } = fake();
    const h = (await tools.add_dimension.run({ view: "front", kind: "horizontal", refs: ["edge:ex.left", "edge:ex.right"], tolerance: { type: "symmetric", value: 0.1 } })) as Json;
    expect(h.ok).toBe(true);
    const d0 = sheet().annotations[0];
    expect(d0).toMatchObject({ type: "dimension", kind: { type: "linear", orientation: "horizontal" }, refs: [{ view: "front", target: { edge: "ex.left" } }, { view: "front", target: { edge: "ex.right" } }], tolerance: { type: "symmetric", value: 0.1 } });
    // Above the view's top (y 5 → sheet 110) by the 10 mm offset.
    expect(d0.text_position).toEqual([150, 120]);
    const dia = (await tools.add_dimension.run({ view: "front", kind: "diameter", refs: ["edge:hole.c1"], tolerance: { type: "fit", fit: "H7" } })) as Json;
    expect(dia.ok).toBe(true);
    expect(sheet().annotations[1]).toMatchObject({ kind: { type: "diameter" }, tolerance: { type: "fit", fit: "H7" } });
    // A straight edge is not a circle: refused, with the circles that are there.
    const notRound = (await tools.add_dimension.run({ view: "front", kind: "radius", refs: ["edge:ex.left"] })) as Json;
    expect(notRound.ok).toBe(false);
    expect(notRound.error).toContain("edge:hole.c1");
    const missing = (await tools.add_dimension.run({ view: "front", kind: "vertical", refs: ["edge:nope", "edge:ex.left"] })) as Json;
    expect(missing.ok).toBe(false);
    expect(sheet().annotations).toHaveLength(2);
  });

  it("baseline runs stack from the first ref; chains go neighbour to neighbour; ordinates from an origin", async () => {
    const { tools, sheet } = fake();
    const b = (await tools.add_dimension.run({ view: "front", kind: "horizontal", refs: ["edge:ex.left", "edge:hole.c1", "edge:ex.right"], mode: "baseline" })) as Json;
    expect(b.dimensions).toHaveLength(2);
    const [a1, a2] = sheet().annotations;
    expect(a1.refs[0].target).toEqual({ edge: "ex.left" });
    expect(a2.refs[0].target).toEqual({ edge: "ex.left" });
    expect(a2.text_position[1]).toBeGreaterThan(a1.text_position[1]);
    await tools.add_dimension.run({ view: "front", kind: "horizontal", refs: ["edge:ex.left", "edge:hole.c1", "edge:ex.right"], mode: "chain" });
    expect(sheet().annotations[3].refs.map((r: Json) => r.target.edge)).toEqual(["hole.c1", "ex.right"]);
    await tools.add_dimension.run({ view: "front", kind: "ordinate_x", refs: ["edge:ex.left", "edge:hole.c1", "edge:ex.right"] });
    expect(sheet().annotations[4]).toMatchObject({ kind: { type: "ordinate", origin: { view: "front", target: { edge: "ex.left" } }, vertical: false } });
  });

  it("a hole table tags each hole and lists it from the origin corner; the checker counts it", async () => {
    const { tools, sheet } = fake({ holes: true });
    const r = (await tools.add_hole_table.run({ view: "front" })) as Json;
    expect(r.ok).toBe(true);
    expect(r.rows).toEqual([["A1", "20.00", "5.00", "⌀6 THRU"]]);
    const anns = sheet().annotations;
    expect(anns.find((a: Json) => a.id === "ht_front")).toMatchObject({ type: "bom_table", columns: [{ header: "TAG" }, { header: "X LOC" }, { header: "Y LOC" }, { header: "SIZE" }] });
    // The tag sits beside the hole and attaches to the parent view so moving/scaling the view moves the tag.
    expect(anns.find((a: Json) => a.id === "ht_front_A1")).toMatchObject({
      type: "note",
      text: "A1",
      position: [152, 104.5],
      attach: { view: "front", target: { point: [0, 0] }, offset: [2, 4.5] },
    });
    // Again replaces it rather than adding a second.
    await tools.add_hole_table.run({ view: "front", origin: "center" });
    expect(sheet().annotations.filter((a: Json) => a.id === "ht_front")).toHaveLength(1);
    expect(sheet().annotations.find((a: Json) => a.id === "ht_front").rows[0].slice(1, 3)).toEqual(["0.00", "0.00"]);
    const review = (await tools.review_drawing.run({})) as Json;
    expect(review.findings.map((f: Json) => f.code)).not.toContain("hole_unspecified");
    expect(review.findings.map((f: Json) => f.code)).not.toContain("view_undimensioned");
  });

  it("3D annotations (PMI) land on the view that shows their faces, attached to the model", async () => {
    const pmi = {
      thk: { type: "dimension", dim: "linear", refs: ["face:ex.start"], refs2: ["face:ex.end"], tolerance: { type: "symmetric", value: 0.05 } },
      bore: { type: "dimension", dim: "diameter", refs: ["face:bore"], tolerance: { type: "fit", fit: "H7" } },
      flat: { type: "gdt", refs: ["face:ex.start"], frames: [{ symbol: "flatness", tolerance: 0.02 }] },
      a: { type: "datum", refs: ["face:ex.end"], letter: "A" },
      side: { type: "dimension", dim: "linear", refs: ["face:ex.side"], refs2: ["face:ex.other"] },
    };
    const { tools, sheet } = fake({ pmi });
    const r = (await tools.pmi_to_drawing.run({})) as Json;
    expect(r.ok).toBe(true);
    expect(r.placed.map((p: Json) => p.item).sort()).toEqual(["a", "bore", "flat", "thk"]);
    expect(r.unplaced).toEqual([{ item: "side", type: "dimension", reason: expect.stringMatching(/edge-on/) }]);
    const by = Object.fromEntries(sheet().annotations.map((a: Json) => [a.id, a]));
    // Two horizontal lines a thickness apart: a vertical dimension across them, with its tolerance.
    expect(by.pmi_thk).toMatchObject({ type: "dimension", kind: { type: "linear", orientation: "vertical" }, refs: [{ target: { edge: "ex.start.l1" } }, { target: { edge: "ex.end.l1" } }], tolerance: { type: "symmetric", value: 0.05 } });
    expect(by.pmi_bore).toMatchObject({ kind: { type: "diameter" }, refs: [{ target: { edge: "hole.c1" } }], tolerance: { fit: "H7" } });
    expect(by.pmi_flat).toMatchObject({ type: "gdt", attach: { view: "front", target: { face: "ex.start" } } });
    expect(by.pmi_a).toMatchObject({ type: "datum", letter: "A", attach: { target: { face: "ex.end" } } });
    // Again: replaced, not doubled.
    await tools.pmi_to_drawing.run({});
    expect(sheet().annotations.filter((a: Json) => String(a.id).startsWith("pmi_"))).toHaveLength(4);
  });

  it("view edges list names, circles with their diameter", async () => {
    const { tools } = fake();
    const r = (await tools.get_view_edges.run({ view: "front" })) as Json;
    expect(r.circles).toEqual([{ ref: "edge:hole.c1", center: [0, 0], diameter: 6 }]);
    expect(r.faces.map((f: Json) => f.ref)).toContain("datum:A");
  });

  it("the title block keeps what it is not told and records a revision", async () => {
    const { tools, sheet } = fake();
    await tools.set_title_block.run({ fields: { part_number: "PL-001", drawn_by: "AD" } });
    await tools.set_title_block.run({ fields: { material: "AISI 304", vendor: "Acme" }, revision: { rev: "A", description: "Initial release" } });
    expect(sheet().title_block).toMatchObject({ part_number: "PL-001", drawn_by: "AD", material: "AISI 304", revision: "A", custom: { vendor: "Acme" } });
    expect(sheet().revision_table).toEqual([{ rev: "A", description: "Initial release", date: "", author: "" }]);
  });

  it("review: an empty sheet fails on the obvious; each finding says how to fix it", async () => {
    const { tools } = fake({ holes: true });
    const r = (await tools.review_drawing.run({})) as Json;
    expect(r.ok).toBe(true);
    expect(r.ready).toBe(false);
    const codes = r.findings.map((f: Json) => f.code);
    expect(codes).toEqual(expect.arrayContaining(["view_undimensioned", "hole_unspecified", "title_block_incomplete", "no_general_tolerance", "no_revision"]));
    const undim = r.findings.find((f: Json) => f.code === "view_undimensioned");
    expect(undim.fix).toEqual({ tool: "auto_dimension", args: { tab: "Drawing 1", sheet: "s1", view: "front" } });
    // The part's own material fills the title block: only the missing fields are asked for.
    const tb = r.findings.find((f: Json) => f.code === "title_block_incomplete");
    expect(Object.keys(tb.fix.args.fields).sort()).toEqual(["date", "drawn_by", "part_number"]);
  });

  it("review: fixing the findings makes the sheet ready", async () => {
    const { tools } = fake({ holes: true });
    await tools.add_dimension.run({ view: "front", kind: "horizontal", refs: ["edge:ex.left", "edge:ex.right"] });
    await tools.add_dimension.run({ view: "front", kind: "diameter", refs: ["edge:hole.c1"] });
    await tools.set_title_block.run({ fields: { part_number: "PL-001", drawn_by: "AD", date: "2026-11-24", general_tolerances: "ISO 2768-mK" }, revision: { rev: "A" } });
    const r = (await tools.review_drawing.run({})) as Json;
    expect(r.findings).toEqual([]);
    expect(r.ready).toBe(true);
    expect(r.score).toBe(100);
  });
});

describe("review_drawing rules", () => {
  const base = (over: Partial<DrawingSheet> = {}): DrawingSheet => ({
    id: "s1", name: "Sheet 1", size: "a4",
    views: [
      { id: "v1", position: [100, 100], scale: 1, kind: { type: "base" } },
      { id: "v2", position: [110, 105], scale: 0.4, kind: { type: "projected", parent: "v1", direction: "right" } },
    ],
    annotations: [],
    title_block: { part_number: "P1", material: "Steel", drawn_by: "A", date: "d", general_tolerances: "ISO 2768-m", revision: "A" },
    ...over,
  });
  const geo = { views: { v1: { bbox: [[-30, -20], [30, 20]] }, v2: { bbox: [[-30, -20], [30, 20]] } } };

  it("finds overlapping views, odd scales, duplicates and missing datums", () => {
    const dim = (id: string) => ({ type: "dimension", id, kind: { type: "linear", orientation: "horizontal" }, refs: [{ view: "v1", target: { edge: "a" } }, { view: "v1", target: { edge: "b" } }] });
    const s = base({ annotations: [dim("d1"), dim("d2"), { type: "gdt", id: "g1", frames: [{ datums: [{ letter: "C" }] }] }] });
    const codes = reviewSheet(s, geo as never, { name: "Part" }).map((f) => f.code);
    expect(codes).toEqual(expect.arrayContaining(["views_overlap", "scale_nonstandard", "dimension_duplicate", "datum_missing"]));
  });

  it("finds views off an A4 sheet", () => {
    const s = base({ views: [{ id: "v1", position: [280, 100], scale: 1, kind: { type: "base" } }] });
    expect(reviewSheet(s, geo as never, {}).some((f) => f.code === "view_off_sheet")).toBe(true);
    expect(sheetSize({ ...s, landscape: false })).toEqual([210, 297]);
  });

  it("ISO 5455 preferred scales", () => {
    expect([1, 2, 5, 10, 0.5, 0.2, 0.1, 0.02, 20].every(preferredScale)).toBe(true);
    expect([0.4, 3, 0.75, 1.5].some(preferredScale)).toBe(false);
  });

  it("detects revision_table, bom_table and annotation overlaps and allows assembly views with balloons/BOM as info", async () => {
    const { layoutProblems } = await import("./drawingTools");
    const s = {
      id: "s1",
      size: "a3",
      revision_table: [{ rev: "A", description: "Init" }],
      views: [{ id: "front", position: [120, 150] as [number, number], scale: 1, kind: { type: "base" as const, source: { tab: "asm1" } } }],
      annotations: [
        // Table overlapping the top-right revision_table!
        { type: "bom_table", id: "cut_list", position: [410, 287] as [number, number], anchor: "top_right", columns: [{ key: "item", header: "ITEM", width: 60 }], rows: [["1"]] },
        { type: "bom_table", id: "bom", position: [410, 287] as [number, number], anchor: "top_right", columns: [{ key: "item", header: "ITEM", width: 60 }], rows: [["1"]] },
        { type: "balloon", id: "b1", item: "1", position: [150, 180], attach: { view: "front", target: { edge: "i1/e1" } } },
        { type: "note", id: "n1", text: "NOTE A", position: [60, 200] },
        { type: "note", id: "n2", text: "NOTE B", position: [62, 200] },
      ],
    };
    const geo = { views: { front: { visible: [[[-20, -10], [20, 10]]], outlines: [], hidden: [], edges: [["i1/e1", [[-20, -10], [20, -10]]]], circles: [], vertices: [] } } };
    const dl = {
      items: [
        { type: "text", text: "NOTE A", pos: [60, 200] as [number, number], height: 3.5 },
        { type: "text", text: "NOTE B", pos: [62, 200] as [number, number], height: 3.5 },
      ],
      groups: [{ id: "n1", start: 0, end: 1 }, { id: "n2", start: 1, end: 2 }],
    };
    const probs = layoutProblems(s as never, geo as never, "iso", dl);
    expect(probs.map((p) => p.code)).toEqual(expect.arrayContaining(["table_on_revision_table", "tables_overlap", "annotations_overlap"]));
    const findings = reviewSheet(s as never, geo as never, { part_number: "P1", material: "Steel", drawn_by: "GC", date: "2026-01-01", general_tolerances: "ISO 2768-m" }, "Drawing", { isAssemblyTab: () => true, dl });
    const undim = findings.find((f) => f.code === "view_undimensioned");
    expect(undim?.severity).toBe("info");
    expect(findings.map((f) => f.code)).toEqual(expect.arrayContaining(["table_on_revision_table", "tables_overlap", "annotations_overlap"]));

    // Out-of-bounds detail view is rejected cleanly instead of saving an empty view.
    const { tools } = fake();
    const oob = (await tools.add_detail_view.run({ parent: "front", center: [200, 200], radius: 5, scale: 2 })) as Json;
    expect(oob.ok).toBe(false);
    expect(String(oob.error)).toMatch(/outside parent view/);
  });

  it("supports multi-sheet, stepped sections, center marks, centerlines, bolt circles, standalone notes, and annotation deletion", async () => {
    const { tools, sheet } = fake();
    const s2 = (await tools.add_drawing_sheet.run({ name: "Sheet 2", size: "ansi_b", projection: "third_angle" })) as Json;
    expect(s2.ok).toBe(true);
    expect(s2.sheet).toMatchObject({ name: "Sheet 2", size: "ansi_b", projection: "third_angle" });

    const cm = (await tools.add_center_mark.run({ view: "front", circle: "edge:hole.c1" })) as Json;
    expect(cm.ok).toBe(true);
    const cl = (await tools.add_centerline.run({ view: "front", a: "edge:ex.left", b: "edge:ex.right" })) as Json;
    expect(cl.ok).toBe(true);
    const bc = (await tools.add_bolt_circle.run({ view: "front", circles: ["edge:hole.c1", "edge:hole.c1"], center: [0, 0] })) as Json;
    expect(bc.ok).toBe(true);
    const nt = (await tools.add_note.run({ text: "NOTE: Shell thickness 0.7 mm" })) as Json;
    expect(nt.ok).toBe(true);

    expect(sheet().annotations.map((a: Json) => a.type)).toEqual(["center_mark", "centerline", "bolt_circle", "note"]);
    const del = (await tools.delete_annotation.run({ annotation_id: nt.annotation.id })) as Json;
    expect(del.ok).toBe(true);
    expect(sheet().annotations).toHaveLength(3);

    const step = (await tools.add_section_view.run({ parent: "front", path: [[0, -10], [0, 0], [5, 0], [5, 10]], aligned: false })) as Json;
    expect(step.ok).toBe(true);
    const secView = sheet().views.find((v: Json) => v.id === step.view.id);
    expect(secView.kind).toMatchObject({ type: "section", path: [[0, -10], [0, 0], [5, 0], [5, 10]] });
  });
});

describe("Track 4 drawing fixes (G3, G4, G5, G6, G7, G11)", () => {
  it("G4: add_drawing_sheet repairs missing Sheet 1 order and keeps Sheet 1, Sheet 2, Sheet 3 in creation order", async () => {
    const sheets: Record<string, Json> = {
      s177000: { id: "s177000", name: "Sheet 1", size: "a3", views: [], annotations: [] }, // legacy sheet with no order
    };
    const tab: Json = { id: "drw", name: "Drawing 1", order: "b", kind: { type: "drawing", collections: { settings: { main: { standard: "iso" } }, sheets } } };
    const doc: Json = { id: "d1", name: "Doc", tabs: { drw: tab } };
    let n = 0;
    const sortedSheets = () => Object.values(sheets).sort((a, b) => ((a.order ?? a.id) < (b.order ?? b.id) ? -1 : 1));
    const tools = Object.fromEntries(
      drawingTools({
        doc: () => doc as never,
        drawingTab: () => ({ tab: tab as never, drawing: { standard: "iso", sheets: sortedSheets() } as unknown as DrawingData }),
        newId: (p) => `${p}${++n}`,
        drawingViews: async () => ({ views: {} }),
        async commit(op: Op, label: string, extra = {}) {
          const ops = (op as Json).op === "batch" ? (op as Json).ops : [op];
          for (const o of ops) sheets[o.id] = o.value;
          return { ok: true, summary: label, ...extra };
        },
      }).map((t) => [t.name, t]),
    );
    expect(((await tools.add_drawing_sheet.run({ name: "Sheet 2" })) as Json).ok).toBe(true);
    expect(((await tools.add_drawing_sheet.run({ name: "Sheet 3" })) as Json).ok).toBe(true);
    expect(sortedSheets().map((s) => s.name)).toEqual(["Sheet 1", "Sheet 2", "Sheet 3"]);
    expect(sheets.s177000.order).toBeTruthy();

    // Also repairs a drawing where Sheet 2 already got order "V" while Sheet 1 still had undefined order.
    delete sheets.s177000.order;
    const s2 = Object.values(sheets).find((s) => s.name === "Sheet 2")!;
    s2.order = "V";
    const s3 = Object.values(sheets).find((s) => s.name === "Sheet 3")!;
    delete sheets[s3.id];
    // Before repair, Sheet 2 ("V") sorted before Sheet 1 ("s177000")!
    expect(sortedSheets().map((s) => s.name)).toEqual(["Sheet 2", "Sheet 1"]);
    expect(((await tools.add_drawing_sheet.run({ name: "Sheet 3" })) as Json).ok).toBe(true);
    expect(sortedSheets().map((s) => s.name)).toEqual(["Sheet 1", "Sheet 2", "Sheet 3"]);
  });

  it("G4 + G5 + G3: create_drawing preserves Sheet 1 order across autoLayout and add_drawing_view handles shaded/show_hidden/label", async () => {
    const { createDocEngine } = await import("./docEngine");
    const doc: Json = {
      id: "d1", name: "Pump",
      tabs: { ps: { id: "ps", name: "Body", order: "V", kind: { type: "part_studio", variables: {}, features: {} } } },
    };
    let n = 0;
    const keys = ["V", "l", "t", "x", "z"];
    let ki = 0;
    const tools = Object.fromEntries(
      createDocEngine({
        doc: () => doc as never,
        newId: (p: string) => `${p}${++n}`,
        orderKeyBetween: (a: string | null, _b: string | null) => (a ? keys[Math.min(keys.length - 1, keys.indexOf(a) + 1)] ?? `${a}V` : keys[ki++ % keys.length]),
        async apply(op: Op) {
          const ops = (op as Json).op === "batch" ? (op as Json).ops : [op];
          for (const o of ops) {
            if (o.op === "create_tab") doc.tabs[o.tab.id] = o.tab;
            else if (o.op === "set_entry") {
              const c = (doc.tabs[o.tab].kind.collections ??= {});
              (c[o.collection] ??= {})[o.id] = o.value;
            }
          }
          return { ok: true };
        },
        drawingViews: async (drawing: any, sheetId: string | null) => {
          const views: Json = {};
          const sh = drawing.sheets.find((x: Json) => x.id === sheetId);
          for (const v of sh?.views ?? []) views[v.id] = { bbox: [[-20, -15], [20, 15]], edges: [["e1", [[-20, -15], [20, -15]]]] };
          return { views, bboxes: [[[-20, -20, -10], [20, 20, 10]]] };
        },
        drawing: {
          // Simulate gc-drawing::Sheet stripping `order` on round-trip!
          autoLayout(drawing: any, sheetId: string, source: any) {
            const s = drawing.sheets.find((x: Json) => x.id === sheetId);
            const { order: _dropped, ...rest } = s;
            return {
              drawing: {
                ...drawing,
                sheets: [{ ...rest, views: [{ id: "v_front", position: [100, 140], scale: 1, show_hidden: true, kind: { type: "base", source, orientation: "front" } }] }],
              },
            };
          },
          autoDimension(drawing: any) { return { drawing, added: [] }; },
          pdf() { return new Uint8Array(); },
        },
      } as never).tools().map((t) => [t.name, t]),
    );
    const created = (await tools.create_drawing.run({ part_studio: "ps", auto_dimension: false })) as Json;
    expect(created.ok).toBe(true);
    const drwTab = doc.tabs[created.tab.id];
    const s1 = Object.values(drwTab.kind.collections.sheets)[0] as Json;
    expect(s1.order).toBeTruthy();

    await tools.add_drawing_sheet.run({ tab: drwTab.id, name: "Sheet 2" });
    const list = (await tools.get_drawing.run({ tab: drwTab.id })) as Json;
    expect(list.sheets.map((s: Json) => s.name)).toEqual(["Sheet 1", "Sheet 2"]);

    // Isometric base view defaults to shaded: true, show_hidden: false, and accepts custom label.
    const iso = (await tools.add_drawing_view.run({ tab: drwTab.id, sheet: "Sheet 2", part_studio: "ps", orientation: "isometric", label: "ISOMETRIC VIEW" })) as Json;
    expect(iso.ok).toBe(true);
    expect(iso.view).toMatchObject({ shaded: true, show_hidden: false, label: "ISOMETRIC VIEW" });

    // Shaded ortho view defaults show_hidden: false, unless show_hidden: true is explicitly passed.
    const shOrtho = (await tools.add_drawing_view.run({ tab: drwTab.id, sheet: "Sheet 2", part_studio: "ps", orientation: "front", shaded: true, label: "FRONT VIEW" })) as Json;
    expect(shOrtho.view).toMatchObject({ shaded: true, show_hidden: false, label: "FRONT VIEW" });
    const shWithHidden = (await tools.add_drawing_view.run({ tab: drwTab.id, sheet: "Sheet 2", part_studio: "ps", orientation: "top", shaded: true, show_hidden: true })) as Json;
    expect(shWithHidden.view).toMatchObject({ shaded: true, show_hidden: true });
    const plainOrtho = (await tools.add_drawing_view.run({ tab: drwTab.id, sheet: "Sheet 2", part_studio: "ps", orientation: "right" })) as Json;
    expect(plainOrtho.view.show_hidden).toBe(true);
  });

  it("G3 + G5 + G7: edit_drawing_view supports label (set/clear), auto-disables show_hidden when shaded, and allows shading section/detail views", async () => {
    const { tools, sheet } = fake();
    sheet().views[0].show_hidden = true;
    const e1 = (await tools.edit_drawing_view.run({ view: "front", shaded: true, label: "FRONT VIEW" })) as Json;
    expect(e1.ok).toBe(true);
    expect(sheet().views[0]).toMatchObject({ shaded: true, show_hidden: false, label: "FRONT VIEW" });

    // Clearing label with empty string removes it; explicit show_hidden: true is preserved.
    const e2 = (await tools.edit_drawing_view.run({ view: "front", shaded: true, show_hidden: true, label: "" })) as Json;
    expect(e2.ok).toBe(true);
    expect(sheet().views[0].show_hidden).toBe(true);
    expect(sheet().views[0].label).toBeUndefined();

    // Section and detail views accept shaded: true on creation AND via edit_drawing_view.
    const sec = (await tools.add_section_view.run({ parent: "front", point: [30, 0, 0], normal: [1, 0, 0], shaded: true })) as Json;
    expect(sec.ok).toBe(true);
    expect(sheet().views.find((v: Json) => v.id === sec.view.id).shaded).toBe(true);
    const secEdit = (await tools.edit_drawing_view.run({ view: sec.view.id, shaded: false })) as Json;
    expect(secEdit.ok).toBe(true);
    expect(sheet().views.find((v: Json) => v.id === sec.view.id).shaded).toBe(false);
    const secShadeAgain = (await tools.edit_drawing_view.run({ view: sec.view.id, shaded: true })) as Json;
    expect(secShadeAgain.ok).toBe(true);
    expect(sheet().views.find((v: Json) => v.id === sec.view.id).shaded).toBe(true);

    const det = (await tools.add_detail_view.run({ parent: "front", center: [0, 0], radius: 4, scale: 3, shaded: true })) as Json;
    expect(det.ok).toBe(true);
    expect(sheet().views.find((v: Json) => v.id === det.view.id).shaded).toBe(true);
    const detEdit = (await tools.edit_drawing_view.run({ view: det.view.id, shaded: true, label: "BORE DETAIL" })) as Json;
    expect(detEdit.ok).toBe(true);
    expect(sheet().views.find((v: Json) => v.id === det.view.id)).toMatchObject({ shaded: true, label: "BORE DETAIL" });
  });

  it("G11: compound GD&T datums (A-B, B-C) are accepted and validate each constituent datum letter", async () => {
    const { tools, sheet } = fake();
    await tools.add_datum_symbol.run({ view: "front", ref: "face:ex.start", letter: "A" });
    await tools.add_datum_symbol.run({ view: "front", ref: "face:ex.end", letter: "B" });
    await tools.add_datum_symbol.run({ view: "front", ref: "face:bore", letter: "C" });

    // Compound datum B-C where both B and C exist: no missing-datum warning!
    const ok = (await tools.add_gdt.run({
      view: "front", ref: "face:bore",
      frames: [{ symbol: "circular_runout", tolerance: 0.02, datums: [{ letter: "b-c" }] }],
    })) as Json;
    expect(ok.ok).toBe(true);
    expect(ok.warnings).toBeUndefined();
    const gdtAnn = sheet().annotations.find((a: Json) => a.type === "gdt");
    expect(gdtAnn.frames[0].datums[0].letter).toBe("B-C");
    const reviewOk = (await tools.review_drawing.run({})) as Json;
    expect(reviewOk.findings.filter((f: Json) => f.code === "datum_missing")).toEqual([]);

    // Compound datum B-D where D does not exist: warns specifically about D (not B-D).
    const warn = (await tools.add_gdt.run({
      view: "front", ref: "face:ex.end",
      frames: [{ symbol: "position", tolerance: 0.05, datums: [{ letter: "A" }, { letter: "B-D" }] }],
    })) as Json;
    expect(warn.ok).toBe(true);
    expect(warn.warnings?.[0]).toContain("datum D");
    expect(warn.warnings?.[0]).not.toContain("B-D");
    const reviewWarn = (await tools.review_drawing.run({})) as Json;
    expect(reviewWarn.findings.filter((f: Json) => f.code === "datum_missing").map((f: Json) => f.fix.args.letter)).toEqual(["D"]);
  });

  it("G6: add_balloons places non-overlapping balloons clear of BOM/title block/other views with accurate non-occluded anchors", async () => {
    // Exploded 8-part assembly with a BOM table at top-right, title block at bottom-right, and a second view at left.
    const instances: Record<string, Json> = {};
    for (let i = 1; i <= 8; i++) {
      instances[`i${i}`] = { id: `i${i}`, name: `Part ${i}`, kind: "part", source: { tab: "ps", part: `p${i}` } };
    }
    const sheet: Json = {
      id: "s1", name: "Sheet 1", order: "V", size: "a3", landscape: true,
      views: [
        { id: "exploded", position: [210, 155], scale: 1, kind: { type: "base", source: { document: "d1", tab: "asm" }, orientation: "isometric" } },
        { id: "side", position: [60, 155], scale: 1, kind: { type: "base", source: { document: "d1", tab: "asm" }, orientation: "left" } },
      ],
      annotations: [
        // BOM table in top-right (300..410, 215..287)
        { type: "bom_table", id: "bom", position: [410, 287], anchor: "top_right", columns: [{ key: "item", header: "ITEM", width: 20 }, { key: "part", header: "PART", width: 90 }], rows: Array.from({ length: 11 }, (_, k) => [String(k + 1), `Part ${k + 1}`]) },
        // Pre-existing balloon placed right on the top rail near x = 210
        { type: "balloon", id: "b_existing", item: "9", position: [210, 200], attach: { view: "exploded", target: { edge: "other/e0" } } },
      ],
    };
    const tab: Json = { id: "drw", name: "Assembly Drawing", order: "c", kind: { type: "drawing", collections: { settings: { main: { standard: "iso" } }, sheets: { s1: sheet } } } };
    const doc: Json = {
      id: "d1", name: "Pump",
      tabs: {
        drw: tab,
        asm: { id: "asm", name: "Pump Assembly", order: "b", kind: { type: "assembly", collections: { instances } } },
        ps: { id: "ps", name: "Parts", order: "a", kind: { type: "part_studio", features: {}, variables: {} } },
      },
    };
    let n = 0;
    const tools = Object.fromEntries(
      drawingTools({
        doc: () => doc as never,
        drawingTab: () => ({ tab: tab as never, drawing: { standard: "iso", sheets: [sheet] } as unknown as DrawingData }),
        newId: (p) => `${p}${++n}`,
        bomItems: async () => Object.fromEntries(Array.from({ length: 8 }, (_, k) => [`ps:p${k + 1}`, String(k + 1)])),
        async commit(op: Op, label: string, extra = {}) {
          const ops = (op as Json).op === "batch" ? (op as Json).ops : [op];
          for (const o of ops) Object.assign(sheet, o.value);
          return { ok: true, summary: label, ...extra };
        },
        async drawingViews() {
          // i1 (Pump Body) has a hidden edge, an edge overlapping i2 (End Plate) at x=30, and an exposed visible outer edge at x=-50.
          // i2..i8 are lined up along a narrow horizontal exploded band (where the old radial placer piled them on top of each other!).
          const edges: [string, [number, number][]][] = [
            ["i1/hidden_far", [[-70, 0], [-70, 10]]], // hidden edge -> must NOT be chosen
            ["i1/overlap_i2", [[30, -5], [30, 5]]], // sits inside i2's bbox -> must NOT be chosen
            ["i1/outer_vis", [[-50, -15], [-50, 15]]], // visible, unoccluded -> MUST be chosen!
            ["i2/e_top", [[25, -10], [40, -10]]],
            ["i2/e_bot", [[25, 10], [40, 10]]],
            ["i3/e1", [[45, 0], [55, 0]]],
            ["i4/e1", [[60, 1], [70, 1]]],
            ["i5/e1", [[75, 0], [85, 0]]],
            ["i6/e1", [[90, -1], [100, -1]]],
            ["i7/e1", [[-35, 12], [-25, 12]]],
            ["i8/e1", [[-15, 12], [-5, 12]]],
          ];
          const visible = edges.filter(([id]) => id !== "i1/hidden_far").map(([, pts]) => pts);
          const hidden = [[[-70, 0], [-70, 10]]];
          return {
            views: {
              exploded: { edges, visible, hidden, bbox: [[-70, -25], [100, 25]] },
              side: { edges: [["i1/s1", [[-20, -20], [20, 20]]]], bbox: [[-20, -20], [20, 20]] },
            },
          };
        },
      }).map((t) => [t.name, t]),
    );

    const res = (await tools.add_balloons.run({ view: "exploded" })) as Json;
    expect(res.ok).toBe(true);
    expect(res.added).toHaveLength(8);
    const balloons = sheet.annotations.filter((a: Json) => a.type === "balloon");
    expect(balloons).toHaveLength(9); // 8 new + 1 existing

    // 1. Accurate per-part anchor: Pump Body (item "1") picked its visible, unoccluded edge (not hidden, not inside i2).
    const b1 = balloons.find((b: Json) => b.item === "1");
    expect(b1.attach.target.edge).toBe("i1/outer_vis");
    for (let i = 1; i <= 8; i++) {
      const bi = balloons.find((b: Json) => b.item === String(i));
      expect(String(bi.attach.target.edge).startsWith(`i${i}/`)).toBe(true);
    }

    // 2. Zero balloon overlaps: every pair of balloons (including pre-existing) is >= 12 mm apart!
    for (let i = 0; i < balloons.length; i++) {
      for (let j = i + 1; j < balloons.length; j++) {
        const d = Math.hypot(balloons[i].position[0] - balloons[j].position[0], balloons[i].position[1] - balloons[j].position[1]);
        expect(d, `balloons ${balloons[i].item} and ${balloons[j].item}`).toBeGreaterThanOrEqual(12);
      }
    }

    // 3. Every new balloon stays clear of BOM table ([300, 215]..[410, 287]), title block ([230, 10]..[410, 56]),
    //    other view ([40, 135]..[80, 175]), its own view ([140, 130]..[310, 180]), and inside sheet border ([14, 14]..[406, 283]).
    const distToBox = (p: [number, number], b: [[number, number], [number, number]]) => {
      const dx = p[0] < b[0][0] ? b[0][0] - p[0] : p[0] > b[1][0] ? p[0] - b[1][0] : 0;
      const dy = p[1] < b[0][1] ? b[0][1] - p[1] : p[1] > b[1][1] ? p[1] - b[1][1] : 0;
      return Math.hypot(dx, dy);
    };
    const bomBox: [[number, number], [number, number]] = [[300, 215], [410, 287]];
    const titleBox: [[number, number], [number, number]] = [[230, 10], [410, 56]];
    const sideBox: [[number, number], [number, number]] = [[40, 135], [80, 175]];
    const selfBox: [[number, number], [number, number]] = [[140, 130], [310, 180]];
    for (const b of balloons.filter((x: Json) => x.id !== "b_existing")) {
      const p = b.position as [number, number];
      expect(p[0], `balloon ${b.item} left border`).toBeGreaterThanOrEqual(19);
      expect(p[0], `balloon ${b.item} right border`).toBeLessThanOrEqual(401);
      expect(p[1], `balloon ${b.item} bottom border`).toBeGreaterThanOrEqual(16);
      expect(p[1], `balloon ${b.item} top border`).toBeLessThanOrEqual(281);
      expect(distToBox(p, bomBox), `balloon ${b.item} vs BOM`).toBeGreaterThanOrEqual(7);
      expect(distToBox(p, titleBox), `balloon ${b.item} vs title block`).toBeGreaterThanOrEqual(7);
      expect(distToBox(p, sideBox), `balloon ${b.item} vs side view`).toBeGreaterThanOrEqual(7);
      expect(distToBox(p, selfBox), `balloon ${b.item} vs own view`).toBeGreaterThanOrEqual(9);
    }
  });
});
