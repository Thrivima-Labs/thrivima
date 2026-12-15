import { beforeAll, describe, expect, it } from "vitest";
import { drawLine, spot } from "../draw";
import { emptySketch } from "../sketchModel";
import { ADVANCED_DRAWING, ADVANCED_TOOLS } from "./defs";
import { clickPreview, clickSpec, DEFAULT_OPTIONS, isClickTool, type ClickTool } from "./clickTools";
import { loadSolver, solve } from "./testSolver";

beforeAll(loadSolver);

describe("click tools", () => {
  it("every drawing tool has a spec, a hint for each step and typed fields", () => {
    for (const t of ADVANCED_DRAWING) {
      expect(isClickTool(t)).toBe(true);
      const spec = clickSpec(t)!;
      // An open tool (Spline) takes any number of clicks: its first few hints.
      for (let n = 0; n < Math.min(spec.steps, 4); n++) expect(spec.hint(n, DEFAULT_OPTIONS).length).toBeGreaterThan(5);
      expect(spec.typed(1).length + spec.typed(2).length).toBeGreaterThan(0);
    }
    for (const d of ADVANCED_TOOLS) expect(d.description.length > 10 && d.shortcut.length > 0 && !!d.icon).toBe(true);
    // No two tools share a shortcut.
    const keys = ADVANCED_TOOLS.map((d) => d.shortcut);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("typed values place the next click: a 3-point rectangle's edge length and angle, then its width", () => {
    const spec = clickSpec("rect-3pt")!;
    const one = spec.next([spot(0, 0)], [5, 5], { length: 20, angle: 90 }, DEFAULT_OPTIONS);
    expect("at" in one && one.at[0]).toBeCloseTo(0, 9);
    expect("at" in one && one.at[1]).toBeCloseTo(20, 9);
    const two = spec.next([spot(0, 0), spot(20, 0)], [10, 5], { width: 8 }, DEFAULT_OPTIONS);
    expect("at" in two && two.at).toEqual([20, 8]);
    expect(spec.next([spot(0, 0), spot(20, 0)], [10, 5], {}, DEFAULT_OPTIONS)).toHaveProperty("error");
  });

  it("2db-02: a 3-point arc with a typed radius of half the chord bulges to the pointer's side", () => {
    const spec = clickSpec("arc-3pt")!;
    const c = [spot(0, 0), spot(0, 10)];
    for (const [px, sx] of [[5, 1], [-5, -1]] as const) {
      const r = spec.next(c, [px, 5], { radius: 5 }, DEFAULT_OPTIONS);
      expect("at" in r && r.at[0]).toBeCloseTo(5 * sx, 9);
      expect("at" in r && r.at[1]).toBeCloseTo(5, 9);
    }
    // Larger radii already followed the pointer.
    const big = spec.next(c, [-5, 5], { radius: 8 }, DEFAULT_OPTIONS);
    expect("at" in big && big.at[0]).toBeLessThan(0);
  });

  it("every shape a full set of clicks makes solves without redundancy", () => {
    const cases: [ClickTool, [number, number][]][] = [
      ["rect-center", [[0, 0], [10, 6]]],
      // feat/sketch-depth
      ["circle-2pt", [[0, 0], [10, 0]]],
      ["circle-3pt", [[0, 0], [10, 0], [5, 6]]],
      ["rect-rounded", [[0, 0], [30, 20]]],
      ["rect-edge", [[0, 0], [10, 3], [0, 12]]],
      ["slot-center", [[0, 0], [12, 4], [12, 8]]],
      ["slot-arc3", [[20, 0], [0, 20], [14.142, 14.142], [16, 16]]],
      ["polygon-edge", [[0, 0], [10, 2]]],
      ["conic", [[0, 0], [40, 0], [20, 15]]],
      ["rect-3pt", [[0, 0], [20, 5], [15, 20]]],
      ["arc-3pt", [[0, 0], [20, 0], [10, 6]]],
      ["slot", [[0, 0], [30, 8], [30, 12]]],
      ["slot-overall", [[0, 0], [40, 0], [20, 4]]],
      ["slot-arc", [[0, 0], [30, 0], [0, 30], [34, 0]]],
      ["polygon", [[0, 0], [10, 0]]],
      ["ellipse", [[0, 0], [20, 3], [4, 9]]],
      ["arc-ellipse", [[0, 0], [20, 0], [5, 9], [-15, 4]]],
    ];
    for (const [t, pts] of cases) {
      const spec = clickSpec(t)!;
      expect(pts).toHaveLength(spec.steps);
      const clicks = pts.slice(0, -1).map(([x, y]) => spot(x, y));
      const r = spec.make(emptySketch(), clicks, pts.at(-1)!, {}, DEFAULT_OPTIONS);
      if ("error" in r) throw new Error(`${t}: ${r.error}`);
      const res = solve(r.sketch);
      expect([t, res.status]).not.toEqual([t, "redundant"]);
      expect(res.status).not.toBe("conflicting");
      // The rubber band before the last click is the same shape.
      const pre = clickPreview(t, emptySketch(), clicks, pts.at(-1)!, {}, DEFAULT_OPTIONS);
      expect(pre.length).toBeGreaterThan(0);
    }
  });

  it("the tangent arc needs the end of a curve, and previews on the real sketch", () => {
    const spec = clickSpec("arc-tangent")!;
    const s = drawLine(emptySketch(), spot(0, 0), spot(20, 0)).sketch;
    expect(spec.first!(s, spot(5, 5))).toMatch(/end of a line or arc/);
    expect(spec.first!(s, { id: "p2", x: 20, y: 0 })).toBeNull();
    const pre = clickPreview("arc-tangent", s, [{ id: "p2", x: 20, y: 0 }], [30, 10], {}, DEFAULT_OPTIONS);
    expect(pre).toHaveLength(1);
    const read = spec.readout([{ id: "p2", x: 20, y: 0 }], [30, 10], DEFAULT_OPTIONS, s);
    expect(read.map((f) => f.key)).toEqual(["radius", "sweep"]);
  });

  it("polygon options: sides and circumscribed", () => {
    const spec = clickSpec("polygon")!;
    const r = spec.make(emptySketch(), [spot(0, 0)], [10, 0], {}, { ...DEFAULT_OPTIONS, sides: 8, circumscribed: true });
    if ("error" in r) throw new Error(r.error);
    expect(r.sketch.entities.filter((e) => e.type === "line")).toHaveLength(8);
    expect(spec.hint(0, { ...DEFAULT_OPTIONS, sides: 8, circumscribed: true })).toMatch(/8 sides/);
  });
});
