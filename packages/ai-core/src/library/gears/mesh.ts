/**
 * Meshing checks in the plane of rotation: the signed gap between placed 2D
 * shapes (gear outlines, a cycloidal disc, round pins), swept over a tooth
 * pitch. A spur stage is prismatic, so the transverse section is the whole
 * story; the outlines are the very polygons the recipes extrude, so what is
 * measured is what is built (chords included).
 *
 * gap > 0: the clearance between the two; gap < 0: the deepest vertex of one
 * inside the other (penetration depth).
 */
import { gearCircles, involuteOutline, meshPhase, pairReport, type GearSpec, type MeshKind, type PairGeometry, type PairReport, type Pt } from "./involute";

export type Shape2D =
  /** `solid`: material inside the outline (a gear, a disc) or outside it (a ring's tooth spaces). `inner`/`outer`: the
   * radii (own frame) between which the outline lies, to skip what cannot touch. */
  | { kind: "polygon"; outline: Pt[]; solid: "inside" | "outside"; inner: number; outer: number }
  | { kind: "circle"; r: number };

export interface Placed2D {
  shape: Shape2D;
  at: Pt;
  /** Radians, counter-clockwise. */
  angle: number;
}

function world(p: Placed2D): Pt[] {
  if (p.shape.kind !== "polygon") return [];
  const c = Math.cos(p.angle), s = Math.sin(p.angle);
  return p.shape.outline.map(([x, y]) => [p.at[0] + x * c - y * s, p.at[1] + x * s + y * c]);
}

function inPolygon(q: Pt, poly: Pt[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > q[1] !== yj > q[1] && q[0] < ((xj - xi) * (q[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

function segDist(q: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(q[0] - a[0] - t * dx, q[1] - a[1] - t * dy);
}

const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** The edges (as index pairs into `pts`) with an end within [lo, hi] of `c`. */
function near(pts: Pt[], c: Pt, lo: number, hi: number): number[] {
  const out: number[] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const d0 = dist(pts[i], c), d1 = dist(pts[(i + 1) % n], c);
    if ((d0 >= lo && d0 <= hi) || (d1 >= lo && d1 <= hi) || (d0 < lo && d1 > hi) || (d1 < lo && d0 > hi)) out.push(i);
  }
  return out;
}

const reach = (s: Shape2D): [number, number] => (s.kind === "circle" ? [0, s.r] : s.solid === "outside" ? [s.inner, Infinity] : [0, s.outer]);

/** Signed gap between two placed shapes (mm): clearance, or minus the penetration depth. */
export function gap(a: Placed2D, b: Placed2D): number {
  if (a.shape.kind === "circle" && b.shape.kind === "circle") return dist(a.at, b.at) - a.shape.r - b.shape.r;
  if (a.shape.kind === "circle") return gap(b, a);
  const pa = world(a);
  if (b.shape.kind === "circle") {
    // Exact for a round pin: the distance from its centre to the outline, less its radius.
    const inside = inPolygon(b.at, pa) === (a.shape.solid === "inside");
    let d = Infinity;
    for (let i = 0; i < pa.length; i++) d = Math.min(d, segDist(b.at, pa[i], pa[(i + 1) % pa.length]));
    return inside ? -(d + b.shape.r) : d - b.shape.r;
  }
  const pb = world(b);
  const margin = 2;
  const [ai, ao] = reach(a.shape), [bi, bo] = reach(b.shape);
  // Edges of each that come within reach of the other's material.
  const ea = near(pa, b.at, bi - margin, bo + margin), eb = near(pb, a.at, ai - margin, ao + margin);
  if (!ea.length || !eb.length) return Infinity;
  let pen = 0, clear = Infinity;
  const measure = (pts: Pt[], edges: number[], other: Pt[], otherEdges: number[], solidInside: boolean) => {
    const seen = new Set<number>();
    for (const i of edges) for (const k of [i, (i + 1) % pts.length]) {
      if (seen.has(k)) continue;
      seen.add(k);
      const q = pts[k];
      let d = Infinity;
      for (const j of otherEdges) d = Math.min(d, segDist(q, other[j], other[(j + 1) % other.length]));
      if (inPolygon(q, other) === solidInside) pen = Math.max(pen, d);
      else clear = Math.min(clear, d);
    }
  };
  measure(pa, ea, pb, eb, b.shape.solid === "inside");
  measure(pb, eb, pa, ea, a.shape.solid === "inside");
  return pen > 1e-12 ? -pen : clear;
}

export function gearShape(g: GearSpec): Shape2D {
  const c = gearCircles(g);
  return g.internal
    ? { kind: "polygon", outline: involuteOutline(g), solid: "outside", inner: c.ra, outer: c.rf }
    : { kind: "polygon", outline: involuteOutline(g), solid: "inside", inner: c.rf, outer: c.ra };
}

export interface SweepSample {
  /** Driver angle from the start, degrees. */
  at: number;
  gap: number;
}

export interface SweepResult {
  samples: SweepSample[];
  /** Smallest gap over the sweep (negative: the deepest penetration). */
  worstGap: number;
  /** Deepest penetration (0 when nothing overlaps). */
  penetration: number;
  /** Smallest clearance among samples with no overlap. */
  minClearance: number;
  /** Where the worst sample is, degrees of the driver. */
  worstAt: number;
}

export function summarise(samples: SweepSample[]): SweepResult {
  let worst = samples[0];
  for (const s of samples) if (s.gap < worst.gap) worst = s;
  const clear = samples.filter((s) => s.gap >= 0).map((s) => s.gap);
  return { samples, worstGap: worst.gap, penetration: Math.max(0, -worst.gap), minClearance: clear.length ? Math.min(...clear) : 0, worstAt: worst.at };
}

/** The two gears of a pair placed for a driver angle θ1: gear 1 at the origin, gear 2 on +X (external) or the ring at the origin, pinion on +X (internal). */
export function placePair(p: PairGeometry, theta1: number, extra2 = 0): [Placed2D, Placed2D] {
  const gen = p.generated ? { generated: true } : {};
  const g1: GearSpec = { m: p.m, z: p.z1, alpha: p.alpha, x: p.x1, thin: p.thin1, ...gen };
  const g2: GearSpec = { m: p.m, z: p.z2, alpha: p.alpha, internal: p.kind === "internal", x: p.x2, thin: p.thin2, ...(p.kind === "internal" ? {} : gen) };
  const c = p.centre ?? pairReport(p).centre;
  const th2 = meshPhase(p.kind, p.z1, p.z2, theta1, 0) + extra2;
  // Rolled by the ratio from the phase at θ1 = 0, so a sweep follows the kinematics rather than re-snapping each sample.
  const s1 = shapeCache(g1), s2 = shapeCache(g2);
  return p.kind === "external"
    ? [{ shape: s1, at: [0, 0], angle: theta1 }, { shape: s2, at: [c, 0], angle: th2 }]
    : [{ shape: s1, at: [c, 0], angle: theta1 }, { shape: s2, at: [0, 0], angle: th2 }];
}

const shapes = new Map<string, Shape2D>();
function shapeCache(g: GearSpec): Shape2D {
  const k = JSON.stringify(g);
  let s = shapes.get(k);
  if (!s) {
    s = gearShape(g);
    if (shapes.size > 64) shapes.clear();
    shapes.set(k, s);
  }
  return s;
}

export interface PairCheck extends PairReport {
  sweep: SweepResult;
  /** Backlash measured on the built outlines: gear 2 turned each way until it touches, as arc on its operating pitch circle (mm). */
  measuredBacklash: number;
}

/**
 * Sweeps gear 1 through one tooth pitch (`steps` samples) with gear 2 rolling
 * at the ratio, and measures the free play of gear 2 at the start. The
 * analytic report (contact ratio, backlash, clearances) comes with it.
 */
export function checkPair(p: PairGeometry, steps = 24): PairCheck {
  const rep = pairReport(p);
  const pair = { ...p, centre: rep.centre };
  const samples: SweepSample[] = [];
  const pitch1 = (2 * Math.PI) / p.z1;
  for (let k = 0; k < steps; k++) {
    // Gear 2's angle is its phase rolled kinematically: meshPhase handles θ1 directly.
    const th = (pitch1 * k) / steps;
    const [a, b] = placePair(pair, th);
    samples.push({ at: (th * 180) / Math.PI, gap: gap(a, b) });
  }
  const sweep = summarise(samples);
  const r2w = (p.m * p.z2 * Math.cos(((p.alpha ?? 20) * Math.PI) / 180)) / 2 / Math.cos((rep.operatingAngle * Math.PI) / 180);
  const play = (sign: number) => {
    const pitch2 = (2 * Math.PI) / p.z2;
    const g = (d: number) => {
      const [a, b] = placePair(pair, 0, sign * d);
      return gap(a, b);
    };
    if (g(0) <= 0) return 0;
    let lo = 0, hi = 0;
    for (let k = 1; k <= 200; k++) {
      const d = (pitch2 / 2) * (k / 200);
      if (g(d) <= 0) {
        hi = d;
        break;
      }
      lo = d;
    }
    if (!hi) return pitch2 / 2;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (g(mid) > 0) lo = mid;
      else hi = mid;
    }
    return lo;
  };
  const measuredBacklash = (play(1) + play(-1)) * r2w;
  return { ...rep, sweep, measuredBacklash };
}

export type { MeshKind };
