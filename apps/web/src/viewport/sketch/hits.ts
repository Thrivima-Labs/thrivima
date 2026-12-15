/** Plane and screen geometry for sketch hit tests and picking (pure functions). */

export type Pt = readonly [number, number];
export type Loop = ReadonlyArray<Pt>;

/** Distance from `p` to the segment a-b. */
export function segDist(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const L = dx * dx + dy * dy || 1e-12;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Whether `pt` lies inside the loop (even-odd rule; the loop may repeat its first point or not). */
export function inPoly(pt: Pt, poly: Loop): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a[1] > pt[1] !== b[1] > pt[1] && pt[0] < ((b[0] - a[0]) * (pt[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/** Signed area (shoelace). */
export function polyArea(poly: Loop): number {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += (poly[j][0] + poly[i][0]) * (poly[j][1] - poly[i][1]);
  return a / 2;
}

/** Area of a region: its outer loop less its holes. */
export function regionArea(outer: Loop, holes: readonly Loop[]): number {
  return Math.abs(polyArea(outer)) - holes.reduce((sum, h) => sum + Math.abs(polyArea(h)), 0);
}

/** The smallest region that contains `pt` (inside its outer loop, outside its holes), or null. */
export function smallestRegion<R extends { id: string; outer: Loop; holes: readonly Loop[] }>(pt: Pt, regions: readonly R[], area: (r: R) => number): R | null {
  let best: R | null = null;
  let bestArea = Infinity;
  for (const r of regions) {
    if (!inPoly(pt, r.outer) || r.holes.some((h) => inPoly(pt, h))) continue;
    const a = area(r);
    if (a < bestArea) {
      bestArea = a;
      best = r;
    }
  }
  return best;
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const inRect = (r: Rect, x: number, y: number) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;

/** Whether the segment a-b touches the rectangle (an end inside, or crossing an edge). */
export function segmentTouchesRect(r: Rect, ax: number, ay: number, bx: number, by: number): boolean {
  if (inRect(r, ax, ay) || inRect(r, bx, by)) return true;
  // Liang–Barsky clip of the segment against the rectangle.
  let t0 = 0, t1 = 1;
  const dx = bx - ax, dy = by - ay;
  const edges: [number, number][] = [
    [-dx, ax - r.left],
    [dx, r.right - ax],
    [-dy, ay - r.top],
    [dy, r.bottom - ay],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1) return false;
  }
  return true;
}
