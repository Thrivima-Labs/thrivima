/**
 * Trim on ellipses, elliptical arcs and splines, checked with the real
 * solver: an ellipse trims to the elliptical arc that remains, an arc cut in
 * two stays one ellipse, and neither adds freedom; a spline piece follows the
 * old curve and keeps its fit points.
 */
import { initSync } from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { anyCurveOf, distanceTo, type AnyCurve } from "./curves";
import { normalizeRefs } from "./refs";
import { constraintRefs, entityPoints, pointMap, type SEntity, type Sketch } from "./sketchModel";
import { solveSketch } from "./solve";
import { splinePoint } from "./spline";
import { trimAt, trimPiece } from "./trim";

const NODE_FS: string = "node:fs";
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array };
  initSync({ module: fs.readFileSync(new URL("../../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
});

function dangling(s: Sketch): string[] {
  const alive = new Set([...s.points.map((p) => p.id), ...s.entities.map((e) => e.id)]);
  return [...s.entities.flatMap(entityPoints), ...s.constraints.flatMap(constraintRefs)].filter((r) => !alive.has(r));
}
const solved = (s: Sketch) => solveSketch(normalizeRefs(s, []).sketch);
const dof = (s: Sketch) => solved(s).dof;
const ent = (s: Sketch, id: string) => s.entities.find((e) => e.id === id)!;
const curve = (s: Sketch, id: string): AnyCurve => anyCurveOf(ent(s, id), pointMap(s))!;
const at = (s: Sketch, id: string): [number, number] => {
  const p = pointMap(s).get(id)!;
  return [p.x, p.y];
};

/** Ellipse about the origin (major 50 along x, minor 25), crossed by a vertical line at x = 30 (it meets it at y = ±20). */
function ellipseCrossed(extraLine = false): Sketch {
  return {
    points: [
      { id: "c", x: 0, y: 0, fixed: true },
      { id: "m", x: 50, y: 0 },
      { id: "q1", x: 30, y: -40 },
      { id: "q2", x: 30, y: 40 },
      ...(extraLine ? [{ id: "r1", x: -30, y: -40 }, { id: "r2", x: -30, y: 40 }] : []),
    ],
    entities: [
      { type: "ellipse", id: "e", center: "c", major: "m", ratio: 0.5 },
      { type: "line", id: "l", p1: "q1", p2: "q2" },
      ...(extraLine ? [{ type: "line", id: "l2", p1: "r1", p2: "r2" } as SEntity] : []),
    ],
    constraints: [{ type: "vertical", line: "l" }],
  };
}

describe("trim an ellipse", () => {
  it("the piece under the pointer runs between the crossings", () => {
    const s = ellipseCrossed();
    const p = trimPiece(s, "e", [50, 0])!;
    expect(p.whole).toBe(false);
    for (const k of [p.lo!, p.hi!]) expect(Math.abs(k.at[0] - 30)).toBeLessThan(1e-9);
    // Every point of the red piece is right of the line.
    expect(p.polyline.every((q) => q[0] >= 30 - 1e-6)).toBe(true);
    // With fewer than two cuts, the whole ellipse goes, as a circle does.
    const lone = { ...s, entities: [s.entities[0]] };
    expect(trimPiece(lone, "e", [50, 0])!.whole).toBe(true);
  });

  it("a hidden helper (the level major axis the Ellipse tool adds) cuts nothing", () => {
    const s = ellipseCrossed();
    const withAxis = {
      ...s,
      entities: [...s.entities, { type: "line", id: "h1", p1: "c", p2: "m" }],
      constraints: [...s.constraints, { type: "horizontal", line: "h1" }],
      helpers: [{ id: "h1", owners: ["e"] }],
    } as Sketch;
    const p = trimPiece(withAxis, "e", [45, -10])!;
    // From the line's lower crossing round through the major end to its upper one: the axis's end at (50, 0) is no cut.
    expect(p.polyline.some((q) => Math.abs(q[1]) < 1 && q[0] > 49)).toBe(true);
    expect(Math.abs(p.lo!.at[0] - 30) + Math.abs(p.hi!.at[0] - 30)).toBeLessThan(1e-9);
  });

  it("becomes the elliptical arc that remains, ends on the line, with no new freedom", () => {
    const s = ellipseCrossed();
    const before = dof(s);
    const r = trimAt(s, "e", [50, 0])!;
    const e = ent(r.sketch, "e");
    expect(e.type).toBe("elliptical_arc");
    if (e.type !== "elliptical_arc") return;
    expect([e.center, e.major, e.ratio]).toEqual(["c", "m", 0.5]);
    // Counter-clockwise from (30, 20) round the left to (30, −20).
    expect(at(r.sketch, e.start)[1]).toBeCloseTo(20, 9);
    expect(at(r.sketch, e.end)[1]).toBeCloseTo(-20, 9);
    for (const p of [e.start, e.end]) expect(r.sketch.constraints).toContainEqual({ type: "point_on_line", p, line: "l" });
    expect(dangling(r.sketch)).toEqual([]);
    const v = solved(r.sketch);
    expect(v.status).not.toBe("conflicting");
    expect(v.dof).toBe(before);
  });

  it("an elliptical arc cut in two stays one ellipse, and keeps its freedom", () => {
    const s0 = ellipseCrossed(true);
    // First trim the right piece away: an arc from (30, 20) round to (30, −20), crossed by x = −30.
    const s = trimAt(s0, "e", [50, 0])!.sketch;
    const before = dof(s);
    const r = trimAt(s, "e", [-50, 0])!;
    expect(r.added).toHaveLength(1);
    const a = ent(r.sketch, "e"), b = ent(r.sketch, r.added[0].id);
    expect(a.type === "elliptical_arc" && b.type === "elliptical_arc").toBe(true);
    if (a.type !== "elliptical_arc" || b.type !== "elliptical_arc") return;
    expect([b.center, b.major]).toEqual([a.center, a.major]);
    // The upper piece ends at x = −30 and the lower starts there.
    expect(at(r.sketch, a.end)[0]).toBeCloseTo(-30, 9);
    expect(at(r.sketch, b.start)[0]).toBeCloseTo(-30, 9);
    // The second piece's ratio is tied to the first by one of its ends.
    expect(r.sketch.constraints.some((c) => c.type === "point_on_curve" && c.curve === "e" && (c.p === b.start || c.p === b.end))).toBe(true);
    const v = solved(r.sketch);
    expect(v.status).not.toBe("conflicting");
    expect(v.dof).toBe(before);
    // Changing the ellipse's minor radius moves both pieces: they stay one ellipse.
    const sized = solved({ ...r.sketch, constraints: [...r.sketch.constraints, { type: "minor_radius", ellipse: "e", r: 20 }] });
    expect(sized.status).not.toBe("conflicting");
    const a2 = sized.sketch.entities.find((x) => x.id === "e"), b2 = sized.sketch.entities.find((x) => x.id === b.id);
    if (a2?.type !== "elliptical_arc" || b2?.type !== "elliptical_arc") throw new Error("lost an arc");
    expect(a2.ratio).not.toBeCloseTo(0.5, 3);
    expect(b2.ratio).toBeCloseTo(a2.ratio, 8);
  });
});

/** A fit-point spline wiggling along x from (0, 0) to (120, 0), crossed by vertical lines at x = 40 and 80. */
function splineCrossed(interpolate = true): Sketch {
  const pts: [string, number, number][] = [["s1", 0, 0], ["s2", 20, 15], ["s3", 50, -15], ["s4", 70, 10], ["s5", 100, -10], ["s6", 120, 0]];
  return {
    points: [
      ...pts.map(([id, x, y]) => ({ id, x, y })),
      { id: "a1", x: 40, y: -40 },
      { id: "a2", x: 40, y: 40 },
      { id: "b1", x: 80, y: -40 },
      { id: "b2", x: 80, y: 40 },
    ],
    entities: [
      { type: "spline", id: "sp", points: pts.map((p) => p[0]), interpolate },
      { type: "line", id: "la", p1: "a1", p2: "a2" },
      { type: "line", id: "lb", p1: "b1", p2: "b2" },
    ],
    constraints: [
      { type: "vertical", line: "la" },
      { type: "vertical", line: "lb" },
    ],
  };
}

/** Largest distance from samples of the old spline (those `keep` takes) to the new curve. */
function stray(old: AnyCurve, now: AnyCurve, keep: (p: [number, number]) => boolean): number {
  if (old.kind !== "spline") throw new Error("not a spline");
  let worst = 0;
  for (let i = 0; i <= 400; i++) {
    const p = splinePoint(old.bs, i / 400);
    if (keep(p)) worst = Math.max(worst, distanceTo(now, p));
  }
  return worst;
}

describe("trim a spline", () => {
  it("an end piece goes; the rest follows the old curve and keeps its fit points", () => {
    const s = splineCrossed();
    const old = curve(s, "sp");
    const r = trimAt(s, "sp", [10, 5])!;
    const e = ent(r.sketch, "sp");
    if (e.type !== "spline") throw new Error("not a spline");
    expect(at(r.sketch, e.points[0])[0]).toBeCloseTo(40, 9);
    expect(e.points[e.points.length - 1]).toBe("s6");
    // s3 … s6 lie on the kept piece and stay; s1 and s2 go.
    for (const p of ["s3", "s4", "s5"]) expect(e.points).toContain(p);
    expect(r.sketch.points.some((p) => p.id === "s1" || p.id === "s2")).toBe(false);
    expect(r.sketch.constraints).toContainEqual({ type: "point_on_line", p: e.points[0], line: "la" });
    expect(stray(old, curve(r.sketch, "sp"), (p) => p[0] > 40 + 1e-6)).toBeLessThan(0.2);
    expect(dangling(r.sketch)).toEqual([]);
    expect(solved(r.sketch).status).not.toBe("conflicting");
  });

  it("a middle piece goes: two splines, each following its part of the old curve", () => {
    const s = splineCrossed();
    const old = curve(s, "sp");
    const r = trimAt(s, "sp", [60, -5])!;
    expect(r.added).toHaveLength(1);
    const a = ent(r.sketch, "sp"), b = ent(r.sketch, r.added[0].id);
    if (a.type !== "spline" || b.type !== "spline") throw new Error("not splines");
    expect(a.points[0]).toBe("s1");
    expect(at(r.sketch, a.points[a.points.length - 1])[0]).toBeCloseTo(40, 9);
    expect(at(r.sketch, b.points[0])[0]).toBeCloseTo(80, 9);
    expect(b.points[b.points.length - 1]).toBe("s6");
    expect(stray(old, curve(r.sketch, "sp"), (p) => p[0] < 40 - 1e-6)).toBeLessThan(0.2);
    expect(stray(old, curve(r.sketch, b.id), (p) => p[0] > 80 + 1e-6)).toBeLessThan(0.2);
    expect(solved(r.sketch).status).not.toBe("conflicting");
  });

  it("a control-point spline's piece becomes a fit-point spline through samples of the old curve", () => {
    const s = splineCrossed(false);
    const old = curve(s, "sp");
    const r = trimAt(s, "sp", [110, 0])!;
    const e = ent(r.sketch, "sp");
    if (e.type !== "spline") throw new Error("not a spline");
    expect(e.interpolate).toBe(true);
    expect(e.points[0]).toBe("s1");
    expect(at(r.sketch, e.points[e.points.length - 1])[0]).toBeCloseTo(80, 9);
    expect(stray(old, curve(r.sketch, "sp"), (p) => p[0] < 80 - 1e-6)).toBeLessThan(0.2);
    expect(solved(r.sketch).status).not.toBe("conflicting");
  });

  it("a closed spline trims like a circle: one open spline round the seam", () => {
    const s: Sketch = {
      points: [
        { id: "k1", x: 0, y: 0 },
        { id: "k2", x: 60, y: -10 },
        { id: "k3", x: 70, y: 40 },
        { id: "k4", x: 10, y: 50 },
        { id: "a1", x: 35, y: -40 },
        { id: "a2", x: 35, y: 90 },
      ],
      entities: [
        { type: "spline", id: "cl", points: ["k1", "k2", "k3", "k4", "k1"], interpolate: true },
        { type: "line", id: "la", p1: "a1", p2: "a2" },
      ],
      constraints: [],
    };
    // Trim the right-hand side (x > 35): what stays runs through the seam point k1.
    const r = trimAt(s, "cl", [68, 20])!;
    const e = ent(r.sketch, "cl");
    if (e.type !== "spline") throw new Error("not a spline");
    expect(e.points[0]).not.toBe(e.points[e.points.length - 1]);
    for (const p of [e.points[0], e.points[e.points.length - 1]]) expect(at(r.sketch, p)[0]).toBeCloseTo(35, 9);
    expect(e.points).toContain("k1");
    expect(e.points).toContain("k4");
    expect(r.sketch.points.some((p) => p.id === "k2" || p.id === "k3")).toBe(false);
    expect(solved(r.sketch).status).not.toBe("conflicting");
  });

  it("a tangency at a trimmed-away end goes, one at a kept end stays", () => {
    const s = splineCrossed();
    // A line leaving each end of the spline, tangent there.
    const t: Sketch = {
      ...s,
      points: [...s.points, { id: "t1", x: -20, y: -15 }, { id: "t2", x: 140, y: 0 }],
      entities: [...s.entities, { type: "line", id: "lt1", p1: "t1", p2: "s1" }, { type: "line", id: "lt2", p1: "s6", p2: "t2" }],
      constraints: [...s.constraints, { type: "tangent", a: "lt1", b: "sp" }, { type: "tangent", a: "sp", b: "lt2" }],
    };
    const r = trimAt(t, "sp", [10, 5])!;
    expect(r.sketch.constraints.some((c) => c.type === "tangent" && (c.a === "lt1" || c.b === "lt1"))).toBe(false);
    expect(r.sketch.constraints).toContainEqual({ type: "tangent", a: "sp", b: "lt2" });
    // Cut in the middle: the tangency at s6 follows the far piece.
    const m = trimAt(t, "sp", [60, -5])!;
    const far = m.added[0].id;
    expect(m.sketch.constraints).toContainEqual({ type: "tangent", a: far, b: "lt2" });
    expect(m.sketch.constraints).toContainEqual({ type: "tangent", a: "lt1", b: "sp" });
    expect(solved(m.sketch).status).not.toBe("conflicting");
  });
});

describe("free curves as cutters", () => {
  it("a line crossing an ellipse trims at it, its new end held on the ellipse", () => {
    const s = ellipseCrossed();
    const before = dof(s);
    // Trim the line's piece above the ellipse.
    const r = trimAt(s, "l", [30, 35])!;
    const l = ent(r.sketch, "l");
    if (l.type !== "line") throw new Error("not a line");
    expect(at(r.sketch, l.p2)[1]).toBeCloseTo(20, 9);
    expect(r.sketch.constraints).toContainEqual({ type: "point_on_curve", p: l.p2, curve: "e" });
    const v = solved(r.sketch);
    expect(v.status).not.toBe("conflicting");
    expect(v.dof).toBeLessThanOrEqual(before);
  });
});
