/**
 * Where a helix starts, shown while its dialog or a Sweep along it is open
 * (book phase 3, 3D-33). A sweep along a helix screws the section from where
 * it lies; a section drawn on a plane the helix does not start on came out a
 * three-quarter turn out of phase, silently. The start is marked with an
 * arrow along the first stretch of the curve, and Sweep says when the
 * section is not where the helix starts.
 */
import { formatLength, type LengthUnit } from "../ui";
import type { ValueLabel } from "./previewLabels";
import { segPoints } from "./refDetail";
import type { Frame, Region } from "./sketch/sketchModel";

type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const at = (p: ArrayLike<number>, i: number): V3 => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];

/**
 * "Start" with an arrow from a curve's first point along its first stretch
 * (about a tenth of a turn, never less than a few mm), or null for no curve.
 */
export function curveStartLabel(points: ArrayLike<number> | undefined, id = "helix-start"): ValueLabel | null {
  const n = points ? Math.floor(points.length / 3) : 0;
  if (!points || n < 2) return null;
  const p0 = at(points, 0);
  let total = 0;
  for (let i = 1; i < n; i++) total += Math.hypot(...sub(at(points, i), at(points, i - 1)));
  // Far enough along to show the way it turns, short of the whole curve.
  const want = Math.min(Math.max(total / 40, 3), total / 4);
  let len = 0;
  let k = 1;
  for (; k < n - 1; k++) {
    len += Math.hypot(...sub(at(points, k), at(points, k - 1)));
    if (len >= want) break;
  }
  return { id, from: p0, at: at(points, k), text: "Start" };
}

/**
 * What is wrong with a sweep section on a helix starting at `start`, or null
 * when the section is at the start: off the section's plane by more than a
 * hair, or on it but away from the section (the far side of the axis).
 */
export function sectionOffStart(start: V3, frame: Frame, region: Pick<Region, "outer">, units: LengthUnit): string | null {
  const d = sub(start, frame.origin);
  const off = dot(d, frame.n);
  const pts = region.outer.segs.flatMap(segPoints);
  if (!pts.length) return null;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 1e-6);
  const tol = Math.max(1e-3, size * 1e-3);
  const say = (why: string) => `The helix does not start at the section: ${why}. The sweep turns the section from where it lies, so it comes out of phase. Draw the section on a plane through the helix's start (marked Start), or change the helix's Start angle.`;
  if (Math.abs(off) > tol) return say(`its start is ${formatLength(Math.abs(off), units)} off the section's plane`);
  const u = dot(d, frame.x), v = dot(d, frame.y);
  const slack = size * 0.25;
  const inBox = u >= Math.min(...xs) - slack && u <= Math.max(...xs) + slack && v >= Math.min(...ys) - slack && v <= Math.max(...ys) + slack;
  if (!inBox) {
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    return say(`its start is ${formatLength(Math.hypot(u - cx, v - cy), units)} from the section`);
  }
  return null;
}
