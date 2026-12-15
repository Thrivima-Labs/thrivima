/**
 * Resolving "here" for the kind of thing a change needs: what the voice
 * model gets back from get_pointed for each kind of mark.
 */
import { describe, expect, it } from "vitest";
import type { MarkPick } from "../../viewport/strokeSelect";
import { depthAdvice, directionWord, markSketchArgs, markSummary, pointedResult, resolveMark, wantOf, type Mark } from "./mark";

const pick = (p: Partial<MarkPick>): MarkPick => ({ shape: "loop", selected: [], edges: [], corners: [], faces: [], ...p });
const vertical = { ref: "edge:v", inside: 1, along: 0, gap: 3, length: 38, dir: [0, 0, 1] as [number, number, number] };
const topEdge = { ref: "edge:t", inside: 0, along: 0, gap: 22, length: 60, dir: [1, 0, 0] as [number, number, number] };
const spotOnTop = { face: "face:top", point: [12.04, 43.96, 20] as [number, number, number], size: 8.2 };

describe("resolveMark", () => {
  it("edges: what the mark selects, exactly", () => {
    expect(resolveMark(pick({ selected: ["edge:v"], edges: [vertical] }), "edges")).toMatchObject({ refs: ["edge:v"], confidence: "high" });
  });

  it("edges: a circled corner gives the edges meeting there, to be confirmed", () => {
    const r = resolveMark(pick({ selected: ["vertex:c"], corners: [{ ref: "vertex:c", enclosed: true, gap: 2, edges: ["edge:v", "edge:t", "edge:s"] }] }), "edges");
    expect(r).toMatchObject({ refs: ["edge:v", "edge:t", "edge:s"], confidence: "medium" });
    expect(r.how).toMatch(/3 edges that meet at the corner/);
  });

  it("edges: a doodle that misses gives only the nearest edge, to be confirmed", () => {
    const r = resolveMark(pick({ edges: [topEdge], spot: spotOnTop }), "edges");
    expect(r).toMatchObject({ refs: ["edge:t"], confidence: "low" });
    expect(r.how).toMatch(/about 22 px/);
    expect(resolveMark(pick({ edges: [{ ...topEdge, gap: 80 }], spot: spotOnTop }), "edges")).toMatchObject({ refs: [], confidence: "none" });
  });

  it("point: the spot drawn on, whatever is near it", () => {
    expect(resolveMark(pick({ edges: [topEdge], spot: spotOnTop }), "point")).toMatchObject({ refs: ["face:top"], confidence: "high" });
    expect(resolveMark(pick({ spot: { point: [0, 0, 0] } }), "point")).toMatchObject({ refs: [], confidence: "low" });
  });

  it("faces: a face wholly inside the loop; else the face the spot is on, to be confirmed", () => {
    expect(resolveMark(pick({ selected: ["face:boss"] }), "faces")).toMatchObject({ refs: ["face:boss"], confidence: "high" });
    expect(resolveMark(pick({ spot: spotOnTop }), "faces")).toMatchObject({ refs: ["face:top"], confidence: "medium" });
  });

  it("corners: the corner inside the loop, or the nearest to confirm", () => {
    expect(resolveMark(pick({ selected: ["vertex:c"] }), "corners")).toMatchObject({ refs: ["vertex:c"], confidence: "high" });
    expect(resolveMark(pick({ corners: [{ ref: "vertex:d", enclosed: false, gap: 15, edges: [] }] }), "corners")).toMatchObject({ refs: ["vertex:d"], confidence: "low" });
  });

  it("any: what is selected, else the spot", () => {
    expect(resolveMark(pick({ selected: ["edge:v"] }), "any")).toMatchObject({ refs: ["edge:v"], confidence: "high" });
    expect(resolveMark(pick({ spot: spotOnTop }), "any")).toMatchObject({ refs: ["face:top"], confidence: "medium" });
  });
});

describe("pointedResult", () => {
  const frameOf = (f: string) => (f === "face:top" ? { origin: [50, 30, 20] as [number, number, number], x: [1, 0, 0] as [number, number, number], y: [0, 1, 0] as [number, number, number], n: [0, 0, 1] as [number, number, number] } : undefined);

  it("for a new hole: the spot in the face's sketch coordinates and the size drawn, not the face centre", () => {
    const out = pointedResult({ at: 0, pick: pick({ spot: spotOnTop, faces: [{ ref: "face:top", share: 1 }] }) }, [], frameOf, "point");
    // (0, 0) of a new sketch is the world origin projected onto the face, so the position is the world x and y.
    expect(out).toMatchObject({ want: "point", refs: ["face:top"], confidence: "high", place: { face: "face:top", sketch_xy: [12, 44], drawn_diameter_mm: 8 } });
    // World coordinates are left out: they are not what the sketch tools take, and the model mixed them in.
    expect((out.place as { world_mm?: unknown }).world_mm).toBeUndefined();
    expect(String(out.next)).toMatch(/sketch_at_mark/);
  });

  it("for a fillet: the edges, named by direction, and no place", () => {
    const out = pointedResult({ at: 0, pick: pick({ selected: ["edge:v"], edges: [vertical, topEdge], spot: spotOnTop }) }, [], frameOf, "edges");
    expect(out).toMatchObject({ refs: ["edge:v"], confidence: "high", edges: [{ ref: "edge:v", direction: "vertical", length_mm: 38 }] });
    expect(out.place).toBeUndefined();
    expect(String(out.next)).toMatch(/exactly refs/);
  });

  it("asks before acting when the mark only comes near", () => {
    const out = pointedResult({ at: 0, pick: pick({ edges: [topEdge], spot: spotOnTop }) }, [], frameOf, "edges");
    expect(out).toMatchObject({ refs: ["edge:t"], confidence: "low", edges: [{ direction: "horizontal, along X" }] });
    expect(String(out.next)).toMatch(/ask the user to confirm/);
  });

  it("falls back to what was clicked, of the kind wanted", () => {
    expect(pointedResult(null, ["face:f", "edge:e"], frameOf, "edges")).toMatchObject({ refs: ["edge:e"], confidence: "high" });
    expect(pointedResult(null, ["face:f"], frameOf, "edges")).toMatchObject({ refs: [], confidence: "none" });
  });

  it("says so when nothing is marked", () => {
    const out = pointedResult(null, [], frameOf, "edges");
    expect(out).toMatchObject({ ok: true, refs: [], confidence: "none" });
    expect(String(out.next)).toMatch(/ask them to draw/);
  });

  it("a curved surface has a place but no sketch coordinates", () => {
    const out = pointedResult({ at: 0, pick: pick({ shape: "tap", spot: { face: "face:cyl", point: [1, 2, 3] } }) }, [], frameOf, "point");
    expect(out.place).toMatchObject({ face: "face:cyl", note: expect.stringMatching(/not flat/) });
    expect((out.place as { sketch_xy?: unknown }).sketch_xy).toBeUndefined();
  });
});

describe("markSketchArgs: drawing where the user drew", () => {
  // A face 20 mm up, facing +Z: a new sketch on it has (0, 0) over the world origin, so its x and y are the world's.
  const frameOf = (f: string) => (f === "face:top" ? { origin: [50, 30, 20] as [number, number, number], x: [1, 0, 0] as [number, number, number], y: [0, 1, 0] as [number, number, number], n: [0, 0, 1] as [number, number, number] } : undefined);
  // A rectangle doodled from (-25, 5) to (-15, 13) on that face: low on it, left of centre.
  const rectDoodle: Mark = {
    at: 0,
    pick: pick({
      spot: { face: "face:top", point: [-20, 9, 20], size: 9, outline: [[-25, 5, 20], [-15, 5.2, 20], [-15.1, 13, 20], [-24.8, 12.9, 20], [-25, 6, 20]] },
    }),
  };

  it("a rectangle goes where it was drawn, as big as it was drawn", () => {
    const out = markSketchArgs(rectDoodle, frameOf, { shape: "rectangle" });
    expect(out).toMatchObject({ ok: true, args: { plane: "face:top", entities: [{ type: "rectangle", id: "here", fixed: true, center: [-20, 9], width: 10, height: 8 }] } });
  });

  it("sizes the user said win over the size drawn; the position stays where it was drawn", () => {
    const out = markSketchArgs(rectDoodle, frameOf, { shape: "rectangle", width: 12, height: 6, name: "Window" });
    expect(out).toMatchObject({ ok: true, args: { name: "Window", entities: [{ center: [-20, 9], width: 12, height: 6 }] } });
    expect(markSketchArgs(rectDoodle, frameOf, { shape: "circle", diameter: 5 })).toMatchObject({ ok: true, args: { entities: [{ type: "circle", center: [-20, 9], diameter: 5 }] } });
  });

  it("a hole's point is the middle of what was drawn", () => {
    expect(markSketchArgs(rectDoodle, frameOf, { shape: "point" })).toMatchObject({ ok: true, args: { entities: [{ type: "point", id: "here", at: [-20, 9] }] } });
  });

  it("says why it cannot: nothing drawn, not on a face, a curved face, a tap with no size", () => {
    expect(markSketchArgs(null, frameOf, { shape: "point" })).toMatchObject({ ok: false, error: expect.stringMatching(/Nothing is drawn/) });
    expect(markSketchArgs({ at: 0, pick: pick({ spot: { point: [0, 0, 0] } }) }, frameOf, { shape: "point" })).toMatchObject({ ok: false, error: expect.stringMatching(/not on a face/) });
    expect(markSketchArgs({ at: 0, pick: pick({ spot: { face: "face:cyl", point: [0, 0, 0] } }) }, frameOf, { shape: "point" })).toMatchObject({ ok: false, error: expect.stringMatching(/not flat/) });
    const tap: Mark = { at: 0, pick: pick({ shape: "tap", spot: { face: "face:top", point: [1, 2, 20] } }) };
    expect(markSketchArgs(tap, frameOf, { shape: "rectangle" })).toMatchObject({ ok: false, error: expect.stringMatching(/how big/) });
    expect(markSketchArgs(tap, frameOf, { shape: "circle", diameter: 6 })).toMatchObject({ ok: true, args: { entities: [{ center: [1, 2], diameter: 6 }] } });
  });
});

describe("depth: through the marked wall only, unless the user says through", () => {
  it("a thin wall is cut through, and only that wall", () => {
    const d = depthAdvice(2.5);
    expect(d.wall_thickness_mm).toBe(2.5);
    expect(String(d.unless_the_user_said_a_depth)).toMatch(/up_to_next/);
    expect(String(d.unless_the_user_said_a_depth)).toMatch(/depth 2\.5 mm/);
    expect(String(d.only_if_the_user_said_through)).toMatch(/through_all/);
  });
  it("thick material: ask how deep", () => {
    expect(String(depthAdvice(25).unless_the_user_said_a_depth)).toMatch(/ask how deep/);
    expect(depthAdvice(25).only_if_the_user_said_through).toBeUndefined();
    expect(String(depthAdvice(undefined).note)).toMatch(/Ask the user how deep/);
  });
  it("comes with the sketch, and with the place", () => {
    const frameOf = () => ({ origin: [0, 0, 0] as [number, number, number], x: [1, 0, 0] as [number, number, number], y: [0, 1, 0] as [number, number, number], n: [0, 0, 1] as [number, number, number] });
    const m: Mark = { at: 0, pick: pick({ spot: { face: "face:wall", point: [5, 5, 0], thickness: 2, outline: [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]] } }) };
    const s = markSketchArgs(m, frameOf, { shape: "circle" });
    expect(s).toMatchObject({ ok: true, depth: { wall_thickness_mm: 2 } });
    expect(pointedResult(m, [], frameOf, "point").place).toMatchObject({ wall_thickness_mm: 2 });
  });
});

describe("words", () => {
  it("names directions and summarises marks", () => {
    expect(directionWord([0, 0, 1])).toBe("vertical");
    expect(directionWord([0, -1, 0])).toBe("horizontal, along Y");
    expect(directionWord([0.7, 0, 0.7])).toBe("slanted");
    expect(directionWord(null)).toBe("curved");
    expect(markSummary(pick({ selected: ["edge:v"] }))).toBe("1 edge");
    expect(markSummary(pick({ spot: spotOnTop }))).toBe("a spot on the model");
    expect(markSummary(pick({ shape: "line", spot: spotOnTop }))).toBe("a line on the model");
    expect(wantOf({ want: "edges" })).toBe("edges");
    expect(wantOf({ want: "nonsense" })).toBe("any");
  });
});

describe("several marks", () => {
  const top = (f: string) => (f === "face:top" ? { origin: [0, 0, 0] as [number, number, number], x: [1, 0, 0] as [number, number, number], y: [0, 1, 0] as [number, number, number], n: [0, 0, 1] as [number, number, number] } : undefined);
  const tap = (x: number, y: number, face = "face:top", thickness = 3): Mark => ({ at: 0, pick: pick({ shape: "tap", spot: { face, point: [x, y, 20], thickness } }) });
  const edgeMark: Mark = { at: 0, pick: pick({ shape: "line", selected: ["edge:v"], edges: [vertical] }) };

  it("the store numbers them in the order drawn, erases the last, and clears", async () => {
    const m = await import("./mark");
    m.clearMarks();
    expect(m.addMark(tap(1, 1).pick)).toBe(true);
    m.addMark(tap(2, 2).pick);
    expect(m.getMarks().map((x) => x.pick.spot?.point[0])).toEqual([1, 2]);
    m.eraseLastMark();
    expect(m.getMarks()).toHaveLength(1);
    for (let i = 0; i < m.MAX_MARKS + 3; i++) m.addMark(tap(i, i).pick);
    expect(m.getMarks()).toHaveLength(m.MAX_MARKS);
    m.clearMarks();
    expect(m.getMarks()).toEqual([]);
  });

  it("get_pointed reads each mark on its own and gives all the refs", () => {
    const r = pointedResult([edgeMark, { at: 0, pick: pick({ shape: "line", selected: ["edge:t"], edges: [topEdge] }) }], [], undefined, "edges");
    expect(r).toMatchObject({ refs: ["edge:v", "edge:t"], confidence: "high" });
    expect((r.marks as { mark: number; refs: string[] }[]).map((x) => [x.mark, x.refs])).toEqual([[1, ["edge:v"]], [2, ["edge:t"]]]);
    expect(r.next).toMatch(/2 marks/);
  });

  it("get_pointed: the least sure mark sets the confidence, and one mark can be asked for by number", () => {
    const missed: Mark = { at: 0, pick: pick({ edges: [topEdge], spot: spotOnTop }) };
    expect(pointedResult([edgeMark, missed], [], undefined, "edges")).toMatchObject({ confidence: "low" });
    expect(pointedResult([edgeMark, missed], [], undefined, "edges", { mark: 1 })).toMatchObject({ refs: ["edge:v"], confidence: "high", mark: 1 });
    expect(pointedResult([edgeMark], [], undefined, "edges", { mark: 3 })).toMatchObject({ ok: false });
  });

  it("sketch_at_mark puts one shape at every mark on the face, in one sketch", () => {
    const r = markSketchArgs([tap(10, 5), tap(30, 5, "face:top", 2.5), tap(50, 5)], top, { shape: "point" });
    if (!r.ok) throw new Error(r.error);
    expect(r.args).toMatchObject({ plane: "face:top", entities: [{ id: "here1", at: [10, 5] }, { id: "here2", at: [30, 5] }, { id: "here3", at: [50, 5] }] });
    expect(r.placed).toMatch(/3 shapes/);
    // Through the thinnest marked wall, never deeper.
    expect(r.depth).toMatchObject({ wall_thickness_mm: 2.5 });
  });

  it("sketch_at_mark: marks on different faces are done one call per mark", () => {
    const both = [tap(10, 5), tap(0, 0, "face:side")];
    const r = markSketchArgs(both, top, { shape: "point" });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatch(/once for each mark/);
    const one = markSketchArgs(both, top, { shape: "point", mark: 1 });
    expect(one).toMatchObject({ ok: true, args: { entities: [{ id: "here", at: [10, 5] }] } });
  });
});

describe("marks over several requests", () => {
  const top = (f: string) => (f === "face:top" ? { origin: [0, 0, 0] as [number, number, number], x: [1, 0, 0] as [number, number, number], y: [0, 1, 0] as [number, number, number], n: [0, 0, 1] as [number, number, number] } : undefined);
  const tap = (x: number, used?: boolean): Mark => ({ at: 0, ...(used ? { used } : {}), pick: pick({ shape: "tap", spot: { face: "face:top", point: [x, 5, 20], thickness: 3 } }) });

  it("one mark can be erased by itself; the others move up a number", async () => {
    const m = await import("./mark");
    m.clearMarks();
    m.addMark(tap(1).pick);
    m.addMark(tap(2).pick);
    m.addMark(tap(3).pick);
    m.removeMark(1);
    expect(m.getMarks().map((x) => x.pick.spot?.point[0])).toEqual([1, 3]);
    m.removeMark(9);
    expect(m.getMarks()).toHaveLength(2);
    m.clearMarks();
  });

  it("marks a request used stay, but 'here' then means the ones drawn since", async () => {
    const m = await import("./mark");
    m.clearMarks();
    m.addMark(tap(10).pick);
    m.markUsed();
    m.addMark(tap(40).pick);
    expect(m.getMarks().map((x) => !!x.used)).toEqual([true, false]);
    const r = pointedResult(m.getMarks(), [], top, "point");
    expect(r).toMatchObject({ mark: 2, earlier_marks: [1] });
    const s = markSketchArgs(m.getMarks(), top, { shape: "point" });
    expect(s.ok && s.args).toMatchObject({ entities: [{ id: "here", at: [40, 5] }] });
    // "The same place": the earlier mark is still there by number.
    expect(markSketchArgs(m.getMarks(), top, { shape: "point", mark: 1 })).toMatchObject({ ok: true, args: { entities: [{ at: [10, 5] }] } });
    m.clearMarks();
  });

  it("when every mark was used, they all still count (a follow-up about the same place)", () => {
    const r = pointedResult([tap(10, true), tap(20, true)], [], top, "point");
    expect(r.marks).toHaveLength(2);
    expect(r.earlier_marks).toBeUndefined();
  });
});
