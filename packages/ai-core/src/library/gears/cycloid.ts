/**
 * Cycloidal drives: the disc's profile, its checks and its ratio.
 *
 * The profile is the inner equidistant of an epitrochoid (a "shortened"
 * epicycloid), the curve the pins' centres trace relative to the disc, offset
 * inwards by the pin radius. For N pins on a circle of radius R, eccentricity
 * e and pin radius r, at parameter t ∈ [0, 2π) (one turn makes N − 1 lobes):
 *
 *   ψ(t) = atan2(sin((1 − N)t), R/(eN) − cos((1 − N)t))
 *   x(t) =  R cos t − r cos(t + ψ) − e cos(Nt)
 *   y(t) = −R sin t + r sin(t + ψ) + e sin(Nt)
 *
 * Points are evaluated on that curve exactly (no spline); the solid is the
 * polygon through them, and `chordError` says how far its chords stray. A
 * profile modification `clearance` (mm) is an equidistant offset: the disc
 * is cut for pins `clearance` bigger than they are, which is the play.
 *
 * Frame and phase: the disc's frame puts a valley between two lobes on +X.
 * At input angle θ the eccentric (and the disc's centre) is at e·(cos θ,
 * sin θ) and the disc has turned −θ/(N − 1): at θ = 0 that valley sits on
 * the pin at (R, 0). The output turns with the disc: ω_out = −ω_in/(N − 1).
 */
import { gap, summarise, type Placed2D, type Shape2D, type SweepResult } from "./mesh";
import type { Pt } from "./involute";

export const CYCLOID_JS = `function cycloidOutline(o) {
  const N = o.pins, R = o.R, e = o.e, r = o.r + (o.clearance || 0), per = o.per || 48;
  const n = per * (N - 1);
  const pts = [];
  for (let i = 0; i < n; i++) {
    const t = (2 * Math.PI * i) / n;
    const psi = Math.atan2(Math.sin((1 - N) * t), R / (e * N) - Math.cos((1 - N) * t));
    pts.push([R * Math.cos(t) - r * Math.cos(t + psi) - e * Math.cos(N * t), -R * Math.sin(t) + r * Math.sin(t + psi) + e * Math.sin(N * t)]);
  }
  return pts.reverse();
}`;

export interface CycloidSpec {
  /** Ring pins N (the disc has N − 1 lobes). */
  pins: number;
  /** Ring-pin circle radius, mm. */
  R: number;
  /** Ring-pin radius, mm. */
  r: number;
  /** Eccentricity, mm. */
  e: number;
  /** Profile modification (play), mm. */
  clearance?: number;
  /** Points per lobe (default 48). */
  per?: number;
}

// eslint-disable-next-line @typescript-eslint/no-implied-eval
const outlineFn = new Function(`"use strict";\n${CYCLOID_JS}\nreturn cycloidOutline;`)() as (o: CycloidSpec) => Pt[];

/** The disc outline (counter-clockwise), as the recipe builds it. */
export function cycloidOutline(s: CycloidSpec): Pt[] {
  return outlineFn(s);
}

/** The exact curve at parameter t (for chord checks). */
function curveAt(s: CycloidSpec, t: number): Pt {
  const N = s.pins, r = s.r + (s.clearance ?? 0);
  const psi = Math.atan2(Math.sin((1 - N) * t), s.R / (s.e * N) - Math.cos((1 - N) * t));
  return [s.R * Math.cos(t) - r * Math.cos(t + psi) - s.e * Math.cos(N * t), -s.R * Math.sin(t) + r * Math.sin(t + psi) + s.e * Math.sin(N * t)];
}

/** Signed speed reduction i = ω_in/ω_out with the ring pins held: −lobes/(pins − lobes), i.e. −(N − 1) for one lobe fewer. */
export function cycloidalRatio(pins: number, lobes = pins - 1): number {
  return -lobes / (pins - lobes);
}

function segmentsCross(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const o = (p: Pt, q: Pt, r: Pt) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** The first pair of edges that cross, if the outline loops over itself. */
export function selfIntersection(pts: Pt[]): [number, number] | null {
  const n = pts.length;
  // Bounding boxes per edge; a sort on min-x keeps it near n log n for a well-behaved outline.
  const edges = pts.map((p, i) => {
    const q = pts[(i + 1) % n];
    return { i, x0: Math.min(p[0], q[0]), x1: Math.max(p[0], q[0]), y0: Math.min(p[1], q[1]), y1: Math.max(p[1], q[1]) };
  }).sort((a, b) => a.x0 - b.x0);
  for (let u = 0; u < n; u++) {
    const A = edges[u];
    for (let v = u + 1; v < n && edges[v].x0 <= A.x1; v++) {
      const B = edges[v];
      if (B.y0 > A.y1 || B.y1 < A.y0) continue;
      const i = A.i, j = B.i;
      if (Math.abs(i - j) <= 1 || Math.abs(i - j) === n - 1) continue;
      if (segmentsCross(pts[i], pts[(i + 1) % n], pts[j], pts[(j + 1) % n])) return [Math.min(i, j), Math.max(i, j)];
    }
  }
  return null;
}

export interface OutputPins {
  /** Output pins (and disc holes). */
  count: number;
  /** Their circle's radius, mm. */
  R: number;
  /** Pin radius, mm. */
  r: number;
  /** Disc hole radius, mm (r + e + play). */
  hole: number;
}

export interface CycloidCheck {
  lobes: number;
  /** i = ω_in/ω_out. */
  ratio: number;
  /** e·N/R: below 1, or the curve is not a trochoid the pins can roll on. */
  k1: number;
  minRadius: number;
  maxRadius: number;
  /** Largest distance between the polygon's chords and the exact curve, mm. */
  chordError: number;
  selfIntersecting: boolean;
  /** Ring pins against the disc over one output revolution. */
  sweep: SweepResult;
  /** Pins touching (within 0.02 mm beyond the play) on average: the load share. */
  pinsInContact: number;
  /** The disc's turn at input 0 (degrees) that puts a valley on pin 0, and the gap there. */
  phase: { disc: number; gap: number };
  /** Output pins in the disc's holes over the same sweep. */
  outputSweep?: SweepResult;
  errors: string[];
  warnings: string[];
}

/** Poses of the disc for input angle θ (radians): centre on the eccentric, turned −θ/lobes. */
export function discPose(s: CycloidSpec, theta: number): { at: Pt; angle: number } {
  return { at: [s.e * Math.cos(theta), s.e * Math.sin(theta)], angle: -theta / (s.pins - 1) };
}

/**
 * Checks a disc: K1 = eN/R < 1, no self-intersection, the chord error, and
 * a sweep over one output revolution (`lobes` input turns, `stepsPerTurn`
 * samples each) of the ring pins against the disc and the output pins in its
 * holes, reporting the worst penetration.
 */
export function checkCycloid(s: CycloidSpec, out?: OutputPins, stepsPerTurn = 36, bore?: number): CycloidCheck {
  const N = s.pins, lobes = N - 1;
  const errors: string[] = [], warnings: string[] = [];
  const k1 = (s.e * N) / s.R;
  if (k1 >= 1) errors.push(`eccentricity × pins / pin circle radius = ${k1.toFixed(3)}: it must be under 1 (smaller e or a bigger pin circle)`);
  const outline = cycloidOutline(s);
  const radii = outline.map((p) => Math.hypot(p[0], p[1]));
  const minRadius = Math.min(...radii), maxRadius = Math.max(...radii);
  let chordError = 0;
  const n = outline.length;
  for (let i = 0; i < n; i++) {
    // The outline was reversed for counter-clockwise order: point i is the curve at t = 2π(n − 1 − i)/n.
    const t = (2 * Math.PI * (n - 1 - i - 0.5)) / n;
    const mid = curveAt(s, t);
    const a = outline[i], b = outline[(i + 1) % n];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const l = Math.hypot(dx, dy) || 1;
    chordError = Math.max(chordError, Math.abs(((mid[0] - a[0]) * dy - (mid[1] - a[1]) * dx) / l));
  }
  const crossing = selfIntersection(outline);
  if (crossing) errors.push(`the disc outline loops over itself (edges ${crossing[0]} and ${crossing[1]}): the pins are too big for this eccentricity; use smaller pins, a smaller e or more lobes`);
  if (s.r >= s.R * Math.sin(Math.PI / N)) errors.push(`ring pins Ø${(2 * s.r).toFixed(2)} overlap each other on a Ø${(2 * s.R).toFixed(1)} circle of ${N}`);
  const disc: Shape2D = { kind: "polygon", outline, solid: "inside", inner: minRadius, outer: maxRadius };
  const pin: Shape2D = { kind: "circle", r: s.r };
  const samples: { at: number; gap: number }[] = [];
  const outSamples: { at: number; gap: number }[] = [];
  let touching = 0;
  const total = lobes * stepsPerTurn;
  const tol = (s.clearance ?? 0) + 0.02;
  for (let k = 0; k < total; k++) {
    const th = (2 * Math.PI * k) / stepsPerTurn;
    const pose = discPose(s, th);
    const d: Placed2D = { shape: disc, ...pose };
    let worst = Infinity;
    for (let j = 0; j < N; j++) {
      const a = (2 * Math.PI * j) / N;
      const g = gap(d, { shape: pin, at: [s.R * Math.cos(a), s.R * Math.sin(a)], angle: 0 });
      worst = Math.min(worst, g);
      if (g <= tol) touching++;
    }
    samples.push({ at: (th * 180) / Math.PI, gap: worst });
    if (out) {
      // The output flange turns with the disc about the fixed axis; its pins sit in the disc's holes.
      let w = Infinity;
      const c = Math.cos(pose.angle), sn = Math.sin(pose.angle);
      for (let j = 0; j < out.count; j++) {
        const a = (2 * Math.PI * j) / out.count;
        const hx = out.R * Math.cos(a), hy = out.R * Math.sin(a);
        const hole: Pt = [pose.at[0] + hx * c - hy * sn, pose.at[1] + hx * sn + hy * c];
        const pinAt: Pt = [hx * c - hy * sn, hx * sn + hy * c];
        w = Math.min(w, out.hole - out.r - Math.hypot(hole[0] - pinAt[0], hole[1] - pinAt[1]));
      }
      outSamples.push({ at: (th * 180) / Math.PI, gap: w });
    }
  }
  const sweep = summarise(samples);
  if (sweep.penetration > 1e-3) errors.push(`the disc digs ${sweep.penetration.toFixed(3)} mm into a ring pin at input ${sweep.worstAt.toFixed(1)}°`);
  const outputSweep = out ? summarise(outSamples) : undefined;
  if (out) {
    if (outputSweep!.penetration > 1e-6) errors.push(`output pins bind in the disc holes by ${outputSweep!.penetration.toFixed(3)} mm: the holes must be at least pin Ø + 2e`);
    if (out.R + out.hole > minRadius - 1) errors.push(`the output holes (to r = ${(out.R + out.hole).toFixed(2)}) break into the lobes (from r = ${minRadius.toFixed(2)})`);
    if (2 * out.R * Math.sin(Math.PI / out.count) < 2 * out.hole + 1) errors.push(`${out.count} output holes Ø${(2 * out.hole).toFixed(2)} on Ø${(2 * out.R).toFixed(1)} leave under 1 mm between them`);
    if (bore != null && out.R - out.hole < bore + 1) errors.push(`the output holes (from r = ${(out.R - out.hole).toFixed(2)}) come within 1 mm of the Ø${(2 * bore).toFixed(1)} bearing bore`);
  }
  if (k1 < 0.3) warnings.push(`K1 = ${k1.toFixed(2)} is low: shallow lobes carry little torque (0.5 to 0.8 is usual)`);
  const pd = discPose(s, 0);
  const g0 = gap({ shape: disc, ...pd }, { shape: pin, at: [s.R, 0], angle: 0 });
  return {
    lobes, ratio: cycloidalRatio(N, lobes), k1, minRadius, maxRadius, chordError, selfIntersecting: !!crossing,
    sweep, pinsInContact: touching / total, phase: { disc: (pd.angle * 180) / Math.PI, gap: g0 }, outputSweep, errors, warnings,
  };
}
