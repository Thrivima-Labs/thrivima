/**
 * Mate points: the kernel's connector rule (gc-features regen/mate.rs
 * `mate_pick`) on rebuild data, the snap points of a box's top face with a
 * hole in it, and mate_points through the engine with a fake rebuild.
 */
import { describe, expect, it } from "vitest";
import { createEngine } from "./engine";
import { connectorAt, facePoints, matePoints, nearestPoint } from "./matePoints";
import { emptyDoc, wasmHost } from "./testing/wasmHost";
import type { BodyView, EdgeInfo, FaceInfo, RegenView } from "./types";

type V = [number, number, number];

const line = (ref: string, a: V, b: V): EdgeInfo => {
  const pts: number[] = [];
  for (let i = 0; i <= 4; i++) pts.push(...a.map((c, k) => c + ((b[k] - c) * i) / 4));
  return { ref, points: new Float32Array(pts) };
};
const circle = (ref: string, c: V, r: number, n = 32): EdgeInfo => {
  const pts: number[] = [];
  for (let i = 0; i <= n; i++) {
    const t = (2 * Math.PI * (i % n)) / n;
    pts.push(c[0] + r * Math.cos(t), c[1] + r * Math.sin(t), c[2]);
  }
  return { ref, points: new Float32Array(pts) };
};

/**
 * A 40 × 20 × 10 block from Extrude e1 (corner at the origin), with a Ø6
 * through hole h1 at (30, 10). Names as gc-features makes them: edges are
 * the sorted names of their two faces.
 */
function block(): { faces: FaceInfo[]; edges: EdgeInfo[] } {
  const faces: FaceInfo[] = [
    { ref: "face:e1.top", type: "plane", origin: [19.06, 10, 10], normal: [0, 0, 1] },
    { ref: "face:e1.bottom", type: "plane", origin: [19.06, 10, 0], normal: [0, 0, -1] },
    { ref: "face:e1.side_0", type: "plane", origin: [20, 0, 5], normal: [0, -1, 0] },
    { ref: "face:e1.side_1", type: "plane", origin: [40, 10, 5], normal: [1, 0, 0] },
    { ref: "face:e1.side_2", type: "plane", origin: [20, 20, 5], normal: [0, 1, 0] },
    { ref: "face:e1.side_3", type: "plane", origin: [0, 10, 5], normal: [-1, 0, 0] },
    { ref: "face:h1.bore", type: "cylinder", origin: [30, 10, 5], axis: { origin: [30, 10, 0], dir: [0, 0, 1] }, radius: 3, concave: true, class: "hole" },
  ];
  const c: V[] = [[0, 0, 0], [40, 0, 0], [40, 20, 0], [0, 20, 0]];
  const up = (p: V): V => [p[0], p[1], 10];
  const edges: EdgeInfo[] = [];
  for (let i = 0; i < 4; i++) {
    const a = c[i], b = c[(i + 1) % 4];
    edges.push(line(`edge:e1.side_${i}|e1.top`, up(a), up(b)));
    edges.push(line(`edge:e1.bottom|e1.side_${i}`, a, b));
    const s = [`e1.side_${(i + 3) % 4}`, `e1.side_${i}`].sort().join("|");
    edges.push(line(`edge:${s}`, a, up(a)));
  }
  edges.push(circle("edge:e1.top|h1.bore", [30, 10, 10], 3));
  edges.push(circle("edge:e1.bottom|h1.bore", [30, 10, 0], 3));
  return { faces, edges };
}

const near = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-3;

describe("the kernel's connector rule", () => {
  const { faces, edges } = block();
  it("puts a planar face at its centre along its outward normal", () => {
    expect(connectorAt("face:e1.top", faces, edges)).toEqual({ kind: "centre", at: [19.06, 10, 10], dir: [0, 0, 1] });
  });
  it("puts a round face on its axis, level with its centre", () => {
    expect(connectorAt("face:h1.bore", faces, edges)).toEqual({ kind: "axis", at: [30, 10, 5], dir: [0, 0, 1] });
  });
  it("puts a hole's rim at the hole's centre, along its axis", () => {
    const c = connectorAt("edge:e1.top|h1.bore", faces, edges)!;
    expect(c.kind).toBe("hole");
    expect(near(c.at, [30, 10, 10])).toBe(true);
    expect(Math.abs(c.dir[2])).toBeCloseTo(1, 6);
  });
  it("puts a straight edge at its middle, along it", () => {
    const c = connectorAt("edge:e1.side_0|e1.top", faces, edges)!;
    expect(c.kind).toBe("midpoint");
    expect(near(c.at, [20, 0, 10])).toBe(true);
    expect(c.dir).toEqual([1, 0, 0]);
  });
  it("puts a vertex at the point, with +Z as its axis", () => {
    expect(connectorAt("vertex:e1.side_0|e1.side_1|e1.top", faces, edges)).toEqual({ kind: "corner", at: [40, 0, 10], dir: [0, 0, 1] });
  });
  it("calls a circle a hole only on a hole's faces", () => {
    const boss = faces.map((f) => (f.ref === "face:h1.bore" ? { ...f, class: "boss", concave: false } : f));
    expect(connectorAt("edge:e1.top|h1.bore", boss, edges)?.kind).toBe("circle");
  });
  it("knows nothing of refs that are not on the part", () => {
    expect(connectorAt("face:nope", faces, edges)).toBeNull();
    expect(connectorAt("vertex:x|y|z", faces, edges)).toBeNull();
    expect(connectorAt("plane:top", faces, edges)).toBeNull();
  });
});

describe("snap points of a face", () => {
  const { faces, edges } = block();
  it("offers the top face's centre, the hole's centre, four edge midpoints and four corners", () => {
    const pts = facePoints("face:e1.top", faces, edges);
    const by = (k: string) => pts.filter((p) => p.kind === k);
    expect(by("centre").map((p) => p.ref)).toEqual(["face:e1.top"]);
    expect(by("hole").map((p) => p.ref)).toEqual(["edge:e1.top|h1.bore"]);
    expect(by("midpoint").map((p) => p.ref).sort()).toEqual([0, 1, 2, 3].map((i) => `edge:e1.side_${i}|e1.top`));
    expect(by("corner")).toHaveLength(4);
    expect(by("corner").every((p) => p.at[2] === 10 && p.ref.includes("e1.top"))).toBe(true);
    expect(pts).toHaveLength(10);
    // Each point is where the kernel would put its ref's connector.
    for (const p of pts) expect(connectorAt(p.ref, faces, edges)?.at).toEqual(p.at);
  });
  it("offers a bore's axis and the centres of both of its rims", () => {
    const pts = facePoints("face:h1.bore", faces, edges);
    expect(pts.map((p) => [p.kind, p.at.map((c) => Math.round(c * 1000) / 1000)])).toEqual([
      ["axis", [30, 10, 5]],
      ["hole", [30, 10, 10]],
      ["hole", [30, 10, 0]],
    ]);
  });
  it("keeps the face's own pick where a circle is centred on it", () => {
    const disc = [{ ref: "face:d.top", type: "plane", origin: [0, 0, 2], normal: [0, 0, 1] }];
    const pts = facePoints("face:d.top", disc, [circle("edge:d.side|d.top", [0, 0, 2], 5)]);
    expect(pts.map((p) => p.ref)).toEqual(["face:d.top"]);
  });
  it("finds the nearest on screen within the radius", () => {
    const pts = facePoints("face:e1.top", faces, edges);
    const project = (p: V) => ({ x: p[0] * 10, y: p[1] * 10, visible: true });
    expect(nearestPoint(pts, project, { x: 298, y: 104 }, 20)?.ref).toBe("edge:e1.top|h1.bore");
    expect(nearestPoint(pts, project, { x: 395, y: 5 }, 20)?.ref).toBe("vertex:e1.side_0|e1.side_1|e1.top");
    expect(nearestPoint(pts, project, { x: 100, y: 60 }, 20)).toBeNull();
  });
  it("lists a whole part once per ref", () => {
    const all = matePoints(faces, edges);
    expect(new Set(all.map((p) => p.ref)).size).toBe(all.length);
    expect(all.filter((p) => p.kind === "corner")).toHaveLength(8);
    expect(all.filter((p) => p.kind === "hole")).toHaveLength(2);
  });
});

describe("mate_points", () => {
  const regen = (): RegenView => {
    const { faces, edges } = block();
    const part: BodyView = { id: "b1", name: "Plate", faces, edges, bbox: { min: [0, 0, 0], max: [40, 20, 10] } };
    return { bodies: [part, { id: "b2", name: "Pin", faces: [], edges: [] }], features: {} };
  };
  const engine = () => createEngine(wasmHost(emptyDoc(), { regen }));

  it("lists a part's points with the ref for each, holes and centres first, capped", async () => {
    const r = await engine().run("mate_points", { part: "Plate", limit: 3 });
    expect(r).toMatchObject({ ok: true, part: { id: "b1", ref: "body:b1", name: "Plate" }, total: 29 });
    const pts = r.points as { kind: string; ref: string; at_mm: number[]; on: string[] }[];
    expect(pts.map((p) => p.kind)).toEqual(["hole centre", "hole centre", "axis"]);
    expect(pts[0].on).toEqual(["face:e1.top", "face:h1.bore"]);
    expect(String(r.note)).toMatch(/26 more/);
  });

  it("sorts nearest first to a ref or a point, and filters by kind", async () => {
    const e = engine();
    const byRef = await e.run("mate_points", { part: "body:b1", near: "edge:e1.top|h1.bore", limit: 2 });
    expect((byRef.points as { ref: string; distance_mm: number }[]).map((p) => [p.ref, p.distance_mm])).toEqual([
      ["edge:e1.top|h1.bore", 0],
      ["face:h1.bore", 5],
    ]);
    const corners = await e.run("mate_points", { part: "b1", near: [41, -1, 11], kinds: ["corner"], limit: 1 });
    expect(corners.points).toEqual([{ kind: "corner", ref: "vertex:e1.side_0|e1.side_1|e1.top", at_mm: [40, 0, 10], dir: [0, 0, 1], on: ["face:e1.side_0", "face:e1.side_1", "face:e1.top"], distance_mm: 1.732 }]);
    expect(corners.total).toBe(8);
  });

  it("names the parts when the part is unknown, and refuses a bad near", async () => {
    const e = engine();
    expect((await e.run("mate_points", { part: "Bracket" })).error).toMatch(/No part "Bracket"; parts: Plate \(body:b1\), Pin \(body:b2\)/);
    expect((await e.run("mate_points", { part: "Plate", near: "face:nope" })).error).toMatch(/near "face:nope"/);
  });
});
