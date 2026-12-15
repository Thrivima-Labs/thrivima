import { describe, expect, it } from "vitest";
import { meshMassProps } from "./mesh";
import { boxInertia, combineRigid, cylinderInertia, gyrationRadii, inertiaAtDensity, rotateTensor, symEigen, transformRigid, type M16, type V3 } from "./rigid";
import { convexHull, lowestPoints, stability } from "./stability";
import { massReport, reportTable, roundedReport } from "./report";

const near = (a: readonly number[], b: readonly number[], tol: number) => a.forEach((v, k) => expect(Math.abs(v - b[k])).toBeLessThanOrEqual(tol));
const rel = (a: number, b: number) => Math.abs(a - b) / Math.max(Math.abs(b), 1e-300);

/** Closed box mesh (12 triangles, outward) from `lo` to `hi`. */
function boxMesh(lo: V3, hi: V3): { positions: number[]; indices: number[] } {
  const positions: number[] = [];
  for (let i = 0; i < 8; i++) positions.push(i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]);
  const indices = [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5];
  return { positions, indices };
}

/** Closed cylinder mesh, axis Z, base at z = 0. */
function cylinderMesh(r: number, h: number, n: number): { positions: number[]; indices: number[] } {
  const positions = [0, 0, 0, 0, 0, h];
  for (let i = 0; i < n; i++) {
    const t = (2 * Math.PI * i) / n;
    positions.push(r * Math.cos(t), r * Math.sin(t), 0, r * Math.cos(t), r * Math.sin(t), h);
  }
  const indices: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = 2 + 2 * i, b = 2 + 2 * ((i + 1) % n);
    indices.push(0, b, a, 1, a + 1, b + 1, a, b, a + 1, b, b + 1, a + 1);
  }
  return { positions, indices };
}

/** Row-major rotation about a unit axis, then a translation. */
function motion(axis: V3, angle: number, t: V3): M16 {
  const [x, y, z] = axis, c = Math.cos(angle), s = Math.sin(angle), C = 1 - c;
  return [x * x * C + c, x * y * C - z * s, x * z * C + y * s, t[0], y * x * C + z * s, y * y * C + c, y * z * C - x * s, t[1], z * x * C - y * s, z * y * C + x * s, z * z * C + c, t[2], 0, 0, 0, 1];
}
const rot9 = (m: M16) => [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]];

describe("rigid mass properties", () => {
  it("a 10×20×30 mm box: mass, centre, tensor, principal moments and gyration radii", () => {
    const { positions, indices } = boxMesh([1, 2, 3], [11, 22, 33]);
    const p = meshMassProps(positions, indices);
    expect(rel(p.volume, 6000)).toBeLessThan(1e-12);
    near(p.com, [6, 12, 18], 1e-9);
    // Aluminium, 2.70 g/cm³: 16.2 g.
    const mass = 6000 * 2.7e-3;
    const I = inertiaAtDensity(p.inertia, 2.7);
    near(I, boxInertia(mass, 10, 20, 30), 1e-6);
    // Ixx = m(b² + c²)/12 = 16.2 × 1300 / 12 = 1755 g·mm².
    expect(I[0]).toBeCloseTo(1755, 6);
    const e = symEigen(I);
    near(e.values, [16.2 * 500 / 12, 16.2 * 1000 / 12, 1755], 1e-6);
    // The smallest moment is about the longest edge (Z, 30 mm).
    near(e.vectors[0], [0, 0, 1], 1e-9);
    near(gyrationRadii(e.values, mass), [Math.sqrt(500 / 12), Math.sqrt(1000 / 12), Math.sqrt(1300 / 12)], 1e-9);
  });

  it("a cylinder: the mesh integral converges on the closed form", () => {
    const [r, h] = [15, 40];
    const { positions, indices } = cylinderMesh(r, h, 720);
    const p = meshMassProps(positions, indices);
    const vol = Math.PI * r * r * h;
    expect(rel(p.volume, vol)).toBeLessThan(1e-4);
    const exact = cylinderInertia(vol, r, h);
    expect(rel(p.inertia[0], exact[0])).toBeLessThan(2e-4);
    expect(rel(p.inertia[8], exact[8])).toBeLessThan(2e-4);
    near(p.com, [0, 0, h / 2], 1e-9);
  });

  it("rotating a tensor keeps its principal moments and turns its axes", () => {
    const I = cylinderInertia(10, 15, 40);
    const m = motion([1 / Math.SQRT2, 0, 1 / Math.SQRT2], 0.7, [5, -3, 2]);
    const turned = rotateTensor(I, rot9(m));
    const e = symEigen(turned);
    const sorted = [I[0], I[4], I[8]].sort((a, b) => a - b);
    near(e.values, sorted, 1e-9);
    // The odd moment (the axis, Izz = mr²/2 here the smallest) is along R·Z.
    const axisZ = [m[2], m[6], m[10]];
    expect(Math.abs(e.vectors[0][0] * axisZ[0] + e.vectors[0][1] * axisZ[1] + e.vectors[0][2] * axisZ[2])).toBeCloseTo(1, 9);
    // Orthonormal, each along the positive side of its largest component.
    const [a, b, c] = e.vectors;
    const d = (u: V3, v: V3) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    near([d(a, a), d(b, b), d(c, c), d(a, b), d(a, c), d(b, c)], [1, 1, 1, 0, 0, 0], 1e-12);
    for (const v of e.vectors) expect(v.reduce((m, x) => (Math.abs(x) > Math.abs(m) ? x : m), 0)).toBeGreaterThan(0);
    near(symEigen(boxInertia(1, 10, 20, 30)).vectors.flat(), [0, 0, 1, 0, 1, 0, 1, 0, 0], 0);
  });

  it("two bodies: the parallel-axis theorem", () => {
    // Two 100 g, 10 mm cubes 100 mm apart on X.
    const cube = boxInertia(100, 10, 10, 10);
    const t = combineRigid([
      { mass: 100, com: [-50, 0, 0], inertia: cube },
      { mass: 100, com: [50, 0, 0], inertia: cube },
    ]);
    expect(t.mass).toBe(200);
    near(t.com, [0, 0, 0], 1e-12);
    const own = (100 * 200) / 12;
    // About X nothing moves; about Y and Z each cube adds m·d² = 100 × 50².
    near(t.inertia, [2 * own, 0, 0, 0, 2 * own + 2 * 100 * 2500, 0, 0, 0, 2 * own + 2 * 100 * 2500], 1e-9);
    // Off-centre pair: the products appear with the negated sign (Ixy = −Σ m x y).
    const off = combineRigid([
      { mass: 1, com: [10, 10, 0], inertia: [0, 0, 0, 0, 0, 0, 0, 0, 0] },
      { mass: 1, com: [-10, -10, 0], inertia: [0, 0, 0, 0, 0, 0, 0, 0, 0] },
    ]);
    expect(off.inertia[1]).toBeCloseTo(-200, 12);
  });

  it("placing then combining equals combining then placing", () => {
    const a = { mass: 30, com: [10, 0, 5] as V3, inertia: boxInertia(30, 10, 20, 30) };
    const b = { mass: 70, com: [-20, 40, 0] as V3, inertia: cylinderInertia(70, 8, 50) };
    const m = motion([0, 0.6, 0.8], 1.1, [100, 200, -50]);
    const left = combineRigid([transformRigid(a, m), transformRigid(b, m)]);
    const right = transformRigid(combineRigid([a, b]), m);
    near(left.com, right.com, 1e-9);
    near(left.inertia, right.inertia, 1e-7);
  });

  it("matches the mesh integral of a turned and moved box", () => {
    const { positions, indices } = boxMesh([0, 0, 0], [10, 20, 30]);
    const m = motion([0, 0, 1], Math.PI / 6, [100, 50, 0]);
    const placed = meshMassProps(positions, indices, m);
    const own = meshMassProps(positions, indices);
    const moved = transformRigid({ mass: own.volume, com: own.com, inertia: own.inertia }, m);
    near(moved.com, placed.com, 1e-9);
    near(moved.inertia, placed.inertia, 1e-4);
    // Same sign as the kernel's test (crates/gc-occt/tests/inertia.rs): Ixy > 0.
    expect(placed.inertia[1]).toBeGreaterThan(0);
  });
});

describe("stability", () => {
  const square: V3[] = [[-100, -100, 0], [100, -100, 0], [100, 100, 0], [-100, 100, 0], [0, 0, 0]];
  it("margin, tip-over angle and the directional margins of a square stance", () => {
    const s = stability({ com: [20, 0, 100], support: square });
    expect(s.ok && s.inside).toBe(true);
    expect(s.comHeight).toBe(100);
    near(s.groundPoint, [20, 0, 0], 1e-12);
    expect(s.margin).toBeCloseTo(80, 12);
    expect(s.tipAngleDeg).toBeCloseTo((Math.atan(0.8) * 180) / Math.PI, 9);
    near(s.weakest!.outward, [1, 0, 0], 1e-12);
    expect(s.directional).toEqual({ "+X": 80, "-X": 120, "+Y": 100, "-Y": 100 });
    expect(s.directionalAngleDeg["-X"]).toBeCloseTo((Math.atan(1.2) * 180) / Math.PI, 9);
    expect(s.polygon).toHaveLength(4);
  });
  it("a centre outside the stance tips over (negative margin)", () => {
    const s = stability({ com: [150, 0, 100], support: square });
    expect(s.inside).toBe(false);
    expect(s.margin).toBeCloseTo(-50, 12);
    expect(s.tipAngleDeg).toBeLessThan(0);
  });
  it("the ground is the lowest support; wheels on a line do not stand", () => {
    const raised = stability({ com: [0, 0, 60], support: [[-50, -50, 10], [50, -50, 10], [0, 50, 10]] });
    expect(raised.comHeight).toBe(50);
    const line = stability({ com: [0, 0, 50], support: [[-50, 0, 0], [50, 0, 0], [0, 0, 0]] });
    expect(line.ok).toBe(false);
    expect(line.problem).toMatch(/line/);
  });
  it("finds the points a body stands on", () => {
    const wheel = cylinderMesh(30, 10, 64);
    // Axis along X: a wheel standing on its rim at z = -30.
    const m: M16 = [0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 0, 1];
    const pts = lowestPoints(wheel.positions, m, [0, 0, 1], 0.5);
    expect(pts.length).toBeGreaterThanOrEqual(2);
    // The bottom vertex and its neighbours within the 0.5 mm tolerance.
    for (const p of pts) expect(p[2]).toBeLessThanOrEqual(-29.5);
    expect(Math.min(...pts.map((p) => p[2]))).toBeCloseTo(-30, 9);
    expect(convexHull([[0, 0], [1, 0], [1, 1], [0, 1], [0.5, 0.5]])).toHaveLength(4);
  });
});

describe("mass report", () => {
  const box = { positions: boxMesh([0, 0, 0], [10, 20, 30]).positions, indices: boxMesh([0, 0, 0], [10, 20, 30]).indices };
  const unit = meshMassProps(box.positions, box.indices);
  it("weighs only the bodies with a mass and says the totals are partial", () => {
    const r = massReport([
      { id: "a", name: "A", density: 1, volume: 6000, com: [5, 10, 15], unitInertia: unit.inertia },
      { id: "b", name: "B", density: 1, volume: 6000, com: [105, 10, 15], unitInertia: unit.inertia },
      { id: "c", name: "C", volume: 1000, com: [0, 0, 500] },
    ]);
    expect(r).toMatchObject({ count: 3, weighed: 2, unweighed: 1, partial: true, com_basis: "mass" });
    expect(r.mass_g).toBeCloseTo(12, 12);
    near(r.com_mm!, [55, 10, 15], 1e-9);
    expect(r.parts.map((p) => p.percent)).toEqual([50, 50, undefined]);
    // Iyy = 2 × (6 × (100 + 900)/12) + 2 × 6 × 50².
    expect(r.inertia_g_mm2![4]).toBeCloseTo(2 * 500 + 2 * 6 * 2500, 6);
    expect(r.principal!.moments_g_mm2[0]).toBeLessThanOrEqual(r.principal!.moments_g_mm2[1]);
  });
  it("an entered mass scales the tensor; no mass at all leaves the volume centroid", () => {
    const r = massReport([{ id: "s", name: "Servo", mass: 60, volume: 6000, com: [5, 10, 15], unitInertia: unit.inertia }]);
    near(r.inertia_g_mm2!, boxInertia(60, 10, 20, 30), 1e-9);
    const none = massReport([{ id: "a", name: "A", volume: 3000, com: [0, 0, 0] }, { id: "b", name: "B", volume: 1000, com: [0, 8, 0] }]);
    expect(none).toMatchObject({ mass_g: null, inertia_g_mm2: null, com_basis: "volume", partial: false });
    near(none.com_mm!, [0, 2, 0], 1e-12);
  });
  it("reports distances, stability and a table", () => {
    const r = massReport(
      [{ id: "a", name: "A", density: 2.7, volume: 6000, area: 2200, com: [5, 10, 15], unitInertia: unit.inertia }],
      { support: { support: [[0, 0, 0], [10, 0, 0], [10, 20, 0], [0, 20, 0]] }, faces: [{ ref: "face:a:0", area: 200, origin: [0, 0, 0], normal: [0, 0, -1] }, { ref: "face:a:1", area: 600, origin: [0, 0, 30], normal: [1, 0, 0] }] },
    );
    expect(r.dimensions!.largest_face).toEqual({ ref: "face:a:1", area_mm2: 600, distance_mm: 5 });
    expect(r.dimensions!.com_to_origin_mm).toBeCloseTo(Math.hypot(5, 10, 15), 12);
    expect(r.stability).toMatchObject({ ok: true, inside: true, com_height_mm: 15, margin_mm: 5 });
    const text = reportTable(roundedReport(r), { length: (v) => `${v}`, volume: (v) => `${v}`, area: (v) => `${v}`, mass: (v) => `${v}`, inertia: (v) => `${v}` });
    expect(text.split("\n")[1]).toBe("A\t\t2.7\t6000\t16.2\t100.0\t5\t10\t15");
    expect(text).toMatch(/^I1\t/m);
    expect(text).toMatch(/^Stability\tstands\tMargin\t5\t/m);
  });
});
