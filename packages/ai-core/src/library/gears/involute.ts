/**
 * Involute spur gears, external and internal (ring), and how two of them mesh.
 *
 * Conventions, shared by the library recipes (which run this exact source on
 * the server, in QuickJS) and the checks here:
 * - ISO 53 basic rack: pressure angle α (20° by default), addendum m,
 *   dedendum 1.25 m. ISO 21771 involute geometry: reference radius r = m·z/2,
 *   base radius r_b = r·cos α.
 * - External gear: tip radius r + m(1 + x), root r − m(1.25 − x), with
 *   profile shift x (positive away from the centre). Internal gear (x = 0):
 *   the teeth point inwards, tip radius r − m, root r + 1.25 m; its tooth
 *   spaces have the shape an external tooth would have.
 * - `thin` is how much this gear's tooth is thinned (external) or its space
 *   widened (internal) on the reference circle, in mm of arc: half the pair's
 *   circumferential backlash each, by convention.
 * - Frame: axis Z through the origin, and a tooth's centre line on +X, for
 *   both kinds. Angles are counter-clockwise looking down Z.
 * - Root: by default the flank below the base circle is radial (the spur
 *   gear recipe's original outline). `generated` cuts it instead as the
 *   ISO 53 rack (sharp tip corner, no tip radius) does: the trochoid of the
 *   rack's tip corner, so a 12-tooth pinion comes out undercut as a hobbed
 *   one is. Tip relief is not modelled.
 */

/**
 * The outline as JS source: `involuteOutline({ m, z, alpha, internal, x, thin, steps })` → [[x, y], …], counter-clockwise.
 * External: the gear's outline (material inside). Internal: the tooth-space outline (material outside it, out to the rim).
 * For x = 0, thin = 0 and steps = 8 it is point for point the spur gear recipe's original outline.
 */
export const INVOLUTE_JS = `function involuteOutline(o) {
  const m = o.m, z = o.z, alpha = ((o.alpha == null ? 20 : o.alpha) * Math.PI) / 180;
  const x = o.internal ? 0 : o.x || 0, thin = o.thin || 0, N = o.steps || 8;
  const inv = (a) => Math.tan(a) - a;
  const r = (m * z) / 2, rb = r * Math.cos(alpha);
  // Outer and inner limits of the shape traced: an external tooth runs root → tip, a ring's space runs its tip circle → its root.
  let lo = o.internal ? r - m : Math.max(r - m * (1.25 - x), 0.1);
  let hi = o.internal ? r + 1.25 * m : r + m * (1 + x);
  const half = o.internal ? Math.PI / (2 * z) + thin / (m * z) + inv(alpha) : Math.PI / (2 * z) + (2 * x * Math.tan(alpha)) / z - thin / (m * z) + inv(alpha);
  const halfAt = (rho) => half - (rho > rb ? inv(Math.acos(rb / rho)) : 0);
  // A tooth (or space) that comes to a point before its tip: stop just short of the point.
  if (halfAt(hi) < 1e-4) {
    let a = Math.max(lo, rb), b = hi;
    for (let i = 0; i < 60; i++) { const c = (a + b) / 2; if (halfAt(c) > 1e-4) a = c; else b = c; }
    hi = a;
  }
  const pitch = (2 * Math.PI) / z;
  const start = Math.max(lo, rb);
  const pts = [];
  const at = (rho, ang) => pts.push([rho * Math.cos(ang), rho * Math.sin(ang)]);
  if (o.generated && !o.internal) {
    // As hobbed by the ISO 53 rack (sharp tip corner): below where the involute meets it, the flank is the trochoid
    // the rack's tip corner cuts, which is the undercut on small tooth counts. The corner sits hf under the rolling
    // line, c along it from the rack tooth's centre; rolled by φ it is at (r − hf, c + rφ) turned back by φ.
    const hf = m * (1.25 - x), rr = r - hf;
    const c = (Math.PI * m) / 4 - x * m * Math.tan(alpha) + thin / 2 - hf * Math.tan(alpha);
    const troch = (rho) => { const q = Math.sqrt(Math.max(0, rho * rho - rr * rr)); return Math.PI / z - (c / r + Math.atan2(q, rr) - q / r); };
    const gen = (rho) => Math.min(rho >= rb ? halfAt(rho) : Infinity, troch(rho));
    const M = 3 * N;
    for (let i = 0; i < z; i++) {
      const a = i * pitch;
      for (let k = 0; k <= M; k++) { const rho = lo + ((hi - lo) * k) / M; at(rho, a - gen(rho)); }
      for (let k = 1; k < 3; k++) at(hi, a - gen(hi) + (2 * gen(hi) * k) / 3);
      for (let k = M; k >= 0; k--) { const rho = lo + ((hi - lo) * k) / M; at(rho, a + gen(rho)); }
      const g0 = a + gen(lo), g1 = a + pitch - gen(lo);
      for (let k = 1; k < 3; k++) at(lo, g0 + ((g1 - g0) * k) / 3);
    }
    return pts;
  }
  for (let i = 0; i < z; i++) {
    const a = (o.internal ? i + 0.5 : i) * pitch;
    if (lo < rb) at(lo, a - halfAt(rb));
    for (let k = 0; k <= N; k++) { const rho = start + ((hi - start) * k) / N; at(rho, a - halfAt(rho)); }
    for (let k = 1; k < 3; k++) at(hi, a - halfAt(hi) + (2 * halfAt(hi) * k) / 3);
    for (let k = N; k >= 0; k--) { const rho = start + ((hi - start) * k) / N; at(rho, a + halfAt(rho)); }
    if (lo < rb) at(lo, a + halfAt(rb));
    const g0 = a + halfAt(start), g1 = a + pitch - halfAt(start);
    for (let k = 1; k < 3; k++) at(lo, g0 + ((g1 - g0) * k) / 3);
  }
  return pts;
}`;

export type Pt = [number, number];

export interface GearSpec {
  /** Module, mm. */
  m: number;
  z: number;
  /** Pressure angle, degrees (default 20). */
  alpha?: number;
  internal?: boolean;
  /** Profile shift coefficient (external gears only). */
  x?: number;
  /** Tooth thinning (or space widening) on the reference circle, mm of arc. */
  thin?: number;
  /** Points per flank (default 8, as the recipes build). */
  steps?: number;
  /**
   * External gears: the root as the rack generates it (the trochoid of its tip corner, so small gears come out
   * undercut, as hobbed ones do) instead of a radial flank below the base circle. Gear-train parts use it.
   */
  generated?: boolean;
}

// The recipes' own source, compiled once: the checks measure exactly what the server builds.
// eslint-disable-next-line @typescript-eslint/no-implied-eval
const outlineFn = new Function(`"use strict";\n${INVOLUTE_JS}\nreturn involuteOutline;`)() as (o: GearSpec) => Pt[];

export function involuteOutline(g: GearSpec): Pt[] {
  return outlineFn(g);
}

const inv = (a: number) => Math.tan(a) - a;
const rad = (deg: number) => (deg * Math.PI) / 180;

/** inv⁻¹ by Newton (the operating pressure angle from its involute function). */
export function invInverse(v: number): number {
  let a = Math.cbrt(3 * v);
  for (let i = 0; i < 30; i++) {
    const f = inv(a) - v;
    const d = Math.tan(a) ** 2;
    if (d === 0) break;
    a -= f / d;
  }
  return a;
}

export interface GearCircles {
  /** Reference (pitch) radius m·z/2. */
  r: number;
  rb: number;
  /** Tip radius: outer for external gears, inner for internal ones. */
  ra: number;
  /** Root radius: inner for external gears, outer for internal ones. */
  rf: number;
  /** Tooth thickness on the reference circle (mm of arc; internal: the tooth, i.e. pitch − space). */
  s: number;
}

export function gearCircles(g: GearSpec): GearCircles {
  const a = rad(g.alpha ?? 20), x = g.internal ? 0 : g.x ?? 0, thin = g.thin ?? 0;
  const r = (g.m * g.z) / 2;
  const p = Math.PI * g.m;
  if (g.internal) return { r, rb: r * Math.cos(a), ra: r - g.m, rf: r + 1.25 * g.m, s: p / 2 - thin };
  return { r, rb: r * Math.cos(a), ra: r + g.m * (1 + x), rf: Math.max(r - g.m * (1.25 - x), 0.1), s: p / 2 + 2 * x * g.m * Math.tan(a) - thin };
}

export type MeshKind = "external" | "internal";

/**
 * The angle gear 2 must sit at to mesh with gear 1 (both frames put a tooth's centre on +X), radians in [0, 2π/z2).
 * - external: gear 2's centre lies along `line` from gear 1's centre; they counter-rotate.
 * - internal: gear 1 is the pinion inside ring gear 2, `line` points from the ring's centre to the pinion's; they turn
 *   the same way.
 * The rule: on the line of centres, a tooth of one faces a space of the other. Gear 1 turned by θ1 from the line rolls
 * gear 2 by −(z1/z2)·θ1 (external) or +(z1/z2)·θ1 (internal). Two 20T gears side by side (θ1 = 0, line 0) give half a
 * tooth: π/20.
 */
export function meshPhase(kind: MeshKind, z1: number, z2: number, theta1: number, line: number): number {
  const p2 = (2 * Math.PI) / z2;
  const t = kind === "external"
    ? line + Math.PI + Math.PI / z2 - (z1 / z2) * (theta1 - line)
    : line - Math.PI / z2 + (z1 / z2) * (theta1 - line);
  const w = ((t % p2) + p2) % p2;
  return w > p2 - 1e-12 ? 0 : w;
}

export interface PairGeometry {
  kind: MeshKind;
  m: number;
  alpha?: number;
  /** Pinion (external) teeth. */
  z1: number;
  /** Wheel teeth: external, or the ring's. */
  z2: number;
  x1?: number;
  x2?: number;
  thin1?: number;
  thin2?: number;
  /** Operating centre distance (default the zero-backlash one for the shifts). */
  centre?: number;
  /** External gears cut as the rack generates them (see `GearSpec.generated`). */
  generated?: boolean;
}

export interface PairReport {
  /** Standard centre distance m(z2 ± z1)/2. */
  standardCentre: number;
  /** Centre distance at which the flanks touch both sides (no backlash), for these shifts and thinning 0. */
  tightCentre: number;
  centre: number;
  /** Operating pressure angle at `centre`, degrees. */
  operatingAngle: number;
  /** Transverse contact ratio. */
  contactRatio: number;
  /** Circumferential backlash on the operating pitch circle of gear 1, mm (negative: the teeth jam). */
  backlash: number;
  /** Tip clearance (smallest gap between a tip circle and the other's root circle), mm. */
  tipClearance: number;
  /** What would make the pair fail: jamming, a contact ratio under 1.1, no tip clearance, tip interference in a ring. */
  warnings: string[];
  /** What is true but not modelled (undercut on small pinions). */
  notes: string[];
}

/**
 * Contact ratio, backlash and clearances of a pair from the involute
 * relations (ISO 21771): inv α_w = inv α + 2·tan α·(x1 ± x2)/(z2 ± z1),
 * a_w = a·cos α / cos α_w; backlash from the tooth thicknesses on the
 * operating pitch circles.
 */
export function pairReport(p: PairGeometry): PairReport {
  const a0 = rad(p.alpha ?? 20), m = p.m;
  const int = p.kind === "internal";
  const sgn = int ? -1 : 1;
  const x1 = p.x1 ?? 0, x2 = int ? 0 : p.x2 ?? 0;
  const g1 = gearCircles({ m, z: p.z1, alpha: p.alpha, x: x1, thin: p.thin1 }), g2 = gearCircles({ m, z: p.z2, alpha: p.alpha, internal: int, x: x2, thin: p.thin2 });
  const std = (m * (p.z2 + sgn * p.z1)) / 2;
  // Internal: the ring's "x" acts against the pinion's (z2 negative in ISO's signed form).
  const invW = inv(a0) + (2 * Math.tan(a0) * (int ? x1 - x2 : x1 + x2)) / (p.z2 + sgn * p.z1) * sgn;
  const aw = invInverse(invW);
  const tight = (std * Math.cos(a0)) / Math.cos(aw);
  const centre = p.centre ?? tight;
  const cosOp = (std * Math.cos(a0)) / centre;
  const op = Math.acos(Math.max(-1, Math.min(1, cosOp)));
  // Tooth thickness at radius ρ from thickness s at r: s_ρ = 2ρ(s/(2r) + inv α − inv α_ρ).
  const r1w = g1.rb / Math.cos(op), r2w = g2.rb / Math.cos(op);
  const s1w = 2 * r1w * (g1.s / (2 * g1.r) + inv(a0) - inv(op));
  let backlash: number;
  if (int) {
    // The ring's space on its operating circle: e = 2ρ(e/(2r) + inv α − inv α_ρ), its space at r being pitch − tooth.
    const e2 = Math.PI * m - g2.s;
    const e2w = 2 * r2w * (e2 / (2 * g2.r) + inv(a0) - inv(op));
    backlash = e2w - s1w;
  } else {
    // The operating pitch circles roll on each other: arcs on them compare directly.
    const s2w = 2 * r2w * (g2.s / (2 * g2.r) + inv(a0) - inv(op));
    backlash = (2 * Math.PI * r1w) / p.z1 - s1w - s2w;
  }
  const pb = Math.PI * m * Math.cos(a0);
  const l1 = Math.sqrt(Math.max(0, g1.ra ** 2 - g1.rb ** 2));
  const l2 = Math.sqrt(Math.max(0, g2.ra ** 2 - g2.rb ** 2));
  const contactRatio = int ? (l1 - l2 + centre * Math.sin(op)) / pb : (l1 + l2 - centre * Math.sin(op)) / pb;
  const tipClearance = int ? Math.min(g2.rf - (centre + g1.ra), (centre + g1.rf) - g2.ra) : Math.min(centre - g1.ra - g2.rf, centre - g2.ra - g1.rf);
  const warnings: string[] = [];
  if (backlash < -1e-9) warnings.push(`the teeth jam: ${(-backlash).toFixed(3)} mm too little room at ${centre.toFixed(3)} mm centres`);
  if (contactRatio < 1.1) warnings.push(`contact ratio ${contactRatio.toFixed(2)} is below 1.1: the drive will knock`);
  if (tipClearance < 0.1 * m) warnings.push(`tip clearance ${tipClearance.toFixed(3)} mm is under 0.1 m`);
  if (int && p.z2 - p.z1 < 10) warnings.push(`a ring only ${p.z2 - p.z1} teeth bigger than its pinion risks tip interference (keep z_ring − z_pinion ≥ 10 at 20°)`);
  const notes: string[] = [];
  if (p.z1 < 17 && x1 < (17 - p.z1) / 17 - 1e-9) notes.push(`${p.z1}T is under 17 teeth without enough profile shift: a hobbed gear is undercut there (not modelled)`);
  return { standardCentre: std, tightCentre: tight, centre, operatingAngle: (op * 180) / Math.PI, contactRatio, backlash, tipClearance, warnings, notes };
}
