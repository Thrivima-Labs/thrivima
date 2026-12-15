import { describe, expect, it } from "vitest";
import type { ViewportHit } from "./compat";
import {
  ALL_PICK_KINDS, choosePick, CYCLE_DOUBLE_CLICK_MS, cycleClick, cycleOrder, edgeToHit, effectiveFilter, isClick, listPicks, pickPx, pickThrough, SKETCH_CURVE_PICK_PX,
  SKETCH_POINT_PICK_PX, surfaceToHit, wantsEdges, wantsPlanes, type EdgeCandidate, type PickCycle, type SurfaceCandidate,
} from "./picking";
import { EDGE_PICK_PX } from "./edges";
import type { PickKind } from "./types";

const face: SurfaceCandidate = { body: "b1", face: "face:top", point: [0, 0, 10], normal: [0, 0, 1], depth: 100 };
const meshOnly: SurfaceCandidate = { body: "scad1", point: [0, 0, 5], normal: [0, 0, 1], depth: 50 };
const edgeNear: EdgeCandidate = { body: "b1", edge: "edge:e3", point: [5, 0, 10], depth: 100.5 };
const kinds = (...k: PickKind[]) => new Set<PickKind>(k);
const KINDS = kinds;

describe("effectiveFilter", () => {
  it("turns picking off when picking is disabled, whatever the filter", () => {
    expect(effectiveFilter({ pickingEnabled: false, pickFilter: kinds("face") })).toBe("none");
  });
  it("uses the filter given", () => {
    const f = kinds("edge");
    expect(effectiveFilter({ pickFilter: f })).toBe(f);
    expect(effectiveFilter({ pickFilter: "none" })).toBe("none");
  });
  it("allows every kind when none is given", () => {
    expect(effectiveFilter({})).toBe(ALL_PICK_KINDS);
  });
  it("ray-casts edges only when an edge can be returned", () => {
    expect(wantsEdges(kinds("face", "body"))).toBe(false);
    expect(wantsEdges(kinds("edge"))).toBe(true);
    expect(wantsEdges("none")).toBe(false);
    expect(wantsPlanes(kinds("face", "plane"))).toBe(true);
    expect(wantsPlanes(kinds("face", "edge"))).toBe(false);
  });
});

describe("surfaceToHit and edgeToHit", () => {
  it("names a B-rep face by its face ref", () => {
    expect(surfaceToHit(face)).toMatchObject({ kind: "face", ref: "face:top", face: "face:top", body: "b1", normal: [0, 0, 1], depth: 100 });
  });
  it("names a mesh without B-rep faces by its body ref", () => {
    expect(surfaceToHit(meshOnly)).toMatchObject({ kind: "body", ref: "body:scad1", body: "scad1" });
  });
  it("names an edge by its edge ref", () => {
    expect(edgeToHit(edgeNear)).toMatchObject({ kind: "edge", ref: "edge:e3", body: "b1", edge: "edge:e3", depth: 100.5 });
  });
});

describe("isClick", () => {
  it("treats less than 4 px of travel as a click", () => {
    expect(isClick({ x: 10, y: 10 }, { x: 12, y: 13 })).toBe(true);
    expect(isClick({ x: 10, y: 10 }, { x: 14, y: 10 })).toBe(false);
  });
});

describe("choosePick and listPicks (one ray cast, C1)", () => {
  const all = ALL_PICK_KINDS;
  const hit = (ref: string, kind: PickKind, depth: number, body = "b1"): ViewportHit => ({ ref, kind, depth, body, point: [0, 0, 0] });
  const slack = () => 1;
  it("returns exactly one hit: the nearest", () => {
    expect(choosePick([hit("face:a", "face", 50), hit("face:b", "face", 20)], all, slack)?.ref).toBe("face:b");
  });
  it("lets smaller things within the slack win: points, then edges and curves, then regions, then faces", () => {
    const face = hit("face:a", "face", 100);
    const region = hit("region:s:r", "sketch-region", 100.2, "");
    const curve = hit("sline:s:l", "sketch-curve", 100.4, "");
    const point = hit("spoint:s:p", "sketch-point", 100.6, "");
    expect(choosePick([face, region], all, slack)?.ref).toBe("region:s:r");
    expect(choosePick([face, region, curve], all, slack)?.ref).toBe("sline:s:l");
    expect(choosePick([face, region, curve, point], all, slack)?.ref).toBe("spoint:s:p");
    // Beyond the slack the face is in front.
    expect(choosePick([face, hit("spoint:s:q", "sketch-point", 105, "")], all, slack)?.ref).toBe("face:a");
  });
  it("keeps what lies behind a solid surface out of reach, whatever the filter", () => {
    const hits = [hit("face:a", "face", 100), hit("edge:behind", "edge", 140)];
    expect(choosePick(hits, KINDS("edge"), slack)).toBeNull();
    expect(choosePick([...hits, hit("edge:front", "edge", 100.5)], KINDS("edge"), slack)?.ref).toBe("edge:front");
  });
  it("does not let a translucent origin plane hide a body behind it, but lets a nearer one win", () => {
    const plane = { ...hit("plane:top", "plane", 80), body: "" };
    expect(choosePick([plane, hit("face:a", "face", 100)], KINDS("face"), slack)?.ref).toBe("face:a");
    expect(choosePick([plane, hit("face:a", "face", 100)], KINDS("face", "plane"), slack)?.ref).toBe("plane:top");
    // A face lying on the plane (a part sitting on Top) is the face, not Top.
    expect(choosePick([{ ...plane, depth: 100.0001 }, hit("face:a", "face", 100.0002)], KINDS("face", "plane"), slack)?.ref).toBe("face:a");
  });
  it("lets a face in front of an origin plane win (KIND_RANK), near or far behind it", () => {
    const planes = KINDS("face", "plane");
    // Clearly in front: the nearest hit.
    expect(choosePick([{ ...hit("plane:front", "plane", 140), body: "" }, hit("face:a", "face", 80)], planes, slack)?.ref).toBe("face:a");
    // Within the slack the face outranks the plane, whichever is a hair nearer.
    expect(choosePick([hit("face:a", "face", 100), { ...hit("plane:front", "plane", 99.6), body: "" }], planes, slack)?.ref).toBe("face:a");
    expect(choosePick([hit("face:a", "face", 100), { ...hit("plane:front", "plane", 100.4), body: "" }], planes, slack)?.ref).toBe("face:a");
    // Alt+click still lists the plane behind, so it stays reachable.
    expect(listPicks([hit("face:a", "face", 80), { ...hit("plane:front", "plane", 140), body: "" }], planes).map((h) => h.ref)).toEqual(["face:a", "plane:front"]);
  });
  it("turns hits into their body when only bodies may be picked", () => {
    expect(choosePick([hit("face:a", "face", 10), hit("edge:e", "edge", 10.2)], KINDS("body"), slack)).toMatchObject({ ref: "body:b1", kind: "body" });
  });
  it("lists every allowed hit once, nearest first, for select other", () => {
    const hits = [hit("face:a", "face", 100), hit("face:b", "face", 140), hit("face:a", "face", 120), hit("plane:top", "plane", 60, "")];
    expect(listPicks(hits, all).map((h) => [h.ref, h.depth])).toEqual([["plane:top", 60], ["face:a", 100], ["face:b", 140]]);
    expect(listPicks(hits, "none")).toEqual([]);
  });
});

describe("pick tolerances", () => {
  it("are 10 px for edges and 12 px for sketched curves, points a little under curves", () => {
    expect(EDGE_PICK_PX).toBe(10);
    expect(SKETCH_CURVE_PICK_PX).toBe(12);
    expect(SKETCH_POINT_PICK_PX).toBeLessThan(SKETCH_CURVE_PICK_PX);
  });
  it("keep their physical size: CSS px at 1 and 2 dppx, more when the page is zoomed out, more for touch", () => {
    expect(pickPx(10, 1)).toBe(10);
    expect(pickPx(10, 2)).toBe(10);
    expect(pickPx(10, 0.8)).toBeCloseTo(12.5);
    expect(pickPx(10, 0.25)).toBe(20);
    expect(pickPx(10, 1, true)).toBe(15);
    expect(pickPx(10, NaN)).toBe(10);
  });
});

describe("select other: pick-through and cycling", () => {
  const all = ALL_PICK_KINDS;
  const slack = () => 1;
  const hit = (ref: string, kind: PickKind, depth: number): ViewportHit => ({ ref, kind, depth, body: kind === "face" || kind === "edge" ? "b1" : "", point: [0, 0, 0] });
  // Looking at an extrude's top face; its sketch lies under it, on the bottom face 10 mm further.
  const top = hit("face:ex1.end", "face", 100);
  const edge = hit("edge:e1", "edge", 100.4);
  const line = hit("sline:sk1:l2", "sketch-curve", 110);
  const region = hit("region:sk1:r1", "sketch-region", 110);
  const bottom = hit("face:ex1.start", "face", 110);
  const hits = [top, edge, line, region, bottom];
  const list = listPicks(hits, all);
  const normal = choosePick(hits, all, slack);

  it("a plain click cannot reach the sketch under the solid", () => {
    expect(normal?.ref).toBe("edge:e1");
  });
  it("pick-through finds the sketch entity behind the solid: a curve over the region it bounds", () => {
    expect(pickThrough(hits, all, slack)?.ref).toBe("sline:sk1:l2");
    expect(pickThrough(hits, kinds("sketch-region"), slack)?.ref).toBe("region:sk1:r1");
    expect(pickThrough(hits, kinds("face", "edge"), slack)).toBeNull();
    expect(pickThrough([top, edge], all, slack)).toBeNull();
  });
  it("orders a cycle: the pick, then the rest nearest first", () => {
    expect(cycleOrder(line, list).map((h) => h.ref)).toEqual(["sline:sk1:l2", "face:ex1.end", "edge:e1", "region:sk1:r1", "face:ex1.start"]);
    expect(cycleOrder(null, list)).toEqual(list);
  });

  const click = (t: number, extra: { alt?: boolean; repeat?: boolean; x?: number } = {}) => ({ x: extra.x ?? 50, y: 50, t, alt: !!extra.alt, repeat: extra.repeat ?? true });
  const step = (prev: PickCycle | null, c: ReturnType<typeof click>) => cycleClick(prev, c, normal, c.alt ? pickThrough(hits, all, slack) : null, list);

  it("a first click picks as usual and starts a cycle; clicking the same spot again steps, wrapping round", () => {
    const a = step(null, click(0));
    expect(a).toMatchObject({ kind: "pick", hit: { ref: "edge:e1" } });
    let cyc = a.cycle;
    const seen: string[] = [];
    for (let i = 1; i <= 5; i++) {
      const s = step(cyc, click(i * 1000));
      if (s.kind !== "pick") throw new Error("expected a pick");
      seen.push(s.hit!.ref);
      cyc = s.cycle;
    }
    expect(seen).toEqual(["face:ex1.end", "sline:sk1:l2", "region:sk1:r1", "face:ex1.start", "edge:e1"]);
  });
  it("Alt-click on a fresh spot picks through to the sketch, and Alt-click again steps on", () => {
    const a = step(null, click(0, { alt: true }));
    expect(a).toMatchObject({ kind: "pick", hit: { ref: "sline:sk1:l2" } });
    const b = step(a.cycle, click(100, { alt: true }));
    expect(b).toMatchObject({ kind: "pick", hit: { ref: "edge:e1" } });
  });
  it("Alt-click where no sketch is under the pointer takes the next candidate (select other)", () => {
    const flat = [top, edge];
    const s = cycleClick(null, click(0, { alt: true }), choosePick(flat, all, slack), pickThrough(flat, all, slack), listPicks(flat, all));
    expect(s).toMatchObject({ kind: "pick", hit: { ref: "face:ex1.end" } });
  });
  it("the second click of a double-click changes nothing", () => {
    const a = step(null, click(0));
    expect(step(a.cycle, click(CYCLE_DOUBLE_CLICK_MS - 50))).toMatchObject({ kind: "ignore" });
  });
  it("without repeat (a dialog), a plain click on the same spot picks as usual; Alt still steps", () => {
    const a = step(null, click(0, { repeat: false }));
    expect(step(a.cycle, click(1000, { repeat: false }))).toMatchObject({ kind: "pick", hit: { ref: "edge:e1" } });
    expect(step(a.cycle, click(1000, { repeat: false, alt: true }))).toMatchObject({ kind: "pick", hit: { ref: "face:ex1.end" } });
  });
  it("a click elsewhere, or over different candidates, starts again", () => {
    const a = step(null, click(0));
    const b = step(a.cycle, click(1000));
    expect(step(b.cycle, click(2000, { x: 80 }))).toMatchObject({ kind: "pick", hit: { ref: "edge:e1" } });
    const other = cycleClick(b.cycle, click(2000), top, null, [top]);
    expect(other).toMatchObject({ kind: "pick", hit: { ref: "face:ex1.end" } });
  });
  it("nothing under the pointer: no hit, no cycle", () => {
    expect(cycleClick(null, click(0), null, null, [])).toEqual({ kind: "pick", hit: null, cycle: null });
  });
});

describe("choosePick tie-break on screen", () => {
  it("of two curves at the same depth (a view square to the sketch), takes the one nearer the pointer", () => {
    const a: ViewportHit = { ref: "sline:s:diag", kind: "sketch-curve", depth: 50, body: "", point: [0, 0, 0], distPx: 9 };
    const b: ViewportHit = { ref: "sline:s:div", kind: "sketch-curve", depth: 50, body: "", point: [0, 0, 0], distPx: 0.5 };
    expect(choosePick([a, b], ALL_PICK_KINDS, () => 1)?.ref).toBe("sline:s:div");
    expect(choosePick([b, a], ALL_PICK_KINDS, () => 1)?.ref).toBe("sline:s:div");
    // Without screen distances the old rule stands: the nearest in depth.
    const { distPx: _a, ...a0 } = a;
    const { distPx: _b, ...b0 } = { ...b, depth: 50.2 };
    expect(choosePick([a0, b0], ALL_PICK_KINDS, () => 1)?.ref).toBe("sline:s:diag");
  });
});


describe("finger reach for points (mobile pass)", () => {
  it("is at least FINGER_POINT_PICK_PX under a coarse pointer and unchanged otherwise", async () => {
    const { displayPointPickPx, FINGER_POINT_PICK_PX } = await import("./picking");
    const mm = (coarse: boolean) => ({ matches: coarse, addEventListener() {}, removeEventListener() {} });
    const w = globalThis as unknown as { window?: { matchMedia: (q: string) => unknown; devicePixelRatio: number } };
    const saved = w.window;
    try {
      w.window = { matchMedia: () => mm(true), devicePixelRatio: 3 };
      expect(displayPointPickPx(10)).toBe(FINGER_POINT_PICK_PX);
      w.window = { matchMedia: () => mm(false), devicePixelRatio: 1 };
      expect(displayPointPickPx(10)).toBe(10);
    } finally {
      w.window = saved;
    }
  });
});

describe("a preferred kind (usability run: Extrude clicks took the plate's face, not the region under it)", () => {
  const slack = () => 0.5;
  const all = ALL_PICK_KINDS;
  const h = (ref: string, kind: PickKind, depth: number): ViewportHit => ({ ref, kind, body: kind === "face" ? "b" : "", point: [0, 0, 0], depth });
  it("takes the region behind a face when regions are preferred", () => {
    const hits = [h("face:top", "face", 10), h("region:s:r1", "sketch-region", 20)];
    expect(choosePick(hits, all, slack)?.ref).toBe("face:top");
    expect(choosePick(hits, all, slack, "sketch-region")?.ref).toBe("region:s:r1");
  });
  it("falls back to the usual pick when none lies under the pointer, or the filter refuses it", () => {
    expect(choosePick([h("face:top", "face", 10)], all, slack, "sketch-region")?.ref).toBe("face:top");
    expect(choosePick([h("face:top", "face", 10), h("region:s:r1", "sketch-region", 20)], new Set<PickKind>(["face"]), slack, "sketch-region")?.ref).toBe("face:top");
  });
});
