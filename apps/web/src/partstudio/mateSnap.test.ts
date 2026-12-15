/**
 * Mate snap points in the Component: what a hover shows and a click takes on
 * a plate with a hole, and the triads an open Mate dialog draws.
 */
import { describe, expect, it } from "vitest";
import { mateDialogTriads, mateSnapAt, sameSnap, type SnapBody } from "./mateSnap";

type V = [number, number, number];
const line = (ref: string, a: V, b: V) => ({ ref, points: new Float32Array([...a, ...a.map((c, k) => (c + b[k]) / 2), ...b]) });
const circle = (ref: string, c: V, r: number, n = 24) => {
  const pts: number[] = [];
  for (let i = 0; i <= n; i++) pts.push(c[0] + r * Math.cos((2 * Math.PI * (i % n)) / n), c[1] + r * Math.sin((2 * Math.PI * (i % n)) / n), c[2]);
  return { ref, points: new Float32Array(pts) };
};

/** A 40 × 20 × 10 plate (Extrude e1) with a Ø6 hole (h1) at (30, 10): the top face and what bounds it. */
function plate(): SnapBody {
  const c: V[] = [[0, 0, 10], [40, 0, 10], [40, 20, 10], [0, 20, 10]];
  const edges = [0, 1, 2, 3].map((i) => line(`edge:e1.side_${i}|e1.top`, c[i], c[(i + 1) % 4]));
  // Vertical edges, so the top corners are corners (three faces meet there).
  for (let i = 0; i < 4; i++) edges.push(line(`edge:${[`e1.side_${(i + 3) % 4}`, `e1.side_${i}`].sort().join("|")}`, [c[i][0], c[i][1], 0], c[i]));
  edges.push(circle("edge:e1.top|h1.bore", [30, 10, 10], 3));
  return {
    id: "b1",
    faceInfo: [
      { ref: "face:e1.top", type: "plane", origin: [19, 10, 10], normal: [0, 0, 1] },
      { ref: "face:e1.side_0", type: "plane", origin: [20, 0, 5], normal: [0, -1, 0] },
      { ref: "face:h1.bore", type: "cylinder", origin: [30, 10, 5], axis: { origin: [30, 10, 0], dir: [0, 0, 1] }, class: "hole", concave: true },
    ],
    edges,
  };
}
// Top view, 10 px per mm.
const project = (p: V) => ({ x: p[0] * 10, y: p[1] * 10, visible: true });
const round = (v: readonly number[]) => v.map((c) => Math.round(c * 1000) / 1000);

describe("snap points while a Mate pick is made", () => {
  const bodies = [plate()];
  const face = { ref: "face:e1.top", kind: "face" };

  it("shows the face's centre, hole centre, edge midpoints and corners", () => {
    const s = mateSnapAt(bodies, face, project, { x: 100, y: 60 })!;
    expect(s.points.map((p) => p.kind).sort()).toEqual(["centre", "corner", "corner", "corner", "corner", "hole", "midpoint", "midpoint", "midpoint", "midpoint"]);
    // Far from every point: the face itself, as a click did before snapping.
    expect(s.pick?.ref).toBe("face:e1.top");
  });

  it("takes the hole's rim near its centre, an edge near its middle, a corner near it", () => {
    const hole = mateSnapAt(bodies, face, project, { x: 305, y: 96 })!.pick!;
    expect([hole.ref, hole.kind, round(hole.at)]).toEqual(["edge:e1.top|h1.bore", "hole", [30, 10, 10]]);
    expect(mateSnapAt(bodies, face, project, { x: 195, y: 8 })!.pick?.ref).toBe("edge:e1.side_0|e1.top");
    expect(mateSnapAt(bodies, face, project, { x: 396, y: 195 })!.pick?.ref).toBe("vertex:e1.side_1|e1.side_2|e1.top");
  });

  it("keeps an edge or vertex the view picked, shown where its connector goes", () => {
    const rim = mateSnapAt(bodies, { ref: "edge:e1.top|h1.bore", kind: "edge" }, project, { x: 330, y: 100 })!;
    expect(rim.pick?.kind).toBe("hole");
    expect(round(rim.pick!.at)).toEqual([30, 10, 10]);
    expect(rim.points.some((p) => p.ref === "face:e1.top")).toBe(true);
    const corner = mateSnapAt(bodies, { ref: "vertex:e1.side_0|e1.side_1|e1.top", kind: "vertex" }, project, null)!;
    expect(corner.pick).toMatchObject({ kind: "corner", at: [40, 0, 10] });
  });

  it("offers nothing off the parts, on planes, or on a part being dragged", () => {
    expect(mateSnapAt(bodies, null, project, { x: 0, y: 0 })).toBeNull();
    expect(mateSnapAt(bodies, { ref: "plane:top", kind: "plane" }, project, null)).toBeNull();
    expect(mateSnapAt([{ ...plate(), matrix: new Float32Array(16) }], face, project, null)).toBeNull();
  });

  it("calls two hovers over the same spot the same", () => {
    const a = mateSnapAt(bodies, face, project, { x: 100, y: 60 });
    expect(sameSnap(a, mateSnapAt(bodies, face, project, { x: 110, y: 70 }))).toBe(true);
    expect(sameSnap(a, mateSnapAt(bodies, face, project, { x: 305, y: 96 }))).toBe(false);
  });
});

describe("the Mate dialog's triads", () => {
  const bodies = [plate()];
  it("draws each pick where its connector is, named by its field and point", () => {
    const d = mateDialogTriads(
      [
        { key: "first", label: "Stays", ref: "edge:e1.top|h1.bore" },
        { key: "second", label: "Moves", ref: "vertex:e1.side_0|e1.side_1|e1.top" },
      ],
      bodies,
      undefined,
      null,
    );
    expect(d.map((t) => [t.role, t.label, round(t.frame.origin)])).toEqual([
      ["a", "Stays · Hole centre", [30, 10, 10]],
      ["b", "Moves · Corner", [40, 0, 10]],
    ]);
    expect(d.every((t) => t.pending)).toBe(true);
  });

  it("takes an origin plane as a plane, but a face by its centre", () => {
    const d = mateDialogTriads(
      [{ key: "first", label: "Stays", ref: "plane:top" }, { key: "second", label: "Moves", ref: "face:e1.top" }],
      bodies,
      { "plane:top": { origin: [0, 0, 0], n: [0, 0, 1] }, "face:e1.top": { origin: [0, 0, 99], n: [0, 0, 1] } },
      null,
    );
    expect(d.map((t) => [t.label, t.frame.origin])).toEqual([["Stays · Plane", [0, 0, 0]], ["Moves · Centre", [19, 10, 10]]]);
  });

  it("shows the placed mate as one joint once the preview has put the part there", () => {
    const d = mateDialogTriads([{ key: "first", label: "Stays", ref: "face:e1.top" }], bodies, undefined, {
      name: "Mate 2",
      connectors: [{ origin: [30, 10, 10], z: [0, 0, 1] }, { origin: [30, 10, 10], z: [0, 0, -1] }],
    });
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ role: "joint", label: "Mate 2", pending: false });
    // X by the kernel's rule (mate.rs perpendicular): X × Z for a Z near the world Z.
    expect(d[0].frame.x).toEqual([0, -1, 0]);
  });
});
