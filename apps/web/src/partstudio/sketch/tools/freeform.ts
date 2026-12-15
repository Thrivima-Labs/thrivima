/**
 * Ellipses, elliptical arcs and splines as pure edits of a Sketch (the
 * counterpart of shapes.ts for gc-sketch's freeform curves).
 *
 * | Shape | Made of | Degrees of freedom left |
 * |---|---|---|
 * | Ellipse | centre, major-axis end, minor-axis point (kept at the end of the minor axis by the solver) | centre, size, ratio, turn |
 * | Elliptical arc | the same ellipse without its minor point, and two ends held on it | as an ellipse, plus where each end sits |
 * | Spline | its points: on the curve (through points) or its control polygon | every point |
 *
 * An axis drawn within a few degrees of level or upright is made so with a
 * hidden helper line (meta.ts), as a line drawn that way gets H or V. Typed
 * values become driving dimensions.
 */
import type { Click } from "../draw";
import type { SEntity, Sketch } from "../sketchModel";
import { ellipseParam, ellipsePoint, ellipseSpan, splineCurve, splinePolyline, type V2 } from "../spline";
import { add, at, cross, degOf, dist, len, mul, perp, SketchEdit, sub, unit, type P } from "./build";
import type { Shape } from "./shapes";

const TINY = 1e-6;
const INFER_DEG = 3;

/** The click as a point; a raw position as itself. */
const pos = (p: Click | P): P => (Array.isArray(p) ? p : at(p));

/** An existing point a click snapped to, or a new one at `p`. */
function pointFor(ed: SketchEdit, c: Click | P, p: P): string {
  if (!Array.isArray(c) && c.id && Math.hypot(c.x - p[0], c.y - p[1]) < 1e-9) return ed.click(c);
  return ed.point(p);
}

/** Keeps the axis from `c` to `m` level or upright when it was drawn within INFER_DEG of that. */
function inferAxis(ed: SketchEdit, c: string, m: string, dir: P, owner: string) {
  const ang = Math.abs(degOf(dir));
  const level = Math.min(ang, 180 - ang) < INFER_DEG, upright = Math.abs(ang - 90) < INFER_DEG;
  if (!level && !upright) return;
  const h = ed.hiddenLine(c, m, [owner]);
  ed.add({ type: level ? "horizontal" : "vertical", line: h });
}

export interface EllipseGeometry {
  c: P;
  /** Centre to the end of the major axis. */
  a: P;
  /** Minor ÷ major radius. */
  k: number;
}

/**
 * The ellipse about `c` whose major axis ends at `m` (or runs towards it,
 * `major` long) and whose minor radius is `q`'s distance from that axis (or
 * `minor`).
 */
export function ellipseGeometry(c: P, m: P, q: P | null, o: { major?: number; minor?: number } = {}): EllipseGeometry | null {
  const d = sub(m, c);
  if (len(d) < TINY && o.major == null) return null;
  const u = len(d) < TINY ? ([1, 0] as P) : unit(d);
  const R = o.major ?? len(d);
  if (!(R > TINY)) return null;
  const r = o.minor ?? (q ? Math.abs(cross(u, sub(q, c))) : R / 2);
  if (!(r > TINY)) return null;
  return { c, a: mul(u, R), k: r / R };
}

/**
 * An ellipse from its centre, the end of its major axis and a point that
 * sets its width. `major` and `minor` (typed) lock the radii as dimensions.
 */
export function ellipse(s: Sketch, center: Click, major: Click | P, minorAt: Click | P, o: { major?: number; minor?: number } = {}): Shape {
  const g = ellipseGeometry(at(center), pos(major), pos(minorAt), o);
  if (!g) return { error: len(sub(pos(major), at(center))) < TINY ? "Drag out from the centre to set the major axis." : "Move off the major axis to give the ellipse a width." };
  const ed = new SketchEdit(s);
  const cid = ed.click(center);
  const mEnd = add(g.c, g.a);
  const mid = o.major == null ? pointFor(ed, major, mEnd) : ed.point(mEnd);
  const nid = ed.point(add(g.c, mul(perp(g.a), g.k)));
  const id = ed.entity({ type: "ellipse", id: "", center: cid, major: mid, ratio: g.k, minor: nid });
  inferAxis(ed, cid, mid, g.a, id);
  if (o.major != null) ed.add({ type: "major_radius", ellipse: id, r: o.major });
  if (o.minor != null) ed.add({ type: "minor_radius", ellipse: id, r: o.minor });
  return { sketch: ed.done(), construction: [], made: [...ed.made, ...ed.madeHelpers] };
}

/** Where an elliptical arc starts and ends on its ellipse: the eccentric angles of the clicks, counter-clockwise. */
export function ellipseArcSpan(g: EllipseGeometry, start: P, end: P, sweepDeg?: number): [number, number] | null {
  const t0 = ellipseParam(g.c, g.a, g.k, start);
  if (sweepDeg != null) return Math.abs(sweepDeg) > 1e-6 ? [t0, t0 + (Math.abs(sweepDeg) * Math.PI) / 180] : null;
  const span = ellipseSpan(g.c, g.a, g.k, ellipsePoint(g.c, g.a, g.k, t0), end);
  return span[1] - span[0] > 1e-6 && span[1] - span[0] < Math.PI * 2 - 1e-6 ? span : null;
}

/**
 * An elliptical arc: centre, end of the major axis, then the start (its
 * distance from the axis sets the width) and the end, counter-clockwise as
 * Arc draws. `sweep` (typed, degrees of the ellipse's angle) places the end.
 */
export function ellipticalArc(s: Sketch, center: Click, major: Click | P, start: Click | P, end: Click | P, o: { major?: number; minor?: number; sweep?: number } = {}): Shape {
  const g = ellipseGeometry(at(center), pos(major), pos(start), o);
  if (!g) return { error: "Move off the major axis to give the ellipse a width." };
  const span = ellipseArcSpan(g, pos(start), pos(end), o.sweep);
  if (!span) return { error: "Move round the ellipse to give the arc a length." };
  const ed = new SketchEdit(s);
  const cid = ed.click(center);
  const mEnd = add(g.c, g.a);
  const mid = o.major == null ? pointFor(ed, major, mEnd) : ed.point(mEnd);
  const p0 = ellipsePoint(g.c, g.a, g.k, span[0]), p1 = ellipsePoint(g.c, g.a, g.k, span[1]);
  const sid = pointFor(ed, start, p0);
  const eid = o.sweep == null ? pointFor(ed, end, p1) : ed.point(p1);
  const id = ed.entity({ type: "elliptical_arc", id: "", center: cid, major: mid, ratio: g.k, start: sid, end: eid });
  inferAxis(ed, cid, mid, g.a, id);
  if (o.major != null) ed.add({ type: "major_radius", ellipse: id, r: o.major });
  if (o.minor != null) ed.add({ type: "minor_radius", ellipse: id, r: o.minor });
  return { sketch: ed.done(), construction: [], made: [...ed.made, ...ed.madeHelpers] };
}

export type SplineMode = "through" | "control";

/**
 * A spline through the clicked points (or with them as its control
 * polygon). `closed`: it ends where it started, on the first point.
 */
export function spline(s: Sketch, clicks: readonly (Click | P)[], o: { mode: SplineMode; closed?: boolean }): Shape {
  const pts = clicks.map(pos);
  const distinct = pts.filter((p, i) => i === 0 || dist(p, pts[i - 1]) > TINY);
  if (distinct.length < 2 || (o.closed && distinct.length < 3)) return { error: o.closed ? "A closed spline needs three points or more." : "Click at least two points." };
  const ed = new SketchEdit(s);
  const ids: string[] = [];
  clicks.forEach((c, i) => {
    if (i > 0 && dist(pts[i], pts[i - 1]) <= TINY) return;
    ids.push(Array.isArray(c) ? ed.point(c) : ed.click(c));
  });
  if (o.closed) ids.push(ids[0]);
  ed.entity({ type: "spline", id: "", points: ids, degree: 3, interpolate: o.mode === "through" });
  return { sketch: ed.done(), construction: [], made: [...ed.made, ...ed.madeHelpers] };
}

/** The rubber band of a spline being drawn: the curve through (or on) the clicks and the pointer, and its control polygon. */
export function splinePreview(pts: readonly P[], mode: SplineMode): P[][] {
  if (pts.length < 2) return [];
  const bs = splineCurve(pts as V2[], 3, mode === "through");
  const out: P[][] = bs ? [splinePolyline(bs, 0, 1, 24)] : [];
  if (mode === "control") out.push([...pts]);
  return out;
}

/** The ellipse (or arc) a click tool would make, sampled: for previews that need no sketch. */
export function ellipsePreview(g: EllipseGeometry, span?: [number, number]): P[] {
  const [t0, t1] = span ?? [0, Math.PI * 2];
  const n = Math.max(8, Math.ceil(((t1 - t0) / (Math.PI * 2)) * 96));
  return Array.from({ length: n + 1 }, (_, i) => ellipsePoint(g.c, g.a, g.k, t0 + ((t1 - t0) * i) / n));
}

/** The control polygon of a control-point spline, to draw while it is being edited. */
export function controlPolygon(e: SEntity, P: Map<string, { x: number; y: number }>): P[] | null {
  if (e.type !== "spline" || e.interpolate) return null;
  const pts = e.points.map((id) => P.get(id));
  return pts.every((p) => p) ? pts.map((p) => [p!.x, p!.y] as P) : null;
}
