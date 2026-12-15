/**
 * Static tip-over check for a machine standing on wheels or feet.
 *
 * The ground is the plane normal to `up` through the lowest support point.
 * Every support point is projected onto it, and their convex hull is the
 * support polygon. The centre of mass is projected straight down onto it
 * (the ground point), and its height above the ground is h.
 *
 * - margin: the signed distance from the ground point to the nearest edge
 *   of the polygon, positive inside. The machine tips over that edge first.
 * - tip-over angle: atan(margin / h). This is how far the machine can be
 *   tilted about that edge, or the slope it can stand across, before the
 *   centre of mass passes over the edge.
 * - directional margins: along ±X and ±Y of the ground plane, the distance
 *   from the ground point to the polygon's boundary. Each is at least the
 *   margin, and is what a team reads as "room before it tips forward".
 *
 * Static only: no accelerations, no wheel compliance.
 */
import { cross, dot, norm, type V3 } from "./rigid";

export interface StabilityInput {
  com: V3;
  /** World points the machine stands on (wheel and foot bottoms). */
  support: readonly V3[];
  /** Default +Z, the app's up. */
  up?: V3;
}

export type Dir = "+X" | "-X" | "+Y" | "-Y";

export interface StabilityResult {
  /** Enough support points to make an area (3 or more not on a line). */
  ok: boolean;
  /** Why there is no polygon (fewer than 3 points, or all on a line). */
  problem?: string;
  inside: boolean;
  /** The centre of mass projected onto the ground, world mm. */
  groundPoint: V3;
  /** Height of the centre of mass above the ground, mm. */
  comHeight: number;
  /** Signed distance from the ground point to the nearest polygon edge, mm (negative outside). */
  margin: number;
  /** atan(margin / comHeight) at the weakest edge, degrees (negative: it tips over as it stands). */
  tipAngleDeg: number;
  /** The weakest edge, world points on the ground, and the outward direction it tips towards. */
  weakest: { a: V3; b: V3; outward: V3 } | null;
  /** Distance along each ground direction to the polygon's boundary, mm; null when the ray misses (outside). */
  directional: Record<Dir, number | null>;
  /** Tip-over angle for each direction, degrees, from the directional margins. */
  directionalAngleDeg: Record<Dir, number | null>;
  /** The support polygon on the ground, world points, counter-clockwise seen from above. */
  polygon: V3[];
}

/** Ground axes: X and Y of the world projected onto the ground plane (falls back when up is along X). */
function groundAxes(up: V3): [V3, V3] {
  const u = scale(up, 1 / norm(up));
  let e1 = sub([1, 0, 0], scale(u, u[0]));
  if (norm(e1) < 1e-6) e1 = sub([0, 1, 0], scale(u, u[1]));
  e1 = scale(e1, 1 / norm(e1));
  const e2 = cross(u, e1);
  return [e1, e2];
}

const sub = (a: readonly number[], b: readonly number[]): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: readonly number[], b: readonly number[]): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: readonly number[], s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];

type P2 = [number, number];

/** Convex hull, counter-clockwise, collinear points dropped (Andrew's monotone chain). */
export function convexHull(points: readonly P2[]): P2[] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const turn = (o: P2, a: P2, b: P2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: P2[] = [];
  for (const q of p) {
    while (lower.length >= 2 && turn(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: P2[] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && turn(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

const DIRS: [Dir, P2][] = [["+X", [1, 0]], ["-X", [-1, 0]], ["+Y", [0, 1]], ["-Y", [0, -1]]];

export function stability({ com, support, up = [0, 0, 1] }: StabilityInput): StabilityResult {
  const u = scale(up, 1 / norm(up));
  const [e1, e2] = groundAxes(u);
  const emptyDir = () => ({ "+X": null, "-X": null, "+Y": null, "-Y": null });
  const groundH = support.length ? Math.min(...support.map((s) => dot(s, u))) : dot(com, u);
  const comHeight = dot(com, u) - groundH;
  const groundPoint = add(com, scale(u, -comHeight));
  const to2 = (p: readonly number[]): P2 => [dot(p, e1), dot(p, e2)];
  const to3 = (q: P2): V3 => add(add(scale(e1, q[0]), scale(e2, q[1])), scale(u, groundH));
  const hull = convexHull(support.map(to2));
  const base = { groundPoint, comHeight, polygon: hull.map(to3) };
  if (hull.length < 3) {
    return {
      ...base, ok: false, inside: false, margin: 0, tipAngleDeg: 0, weakest: null, directional: emptyDir(), directionalAngleDeg: emptyDir(),
      problem: support.length < 3 ? "Fewer than 3 support points: nothing stands on its own." : "The support points are on a line: it can roll or tip about it.",
    };
  }
  const c = to2(com);
  let margin = Infinity;
  let weak = 0;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const len = Math.hypot(ex, ey);
    // Counter-clockwise: the inside is to the left of each edge.
    const d = (ex * (c[1] - a[1]) - ey * (c[0] - a[0])) / len;
    if (d < margin) {
      margin = d;
      weak = i;
    }
  }
  const inside = margin >= 0;
  const angle = (m: number) => (Math.atan2(m, Math.max(comHeight, 1e-9)) * 180) / Math.PI;
  const directional = emptyDir() as Record<Dir, number | null>;
  const directionalAngleDeg = emptyDir() as Record<Dir, number | null>;
  if (inside) {
    for (const [name, d] of DIRS) {
      // The ray leaves a convex polygon through exactly one edge: the nearest positive hit.
      let best = Infinity;
      for (let i = 0; i < hull.length; i++) {
        const a = hull[i], b = hull[(i + 1) % hull.length];
        const ex = b[0] - a[0], ey = b[1] - a[1];
        const den = d[0] * ey - d[1] * ex;
        if (Math.abs(den) < 1e-12) continue;
        const t = ((a[0] - c[0]) * ey - (a[1] - c[1]) * ex) / den;
        const s = ((a[0] - c[0]) * d[1] - (a[1] - c[1]) * d[0]) / den;
        if (t >= -1e-9 && s >= -1e-9 && s <= 1 + 1e-9) best = Math.min(best, Math.max(t, 0));
      }
      directional[name] = Number.isFinite(best) ? best : null;
      directionalAngleDeg[name] = Number.isFinite(best) ? angle(best) : null;
    }
  }
  const a = hull[weak], b = hull[(weak + 1) % hull.length];
  const ex = b[0] - a[0], ey = b[1] - a[1];
  const len = Math.hypot(ex, ey);
  const out2: P2 = [ey / len, -ex / len];
  return {
    ...base, ok: true, inside, margin, tipAngleDeg: angle(margin),
    weakest: { a: to3(a), b: to3(b), outward: add(scale(e1, out2[0]), scale(e2, out2[1])) },
    directional, directionalAngleDeg,
  };
}

/**
 * The points a body stands on: its vertices within `tol` of its lowest
 * point along `up`. For a wheel that is the line along its bottom, for a
 * foot its sole.
 */
export function lowestPoints(positions: ArrayLike<number>, transform: readonly number[] | null, up: V3 = [0, 0, 1], tol = 0.5): V3[] {
  const m = transform;
  const at = (i: number): V3 => {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    return m ? [m[0] * x + m[1] * y + m[2] * z + m[3], m[4] * x + m[5] * y + m[6] * z + m[7], m[8] * x + m[9] * y + m[10] * z + m[11]] : [x, y, z];
  };
  let lo = Infinity;
  for (let i = 0; i + 2 < positions.length; i += 3) lo = Math.min(lo, dot(at(i), up));
  const pts: V3[] = [];
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const p = at(i);
    if (dot(p, up) <= lo + tol) pts.push(p);
  }
  return pts;
}
