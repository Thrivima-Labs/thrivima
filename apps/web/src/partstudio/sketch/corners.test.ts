/**
 * Corners the CAD book's exercises needed (survey slice 2d-c): a corner with a
 * construction diagonal or another feature's point on it still rounds, a
 * radius that uses up the room exactly is taken, two lines picked one by one
 * that meet at a corner round that corner, and the sketch Chamfer (2d-c-13).
 * Through the real gc-sketch solver and region finder.
 */
import { initSync } from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { local } from "../../kernel/local";
import { sharedEnd } from "./filletCurves";
import { constraintRefs, entityPoints, pointMap, type Region, type SConstraint, type Sketch, type SolveResult } from "./sketchModel";
import { chamferCorner, chamferLegs, cornerAt, filletCorner } from "./sketchOps";

const NODE_FS: string = "node:fs";
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array };
  initSync({ module: fs.readFileSync(new URL("../../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
});

type P = [number, number];
const solve = (s: Sketch) => local.sketchSolve<SolveResult>(s);
const regions = (s: Sketch, cons: string[]) => local.sketchRegions<Region[]>(s, cons);
const xy = (s: Sketch, id: string): P => {
  const p = pointMap(s).get(id)!;
  return [p.x, p.y];
};
const dangling = (s: Sketch) => {
  const alive = new Set([...s.points.map((p) => p.id), ...s.entities.map((e) => e.id)]);
  return [...s.entities.flatMap(entityPoints), ...s.constraints.flatMap(constraintRefs)].filter((r) => !alive.has(r));
};
const area = (rs: Region[]) => rs.reduce((a, r) => a + Math.abs((r as Region & { area?: number }).area ?? 0), 0);

/** A w × h rectangle from (x0, y0), corners a b c d counter-clockwise, sides l1…l4; `dims` adds a fix and two lengths. */
const rect = (w: number, h: number, x0 = 0, y0 = 0, dims = false): Sketch => ({
  points: [
    { id: "a", x: x0, y: y0 },
    { id: "b", x: x0 + w, y: y0 },
    { id: "c", x: x0 + w, y: y0 + h },
    { id: "d", x: x0, y: y0 + h },
  ],
  entities: [
    { type: "line", id: "l1", p1: "a", p2: "b" },
    { type: "line", id: "l2", p1: "b", p2: "c" },
    { type: "line", id: "l3", p1: "c", p2: "d" },
    { type: "line", id: "l4", p1: "d", p2: "a" },
  ],
  constraints: [
    { type: "horizontal", line: "l1" },
    { type: "vertical", line: "l2" },
    { type: "horizontal", line: "l3" },
    { type: "vertical", line: "l4" },
    ...(dims ? ([{ type: "fix", p: "a", x: x0, y: y0 }, { type: "length", line: "l1", d: w }, { type: "length", line: "l2", d: h }] as SConstraint[]) : []),
  ],
});

describe("corner fillet with other geometry at the corner (2d-c-08)", () => {
  /** A centre rectangle: its construction diagonals end in the corners. */
  const centreRect = (): { s: Sketch; cons: Set<string> } => {
    const s = rect(40, 20, -20, -10);
    s.entities.push({ type: "line", id: "g1", p1: "a", p2: "c" }, { type: "line", id: "g2", p1: "b", p2: "d" });
    return { s, cons: new Set(["g1", "g2"]) };
  };

  it("construction diagonals are not sides of the corner", () => {
    const { s, cons } = centreRect();
    expect("error" in cornerAt(s, "c")).toBe(true);
    const c = cornerAt(s, "c", cons);
    expect("error" in c).toBe(false);
    const f = filletCorner(s, "c", 5, cons);
    expect(f.ok).toBe(true);
    if (!f.ok) return;
    expect(dangling(f.sketch)).toEqual([]);
    // The diagonal still ends at the sharp corner, which stays on both sides' lines.
    expect(f.sketch.points.some((p) => p.id === "c")).toBe(true);
    const r = solve(f.sketch);
    expect(r.status).not.toBe("conflicting");
    expect(xy(r.sketch, "c")[0]).toBeCloseTo(20, 6);
    expect(xy(r.sketch, "c")[1]).toBeCloseTo(10, 6);
    expect(area(regions(r.sketch, [...cons]))).toBeCloseTo(800 - (25 - (Math.PI * 25) / 4), 3);
  });
});

describe("fillets on every corner of a dimensioned rectangle", () => {
  it("the construction lines that keep its sizes do not block the next corner", () => {
    let s = rect(60, 40, 0, 0, true);
    let cons: string[] = [];
    for (const p of ["a", "b", "c", "d"]) {
      const f = filletCorner(s, p, 5, new Set(cons));
      expect(f.ok, p).toBe(true);
      if (!f.ok) return;
      s = f.sketch;
      cons = [...cons, ...f.construction];
    }
    const r = solve(s);
    expect(r.status).not.toBe("conflicting");
    expect(area(regions(r.sketch, cons))).toBeCloseTo(2400 - 4 * (25 - (Math.PI * 25) / 4), 3);
  });
});

describe("a radius equal to the room left (2d-c-16)", () => {
  it("R2.5 on a corner whose short side is 2.5, also when typed coordinates leave a rounding hair", () => {
    // 12.1 + 2.5 is 14.6 in decimal but not in binary: the side measures 2.4999999999999982.
    for (const x0 of [0, 12.1]) {
      const s = rect(20, 2.5, x0, -1.3);
      const f = filletCorner(s, "c", 2.5);
      expect(f.ok, `x0 ${x0}`).toBe(true);
      if (!f.ok) continue;
      // The short side is used up: it stays as construction, and the arc starts at its far end.
      expect(f.construction).toContain("l2");
      expect(dangling(f.sketch)).toEqual([]);
      const r = solve(f.sketch);
      expect(r.status).not.toBe("conflicting");
      expect(regions(r.sketch, f.construction)).toHaveLength(1);
    }
    expect(filletCorner(rect(20, 2.5), "c", 2.51).ok).toBe(false);
  });
});

describe("two curves picked that meet at a corner (2d-c-09)", () => {
  it("names the corner they share, or none", () => {
    const s = rect(30, 20);
    expect(sharedEnd(s, "l1", "l2")).toBe("b");
    expect(sharedEnd(s, "l2", "l1")).toBe("b");
    expect(sharedEnd(s, "l1", "l3")).toBeNull();
    expect(sharedEnd(s, "l1", "l1")).toBeNull();
  });
});

describe("chamfer (2d-c-13)", () => {
  it("equal distances: a 3 × 3 chamfer on an 80 × 50 rectangle keeps its dimensions", () => {
    const s = rect(80, 50, 0, 0, true);
    const f = chamferCorner(s, "b", { mode: "equal", d: 3 });
    expect(f.ok).toBe(true);
    if (!f.ok) return;
    expect(dangling(f.sketch)).toEqual([]);
    const r = solve(f.sketch);
    expect(r.status).not.toBe("conflicting");
    expect(r.max_residual).toBeLessThan(1e-6);
    const bevel = r.sketch.entities.find((e) => e.id === f.line);
    expect(bevel?.type).toBe("line");
    if (bevel?.type !== "line") return;
    const ends = [xy(r.sketch, bevel.p1), xy(r.sketch, bevel.p2)].sort((u, v) => u[0] - v[0]);
    expect(ends[0][0]).toBeCloseTo(77, 6);
    expect(ends[0][1]).toBeCloseTo(0, 6);
    expect(ends[1][0]).toBeCloseTo(80, 6);
    expect(ends[1][1]).toBeCloseTo(3, 6);
    // The sharp corner stays where it was; the 80 and 50 still measure to it (construction lines).
    expect(xy(r.sketch, "b")[0]).toBeCloseTo(80, 9);
    expect(xy(r.sketch, "b")[1]).toBeCloseTo(0, 9);
    expect(f.construction).toHaveLength(2);
    expect(area(regions(r.sketch, f.construction))).toBeCloseTo(4000 - 4.5, 6);
    // Changing the chamfer's distance moves the bevel, not the rectangle.
    const bigger = { ...r.sketch, constraints: r.sketch.constraints.map((k) => (k.type === "distance" && Math.abs(k.d - 3) < 1e-9 ? { ...k, d: 5 } : k)) };
    const r2 = solve(bigger);
    expect(r2.status).not.toBe("conflicting");
    expect(area(regions(r2.sketch, f.construction))).toBeCloseTo(4000 - 12.5, 5);
  });

  it("two distances run along the line named first", () => {
    const s = rect(40, 30);
    const c = cornerAt(s, "b");
    if ("error" in c) throw new Error(c.error);
    const along = c.lines[0].id === "l1" ? 0 : 1;
    const f = chamferCorner(s, "b", { mode: "two", d: 6, d2: 2 }, along as 0 | 1);
    expect(f.ok).toBe(true);
    if (!f.ok) return;
    const r = solve(f.sketch);
    expect(r.status).not.toBe("conflicting");
    // 6 back along the bottom edge (l1), 2 up the right edge.
    const [A, B] = f.ends;
    const pts = [A, B].sort((u, v) => u[0] - v[0]);
    expect(pts[0]).toEqual([34, 0]);
    expect(pts[1][0]).toBeCloseTo(40, 9);
    expect(pts[1][1]).toBeCloseTo(2, 9);
    expect(area(regions(r.sketch, f.construction))).toBeCloseTo(1200 - 6, 6);
  });

  it("a distance and an angle: 5 × 30° cuts 5 along the first line and 5·tan 30° along the other", () => {
    const s = rect(40, 30);
    const c = cornerAt(s, "b");
    if ("error" in c) throw new Error(c.error);
    const along = (c.lines[0].id === "l1" ? 0 : 1) as 0 | 1;
    const legs = chamferLegs(c, { mode: "angle", d: 5, deg: 30 }, along);
    expect("error" in legs).toBe(false);
    if ("error" in legs) return;
    expect(legs[along]).toBeCloseTo(5, 12);
    expect(legs[1 - along]).toBeCloseTo(5 * Math.tan(Math.PI / 6), 12);
    const f = chamferCorner(s, "b", { mode: "angle", d: 5, deg: 30 }, along);
    expect(f.ok).toBe(true);
    if (!f.ok) return;
    expect(f.sketch.constraints.some((k) => k.type === "angle")).toBe(true);
    const r = solve(f.sketch);
    expect(r.status).not.toBe("conflicting");
    expect(r.max_residual).toBeLessThan(1e-6);
    expect(area(regions(r.sketch, f.construction))).toBeCloseTo(1200 - (5 * 5 * Math.tan(Math.PI / 6)) / 2, 6);
    // An angle the corner can't take says which.
    const wide = chamferLegs(c, { mode: "angle", d: 5, deg: 90 }, along);
    expect("error" in wide && wide.error).toMatch(/between 0° and 90°/);
  });

  it("a distance equal to an edge uses it up; more says how much fits", () => {
    const s = rect(40, 10);
    const f = chamferCorner(s, "c", { mode: "equal", d: 10 });
    expect(f.ok).toBe(true);
    if (!f.ok) return;
    expect(f.construction).toContain("l2");
    expect(dangling(f.sketch)).toEqual([]);
    expect(solve(f.sketch).status).not.toBe("conflicting");
    expect(area(regions(f.sketch, f.construction))).toBeCloseTo(400 - 50, 6);
    const over = chamferCorner(s, "c", { mode: "equal", d: 10.5 });
    expect(!over.ok && over.error).toMatch(/Too large.*10(\.00)? mm or less/);
  });

  it("all four corners of a rectangle, one after another, close one region", () => {
    let s = rect(60, 40, 0, 0, true);
    let cons: string[] = [];
    // The session skips construction at a corner: the lines that keep the 60 and 40 end at the next corner too.
    for (const p of ["a", "b", "c", "d"]) {
      const f = chamferCorner(s, p, { mode: "equal", d: 5 }, 0, new Set(cons));
      expect(f.ok, p).toBe(true);
      if (!f.ok) return;
      s = f.sketch;
      cons = [...cons, ...f.construction];
    }
    expect(dangling(s)).toEqual([]);
    const r = solve(s);
    expect(r.status).not.toBe("conflicting");
    const rs = regions(r.sketch, cons);
    expect(rs).toHaveLength(1);
    expect(area(rs)).toBeCloseTo(2400 - 4 * 12.5, 5);
  });

  it("refuses what is not a corner of two lines, in chamfer words", () => {
    const s = rect(40, 30);
    const open: Sketch = { ...s, entities: s.entities.filter((e) => e.id !== "l2") };
    const r = chamferCorner(open, "b", { mode: "equal", d: 2 });
    expect(!r.ok && r.error).toMatch(/two lines/);
    expect(chamferCorner(s, "b", { mode: "equal", d: 0 }).ok).toBe(false);
  });
});
