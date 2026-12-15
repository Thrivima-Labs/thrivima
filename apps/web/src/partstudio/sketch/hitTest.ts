/**
 * Picking in the sketch being edited, on the scene this session built
 * (scene.ts): the nearest point, else the nearest curve, else the smallest
 * region under the pointer. Box selection works in screen space so it is
 * right in any view of the plane.
 */
import { isRef, REF_ORIGIN, REF_X, REF_Y } from "./refs";
import { ORIGIN_ID, type BuiltScene, type Poly, type Pt } from "./scene";
import { displayPickPx, displayPointPickPx, SKETCH_CURVE_PICK_PX, SKETCH_POINT_PICK_PX } from "../../viewport/picking";

export type SketchHit = { kind: "point"; id: string } | { kind: "entity"; id: string } | { kind: "region"; id: string } | null;

export interface HitOptions {
  /** Plane units per CSS pixel, for the pick tolerance. */
  worldPerPixel: number;
  /** Curve tolerance in CSS px (SKETCH_CURVE_PICK_PX, 12, by default). */
  px?: number;
  /** Point radius in CSS px (SKETCH_POINT_PICK_PX, 10, by default). */
  pointPx?: number;
  regions?: boolean;
  exclude?: ReadonlySet<string>;
  /** Only these points can be hit (the sketch's own, not the snap marker). */
  points?: readonly { id: string; at: Pt }[];
  /** The origin and the axes can be hit, after the sketch's own geometry (true by default). */
  refs?: boolean;
  /** Construction curves: one lying on a drawn curve gives way to it (a typed polar point's helper line). */
  construction?: ReadonlySet<string>;
}

export function hitTest(scene: BuiltScene, pt: Pt, o: HitOptions): SketchHit {
  const first = hitCandidates(scene, pt, o)[0];
  if (first) return first;
  if (!o.regions) return null;
  let best: SketchHit = null;
  let area = Infinity;
  for (const r of scene.regions) {
    if (!inPoly(pt, r.outer) || r.holes.some((h) => inPoly(pt, h))) continue;
    if (r.area < area) {
      area = r.area;
      best = { kind: "region", id: r.id };
    }
  }
  return best;
}

/**
 * Everything pickable at `pt`, best first (R5F-10): points before lines before
 * curves, each tier nearest first, and the origin before any point that sits on
 * it (a projected corner of the part, a corner made coincident with it). Within
 * the point radius a corner always beats the edges that end there. More than one
 * entry means the pick is ambiguous: the sketcher offers the others (Tab, Alt-click).
 */
export function hitCandidates(scene: BuiltScene, pt: Pt, o: HitOptions): NonNullable<SketchHit>[] {
  const near = o.worldPerPixel * (o.px ?? displayPickPx(SKETCH_CURVE_PICK_PX));
  const tol = o.worldPerPixel * (o.pointPx ?? displayPointPickPx(SKETCH_POINT_PICK_PX));
  const refs = o.refs !== false;
  const points: { hit: NonNullable<SketchHit>; d: number }[] = [];
  for (const p of o.points ?? scene.scene.points) {
    if (o.exclude?.has(p.id) || p.id === "snap" || p.id === ORIGIN_ID || isRef(p.id)) continue;
    const d = Math.hypot(p.at[0] - pt[0], p.at[1] - pt[1]);
    if (d < tol) points.push({ hit: { kind: "point", id: p.id }, d });
  }
  if (refs && !o.exclude?.has(REF_ORIGIN)) {
    const d = Math.hypot(pt[0], pt[1]);
    // A point on the origin (within a pixel and a half) gives way to it: the origin is what is meant there.
    if (d < tol) points.push({ hit: { kind: "point", id: REF_ORIGIN }, d: Math.max(0, d - o.worldPerPixel * 1.5) - 1e-9 });
  }
  points.sort((a, b) => a.d - b.d);
  const lines: { hit: NonNullable<SketchHit>; d: number }[] = [];
  const curves: { hit: NonNullable<SketchHit>; d: number }[] = [];
  for (const [id, poly] of scene.polylines) {
    if (o.exclude?.has(id)) continue;
    const d = polyDistance(pt, poly);
    if (d < near) (poly.length === 2 ? lines : curves).push({ hit: { kind: "entity", id }, d });
  }
  const axes: { hit: NonNullable<SketchHit>; d: number }[] = [];
  if (refs) {
    // The axes come after all of the sketch's own geometry: a circle drawn across an axis is
    // picked where it crosses it (the axis stays one Tab or Alt-click away).
    const dx = Math.abs(pt[1]), dy = Math.abs(pt[0]);
    if (dx < near && !o.exclude?.has(REF_X)) axes.push({ hit: { kind: "entity", id: REF_X }, d: dx });
    if (dy < near && !o.exclude?.has(REF_Y)) axes.push({ hit: { kind: "entity", id: REF_Y }, d: dy });
  }
  // A typed polar point leaves a construction line along the drawn line to it: both are under the
  // pointer, a rounding error apart, and the helper must not win the click (book 2d-34, 2d-35).
  const tie = o.worldPerPixel * 0.5;
  const helper = (c: { hit: NonNullable<SketchHit> }) => (o.construction?.has(c.hit.id) ? 1 : 0);
  const nearest = (a: { hit: NonNullable<SketchHit>; d: number }, b: { hit: NonNullable<SketchHit>; d: number }) =>
    (Math.abs(a.d - b.d) <= tie ? helper(a) - helper(b) : 0) || a.d - b.d;
  lines.sort(nearest);
  curves.sort(nearest);
  axes.sort((a, b) => a.d - b.d);
  const order = [...points, ...lines, ...curves, ...axes];
  // The pointer right on a curve means that curve (2d-c-05). A small circle or a slot's round end
  // lies inside its centre's point radius, and a short arc between two fins inside the reach of
  // the fins' sides: both used to win, so those curves could not be clicked and Trim cut the fin
  // instead. The curve under the pointer goes ahead of points that are not on it and of lines
  // that are not under the pointer too; a corner on the curve (its own end) still comes first.
  const on = o.worldPerPixel * ON_CURVE_PX;
  const under = lines.find((c) => c.d <= on) ?? curves.find((c) => c.d <= on);
  if (!under) return order.map((c) => c.hit);
  const poly = scene.polylines.get(under.hit.id)!;
  const at = new Map((o.points ?? scene.scene.points).map((p) => [p.id, p.at] as const));
  const onIt = (c: { hit: NonNullable<SketchHit>; d: number }) => {
    if (c.d <= under.d) return true;
    const q = c.hit.id === REF_ORIGIN ? ([0, 0] as Pt) : at.get(c.hit.id);
    return !!q && polyDistance(q, poly) <= o.worldPerPixel * 1.5;
  };
  const ahead = points.filter(onIt);
  const rest = order.filter((c) => c !== under && !ahead.includes(c));
  return [...ahead, under, ...rest].map((c) => c.hit);
}

/** How close to a curve, in CSS px, the pointer is "on" it: that curve then wins over nearby points and lines. */
export const ON_CURVE_PX = 3;

/** The origin, else the nearer axis, within `tol` of `pt`: reference geometry (refs.ts). */
export function refHit(pt: Pt, tol: number): SketchHit {
  if (Math.hypot(pt[0], pt[1]) < tol) return { kind: "point", id: REF_ORIGIN };
  const dx = Math.abs(pt[1]), dy = Math.abs(pt[0]);
  const near = tol;
  if (dx < near && dx <= dy) return { kind: "entity", id: REF_X };
  if (dy < near) return { kind: "entity", id: REF_Y };
  return null;
}

export function polyDistance(p: Pt, poly: Poly): number {
  let d = Infinity;
  for (let i = 0; i + 1 < poly.length; i++) d = Math.min(d, segDist(p, poly[i], poly[i + 1]));
  return d;
}

export function segDist(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const L = dx * dx + dy * dy || 1e-12;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

export function inPoly(pt: Pt, poly: Poly): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a[1] > pt[1] !== b[1] > pt[1] && pt[0] < ((b[0] - a[0]) * (pt[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

export interface ScreenBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * Box selection (plan section 2.6): dragged left to right it is a window and
 * takes what lies wholly inside; right to left it is a crossing and also
 * takes what the box touches. `project` maps plane points to canvas pixels.
 */
export function boxSelect(
  scene: BuiltScene,
  box: ScreenBox,
  mode: "window" | "crossing",
  project: (p: Pt) => { x: number; y: number },
  /** Points that belong to no entity: selectable on their own. */
  loosePoints: ReadonlySet<string>,
  /** The entities each point is an end or centre of. */
  owners?: ReadonlyMap<string, readonly string[]>,
): string[] {
  const b = { x0: Math.min(box.x0, box.x1), y0: Math.min(box.y0, box.y1), x1: Math.max(box.x0, box.x1), y1: Math.max(box.y0, box.y1) };
  const inside = (q: { x: number; y: number }) => q.x >= b.x0 && q.x <= b.x1 && q.y >= b.y0 && q.y <= b.y1;
  const out: string[] = [];
  for (const [id, poly] of scene.polylines) {
    const s = poly.map(project);
    if (mode === "window" ? s.every(inside) : s.some(inside) || s.some((q, i) => i > 0 && segmentHitsBox(s[i - 1], q, b))) out.push(id);
  }
  for (const p of scene.scene.points) if (loosePoints.has(p.id) && inside(project(p.at))) out.push(p.id);
  // A window also takes the ends of curves it does not take whole: a corner boxed with a point
  // beside it gives two points for Coincident (F10). Curves taken whole keep their ends out.
  if (mode === "window" && owners) {
    const taken = new Set(out);
    for (const p of scene.scene.points) {
      if (taken.has(p.id) || loosePoints.has(p.id) || !inside(project(p.at))) continue;
      const of = owners.get(p.id);
      if (of && of.length && !of.some((e) => taken.has(e))) out.push(p.id);
    }
  }
  return out;
}

function segmentHitsBox(a: { x: number; y: number }, c: { x: number; y: number }, b: { x0: number; y0: number; x1: number; y1: number }): boolean {
  const edges: [number, number, number, number][] = [
    [b.x0, b.y0, b.x1, b.y0],
    [b.x1, b.y0, b.x1, b.y1],
    [b.x1, b.y1, b.x0, b.y1],
    [b.x0, b.y1, b.x0, b.y0],
  ];
  return edges.some(([x0, y0, x1, y1]) => segmentsCross(a.x, a.y, c.x, c.y, x0, y0, x1, y1));
}

function segmentsCross(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): boolean {
  const d = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
  if (Math.abs(d) < 1e-12) return false;
  const t = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / d;
  const u = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / d;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1;
}
