/**
 * Tangent blends through the real gc-sketch solver and region finder: tangent
 * lines, curve fillets at corners, Trim to blend, and the corner fillets the
 * book exercises needed (a corner on the origin, two radii that use up an edge).
 */
import { initSync } from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { local } from "../../kernel/local";
import { tangentLine, trimToBlends } from "./blend";
import { cornerPicks, filletCurves } from "./filletCurves";
import { REF_CONSTRUCTION, withRefs } from "./refs";
import { constraintRefs, entityPoints, pointMap, type Region, type Sketch } from "./sketchModel";
import { filletCorner, filletPointFor } from "./sketchOps";
import { solveSketch } from "./solve";
import { finishEdit } from "./tools/meta";
import { tangentCircle, tangentCircleGeometry } from "./tools/shapes2";

const NODE_FS: string = "node:fs";
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array };
  initSync({ module: fs.readFileSync(new URL("../../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
});

type P = [number, number];
const xy = (s: Sketch, id: string): P => {
  const p = pointMap(s).get(id)!;
  return [p.x, p.y];
};
const near = (a: P, b: P, tol = 1e-6) => Math.hypot(a[0] - b[0], a[1] - b[1]) < tol;
/** Regions as the session finds them: hidden helpers (tangency.ts radius lines) are construction. */
const regions = (s: Sketch, cons: string[] = []) => {
  const f = finishEdit(s, s, cons);
  return local.sketchRegions<Region[]>(f.sketch, [...f.construction]);
};
const dangling = (s: Sketch) => {
  const alive = new Set([...s.points.map((p) => p.id), ...s.entities.map((e) => e.id)]);
  return [...s.entities.flatMap(entityPoints), ...s.constraints.flatMap(constraintRefs)].filter((r) => !alive.has(r));
};
/** The region finder's own areas. */
const areaOf = (rs: Region[]) => rs.map((r) => (r as Region & { area?: number }).area ?? 0);

const twoBosses = (): Sketch => ({
  points: [{ id: "c1", x: 0, y: 0 }, { id: "c2", x: 60, y: 0 }],
  entities: [{ type: "circle", id: "k1", center: "c1", r: 15 }, { type: "circle", id: "k2", center: "c2", r: 10 }],
  constraints: [{ type: "fix", p: "c1", x: 0, y: 0 }, { type: "fix", p: "c2", x: 60, y: 0 }, { type: "radius", circle: "k1", r: 15 }, { type: "radius", circle: "k2", r: 10 }],
});

describe("tangentLine", () => {
  it("two circles: the outer tangent on the picked side, tangent and on both, solving in place", () => {
    const r = tangentLine(twoBosses(), { id: "k1", at: [0, 16] }, { kind: "curve", pick: { id: "k2", at: [60, 11] } });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // Outer tangent above: both contacts above the axis, the line touching each circle once.
    expect(r.t0[1]).toBeGreaterThan(0);
    expect(r.t1[1]).toBeGreaterThan(0);
    expect(Math.hypot(...r.t0)).toBeCloseTo(15, 9);
    expect(Math.hypot(r.t1[0] - 60, r.t1[1])).toBeCloseTo(10, 9);
    const solved = solveSketch(r.sketch);
    expect(solved.status).not.toBe("conflicting");
    // The tangent survives the solve: the contact did not move.
    const line = r.sketch.entities.find((e) => e.id === r.line)!;
    expect(line.type === "line" && near(xy(solved.sketch ?? r.sketch, line.p1), r.t0, 1e-6)).toBe(true);
    expect(dangling(r.sketch)).toEqual([]);
  });

  it("two circles: a pick on the other side of the second gives the crossing tangent", () => {
    const r = tangentLine(twoBosses(), { id: "k1", at: [0, 16] }, { kind: "curve", pick: { id: "k2", at: [60, -11] } });
    expect(r.ok && r.t0[1] > 0 && r.t1[1] < 0).toBe(true);
  });

  it("a point and a circle: the tangent from the point nearest the pick", () => {
    const s: Sketch = { ...twoBosses(), points: [...twoBosses().points, { id: "q", x: -40, y: 0 }] };
    const r = tangentLine(s, { id: "k1", at: [0, -16] }, { kind: "point", id: "q", at: [-40, 0] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.t0[1]).toBeLessThan(0);
    const line = r.sketch.entities.find((e) => e.id === r.line)!;
    expect(line.type === "line" && line.p2).toBe("q");
    // Tangent: the radius to the contact is square to the line.
    const v: P = [r.t0[0] - -40, r.t0[1]];
    expect(Math.abs(v[0] * r.t0[0] + v[1] * r.t0[1])).toBeLessThan(1e-9);
    expect(solveSketch(r.sketch).status).not.toBe("conflicting");
  });

  it("Trim to blend: two bosses and two outer tangents make one closed outline", () => {
    const a = tangentLine(twoBosses(), { id: "k1", at: [0, 16] }, { kind: "curve", pick: { id: "k2", at: [60, 11] } }, { trim: true });
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    // One blend each: the circles stay whole.
    expect(a.sketch.entities.filter((e) => e.type === "circle").length).toBe(2);
    const b = tangentLine(a.sketch, { id: "k1", at: [0, -16] }, { kind: "curve", pick: { id: "k2", at: [60, -11] } }, { trim: true });
    expect(b.ok).toBe(true);
    if (!b.ok) return;
    const s = b.sketch;
    // Each boss is now the arc the outline runs round: the far side, more than half a turn.
    const k1 = s.entities.find((e) => e.id === "k1")!, k2 = s.entities.find((e) => e.id === "k2")!;
    expect(k1.type).toBe("arc");
    expect(k2.type).toBe("arc");
    if (k1.type !== "arc" || k2.type !== "arc") return;
    const mid = (k: typeof k1, c: P): number => {
      const a0 = Math.atan2(xy(s, k.start)[1] - c[1], xy(s, k.start)[0] - c[0]);
      let a1 = Math.atan2(xy(s, k.end)[1] - c[1], xy(s, k.end)[0] - c[0]);
      if (a1 <= a0) a1 += 2 * Math.PI;
      return Math.cos((a0 + a1) / 2);
    };
    expect(mid(k1, [0, 0])).toBeLessThan(-0.99);
    expect(mid(k2, [60, 0])).toBeGreaterThan(0.99);
    expect(dangling(s)).toEqual([]);
    expect(solveSketch(s).status).not.toBe("conflicting");
    expect(regions(s).length).toBe(1);
  });
});

describe("filletCurves: Trim to blend", () => {
  it("circle, circle, fillet, fillet: the waisted outline of two bosses joined by R60 notches", () => {
    // R60 notches: their centres sit 65.8 off the axis, so the waist between them is 11.6 wide.
    const up = filletCurves(twoBosses(), { id: "k1", at: [7, 13] }, { id: "k2", at: [57, 9] }, 60, { trim: true });
    expect(up.ok).toBe(true);
    if (!up.ok) return;
    const down = filletCurves(up.sketch, { id: "k1", at: [7, -13] }, { id: "k2", at: [57, -9] }, 60, { trim: true });
    expect(down.ok).toBe(true);
    if (!down.ok) return;
    const s = down.sketch;
    expect(s.entities.filter((e) => e.type === "circle").length).toBe(0);
    expect(s.entities.filter((e) => e.type === "arc").length).toBe(4);
    expect(dangling(s)).toEqual([]);
    expect(solveSketch(s).status).not.toBe("conflicting");
    const rs = regions(s);
    expect(rs.length).toBe(1);
    // Both discs (nearly whole) plus the waist between them.
    const area = areaOf(rs)[0];
    if (area) expect(area).toBeGreaterThan(Math.PI * (15 * 15 + 10 * 10));
  });

  it("a convex blend round both bosses (a belt) trims the near sides", () => {
    // Picked on the outer shoulders, where a belt touches (a notch would touch on the inner ones).
    const up = filletCurves(twoBosses(), { id: "k1", at: [-8, 13] }, { id: "k2", at: [66, 8] }, 80, { trim: true });
    expect(up.ok).toBe(true);
    if (!up.ok) return;
    // The R80 arc wraps both from above: its centre is below.
    expect(up.center[1]).toBeLessThan(0);
    const down = filletCurves(up.sketch, { id: "k1", at: [-8, -13] }, { id: "k2", at: [66, -8] }, 80, { trim: true });
    expect(down.ok).toBe(true);
    if (!down.ok) return;
    expect(regions(down.sketch).length).toBe(1);
  });

  it("without Trim to blend the circles stay whole", () => {
    const up = filletCurves(twoBosses(), { id: "k1", at: [10, 12] }, { id: "k2", at: [52, 7] }, 20);
    const down = up.ok ? filletCurves(up.sketch, { id: "k1", at: [10, -12] }, { id: "k2", at: [52, -7] }, 20) : up;
    expect(down.ok && down.sketch.entities.filter((e) => e.type === "circle").length).toBe(2);
  });

  it("trimToBlends leaves a circle with one blend alone", () => {
    const up = filletCurves(twoBosses(), { id: "k1", at: [10, 12] }, { id: "k2", at: [52, 7] }, 20);
    expect(up.ok).toBe(true);
    if (!up.ok) return;
    expect(trimToBlends(up.sketch, "k1")).toBe(up.sketch);
  });
});

describe("filletCurves at a corner (2d-d-02)", () => {
  it("line–arc corner: the line keeps its far side, the profile stays closed", () => {
    // 2D-39: line (68.5, -37)-(112.5, -37), arc R156.5 about (225, -37) leaving the corner downwards, R15.
    const c: P = [225, -37], R = 156.5;
    const end: P = [c[0] + R * Math.cos((225 * Math.PI) / 180), c[1] + R * Math.sin((225 * Math.PI) / 180)];
    const s: Sketch = {
      points: [{ id: "k", x: 68.5, y: -37 }, { id: "b", x: 112.5, y: -37 }, { id: "o", x: c[0], y: c[1] }, { id: "e", x: end[0], y: end[1] }],
      entities: [{ type: "line", id: "l", p1: "k", p2: "b" }, { type: "arc", id: "q", center: "o", start: "k", end: "e" }],
      constraints: [],
    };
    const picks = cornerPicks(s, "k")!;
    const r = filletCurves(s, ...picks, 15, { corner: "k" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(near(r.center, [84.297, -52], 1e-3)).toBe(true);
    const l = r.sketch.entities.find((e) => e.id === "l")!;
    expect(l.type === "line" && l.p2).toBe("b");
    expect(l.type === "line" && near(xy(r.sketch, l.p1), [84.297, -37], 1e-3)).toBe(true);
    const q = r.sketch.entities.find((e) => e.id === "q")!;
    expect(q.type === "arc" && q.end).toBe("e");
    expect(r.sketch.points.some((p) => p.id === "k")).toBe(false);
  });
});

describe("filletCorner (2d-d-07)", () => {
  /** A 40 × 30 rectangle with its first corner on the origin (typed from 0, 0). */
  const rectAtOrigin = (): Sketch =>
    withRefs({
      points: [{ id: "b", x: 40, y: 0 }, { id: "c", x: 40, y: 30 }, { id: "d", x: 0, y: 30 }],
      entities: [
        { type: "line", id: "l1", p1: "ref-o", p2: "b" },
        { type: "line", id: "l2", p1: "b", p2: "c" },
        { type: "line", id: "l3", p1: "c", p2: "d" },
        { type: "line", id: "l4", p1: "d", p2: "ref-o" },
      ],
      constraints: [{ type: "horizontal", line: "l1" }, { type: "vertical", line: "l2" }, { type: "horizontal", line: "l3" }, { type: "vertical", line: "l4" }],
    });

  it("a corner on the origin rounds; the origin stays the sharp corner", () => {
    const r = filletCorner(rectAtOrigin(), "ref-o", 5);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(dangling(r.sketch)).toEqual([]);
    const solved = solveSketch(r.sketch);
    expect(solved.status).not.toBe("conflicting");
    expect(regions(r.sketch, [...REF_CONSTRUCTION, ...r.construction]).length).toBe(1);
  });

  it("a click on the origin means a chain's own corner point there", () => {
    const s: Sketch = {
      points: [{ id: "a", x: 0, y: 0 }, { id: "b", x: 40, y: 0 }, { id: "d", x: 0, y: 30 }],
      entities: [{ type: "line", id: "l1", p1: "a", p2: "b" }, { type: "line", id: "l4", p1: "d", p2: "a" }],
      constraints: [],
    };
    expect(filletPointFor(s, "ref-o")).toBe("a");
    expect(filletPointFor(withRefs(s), "ref-o")).toBe("a");
    expect(filletPointFor(rectAtOrigin(), "ref-o")).toBe("ref-o");
  });

  it("R20 and R10 at the two ends of a 30 mm edge use it up and still make one outline", () => {
    const first = filletCorner(rectAtOrigin(), "b", 20);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = filletCorner(first.sketch, "c", 10);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    const cons = [...REF_CONSTRUCTION, ...first.construction, ...second.construction];
    expect(second.construction).toContain("l2");
    expect(dangling(second.sketch)).toEqual([]);
    expect(solveSketch(second.sketch).status).not.toBe("conflicting");
    expect(regions(second.sketch, cons).length).toBe(1);
    // A bit more than the edge still says how much fits.
    const over = filletCorner(first.sketch, "c", 10.5);
    expect(!over.ok && over.error).toMatch(/10 mm or less|10\.00 mm or less/);
  });
});

describe("tangent circle with a typed radius (3da-04)", () => {
  it("the side nearest the pointer, including round both", () => {
    // R80 round both bosses from above: its centre is 60 below the axis, its top passes y ≈ 19.7.
    const g = tangentCircleGeometry(twoBosses(), ["k1", "k2"], [24, 22], 80);
    expect("error" in g).toBe(false);
    if ("error" in g) return;
    expect(g.c[0]).toBeCloseTo(24.375, 6);
    expect(g.c[1]).toBeCloseTo(-Math.sqrt(65 * 65 - 24.375 * 24.375), 6);
    // The pointer above the notch side: the R80 notch, outside both.
    const n = tangentCircleGeometry(twoBosses(), ["k1", "k2"], [37, 8], 80);
    expect(!("error" in n) && n.c[1] > 80).toBe(true);
    const made = tangentCircle(twoBosses(), ["k1", "k2"], [24, 22], { radius: 80 });
    expect("error" in made).toBe(false);
    if (!("error" in made)) expect(solveSketch(made.sketch).status).not.toBe("conflicting");
  });
});
