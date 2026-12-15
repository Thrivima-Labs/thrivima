import { describe, expect, it } from "vitest";
import { bakeSheetPropsForExport, duplicateSheet, restoreInOrder, textCorners, viewTitle, type Sheet, type View } from "./model";

describe("textCorners", () => {
  const span = (pts: [number, number][], k: 0 | 1) => [Math.min(...pts.map((p) => p[k])), Math.max(...pts.map((p) => p[k]))];

  it("is as wide as the kernel sets the text (Helvetica, font size = cap height / 0.718)", () => {
    // N 722 + O 778 + T 611 + E 667 thousandths of an em, at 3.5 / 0.718 mm per em.
    const [x0, x1] = span(textCorners({ pos: [10, 20], height: 3.5, text: "NOTE" }), 0);
    expect(x0).toBeCloseTo(10);
    expect(x1 - x0).toBeCloseTo((2.778 * 3.5) / 0.718, 6);
  });

  it("reaches from below the baseline to the cap height", () => {
    const [y0, y1] = span(textCorners({ pos: [0, 0], height: 3.5, text: "g" }), 1);
    expect(y0).toBeLessThan(0);
    expect(y1).toBeCloseTo(3.5);
  });

  it("places the box by its anchor", () => {
    const centred = span(textCorners({ pos: [0, 0], height: 3.5, anchor: "middle_center", text: "42" }), 0);
    expect(centred[0]).toBeCloseTo(-centred[1]);
    const right = span(textCorners({ pos: [0, 0], height: 3.5, anchor: "top_right", text: "42" }), 0);
    expect(right[1]).toBeCloseTo(0);
    const [, top] = span(textCorners({ pos: [0, 0], height: 3.5, anchor: "top_right", text: "42" }), 1);
    expect(top).toBeCloseTo(0);
  });

  it("turns with the text", () => {
    // Rotated 90° CCW, the text runs up the sheet.
    const pts = textCorners({ pos: [0, 0], height: 3.5, rotation: 90, text: "NOTE" });
    const [y0, y1] = span(pts, 1);
    expect(y0).toBeCloseTo(0);
    expect(y1).toBeCloseTo((2.778 * 3.5) / 0.718, 6);
  });
});

const items = (...ids: string[]) => ids.map((id) => ({ id, v: 0 }));
const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

describe("restoreInOrder", () => {
  it("puts deleted items back where they were", () => {
    const before = items("a", "b", "c");
    expect(ids(restoreInOrder(before, items("a", "c"), new Set(["b"])))).toEqual(["a", "b", "c"]);
  });

  it("keeps edits and additions made after the delete", () => {
    const before = items("a", "b", "c");
    const now = [{ id: "a", v: 7 }, { id: "c", v: 0 }, { id: "d", v: 0 }];
    const out = restoreInOrder(before, now, new Set(["b"]));
    expect(ids(out)).toEqual(["a", "b", "c", "d"]);
    expect(out[0].v).toBe(7);
  });

  it("leaves out what was deleted later by someone else", () => {
    const before = items("a", "b", "c");
    // "b" is the toast's; "c" went afterwards and stays gone.
    expect(ids(restoreInOrder(before, items("a"), new Set(["b"])))).toEqual(["a", "b"]);
  });

  it("does not duplicate an item that is already back", () => {
    const before = items("a", "b");
    expect(ids(restoreInOrder(before, items("a", "b"), new Set(["b"])))).toEqual(["a", "b"]);
  });
});

describe("viewTitle", () => {
  const src = { document: "d", tab: "t" };
  const sheet = (orientation: string, projection: Sheet["projection"], children: [string, string][]): Sheet => ({
    id: "s", name: "Sheet 1", size: "a3", projection, annotations: [],
    views: [
      { id: "v_front", position: [0, 0], kind: { type: "base", source: src, orientation } },
      ...children.map(([id, direction]): View => ({ id, position: [0, 0], kind: { type: "projected", parent: "v_front", direction } })),
    ],
  });
  const titles = (s: Sheet) => s.views.map((v) => viewTitle(v, s));

  it("names a plate's face-on base view Front and unfolds the glass box from it", () => {
    // Standard views of a plate sketched on Top look down Z for the Front view.
    const s = sheet("top", "third_angle", [["v_top", "up"], ["v_right", "right"], ["v_iso", "up_right"]]);
    expect(titles(s)).toEqual(["Front view", "Top view", "Right view", "Isometric view"]);
  });

  it("flips the side views in first angle, whatever the base orientation", () => {
    const s = sheet("right", "first_angle", [["v_top", "down"], ["v_left", "right"]]);
    expect(titles(s)).toEqual(["Front view", "Top view", "Left view"]);
  });

  it("keeps a lone base view's own orientation", () => {
    expect(titles(sheet("top", "third_angle", []))).toEqual(["Top view"]);
    expect(titles(sheet("top", "third_angle", [["v_iso", "up_right"]]))).toEqual(["Top view", "Isometric view"]);
  });
});

describe("duplicateSheet and bakeSheetPropsForExport (5.9)", () => {
  it("remaps all view ids and internal view/annotation references without mutating the source sheet", () => {
    const src = { document: "d", tab: "t" };
    const orig: Sheet = {
      id: "s1",
      name: "Sheet 1",
      size: "a3",
      projection: "third_angle",
      views: [
        {
          id: "v_front",
          position: [100, 100],
          kind: { type: "base", source: src, orientation: "front" },
          broken_out: [{ region: [[0, 0], [10, 0], [10, 10]], depth: 0, to: { view: "v_top", target: { edge: "e1" } } }],
        },
        { id: "v_top", position: [100, 200], kind: { type: "projected", parent: "v_front", direction: "up" } },
        { id: "v_sec", position: [200, 100], kind: { type: "section", parent: "v_front", line: [[0, -10], [0, 10]], label: "A" } },
      ],
      annotations: [
        { type: "dimension", id: "v_front_auto_0", refs: [{ view: "v_front", target: { edge: "e1" } }], text_position: [100, 80], kind: { type: "linear", orientation: "horizontal" } },
        { type: "dimension", id: "d_ord", refs: [{ view: "v_top", target: { vertex: "p1" } }], text_position: [120, 210], kind: { type: "ordinate", origin: { view: "v_top", target: { vertex: "p0" } }, vertical: false } },
        { type: "gdt", id: "g1", position: [0, 0], attach: { view: "v_front", target: { edge: "e1" }, offset: [10, 10] }, frames: [] },
        { type: "center_mark", id: "cm1", view: "v_sec", circle: "c1" },
        { type: "note", id: "ht_v_front_A1", text: "A1", position: [102, 104], attach: { view: "v_front", target: { point: [0, 0] }, offset: [2, 4] } },
      ],
    };

    let n = 0;
    const copy = duplicateSheet(orig, {
      id: "s2",
      name: "Sheet 1 copy",
      usedViewIds: new Set(orig.views.map((v) => v.id)),
      nextViewId: () => `v_copy_${++n}`,
    });

    expect(copy.id).toBe("s2");
    expect(copy.views.map((v) => v.id)).toEqual(["v_copy_1", "v_copy_2", "v_copy_3"]);
    // Original sheet untouched.
    expect(orig.views.map((v) => v.id)).toEqual(["v_front", "v_top", "v_sec"]);
    // Parents & broken-out references remapped.
    expect(copy.views[0].broken_out?.[0].to?.view).toBe("v_copy_2");
    expect((copy.views[1].kind as { parent: string }).parent).toBe("v_copy_1");
    expect((copy.views[2].kind as { parent: string }).parent).toBe("v_copy_1");
    // Annotations remapped (refs, ordinate origin, attach, view, and auto/hole-table prefixes).
    expect(copy.annotations[0].id).toBe("v_copy_1_auto_0");
    expect((copy.annotations[0].refs as { view: string }[])[0].view).toBe("v_copy_1");
    expect((copy.annotations[1].kind as { origin: { view: string } }).origin.view).toBe("v_copy_2");
    expect((copy.annotations[2].attach as { view: string }).view).toBe("v_copy_1");
    expect(copy.annotations[3].view).toBe("v_copy_3");
    expect(copy.annotations[4].id).toBe("ht_v_copy_1_A1");
    expect((copy.annotations[4].attach as { view: string }).view).toBe("v_copy_1");
  });

  it("bakes each sheet's own title-block and note properties without polluting custom fields", () => {
    const s: Sheet = {
      id: "s2",
      name: "Bracket",
      size: "a3",
      title_block: { drawn_by: "Ada", material: "", sheet: "", scale: "" },
      views: [],
      annotations: [{ type: "note", id: "n1", text: "MAT: {{material}} / PN: {{part_number}}", position: [10, 10] }],
    };
    const baked = bakeSheetPropsForExport(s, { name: "Mounting Bracket", material: "Steel 1018", part_number: "BRK-42", mass: "0.45 kg" });
    expect(baked.title_block?.title).toBe("Mounting Bracket");
    expect(baked.title_block?.material).toBe("Steel 1018");
    expect(baked.title_block?.part_number).toBe("BRK-42");
    expect(baked.title_block?.mass).toBe("0.45 kg");
    expect(baked.title_block?.drawn_by).toBe("Ada");
    // Empty sheet & scale stay empty so Rust fills page "2/2" and base view scale.
    expect(baked.title_block?.sheet).toBe("");
    expect(baked.title_block?.scale).toBe("");
    expect(baked.title_block?.custom).toBeUndefined();
    expect(baked.annotations[0].text).toBe("MAT: Steel 1018 / PN: BRK-42");
  });
});
