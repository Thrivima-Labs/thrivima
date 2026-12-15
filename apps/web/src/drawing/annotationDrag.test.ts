import { describe, expect, it } from "vitest";
import { bodyKey, bodyPoint, drawnTip, handleAt, handlesOf, moveHandle, nudgeAnnotation } from "./annotationDrag";
import type { Annotation, Sheet, ViewGeometry } from "./model";

const sheet = (annotations: Annotation[] = []): Sheet =>
  ({
    id: "s1", name: "Sheet 1", order: "a", size: "a3", landscape: true, projection: "first_angle", title_block: {},
    views: [{ id: "v1", position: [100, 100], scale: 0.5, kind: { type: "base", source: { document: "d", tab: "t" }, orientation: "front" } }],
    annotations,
  }) as unknown as Sheet;

describe("annotation drag", () => {
  it("moves a dimension by its text position and anything else by its position", () => {
    const dim: Annotation = { type: "dimension", id: "d1", text_position: [10, 20], refs: [] };
    const note: Annotation = { type: "note", id: "n1", text: "Hi", position: [5, 5], leader: [] };
    expect(bodyKey(dim)).toBe("text_position");
    expect(bodyKey(note)).toBe("position");
    expect(moveHandle(dim, { kind: "body" }, [12.345, 21.111], { sheet: sheet(), boxes: [] }).text_position).toEqual([12.35, 21.11]);
    expect(moveHandle(note, { kind: "body" }, [7, 8], { sheet: sheet(), boxes: [] })).toMatchObject({ position: [7, 8], leader: [] });
  });

  it("offers a note's leader points with the arrow last, and moves one without touching the others", () => {
    const note: Annotation = { type: "note", id: "n1", text: "Hi", position: [50, 50], leader: [[40, 45], [30, 30]] };
    const hs = handlesOf(note, []);
    expect(hs.map((h) => [h.handle.kind, h.arrow])).toEqual([["body", false], ["leader", false], ["leader", true]]);
    const moved = moveHandle(note, { kind: "leader", index: 1 }, [25, 28], { sheet: sheet(), boxes: [] });
    expect(moved.leader).toEqual([[40, 45], [25, 28]]);
    expect(moved.position).toEqual([50, 50]);
  });

  it("moves a weld symbol's arrow on its own", () => {
    const weld: Annotation = { type: "weld_symbol", id: "w1", position: [60, 60], arrow: [50, 40] };
    expect(handlesOf(weld, []).map((h) => h.handle.kind)).toEqual(["body", "arrow"]);
    expect(moveHandle(weld, { kind: "arrow" }, [45, 35], { sheet: sheet(), boxes: [] })).toMatchObject({ position: [60, 60], arrow: [45, 35] });
  });

  it("finds an attached balloon's arrow where its leader is drawn, and re-attaches it to a pick or a spot in its view", () => {
    const balloon: Annotation = { type: "balloon", id: "b1", item: "1", position: [150, 150], attach: { view: "v1", target: { edge: "e3" } } };
    const items = [
      { type: "circle", center: [150, 150] as [number, number], radius: 4 },
      { type: "line", a: [147, 147] as [number, number], b: [110, 108] as [number, number] },
    ];
    expect(drawnTip(balloon, items)).toEqual([110, 108]);
    const hs = handlesOf(balloon, items);
    expect(hs.map((h) => h.handle.kind)).toEqual(["body", "attach"]);
    const s = sheet([balloon]);
    expect(moveHandle(balloon, { kind: "attach" }, [104, 102], { sheet: s, boxes: [], pick: { view: "v1", target: { vertex: "p7" }, at: [104, 102] } }).attach)
      .toEqual({ view: "v1", target: { vertex: "p7" } });
    // No pick: the spot itself, in the view's own frame (scale 0.5 about its position).
    expect(moveHandle(balloon, { kind: "attach" }, [104, 102], { sheet: s, boxes: [] }).attach).toEqual({ view: "v1", target: { point: [8, 4] } });
  });

  it("prefers the handle nearest the pointer, and an arrow over a body on the same spot", () => {
    const weld: Annotation = { type: "weld_symbol", id: "w1", position: [10, 10], arrow: [10, 10] };
    expect(handleAt(handlesOf(weld, []), [10.2, 10], 1)?.handle.kind).toBe("arrow");
    expect(handleAt(handlesOf(weld, []), [20, 20], 1)).toBeNull();
  });

  it("places, drags, re-attaches and nudges PMI-attached Note, Gdt and Datum annotations via offset (5.7, 5.8)", () => {
    const s = sheet();
    // v1 sits at [100, 100] with scale 0.5 -> local [20, 40] maps to sheet [110, 120].
    const geoms: Record<string, ViewGeometry> = {
      v1: {
        edges: [
          ["e1", [[0, 40], [40, 40]]],
          ["e2", [[0, 0], [0, 80]]],
        ],
        circles: [["hole", [20, 40], 4]],
        faces: [{ id: "f1", edges: ["e1"], point: [20, 40] }],
      },
    };
    const note: Annotation = {
      type: "note", id: "n_pmi", text: "BREAK EDGES", position: [0, 0],
      attach: { view: "v1", target: { edge: "e1" }, offset: [15, 12] },
    };
    const gdt: Annotation = {
      type: "gdt", id: "g_pmi", position: [0, 0],
      attach: { view: "v1", target: { face: "f1" }, offset: [20, 10] },
      frames: [{ symbol: "flatness", tolerance: 0.05 }],
    };
    const datum: Annotation = {
      type: "datum", id: "da_pmi", letter: "A", position: [0, 0],
      attach: { view: "v1", target: { edge: "hole" } },
      offset: [0, -12],
    };

    // Anchor of e1/f1/hole is [110, 120] on the sheet -> handle sits at anchor + offset, never [0, 0].
    expect(bodyPoint(note, { sheet: s, geoms })).toEqual([125, 132]);
    expect(bodyPoint(gdt, { sheet: s, geoms })).toEqual([130, 130]);
    expect(bodyPoint(datum, { sheet: s, geoms })).toEqual([110, 108]);

    // Attached note/gdt show body + attach handles (not free leader handles).
    const gdtItems = [{ type: "line", a: [130, 126.5] as [number, number], b: [110, 120] as [number, number] }];
    const gdtHandles = handlesOf(gdt, gdtItems, { sheet: s, geoms });
    expect(gdtHandles.map((h) => h.handle.kind)).toEqual(["body", "attach"]);
    expect(gdtHandles[0].at).toEqual([130, 130]);
    expect(gdtHandles[1].at).toEqual([110, 120]);

    // Dragging the body updates attach.offset (and datum.offset) relative to the resolved anchor.
    const movedNote = moveHandle(note, { kind: "body" }, [140, 145], { sheet: s, boxes: [], geoms });
    expect(movedNote.attach).toEqual({ view: "v1", target: { edge: "e1" }, offset: [30, 25] });
    const movedGdt = moveHandle(gdt, { kind: "body" }, [150, 135], { sheet: s, boxes: [], geoms });
    expect(movedGdt.attach).toEqual({ view: "v1", target: { face: "f1" }, offset: [40, 15] });
    const movedDatum = moveHandle(datum, { kind: "body" }, [115, 95], { sheet: s, boxes: [], geoms });
    expect(movedDatum.offset).toEqual([5, -25]);

    // Re-attaching a GD&T frame's arrow to e2 (anchor [100, 120]) preserves its sheet body position [130, 130].
    const reattached = moveHandle(gdt, { kind: "attach" }, [100, 120], {
      sheet: s, boxes: [], geoms, pick: { view: "v1", target: { edge: "e2" }, at: [100, 120] },
    });
    expect(reattached.attach).toEqual({ view: "v1", target: { edge: "e2" }, offset: [30, 10] });

    // Arrow-nudging updates attach.offset / datum.offset directly.
    expect((nudgeAnnotation(note, [2, -3]).attach as { offset: [number, number] }).offset).toEqual([17, 9]);
    expect((nudgeAnnotation(gdt, [-10, 5]).attach as { offset: [number, number] }).offset).toEqual([10, 15]);
    expect(nudgeAnnotation(datum, [1, -4]).offset).toEqual([1, -16]);
  });

  it("exposes a draggable attach arrow handle on surface_finish annotations (5.26)", () => {
    const sf: Annotation = {
      type: "surface_finish", id: "sf1", ra: 1.6, position: [140, 130],
      attach: { view: "v1", target: { edge: "e1" } },
    };
    const items = [
      { type: "polyline", pts: [[137, 135], [140, 130], [146, 140]] as [number, number][] },
      { type: "line", a: [140, 130] as [number, number], b: [110, 120] as [number, number] },
    ];
    const hs = handlesOf(sf, items);
    expect(hs.map((h) => h.handle.kind)).toEqual(["body", "attach"]);
    expect(hs[1].at).toEqual([110, 120]);
    const moved = moveHandle(sf, { kind: "attach" }, [105, 115], {
      sheet: sheet([sf]), boxes: [], pick: { view: "v1", target: { edge: "e2" }, at: [105, 115] },
    });
    expect(moved.attach).toEqual({ view: "v1", target: { edge: "e2" } });
  });
});
