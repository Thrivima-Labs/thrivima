import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { balloonNumber, baseSourceOf, partOfTarget } from "./balloons";
import { dimensionAnnotation, linearOrientation } from "./dimension";
import { frameRect, titleBlockRect, viewProblems } from "./frame";
import type { Annotation, P2, Pick, Sheet, View, ViewGeometry } from "./model";
import { arcBox, arcDistance, describePick, effectiveViewGeom, highlightOf, itemsBox, itemsDistance, nearestView, pickInView, pickOnSheet, smallestHit, type HitBox } from "./picking";
import { AnnotationProps, formatDatums, parseDatums } from "./PropsPanel";
import { lengthInBox, sectionParent, snapSectionLine } from "./sectionLine";
import { combine, sheetProps } from "./titleProps";

const src = { document: "d", tab: "ps", part: null };
const base: View = { id: "v1", position: [100, 100], scale: 2, kind: { type: "base", source: src, orientation: "front" } };
const top: View = { id: "v2", position: [100, 200], scale: 2, kind: { type: "projected", parent: "v1", direction: "up" } };
const sheet = (extra: Partial<Sheet> = {}): Sheet => ({ id: "s", name: "Sheet 1", size: "a3", views: [base, top], annotations: [], ...extra });
// A 20 x 10 plate with a hole of radius 2 at its centre, in the view's own millimetres.
const geom: ViewGeometry = {
  edges: [["e-bottom", [[-10, -5], [10, -5]]], ["e-right", [[10, -5], [10, 5]]], ["arc", [[0, 0], [1, 1], [2, 1.5]]]],
  circles: [["hole", [0, 0], 2]],
  vertices: [["v0", [-10, -5]]],
};

describe("picking", () => {
  it("finds the smallest box under a point and the nearest view", () => {
    const boxes: HitBox[] = [{ id: "v1", box: [70, 80, 130, 120] }, { id: "n", box: [90, 95, 110, 105] }, { id: "v2", box: [70, 180, 130, 220] }];
    expect(smallestHit(boxes, [100, 100])?.id).toBe("n");
    expect(smallestHit(boxes, [100, 100], new Set(["v1", "v2"]))?.id).toBe("v1");
    expect(nearestView(sheet(), boxes, [100, 150])?.id).toBe("v1");
    expect(nearestView(sheet(), boxes, [100, 170])?.id).toBe("v2");
    expect(nearestView(sheet(), boxes, [400, 400], 10)).toBeNull();
  });

  it("picks vertices, circles and edges within 2 mm of paper, at the view's scale", () => {
    // Sheet = position + 2 × local.
    expect(pickInView(base, geom, [80.5, 90.5])?.target).toEqual({ vertex: "v0" });
    expect(pickInView(base, geom, [104.2, 100])).toMatchObject({ target: { edge: "hole" }, circle: true });
    const edge = pickInView(base, geom, [100, 90.8]);
    expect(edge?.target).toEqual({ edge: "e-bottom" });
    expect(edge?.ends).toEqual([[80, 90], [120, 90]]);
    expect(pickInView(base, geom, [100, 85])).toBeNull();
    expect(pickInView(base, geom, [80.5, 90.5], { kinds: ["edge"] })?.target).toEqual({ edge: "e-bottom" });
  });

  it("picks across overlapping views, nearest first", () => {
    // v2 sits over v1's bottom edge; the edge of v1 is still the one picked there.
    const boxes: HitBox[] = [{ id: "v1", box: [79, 89, 121, 111] }, { id: "v2", box: [70, 80, 130, 95] }];
    const s = sheet({ views: [base, { ...top, position: [100, 200] }] });
    expect(pickOnSheet(s, { v1: geom }, boxes, [100, 90.5])?.target).toEqual({ edge: "e-bottom" });
    expect(pickOnSheet(s, { v1: geom }, boxes, [100, 60])).toBeNull();
  });

  it("hits annotations where they are drawn, not in their whole box", () => {
    const dim = [
      { type: "line", a: [0, 0] as P2, b: [0, 20] as P2 },
      { type: "line", a: [40, 0] as P2, b: [40, 20] as P2 },
      { type: "text", pos: [20, 18] as P2, height: 3.5, anchor: "bottom_center", text: "40" },
    ];
    expect(itemsDistance(dim, [20, 5])).toBeCloseTo(20 - 0, 0);
    expect(itemsDistance(dim, [0.5, 10])).toBeCloseTo(0.5);
    expect(itemsDistance(dim, [20, 19.5])).toBe(0);
    expect(itemsDistance([{ type: "circle", center: [0, 0], radius: 5 }], [0, 4])).toBeCloseTo(1);
  });

  it("draws hovered entities in sheet millimetres and names them", () => {
    const hole = pickInView(base, geom, [104, 100]) as Pick;
    expect(highlightOf(base, geom, hole)).toEqual({ kind: "circle", center: [100, 100], r: 4 });
    expect(highlightOf(base, geom, { view: "v1", target: { edge: "e-right" }, at: [120, 100] })).toEqual({ kind: "edge", pts: [[120, 90], [120, 110]] });
    expect(describePick(sheet(), geom, hole)).toBe("Circle ⌀4 mm · Front view");
    expect(describePick(sheet(), geom, { view: "v1", target: { edge: "e-bottom" }, at: [0, 0] })).toBe("Edge 20 mm · Front view");
    expect(describePick(sheet({ projection: "third_angle" }), geom, { view: "v2", target: { vertex: "v0" }, at: [0, 0] })).toBe("Vertex · Top view");
  });
});

describe("dimension preview", () => {
  it("reads the orientation from the cursor", () => {
    const a: P2 = [0, 0], b: P2 = [10, 10];
    expect(linearOrientation(a, b, [5, 20])).toBe("horizontal");
    expect(linearOrientation(a, b, [20, 5])).toBe("vertical");
    expect(linearOrientation(a, b, [5, 5])).toBe("aligned");
    expect(linearOrientation(a, b, [-5, 15])).toBe("aligned");
    expect(linearOrientation(a, b, [16, 20])).toBe("horizontal");
    // A level or plumb span measures along its axis wherever the cursor is.
    expect(linearOrientation([0, 0], [10, 0], [20, 5])).toBe("horizontal");
    expect(linearOrientation([0, 0], [0, 10], [5, 20])).toBe("vertical");
  });

  it("builds a diameter for one circle and a linear dimension otherwise", () => {
    const circle: Pick = { view: "v1", target: { edge: "hole" }, at: [104, 100], circle: true };
    expect(dimensionAnnotation("d1", [circle], [130, 130])).toMatchObject({ kind: { type: "diameter" }, refs: [{ view: "v1", target: { edge: "hole" } }], text_position: [130, 130] });
    const e: Pick = { view: "v1", target: { edge: "slant" }, at: [5, 5], ends: [[0, 0], [10, 10]] };
    expect(dimensionAnnotation("d2", [e], [5, 20])?.kind).toEqual({ type: "linear", orientation: "horizontal" });
    const p1: Pick = { view: "v1", target: { vertex: "a" }, at: [0, 0] };
    const p2: Pick = { view: "v1", target: { vertex: "b" }, at: [10, 10] };
    expect(dimensionAnnotation("d3", [p1, p2], [20, 5])?.kind).toEqual({ type: "linear", orientation: "vertical" });
    expect(dimensionAnnotation("d4", [], [0, 0])).toBeNull();
  });
});

describe("section lines", () => {
  it("snap level or plumb, and through a centre they pass close to", () => {
    expect(snapSectionLine([0, 10], [50, 12]).line).toEqual([[0, 10], [50, 10]]);
    expect(snapSectionLine([10, 0], [12, 50]).line).toEqual([[10, 0], [10, 50]]);
    expect(snapSectionLine([0, 0], [50, 30]).snapped).toEqual([]);
    const through = snapSectionLine([0, 10], [50, 11], { anchors: [[25, 11.5], [90, 10.2]] });
    expect(through.line).toEqual([[0, 11.5], [50, 11.5]]);
    expect(through.snapped).toEqual(["level", "through a centre"]);
    expect(snapSectionLine([0, 10], [50, 12], { free: true }).line).toEqual([[0, 10], [50, 12]]);
  });

  it("belong to the view they cross most, else the nearest", () => {
    const boxes: HitBox[] = [{ id: "v1", box: [70, 80, 130, 120] }, { id: "v2", box: [70, 180, 130, 220] }, { id: "note", box: [0, 0, 300, 300] }];
    const views = new Set(["v1", "v2"]);
    expect(lengthInBox([50, 100], [150, 100], boxes[0].box)).toBeCloseTo(60);
    expect(lengthInBox([50, 150], [150, 150], boxes[0].box)).toBe(0);
    expect(sectionParent([50, 100], [150, 100], boxes, views)).toBe("v1");
    expect(sectionParent([50, 170], [150, 175], boxes, views)).toBe("v2");
  });
});

describe("frame", () => {
  it("matches the kernel's frame and title block", () => {
    expect(frameRect(sheet())).toEqual([20, 10, 410, 287]);
    expect(frameRect(sheet({ size: "ansi_b" }))).toEqual([10, 10, 421.8, 269.4]);
    expect(titleBlockRect(sheet(), "iso")).toEqual([230, 10, 410, 56]);
    expect(titleBlockRect(sheet({ title_block: { custom: { a: "1", b: "2", c: "3" } } }), "ansi")).toEqual([232, 10, 410, 86]);
  });

  it("warns about views that leave the frame or cover the title block", () => {
    const boxes: HitBox[] = [{ id: "v1", box: [5, 100, 60, 150] }, { id: "v2", box: [300, 20, 350, 60] }];
    expect(viewProblems(sheet(), "iso", boxes).map((p) => [p.id, p.kind, p.message])).toEqual([
      ["v1", "outside", "Front view leaves the frame"],
      ["v2", "title_block", "Bottom view covers the title block"],
    ]);
    expect(viewProblems(sheet(), "iso", [{ id: "v1", box: [19.8, 100, 60, 150] }])).toEqual([]);
  });
});

describe("balloons", () => {
  const s = sheet({ views: [base, top, { id: "v3", position: [0, 0], kind: { type: "section", parent: "v2", line: [[0, 0], [1, 1]], label: "A" } }] });
  it("find the part an edge belongs to", () => {
    expect(baseSourceOf(s, "v3")).toEqual(src);
    expect(partOfTarget({ ...src, part: "b1" }, { edge: "e" }, ["b1", "b2"])).toBe("b1");
    expect(partOfTarget(src, { edge: "b2/e7" }, ["b1", "b2"])).toBe("b2");
    expect(partOfTarget(src, { edge: "e7" }, ["b1"])).toBe("b1");
    expect(partOfTarget(src, { vertex: "v0" }, ["b1", "b2"])).toBeNull();
  });

  it("take the BOM's item number, else share one per part, else the next free one", () => {
    const bom = { lines: [{ key: "ps:b1", item: "1", kind: "part" }, { key: "ps:b2", item: "2", kind: "part" }] };
    const ann = (id: string, item: string, part: string): Annotation => ({ type: "balloon", id, item, position: [0, 0], attach: { view: "v1", target: { edge: `${part}/e` } } });
    const partOf = (a: Annotation) => `ps:${String((a.attach as { target: { edge: string } }).target.edge).split("/")[0]}`;
    expect(balloonNumber("ps:b2", bom, s, partOf)).toEqual({ item: "2", from: "bom" });
    expect(balloonNumber("ps:b9", bom, s, partOf)).toEqual({ item: "3", from: "next" });
    const withBalloons = { ...s, annotations: [ann("a", "7", "b9")] };
    expect(balloonNumber("ps:b9", bom, withBalloons, partOf)).toEqual({ item: "7", from: "sheet" });
    expect(balloonNumber("ps:b5", null, withBalloons, partOf)).toEqual({ item: "8", from: "next" });
    expect(balloonNumber(null, null, s, partOf)).toEqual({ item: "1", from: "next" });
  });
});

describe("title block properties", () => {
  it("combine several parts' values", () => {
    expect(combine(["Steel", "Steel", ""])).toBe("Steel");
    expect(combine(["A", "B"])).toBe("A, B");
    expect(combine(["A", "B", "C", "D"])).toBe("Various");
    expect(combine(["", " "])).toBe("");
  });

  it("fill MATERIAL and PART NUMBER for an All parts drawing", () => {
    const parts = [
      { id: "b1", name: "Base", bom: { part_number: "P-100", material: "Aluminium 6061" } },
      { id: "b2", name: "Lid", bom: { part_number: "P-101" }, material: "Aluminium 6061" },
    ];
    expect(sheetProps(src, parts, "Component 1", "Doc")).toEqual({ name: "Component 1", document: "Doc", material: "Aluminium 6061", part_number: "P-100, P-101" });
    expect(sheetProps({ ...src, part: "b2" }, parts, "Component 1", "Doc")).toMatchObject({ name: "Lid", part_number: "P-101", material: "Aluminium 6061" });
    expect(sheetProps(src, [parts[1]], "Component 1", "Doc")).toMatchObject({ name: "Lid", material: "Aluminium 6061" });
    expect(sheetProps(null, parts, "Component 1", "Doc")).toEqual({ document: "Doc" });
  });
});

describe("broken and cropped views (5.6)", () => {
  // 200 x 20 bar centred on origin, with holes at x = -80 and x = 0 (middle) and vertices at ends & middle.
  const barGeom: ViewGeometry = {
    visible: [[[-100, -10], [100, -10], [100, 10], [-100, 10], [-100, -10]]],
    edges: [
      ["top", [[-100, 10], [100, 10]]],
      ["left", [[-100, -10], [-100, 10]]],
      ["mid", [[0, -10], [0, 10]]],
    ],
    circles: [
      ["hole_left", [-80, 0], 3],
      ["hole_mid", [0, 0], 3],
    ],
    vertices: [
      ["v_left", [-100, 10]],
      ["v_mid", [0, 10]],
      ["v_right", [100, 10]],
    ],
    bbox: [[-100, -10], [100, 10]],
  };

  it("picks and highlights broken views at rendered shifted coordinates and skips the break gap", () => {
    // Horizontal break from -50..50 with 6 mm gap at scale 1: ends shift inward by 47 mm to -53..53, gap is -3..3.
    const broken: View = {
      id: "v_bar",
      position: [200, 150],
      scale: 1,
      breaks: [{ axis: "horizontal", from: -50, to: 50, gap: 6, style: "zigzag" }],
      kind: { type: "base", source: src, orientation: "front" },
    };
    const eg = effectiveViewGeom(broken, barGeom)!;
    // Idempotent when called on already-effective geometry.
    expect(effectiveViewGeom(broken, eg)).toBe(eg);
    // Bounding box narrows from [-100, 100] to [-53, 53].
    expect(eg.bbox?.[0][0]).toBeCloseTo(-53, 6);
    expect(eg.bbox?.[1][0]).toBeCloseTo(53, 6);
    // Middle hole & vertex inside the removed band are dropped; left hole shifts by +47 to -33.
    expect(eg.circles?.map((c) => c[0])).toEqual(["hole_left"]);
    expect(eg.circles?.[0][1][0]).toBeCloseTo(-33, 6);
    expect(eg.vertices?.map((v) => v[0])).toEqual(["v_left", "v_right"]);
    // Picking at the old unbroken left edge (200 - 100 = 100) misses; picking at shifted left edge (200 - 53 = 147) hits!
    expect(pickInView(broken, barGeom, [100, 150])).toBeNull();
    expect(pickInView(broken, barGeom, [147, 150])?.target).toEqual({ edge: "left" });
    // Picking in the empty gap (x = 200, y = 160) misses the top edge (gap runs 197..203).
    expect(pickInView(broken, barGeom, [200, 160])).toBeNull();
    // Picking on the kept right half of the top edge (x = 230, y = 160) hits and highlights both kept pieces separately.
    const topPick = pickInView(broken, barGeom, [230, 160]);
    expect(topPick?.target).toEqual({ edge: "top" });
    expect(topPick?.ends).toBeDefined();
    const hl = highlightOf(broken, barGeom, topPick!);
    expect(hl?.kind).toBe("edge");
    if (hl?.kind === "edge") {
      expect(hl.pieces?.length).toBe(2);
      expect(hl.pieces?.[0][0][0]).toBeCloseTo(147, 6);
      expect(hl.pieces?.[0][1][0]).toBeCloseTo(197, 6);
      expect(hl.pieces?.[1][0][0]).toBeCloseTo(203, 6);
      expect(hl.pieces?.[1][1][0]).toBeCloseTo(253, 6);
    }
  });

  it("scales break gaps from sheet mm into model mm", () => {
    // At scale 0.5, a 6 mm sheet gap is 12 model mm; removing 100 - 12 = 88 shifts ends by 44 mm.
    const halfBroken: View = {
      id: "v_half",
      position: [200, 150],
      scale: 0.5,
      breaks: [{ axis: "horizontal", from: -50, to: 50, gap: 6 }],
      kind: { type: "base", source: src, orientation: "front" },
    };
    const eg = effectiveViewGeom(halfBroken, barGeom)!;
    expect(eg.bbox?.[0][0]).toBeCloseTo(-56, 6);
    expect(eg.bbox?.[1][0]).toBeCloseTo(56, 6);
  });

  it("drops cropped-out geometry and clips surviving edges and highlights to the crop polygon", () => {
    const cropped: View = {
      id: "v_crop",
      position: [200, 150],
      scale: 1,
      crop: [[-20, -15], [20, -15], [20, 15], [-20, 15]],
      kind: { type: "base", source: src, orientation: "front" },
    };
    // Outside crop: left edge (-100), left hole (-80), and left/right vertices are not pickable.
    expect(pickInView(cropped, barGeom, [100, 150])).toBeNull();
    expect(pickInView(cropped, barGeom, [123, 150])).toBeNull();
    // Inside crop: top edge is clipped to [-20, 20], so x = 150 (-50 local) misses and x = 205 (+5 local) hits.
    expect(pickInView(cropped, barGeom, [150, 160])).toBeNull();
    const hit = pickInView(cropped, barGeom, [205, 160]);
    expect(hit?.target).toEqual({ edge: "top" });
    const hl = highlightOf(cropped, barGeom, hit!);
    expect(hl).toEqual({ kind: "edge", pts: [[180, 160], [220, 160]] });
    // Center hole inside crop remains pickable.
    expect(pickInView(cropped, barGeom, [203, 150])?.target).toEqual({ edge: "hole_mid" });
  });

  it("does not produce an inverted bbox when a crop does not intersect the view", () => {
    const disjoint: View = {
      id: "v_empty_crop",
      position: [200, 150],
      scale: 1,
      crop: [[200, 200], [220, 200], [220, 220], [200, 220]],
      kind: { type: "base", source: src, orientation: "front" },
    };
    const eg = effectiveViewGeom(disjoint, barGeom)!;
    expect(eg.edges).toEqual([]);
    expect(eg.bbox![0][0]).toBeLessThanOrEqual(eg.bbox![1][0]);
    expect(eg.bbox![0][1]).toBeLessThanOrEqual(eg.bbox![1][1]);
  });
});

describe("arc sweep distance and bounding box (5.42)", () => {
  it("restricts arc hit-testing to the [start, end] sweep instead of the full 360° circle", () => {
    const arc = [{ type: "arc", center: [0, 0] as P2, radius: 10, start: 0, end: 90 }];
    // Point directly on the arc at 45°.
    expect(itemsDistance(arc, [Math.SQRT1_2 * 10, Math.SQRT1_2 * 10])).toBeCloseTo(0, 6);
    // Point on the opposite side of the invisible full circle (225°): must NOT be distance 0!
    const opposite: P2 = [-Math.SQRT1_2 * 10, -Math.SQRT1_2 * 10];
    expect(itemsDistance(arc, opposite)).toBeGreaterThan(15);
    // Exact distance from (-10, 0) (180°) to the nearest arc endpoint (0, 10) is sqrt(200) ≈ 14.14.
    expect(arcDistance([-10, 0], [0, 0], 10, 0, 90)).toBeCloseTo(Math.hypot(10, 10), 6);
  });

  it("boxes arcs tightly using endpoints and only cardinal extrema inside the sweep", () => {
    // 0°..90° quarter arc: [0, 0, 10, 10], not [-10, -10, 10, 10].
    const q = itemsBox([{ type: "arc", center: [0, 0], radius: 10, start: 0, end: 90 }])!;
    expect(q[0]).toBeCloseTo(0, 6);
    expect(q[1]).toBeCloseTo(0, 6);
    expect(q[2]).toBeCloseTo(10, 6);
    expect(q[3]).toBeCloseTo(10, 6);
    // Wrap-around 330°..30° crosses 0° (+X cardinal) only.
    const w = arcBox([0, 0], 10, 330, 30);
    expect(w[0]).toBeCloseTo(10 * Math.cos(Math.PI / 6), 6);
    expect(w[1]).toBeCloseTo(-5, 6);
    expect(w[2]).toBeCloseTo(10, 6);
    expect(w[3]).toBeCloseTo(5, 6);
    // Full 360° arc still spans the entire circle.
    expect(arcBox([5, 5], 10, 0, 360)).toEqual([-5, -5, 15, 15]);
  });
});

describe("GdtProps datum parsing, formatting and rendering (5.5)", () => {
  it("parses space/comma/pipe separated multi-datum strings with material modifiers and preserves up to 3", () => {
    expect(parseDatums("A B C")).toEqual([
      { letter: "A", modifier: "none" },
      { letter: "B", modifier: "none" },
      { letter: "C", modifier: "none" },
    ]);
    expect(parseDatums(" a  b(m) | c(l) , d ")).toEqual([
      { letter: "A", modifier: "none" },
      { letter: "B", modifier: "mmc" },
      { letter: "C", modifier: "lmc" },
    ]);
    expect(parseDatums("(M)")).toEqual([]);
    expect(formatDatums(parseDatums("a b(m) c(l)"))).toBe("A B(M) C(L)");
  });

  it("renders the formatted multi-datum string inside GdtProps without dropping spaces", () => {
    const ann: Annotation = {
      type: "gdt",
      id: "g1",
      position: [10, 10],
      frames: [{
        symbol: "position",
        diameter_zone: true,
        tolerance: 0.1,
        material_modifier: "mmc",
        datums: [
          { letter: "A", modifier: "none" },
          { letter: "B", modifier: "mmc" },
          { letter: "C", modifier: "none" },
        ],
      }],
    };
    const html = renderToStaticMarkup(createElement(AnnotationProps, {
      ann,
      readOnly: false,
      onChange: () => {},
      onDelete: () => {},
    }));
    expect(html).toContain('value="A B(M) C"');
  });
});
