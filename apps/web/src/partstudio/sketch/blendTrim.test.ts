/**
 * Trim to blend: when and how far (fix/book-blend). Each case is a book
 * outline that used to come out wrong, through the real solver and region
 * finder:
 * - 3D-31: a line–circle fillet on a top edge that runs on under a boss kept
 *   only the near piece of the line;
 * - 3D-37: two blends on one full boss left it whole;
 * - 3D-45: tangent lines across three circles cut the middle one too early;
 * - 3D-15: overlapping circles with tangent lines left crossing circles whole.
 */
import { initSync } from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { local } from "../../kernel/local";
import { removedPieces, tangentLine } from "./blend";
import { entityPolyline } from "./scene";
import { filletCurves } from "./filletCurves";
import { constraintRefs, entityPoints, pointMap, type Region, type SEntity, type Sketch } from "./sketchModel";
import { solveSketch } from "./solve";
import { finishEdit } from "./tools/meta";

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
const regions = (s: Sketch, cons: string[] = []) => {
  const f = finishEdit(s, s, cons);
  return local.sketchRegions<Region[]>(f.sketch, [...f.construction]);
};
const dangling = (s: Sketch) => {
  const alive = new Set([...s.points.map((p) => p.id), ...s.entities.map((e) => e.id)]);
  return [...s.entities.flatMap(entityPoints), ...s.constraints.flatMap(constraintRefs)].filter((r) => !alive.has(r));
};
const areaOf = (rs: Region[]) => rs.map((r) => Math.abs((r as Region & { area?: number }).area ?? 0));
/** Lines lying on y = `y`, as [xmin, xmax] spans, sorted. */
const spansOn = (s: Sketch, y: number): [number, number][] =>
  s.entities
    .filter((e): e is Extract<SEntity, { type: "line" }> => e.type === "line")
    .map((e) => [xy(s, e.p1), xy(s, e.p2)] as const)
    .filter(([a, b]) => Math.abs(a[1] - y) < 1e-6 && Math.abs(b[1] - y) < 1e-6)
    .map(([a, b]): [number, number] => [Math.min(a[0], b[0]), Math.max(a[0], b[0])])
    .sort((u, v) => u[0] - v[0]);
const ok = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
  expect(r.ok, JSON.stringify((r as { error?: string }).error)).toBe(true);
  return r as Extract<T, { ok: true }>;
};

/** 3D-31: a 140 × 56 plate drawn as one closed chain (one top line), an R35 boss on (70, 70), its Ø40 bore. */
const plate = (): Sketch => ({
  points: [
    { id: "a", x: 0, y: 0 }, { id: "b", x: 140, y: 0 }, { id: "c", x: 140, y: 56 }, { id: "d", x: 0, y: 56 },
    { id: "o", x: 70, y: 70 },
  ],
  entities: [
    { type: "line", id: "l1", p1: "a", p2: "b" },
    { type: "line", id: "l2", p1: "b", p2: "c" },
    { type: "line", id: "l3", p1: "c", p2: "d" },
    { type: "line", id: "l4", p1: "d", p2: "a" },
    { type: "circle", id: "k", center: "o", r: 35 },
    { type: "circle", id: "bore", center: "o", r: 20 },
  ],
  constraints: [
    { type: "fix", p: "a", x: 0, y: 0 },
    { type: "horizontal", line: "l1" }, { type: "vertical", line: "l2" }, { type: "horizontal", line: "l3" }, { type: "vertical", line: "l4" },
    { type: "length", line: "l1", d: 140 }, { type: "length", line: "l2", d: 56 },
    { type: "fix", p: "o", x: 70, y: 70 }, { type: "radius", circle: "k", r: 35 }, { type: "radius", circle: "bore", r: 20 },
  ],
});
const at45 = (sx: number): P => [70 + sx * 35 * Math.SQRT1_2, 70 + 35 * Math.SQRT1_2];

describe("Trim to blend (a): a line running on under a boss (3D-31)", () => {
  it("the first R14 blend takes only the corner and the chord inside the boss", () => {
    const r = ok(filletCurves(plate(), { id: "l3", at: [8, 56] }, { id: "k", at: at45(-1) }, 14, { trim: true }));
    // The fillet's centre is (21, 70), so it touches the line at x = 21; the line enters the boss at 37.92 and leaves at 102.08.
    const spans = spansOn(r.sketch, 56);
    expect(spans.length).toBe(2);
    expect(spans[0][0]).toBeCloseTo(0, 6);
    expect(spans[0][1]).toBeCloseTo(21, 6);
    expect(spans[1][0]).toBeCloseTo(70 + Math.sqrt(35 * 35 - 14 * 14), 6);
    expect(spans[1][1]).toBeCloseTo(140, 6);
    expect(dangling(r.sketch)).toEqual([]);
    expect(solveSketch(r.sketch).status).not.toBe("conflicting");
  });

  it("the second blend closes the outline: plate, both blends and the boss's top arc, one region with the bore", () => {
    const r1 = ok(filletCurves(plate(), { id: "l3", at: [8, 56] }, { id: "k", at: at45(-1) }, 14, { trim: true }));
    // The right piece is whichever line now lies on y = 56 to the right.
    const right = r1.sketch.entities.find((e) => e.type === "line" && spansOn({ ...r1.sketch, entities: [e] }, 56)[0]?.[1] > 139)!;
    const r2 = ok(filletCurves(r1.sketch, { id: right.id, at: [132, 56] }, { id: "k", at: at45(1) }, 14, { trim: true }));
    const s = r2.sketch;
    const spans = spansOn(s, 56);
    expect(spans.length).toBe(2);
    expect(spans[1][0]).toBeCloseTo(119, 6);
    // The boss is the arc over the top now.
    const k = s.entities.find((e) => e.id === "k")!;
    expect(k.type).toBe("arc");
    expect(dangling(s)).toEqual([]);
    const solved = solveSketch(s);
    // Still fully defined: the right piece's new end stays on the top edge's line.
    expect(solved.status).toBe("fully_constrained");
    const rs = regions(s);
    // The plate with the boss on top, and the bore.
    expect(rs.length).toBe(2);
    expect(Math.max(...areaOf(rs))).toBeGreaterThan(140 * 56 + Math.PI * 35 * 35 * 0.5 - Math.PI * 20 * 20);
  });

  it("a loose overshoot past a line still goes whole (two crossing lines, 3D-36)", () => {
    const s: Sketch = {
      points: [{ id: "a", x: 0, y: 0 }, { id: "b", x: 60, y: 0 }, { id: "c", x: 50, y: -10 }, { id: "d", x: 50, y: 50 }],
      entities: [{ type: "line", id: "h", p1: "a", p2: "b" }, { type: "line", id: "v", p1: "c", p2: "d" }],
      constraints: [],
    };
    const r = ok(filletCurves(s, { id: "h", at: [10, 0] }, { id: "v", at: [50, 40] }, 10, { trim: true }));
    expect(spansOn(r.sketch, 0)).toEqual([[0, expect.closeTo(40, 6)]]);
    expect(r.sketch.entities.filter((e) => e.type === "line").length).toBe(2);
  });
});

const circle = (id: string, cx: number, cy: number, r: number) => ({
  point: { id: `${id}c`, x: cx, y: cy },
  entity: { type: "circle" as const, id, center: `${id}c`, r },
  fix: [{ type: "fix" as const, p: `${id}c`, x: cx, y: cy }, { type: "radius" as const, circle: id, r }],
});
const sketchOf = (cs: ReturnType<typeof circle>[], extra: Partial<Sketch> = {}): Sketch => ({
  points: [...cs.map((c) => c.point), ...(extra.points ?? [])],
  entities: [...cs.map((c) => c.entity), ...(extra.entities ?? [])],
  constraints: [...cs.flatMap((c) => c.fix), ...(extra.constraints ?? [])],
});
const on = (cx: number, cy: number, r: number, deg: number): P => [cx + r * Math.cos((deg * Math.PI) / 180), cy + r * Math.sin((deg * Math.PI) / 180)];
const kinds = (s: Sketch, ids: string[]) => ids.map((id) => s.entities.find((e) => e.id === id)?.type);

describe("Trim to blend (b): two blends on one full boss (3D-37)", () => {
  /** A pocket corner: walls x = −15 (up) and y = −15 (right) touch an R15 boss; a centre line crosses the boss. */
  const corner = (): Sketch =>
    sketchOf([circle("k", 0, 0, 15)], {
      points: [{ id: "w1", x: -15, y: 0 }, { id: "w2", x: -15, y: 50 }, { id: "w3", x: 0, y: -15 }, { id: "w4", x: 50, y: -15 }, { id: "q1", x: -30, y: -30 }, { id: "q2", x: 30, y: 30 }],
      entities: [{ type: "line", id: "wl", p1: "w1", p2: "w2" }, { type: "line", id: "wb", p1: "w3", p2: "w4" }, { type: "line", id: "cl", p1: "q1", p2: "q2" }],
    });

  it("the span away from the blends goes even with a centre line across it", () => {
    const r1 = ok(filletCurves(corner(), { id: "wl", at: [-15, 40] }, { id: "k", at: on(0, 0, 15, 110) }, 5, { trim: true }));
    expect(kinds(r1.sketch, ["k"])).toEqual(["circle"]);
    const r2 = ok(filletCurves(r1.sketch, { id: "wb", at: [40, -15] }, { id: "k", at: on(0, 0, 15, -20) }, 5, { trim: true }));
    const s = r2.sketch;
    const k = s.entities.find((e) => e.id === "k")!;
    expect(k.type).toBe("arc");
    if (k.type !== "arc") return;
    // What is left is the pocket side: its middle faces up and right.
    const a0 = Math.atan2(xy(s, k.start)[1], xy(s, k.start)[0]);
    let a1 = Math.atan2(xy(s, k.end)[1], xy(s, k.end)[0]);
    if (a1 <= a0) a1 += 2 * Math.PI;
    const m = (a0 + a1) / 2;
    expect(Math.cos(m)).toBeGreaterThan(0.5);
    expect(Math.sin(m)).toBeGreaterThan(0.5);
    // Nothing of the boss is left on the far side.
    expect(s.entities.filter((e) => e.type === "arc" && "center" in e && e.center === "kc").length).toBe(1);
    expect(dangling(s)).toEqual([]);
    expect(solveSketch(s).status).not.toBe("conflicting");
  });

  it("a curve that ends on the far span stops the trim there", () => {
    const base = corner();
    // A line from outside ending on the boss at 225°: the outline may turn onto it.
    const e = on(0, 0, 15, 225);
    const s0: Sketch = { ...base, points: [...base.points, { id: "j1", x: -40, y: -40 }, { id: "j2", x: e[0], y: e[1] }], entities: [...base.entities.filter((x) => x.id !== "cl"), { type: "line", id: "jl", p1: "j1", p2: "j2" }], constraints: [...base.constraints, { type: "point_on_circle", p: "j2", circle: "k" }] };
    const r1 = ok(filletCurves(s0, { id: "wl", at: [-15, 40] }, { id: "k", at: on(0, 0, 15, 110) }, 5, { trim: true }));
    const r2 = ok(filletCurves(r1.sketch, { id: "wb", at: [40, -15] }, { id: "k", at: on(0, 0, 15, -20) }, 5, { trim: true }));
    // The pieces up to the junction may go, but the boss still reaches it.
    const P0 = pointMap(r2.sketch);
    const reaches = r2.sketch.entities.some((x) => x.type === "arc" && x.center === "kc" && [x.start, x.end].some((p) => p === "j2" || Math.hypot(P0.get(p)!.x - e[0], P0.get(p)!.y - e[1]) < 1e-6));
    const whole = r2.sketch.entities.find((x) => x.id === "k")?.type === "circle";
    expect(reaches || whole).toBe(true);
  });
});

describe("Trim to blend (c): tangent lines across three circles in a row (3D-45)", () => {
  const row = () => sketchOf([circle("l", -110, 0, 20), circle("m", 0, 0, 30), circle("r", 110, 0, 20)]);
  const tan = (s: Sketch, a: [string, number, number, number], b: [string, number, number, number]) =>
    ok(tangentLine(s, { id: a[0], at: on(a[1], 0, a[2], a[3]) }, { kind: "curve", pick: { id: b[0], at: on(b[1], 0, b[2], b[3]) } }, { trim: true })).sketch;

  it("the middle circle waits for the bottom tangents; four lines make one outline", () => {
    let s = tan(row(), ["l", -110, 20, 75], ["m", 0, 30, 105]);
    s = tan(s, ["m", 0, 30, 75], ["r", 110, 20, 105]);
    // Two top tangents: the middle circle is not tied in on either side yet, so it stays whole.
    expect(kinds(s, ["l", "m", "r"])).toEqual(["circle", "circle", "circle"]);
    s = tan(s, ["l", -110, 20, -75], ["m", 0, 30, -105]);
    // The left circle has both its lines, each ending on the middle one, which now carries three.
    expect(kinds(s, ["l", "m", "r"])).toEqual(["arc", "circle", "circle"]);
    s = tan(s, ["m", 0, 30, -75], ["r", 110, 20, -105]);
    expect(kinds(s, ["l", "m", "r"])).toEqual(["arc", "arc", "arc"]);
    // The middle keeps its top and bottom arcs.
    expect(s.entities.filter((e) => e.type === "arc" && e.center === "mc").length).toBe(2);
    expect(dangling(s)).toEqual([]);
    expect(solveSketch(s).status).not.toBe("conflicting");
    expect(regions(s).length).toBe(1);
  });
});

describe("Trim to blend (d): overlapping lobes, tangent lines and holes in one sketch (3D-15 foot)", () => {
  it("lobes crossing the boss are trimmed; the holes are clean islands", () => {
    const phi = (Math.acos(20 / 29) * 180) / Math.PI;
    let s = sketchOf([circle("b", 88, 0, 35), circle("p", 59, 0, 15), circle("q", 117, 0, 15)]);
    for (const [lobe, cx, a] of [["p", 59, 180 - phi], ["p", 59, 180 + phi], ["q", 117, phi], ["q", 117, -phi]] as const) {
      s = ok(tangentLine(s, { id: "b", at: on(88, 0, 35, a) }, { kind: "curve", pick: { id: lobe, at: on(cx, 0, 15, a) } }, { trim: true })).sketch;
    }
    expect(kinds(s, ["b", "p", "q"])).toEqual(["arc", "arc", "arc"]);
    // Nothing of the boss is left inside the lobes, nor of the lobes inside the boss.
    const arcs = s.entities.filter((e): e is Extract<SEntity, { type: "arc" }> => e.type === "arc");
    expect(arcs.filter((e) => e.center === "bc").length).toBe(2);
    expect(arcs.filter((e) => e.center === "pc" || e.center === "qc").length).toBe(2);
    expect(dangling(s)).toEqual([]);
    // No Equal left over between the boss's two arcs: their ends already hold them on the circle.
    expect(solveSketch(s).status).toBe("fully_constrained");
    // With the Ø26 bore and the Ø12 holes (each touching the boss circle's old line at x 53 and 123).
    const holes = sketchOf([circle("o1", 59, 0, 6), circle("o2", 117, 0, 6), circle("o3", 88, 0, 13)]);
    const all: Sketch = { ...s, points: [...s.points, ...holes.points], entities: [...s.entities, ...holes.entities], constraints: [...s.constraints, ...holes.constraints] };
    const rs = regions(all);
    // The flange (with three holes) and the three discs.
    expect(rs.length).toBe(4);
  });
});

describe("Fillet between crossing lines: which side stays (2D-15, F7)", () => {
  it("a click between the crossing and the tangent point still keeps the arm, not the overshoot", () => {
    const s: Sketch = {
      points: [{ id: "a", x: 0, y: 0 }, { id: "b", x: 60, y: 0 }, { id: "c", x: 50, y: -10 }, { id: "d", x: 50, y: 50 }],
      entities: [{ type: "line", id: "h", p1: "a", p2: "b" }, { type: "line", id: "v", p1: "c", p2: "d" }],
      constraints: [],
    };
    // The R10 touches h at x 40 and v at y 10; both clicks sit between those and the crossing (50, 0).
    const r = ok(filletCurves(s, { id: "h", at: [45, 0] }, { id: "v", at: [50, 5] }, 10, { trim: true }));
    expect(spansOn(r.sketch, 0)).toEqual([[0, expect.closeTo(40, 6)]]);
    const v = r.sketch.entities.find((e) => e.id === "v")!;
    expect(v.type === "line" && [xy(r.sketch, v.p1)[1], xy(r.sketch, v.p2)[1]].sort((x, y) => x - y)).toEqual([expect.closeTo(10, 6), 50]);
  });
});

describe("removedPieces: what a fillet preview shows in red", () => {
  it("the corner piece of each line, and nothing that stays", () => {
    const s: Sketch = {
      points: [{ id: "a", x: 0, y: 0 }, { id: "b", x: 60, y: 0 }, { id: "c", x: 50, y: -10 }, { id: "d", x: 50, y: 50 }],
      entities: [{ type: "line", id: "h", p1: "a", p2: "b" }, { type: "line", id: "v", p1: "c", p2: "d" }],
      constraints: [],
    };
    const r = ok(filletCurves(s, { id: "h", at: [10, 0] }, { id: "v", at: [50, 40] }, 10, { trim: true }));
    const red = removedPieces(s, r.sketch, (e, P) => entityPolyline(e, P));
    expect(red.length).toBe(2);
    const xs = red.flatMap((p) => p.map((q) => q[0]));
    // h loses 40..60, v loses −10..10: nothing left of x 40 is red.
    expect(Math.min(...xs)).toBeGreaterThan(39.9);
  });
});
