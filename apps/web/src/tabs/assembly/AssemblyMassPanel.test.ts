import { describe, expect, it } from "vitest";
import { instanceMassItem } from "./AssemblyMassPanel";
import type { Instance, M16 } from "./model";
import type { RegenBody } from "../../partstudio/regen";
import type { Document } from "../../doc/types";
import { massReport } from "../../massprops/report";
import { boxInertia } from "../../massprops/rigid";
import { lowestPoints } from "../../massprops/stability";

/** A 10 × 20 × 30 mm box part from (0, 0, 0), with the kernel's unit-density tensor. */
function boxBody(id: string, withTensor = true): RegenBody {
  const positions = new Float32Array(24);
  for (let i = 0; i < 8; i++) positions.set([i & 1 ? 10 : 0, i & 2 ? 20 : 0, i & 4 ? 30 : 0], i * 3);
  const indices = new Uint32Array([0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5]);
  return {
    id, name: id, kind: "solid", positions, indices, faceInfo: [],
    mass: { volume: 6000, area: 2200, com: [5, 10, 15], ...(withTensor ? { inertia: boxInertia(6000, 10, 20, 30) } : {}) },
  } as unknown as RegenBody;
}

const doc = (parts: Record<string, Record<string, unknown>>): Document =>
  ({ id: "d", name: "d", tabs: { ps: { id: "ps", name: "Parts", order: "a", kind: { type: "part_studio", variables: {}, features: {}, collections: { parts } } } } }) as unknown as Document;

const inst = (id: string, part: string, transform: M16): Instance => ({ id, name: id, kind: "part", source: { document: "d", tab: "ps", part }, transform, fixed: false, suppressed: false, hidden: false });

const I4: M16 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
/** 90° about Z, then moved 100 mm along X. */
const TURNED: M16 = [0, -1, 0, 100, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

describe("assembly mass properties", () => {
  it("places each instance's exact properties: rotated instances turn their tensor", () => {
    const d = doc({ box: { material: "Aluminium 6061" } });
    const a = instanceMassItem(d, inst("a", "box", I4), boxBody("box"), I4, {})!;
    const b = instanceMassItem(d, inst("b", "box", TURNED), boxBody("box"), TURNED, {})!;
    expect(a).toMatchObject({ density: 2.7, material: "Aluminium 6061", source: "brep", com: [5, 10, 15] });
    // R·(5, 10, 15) + (100, 0, 0) = (90, 5, 15).
    expect(b.com).toEqual([90, 5, 15]);
    // Turned 90° about Z: X and Y moments swap.
    const own = boxInertia(6000, 10, 20, 30);
    expect(b.unitInertia![0]).toBeCloseTo(own[4], 6);
    expect(b.unitInertia![4]).toBeCloseTo(own[0], 6);

    const r = massReport([a, b]);
    expect(r.mass_g).toBeCloseTo(2 * 16.2, 9);
    expect(r.com_mm![0]).toBeCloseTo(47.5, 9);
    // Izz about the joint centre: 2 × own Izz + each 16.2 g at (±42.5, ±2.5) in XY.
    const izz = 2 * 16.2 * (100 + 400) / 12 + 2 * 16.2 * (42.5 ** 2 + 2.5 ** 2);
    expect(r.inertia_g_mm2![8]).toBeCloseTo(izz, 6);
    expect(r.parts.map((p) => p.percent)).toEqual([50, 50]);
  });

  it("an instance without a density is counted and the totals say partial; meshes stand in for missing tensors", () => {
    const d = doc({ box: { material: "Steel" } });
    const a = instanceMassItem(d, inst("a", "box", I4), boxBody("box"), I4, {})!;
    const bare = instanceMassItem(d, inst("b", "other", I4), boxBody("other", false), I4, {})!;
    expect(bare.source).toBe("mesh");
    expect(bare.density).toBeUndefined();
    const r = massReport([a, bare]);
    expect(r).toMatchObject({ partial: true, weighed: 1, unweighed: 1 });
    expect(r.mass_g).toBeCloseTo(6000 * 7.85e-3, 9);
  });

  it("stands on the instances' lowest points", () => {
    const d = doc({ box: { material: "PLA" } });
    const pose = (x: number, y: number): M16 => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, 0, 0, 0, 0, 1];
    const feet = [pose(0, 0), pose(200, 0), pose(200, 200), pose(0, 200)];
    const items = feet.map((p, k) => instanceMassItem(d, inst(`f${k}`, "box", p), boxBody("box"), p, {})!);
    const support = feet.flatMap((p) => lowestPoints(boxBody("box").positions, p));
    const r = massReport(items, { support: { support } });
    expect(r.stability).toMatchObject({ ok: true, inside: true, com_height_mm: 15 });
    // The centre is at (105, 110); the nearest edge of the 210 × 220 stance is 105 mm away (x = 0).
    expect(r.stability!.margin_mm).toBeCloseTo(105, 9);
    expect(r.stability!.tip_angle_deg).toBeCloseTo((Math.atan(105 / 15) * 180) / Math.PI, 9);
  });
});
