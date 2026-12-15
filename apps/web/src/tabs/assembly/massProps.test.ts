import { describe, expect, it } from "vitest";
import { bodyMass, combineMass, inertiaProblem, meshMassProps, symEigenvalues } from "./massProps";
import type { M16 } from "./model";

/** An axis-aligned box tessellated face by face (corners repeated per face), outward facing. */
function boxMesh(sx: number, sy: number, sz: number, at: [number, number, number] = [0, 0, 0]): Float32Array {
  const q = (a: number[], b: number[], c: number[], d: number[]) => [...a, ...b, ...c, ...a, ...c, ...d];
  const [x0, y0, z0] = at;
  const x1 = x0 + sx, y1 = y0 + sy, z1 = z0 + sz;
  return new Float32Array([
    ...q([x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]),
    ...q([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]),
    ...q([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]),
    ...q([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]),
    ...q([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]),
    ...q([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]),
  ]);
}

/** A closed, indexed cylinder about +z (radius r, height h, base at z = 0), n facets. */
function cylinderMesh(r: number, h: number, n: number): { positions: Float32Array; indices: Uint32Array } {
  const p: number[] = [0, 0, 0, 0, 0, h];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    p.push(r * Math.cos(a), r * Math.sin(a), 0, r * Math.cos(a), r * Math.sin(a), h);
  }
  const idx: number[] = [];
  for (let i = 0; i < n; i++) {
    const b0 = 2 + 2 * i, t0 = b0 + 1, b1 = 2 + 2 * ((i + 1) % n), t1 = b1 + 1;
    idx.push(0, b1, b0, 1, t0, t1, b0, b1, t1, b0, t1, t0);
  }
  return { positions: new Float32Array(p), indices: new Uint32Array(idx) };
}

const rotZ = (deg: number, t: [number, number, number] = [0, 0, 0]): M16 => {
  const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
  return [c, -s, 0, t[0], s, c, 0, t[1], 0, 0, 1, t[2], 0, 0, 0, 1];
};

describe("meshMassProps", () => {
  it("gives a box's volume, centre and principal moments", () => {
    const p = meshMassProps(boxMesh(10, 20, 30), null);
    expect(p.volume).toBeCloseTo(6000, 6);
    expect(p.com).toEqual([expect.closeTo(5, 9), expect.closeTo(10, 9), expect.closeTo(15, 9)]);
    // Unit density: I = V/12 · (b² + c²) ...
    expect(p.inertia[0]).toBeCloseTo((6000 / 12) * (400 + 900), 4);
    expect(p.inertia[4]).toBeCloseTo((6000 / 12) * (100 + 900), 4);
    expect(p.inertia[8]).toBeCloseTo((6000 / 12) * (100 + 400), 4);
    expect(Math.abs(p.inertia[1]) + Math.abs(p.inertia[2]) + Math.abs(p.inertia[5])).toBeLessThan(1e-6);
    expect(p.openMesh).toBe(false);
    expect(p.triangles).toBe(12);
  });

  it("converts to SI with the density (aluminium box 10×20×30 mm)", () => {
    const b = bodyMass(meshMassProps(boxMesh(10, 20, 30), null), 2.7);
    expect(b.mass).toBeCloseTo(6000e-9 * 2700, 12); // 6 cm³ × 2.7 g/cm³ = 16.2 g
    expect(b.com[2]).toBeCloseTo(0.015, 12);
    expect(b.inertia[0]).toBeCloseTo((b.mass / 12) * (0.02 ** 2 + 0.03 ** 2), 14);
  });

  it("matches a cylinder's analytic inertia as the facets get finer", () => {
    const r = 10, h = 40, n = 720;
    const { positions, indices } = cylinderMesh(r, h, n);
    const p = meshMassProps(positions, indices);
    // The inscribed polygon's area, so the comparison is exact for the facets.
    const area = (n / 2) * r * r * Math.sin((2 * Math.PI) / n);
    expect(p.volume / (area * h)).toBeCloseTo(1, 7); // float32 corners
    expect(p.volume / (Math.PI * r * r * h)).toBeCloseTo(1, 4);
    expect(p.com[2]).toBeCloseTo(h / 2, 6);
    expect(Math.hypot(p.com[0], p.com[1])).toBeLessThan(1e-6);
    const V = p.volume;
    expect(p.inertia[8] / ((V * r * r) / 2)).toBeCloseTo(1, 4);
    expect(p.inertia[0] / ((V * (3 * r * r + h * h)) / 12)).toBeCloseTo(1, 4);
    expect(p.inertia[4] / p.inertia[0]).toBeCloseTo(1, 6);
    expect(p.openMesh).toBe(false);
  });

  it("places the mesh with its transform (rotated, translated box)", () => {
    const p = meshMassProps(boxMesh(10, 20, 30), null, rotZ(90, [100, 200, 300]));
    expect(p.volume).toBeCloseTo(6000, 5);
    // Box centre (5, 10, 15) rotated 90° about z → (−10, 5, 15), then moved.
    expect(p.com[0]).toBeCloseTo(90, 6);
    expect(p.com[1]).toBeCloseTo(205, 6);
    expect(p.com[2]).toBeCloseTo(315, 6);
    // The long-in-y box now lies along x: Ixx and Iyy swap.
    expect(p.inertia[0]).toBeCloseTo((6000 / 12) * (100 + 900), 3);
    expect(p.inertia[4]).toBeCloseTo((6000 / 12) * (400 + 900), 3);
  });

  it("flags open and inside-out meshes but keeps |volume|", () => {
    const box = boxMesh(10, 10, 10);
    const open = meshMassProps(box.slice(0, box.length - 18), null);
    expect(open.openMesh).toBe(true);
    const flipped = new Float32Array(box);
    for (let t = 0; t < flipped.length; t += 9) for (let k = 0; k < 3; k++) [flipped[t + 3 + k], flipped[t + 6 + k]] = [flipped[t + 6 + k], flipped[t + 3 + k]];
    const inv = meshMassProps(flipped, null);
    expect(inv.openMesh).toBe(true);
    expect(inv.volume).toBeCloseTo(1000, 6);
    expect(inv.inertia[0]).toBeCloseTo((1000 / 12) * 200, 4);
  });
});

describe("combineMass", () => {
  it("applies the parallel-axis theorem to two cubes", () => {
    const a = bodyMass(meshMassProps(boxMesh(10, 10, 10, [-5, -5, -5]), null, rotZ(0, [-50, 0, 0])), 1);
    const b = bodyMass(meshMassProps(boxMesh(10, 10, 10, [-5, -5, -5]), null, rotZ(0, [50, 0, 0])), 1);
    const c = combineMass([a, b]);
    expect(c.mass).toBeCloseTo(2e-3, 12);
    expect(c.com.map((v) => Math.abs(v) < 1e-12)).toEqual([true, true, true]);
    const own = (1e-3 / 12) * (0.01 ** 2 * 2);
    expect(c.inertia[0]).toBeCloseTo(2 * own, 14);
    expect(c.inertia[4] / (2 * own + 2 * 1e-3 * 0.05 ** 2)).toBeCloseTo(1, 9);
    expect(c.inertia[8] / (2 * own + 2 * 1e-3 * 0.05 ** 2)).toBeCloseTo(1, 9);
  });

  it("expresses the result in a link frame", () => {
    const box = bodyMass(meshMassProps(boxMesh(10, 20, 30), null), 1);
    // The frame sits at the box centre turned 90° about z: the box's long y axis is the frame's x.
    const c = combineMass([box], rotZ(90, [5, 10, 15]));
    expect(c.com.map((v) => Math.abs(v) < 1e-12)).toEqual([true, true, true]);
    expect(c.inertia[0]).toBeCloseTo(box.inertia[4], 15);
    expect(c.inertia[4]).toBeCloseTo(box.inertia[0], 15);
    expect(c.inertia[8]).toBeCloseTo(box.inertia[8], 15);
  });
});

describe("inertia checks", () => {
  it("finds eigenvalues of a rotated diagonal tensor", () => {
    // R diag(1,2,3) Rᵀ with R a 45° turn about z.
    const I = [1.5, -0.5, 0, -0.5, 1.5, 0, 0, 0, 3];
    const e = symEigenvalues(I);
    expect(e[0]).toBeCloseTo(1, 12);
    expect(e[1]).toBeCloseTo(2, 12);
    expect(e[2]).toBeCloseTo(3, 12);
  });

  it("rejects non-physical tensors", () => {
    expect(inertiaProblem([1, 0, 0, 0, 1, 0, 0, 0, 1])).toBeNull();
    expect(inertiaProblem([0, 0, 0, 0, 0, 0, 0, 0, 0])).toMatch(/positive definite/);
    expect(inertiaProblem([1, 0, 0, 0, 1, 0, 0, 0, 3])).toMatch(/triangle/);
    expect(inertiaProblem([1, 0.5, 0, 0, 1, 0, 0, 0, 1])).toMatch(/symmetric/);
  });
});
