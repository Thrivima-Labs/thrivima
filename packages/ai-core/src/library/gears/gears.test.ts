import { describe, expect, it } from "vitest";
import { polygonArea } from "../csg";
import { checkCycloid, cycloidalRatio, cycloidOutline, discPose, selfIntersection } from "./cycloid";
import { gearCircles, involuteOutline, meshPhase, pairReport } from "./involute";
import { checkPair, gap, gearShape } from "./mesh";
import { assemblyCondition, checkPlanetary, planetaryLayout, planetaryRatio, willis } from "./planetary";

const TOOTH = (z: number) => (2 * Math.PI) / z;

describe("meshPhase", () => {
  it("two 20T gears side by side mesh half a tooth apart", () => {
    expect(meshPhase("external", 20, 20, 0, 0)).toBeCloseTo(TOOTH(20) / 2, 12);
    // Along any line of centres, and when the driver has turned, it is the same rule rolled.
    expect(meshPhase("external", 20, 20, 0.1, 0)).toBeCloseTo(((TOOTH(20) / 2 - 0.1) % TOOTH(20) + TOOTH(20)) % TOOTH(20), 12);
  });

  it("puts a tooth against a space on the line of centres (measured on the built outlines)", () => {
    for (const [z1, z2] of [[20, 20], [12, 36], [17, 31]]) {
      const ok = checkPair({ kind: "external", m: 1, z1, z2, thin1: 0.05, thin2: 0.05 }, 12);
      expect(ok.sweep.penetration, `${z1}/${z2}`).toBe(0);
      expect(ok.sweep.minClearance).toBeGreaterThan(0);
    }
  });

  it("a 36T internal ring meshes a 12T planet at the computed phase: clearance above zero over a whole tooth", () => {
    const r = checkPair({ kind: "internal", m: 1, z1: 12, z2: 36, thin1: 0.05, thin2: 0.05, generated: true }, 48);
    expect(r.sweep.penetration).toBe(0);
    expect(r.sweep.minClearance).toBeGreaterThan(0);
    expect(r.sweep.minClearance).toBeLessThan(0.1);
    // Off by half a ring tooth the teeth collide: the phase is what makes it work.
    const c = r.centre;
    const planet = gearShape({ m: 1, z: 12, thin: 0.05, generated: true }), ring = gearShape({ m: 1, z: 36, internal: true, thin: 0.05 });
    const right = meshPhase("internal", 12, 36, 0, 0);
    expect(gap({ shape: planet, at: [c, 0], angle: 0 }, { shape: ring, at: [0, 0], angle: right })).toBeGreaterThan(0);
    expect(gap({ shape: planet, at: [c, 0], angle: 0 }, { shape: ring, at: [0, 0], angle: right + TOOTH(36) / 2 })).toBeLessThan(-0.3);
  });
});

describe("involute geometry", () => {
  it("keeps the spur gear recipe's original outline point for point", () => {
    // The outline the spur gear recipe had before the shared module (x = 0, no thinning, 8 steps).
    const old = (m: number, z: number, pa: number) => {
      const alpha = (pa * Math.PI) / 180;
      const r = (m * z) / 2, rb = r * Math.cos(alpha), ra = r + m, rf = Math.max(r - 1.25 * m, 0.1);
      const inv = (a: number) => Math.tan(a) - a;
      const half = Math.PI / (2 * z) + inv(alpha);
      const halfAt = (rho: number) => half - (rho > rb ? inv(Math.acos(rb / rho)) : 0);
      const pitch = (2 * Math.PI) / z;
      const pts: number[][] = [];
      const N = 8, rStart = Math.max(rf, rb);
      for (let i = 0; i < z; i++) {
        const a = i * pitch;
        const at = (rho: number, ang: number) => pts.push([rho * Math.cos(ang), rho * Math.sin(ang)]);
        if (rf < rb) at(rf, a - halfAt(rb));
        for (let k = 0; k <= N; k++) { const rho = rStart + ((ra - rStart) * k) / N; at(rho, a - halfAt(rho)); }
        for (let k = 1; k < 3; k++) at(ra, a - halfAt(ra) + (2 * halfAt(ra) * k) / 3);
        for (let k = N; k >= 0; k--) { const rho = rStart + ((ra - rStart) * k) / N; at(rho, a + halfAt(rho)); }
        if (rf < rb) at(rf, a + halfAt(rb));
        const g0 = a + halfAt(rStart), g1 = a + pitch - halfAt(rStart);
        for (let k = 1; k < 3; k++) at(rf, g0 + ((g1 - g0) * k) / 3);
      }
      return pts;
    };
    for (const [m, z, pa] of [[1, 20, 20], [0.5, 60, 20], [2, 12, 25], [1.5, 48, 14.5]]) expect(involuteOutline({ m, z, alpha: pa })).toEqual(old(m, z, pa));
  });

  it("internal gears have their tips inside: tip r − m, root r + 1.25 m", () => {
    const pts = involuteOutline({ m: 1, z: 36, internal: true });
    const radii = pts.map(([x, y]) => Math.hypot(x, y));
    expect(Math.min(...radii)).toBeCloseTo(17, 6);
    expect(Math.max(...radii)).toBeCloseTo(19.25, 6);
    // A ring tooth (material) is centred on +X: the outline there runs on the tip circle.
    const onX = pts.reduce((b, p) => (Math.abs(Math.atan2(p[1], p[0])) < Math.abs(Math.atan2(b[1], b[0])) ? p : b));
    expect(Math.hypot(...onX)).toBeCloseTo(17, 6);
    expect(gearCircles({ m: 1, z: 36, internal: true })).toMatchObject({ ra: 17, rf: 19.25 });
  });

  it("reports contact ratio, zero backlash at the standard centre, and the measured play matches the formula", () => {
    const r = pairReport({ kind: "external", m: 1, z1: 20, z2: 20 });
    expect(r.contactRatio).toBeCloseTo(1.557, 3);
    expect(r.backlash).toBeCloseTo(0, 12);
    expect(r.centre).toBeCloseTo(20, 12);
    // Pulled apart 0.2 mm: roughly 2·Δa·tan α_w, and the built outlines turn just as far.
    const apart = checkPair({ kind: "external", m: 1, z1: 20, z2: 20, centre: 20.2 });
    expect(apart.backlash).toBeGreaterThan(0.14);
    expect(apart.backlash).toBeLessThan(0.16);
    expect(apart.measuredBacklash).toBeCloseTo(apart.backlash, 1);
    // Thinned 0.05 mm each: 0.1 mm of play, which the built outlines show within chord error.
    const thin = checkPair({ kind: "external", m: 1, z1: 20, z2: 31, thin1: 0.05, thin2: 0.05 });
    expect(thin.backlash).toBeCloseTo(0.1, 9);
    expect(thin.measuredBacklash).toBeGreaterThan(0.08);
    expect(thin.measuredBacklash).toBeLessThan(0.12);
    const ring = checkPair({ kind: "internal", m: 1, z1: 12, z2: 60, thin1: 0.05, thin2: 0.05, generated: true });
    expect(ring.backlash).toBeCloseTo(0.1, 9);
    expect(ring.measuredBacklash).toBeGreaterThan(0.08);
    expect(ring.measuredBacklash).toBeLessThan(0.12);
    expect(ring.contactRatio).toBeGreaterThan(1.5);
  });

  it("a generated root undercuts a 12T pinion, which is what lets a ring's tips pass", () => {
    const radial = involuteOutline({ m: 1, z: 12 }), cut = involuteOutline({ m: 1, z: 12, generated: true });
    // Same root circle; the shapes differ only under the involute (undercut above the root, a fillet in its corners).
    expect(polygonArea(cut as [number, number][])).not.toBeCloseTo(polygonArea(radial as [number, number][]), 2);
    const rootOf = (pts: number[][]) => Math.min(...pts.map(([x, y]) => Math.hypot(x, y)));
    expect(rootOf(cut)).toBeCloseTo(rootOf(radial), 9);
    // With the radial flank the 60T ring's tips clip it and the free play shrinks; hobbed, the play is the formula's.
    const clipped = checkPair({ kind: "internal", m: 1, z1: 12, z2: 60, thin1: 0.05, thin2: 0.05 });
    expect(clipped.measuredBacklash).toBeLessThan(0.08);
    // Big gears are not undercut: the generated outline agrees with the radial one above the base circle.
    const big = checkPair({ kind: "external", m: 1, z1: 30, z2: 30, thin1: 0.05, thin2: 0.05, generated: true });
    expect(big.measuredBacklash).toBeCloseTo(0.1, 2);
  });

  it("profile shift moves the tight centre distance out", () => {
    const r = pairReport({ kind: "external", m: 2, z1: 12, z2: 30, x1: 0.3, x2: 0 });
    expect(r.tightCentre).toBeGreaterThan(42);
    expect(r.tightCentre).toBeLessThan(42 + 0.3 * 2);
    expect(r.notes.length).toBe(0); // 12T with x = 0.3 is not undercut (x ≥ 5/17)
    const sw = checkPair({ kind: "external", m: 2, z1: 12, z2: 30, x1: 0.3, thin1: 0.05, thin2: 0.05 });
    expect(sw.sweep.penetration).toBe(0);
  });
});

describe("planetary", () => {
  it("ratios: ring held 1 + Zr/Zs, carrier held −Zr/Zs, sun held Zr/(Zs + Zr)", () => {
    expect(planetaryRatio(36, 60, "ring").ratio).toBeCloseTo(1 + 60 / 36, 12);
    expect(planetaryRatio(36, 60, "carrier").ratio).toBeCloseTo(-60 / 36, 12);
    expect(planetaryRatio(36, 60, "sun").ratio).toBeCloseTo(60 / 96, 12);
    const w = willis({ sun: 100, ring: 0 }, 36, 60);
    expect(100 / w.carrier).toBeCloseTo(1 + 60 / 36, 12);
    const w2 = willis({ sun: 100, carrier: 0 }, 36, 60);
    expect(100 / w2.ring).toBeCloseTo(-60 / 36, 12);
  });

  it("a 12T planet between a 36T sun and a 60T ring clocks at every station of a regular set", () => {
    for (const n of [2, 3, 4, 6]) {
      const lay = planetaryLayout({ m: 1, zs: 36, zp: 12, zr: 60, n });
      expect(lay.ringMisfit, `${n} planets`).toEqual(new Array(n).fill(0));
      expect(assemblyCondition(36, 12, 60, n).ok).toBe(true);
    }
    const c = checkPlanetary({ m: 1.5, zs: 36, zp: 12, zr: 60, n: 3, backlash: 0.1 });
    expect(c.errors).toEqual([]);
    expect(c.sweep.sunPlanet.penetration).toBe(0);
    expect(c.sweep.planetRing.penetration).toBe(0);
    expect(c.sweep.planets.minClearance).toBeGreaterThan(10);
    expect(c.ratio.ratio).toBeCloseTo(8 / 3, 12);
  });

  it("says when a set cannot be assembled evenly, and why", () => {
    const a = assemblyCondition(36, 12, 60, 5);
    expect(a.ok).toBe(false);
    expect(a.quotient).toBeCloseTo(19.2, 12);
    expect(a.reason).toContain("(36 + 60)/5 = 19.2");
    expect(a.reason).toContain("not a whole number");
    expect(a.workingCounts).toEqual([2, 3, 4, 6, 8]);
    // The stations a set does fit: multiples of 360/96.
    expect(a.unevenAngles.every((d) => Number.isInteger(+(d / 3.75).toFixed(9)))).toBe(true);
    const c = checkPlanetary({ m: 1, zs: 36, zp: 12, zr: 60, n: 5 });
    expect(c.errors[0]).toContain("Cannot be assembled with 5 evenly spaced planets");
    expect(c.layout.ringMisfit.some((d) => d !== 0)).toBe(true);
    // At the uneven stations it offers, every planet fits.
    const u = checkPlanetary({ m: 1, zs: 36, zp: 12, zr: 60, n: 5, stations: a.unevenAngles, backlash: 0.1 });
    expect(u.errors).toEqual([]);
    expect(u.layout.ringMisfit).toEqual([0, 0, 0, 0, 0]);
  });

  it("catches a ring that is not sun + 2 planets, and planets that overlap", () => {
    const c = checkPlanetary({ m: 1, zs: 36, zp: 12, zr: 61, n: 1 });
    expect(c.concentric.ok).toBe(false);
    expect(c.errors.join(" ")).toContain("not concentric");
    const crowded = checkPlanetary({ m: 1, zs: 12, zp: 24, zr: 60, n: 4 });
    expect(crowded.condition.ok).toBe(true);
    expect(crowded.adjacentGap).toBeLessThan(0);
    expect(crowded.errors.join(" ")).toContain("overlap");
  });
});

describe("cycloidal disc", () => {
  const spec = { pins: 12, R: 30, r: 2.5, e: 1.2, clearance: 0.05 };

  it("has pins − 1 lobes, its valleys on the pins, and reduces by −lobes", () => {
    expect(cycloidalRatio(12)).toBe(-11);
    const pts = cycloidOutline(spec);
    expect(pts.length).toBe(48 * 11);
    const radii = pts.map(([x, y]) => Math.hypot(x, y));
    // Valleys at R − r − e − clearance, lobe tips at R − r + e − clearance.
    expect(Math.min(...radii)).toBeCloseTo(30 - 2.55 - 1.2, 3);
    expect(Math.max(...radii)).toBeCloseTo(30 - 2.55 + 1.2, 3);
    expect(selfIntersection(pts)).toBeNull();
    const c = checkCycloid(spec, { count: 6, R: 15, r: 2, hole: 2 + 1.2 + 0.05 }, 24, 9.5);
    expect(c.errors).toEqual([]);
    expect(c.lobes).toBe(11);
    expect(c.ratio).toBe(-11);
    expect(c.selfIntersecting).toBe(false);
    expect(c.chordError).toBeLessThan(0.01);
    // Over one output revolution no pin is ever inside the disc, and the play is the profile modification.
    expect(c.sweep.penetration).toBe(0);
    expect(c.sweep.minClearance).toBeGreaterThan(0.03);
    expect(c.sweep.minClearance).toBeLessThan(0.06);
    expect(c.outputSweep!.minClearance).toBeCloseTo(0.05, 9);
    expect(c.phase.gap).toBeLessThan(0.06);
    // About half the pins carry load at once.
    expect(c.pinsInContact).toBeGreaterThan(3);
  });

  it("fails loudly: lobes turned half a lobe dig in, oversized pins loop the profile", () => {
    const shape = { kind: "polygon" as const, outline: cycloidOutline(spec), solid: "inside" as const, inner: 26, outer: 29 };
    const p = discPose(spec, 0);
    const pin = { shape: { kind: "circle" as const, r: 2.5 }, at: [30, 0] as [number, number], angle: 0 };
    expect(gap({ shape, ...p }, pin)).toBeGreaterThan(0);
    expect(gap({ shape, at: p.at, angle: Math.PI / 11 }, pin)).toBeLessThan(-1);
    const fat = checkCycloid({ pins: 12, R: 30, r: 7, e: 2.4 }, undefined, 6);
    expect(fat.selfIntersecting).toBe(true);
    expect(fat.errors.join(" ")).toContain("loops over itself");
    expect(checkCycloid({ pins: 12, R: 30, r: 2, e: 2.6 }, undefined, 6).errors.join(" ")).toContain("must be under 1");
  });
});
