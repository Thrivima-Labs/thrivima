import { initSync } from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { aimWithoutPointer, applyPins, coordTarget, parseCoordText, splitCoord, type Coord, type Pin } from "./coordInput";
import { PIN_RANK, pruneInferred } from "./autoConstraints";
import { coordPinPoint } from "./Annotations";
import { withPlacedAt } from "./dimensions";
import { solveSketch } from "./solve";
import { drawArc, drawLine, drawPoint, drawRect, spot } from "./draw";
import { normalizeRefs, REF_ORIGIN, REF_X } from "./refs";
import type { Sketch } from "./sketchModel";

const NODE_FS: string = "node:fs";
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array };
  initSync({ module: fs.readFileSync(new URL("../../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
});

const empty = (): Sketch => ({ points: [], entities: [], constraints: [] });
const n = (value: number, expr?: string) => (expr ? { value, expr } : { value });

describe("splitCoord", () => {
  it("reads the four forms", () => {
    expect(splitCoord("12, -4")).toEqual({ rel: false, polar: false, a: "12", b: "-4" });
    expect(splitCoord("@5,3")).toEqual({ rel: true, polar: false, a: "5", b: "3" });
    expect(splitCoord("40<30")).toEqual({ rel: false, polar: true, a: "40", b: "30" });
    expect(splitCoord(" @ #r < 90 deg")).toEqual({ rel: true, polar: true, a: "#r", b: "90 deg" });
  });

  it("a plain value, or a comma inside a function call, is not a coordinate", () => {
    expect(splitCoord("42")).toBeNull();
    expect(splitCoord("max(a, b)")).toBeNull();
    expect(splitCoord("max(a, b), 3")).toEqual({ rel: false, polar: false, a: "max(a, b)", b: "3" });
  });
});

describe("coordTarget", () => {
  it("absolute, relative and polar", () => {
    const xy = (x: number, y: number, rel = false): Coord => ({ rel, polar: false, x: n(x), y: n(y) });
    expect(coordTarget(xy(12, -4), [100, 100])).toEqual([12, -4]);
    expect(coordTarget(xy(5, 3, true), [10, 10])).toEqual([15, 13]);
    expect(coordTarget(xy(5, 3, true), null)).toEqual([5, 3]);
    const p = coordTarget({ rel: false, polar: true, r: n(10), deg: n(90) }, null);
    expect(p[0]).toBeCloseTo(0);
    expect(p[1]).toBeCloseTo(10);
  });
});

describe("applyPins", () => {
  it("a typed point is held from the origin, keeping each expression; a zero is an alignment", () => {
    const before = empty();
    const after = drawPoint(before, spot(-20, 0));
    const r = applyPins(before, after, [{ at: [-20, 0], coord: { rel: false, polar: false, x: n(-20, "-w"), y: n(0) }, from: REF_ORIGIN }]);
    const p = after.points[0].id;
    expect(r.left).toEqual([]);
    expect(r.sketch.constraints).toContainEqual({ type: "h_distance", a: REF_ORIGIN, b: p, d: -20, expr: "-w" });
    expect(r.sketch.constraints).toContainEqual({ type: "v_distance", a: REF_ORIGIN, b: p, d: 0, align: true });
  });

  it("a rectangle's typed first corner gets the pins, its other corners none", () => {
    const before = empty();
    const after = drawRect(before, spot(-35.7, -12.75), spot(10, 12.75));
    const r = applyPins(before, after, [{ at: [-35.7, -12.75], coord: { rel: false, polar: false, x: n(-35.7), y: n(-12.75) }, from: REF_ORIGIN }]);
    const corner = after.points.find((q) => q.x === -35.7 && q.y === -12.75)!.id;
    const pinned = r.sketch.constraints.filter((c) => (c.type === "h_distance" || c.type === "v_distance") && c.b === corner);
    expect(pinned).toHaveLength(2);
  });

  it("relative to a point the same shape makes: found by where it was placed", () => {
    const before = empty();
    const after = drawLine(before, spot(1, 1), spot(6, 4)).sketch;
    const r = applyPins(before, after, [{ at: [6, 4], coord: { rel: true, polar: false, x: n(5), y: n(3) }, from: [1, 1] }]);
    const a = after.points.find((q) => q.x === 1)!.id, b = after.points.find((q) => q.x === 6)!.id;
    expect(r.sketch.constraints).toContainEqual({ type: "h_distance", a, b, d: 5 });
    expect(r.sketch.constraints).toContainEqual({ type: "v_distance", a, b, d: 3 });
  });

  it("polar: a construction line with its length and its angle to the X axis", () => {
    const before = empty();
    const after = drawPoint(before, spot(0, 10));
    const r = applyPins(before, after, [{ at: [0, 10], coord: { rel: false, polar: true, r: n(10, "r"), deg: n(90) }, from: REF_ORIGIN }]);
    expect(r.construction).toHaveLength(1);
    const line = r.construction[0];
    expect(r.sketch.constraints).toContainEqual({ type: "length", line, d: 10, expr: "r" });
    expect(r.sketch.constraints).toContainEqual({ type: "angle", a: REF_X, b: line, deg: 90 });
  });

  it("a pin with no new point at its spot is left for the next commit", () => {
    const before = drawPoint(empty(), spot(3, 3));
    const r = applyPins(before, before, [{ at: [3, 3], coord: { rel: false, polar: false, x: n(3), y: n(3) }, from: REF_ORIGIN }]);
    expect(r.left).toHaveLength(1);
    expect(r.sketch).toBe(before);
  });
});

describe("Edit point", () => {
  it("replaces the old X and Y dimensions (and a Fix) with ones that keep the expressions", async () => {
    const { setPointCoords, pointCoordTexts } = await import("./coordInput");
    const s: Sketch = {
      points: [{ id: REF_ORIGIN, x: 0, y: 0 }, { id: "p", x: 3, y: 4 }],
      entities: [],
      constraints: [{ type: "h_distance", a: REF_ORIGIN, b: "p", d: 3 }, { type: "fix", p: "p", x: 3, y: 4 }],
    };
    const out = setPointCoords(s, "p", { value: -20, expr: "-w" }, { value: 116, expr: "l_upper" });
    expect(out.points.find((q) => q.id === "p")).toMatchObject({ x: -20, y: 116 });
    expect(out.constraints).toEqual([
      { type: "h_distance", a: REF_ORIGIN, b: "p", d: -20, expr: "-w" },
      { type: "v_distance", a: REF_ORIGIN, b: "p", d: 116, expr: "l_upper" },
    ]);
    expect(pointCoordTexts(out, "p", String)).toEqual({ x: "-w", y: "l_upper" });
    expect(pointCoordTexts(s, "p", String)).toEqual({ x: "3", y: "4" });
  });
});

describe("typed input on a book's exercises", () => {
  const solve = (k: Sketch) => solveSketch(normalizeRefs(k, []).sketch);
  /** What the session does with a typed line end: inferred constraints pruned, then the pins, pruned by PIN_RANK. */
  const typedLine = (before: Sketch, drawn: Sketch, pins: Pin[]) => {
    const next = pruneInferred(before, drawn, solve);
    return pruneInferred(next, applyPins(before, next, pins).sketch, solve, PIN_RANK);
  };

  it("@50, 0 after a point: the inferred Horizontal and the pins say it once, so nothing is redundant", () => {
    const before = drawPoint(empty(), spot(0, 0));
    const p0 = before.points[0].id;
    const line = drawLine(before, { id: p0, x: 0, y: 0 }, spot(50, 0), { infer: true });
    expect(line.sketch.constraints.some((c) => c.type === "horizontal")).toBe(true);
    const out = typedLine(before, line.sketch, [{ at: [50, 0], coord: { rel: true, polar: false, x: n(50), y: n(0) }, from: p0 }]);
    const added = out.constraints.filter((c) => !before.constraints.includes(c));
    expect(added.map((c) => c.type).sort()).toEqual(["h_distance", "horizontal"]);
    expect(solve(out).status).not.toBe("redundant");
  });

  it("absolute 50, 0 from a point held at the origin: the repeat goes, nothing is redundant", () => {
    const base = applyPins(empty(), drawPoint(empty(), spot(0, 0)), [{ at: [0, 0], coord: { rel: false, polar: false, x: n(0), y: n(0) }, from: REF_ORIGIN }]).sketch;
    const p0 = base.points.find((q) => q.id !== REF_ORIGIN)!.id;
    const line = drawLine(base, { id: p0, x: 0, y: 0 }, spot(50, 0), { infer: true });
    const pins: Pin[] = [{ at: [50, 0], coord: { rel: false, polar: false, x: n(50), y: n(0) }, from: REF_ORIGIN }];
    expect(solve(applyPins(base, line.sketch, pins).sketch).status).toBe("redundant");
    const st = solve(typedLine(base, line.sketch, pins)).status;
    expect(st === "redundant" || st === "conflicting").toBe(false);
  });

  it("2db-03 / 3d-d-13: an arc with its centre and both ends typed to 3 decimals keeps the typed ends; the centre gives way", () => {
    const r3 = (v: number) => Math.round(v * 1e3) / 1e3;
    const C: [number, number] = [1.235, -0.765], R = 12.48;
    const A: [number, number] = [r3(C[0] + R * Math.cos(0.3)), r3(C[1] + R * Math.sin(0.3))];
    const B: [number, number] = [r3(C[0] + R * Math.cos(1.1)), r3(C[1] + R * Math.sin(1.1))];
    const abs = (p: [number, number]): Pin => ({ at: p, coord: { rel: false, polar: false, x: n(p[0]), y: n(p[1]) }, from: REF_ORIGIN });
    const t = (p: [number, number]) => ({ ...spot(...p), typed: true });
    const drawn = drawArc(empty(), t(C), t(A), t(B));
    // The session hands the centre's pins in last, so they are the ones pruned.
    const out = typedLine(empty(), drawn, [abs(A), abs(B), abs(C)]);
    const r = solve(out);
    expect(r.status).toBe("fully_constrained");
    const P = new Map(r.sketch.points.map((q) => [q.id, q]));
    const arc = r.sketch.entities.find((e) => e.type === "arc") as { start: string; end: string };
    for (const [id, p] of [[arc.start, A], [arc.end, B]] as const) {
      expect(P.get(id)!.x).toBeCloseTo(p[0], 7);
      expect(P.get(id)!.y).toBeCloseTo(p[1], 7);
    }
  });

  it("2db-04: a typed line 2.1° off upright stays there; no Vertical drops the typed X", () => {
    const a: [number, number] = [33.594161, -24.316842], b: [number, number] = [34.993211, 13.631579];
    const abs = (p: [number, number]) => ({ rel: false, polar: false as const, x: n(p[0]), y: n(p[1]) });
    const base = applyPins(empty(), drawPoint(empty(), spot(...a)), [{ at: a, coord: abs(a), from: REF_ORIGIN }]).sketch;
    const p0 = base.points.find((q) => q.id !== REF_ORIGIN)!.id;
    const line = drawLine(base, { id: p0, x: a[0], y: a[1], typed: true }, { ...spot(...b), typed: true }, { infer: true });
    expect(line.sketch.constraints.some((c) => c.type === "vertical" || c.type === "horizontal")).toBe(false);
    const out = typedLine(base, line.sketch, [{ at: b, coord: abs(b), from: REF_ORIGIN }]);
    expect(out.constraints.filter((c) => c.type === "h_distance" || c.type === "v_distance")).toHaveLength(4);
    const r = solve(out);
    const end = r.sketch.points.find((q) => q.id === line.end)!;
    expect(end.x).toBeCloseTo(b[0], 6);
    // Exactly upright typed values still get the Vertical.
    const up = drawLine(base, { id: p0, x: a[0], y: a[1] }, { ...spot(a[0], 40), typed: true }, { infer: true });
    expect(up.sketch.constraints.some((c) => c.type === "vertical")).toBe(true);
  });
});

describe("a click tool's later steps, typed", () => {
  const one = (t: string) => (Number.isFinite(Number(t)) ? { value: Number(t) } : null);
  it("reads x, y and @dx, dy in the step's first field, relative to the last click", () => {
    const rel = parseCoordText(splitCoord("@50, 0")!, one)!;
    expect(rel).toEqual({ rel: true, polar: false, x: { value: 50 }, y: { value: 0 } });
    expect(coordTarget(rel, [10, 20])).toEqual([60, 20]);
    expect(coordTarget(parseCoordText(splitCoord("40, 10")!, one)!, [10, 20])).toEqual([40, 10]);
    expect(parseCoordText(splitCoord("@50")!, one)).toBeNull();
    expect(parseCoordText(splitCoord("@w, 0")!, one)).toBeNull();
  });

  it("without the pointer on the canvas, the step aims along +X from the last click", () => {
    expect(aimWithoutPointer([])).toBeNull();
    expect(aimWithoutPointer([{ x: 3, y: 4 }])).toEqual([4, 4]);
  });
});

describe("typed points' dimensions on screen (2d-d-04)", () => {
  it("a typed point's X and Y from the origin are coordinate pins; a placed or other dimension is not", () => {
    const s = applyPins(empty(), drawPoint(empty(), spot(3, 4)), [{ at: [3, 4], coord: { rel: false, polar: false, x: n(3), y: n(4) }, from: REF_ORIGIN }]).sketch;
    const p = s.points.find((q) => q.id !== REF_ORIGIN)!.id;
    expect(s.constraints.map(coordPinPoint)).toEqual([p, p]);
    expect(coordPinPoint(withPlacedAt(s.constraints[0], [1, 1]))).toBeNull();
    expect(coordPinPoint({ type: "length", line: "l1", d: 5 })).toBeNull();
  });
});
