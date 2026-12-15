/**
 * The cutting line of a section view (DT-8). It may start and end outside the
 * view, as drafters draw it; it snaps level or plumb near those angles and
 * through a hole centre or vertex it passes close to, and its view is the one
 * it crosses most (else the nearest).
 */
import { boxDistance, type HitBox } from "./picking";
import type { P2 } from "./model";

const SNAP_DEG = 5;

export interface SectionSnap {
  /** The line after snapping, in sheet mm. */
  line: [P2, P2];
  /** What it snapped to, for the status bar: "level", "plumb", "through a centre". */
  snapped: string[];
}

/**
 * `a` to `b` snapped: within 5° of level or plumb it becomes exactly so, then
 * it shifts onto the nearest `anchors` point (hole centres, vertices) within
 * `tolMm` across it. `free` (Alt held) turns snapping off.
 */
export function snapSectionLine(a: P2, b: P2, { anchors = [], tolMm = 2, free = false }: { anchors?: readonly P2[]; tolMm?: number; free?: boolean } = {}): SectionSnap {
  if (free) return { line: [a, b], snapped: [] };
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  if (Math.hypot(dx, dy) < 1e-9) return { line: [a, b], snapped: [] };
  const ang = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 180;
  const level = ang < SNAP_DEG || ang > 180 - SNAP_DEG;
  const plumb = Math.abs(ang - 90) < SNAP_DEG;
  const snapped: string[] = [];
  let p: P2 = [...a];
  let q: P2 = [...b];
  if (level) {
    q = [b[0], a[1]];
    snapped.push("level");
  } else if (plumb) {
    q = [a[0], b[1]];
    snapped.push("plumb");
  }
  if (level || plumb) {
    // The anchor nearest across the line, among those along its length.
    const axis = level ? 1 : 0;
    const along = level ? 0 : 1;
    const [lo, hi] = [Math.min(p[along], q[along]), Math.max(p[along], q[along])];
    let best: { d: number; c: number } | null = null;
    for (const c of anchors) {
      if (c[along] < lo - tolMm || c[along] > hi + tolMm) continue;
      const d = Math.abs(c[axis] - p[axis]);
      if (d <= tolMm && (!best || d < best.d)) best = { d, c: c[axis] };
    }
    if (best) {
      p = axis ? [p[0], best.c] : [best.c, p[1]];
      q = axis ? [q[0], best.c] : [best.c, q[1]];
      snapped.push("through a centre");
    }
  }
  return { line: [p, q], snapped };
}

/** Length of segment a–b inside box `b` (Liang–Barsky clipping). */
export function lengthInBox(a: P2, b: P2, box: HitBox["box"]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  let t0 = 0;
  let t1 = 1;
  const edges: [number, number][] = [[-dx, a[0] - box[0]], [dx, box[2] - a[0]], [-dy, a[1] - box[1]], [dy, box[3] - a[1]]];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return 0;
      continue;
    }
    const r = q / p;
    if (p < 0) t0 = Math.max(t0, r);
    else t1 = Math.min(t1, r);
    if (t0 > t1) return 0;
  }
  return (t1 - t0) * Math.hypot(dx, dy);
}

/**
 * The view a cutting line belongs to: the one it crosses for the longest
 * stretch, else the one nearest its middle. Ids not in `viewIds` (annotations)
 * are ignored.
 */
export function sectionParent(a: P2, b: P2, boxes: readonly HitBox[], viewIds: ReadonlySet<string>): string | null {
  let best: { id: string; len: number } | null = null;
  for (const x of boxes) {
    if (!viewIds.has(x.id)) continue;
    const len = lengthInBox(a, b, x.box);
    if (len > 0 && (!best || len > best.len)) best = { id: x.id, len };
  }
  if (best) return best.id;
  const mid: P2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  let near: { id: string; d: number } | null = null;
  for (const x of boxes) {
    if (!viewIds.has(x.id)) continue;
    const d = boxDistance(mid, x.box);
    if (!near || d < near.d) near = { id: x.id, d };
  }
  return near?.id ?? null;
}
