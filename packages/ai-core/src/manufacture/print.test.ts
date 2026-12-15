import { describe, expect, it } from "vitest";
import type { BodyView, Vec3 } from "../types";
import { chooseOrientation, meshVolume, orientationOrder, printCheck, printMass, PRINTERS } from "./print";
import { boxBody, doc, studio } from "./testkit";

function meshVolumeSigned(pos: number[], idx: number[]): number {
  let v = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const [a, b, c] = [idx[t] * 3, idx[t + 1] * 3, idx[t + 2] * 3];
    const p = [pos[a], pos[a + 1], pos[a + 2]], q = [pos[b], pos[b + 1], pos[b + 2]], r = [pos[c], pos[c + 1], pos[c + 2]];
    v += (p[0] * (q[1] * r[2] - q[2] * r[1]) + p[1] * (q[2] * r[0] - q[0] * r[2]) + p[2] * (q[0] * r[1] - q[1] * r[0])) / 6;
  }
  return v;
}

/** An L bracket: an L profile (plate d × t, wall t × h) extruded w along X, so one closed shell with no faces inside. */
function bracket(id: string, name: string, flip = false): BodyView {
  const w = 60, d = 40, t = 4, h = 30;
  const prof: [number, number][] = [[0, 0], [d, 0], [d, t], [t, t], [t, t + h], [0, t + h]];
  const pos: number[] = [];
  const idx: number[] = [];
  for (const x of [0, w]) for (const [y, z] of prof) pos.push(x, y, z);
  const P = (cap: number, k: number) => cap * 6 + k;
  // Triangulate each cap as the L's fan from point 3 (the inner corner is reflex, so fan from it: every triangle is inside the L).
  const fan = (c: number, flipWind: boolean) => {
    const tris: [number, number, number][] = [[3, 4, 5], [3, 5, 0], [3, 0, 1], [3, 1, 2]];
    for (const [i, j, k] of tris) idx.push(...(flipWind ? [P(c, i), P(c, k), P(c, j)] : [P(c, i), P(c, j), P(c, k)]));
  };
  // The profile runs counter-clockwise in (y, z) seen from +X: the cap at x = w faces +X (as wound), the cap at x = 0 faces −X (reversed).
  fan(1, false);
  fan(0, true);
  for (let k = 0; k < 6; k++) {
    const m = (k + 1) % 6;
    idx.push(P(0, k), P(1, k), P(1, m), P(0, k), P(1, m), P(0, m));
  }
  // Wound outward: a closed shell has positive volume.
  if (meshVolumeSigned(pos, idx) < 0) for (let i = 0; i < idx.length; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2], idx[i + 1]];
  if (flip) {
    for (let i = 2; i < pos.length; i += 3) pos[i] = -pos[i];
    for (let i = 0; i < idx.length; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2], idx[i + 1]];
  }
  const s = flip ? -1 : 1;
  const faces = [
    { ref: `face:${id}.plate_bottom`, type: "plane", area: w * d, normal: [0, 0, -s] as Vec3, origin: [0, 0, 0] as Vec3 },
    { ref: `face:${id}.plate_top`, type: "plane", area: w * (d - t), normal: [0, 0, s] as Vec3, origin: [0, 0, s * t] as Vec3 },
    { ref: `face:${id}.wall_front`, type: "plane", area: w * (t + h), normal: [0, -1, 0] as Vec3, origin: [0, 0, 0] as Vec3 },
    { ref: `face:${id}.wall_back`, type: "plane", area: w * h, normal: [0, 1, 0] as Vec3, origin: [0, t, s * t] as Vec3 },
  ];
  return { id, name, kind: "solid", faces, edges: [], volume: w * (d * t + t * h), mesh: { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) } };
}

const MK4: Vec3 = [250, 210, 220];

describe("print orientation", () => {
  it("prints an L bracket with its plate on the bed: no overhang, then the lowest", () => {
    const o = chooseOrientation(bracket("b", "Bracket"), MK4);
    expect(o[0].up).toEqual([0, 0, 1]);
    expect(o[0].overhang_pct).toBe(0);
    expect(o[0].fits).toBe(true);
    // Upside down the plate hangs off the wall: the worst way up.
    const flipped = o.find((x) => x.up[2] === -1)!;
    expect(flipped.overhang_pct).toBeGreaterThan(15);
    expect(o.indexOf(flipped)).toBeGreaterThan(0);
  });

  it("stands a part modelled upside down the right way up", () => {
    const o = chooseOrientation(bracket("b", "Bracket", true), MK4);
    expect(o[0].up).toEqual([0, 0, -1]);
    expect(o[0].overhang_pct).toBe(0);
    expect([...o[0].size.slice(0, 2)].sort((a, b) => a - b)).toEqual([40, 60]);
    expect(o[0].size[2]).toBe(34);
  });

  it("among equal overhangs the lower print wins", () => {
    // A box overhangs nowhere any way up; the shortest way up has a 20 mm height.
    const o = chooseOrientation(boxBody("c", "Box", 20, 40, 60), MK4);
    expect(o.every((x) => x.overhang_pct === 0)).toBe(true);
    expect(o[0].size[2]).toBe(20);
    expect(o[0].bed_contact).toBe(40 * 60);
  });

  it("finds a long bar's diagonal on the bed, and flags a part that fits no way", () => {
    // 300 × 20 × 20: longer than either bed side, but it lies along the diagonal at about 40°.
    const bar = chooseOrientation(boxBody("d", "Bar", 300, 20, 20), MK4)[0];
    expect(bar.fits).toBe(true);
    expect(bar.rotate_z % 90).not.toBe(0);
    expect(bar.size[0]).toBeLessThanOrEqual(250);
    expect(bar.size[1]).toBeLessThanOrEqual(210);
    const long = chooseOrientation(boxBody("e", "Long", 400, 30, 10), MK4)[0];
    expect(long.fits).toBe(false);
    expect(long.overflow.some((v) => v > 0)).toBe(true);
  });

  it("orders fitting before not fitting, then overhang, then height", () => {
    const base = { label: "", up: [0, 0, 1] as Vec3, rotate_z: 0, overflow: [0, 0, 0] as Vec3, overhang_area: 0, bed_contact: 0 };
    const a = { ...base, fits: true, size: [10, 10, 50] as Vec3, overhang_pct: 0 };
    const b = { ...base, fits: true, size: [10, 10, 20] as Vec3, overhang_pct: 3 };
    const c = { ...base, fits: true, size: [10, 10, 20] as Vec3, overhang_pct: 0.2 };
    const d = { ...base, fits: false, size: [10, 10, 10] as Vec3, overhang_pct: 0, overflow: [5, 0, 0] as Vec3 };
    expect([a, b, c, d].sort(orientationOrder)).toEqual([c, a, b, d]);
  });
});

describe("print check", () => {
  it("fits bodies to the preset bed, flags the ones that do not, and estimates the mass", () => {
    const s = studio("ps1", "Mounts", [bracket("b", "Bracket"), boxBody("l", "Long rail", 400, 30, 10), boxBody("k", "Cube", 20, 20, 20)]);
    const r = printCheck(doc([s]), { printer: "mk4", infill: 20 });
    expect(r.printer).toMatchObject({ name: "Prusa MK4", bed: [250, 210, 220], nozzle: 0.4 });
    expect(r.parts.map((p) => [p.name, p.fits])).toEqual([["Bracket", true], ["Long rail", false], ["Cube", true]]);
    const rail = r.parts[1];
    expect(rail.flags.join(" ")).toMatch(/Does not fit the 250 × 210 × 220 mm bed/);
    // 8000 mm³ cube, 2400 mm² skin, 2 perimeters of 0.4 mm: 1920 mm³ solid shell + 20 % of the other 6080 = 3136 mm³ of PLA (1.24 g/cm³).
    expect(r.parts[2].mass_g).toBeCloseTo(3.9, 1);
    expect(r.totals).toMatchObject({ parts: 3, fit: 2, flagged: 1 });
  });

  it("takes a custom bed and nozzle, and an overhang threshold", () => {
    const s = studio("ps1", "M", [bracket("b", "Bracket")]);
    const small = printCheck(doc([s]), { bed: [50, 50, 50], nozzle: 0.6, perimeters: 3 });
    expect(small.printer.name).toMatch(/custom/);
    expect(small.parts[0].fits).toBe(false);
    expect(small.settings.perimeters).toBe(3);
    // A hanging overhang past the limit is flagged when the best way up still has it: a plate with a roof.
    const roof = studio("ps2", "R", [boxBody("r", "Box", 100, 100, 10)]);
    expect(printCheck(doc([roof]), { overhang_angle: 45, max_overhang_pct: 5 }).parts[0].flags).toEqual([]);
  });

  it("mass: shell capped at the volume, infill scales the rest", () => {
    const thin = printMass(100, 1000, 1.24, { infill: 0, shell: 0.8 });
    expect(thin.mass_g).toBeCloseTo(0.124, 4);
    const full = printMass(8000, 2400, 1.24, { infill: 100, shell: 0.8 });
    expect(full.mass_g).toBeCloseTo(9.92, 3);
    expect(printMass(8000, 2400, 1.24, { infill: 50, shell: 0.8 }).mass_g).toBeGreaterThan(printMass(8000, 2400, 1.24, { infill: 10, shell: 0.8 }).mass_g);
    expect(meshVolume({ pos: boxBody("x", "x", 10, 20, 30).mesh!.positions, idx: boxBody("x", "x", 10, 20, 30).mesh!.indices })).toBeCloseTo(6000, 3);
  });

  it("prints a sheet-metal body (a thin solid) but not an open surface", () => {
    const sheet = { ...boxBody("s", "Folded bracket", 50, 30, 3), kind: "sheet" };
    const surface = { ...boxBody("f", "Face", 50, 30, 3), kind: "surface" };
    const r = printCheck(doc([studio("ps1", "M", [sheet, surface])]));
    expect(r.parts.map((p) => p.name)).toEqual(["Folded bracket"]);
    expect(r.skipped).toEqual([{ studio: "M", name: "Face", reason: expect.stringMatching(/surface body/) }]);
  });

  it("has presets and skips what it cannot print", () => {
    expect(PRINTERS.map((p) => p.id)).toContain("bambu");
    const s = studio("ps1", "M", [boxBody("a", "A", 10, 10, 10)], {}, { a: { feature: "f", profile: "shs", label: "SHS", length: 10, angles: [0, 0] } });
    const r = printCheck(doc([s]));
    expect(r.parts).toEqual([]);
    expect(r.skipped[0].reason).toMatch(/frame member/);
    expect(printCheck(doc([s]), { printer: "nope" }).warnings.join(" ")).toMatch(/Unknown printer "nope"/);
  });
});
