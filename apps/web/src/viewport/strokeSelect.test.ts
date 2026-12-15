import { describe, expect, it } from "vitest";
import type { BoxBody } from "./boxSelect";
import { readStroke, strokeSelect, type ScreenPoint } from "./strokeSelect";
import type { ViewBody } from "./types";

// A 100 px square seen face on (body space = screen space): four edges and four corners.
const edge = (ref: string, ...p: number[]) => ({ ref, points: new Float32Array(p) });
const body: ViewBody = {
  id: "b",
  positions: new Float32Array([0, 0, 0, 100, 0, 0, 100, 100, 0, 0, 100, 0]),
  indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  faces: [{ ref: "face:front", start: 0, count: 6 }],
  edges: [edge("edge:top", 0, 0, 0, 100, 0, 0), edge("edge:right", 100, 0, 0, 100, 100, 0), edge("edge:bottom", 100, 100, 0, 0, 100, 0), edge("edge:left", 0, 100, 0, 0, 0, 0)],
};
const bb: BoxBody = {
  body,
  screen: new Float32Array([0, 0, 100, 0, 100, 100, 0, 100]),
  facing: () => true,
  project: (x, y) => [x, y],
  vertices: () => [
    { ref: "vertex:tl", point: [0, 0, 0] },
    { ref: "vertex:tr", point: [100, 0, 0] },
    { ref: "vertex:br", point: [100, 100, 0] },
    { ref: "vertex:bl", point: [0, 100, 0] },
  ],
};
const surfaceAt = (x: number, y: number) => (x >= 0 && x <= 100 && y >= 0 && y <= 100 ? { face: "face:front", point: [x, y, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number] } : null);

/** An ellipse round (cx, cy), nearly closed like a hand-drawn one. */
const loop = (cx: number, cy: number, rx: number, ry = rx): ScreenPoint[] => Array.from({ length: 48 }, (_, i) => [cx + rx * Math.cos((i / 49) * 2 * Math.PI), cy + ry * Math.sin((i / 49) * 2 * Math.PI)] as const);
/** A wobbly line from a to b. */
const scribble = (a: ScreenPoint, b: ScreenPoint): ScreenPoint[] => Array.from({ length: 21 }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / 20 + (i % 2 ? 3 : -3), a[1] + ((b[1] - a[1]) * i) / 20 + (i % 2 ? -3 : 3)] as const);

describe("readStroke", () => {
  it("tells a tap, a line and a loop apart", () => {
    expect(readStroke([[5, 5], [6, 6]]).shape).toBe("tap");
    expect(readStroke(scribble([0, 0], [100, 0])).shape).toBe("line");
    expect(readStroke(loop(50, 50, 30)).shape).toBe("loop");
    // Small rings and long thin loops are loops too.
    expect(readStroke(loop(50, 50, 8)).shape).toBe("loop");
    expect(readStroke(loop(50, 50, 12, 60)).shape).toBe("loop");
    expect(readStroke([]).outline).toEqual([]);
  });
  it("a loop covers its inside; a line, its neighbourhood", () => {
    expect(readStroke(loop(50, 50, 30)).near(50, 50)).toBe(true);
    expect(readStroke(loop(50, 50, 30)).near(50, 100)).toBe(false);
    expect(readStroke(scribble([0, 0], [100, 0])).near(50, 8)).toBe(true);
    expect(readStroke(scribble([0, 0], [100, 0])).near(50, 40)).toBe(false);
  });
});

describe("strokeSelect: what a mark selects by itself (window semantics)", () => {
  it("a line drawn along an edge selects that edge and nothing else", () => {
    const pick = strokeSelect([bb], scribble([10, 2], [90, -2]), { surfaceAt });
    expect(pick.shape).toBe("line");
    expect(pick.selected).toEqual(["edge:top"]);
    expect(pick.edges[0]).toMatchObject({ ref: "edge:top", length: 100, dir: [1, 0, 0] });
    expect(pick.edges[0].along).toBeGreaterThan(0.8);
  });

  it("a small loop on a face selects nothing: it marks a spot on the face", () => {
    const pick = strokeSelect([bb], loop(25, 70, 10), { surfaceAt });
    expect(pick.selected).toEqual([]);
    expect(pick.spot?.face).toBe("face:front");
    expect(pick.spot!.point[0]).toBeCloseTo(25, 0);
    expect(pick.spot!.point[1]).toBeCloseTo(70, 0);
    expect(pick.spot!.size).toBeCloseTo(20, 0);
  });

  it("a loop round a whole edge selects that edge, not its corners or its neighbours' ends", () => {
    const pick = strokeSelect([bb], loop(100, 50, 15, 62), { surfaceAt });
    expect(pick.shape).toBe("loop");
    expect(pick.selected).toEqual(["edge:right"]);
  });

  it("a loop round a corner selects the corner, and knows the edges that meet there", () => {
    const pick = strokeSelect([bb], loop(100, 0, 25), { surfaceAt });
    expect(pick.selected).toEqual(["vertex:tr"]);
    expect(pick.corners[0].ref).toBe("vertex:tr");
    expect(pick.corners[0].enclosed).toBe(true);
    expect([...pick.corners[0].edges].sort()).toEqual(["edge:right", "edge:top"]);
  });

  it("a loop round the whole part selects its edges and its face", () => {
    const pick = strokeSelect([bb], loop(50, 50, 80), { surfaceAt });
    expect([...pick.selected].sort()).toEqual(["edge:bottom", "edge:left", "edge:right", "edge:top", "face:front"]);
  });

  it("a tap selects the corner or edge right under it, and only a spot on a face", () => {
    expect(strokeSelect([bb], [[50, 98]], { surfaceAt }).selected).toEqual(["edge:bottom"]);
    expect(strokeSelect([bb], [[99, 1]], { surfaceAt }).selected).toEqual(["vertex:tr"]);
    const onFace = strokeSelect([bb], [[50, 50]], { surfaceAt });
    expect(onFace.selected).toEqual([]);
    expect(onFace.spot).toEqual({ face: "face:front", point: [50, 50, 0], normal: [0, 0, 1] });
  });

  it("of two edges a few pixels apart, a line selects the one drawn on", () => {
    // A wall: a second edge 5 px inside the top one, as on a shelled box.
    const wall: BoxBody = { ...bb, body: { ...body, edges: [...body.edges!, edge("edge:inner", 0, 5, 0, 100, 5, 0)] } };
    expect(strokeSelect([wall], [[10, -1], [50, 0], [90, -1]], { surfaceAt }).selected).toEqual(["edge:top"]);
    expect(strokeSelect([wall], [[10, 6], [50, 5], [90, 6]], { surfaceAt }).selected).toEqual(["edge:inner"]);
  });

  it("a short line on a long edge selects that edge, not a short one nearby", () => {
    const withStub: BoxBody = { ...bb, body: { ...body, edges: [...body.edges!, edge("edge:stub", 48, 8, 0, 58, 8, 0)] } };
    expect(strokeSelect([withStub], [[30, 1], [50, 0], [70, 1]], { surfaceAt }).selected).toEqual(["edge:top"]);
  });

  it("keeps edges near the mark as candidates, with how far they are", () => {
    // A small loop on the face 20 px above the bottom edge.
    const pick = strokeSelect([bb], loop(50, 80, 8), { surfaceAt });
    expect(pick.selected).toEqual([]);
    expect(pick.edges.map((e) => e.ref)).toEqual(["edge:bottom"]);
    expect(pick.edges[0].gap).toBeCloseTo(20, 0);
    expect(pick.edges[0].inside).toBe(0);
  });

  it("returns nothing for a mark on empty space", () => {
    const pick = strokeSelect([bb], loop(300, 300, 20), { surfaceAt });
    expect(pick).toMatchObject({ selected: [], edges: [], corners: [], faces: [] });
    expect(pick.spot).toBeUndefined();
  });
});

describe("strokeSelect: hidden edges", () => {
  it("leaves out edges and corners hidden behind the part", () => {
    const pick = strokeSelect([bb], loop(100, 0, 25), { surfaceAt, hidden: (_b, x) => x < 99.5 });
    expect(pick.edges.map((e) => e.ref)).not.toContain("edge:top");
    expect(pick.edges.map((e) => e.ref)).toContain("edge:right");
    expect(pick.selected).toEqual(["vertex:tr"]);
  });

  it("asks at the pixel each point really projects to", () => {
    // Perspective along x: screen x is not linear in body x, so halfway on screen is not halfway in space.
    const persp: BoxBody = { ...bb, project: (x, y) => [100 * Math.sqrt(x / 100), y] };
    const asked: number[] = [];
    const pick = strokeSelect([persp], [[10, 1], [50, 0], [90, 1]], {
      surfaceAt,
      hidden: (_b, x, _y, _z, sx) => {
        asked.push(Math.abs(sx - 100 * Math.sqrt(x / 100)));
        return false;
      },
    });
    expect(pick.selected).toEqual(["edge:top"]);
    expect(asked.length).toBeGreaterThan(0);
    expect(Math.max(...asked)).toBeLessThan(1e-6);
  });

  it("keeps an edge that is hidden at one place but visible at others", () => {
    let n = 0;
    expect(strokeSelect([bb], [[10, 1], [50, 0], [90, 1]], { surfaceAt, hidden: () => n++ === 0 }).selected).toEqual(["edge:top"]);
  });
});

describe("strokeSelect: the spot", () => {
  it("says how thick the material is under the mark, straight in from the surface", () => {
    const asked: [number[], number[]][] = [];
    const pick = strokeSelect([bb], loop(30, 60, 10), { surfaceAt, thicknessAt: (p, n) => (asked.push([[...p], [...n]]), 3) });
    expect(pick.spot!.thickness).toBe(3);
    // Asked at the middle of the mark, with the face's outward normal.
    expect(asked[0][0][0]).toBeCloseTo(30, 0);
    expect(asked[0][1]).toEqual([0, 0, 1]);
    // Unknown stays unknown.
    expect(strokeSelect([bb], loop(30, 60, 10), { surfaceAt, thicknessAt: () => null }).spot!.thickness).toBeUndefined();
  });

  it("a line's spot runs from where it starts to where it ends", () => {
    const slot = strokeSelect([bb], scribble([20, 50], [80, 50]), { surfaceAt });
    expect(slot.selected).toEqual([]);
    expect(slot.spot!.size).toBeGreaterThan(55);
    expect(slot.spot!.from![0]).toBeLessThan(25);
    expect(slot.spot!.to![0]).toBeGreaterThan(75);
  });
});
