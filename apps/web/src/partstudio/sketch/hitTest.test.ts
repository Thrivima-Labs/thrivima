/** Pick priority in the sketch (R5F-10): the origin, then points, then lines, then curves. */
import { describe, expect, it } from "vitest";
import { hitCandidates, hitTest } from "./hitTest";
import { cycleNext, hitLabel, sameCandidates } from "./pickName";
import { REF_ORIGIN, REF_X, REF_Y } from "./refs";
import type { BuiltScene, Pt } from "./scene";
import type { Sketch } from "./sketchModel";

/** A scene with only what hit testing reads: polylines and points. */
function scene(polys: Record<string, Pt[]>, points: { id: string; at: Pt }[]): BuiltScene {
  return { scene: { points: points.map((p) => ({ ...p, style: "regular", state: "normal" })) } as unknown as BuiltScene["scene"], polylines: new Map(Object.entries(polys)), regions: [] };
}

// A 10 × 8 rectangle with its bottom-left corner at (−20, 10), a projected point on the origin, and a circle through (5, 0).
const rect = {
  l1: [[-20, 10], [-10, 10]] as Pt[],
  l2: [[-10, 10], [-10, 18]] as Pt[],
  l3: [[-10, 18], [-20, 18]] as Pt[],
  l4: [[-20, 18], [-20, 10]] as Pt[],
};
const circle: Pt[] = Array.from({ length: 33 }, (_, i) => [5 + 5 * Math.cos((i / 32) * 2 * Math.PI), 5 * Math.sin((i / 32) * 2 * Math.PI)] as Pt);
const pts = [
  { id: "a", at: [-20, 10] as Pt },
  { id: "b", at: [-10, 10] as Pt },
  { id: "proj", at: [0.01, -0.01] as Pt },
];
const built = scene({ ...rect, c1: circle }, pts);
const o = { worldPerPixel: 0.1, points: pts };

describe("hitCandidates", () => {
  it("the origin beats a projected point that sits on it", () => {
    expect(hitTest(built, [0.05, 0.05], o)).toEqual({ kind: "point", id: REF_ORIGIN });
    expect(hitCandidates(built, [0.05, 0.05], o).map((h) => h.id).slice(0, 2)).toEqual([REF_ORIGIN, "proj"]);
  });

  it("a corner beats both edges that end there, anywhere within the point radius", () => {
    // 0.6 mm = 6 px from the corner, right on the edge l1.
    expect(hitTest(built, [-19.4, 10], o)).toEqual({ kind: "point", id: "a" });
    expect(hitCandidates(built, [-19.4, 10], o).map((h) => h.id)).toEqual(["a", "l1", "l4"]);
  });

  it("a line beats a curve, and the sketch's own lines and curves beat the axes", () => {
    const b2 = scene({ line: [[0, 2], [0, -2]], c1: circle }, []);
    // Near the origin, where the circle also passes: the origin, the line, the circle, then the nearer axis.
    expect(hitCandidates(b2, [0.2, 0.3], { worldPerPixel: 0.1, points: [] }).map((h) => h.id)).toEqual([REF_ORIGIN, "line", "c1", REF_Y, REF_X]);
    const b3 = scene({ line: [[-1, 2], [-1, -2]], c1: circle }, []);
    expect(hitCandidates(b3, [-0.8, 1.5], { worldPerPixel: 0.05, points: [] }).map((h) => h.id)).toEqual(["line"]);
    // Both within reach: the line first even though the circle is nearer.
    expect(hitCandidates(b3, [-0.45, 0.3], { worldPerPixel: 0.1, points: [] }).map((h) => h.id)).toEqual([REF_ORIGIN, "line", "c1", REF_X, REF_Y]);
  });

  it("refs off: no origin and no axes", () => {
    expect(hitCandidates(built, [0.05, 0.05], { ...o, refs: false }).map((h) => h.id)).toEqual(["proj", "c1"]);
  });
});

describe("pick names", () => {
  const sk: Sketch = {
    points: [
      { id: "p1", x: -20, y: 10 },
      { id: "p2", x: -10, y: 10 },
      { id: "p3", x: -10, y: 18 },
      { id: "c", x: 5, y: 0 },
      { id: "q", x: 3, y: 3 },
    ],
    entities: [
      { type: "line", id: "l1", p1: "p1", p2: "p2" },
      { type: "line", id: "l2", p1: "p2", p2: "p3" },
      { type: "circle", id: "c1", center: "c", r: 5 },
    ],
    constraints: [],
  };

  it("names corners, ends, centres, loose points and the references", () => {
    expect(hitLabel(sk, { kind: "point", id: REF_ORIGIN })).toBe("Origin");
    expect(hitLabel(sk, { kind: "point", id: "p2" })).toMatch(/^Corner of Line 1 \(−10\.00, 10\.00\)$/);
    expect(hitLabel(sk, { kind: "point", id: "p1" })).toMatch(/^End of Line 1/);
    expect(hitLabel(sk, { kind: "point", id: "c" })).toMatch(/^Centre of Circle 1/);
    expect(hitLabel(sk, { kind: "point", id: "q" })).toBe("Point (3.00, 3.00)");
    expect(hitLabel(sk, { kind: "entity", id: REF_X })).toBe("X axis");
  });

  it("Tab cycles and a still pointer keeps its place", () => {
    const list = [{ kind: "point" as const, id: "a" }, { kind: "entity" as const, id: "l1" }];
    expect(cycleNext(list, 0)).toBe(1);
    expect(cycleNext(list, 1)).toBe(0);
    expect(sameCandidates(list, [...list])).toBe(true);
    expect(sameCandidates(list, [list[1], list[0]])).toBe(false);
  });
});

describe("small curves stay pickable (2d-c-05)", () => {
  // 4.7 px per mm: a Ø4 circle is 9.4 px in radius, inside its centre's 10 px point radius.
  const wpp = 1 / 4.7;
  const ring: Pt[] = Array.from({ length: 49 }, (_, i) => [2 * Math.cos((i / 48) * 2 * Math.PI), 2 * Math.sin((i / 48) * 2 * Math.PI)] as Pt);
  const small = scene({ c: ring }, [{ id: "ctr", at: [0, 0] }]);
  const so = { worldPerPixel: wpp, refs: false, points: [{ id: "ctr", at: [0, 0] as Pt }] };
  it("a click on a small circle's rim takes the circle, its middle the centre", () => {
    expect(hitTest(small, [2, 0], so)).toEqual({ kind: "entity", id: "c" });
    expect(hitTest(small, [0, -1.95], so)).toEqual({ kind: "entity", id: "c" });
    expect(hitTest(small, [0.2, 0.1], so)).toEqual({ kind: "point", id: "ctr" });
    // The centre is still one Tab away on the rim.
    expect(hitCandidates(small, [2, 0], so).map((h) => h.id)).toEqual(["c", "ctr"]);
  });
  it("a short arc between two fins: a click on the arc takes the arc, not a fin side", () => {
    // Fins at x = ±2.5 rising from an R40 arc piece between them, at 4 px per mm.
    const arc: Pt[] = Array.from({ length: 9 }, (_, i) => {
      const a = Math.PI / 2 + 0.0625 - (i / 8) * 0.125;
      return [40 * Math.cos(a), 40 * Math.sin(a) - 40] as Pt;
    });
    const fins = scene({ arc, f1: [arc[0], [arc[0][0], 10]], f2: [arc[8], [arc[8][0], 10]] }, [{ id: "e1", at: arc[0] }, { id: "e2", at: arc[8] }]);
    const fo = { worldPerPixel: 0.25, refs: false, points: [{ id: "e1", at: arc[0] }, { id: "e2", at: arc[8] }] };
    // Trim takes the first curve among the candidates: the arc, though its end is within the point radius.
    expect(hitCandidates(fins, [0.3, 0], fo).find((h) => h.kind === "entity")).toEqual({ kind: "entity", id: "arc" });
    expect(hitTest(fins, [0, 0], { ...fo, worldPerPixel: 0.2 })).toEqual({ kind: "entity", id: "arc" });
    // Off the arc, nearer a fin: the fin.
    expect(hitTest(fins, [-2.2, 4], fo)).toEqual({ kind: "entity", id: "f1" });
    // A corner on the arc (its own end) still beats it.
    expect(hitTest(fins, [arc[0][0] + 0.5, arc[0][1] - 0.01], fo)).toEqual({ kind: "point", id: "e1" });
  });
});

describe("pick reach (sketch and selection UX)", () => {
  // 0.1 mm per CSS px: curves reach 12 px = 1.2 mm, points 10 px = 1.0 mm.
  const line = scene({ l: [[0, 5], [20, 5]] }, [{ id: "e1", at: [0, 5] }, { id: "e2", at: [20, 5] }]);
  const opts = { worldPerPixel: 0.1, refs: false, points: [{ id: "e1", at: [0, 5] as Pt }, { id: "e2", at: [20, 5] as Pt }] };
  it("reaches a curve 12 px away, the whole way (near = tol, no 0.8 factor)", () => {
    expect(hitTest(line, [10, 6.15], opts)).toEqual({ kind: "entity", id: "l" });
    expect(hitTest(line, [10, 6.25], opts)).toBeNull();
  });
  it("keeps points to 10 px, so a short line is still a line beside its ends", () => {
    expect(hitTest(line, [0.9, 5], opts)).toEqual({ kind: "point", id: "e1" });
    expect(hitTest(line, [1.1, 5], opts)).toEqual({ kind: "entity", id: "l" });
  });
  it("takes explicit tolerances over the defaults", () => {
    expect(hitTest(line, [10, 6.15], { ...opts, px: 8 })).toBeNull();
    expect(hitTest(line, [0.9, 5], { ...opts, pointPx: 6 })).toEqual({ kind: "entity", id: "l" });
  });
});


describe("construction lying on a drawn line", () => {
  // A typed polar point leaves a construction line from the origin along the drawn radial line.
  const drawnLine: Pt[] = [[44.55, 0], [74.6, 0]];
  const helperLine: Pt[] = [[0, 0], [74.6, 1e-12]];
  const two = (first: "drawn" | "helper") => scene(first === "drawn" ? { drawn: drawnLine, helper: helperLine } : { helper: helperLine, drawn: drawnLine }, []);
  const opts = { worldPerPixel: 0.1, points: [], refs: false, construction: new Set(["helper"]) };

  it("the drawn line wins, whichever was drawn first", () => {
    expect(hitTest(two("helper"), [68, 0.01], opts)).toEqual({ kind: "entity", id: "drawn" });
    expect(hitTest(two("drawn"), [68, -0.01], opts)).toEqual({ kind: "entity", id: "drawn" });
  });

  it("the helper is still a candidate, and is picked where only it lies", () => {
    expect(hitCandidates(two("helper"), [68, 0], opts).map((h) => h.id)).toEqual(["drawn", "helper"]);
    expect(hitTest(two("helper"), [20, 0], opts)).toEqual({ kind: "entity", id: "helper" });
  });

  it("a construction line clearly nearer than a drawn one still wins", () => {
    const s = scene({ drawn: [[0, 1], [10, 1]], helper: [[0, 0], [10, 0]] }, []);
    expect(hitTest(s, [5, 0.1], opts)).toEqual({ kind: "entity", id: "helper" });
  });
});
