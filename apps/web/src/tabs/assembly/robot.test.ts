import { describe, expect, it } from "vitest";
import { candidatePairs, mergeClashes, pairKey } from "./clashPairs";
import { convexHull, decimate, weld } from "./meshSimplify";
import { meshMassProps } from "./massProps";
import type { Box, Instance, Mate } from "./model";
import { rebaseValues, robotOf, zeroedMate } from "./robot";

const mate = (over: Partial<Mate>): Mate => ({ id: "m", name: "joint", kind: "revolute", a: "ca", b: "cb", offset: [0, 0, 0], angle_offset: 0, flip: false, limits: [], suppressed: false, ...over });

describe("joint zero", () => {
  it("moves a rotation's zero into its angle offset, the short way round", () => {
    expect(zeroedMate(mate({}), 30).angle_offset).toBe(30);
    expect(zeroedMate(mate({ angle_offset: 170 }), 30).angle_offset).toBe(-160);
    // A flipped mate measures the other way round.
    expect(zeroedMate(mate({ flip: true, angle_offset: 10 }), 30).angle_offset).toBe(-20);
  });

  it("moves a slide's zero along its axis and leaves other kinds alone", () => {
    expect(zeroedMate(mate({ kind: "slider", offset: [1, 2, 3] }), 5).offset).toEqual([1, 2, 8]);
    expect(zeroedMate(mate({ kind: "slider", flip: true }), 5).offset).toEqual([0, 0, -5]);
    const f = mate({ kind: "fastened" });
    expect(zeroedMate(f, 5)).toBe(f);
  });

  it("rebases saved values so they name the same physical pose", () => {
    expect(rebaseValues({ a: 40, b: 10 }, { a: 30, c: 5 })).toEqual({ a: 10, b: 10 });
  });
});

describe("robot of an assembly", () => {
  const inst = (id: string, fixed = false): Instance => ({ id, name: id, kind: "part", source: { document: "d", tab: "t", part: id }, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], fixed, suppressed: false, hidden: false });
  it("makes links from groups and lone jointed parts, rooted at the fixed one", () => {
    const r = robotOf({
      instances: [inst("base", true), inst("screw"), inst("arm"), inst("free")],
      groups: [{ id: "g1", name: "Base", instances: ["base", "screw"] }],
      mates: [mate({ id: "j1", a: "c1", b: "c2", limits: [{ dof: "rz", min: -90, max: 90 }] })],
      connectors: { c1: { id: "c1", instance: "base", origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 0, 1] }, c2: { id: "c2", instance: "arm", origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 0, 1] } },
      value: () => 12,
    });
    expect(r.links.map((l) => l.id)).toEqual(["g1", "solo:arm"]);
    expect(r.root).toBe("g1");
    expect(r.joints[0]).toMatchObject({ a: "g1", b: "solo:arm", kind: "revolute", value: 12, min: -90, max: 90 });
    expect(r.chain?.joints.map((j) => j.id)).toEqual(["j1"]);
    expect(r.linkOf.get("free")).toBeUndefined();
  });
});

describe("interference pairs", () => {
  const box = (x: number, w = 10): Box => ({ min: [x, 0, 0], max: [x + w, 10, 10] });
  it("keeps pairs of different links whose boxes touch, minus the ignored ones", () => {
    const boxes = new Map([["a", box(0)], ["b", box(5)], ["c", box(8)], ["d", box(100)]]);
    const link: Record<string, string> = { a: "L1", b: "L1", c: "L2", d: "L2" };
    expect(candidatePairs(boxes, (id) => link[id], new Set())).toEqual([["a", "c"], ["b", "c"]]);
    expect(candidatePairs(boxes, (id) => link[id], new Set([pairKey("c", "a")]))).toEqual([["b", "c"]]);
  });

  it("merges clashes along a motion into spans", () => {
    const c = (a: string, b: string, d: number) => ({ a, b, penetration_depth: d, volume_estimate: d * 10 });
    const m = mergeClashes([{ t: 0, clashes: [] }, { t: 1, clashes: [c("b", "a", 0.5)] }, { t: 2, clashes: [c("a", "b", 2)] }, { t: 3, clashes: [c("x", "y", 1)] }]);
    expect(m).toEqual([{ a: "a", b: "b", from: 1, to: 2, depth: 2, volume: 20, at: 2 }, { a: "x", b: "y", from: 3, to: 3, depth: 1, volume: 10, at: 3 }]);
  });
});

describe("robot meshes", () => {
  // A UV sphere: plenty of triangles to take away.
  const sphere = (n: number) => {
    const P: number[] = [], I: number[] = [];
    for (let i = 0; i <= n; i++) for (let j = 0; j <= 2 * n; j++) {
      const t = (Math.PI * i) / n, f = (Math.PI * j) / n;
      P.push(10 * Math.sin(t) * Math.cos(f), 10 * Math.sin(t) * Math.sin(f), 10 * Math.cos(t));
    }
    const w = 2 * n + 1;
    for (let i = 0; i < n; i++) for (let j = 0; j < 2 * n; j++) {
      const a = i * w + j, b = a + 1, c = a + w, d = c + 1;
      I.push(a, c, b, b, c, d);
    }
    return { positions: new Float32Array(P), indices: new Uint32Array(I) };
  };

  it("decimates to about the asked share and keeps the shape", () => {
    const s = sphere(40);
    const full = weld(s.positions, s.indices);
    const d = decimate(s.positions, s.indices, 0.2);
    const tris = d.indices.length / 3, before = full.indices.length / 3;
    expect(tris).toBeLessThan(before * 0.3);
    expect(tris).toBeGreaterThan(before * 0.1);
    const v0 = meshMassProps(full.positions, full.indices).volume, v1 = meshMassProps(d.positions, d.indices).volume;
    expect(Math.abs(v1 - v0) / v0).toBeLessThan(0.08);
  });

  it("wraps points in a closed convex hull", () => {
    const s = sphere(12);
    const h = convexHull(s.positions)!;
    const m = meshMassProps(h.positions, h.indices);
    expect(m.openMesh).toBe(false);
    expect(m.volume).toBeGreaterThan(0.9 * (4 / 3) * Math.PI * 1000);
    expect(convexHull(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]))).toBeNull();
  });
});
