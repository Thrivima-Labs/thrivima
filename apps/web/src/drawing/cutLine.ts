/**
 * Stepped and aligned cutting lines (R6), drawn corner by corner. Modelled on
 * SolidWorks' Section View offsets and aligned sections; the line is drawn
 * by clicking its corners:
 *
 * - Stepped: the first segment snaps level or plumb (and through a hole
 *   centre) like a straight cut; every later segment runs either along it (a
 *   cut) or across it (a jog), whichever is nearer the cursor, and a jog's
 *   end snaps across onto a hole centre so the next cut goes through it.
 *   The line is complete once it ends on a cut after at least one jog.
 * - Aligned: one arm, the centre (snapping onto a hole centre or vertex),
 *   and the second arm, which snaps to pass through a hole centre.
 *
 * Sheet millimetres throughout.
 */
import { snapSectionLine } from "./sectionLine";
import type { P2 } from "./model";

const sub = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
const add = (a: P2, b: P2): P2 => [a[0] + b[0], a[1] + b[1]];
const mul = (a: P2, s: number): P2 => [a[0] * s, a[1] * s];
const dot = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1];
const len = (a: P2) => Math.hypot(a[0], a[1]);
const unit = (a: P2): P2 => {
  const l = len(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l] : [1, 0];
};

export interface CutSnap {
  /** The next corner, snapped. */
  point: P2;
  /** The corners so far, the first segment possibly moved by its own snap. */
  path: P2[];
  /** What it snapped to, for the status bar. */
  snapped: string[];
}

/** Where the next corner of a stepped line goes for the cursor at `p`. */
export function stepCorner(path: readonly P2[], p: P2, { anchors = [], tolMm = 2, free = false }: { anchors?: readonly P2[]; tolMm?: number; free?: boolean } = {}): CutSnap {
  if (path.length === 0) return { point: p, path: [], snapped: [] };
  if (path.length === 1) {
    const s = snapSectionLine(path[0], p, { anchors, tolMm, free });
    return { point: s.line[1], path: [s.line[0]], snapped: s.snapped };
  }
  const last = path[path.length - 1];
  if (free) return { point: p, path: [...path], snapped: [] };
  const e = unit(sub(path[1], path[0]));
  const n: P2 = [-e[1], e[0]];
  const d = sub(p, last);
  const along = dot(d, e);
  const across = dot(d, n);
  if (Math.abs(along) >= Math.abs(across)) return { point: add(last, mul(e, along)), path: [...path], snapped: ["along the cut"] };
  // A jog: its end snaps across onto the nearest anchor, so the next cut passes through it.
  let off = across;
  const snapped = ["across"];
  let best = Infinity;
  for (const c of anchors) {
    const k = dot(sub(c, last), n);
    if (Math.abs(k - across) <= tolMm && Math.abs(k - across) < best) {
      best = Math.abs(k - across);
      off = k;
    }
  }
  if (best < Infinity) snapped.push("through a centre");
  return { point: add(last, mul(n, off)), path: [...path], snapped };
}

/** Which segments of a stepped path cut (`true`) and which jog. */
export function roles(path: readonly P2[]): boolean[] {
  if (path.length < 2) return [];
  const e = unit(sub(path[1], path[0]));
  return path.slice(1).map((q, i) => {
    const d = sub(q, path[i]);
    const l = len(d);
    return l > 1e-9 && Math.abs(d[0] * e[1] - d[1] * e[0]) <= Math.sin((5 * Math.PI) / 180) * l;
  });
}

/** A stepped line is complete when it ends on a cut after at least one jog. */
export function steppedComplete(path: readonly P2[]): boolean {
  const r = roles(path);
  return r.length >= 3 && r[r.length - 1] && r.includes(false) && path.slice(1).every((q, i) => len(sub(q, path[i])) > 1e-6);
}

/** Corners of an aligned line for the cursor at `p`: the arm's end, the centre, then the second arm. */
export function alignedCorner(path: readonly P2[], p: P2, { anchors = [], tolMm = 2, free = false }: { anchors?: readonly P2[]; tolMm?: number; free?: boolean } = {}): CutSnap {
  if (free || path.length === 0) return { point: p, path: [...path], snapped: [] };
  if (path.length === 1) {
    // The centre: onto the nearest hole centre or vertex.
    let best: P2 | null = null;
    for (const c of anchors) if (len(sub(c, p)) <= tolMm && (!best || len(sub(c, p)) < len(sub(best, p)))) best = c;
    return best ? { point: best, path: [...path], snapped: ["on a centre"] } : { point: p, path: [...path], snapped: [] };
  }
  // The second arm: turned to pass through a hole centre near its line.
  const c = path[1];
  const r = len(sub(p, c));
  let best: { d: number; dir: P2 } | null = null;
  for (const a of anchors) {
    const v = sub(a, c);
    const l = len(v);
    if (l < 1e-6 || l > r + tolMm) continue;
    const u = unit(v);
    const off = Math.abs(sub(p, c)[0] * u[1] - sub(p, c)[1] * u[0]);
    if (dot(sub(p, c), u) > 0 && off <= tolMm && (!best || off < best.d)) best = { d: off, dir: u };
  }
  return best ? { point: add(c, mul(best.dir, r)), path: [...path], snapped: ["through a centre"] } : { point: p, path: [...path], snapped: [] };
}

/** An aligned line is complete with its three corners, both arms long enough and not straight. */
export function alignedComplete(path: readonly P2[]): boolean {
  if (path.length !== 3) return false;
  const a = sub(path[1], path[0]);
  const b = sub(path[2], path[1]);
  if (len(a) < 1e-6 || len(b) < 1e-6) return false;
  return Math.abs(a[0] * b[1] - a[1] * b[0]) > Math.sin((2 * Math.PI) / 180) * len(a) * len(b);
}
