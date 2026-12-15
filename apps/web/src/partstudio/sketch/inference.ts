/**
 * Snapping and inference for the active sketch tool. Pure: the Sketcher
 * feeds the pointer and the sketch, and draws whatever this returns.
 *
 * Point-like snaps (endpoints, origin, midpoints) win when they are within
 * the pick radius. Otherwise each axis snaps on its own, so a horizontal
 * from the last click can meet a vertical through another point — the same
 * two-constraint inference CAD tools show as dashed guides.
 *
 * Holding Shift turns every snap off (plan §2.6).
 */
import { anyCurveOf, crossings, distanceTo, extent, paramOf, pointAt, type Pt } from "./curves";
import { isRef, REF_X, REF_Y, withoutRefs } from "./refs";
import { pointMap, type Sketch } from "./sketchModel";
import { entityPolyline } from "./scene";
import { crossingSnaps } from "./snaps";

export type SnapKind =
  | "end"
  | "mid"
  | "center"
  | "origin"
  | "quad"
  | "axis"
  | "horizontal"
  | "vertical"
  | "align"
  | "intersection"
  | "tangent"
  | "perpendicular"
  | "parallel"
  | "equal"
  /** A curve under the pointer: the new point goes on it (point on object). */
  | "on";

export const SNAP_LABELS: Record<SnapKind, string> = {
  end: "Endpoint",
  mid: "Midpoint",
  center: "Centre",
  origin: "Origin",
  quad: "Quadrant",
  axis: "Axis",
  horizontal: "Horizontal",
  vertical: "Vertical",
  align: "Aligned",
  intersection: "Intersection",
  tangent: "Tangent",
  perpendicular: "Perpendicular",
  parallel: "Parallel",
  equal: "Equal",
  on: "On curve",
};

export interface Snap {
  kind: SnapKind;
  at: [number, number];
  /** Existing sketch point to reuse, when the snap landed on one. */
  id?: string;
  /** Line the midpoint belongs to, so the click can add a midpoint constraint. */
  midOf?: string;
  /** Circle or arc a quadrant belongs to. */
  on?: string;
  /** The second curve of an intersection (an axis is REF_X or REF_Y): the new point lies on both. */
  on2?: string;
  /** How the line being drawn relates to a curve (lineInference.ts): the click adds that constraint. */
  relation?: { kind: "perpendicular" | "tangent" | "parallel"; to: string };
  /** A line or circle the new one is as long or as large as: the click adds an equal constraint. */
  equal?: string;
}

export interface Inference {
  at: [number, number];
  snap: Snap | null;
  /** Dashed alignment lines in plane coordinates. */
  guides: [number, number][][];
}

const GUIDE = 5e3;

type AxisHit = { value: number; dist: number; kind: SnapKind; guideAt: number };

export function infer(
  sketch: Sketch,
  pt: [number, number],
  opts: {
    from?: [number, number] | null;
    snapRadius: number;
    shift?: boolean;
    /** Projected model vertices and edge polylines, in plane millimetres. */
    references?: { edges?: { pts: [number, number][] }[]; vertices?: { at: [number, number] }[] };
  },
): Inference {
  // The origin and axes snap as themselves, never as the points that carry them.
  sketch = withoutRefs(sketch);
  if (opts.shift || !(opts.snapRadius > 0)) return { at: pt, snap: null, guides: [] };
  const r = opts.snapRadius;
  const targets = pointTargets(sketch, opts.references);
  const nearest = closest(pt, targets, r);
  if (nearest) {
    return {
      at: nearest.at,
      snap: nearest,
      guides: guidesFor(nearest.at, opts.from ?? null, nearest.kind),
    };
  }

  const xs: AxisHit[] = [{ value: 0, dist: Math.abs(pt[0]), kind: "axis", guideAt: 0 }];
  const ys: AxisHit[] = [{ value: 0, dist: Math.abs(pt[1]), kind: "axis", guideAt: 0 }];
  if (opts.from) {
    // Prefer the last-click H/V over an axis on a tie, so a line drawn along Y=0
    // reads as Horizontal rather than Axis.
    xs.push({ value: opts.from[0], dist: Math.abs(pt[0] - opts.from[0]) - 1e-6, kind: "vertical", guideAt: opts.from[0] });
    ys.push({ value: opts.from[1], dist: Math.abs(pt[1] - opts.from[1]) - 1e-6, kind: "horizontal", guideAt: opts.from[1] });
  }
  for (const t of targets) {
    xs.push({ value: t.at[0], dist: Math.abs(pt[0] - t.at[0]), kind: t.kind === "end" || t.kind === "origin" ? t.kind : "align", guideAt: t.at[0] });
    ys.push({ value: t.at[1], dist: Math.abs(pt[1] - t.at[1]), kind: t.kind === "end" || t.kind === "origin" ? t.kind : "align", guideAt: t.at[1] });
  }

  const bestX = bestAxis(xs, r);
  const bestY = bestAxis(ys, r);
  const at: [number, number] = [bestX?.value ?? pt[0], bestY?.value ?? pt[1]];
  // Independent axis snaps that land on a known point become that point.
  const landed = closest(at, targets, r * 0.6);
  if (landed) {
    return { at: landed.at, snap: landed, guides: guidesFor(landed.at, opts.from ?? null, landed.kind) };
  }
  if (!bestX && !bestY) return { at: pt, snap: null, guides: [] };

  const kind = combinedKind(bestX, bestY);
  // On an axis, the new point stays on it (the axes are reference geometry, refs.ts).
  const snap: Snap = kind === "axis" ? { kind, at, on: bestX?.kind === "axis" ? REF_Y : REF_X } : { kind, at };
  const guides: [number, number][][] = [];
  if (bestX) guides.push(verticalGuide(bestX.guideAt));
  if (bestY) guides.push(horizontalGuide(bestY.guideAt));
  return { at, snap, guides };
}

/**
 * The sketch curve under the pointer, within `radius`: a snap onto its
 * nearest point, so the click puts the new point on it (point on object).
 * The origin's axes are left to `infer`'s own axis snap.
 */
export function curveSnap(sketch: Sketch, pt: [number, number], radius: number, skip: (id: string) => boolean = () => false): Snap | null {
  if (!(radius > 0)) return null;
  const P = pointMap(sketch);
  let best: { d: number; snap: Snap } | null = null;
  for (const e of sketch.entities) {
    if (isRef(e.id) || skip(e.id)) continue;
    const c = anyCurveOf(e, P);
    if (!c) continue;
    const d = distanceTo(c, pt);
    if (d >= radius || (best && d >= best.d)) continue;
    const t = c.kind === "circle" ? paramOf(c, pt) : Math.max(0, Math.min(extent(c), paramOf(c, pt)));
    const at = pointAt(c, t);
    best = { d, snap: { kind: "on", at: [at[0], at[1]], on: e.id } };
  }
  return best?.snap ?? null;
}

/** Snaps that only line the pointer up (guides), which a curve under the pointer overrides. */
const GUIDE_KINDS = new Set<SnapKind>(["horizontal", "vertical", "align"]);

/**
 * The pointer over a curve goes on the curve unless something more specific
 * holds it: a point snap, or a relation that already ends on a curve. Guides,
 * free directions and sizes (parallel, equal, a relation leaving the start)
 * give way; an axis gives way to a curve nearer the pointer.
 *
 * With the sketch and the snap radius, a guide or direction that crosses the
 * curve near the pointer keeps both: a line held level from a point on a
 * circle ends where the level meets the circle, level and on it, instead of
 * at the circle's nearest point (which drops the level).
 */
export function preferCurve(
  inf: Inference | null,
  curve: Snap | null,
  pt: [number, number],
  o: { sketch?: Sketch; radius?: number; from?: Pt | null } = {},
): Inference | null {
  if (!curve) return inf;
  const s = inf?.snap;
  if (s) {
    const yields =
      GUIDE_KINDS.has(s.kind) ||
      s.kind === "parallel" ||
      s.kind === "equal" ||
      (s.relation && !s.on) ||
      (s.kind === "axis" && Math.hypot(curve.at[0] - pt[0], curve.at[1] - pt[1]) <= Math.hypot(s.at[0] - pt[0], s.at[1] - pt[1]));
    if (!yields) return inf;
    const met = inf && o.sketch && o.radius ? guideMeetsCurve(o.sketch, inf, curve, pt, o.radius, o.from ?? null) : null;
    if (met) return met;
  }
  return { at: curve.at, snap: curve, guides: [] };
}

/** Where one of `inf`'s guides crosses the curve `curve` is on, within reach of the pointer: the snap keeps its direction and goes on the curve. */
function guideMeetsCurve(sketch: Sketch, inf: Inference, curve: Snap, pt: Pt, radius: number, from: Pt | null): Inference | null {
  const s = inf.snap;
  if (!s || !curve.on || s.on || s.kind === "axis") return null;
  const e = sketch.entities.find((x) => x.id === curve.on);
  const c = e && anyCurveOf(e, pointMap(sketch));
  if (!c) return null;
  // A little more than the snap radius: the guide already holds one coordinate, the curve the other.
  const reach = radius * 1.5;
  let best: { d: number; at: Pt; guide: Pt[] } | null = null;
  for (const g of inf.guides) {
    if (g.length !== 2) continue;
    const [a, b] = g;
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-12) continue;
    const line = { kind: "line" as const, id: "", a, b };
    for (const x of crossings(c, line, { infiniteB: true })) {
      const d = Math.hypot(x.at[0] - pt[0], x.at[1] - pt[1]);
      if (d < reach && (!best || d < best.d)) best = { d, at: x.at, guide: g };
    }
  }
  if (!best) return null;
  const b = best as { at: Pt; guide: Pt[] };
  // An equal length can't also end on the curve: the curve wins, the length is dropped.
  let kind: SnapKind = s.kind === "equal" ? "on" : s.kind;
  // Of two guides, the one that met the curve names the snap: level or upright from the line's start.
  if (GUIDE_KINDS.has(kind) && from) {
    const [a, c2] = b.guide;
    if (Math.abs(a[1] - c2[1]) < 1e-9 && Math.abs(a[1] - from[1]) < 1e-9) kind = "horizontal";
    else if (Math.abs(a[0] - c2[0]) < 1e-9 && Math.abs(a[0] - from[0]) < 1e-9) kind = "vertical";
    else kind = "align";
  }
  return { at: b.at, snap: { ...s, kind, at: [b.at[0], b.at[1]], on: curve.on, equal: undefined }, guides: [b.guide] };
}

/** The snap's name for the readout: a direction that also lands on a curve says both. */
export function snapLabel(s: Snap | null | undefined): string | null {
  if (!s) return null;
  const base = SNAP_LABELS[s.kind] ?? null;
  if (base && s.on && (GUIDE_KINDS.has(s.kind) || ((s.kind === "parallel" || s.kind === "perpendicular" || s.kind === "tangent") && s.relation))) {
    return `${base} · ${SNAP_LABELS.on}`;
  }
  return base;
}

/** Screen-constant snap radius in plane units: 8 CSS px, matching the plan's snap ring. */
export const snapRadiusPx = 8;

export function clickFromInference(inf: Inference): {
  id: string | null;
  x: number;
  y: number;
  on?: string;
  snap?: Snap;
} {
  return {
    id: inf.snap?.id ?? null,
    x: inf.at[0],
    y: inf.at[1],
    on: inf.snap?.on,
    snap: inf.snap ?? undefined,
  };
}

function pointTargets(
  sketch: Sketch,
  references?: { edges?: { pts: [number, number][] }[]; vertices?: { at: [number, number] }[] },
): Snap[] {
  const out: Snap[] = [{ kind: "origin", at: [0, 0] }];
  const P = pointMap(sketch);
  // A circle's, arc's or ellipse's centre snaps as a Centre (below), not as an endpoint at the same spot.
  const centres = new Set(sketch.entities.flatMap((e) => ("center" in e && typeof e.center === "string" ? [e.center] : [])));
  for (const p of sketch.points) if (!centres.has(p.id)) out.push({ kind: "end", at: [p.x, p.y], id: p.id });
  for (const v of references?.vertices ?? []) out.push({ kind: "end", at: v.at });
  for (const e of references?.edges ?? []) {
    if (e.pts.length < 2) continue;
    out.push({ kind: "end", at: e.pts[0] });
    out.push({ kind: "end", at: e.pts[e.pts.length - 1] });
    const a = e.pts[0], b = e.pts[e.pts.length - 1];
    out.push({ kind: "mid", at: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] });
  }
  for (const e of sketch.entities) {
    if (e.type === "line") {
      const a = P.get(e.p1), b = P.get(e.p2);
      if (!a || !b) continue;
      out.push({ kind: "mid", at: [(a.x + b.x) / 2, (a.y + b.y) / 2], midOf: e.id });
    } else if (e.type === "spline") {
      // Its own points are snaps already.
      continue;
    } else if (e.type === "ellipse" || e.type === "elliptical_arc") {
      const c = P.get(e.center), m = P.get(e.major);
      if (!c || !m) continue;
      out.push({ kind: "center", at: [c.x, c.y], id: e.center, on: e.id });
      if (e.type === "ellipse") {
        // The ends of both axes.
        const a: [number, number] = [m.x - c.x, m.y - c.y];
        const b: [number, number] = [-a[1] * e.ratio, a[0] * e.ratio];
        for (const [dx, dy] of [a, b, [-a[0], -a[1]], [-b[0], -b[1]]]) out.push({ kind: "quad", at: [c.x + dx, c.y + dy], on: e.id });
      }
    } else {
      const c = P.get(e.center);
      if (!c) continue;
      out.push({ kind: "center", at: [c.x, c.y], id: e.center, on: e.id });
      const r = e.type === "circle" ? e.r : radiusOf(P.get(e.start), c);
      if (r > 0) {
        out.push({ kind: "quad", at: [c.x + r, c.y], on: e.id });
        out.push({ kind: "quad", at: [c.x - r, c.y], on: e.id });
        out.push({ kind: "quad", at: [c.x, c.y + r], on: e.id });
        out.push({ kind: "quad", at: [c.x, c.y - r], on: e.id });
      }
    }
  }
  for (const x of crossingSnaps(sketch)) out.push({ kind: "intersection", at: x.at, on: x.on, on2: x.on2 });
  return out;
}

function radiusOf(p: { x: number; y: number } | undefined, c: { x: number; y: number }) {
  return p ? Math.hypot(p.x - c.x, p.y - c.y) : 0;
}

function closest(pt: [number, number], targets: Snap[], r: number): Snap | null {
  let best: Snap | null = null;
  let bestD = r;
  for (const t of targets) {
    const d = Math.hypot(t.at[0] - pt[0], t.at[1] - pt[1]);
    if (d < bestD - 1e-9 || (best && Math.abs(d - bestD) < 1e-9 && t.id && !best.id)) {
      bestD = d;
      best = t;
    }
  }
  return best;
}

function combinedKind(x: AxisHit | null, y: AxisHit | null): SnapKind {
  if (x?.kind === "vertical" && !y) return "vertical";
  if (y?.kind === "horizontal" && !x) return "horizontal";
  if (x?.kind === "vertical" && y?.kind === "horizontal") return x.dist <= y.dist ? "vertical" : "horizontal";
  if ((x?.kind === "axis" || y?.kind === "axis") && !x !== !y) return "axis";
  if (x && y && x.kind === "axis" && y.kind === "axis") return "origin";
  return "align";
}

function bestAxis(hits: AxisHit[], r: number): AxisHit | null {
  let best: AxisHit | null = null;
  for (const h of hits) {
    if (h.dist >= r) continue;
    if (!best || h.dist < best.dist) best = h;
  }
  return best;
}

function horizontalGuide(y: number): [number, number][] {
  return [[-GUIDE, y], [GUIDE, y]];
}

function verticalGuide(x: number): [number, number][] {
  return [[x, -GUIDE], [x, GUIDE]];
}

function guidesFor(at: [number, number], from: [number, number] | null, kind: SnapKind): [number, number][][] {
  const guides: [number, number][][] = [];
  if (kind === "origin" || kind === "axis") {
    if (Math.abs(at[0]) < 1e-9) guides.push(verticalGuide(0));
    if (Math.abs(at[1]) < 1e-9) guides.push(horizontalGuide(0));
  }
  if (from) {
    if (Math.abs(at[1] - from[1]) < 1e-9) guides.push(horizontalGuide(from[1]));
    if (Math.abs(at[0] - from[0]) < 1e-9) guides.push(verticalGuide(from[0]));
  }
  if (!guides.length) {
    guides.push(verticalGuide(at[0]));
    guides.push(horizontalGuide(at[1]));
  }
  return guides;
}

/** Entities and points whose geometry sits in the axis-aligned box `a`–`b`. */
export function boxHits(
  sketch: Sketch,
  a: [number, number],
  b: [number, number],
  mode: "window" | "crossing",
): string[] {
  const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]);
  const y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
  const inside = (x: number, y: number) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
  const P = pointMap(sketch);
  const ids: string[] = [];
  for (const p of sketch.points) if (inside(p.x, p.y)) ids.push(p.id);
  for (const e of sketch.entities) {
    if (e.type === "line") {
      const p = P.get(e.p1), q = P.get(e.p2);
      if (!p || !q) continue;
      const both = inside(p.x, p.y) && inside(q.x, q.y);
      const hit = both || (mode === "crossing" && (inside(p.x, p.y) || inside(q.x, q.y) || segHitsBox([p.x, p.y], [q.x, q.y], x0, y0, x1, y1)));
      if (hit) ids.push(e.id);
    } else if (e.type === "ellipse" || e.type === "elliptical_arc" || e.type === "spline") {
      const poly = entityPolyline(e, P);
      if (poly.length < 2) continue;
      const all = poly.every(([x, y]) => inside(x, y));
      const hit = all || (mode === "crossing" && poly.some((p, i) => i > 0 && segHitsBox(poly[i - 1], p, x0, y0, x1, y1)));
      if (hit) ids.push(e.id);
    } else {
      const c = P.get(e.center);
      if (!c) continue;
      const rad = e.type === "circle" ? e.r : radiusOf(P.get(e.start), c);
      const fully = c.x - rad >= x0 && c.x + rad <= x1 && c.y - rad >= y0 && c.y + rad <= y1;
      const overlaps = c.x + rad >= x0 && c.x - rad <= x1 && c.y + rad >= y0 && c.y - rad <= y1;
      if (mode === "window" ? fully : overlaps) ids.push(e.id);
    }
  }
  return ids;
}

function segHitsBox(p: [number, number], q: [number, number], x0: number, y0: number, x1: number, y1: number) {
  // Cohen–Sutherland outcodes, then a clip test.
  const code = (x: number, y: number) => (x < x0 ? 1 : 0) | (x > x1 ? 2 : 0) | (y < y0 ? 4 : 0) | (y > y1 ? 8 : 0);
  let c0 = code(p[0], p[1]), c1 = code(q[0], q[1]);
  let x2 = p[0], y2 = p[1], x3 = q[0], y3 = q[1];
  for (let i = 0; i < 4; i++) {
    if (!(c0 | c1)) return true;
    if (c0 & c1) return false;
    const c = c0 || c1;
    let x = 0, y = 0;
    if (c & 8) {
      x = x2 + ((x3 - x2) * (y1 - y2)) / (y3 - y2 || 1e-12);
      y = y1;
    } else if (c & 4) {
      x = x2 + ((x3 - x2) * (y0 - y2)) / (y3 - y2 || 1e-12);
      y = y0;
    } else if (c & 2) {
      y = y2 + ((y3 - y2) * (x1 - x2)) / (x3 - x2 || 1e-12);
      x = x1;
    } else {
      y = y2 + ((y3 - y2) * (x0 - x2)) / (x3 - x2 || 1e-12);
      x = x0;
    }
    if (c === c0) {
      x2 = x;
      y2 = y;
      c0 = code(x2, y2);
    } else {
      x3 = x;
      y3 = y;
      c1 = code(x3, y3);
    }
  }
  return !(c0 | c1);
}
