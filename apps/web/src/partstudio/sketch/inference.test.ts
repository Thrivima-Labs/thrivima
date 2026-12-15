import { describe, expect, it } from "vitest";
import { boxHits, infer, SNAP_LABELS, type SnapKind } from "./inference";
import { emptySketch, type Sketch } from "./sketchModel";

const lineSketch = (): Sketch => ({
  points: [
    { id: "p1", x: 0, y: 0 },
    { id: "p2", x: 40, y: 0 },
    { id: "p3", x: 40, y: 20 },
  ],
  entities: [
    { type: "line", id: "l1", p1: "p1", p2: "p2" },
    { type: "line", id: "l2", p1: "p2", p2: "p3" },
  ],
  constraints: [],
});

const r = 8;

describe("infer", () => {
  it("snaps to an endpoint inside the pick radius", () => {
    const s = infer(lineSketch(), [2, 1], { snapRadius: r });
    expect(s.snap?.kind).toBe("end");
    expect(s.snap?.id).toBe("p1");
    expect(s.at).toEqual([0, 0]);
  });

  it("snaps to the origin when nothing else is closer", () => {
    const s = infer(emptySketch(), [3, -4], { snapRadius: r });
    expect(s.snap?.kind).toBe("origin");
    expect(s.at).toEqual([0, 0]);
  });

  it("snaps to projected model vertices", () => {
    const s = infer(emptySketch(), [21, 1], {
      snapRadius: r,
      references: { vertices: [{ at: [20, 0] }], edges: [] },
    });
    expect(s.snap?.kind).toBe("end");
    expect(s.at).toEqual([20, 0]);
    expect(s.snap?.id).toBeUndefined();
  });

  it("snaps to a line midpoint", () => {
    const s = infer(lineSketch(), [20, 1], { snapRadius: r });
    expect(s.snap?.kind).toBe("mid");
    expect(s.snap?.midOf).toBe("l1");
    expect(s.at).toEqual([20, 0]);
  });

  it("infers horizontal from the last click and draws a guide", () => {
    const s = infer(emptySketch(), [50, 2], { from: [10, 0], snapRadius: r });
    expect(s.snap?.kind).toBe("horizontal");
    expect(s.at[1]).toBe(0);
    expect(s.at[0]).toBeCloseTo(50);
    expect(s.guides.some((g) => g[0][1] === 0 && g[1][1] === 0)).toBe(true);
  });

  it("infers vertical from the last click", () => {
    const s = infer(emptySketch(), [11, 40], { from: [10, 0], snapRadius: r });
    expect(s.snap?.kind).toBe("vertical");
    expect(s.at[0]).toBe(10);
    expect(s.at[1]).toBeCloseTo(40);
  });

  it("meets a horizontal from the last click with another point's x", () => {
    const s = infer(lineSketch(), [41, 10], { from: [0, 10], snapRadius: r });
    expect(s.at[0]).toBe(40);
    expect(s.at[1]).toBe(10);
    expect(["align", "vertical", "horizontal", "mid"]).toContain(s.snap?.kind);
    expect(s.guides.length).toBeGreaterThanOrEqual(1);
  });

  it("holding Shift turns snapping off", () => {
    const s = infer(lineSketch(), [2, 1], { snapRadius: r, shift: true });
    expect(s.snap).toBeNull();
    expect(s.at).toEqual([2, 1]);
    expect(s.guides).toEqual([]);
  });

  it("snaps to the Y axis (x = 0) away from the origin", () => {
    const s = infer(emptySketch(), [2, 40], { snapRadius: r });
    expect(s.snap?.kind).toBe("axis");
    expect(s.at[0]).toBe(0);
    expect(s.at[1]).toBeCloseTo(40);
  });

  it("labels every snap kind", () => {
    const kinds: SnapKind[] = ["end", "mid", "center", "origin", "quad", "axis", "horizontal", "vertical", "align"];
    for (const k of kinds) expect(SNAP_LABELS[k].length).toBeGreaterThan(2);
  });
});

describe("boxHits", () => {
  it("window-selects only geometry fully inside the box", () => {
    const ids = boxHits(lineSketch(), [-1, -1], [41, 1], "window");
    expect(ids.sort()).toEqual(["l1", "p1", "p2"]);
  });

  it("crossing-selects lines that only touch the box", () => {
    const ids = boxHits(lineSketch(), [10, -5], [30, 5], "crossing");
    expect(ids).toContain("l1");
    expect(ids).not.toContain("l2");
    expect(ids).not.toContain("p1");
    expect(ids).not.toContain("p2");
  });
});
