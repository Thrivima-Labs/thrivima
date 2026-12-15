/**
 * Where a Hole can go (arm report F11): existing sketch points of any sketch
 * (lone points, circle and arc centres, the corners of construction
 * geometry), model vertices and the centres of circular edges. A click near
 * one of them on screen takes it, instead of a free point a few tenths of a
 * millimetre off; the Locations list offers them all, and a whole sketch.
 * Holes go on sketch points, or on all of a sketch's points at once. Pure, so it is tested without WebGL.
 */
import type { RegenBody } from "./regen";
import { isRef } from "./sketch/refs";
import { entityPoints, toWorld, type Frame, type Sketch } from "./sketch/sketchModel";
import { bodyVertices } from "../viewport/vertices";

type Vec3 = [number, number, number];

export type HoleCandidate =
  /** A sketch point: the Hole takes `spoint:<sketch>:<id>` as it is. */
  | { kind: "spoint"; ref: string; world: Vec3 }
  /** A model vertex, or a circular edge's centre: a linked point in a location sketch (F5 links). */
  | { kind: "vertex" | "center"; ref: string; world: Vec3 };

/**
 * The points of a sketch a hole would go on, best first: lone points, then
 * circle and arc centres; without either, the corners of its construction
 * geometry (a construction rectangle laid out for a bolt pattern). Matches
 * the kernel's rule for a whole sketch (gc-features `hole_locations`).
 */
export function holePointsOf(sketch: Sketch, construction: ReadonlySet<string> = new Set()): string[] {
  const used = new Set(sketch.entities.flatMap(entityPoints));
  const lone = sketch.points.filter((p) => !used.has(p.id) && !isRef(p.id)).map((p) => p.id);
  const centres = sketch.entities.flatMap((e) => ((e.type === "circle" || e.type === "arc") && !construction.has(e.id) ? [e.center] : []));
  const out = [...new Set([...lone, ...centres])];
  if (out.length) return out;
  const corners = sketch.entities.flatMap((e) => (e.type === "line" && construction.has(e.id) ? [e.p1, e.p2] : []));
  return [...new Set(corners)].filter((id) => !isRef(id));
}

/** Every point of a sketch a click or the Locations list could mean: its hole points first, then any other end of its geometry. */
export function sketchPoints(sketch: Sketch, construction: ReadonlySet<string>): string[] {
  const first = holePointsOf(sketch, construction);
  const rest = sketch.points.map((p) => p.id).filter((id) => !isRef(id) && !first.includes(id));
  return [...first, ...rest];
}

/** Closed edges that are circles: their centre (world, mm). The mesh repeats the circle's points; the centre is their mean. */
export function circularEdgeCentres(bodies: readonly RegenBody[]): { ref: string; center: Vec3; radius: number }[] {
  const out: { ref: string; center: Vec3; radius: number }[] = [];
  for (const b of bodies) {
    if (b.matrix) continue;
    for (const e of b.edges ?? []) {
      if (!e.ref.startsWith("edge:")) continue;
      const p = e.points;
      const n = Math.floor(p.length / 3);
      if (n < 8) continue;
      const l = (n - 1) * 3;
      if (Math.hypot(p[0] - p[l], p[1] - p[l + 1], p[2] - p[l + 2]) > 1e-4) {
        // An open arc (a slot's end): the circle through its ends and middle.
        const arc = arcCentre(p, n);
        if (arc) out.push({ ref: e.ref, ...arc });
        continue;
      }
      let cx = 0, cy = 0, cz = 0;
      for (let i = 0; i < n - 1; i++) {
        cx += p[i * 3];
        cy += p[i * 3 + 1];
        cz += p[i * 3 + 2];
      }
      const m = n - 1;
      cx /= m;
      cy /= m;
      cz /= m;
      let r = 0;
      const radii: number[] = [];
      for (let i = 0; i < m; i++) {
        const d = Math.hypot(p[i * 3] - cx, p[i * 3 + 1] - cy, p[i * 3 + 2] - cz);
        radii.push(d);
        r += d;
      }
      r /= m;
      if (!(r > 1e-3) || radii.some((d) => Math.abs(d - r) > Math.max(0.02, r * 0.02))) continue;
      out.push({ ref: e.ref, center: [cx, cy, cz], radius: r });
    }
  }
  return out;
}

/** Centre and radius of the circle an open polyline follows, or null when it is not a circular arc. */
function arcCentre(p: ArrayLike<number>, n: number): { center: Vec3; radius: number } | null {
  const at = (i: number): Vec3 => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];
  const a = at(0), b = at(Math.floor(n / 2)), c = at(n - 1);
  const sub = (u: Vec3, v: Vec3): Vec3 => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
  const cross = (u: Vec3, v: Vec3): Vec3 => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const dot = (u: Vec3, v: Vec3) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const ab = sub(b, a), ac = sub(c, a);
  const nrm = cross(ab, ac);
  const nn = dot(nrm, nrm);
  if (nn < 1e-12) return null;
  // Circumcentre of a, b, c.
  const t1 = cross(nrm, ab), t2 = cross(ac, nrm);
  const k = 1 / (2 * nn);
  const off: Vec3 = [(dot(ac, ac) * t1[0] + dot(ab, ab) * t2[0]) * k, (dot(ac, ac) * t1[1] + dot(ab, ab) * t2[1]) * k, (dot(ac, ac) * t1[2] + dot(ab, ab) * t2[2]) * k];
  const center: Vec3 = [a[0] + off[0], a[1] + off[1], a[2] + off[2]];
  const r = Math.hypot(off[0], off[1], off[2]);
  if (!(r > 1e-3)) return null;
  for (let i = 0; i < n; i++) {
    const q = at(i);
    if (Math.abs(Math.hypot(q[0] - center[0], q[1] - center[1], q[2] - center[2]) - r) > Math.max(0.02, r * 0.02)) return null;
  }
  return { center, radius: r };
}

export interface HoleSketch {
  id: string;
  frame: Frame;
  sketch: Sketch;
  construction: ReadonlySet<string>;
}

/** Everything a hole location can snap to. */
export function holeCandidates(sketches: readonly HoleSketch[], bodies: readonly RegenBody[]): HoleCandidate[] {
  const out: HoleCandidate[] = [];
  for (const s of sketches) {
    const at = new Map(s.sketch.points.map((p) => [p.id, p]));
    for (const id of sketchPoints(s.sketch, s.construction)) {
      const p = at.get(id);
      if (!p) continue;
      const w = toWorld(s.frame, p.x, p.y);
      out.push({ kind: "spoint", ref: `spoint:${s.id}:${id}`, world: [w.x, w.y, w.z] });
    }
  }
  for (const c of circularEdgeCentres(bodies)) out.push({ kind: "center", ref: c.ref, world: c.center });
  for (const b of bodies) {
    if (b.matrix) continue;
    for (const v of bodyVertices(b.edges)) out.push({ kind: "vertex", ref: v.ref, world: v.point });
  }
  return out;
}

/**
 * The candidate nearest `at` on screen within `radiusPx`, or null. Sketch
 * points win a tie with model geometry at the same spot, since the hole
 * then follows the sketch the user drew for it.
 */
export function nearestCandidate(
  candidates: readonly HoleCandidate[],
  project: (w: Vec3) => { x: number; y: number; visible: boolean },
  at: { x: number; y: number },
  radiusPx: number,
): HoleCandidate | null {
  let best: { c: HoleCandidate; d: number } | null = null;
  for (const c of candidates) {
    const q = project(c.world);
    if (!q.visible) continue;
    const d = Math.hypot(q.x - at.x, q.y - at.y) - (c.kind === "spoint" ? 0.5 : 0);
    if (d <= radiusPx && (!best || d < best.d)) best = { c, d };
  }
  return best?.c ?? null;
}
