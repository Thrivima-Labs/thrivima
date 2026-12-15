import { beforeAll, describe, expect, it } from "vitest";
import { emptySketch, PRINCIPAL_PLANES, type Sketch } from "../sketchModel";
import { sectionLoops, sectionToSketch, type MeshInput } from "./section";
import { hiddenIds } from "./meta";
import { danglingRefs, loadSolver, regions, solve } from "./testSolver";

beforeAll(loadSolver);

/** A mesh builder: quads and fans per face. */
function mesh() {
  const positions: number[] = [], indices: number[] = [], faces: { ref: string; start: number; count: number }[] = [];
  const v = (x: number, y: number, z: number) => (positions.push(x, y, z), positions.length / 3 - 1);
  return {
    face(ref: string, tris: [number, number, number][]) {
      const start = indices.length;
      for (const t of tris) indices.push(...t);
      faces.push({ ref, start, count: indices.length - start });
    },
    v,
    done: (): MeshInput => ({ positions: new Float32Array(positions), indices: new Uint32Array(indices), faces }),
  };
}

/** A 40×30×10 box (sides only, which is all a z-section cuts) and a Ø12 bore of `n` facets through it. */
function boxWithBore(n: number): MeshInput {
  const m = mesh();
  const c: [number, number][] = [[-20, -15], [20, -15], [20, 15], [-20, 15]];
  c.forEach((p, i) => {
    const q = c[(i + 1) % 4];
    const a = m.v(p[0], p[1], 0), b = m.v(q[0], q[1], 0), cc = m.v(q[0], q[1], 10), d = m.v(p[0], p[1], 10);
    m.face(`face:side${i}`, [[a, b, cc], [a, cc, d]]);
  });
  const tris: [number, number, number][] = [];
  for (let k = 0; k < n; k++) {
    const t0 = (2 * Math.PI * k) / n, t1 = (2 * Math.PI * (k + 1)) / n;
    const a = m.v(6 * Math.cos(t0), 6 * Math.sin(t0), 0), b = m.v(6 * Math.cos(t1), 6 * Math.sin(t1), 0);
    const cc = m.v(6 * Math.cos(t1), 6 * Math.sin(t1), 10), d = m.v(6 * Math.cos(t0), 6 * Math.sin(t0), 10);
    tris.push([a, b, cc], [a, cc, d]);
  }
  m.face("face:bore", tris);
  return m.done();
}

/** A UV sphere of radius 10 (one face). */
function sphere(nu: number, nv: number): MeshInput {
  const m = mesh();
  const id: number[][] = [];
  for (let i = 0; i <= nv; i++) {
    id.push([]);
    const ph = (Math.PI * i) / nv;
    for (let j = 0; j < nu; j++) id[i].push(m.v(10 * Math.sin(ph) * Math.cos((2 * Math.PI * j) / nu), 10 * Math.sin(ph) * Math.sin((2 * Math.PI * j) / nu), 10 * Math.cos(ph)));
  }
  const tris: [number, number, number][] = [];
  for (let i = 0; i < nv; i++) for (let j = 0; j < nu; j++) {
    const a = id[i][j], b = id[i][(j + 1) % nu], c = id[i + 1][(j + 1) % nu], d = id[i + 1][j];
    tris.push([a, d, c], [a, c, b]);
  }
  m.face("face:sphere", tris);
  return m.done();
}

const top = (z: number) => ({ ...PRINCIPAL_PLANES["plane:top"], origin: [0, 0, z] as [number, number, number] });
function settled(s: Sketch) {
  expect(danglingRefs(s)).toEqual([]);
  const r = solve(s);
  expect(r.status).not.toBe("redundant");
  expect(r.status).not.toBe("conflicting");
  expect(r.dof).toBe(0);
}

describe("mesh section", () => {
  it("cuts a box with a bore into one piece per face", () => {
    const loops = sectionLoops(boxWithBore(48), top(5));
    expect(loops.map((l) => l.face)).toEqual(["face:side0", "face:side1", "face:side2", "face:side3", "face:bore"]);
    expect(loops[4].closed).toBe(true);
  });
  it("intersection curve: four lines and a circle, within the tolerance of the section, a plate region with a hole", () => {
    const r = sectionToSketch(emptySketch(), [boxWithBore(48)], top(5), { tol: 0.01 });
    if (!r.ok) throw new Error(r.error);
    expect(r.report.entities).toEqual({ line: 4, circle: 1 });
    expect(r.report.deviation).toBeLessThanOrEqual(0.01);
    // The cut crosses each facet's diagonal mid-way, inside the bore by up to the facets' sagitta.
    const sag = 6 * (1 - Math.cos(Math.PI / 48));
    const circle = r.sketch.entities.find((e) => e.type === "circle")!;
    expect(circle.type === "circle" && Math.abs(circle.r - 6)).toBeLessThanOrEqual(sag);
    settled(r.sketch);
    const rg = regions(r.sketch, [...hiddenIds(r.sketch)]) as { area: number; holes: unknown[] }[];
    expect(rg[0].area).toBeCloseTo(40 * 30 - Math.PI * 36, 0);
  });
  it("fit to section: a sphere's section is one closed spline within the tolerance", () => {
    const r = sectionToSketch(emptySketch(), [sphere(64, 32)], top(3), { tol: 0.02, mode: "spline" });
    if (!r.ok) throw new Error(r.error);
    expect(r.report.entities).toEqual({ spline: 1 });
    expect(r.report.deviation).toBeLessThanOrEqual(0.02);
    settled(r.sketch);
    const rg = regions(r.sketch, []) as { area: number }[];
    // Radius at z = 3 is √91; the facets sit just inside it.
    expect(rg[0].area).toBeGreaterThan(Math.PI * 91 * 0.98);
    expect(rg[0].area).toBeLessThan(Math.PI * 91);
  });
  it("a moved body is cut where it is, and a plane that misses says so", () => {
    const b = boxWithBore(24);
    const moved = { ...b, matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 100, 0, 0, 1]) };
    const loops = sectionLoops(moved, top(5));
    expect(Math.min(...loops.flatMap((l) => l.pts.map((p) => p[0])))).toBeCloseTo(80, 4);
    expect(sectionToSketch(emptySketch(), [b], top(50))).toMatchObject({ ok: false, error: expect.stringMatching(/does not cut/) });
  });
});
