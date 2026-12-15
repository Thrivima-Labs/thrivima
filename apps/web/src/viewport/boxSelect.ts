/**
 * Box selection (C1 onBoxSelect, plan §4.5 task 9): which bodies, faces or
 * edges a screen rectangle selects. "window" takes what lies wholly inside,
 * "crossing" what lies inside or touches it. The geometry tests are pure
 * functions over screen coordinates, unit-tested without WebGL.
 */
import { bodyKey } from "./highlight";
import type { PickKind, Ref, ViewBody } from "./types";
import type { BodyVertex } from "./vertices";

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const inside = (r: Rect, x: number, y: number) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;

/** Whether the screen segment a-b touches the rectangle. */
export function segmentTouchesRect(r: Rect, ax: number, ay: number, bx: number, by: number): boolean {
  if (inside(r, ax, ay) || inside(r, bx, by)) return true;
  // Liang-Barsky clipping: the segment touches the box if some t in [0, 1] is inside.
  let t0 = 0, t1 = 1;
  const dx = bx - ax, dy = by - ay;
  for (const [p, q] of [[-dx, ax - r.left], [dx, r.right - ax], [-dy, ay - r.top], [dy, r.bottom - ay]] as const) {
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

/** Whether the screen triangle (a, b, c) touches the rectangle. */
export function triangleTouchesRect(r: Rect, ax: number, ay: number, bx: number, by: number, cx: number, cy: number): boolean {
  if (segmentTouchesRect(r, ax, ay, bx, by) || segmentTouchesRect(r, bx, by, cx, cy) || segmentTouchesRect(r, cx, cy, ax, ay)) return true;
  // The rectangle may lie wholly inside the triangle: test one of its corners.
  const s = (px: number, py: number, qx: number, qy: number, x: number, y: number) => (qx - px) * (y - py) - (qy - py) * (x - px);
  const x = r.left, y = r.top;
  const d1 = s(ax, ay, bx, by, x, y), d2 = s(bx, by, cx, cy, x, y), d3 = s(cx, cy, ax, ay, x, y);
  return (d1 >= 0 && d2 >= 0 && d3 >= 0) || (d1 <= 0 && d2 <= 0 && d3 <= 0);
}

/** What box selection reads of a body. */
export interface BoxBody {
  body: ViewBody;
  /** Screen position of each vertex of `body.positions` (x, y pairs), NaN behind the camera. */
  screen: Float32Array;
  /** Whether triangle t faces the camera. */
  facing(t: number): boolean;
  /** Screen position of a body-space point (edges, vertices). */
  project(x: number, y: number, z: number): [number, number];
  /** The body's B-rep vertices (body space); asked for only when a box selects vertices. */
  vertices?(): readonly BodyVertex[];
}

export type BoxKind = "body" | "face" | "edge" | "vertex";

/** The largest kind a box may select under `filter` (bodies, then faces, then edges, then vertices), or null. */
export function boxKind(filter: ReadonlySet<PickKind> | "none"): BoxKind | null {
  if (filter === "none") return null;
  if (filter.has("body")) return "body";
  if (filter.has("face")) return "face";
  if (filter.has("edge")) return "edge";
  if (filter.has("vertex")) return "vertex";
  return null;
}

/** The refs the rectangle selects among `bodies`. */
export function boxSelect(bodies: readonly BoxBody[], rect: Rect, mode: "window" | "crossing", kind: BoxKind): Ref[] {
  const out: Ref[] = [];
  const window = mode === "window";
  const vtx = (b: BoxBody, i: number): [number, number] => [b.screen[i * 2], b.screen[i * 2 + 1]];
  /** Triangles first..first+count-1 of b (by index triple): all inside (window) or any touching (crossing). */
  const tris = (b: BoxBody, first: number, count: number, onlyFacing: boolean): boolean => {
    const idx = b.body.indices;
    let any = false;
    for (let t = first; t < first + count; t++) {
      const [ax, ay] = vtx(b, idx[t * 3]), [bx, by] = vtx(b, idx[t * 3 + 1]), [cx, cy] = vtx(b, idx[t * 3 + 2]);
      if (Number.isNaN(ax + ay + bx + by + cx + cy)) {
        if (window) return false;
        continue;
      }
      if (window) {
        if (!inside(rect, ax, ay) || !inside(rect, bx, by) || !inside(rect, cx, cy)) return false;
        any = true;
      } else if ((!onlyFacing || b.facing(t)) && triangleTouchesRect(rect, ax, ay, bx, by, cx, cy)) return true;
    }
    return window && any;
  };
  for (const b of bodies) {
    if (kind === "vertex") {
      // A point is inside or not: window and crossing agree.
      for (const v of b.vertices?.() ?? []) {
        const [x, y] = b.project(v.point[0], v.point[1], v.point[2]);
        if (!Number.isNaN(x + y) && inside(rect, x, y)) out.push(v.ref);
      }
      continue;
    }
    if (kind === "body") {
      // Parts drawn for one owner (a sub-assembly's) select it once.
      if (tris(b, 0, b.body.indices.length / 3, false) && !out.includes(`body:${bodyKey(b.body)}`)) out.push(`body:${bodyKey(b.body)}`);
      continue;
    }
    if (kind === "face") {
      for (const f of b.body.faces ?? []) {
        const first = f.start / 3, count = f.count / 3;
        // Faces turned away from the camera are behind the part: a box never selects them.
        let facing = false;
        for (let t = first; t < first + count && !facing; t++) facing = b.facing(t);
        if (facing && tris(b, first, count, true)) out.push(f.ref);
      }
      continue;
    }
    for (const e of b.body.edges ?? []) {
      const p = e.points;
      let all = true, any = false;
      let prev: [number, number] | null = null;
      for (let i = 0; i + 2 < p.length; i += 3) {
        const q = b.project(p[i], p[i + 1], p[i + 2]);
        if (Number.isNaN(q[0] + q[1])) {
          all = false;
          prev = null;
          continue;
        }
        if (!inside(rect, q[0], q[1])) all = false;
        if (prev && segmentTouchesRect(rect, prev[0], prev[1], q[0], q[1])) any = true;
        else if (inside(rect, q[0], q[1])) any = true;
        prev = q;
      }
      if (window ? all && p.length >= 6 : any) out.push(e.ref);
    }
  }
  return out;
}
