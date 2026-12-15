/**
 * Planetary (epicyclic) stages: ratios from Willis' equation, whether a set
 * of tooth counts can be assembled with evenly spaced planets, how every
 * planet and the ring are clocked, and a sweep of every mesh over a tooth.
 *
 * Willis: ω_s + k·ω_r − (1 + k)·ω_c = 0, k = Z_r/Z_s. With one member held
 * the ratio i = ω_in/ω_out is (the same table gc-assembly's Planetary
 * relation reports):
 *   ring held     sun → carrier   i = 1 + Z_r/Z_s
 *   carrier held  sun → ring      i = −Z_r/Z_s
 *   sun held      carrier → ring  i = Z_r/(Z_s + Z_r)
 *
 * Phasing (the sun at angle 0, the ring at the origin, planet k at station
 * angle φ_k, every frame with a tooth's centre on +X): each planet is clocked
 * to the sun by `meshPhase("external", …)`; the ring must then agree with
 * every planet. Working the phases through gives the classic condition: the
 * ring angle planet k asks for is φ_k·(Z_s + Z_r)/Z_r + π·Z_p/Z_r (mod one
 * ring tooth), the same for all k exactly when (Z_s + Z_r)·k/n is a whole
 * number for every k, i.e. when n divides Z_s + Z_r.
 */
import { gearCircles, meshPhase, pairReport, type PairReport } from "./involute";
import { gap, gearShape, summarise, type Placed2D, type SweepResult } from "./mesh";

export type Member = "sun" | "carrier" | "ring";

export interface PlanetaryRatio {
  fixed: Member;
  input: Member;
  output: Member;
  /** i = ω_in/ω_out, signed (negative: the output turns the other way). */
  ratio: number;
  formula: string;
}

export function planetaryRatio(zs: number, zr: number, fixed: Member): PlanetaryRatio {
  const k = zr / zs;
  switch (fixed) {
    case "ring": return { fixed, input: "sun", output: "carrier", ratio: 1 + k, formula: `1 + Z_r/Z_s = 1 + ${zr}/${zs}` };
    case "carrier": return { fixed, input: "sun", output: "ring", ratio: -k, formula: `−Z_r/Z_s = −${zr}/${zs}` };
    case "sun": return { fixed, input: "carrier", output: "ring", ratio: k / (1 + k), formula: `Z_r/(Z_s + Z_r) = ${zr}/${zs + zr}` };
  }
}

/** Speeds of the three members from Willis, given the two that are known (rad/s or any unit). */
export function willis(w: { sun?: number; carrier?: number; ring?: number }, zs: number, zr: number): { sun: number; carrier: number; ring: number } {
  const k = zr / zs;
  if (w.sun != null && w.ring != null) return { sun: w.sun, ring: w.ring, carrier: (w.sun + k * w.ring) / (1 + k) };
  if (w.sun != null && w.carrier != null) return { sun: w.sun, carrier: w.carrier, ring: ((1 + k) * w.carrier - w.sun) / k };
  if (w.carrier != null && w.ring != null) return { carrier: w.carrier, ring: w.ring, sun: (1 + k) * w.carrier - k * w.ring };
  throw new Error("Willis' equation needs two of the three speeds");
}

export interface AssemblyCondition {
  ok: boolean;
  /** (Z_s + Z_r)/n. */
  quotient: number;
  /** Why not, in words, when not. */
  reason?: string;
  /** Planet counts that do assemble evenly (2 to 8, those that fit side by side). */
  workingCounts: number[];
  /** Angles (degrees) that do assemble: multiples of 360/(Z_s + Z_r), nearest to even spacing. */
  unevenAngles: number[];
}

/** Whether `n` planets assemble at even spacing: (Z_s + Z_r)/n must be whole. */
export function assemblyCondition(zs: number, zp: number, zr: number, n: number, m = 1): AssemblyCondition {
  const sum = zs + zr;
  const quotient = sum / n;
  const fits = (c: number) => 2 * ((m * (zs + zp)) / 2) * Math.sin(Math.PI / c) > m * (zp + 2);
  const workingCounts = [2, 3, 4, 5, 6, 7, 8].filter((c) => sum % c === 0 && fits(c));
  const unit = 360 / sum;
  const unevenAngles = Array.from({ length: n }, (_, k) => Math.round((k * sum) / n) * unit);
  const ok = Number.isInteger(quotient);
  const reason = ok
    ? undefined
    : `(Z_sun + Z_ring)/planets = (${zs} + ${zr})/${n} = ${+quotient.toFixed(3)} is not a whole number: with the sun and ring in mesh, a planet can only drop in where the sun's and the ring's teeth line up, every ${+unit.toFixed(3)}°, and ${n} even stations ${+(360 / n).toFixed(3)}° apart do not all fall on those.${workingCounts.length ? ` ${workingCounts.join(" or ")} planets would.` : ""}`;
  return { ok, quotient, reason, workingCounts, unevenAngles };
}

export interface PlanetarySpec {
  m: number;
  alpha?: number;
  zs: number;
  zp: number;
  zr: number;
  /** Planet count. */
  n: number;
  fixed?: Member;
  /** Circumferential backlash per mesh, mm (half thinned off each gear). */
  backlash?: number;
  /** Station angles (degrees) to use instead of even spacing (from `unevenAngles`). */
  stations?: number[];
}

export interface PlanetaryLayout {
  /** Sun–planet (= ring–planet) centre distance. */
  centre: number;
  /** Planet stations, radians. */
  stations: number[];
  /** Ring angle (radians) with the sun at 0. */
  ring: number;
  /** Each planet's own angle (radians). */
  planets: number[];
  /** How far (in ring teeth, 0 = perfect) each planet's mesh with the ring is off the ring's clocking. */
  ringMisfit: number[];
}

/** Phases every gear: the sun at 0, the planets clocked to it, the ring to planet 0. */
export function planetaryLayout(s: PlanetarySpec): PlanetaryLayout {
  const centre = (s.m * (s.zs + s.zp)) / 2;
  const stations = s.stations ? s.stations.map((d) => (d * Math.PI) / 180) : Array.from({ length: s.n }, (_, k) => (2 * Math.PI * k) / s.n);
  const planets = stations.map((phi) => meshPhase("external", s.zs, s.zp, 0, phi));
  const ring = meshPhase("internal", s.zp, s.zr, planets[0], stations[0]);
  const pr = (2 * Math.PI) / s.zr;
  const ringMisfit = stations.map((phi, k) => {
    const want = meshPhase("internal", s.zp, s.zr, planets[k], phi);
    let d = (want - ring) / pr;
    d -= Math.round(d);
    return Math.abs(d) < 1e-9 ? 0 : d;
  });
  return { centre, stations, ring, planets, ringMisfit };
}

export interface PlanetaryCheck {
  ratio: PlanetaryRatio;
  condition: AssemblyCondition;
  layout: PlanetaryLayout;
  /** Z_r = Z_s + 2·Z_p: the sun–planet and ring–planet centre distances agree. */
  concentric: { ok: boolean; sunPlanet: number; ringPlanet: number };
  /** Smallest gap between neighbouring planets' tip circles, mm. */
  adjacentGap: number;
  sunPlanet: PairReport;
  planetRing: PairReport;
  /** Every mesh swept over one sun tooth in the carrier's frame. */
  sweep: { sunPlanet: SweepResult; planetRing: SweepResult; planets: SweepResult };
  errors: string[];
  warnings: string[];
  notes: string[];
}

/**
 * Everything that decides whether the stage can be built and runs: the
 * assembly condition, concentricity, adjacent planets, the two pair reports
 * (contact ratio, backlash, tip clearance), and a sweep of the sun through one
 * tooth pitch with the carrier as reference (the relative motion of every
 * mesh is the same whichever member is held) measuring the worst
 * penetration of every mesh.
 */
export function checkPlanetary(s: PlanetarySpec, steps = 16): PlanetaryCheck {
  const m = s.m, alpha = s.alpha ?? 20, bl = s.backlash ?? 0;
  const errors: string[] = [], warnings: string[] = [], notes: string[] = [];
  const ratio = planetaryRatio(s.zs, s.zr, s.fixed ?? "ring");
  const condition = assemblyCondition(s.zs, s.zp, s.zr, s.n, m);
  if (!condition.ok && !s.stations) errors.push(`Cannot be assembled with ${s.n} evenly spaced planets: ${condition.reason}`);
  const sunPlanetC = (m * (s.zs + s.zp)) / 2, ringPlanetC = (m * (s.zr - s.zp)) / 2;
  const concentric = { ok: Math.abs(sunPlanetC - ringPlanetC) < 1e-9, sunPlanet: sunPlanetC, ringPlanet: ringPlanetC };
  if (!concentric.ok) errors.push(`Sun and ring are not concentric with the planets: sun–planet centres ${sunPlanetC} mm, ring–planet ${ringPlanetC} mm. The ring needs Z_sun + 2·Z_planet = ${s.zs + 2 * s.zp} teeth.`);
  const layout = planetaryLayout(s);
  const misfit = layout.ringMisfit.map((d, k) => [k, d] as const).filter(([, d]) => d !== 0);
  if (misfit.length && (condition.ok || s.stations) && concentric.ok) errors.push(`Planet ${misfit[0][0] + 1} is ${Math.abs(misfit[0][1]).toFixed(3)} of a ring tooth off the ring's clocking`);
  const tip = gearCircles({ m, z: s.zp, alpha }).ra;
  const st = layout.stations;
  let adjacentGap = Infinity;
  for (let k = 0; k < st.length; k++) {
    const a = st[k], b = st[(k + 1) % st.length] + (k + 1 === st.length ? 2 * Math.PI : 0);
    adjacentGap = Math.min(adjacentGap, 2 * layout.centre * Math.sin((b - a) / 2) - 2 * tip);
  }
  if (st.length < 2) adjacentGap = Infinity;
  if (adjacentGap <= 0) errors.push(`Neighbouring planets overlap by ${(-adjacentGap).toFixed(2)} mm: use fewer or smaller planets`);
  else if (adjacentGap < m) warnings.push(`Neighbouring planets clear each other by only ${adjacentGap.toFixed(2)} mm`);
  const sunPlanet = pairReport({ kind: "external", m, alpha, z1: s.zs, z2: s.zp, thin1: bl / 2, thin2: bl / 2, centre: sunPlanetC });
  const planetRing = pairReport({ kind: "internal", m, alpha, z1: s.zp, z2: s.zr, thin1: bl / 2, thin2: bl / 2, centre: ringPlanetC });
  for (const [what, r] of [["Sun–planet", sunPlanet], ["Planet–ring", planetRing]] as const) {
    for (const w of r.warnings) warnings.push(`${what}: ${w}`);
    for (const n of r.notes) if (!notes.includes(n)) notes.push(n);
  }
  // Sweep in the carrier's frame: the sun turns δ, each planet −δ·Z_s/Z_p, the ring −δ·Z_s/Z_r.
  // Sun and planets as hobbed (generated root): a radial flank under a 12T planet's base circle would be clipped by
  // the ring's tips, which a real, undercut planet is not.
  const sun = gearShape({ m, z: s.zs, alpha, thin: bl / 2, generated: true });
  const planet = gearShape({ m, z: s.zp, alpha, thin: bl / 2, generated: true });
  const ring = gearShape({ m, z: s.zr, alpha, internal: true, thin: bl / 2 });
  const sp: { at: number; gap: number }[] = [], pr: { at: number; gap: number }[] = [], pp: { at: number; gap: number }[] = [];
  for (let i = 0; i < steps; i++) {
    const d = ((2 * Math.PI) / s.zs) * (i / steps);
    const at = (d * 180) / Math.PI;
    const S: Placed2D = { shape: sun, at: [0, 0], angle: d };
    const R: Placed2D = { shape: ring, at: [0, 0], angle: layout.ring - (d * s.zs) / s.zr };
    const P: Placed2D[] = st.map((phi, k) => ({ shape: planet, at: [layout.centre * Math.cos(phi), layout.centre * Math.sin(phi)], angle: layout.planets[k] - (d * s.zs) / s.zp }));
    sp.push({ at, gap: Math.min(...P.map((p) => gap(S, p))) });
    pr.push({ at, gap: Math.min(...P.map((p) => gap(p, R))) });
    pp.push({ at, gap: P.length > 1 ? Math.min(...P.map((p, k) => gap(p, P[(k + 1) % P.length]))) : Infinity });
  }
  const sweep = { sunPlanet: summarise(sp), planetRing: summarise(pr), planets: summarise(pp) };
  const worst = Math.max(sweep.sunPlanet.penetration, sweep.planetRing.penetration, sweep.planets.penetration);
  if (worst > 1e-3 && concentric.ok && (condition.ok || s.stations)) errors.push(`Teeth interfere by ${worst.toFixed(3)} mm over a tooth of the sun`);
  return { ratio, condition, layout, concentric, adjacentGap, sunPlanet, planetRing, sweep, errors, warnings, notes };
}
