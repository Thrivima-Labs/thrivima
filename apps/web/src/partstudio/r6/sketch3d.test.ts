import { describe, expect, it } from "vitest";
import { addPoint, asGeometry, closeChain, EMPTY, linkOf, newChain, removePoint, setMode, summary, withResolved } from "./sketch3d";

describe("3D sketch editing", () => {
  it("chains lines from point to point, and starts over on a new chain", () => {
    let g = EMPTY;
    g = addPoint(g, [0, 0, 0]).geometry;
    g = addPoint(g, [0, 0, 100]).geometry;
    g = addPoint(g, [80, 0, 100]).geometry;
    expect(g.entities).toEqual([
      { id: "l1", type: "line", points: ["p1", "p2"] },
      { id: "l2", type: "line", points: ["p2", "p3"] },
    ]);
    g = addPoint(newChain(g), [0, 50, 0]).geometry;
    expect(g.entities.length).toBe(2);
    expect(summary(g)).toBe("4 points, 2 lines");
  });

  it("extends one spline point by point, and makes an arc from a middle and an end point", () => {
    let g = setMode(addPoint(EMPTY, [0, 0, 0]).geometry, "spline");
    for (const z of [10, 20, 30]) g = addPoint(g, [z, 0, z]).geometry;
    expect(g.entities).toEqual([{ id: "s1", type: "spline", points: ["p1", "p2", "p3", "p4"] }]);
    g = setMode(g, "arc");
    g = addPoint(g, [40, 10, 30]).geometry;
    expect(g.pending).toBe("p5");
    expect(g.entities.length).toBe(1);
    g = addPoint(g, [50, 0, 30]).geometry;
    expect(g.entities[1]).toEqual({ id: "a1", type: "arc", points: ["p4", "p5", "p6"] });
    expect(g.last).toBe("p6");
  });

  it("ties points to what was picked, never to its own curves", () => {
    expect(linkOf({ kind: "vertex", ref: "vertex:a|b|c" }, "s3")).toEqual({ type: "coincident", ref: "vertex:a|b|c" });
    expect(linkOf({ kind: "edge", ref: "edge:a|b" }, "s3")).toEqual({ type: "on_curve", ref: "edge:a|b" });
    expect(linkOf({ kind: "edge", ref: "curve:hx:helix" }, "s3")).toEqual({ type: "on_curve", ref: "curve:hx:helix" });
    expect(linkOf({ kind: "edge", ref: "curve:s3:l1" }, "s3")).toBeNull();
    expect(linkOf({ kind: "face", ref: "face:ex.end" }, "s3")).toBeNull();
    const g = addPoint(EMPTY, [1, 2, 3], { type: "coincident", ref: "vertex:v" }).geometry;
    expect(g.constraints).toEqual([{ type: "coincident", p: "p1", ref: "vertex:v" }]);
  });

  it("removes a point with its curves and links, and closes a chain", () => {
    let g = EMPTY;
    for (const p of [[0, 0, 0], [10, 0, 0], [10, 10, 0]]) g = addPoint(g, p, p[0] === 10 && p[1] === 0 ? { type: "coincident", ref: "vertex:v" } : null).geometry;
    const closed = closeChain(g);
    expect(closed.entities.at(-1)).toEqual({ id: "l3", type: "line", points: ["p3", "p1"] });
    const less = removePoint(g, "p2");
    expect(less.entities).toEqual([]);
    expect(less.constraints).toEqual([]);
    expect(less.last).toBe("p3");
  });

  it("reads stored geometry and takes the kernel's resolved positions", () => {
    const g = asGeometry({ points: [{ id: "p1", x: 0, y: 0, z: 0 }] });
    expect(g.entities).toEqual([]);
    expect(withResolved(g, { p1: [1, 2, 3] }).points[0]).toEqual({ id: "p1", x: 1, y: 2, z: 3 });
    expect(withResolved(g, { p1: [0, 0, 0] })).toBe(g);
  });
});
