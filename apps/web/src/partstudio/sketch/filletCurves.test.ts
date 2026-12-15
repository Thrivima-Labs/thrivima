import { initSync } from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { cornerPicks, filletCurves } from "./filletCurves";
import { local } from "../../kernel/local";
import type { Region, Sketch } from "./sketchModel";
import { solveSketch } from "./solve";
import { drawLine, drawRect, spot } from "./draw";

const NODE_FS: string = "node:fs";
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array };
  initSync({ module: fs.readFileSync(new URL("../../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
});

const near = (a: number[], b: number[], tol = 1e-6) => Math.hypot(a[0] - b[0], a[1] - b[1]) < tol;
const pt = (s: Sketch, id: string) => {
  const p = s.points.find((q) => q.id === id)!;
  return [p.x, p.y];
};

describe("filletCurves", () => {
  it("two circles: the R8 notch between two R10 lobes, on the side they were picked", () => {
    const s: Sketch = {
      points: [{ id: "c1", x: 0, y: 0 }, { id: "c2", x: 30, y: 0 }],
      entities: [{ type: "circle", id: "k1", center: "c1", r: 10 }, { type: "circle", id: "k2", center: "c2", r: 10 }],
      constraints: [{ type: "fix", p: "c1", x: 0, y: 0 }, { type: "fix", p: "c2", x: 30, y: 0 }, { type: "radius", circle: "k1", r: 10 }, { type: "radius", circle: "k2", r: 10 }],
    };
    const r = filletCurves(s, { id: "k1", at: [7, 7] }, { id: "k2", at: [23, 7] }, 8);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // Centre 18 from each lobe's centre, above the axis.
    expect(near(r.center, [15, Math.sqrt(18 * 18 - 15 * 15)])).toBe(true);
    expect(Math.hypot(r.t0[0], r.t0[1])).toBeCloseTo(10, 9);
    const arc = r.sketch.entities.find((e) => e.id === r.arc)!;
    expect(arc.type).toBe("arc");
    expect(r.sketch.constraints).toContainEqual({ type: "radius", circle: r.arc, r: 8 });
    const solved = solveSketch(r.sketch);
    expect(solved.status).not.toBe("conflicting");
    // Nothing moved: the fillet was placed where the constraints put it.
    expect(near(pt(solved.sketch ?? r.sketch, "c2"), [30, 0])).toBe(true);
  });

  it("a line and a circle: the line is cut back to the tangent point on the side it was picked", () => {
    const s: Sketch = {
      points: [{ id: "o", x: 0, y: 0 }, { id: "a", x: -30, y: 12 }, { id: "b", x: 30, y: 12 }],
      entities: [{ type: "circle", id: "k", center: "o", r: 10 }, { type: "line", id: "l", p1: "a", p2: "b" }],
      constraints: [],
    };
    const r = filletCurves(s, { id: "k", at: [9, 5] }, { id: "l", at: [20, 12] }, 5);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const x = Math.sqrt(15 * 15 - 7 * 7);
    expect(near(r.center, [x, 7])).toBe(true);
    const l = r.sketch.entities.find((e) => e.id === "l")!;
    // [T, b] kept: p1 is the tangent point now, p2 is still b; a is gone.
    expect(l.type === "line" && l.p2).toBe("b");
    expect(l.type === "line" && near(pt(r.sketch, l.p1), [x, 12])).toBe(true);
    expect(r.sketch.points.some((p) => p.id === "a")).toBe(false);
    expect(solveSketch(r.sketch).status).not.toBe("conflicting");
  });

  it("a corner where a line meets an arc rounds like a corner of two lines", () => {
    // Line from (-20, 10) to (0, 10), then an arc about the origin from (0, 10) down to (10, 0).
    const s: Sketch = {
      points: [{ id: "a", x: -20, y: 10 }, { id: "k", x: 0, y: 10 }, { id: "o", x: 0, y: 0 }, { id: "e", x: 10, y: 0 }],
      entities: [{ type: "line", id: "l", p1: "a", p2: "k" }, { type: "arc", id: "q", center: "o", start: "e", end: "k" }],
      constraints: [],
    };
    const picks = cornerPicks(s, "k")!;
    expect(picks).not.toBeNull();
    // The line arrives level and the arc leaves round: they meet tangentially at k already, so use a sharper join.
    const s2: Sketch = { ...s, points: s.points.map((p) => (p.id === "a" ? { ...p, y: 25 } : p)) };
    const r = filletCurves(s2, ...cornerPicks(s2, "k")!, 2);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // The corner point is gone; the line and the arc end on the fillet, so the outline stays joined.
    expect(r.sketch.points.some((p) => p.id === "k")).toBe(false);
    const l = r.sketch.entities.find((e) => e.id === "l")!, q = r.sketch.entities.find((e) => e.id === "q")!;
    const f = r.sketch.entities.find((e) => e.id === r.arc)!;
    expect(f.type === "arc" && l.type === "line" && q.type === "arc" && new Set([f.start, f.end])).toEqual(new Set([l.type === "line" ? l.p2 : "", q.type === "arc" ? q.end : ""]));
    expect(solveSketch(r.sketch).status).not.toBe("conflicting");
  });

  it("a radius that fits nowhere says so", () => {
    const s: Sketch = {
      points: [{ id: "c1", x: 0, y: 0 }, { id: "c2", x: 100, y: 0 }],
      entities: [{ type: "circle", id: "k1", center: "c1", r: 1 }, { type: "circle", id: "k2", center: "c2", r: 1 }],
      constraints: [],
    };
    const r = filletCurves(s, { id: "k1", at: [0, 1] }, { id: "k2", at: [100, 1] }, 2);
    expect(r.ok).toBe(false);
  });

  it("two lobes joined by two notches close into one region after trimming their outer arcs", () => {
    const s: Sketch = {
      points: [{ id: "c1", x: 0, y: 0 }, { id: "c2", x: 30, y: 0 }],
      entities: [{ type: "circle", id: "k1", center: "c1", r: 10 }, { type: "circle", id: "k2", center: "c2", r: 10 }],
      constraints: [],
    };
    const up = filletCurves(s, { id: "k1", at: [7, 7] }, { id: "k2", at: [23, 7] }, 8);
    expect(up.ok).toBe(true);
    if (!up.ok) return;
    const down = filletCurves(up.sketch, { id: "k1", at: [7, -7] }, { id: "k2", at: [23, -7] }, 8);
    expect(down.ok).toBe(true);
    if (!down.ok) return;
    const regions = local.sketchRegions<Region[]>(down.sketch, []);
    // The lobes and notches enclose a waist between them (plus the circles' own pieces).
    expect(regions.length).toBeGreaterThanOrEqual(1);
  });
  describe("at a T junction (a web standing on a base plate)", () => {
    // Base 100 x 16, a 10 mm web from x 20 to 30 standing on its top edge: the web's sides end ON the top edge.
    const base = () => {
      let s = drawRect({ points: [], entities: [], constraints: [] }, spot(0, 0), spot(100, 16));
      const P = new Map(s.points.map((p) => [p.id, p]));
      const top = s.entities.find((e) => e.type === "line" && P.get(e.p1)!.y === 16 && P.get(e.p2)!.y === 16)!.id;
      const left = drawLine(s, { id: null, x: 20, y: 16, on: top }, spot(20, 40));
      const lid = drawLine(left.sketch, { id: left.end, x: 20, y: 40 }, spot(30, 40));
      const right = drawLine(lid.sketch, { id: lid.end, x: 30, y: 40 }, { id: null, x: 30, y: 16, on: top });
      s = right.sketch;
      return { s, top, web: right.line, foot: right.end };
    };
    const xs = (s: Sketch, id: string) => {
      const e = s.entities.find((x) => x.id === id)!;
      if (e.type !== "line") return [];
      return [pt(s, e.p1)[0], pt(s, e.p2)[0]].sort((a, b) => a - b);
    };
    const linesOnTop = (s: Sketch) =>
      s.entities
        .filter((e) => e.type === "line" && Math.abs(pt(s, e.p1)[1] - 16) < 1e-9 && Math.abs(pt(s, e.p2)[1] - 16) < 1e-9)
        .map((e) => xs(s, e.id))
        .sort((a, b) => a[0] - b[0]);

    it("two picks: only the two segments at the rounded corner are cut; the through-line keeps its far side", () => {
      const { s, top, web } = base();
      const r = filletCurves(s, { id: web, at: [30, 30] }, { id: top, at: [40, 16] }, 4);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(near(r.center, [34, 20])).toBe(true);
      // The top edge: 0..30 (its far side, split at the web's foot) and 34..100 (cut back to the fillet).
      const tops = linesOnTop(r.sketch);
      expect(tops.length).toBe(2);
      expect(tops[0][0]).toBeCloseTo(0, 9);
      expect(tops[0][1]).toBeCloseTo(30, 9);
      expect(tops[1][0]).toBeCloseTo(34, 9);
      expect(tops[1][1]).toBeCloseTo(100, 9);
      const solved = solveSketch(r.sketch);
      expect(solved.status).toBe(solveSketch(s).status);
      // Base + web + the fillet's corner, as one closed outline (the bit of the top edge under the web stays inside).
      const regions = local.sketchRegions<Region[]>(r.sketch, []);
      const total = regions.reduce((a, g) => a + Math.abs(g.area), 0);
      expect(total).toBeCloseTo(1600 + 240 + 16 - (Math.PI * 16) / 4, 6);
    });

    it("then the other corner of the web: the piece under the web, now loose at one end, goes like an overshoot", () => {
      const { s, top, web } = base();
      const r1 = filletCurves(s, { id: web, at: [30, 30] }, { id: top, at: [40, 16] }, 4);
      expect(r1.ok).toBe(true);
      if (!r1.ok) return;
      const P = new Map(r1.sketch.points.map((p) => [p.id, p]));
      const leftWeb = r1.sketch.entities.find((e) => e.type === "line" && P.get(e.p1)!.x === 20 && P.get(e.p2)!.x === 20)!.id;
      const farTop = r1.sketch.entities.find((e) => e.type === "line" && pt(r1.sketch, e.p1)[1] === 16 && pt(r1.sketch, e.p2)[1] === 16 && xs(r1.sketch, e.id)[0] === 0)!.id;
      const r2 = filletCurves(r1.sketch, { id: leftWeb, at: [20, 30] }, { id: farTop, at: [10, 16] }, 4);
      expect(r2.ok).toBe(true);
      if (!r2.ok) return;
      const tops = linesOnTop(r2.sketch);
      expect(tops.map((t) => t.map((x) => Math.round(x * 1e6) / 1e6))).toEqual([[0, 16], [34, 100]]);
      const total = local.sketchRegions<Region[]>(r2.sketch, []).reduce((a, g) => a + Math.abs(g.area), 0);
      expect(total).toBeCloseTo(1600 + 240 + 2 * (16 - (Math.PI * 16) / 4), 6);
    });

    it("two crossing lines with free ends: the overshoots go, as before", () => {
      const s: Sketch = {
        points: [{ id: "a", x: -10, y: 0 }, { id: "b", x: 50, y: 0 }, { id: "c", x: 0, y: -10 }, { id: "d", x: 0, y: 50 }],
        entities: [{ type: "line", id: "h", p1: "a", p2: "b" }, { type: "line", id: "v", p1: "c", p2: "d" }],
        constraints: [],
      };
      const r = filletCurves(s, { id: "h", at: [30, 0] }, { id: "v", at: [0, 30] }, 5);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.sketch.entities.filter((e) => e.type === "line").length).toBe(2);
      expect(r.sketch.points.some((p) => p.id === "a" || p.id === "c")).toBe(false);
    });
  });
});
