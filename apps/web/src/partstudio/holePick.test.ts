import { describe, expect, it } from "vitest";
import { circularEdgeCentres, holeCandidates, holePointsOf, nearestCandidate } from "./holePick";
import type { RegenBody } from "./regen";
import { PRINCIPAL_PLANES, type Sketch } from "./sketch/sketchModel";

const top = PRINCIPAL_PLANES["plane:top"];

const rectWithPoints: Sketch = {
  points: [
    { id: "a", x: -15.5, y: -15.5 }, { id: "b", x: 15.5, y: -15.5 }, { id: "c", x: 15.5, y: 15.5 }, { id: "d", x: -15.5, y: 15.5 },
    { id: "h1", x: 0, y: 0 }, { id: "k", x: 30, y: 0 },
  ],
  entities: [
    { type: "line", id: "l1", p1: "a", p2: "b" }, { type: "line", id: "l2", p1: "b", p2: "c" },
    { type: "line", id: "l3", p1: "c", p2: "d" }, { type: "line", id: "l4", p1: "d", p2: "a" },
    { type: "circle", id: "c1", center: "k", r: 3 },
  ],
  constraints: [],
};

const ring = (r: number, z: number): Float32Array => {
  const out: number[] = [];
  for (let i = 0; i <= 48; i++) out.push(r * Math.cos((i / 48) * 2 * Math.PI) + 50, r * Math.sin((i / 48) * 2 * Math.PI), z);
  return new Float32Array(out);
};

describe("hole locations", () => {
  it("a sketch's hole points: lone points and centres, else construction corners", () => {
    expect(holePointsOf(rectWithPoints)).toEqual(["h1", "k"]);
    const corners: Sketch = { ...rectWithPoints, points: rectWithPoints.points.slice(0, 4), entities: rectWithPoints.entities.slice(0, 4) };
    expect(holePointsOf(corners, new Set(["l1", "l2", "l3", "l4"]))).toEqual(["a", "b", "c", "d"]);
    expect(holePointsOf(corners)).toEqual([]);
  });

  it("finds the centre of a round edge", () => {
    const body = { id: "b", edges: [{ ref: "edge:hole|top", points: ring(4, 10) }] } as unknown as RegenBody;
    const [c] = circularEdgeCentres([body]);
    expect(c?.ref).toBe("edge:hole|top");
    expect(c!.center[0]).toBeCloseTo(50, 3);
    expect(c!.center[2]).toBeCloseTo(10, 3);
    expect(c!.radius).toBeCloseTo(4, 2);
  });

  it("finds the centre of an open arc, such as a slot's end", () => {
    const pts: number[] = [];
    for (let i = 0; i <= 24; i++) pts.push(200 + 22 * Math.cos(-Math.PI / 2 + (i / 24) * Math.PI), 22 * Math.sin(-Math.PI / 2 + (i / 24) * Math.PI), 24);
    const body = { id: "b", edges: [{ ref: "edge:cap|top", points: new Float32Array(pts) }, { ref: "edge:side|top", points: new Float32Array([0, 22, 24, 200, 22, 24]) }] } as unknown as RegenBody;
    const cs = circularEdgeCentres([body]);
    expect(cs.map((c) => c.ref)).toEqual(["edge:cap|top"]);
    expect(cs[0]!.center[0]).toBeCloseTo(200, 2);
    expect(cs[0]!.center[2]).toBeCloseTo(24, 3);
    expect(cs[0]!.radius).toBeCloseTo(22, 2);
  });

  it("snaps a click to the nearest point on screen, sketch points first", () => {
    const body = { id: "b", edges: [{ ref: "edge:hole|top", points: ring(4, 0) }] } as unknown as RegenBody;
    const cands = holeCandidates([{ id: "sk2", frame: top, sketch: rectWithPoints, construction: new Set() }], [body]);
    // 1 px per mm, screen = plane x/y.
    const project = (w: [number, number, number]) => ({ x: w[0], y: w[1], visible: true });
    expect(nearestCandidate(cands, project, { x: 15.2, y: -15.9 }, 12)?.ref).toBe("spoint:sk2:b");
    expect(nearestCandidate(cands, project, { x: 49, y: 1 }, 12)).toMatchObject({ kind: "center", ref: "edge:hole|top" });
    expect(nearestCandidate(cands, project, { x: 200, y: 200 }, 12)).toBeNull();
  });
});
