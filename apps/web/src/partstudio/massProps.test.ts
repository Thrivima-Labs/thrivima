import { describe, expect, it } from "vitest";
import { lowestPartPoints, partMassItem, planarFaces, type PartMassRow } from "./massProps";
import { massReport } from "../massprops/report";
import { boxInertia } from "../massprops/rigid";

/** A 10 × 20 × 30 mm box as the kernel reports it: unit-density tensor about its centre (mm⁵). */
function boxRow(id: string, at: [number, number, number], extra: Partial<PartMassRow> = {}, withTensor = true): PartMassRow {
  const lo = at, hi: [number, number, number] = [at[0] + 10, at[1] + 20, at[2] + 30];
  const positions = new Float32Array(24);
  for (let i = 0; i < 8; i++) positions.set([i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]], i * 3);
  const indices = new Uint32Array([0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5]);
  const com: [number, number, number] = [at[0] + 5, at[1] + 10, at[2] + 15];
  return {
    body: {
      id, name: id, kind: "solid", positions, indices,
      mass: { volume: 6000, area: 2200, com, ...(withTensor ? { inertia: boxInertia(6000, 10, 20, 30) } : {}) },
      faceInfo: [{ ref: `face:${id}:top`, start: 0, count: 6, type: "plane", area: 200, origin: [at[0], at[1], at[2] + 30], normal: [0, 0, 1] }, { ref: `face:${id}:side`, start: 6, count: 6, type: "plane", area: 600, origin: [at[0], at[1], at[2]], normal: [-1, 0, 0] }],
    },
    ...extra,
  };
}

describe("Component mass items", () => {
  it("weighs a 10×20×30 aluminium box from the kernel's tensor", () => {
    const item = partMassItem(boxRow("a", [0, 0, 0], { material: "Aluminium", mass: 16.2 }));
    expect(item).toMatchObject({ id: "a", volume: 6000, mass: 16.2, source: "brep" });
    expect(item.density).toBeCloseTo(2.7, 12);
    const r = massReport([item], { faces: planarFaces([boxRow("a", [0, 0, 0])]) });
    expect(r.mass_g).toBeCloseTo(16.2, 12);
    expect(r.com_mm).toEqual([5, 10, 15]);
    // Ixx = m(b² + c²)/12 = 16.2 × 1300 / 12 g·mm².
    expect(r.inertia_g_mm2![0]).toBeCloseTo(1755, 9);
    expect(r.dimensions!.largest_face).toMatchObject({ ref: "face:a:side", distance_mm: 5 });
  });

  it("integrates the display mesh when the kernel sent no tensor", () => {
    const item = partMassItem(boxRow("a", [0, 0, 0], { density: 1 }, false));
    expect(item.source).toBe("mesh");
    item.unitInertia!.forEach((v, k) => expect(v).toBeCloseTo(boxInertia(6000, 10, 20, 30)[k], 4));
  });

  it("weighs a mesh-only solid body from its assigned density when b.mass is absent", () => {
    const row = boxRow("m", [0, 0, 0], { material: "Aluminium", density: 2.7 });
    delete row.body.mass;
    const item = partMassItem(row);
    expect(item.source).toBe("mesh");
    expect(item.density).toBeCloseTo(2.7, 12);
    expect(item.volume).toBeCloseTo(6000, 4);
    const r = massReport([item]);
    expect(r.weighed).toBe(1);
    expect(r.unweighed).toBe(0);
    expect(r.mass_g).toBeCloseTo(16.2, 4);
  });

  it("two parts: shares of the mass, partial totals and the stance", () => {
    const rows = [boxRow("a", [0, 0, 0], { mass: 6 }), boxRow("b", [100, 0, 0], { mass: 18 }), boxRow("c", [0, 100, 0])];
    const r = massReport(rows.map(partMassItem), { support: { support: lowestPartPoints(rows) } });
    expect(r).toMatchObject({ weighed: 2, unweighed: 1, partial: true });
    expect(r.parts.map((p) => p.percent)).toEqual([25, 75, undefined]);
    expect(r.com_mm![0]).toBeCloseTo(80, 12);
    expect(r.stability).toMatchObject({ ok: true, inside: true, com_height_mm: 15 });
  });
});
