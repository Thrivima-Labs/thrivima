import { describe, expect, it } from "vitest";
import type { Feature } from "../../doc/types";
import type { RegenBody } from "../regen";
import { PRINCIPAL_PLANES, emptySketch } from "./sketchModel";
import {
  addPiercePoint,
  addProjectedPoint,
  addProjectedToSketch,
  applyResolved,
  keepProjections,
  pierceEstimate,
  pinProjected,
  projectedPointIds,
  projectionsOf,
  classifyProjected,
  curvesFromHit,
  projectPolyline,
  relocatePoint,
  sketchFaceReferences,
} from "./sketchProject";

const top = PRINCIPAL_PLANES["plane:top"]!;

describe("classifyProjected", () => {
  it("collapses a straight run to a line", () => {
    expect(classifyProjected([[0, 0], [10, 0], [20, 0]])).toEqual({ kind: "line", a: [0, 0], b: [20, 0] });
  });
  it("recognises a closed circle", () => {
    const pts: [number, number][] = Array.from({ length: 37 }, (_, i) => {
      const a = (i / 36) * Math.PI * 2;
      return [10 * Math.cos(a), 10 * Math.sin(a)];
    });
    const c = classifyProjected(pts);
    expect(c?.kind).toBe("circle");
    if (c?.kind === "circle") {
      expect(c.r).toBeCloseTo(10, 1);
      expect(Math.hypot(c.c[0], c.c[1])).toBeLessThan(0.2);
    }
  });
});

describe("projectPolyline", () => {
  it("drops Z onto Top", () => {
    const pts = new Float32Array([0, 0, 8, 12, 4, 8]);
    expect(projectPolyline(top, pts)).toEqual([[0, 0], [12, 4]]);
  });
});

describe("addProjectedToSketch", () => {
  it("adds a construction line, reusing endpoints", () => {
    const r = addProjectedToSketch(emptySketch(), new Set(), [{ kind: "line", a: [0, 0], b: [10, 0] }]);
    expect(r.added).toBe(1);
    expect(r.sketch.points).toHaveLength(2);
    expect(r.sketch.entities).toEqual([{ type: "line", id: "l1", p1: "p1", p2: "p2" }]);
    expect([...r.construction]).toEqual(["l1"]);
    const again = addProjectedToSketch(r.sketch, r.construction, [{ kind: "line", a: [0, 0], b: [10, 0] }]);
    expect(again.added).toBe(0);
    expect(again.sketch.entities).toHaveLength(1);
  });
});

describe("sketchFaceReferences", () => {
  it("projects the edges that bound the sketch face", () => {
    const body = {
      id: "b1",
      positions: new Float32Array(),
      indices: new Uint32Array(),
      kind: "solid",
      faceInfo: [{ ref: "face:ex.end", start: 0, count: 0, type: "plane" }],
      edges: [
        { ref: "edge:ex.end|ex.side", points: new Float32Array([0, 0, 16, 40, 0, 16]) },
        { ref: "edge:ex.start|ex.side", points: new Float32Array([0, 0, 0, 40, 0, 0]) },
      ],
    } as unknown as RegenBody;
    const f: Feature = {
      id: "sk",
      name: "Sketch 1",
      order: "a",
      kind: "sketch",
      suppressed: false,
      params: { plane: { t: "refs", v: ["face:ex.end"] } },
    };
    const refs = sketchFaceReferences(f, [body], top);
    expect(refs.edges).toHaveLength(1);
    expect(refs.edges[0]?.pts).toEqual([[0, 0], [40, 0]]);
    expect(refs.vertices).toHaveLength(2);
  });
});

describe("curvesFromHit", () => {
  const body = {
    id: "b1",
    positions: new Float32Array(),
    indices: new Uint32Array(),
    kind: "solid",
    faceInfo: [{ ref: "face:ex.end", start: 0, count: 0, type: "plane" }],
    edges: [
      { ref: "edge:ex.end|ex.side", points: new Float32Array([0, 0, 16, 40, 0, 16]) },
      { ref: "edge:ex.start|ex.side", points: new Float32Array([0, 0, 0, 40, 0, 0]) },
    ],
  } as unknown as RegenBody;

  it("projects the edges of a face onto the sketch plane", () => {
    const curves = curvesFromHit({ ref: "face:ex.end", kind: "face", point: [0, 0, 16], depth: 0 }, [body], top);
    expect(curves).toEqual([{ kind: "line", a: [0, 0], b: [40, 0], ref: "edge:ex.end|ex.side" }]);
  });

  it("projects every edge of a body", () => {
    const curves = curvesFromHit({ ref: "body:b1", kind: "body", body: "b1", point: [0, 0, 0], depth: 0 }, [body], top);
    expect(curves).toHaveLength(2);
  });
});

describe("relocatePoint", () => {
  it("moves a fixed point and its Fix constraint together", () => {
    const s = relocatePoint(
      { points: [{ id: "h1", x: 0, y: 0 }], entities: [], constraints: [{ type: "fix", p: "h1", x: 0, y: 0 }] },
      "h1",
      5,
      -2,
    );
    expect(s.points[0]).toEqual({ id: "h1", x: 5, y: -2 });
    expect(s.constraints[0]).toEqual({ type: "fix", p: "h1", x: 5, y: -2 });
  });
});

describe("associative projection (F5)", () => {
  it("links a projected edge, fixes its points and shares corners only with projected points", () => {
    const user = { ...emptySketch(), points: [{ id: "p1", x: 0, y: 0 }] };
    const r = addProjectedToSketch(user, new Set(), [
      { kind: "line", a: [0, 0], b: [40, 0], ref: "edge:a|b" },
      { kind: "line", a: [40, 0], b: [40, 20], ref: "edge:b|c" },
    ]);
    expect(r.added).toBe(2);
    expect(projectionsOf(r.sketch)).toEqual([{ ref: "edge:a|b", line: "l1" }, { ref: "edge:b|c", line: "l2" }]);
    // The user's point at (0, 0) is not taken over; the shared corner (40, 0) is one point.
    const fixed = r.sketch.points.filter((p) => p.fixed).map((p) => p.id);
    expect(fixed).toHaveLength(3);
    expect(fixed).not.toContain("p1");
    expect(projectedPointIds(r.sketch)).toEqual(new Set(fixed));
    // The same edge again adds nothing.
    expect(addProjectedToSketch(r.sketch, r.construction, [{ kind: "line", a: [0, 0], b: [40, 0], ref: "edge:a|b" }]).added).toBe(0);
  });

  it("links circles, arcs and vertices; pins a projected circle's radius for solving", () => {
    const r = addProjectedToSketch(emptySketch(), new Set(), [{ kind: "circle", c: [5, 5], r: 4, ref: "edge:hole" }, { kind: "arc", c: [0, 0], a: [10, 0], b: [0, 10], ref: "edge:cap" }]);
    expect(projectionsOf(r.sketch).map((l) => Object.keys(l).sort().join())).toEqual(["circle,ref", "arc,ref"]);
    const pinned = pinProjected(r.sketch);
    expect(pinned.constraints).toEqual([{ type: "radius", circle: "c1", r: 4 }]);
    const v = addProjectedPoint(r.sketch, [3, 4], "vertex:a|b|c");
    expect(v.created).toBe(true);
    expect(projectionsOf(v.sketch).at(-1)).toEqual({ ref: "vertex:a|b|c", point: v.id });
    expect(addProjectedPoint(v.sketch, [3, 4], "vertex:a|b|c").created).toBe(false);
  });

  it("drops links with the geometry an edit removed, and keeps them through edits that rebuild the sketch", () => {
    const r = addProjectedToSketch(emptySketch(), new Set(), [{ kind: "line", a: [0, 0], b: [40, 0], ref: "edge:a|b" }]);
    const rebuilt = { points: r.sketch.points, entities: r.sketch.entities, constraints: [] };
    expect(projectionsOf(keepProjections(r.sketch, rebuilt))).toHaveLength(1);
    const gone = { ...r.sketch, entities: [] };
    expect(projectionsOf(keepProjections(r.sketch, gone))).toEqual([]);
  });

  it("takes the kernel's exact positions", () => {
    const r = addProjectedToSketch(emptySketch(), new Set(), [{ kind: "circle", c: [5, 5], r: 4, ref: "edge:hole" }]);
    const c = r.sketch.entities[0]!;
    const centre = c.type === "circle" ? c.center : "";
    const out = applyResolved(r.sketch, { points: { [centre]: [5.004, 4.998] }, radii: { [c.id]: 4.05 } });
    expect(out.points.find((p) => p.id === centre)).toMatchObject({ x: 5.004, y: 4.998, fixed: true });
    expect(out.entities[0]).toMatchObject({ r: 4.05 });
    expect(applyResolved(out, undefined)).toBe(out);
  });

  it("recognises an arc and orders its ends counter-clockwise", () => {
    const cw: [number, number][] = [];
    for (let i = 0; i <= 16; i++) {
      const t = Math.PI / 2 - (i / 16) * (Math.PI / 2);
      cw.push([10 * Math.cos(t), 10 * Math.sin(t)]);
    }
    const a = classifyProjected(cw);
    expect(a?.kind).toBe("arc");
    if (a?.kind === "arc") {
      expect(Math.abs(a.c[0]) + Math.abs(a.c[1])).toBeLessThan(1e-3);
      expect(a.a[0]).toBeCloseTo(10);
      expect(a.b[1]).toBeCloseTo(10);
    }
  });
});

describe("pierce points", () => {
  const top = { origin: [0, 0, 5] as [number, number, number], x: [1, 0, 0] as [number, number, number], y: [0, 1, 0] as [number, number, number], n: [0, 0, 1] as [number, number, number] };
  it("estimates where a polyline crosses the plane, the crossing nearest the click", () => {
    // Up through z = 5 at (2, 3), then back down through it at (8, 3).
    const pts = new Float32Array([0, 3, 0, 4, 3, 10, 8, 3, 0]);
    expect(pierceEstimate(top, pts, [0, 0])).toEqual([2, 3]);
    expect(pierceEstimate(top, pts, [9, 3])).toEqual([6, 3]);
    expect(pierceEstimate(top, new Float32Array([0, 0, 0, 1, 0, 1]), [0, 0])).toBeNull();
  });
  it("adds a fixed point linked to the curve, once per curve", () => {
    const r = addPiercePoint(emptySketch(), [2, 3], "edge:a|b");
    expect(r.created).toBe(true);
    expect(projectionsOf(r.sketch)).toEqual([{ ref: "edge:a|b", pierce: r.id }]);
    expect(r.sketch.points.find((p) => p.id === r.id)).toMatchObject({ x: 2, y: 3, fixed: true });
    expect(projectedPointIds(r.sketch).has(r.id)).toBe(true);
    expect(addPiercePoint(r.sketch, [5, 5], "edge:a|b")).toMatchObject({ created: false, id: r.id });
  });
});
