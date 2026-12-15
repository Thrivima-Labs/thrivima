/**
 * Outlines drawn on a view for the Crop and Broken-out tools: corners
 * clicked one by one. Two corners and Enter make the rectangle they span;
 * three or more make a polygon, closed by clicking the first corner again
 * or by Enter.
 */
import type { P2 } from "./model";

/** The closed outline the corners make, or null while there are too few. */
export function outlineOf(corners: readonly P2[]): P2[] | null {
  if (corners.length === 2) {
    const [a, b] = corners;
    if (Math.abs(a[0] - b[0]) < 1e-6 || Math.abs(a[1] - b[1]) < 1e-6) return null;
    const [x0, x1] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
    const [y0, y1] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  }
  if (corners.length < 3) return null;
  // A last corner repeated (a double-click) is not a corner of its own.
  const pts = corners.filter((p, i) => i === 0 || Math.hypot(p[0] - corners[i - 1][0], p[1] - corners[i - 1][1]) > 1e-6);
  return pts.length >= 3 && Math.abs(area(pts)) > 1e-9 ? pts : null;
}

/** True when `p` lands on the first corner: the click closes the outline. */
export function closesOutline(corners: readonly P2[], p: P2, tol: number): boolean {
  return corners.length >= 3 && Math.hypot(p[0] - corners[0][0], p[1] - corners[0][1]) <= tol;
}

/** Signed area (counter-clockwise positive). */
export function area(pts: readonly P2[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const [a, b] = [pts[i], pts[(i + 1) % pts.length]];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s / 2;
}
