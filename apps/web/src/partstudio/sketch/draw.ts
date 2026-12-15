/**
 * The shapes the drawing tools make, as pure edits of a Sketch: one function
 * per tool, used by clicks, by values typed in the readout (UX-E) and by
 * agents calling the sketch commands with arguments (UX-D). Each returns the
 * whole edit, constraints included, so it is one undo step.
 */
import type { Snap } from "./inference";
import { isRef } from "./refs";
import { nextId, pointMap, type SConstraint, type SEntity, type Sketch } from "./sketchModel";

/**
 * A click a drawing tool has collected: an existing point, or a spot (maybe on
 * a curve) that becomes a point only when the tool commits. So Esc in the
 * middle of a tool leaves nothing behind, and one undo removes a whole shape.
 */
export interface Click {
  id: string | null;
  x: number;
  y: number;
  /** The curve the spot lies on: the new point is constrained to it. */
  on?: string;
  /** What inference snapped the click to: the origin fixes the new point there, a midpoint ties it to its line. */
  snap?: Pick<Snap, "kind" | "midOf" | "on" | "on2" | "relation" | "equal">;
  /** Typed as a coordinate: its spot is a value the user gave, so inference may not move it. */
  typed?: boolean;
}

export const spot = (x: number, y: number): Click => ({ id: null, x, y });

/** Lines within this many degrees of level or upright get a horizontal or vertical constraint. */
const INFER_DEG = 3;
/** A line ending on a typed coordinate is level or upright only when the typed values make it so. */
const EXACT_REL = 1e-9;

/** The point a click stands for, created (with its on-curve constraint) when it is new. */
export function materialize(s: Sketch, c: Click, extra: SConstraint[]): { s: Sketch; id: string } {
  if (c.id && s.points.some((p) => p.id === c.id)) return { s, id: c.id };
  const id = nextId(s, "p");
  const origin = c.snap?.kind === "origin";
  const s2 = { ...s, points: [...s.points, origin ? { id, x: 0, y: 0 } : { id, x: c.x, y: c.y }] };
  if (origin) {
    extra.push({ type: "fix", p: id, x: 0, y: 0 });
    return { s: s2, id };
  }
  const mid = c.snap?.kind === "mid" ? c.snap.midOf : undefined;
  if (mid && s.entities.some((x) => x.id === mid)) {
    extra.push({ type: "midpoint", p: id, line: mid });
    return { s: s2, id };
  }
  const onId = c.snap?.on ?? c.on;
  // An intersection lies on both curves; an axis is reference geometry the commit adds (refs.ts).
  for (const curve of new Set([onId, c.snap?.on2])) {
    if (!curve) continue;
    const e = s.entities.find((x) => x.id === curve);
    if (e?.type === "line" || (!e && isRef(curve))) extra.push({ type: "point_on_line", p: id, line: curve });
    else if (e?.type === "circle" || e?.type === "arc") extra.push({ type: "point_on_circle", p: id, circle: e.id });
    // An ellipse, elliptical arc or spline: the general on-curve constraint (point_on_circle is for round curves only).
    else if (e) extra.push({ type: "point_on_curve", p: id, curve: e.id });
  }
  return { s: s2, id };
}

function addLine(s: Sketch, a: string, b: string, extra: SConstraint[], infer: boolean | "exact"): { s: Sketch; id: string } {
  const id = nextId(s, "l");
  const P = pointMap(s);
  const pa = P.get(a)!, pb = P.get(b)!;
  const dx = pb.x - pa.x, dy = pb.y - pa.y;
  const ang = Math.abs((Math.atan2(dy, dx) * 180) / Math.PI);
  if (infer === "exact") {
    // Typed values win (2db-04): a line 2° off upright stays 2° off, and its typed X is kept.
    const tol = EXACT_REL * Math.max(1, Math.hypot(dx, dy));
    if (Math.abs(dy) <= tol) extra.push({ type: "horizontal", line: id });
    else if (Math.abs(dx) <= tol) extra.push({ type: "vertical", line: id });
  } else if (infer) {
    if (Math.min(ang, 180 - ang) < INFER_DEG) extra.push({ type: "horizontal", line: id });
    else if (Math.abs(ang - 90) < INFER_DEG) extra.push({ type: "vertical", line: id });
  }
  return { s: { ...s, entities: [...s.entities, { type: "line", id, p1: a, p2: b }] }, id };
}

const withConstraints = (s: Sketch, extra: SConstraint[]): Sketch => (extra.length ? { ...s, constraints: [...s.constraints, ...extra] } : s);

/**
 * A line from `from` to `to`; `length` adds a driving length dimension. A line
 * close to level or upright is made so, unless `infer` is false (a typed
 * angle means exactly that angle). Returns the end point, where a chain goes on.
 */
export function drawLine(s: Sketch, from: Click, to: Click, o: { length?: number; infer?: boolean } = {}): { sketch: Sketch; line: string; start: string; end: string } {
  const extra: SConstraint[] = [];
  // A relation the preview showed (perpendicular, tangent) decides the direction: no level or upright on top of it.
  const rel = to.snap?.relation;
  const infer = rel ? false : o.infer ?? true;
  // From a typed point to a free click nearly level or upright: the click moves onto the level, so
  // the solver never drags the typed point to make the line level (p3-3d1, 3D-02).
  if (infer && from.typed && !to.typed && !to.id && !to.on && !to.snap?.on && !to.snap?.on2 && to.snap?.kind !== "origin" && to.snap?.kind !== "mid") {
    const dx = to.x - from.x, dy = to.y - from.y;
    const ang = Math.abs((Math.atan2(dy, dx) * 180) / Math.PI);
    if (Math.min(ang, 180 - ang) < INFER_DEG) to = { ...to, y: from.y, typed: true };
    else if (Math.abs(ang - 90) < INFER_DEG) to = { ...to, x: from.x, typed: true };
  }
  const a = materialize(s, from, extra);
  const b = materialize(a.s, to, extra);
  // A typed end holds where it was typed: level or upright only when it is exactly so, never by moving it.
  const l = addLine(b.s, a.id, b.id, extra, infer && (to.typed || from.typed) ? "exact" : infer);
  if (rel && b.s.entities.some((e) => e.id === rel.to)) extra.push({ type: rel.kind, a: l.id, b: rel.to });
  // As long as another line, as the preview showed (lineInference.ts withEqual).
  const eq = to.snap?.equal;
  if (eq && o.length == null && b.s.entities.some((e) => e.id === eq && e.type === "line")) extra.push({ type: "equal", a: l.id, b: eq });
  if (o.length != null) extra.push({ type: "length", line: l.id, d: o.length });
  return { sketch: withConstraints(l.s, extra), line: l.id, start: a.id, end: b.id };
}

/** An axis-aligned rectangle from two opposite corners; `width` and `height` add driving dimensions. */
export function drawRect(s: Sketch, c0: Click, c1: Click, o: { width?: number; height?: number } = {}): Sketch {
  const extra: SConstraint[] = [];
  const a = materialize(s, c0, extra);
  const c = materialize(a.s, c1, extra);
  let s2 = c.s;
  const idB = nextId(s2, "p");
  s2 = { ...s2, points: [...s2.points, { id: idB, x: c1.x, y: c0.y }] };
  const idD = nextId(s2, "p");
  s2 = { ...s2, points: [...s2.points, { id: idD, x: c0.x, y: c1.y }] };
  const corners = [a.id, idB, c.id, idD];
  const lines: string[] = [];
  for (let i = 0; i < 4; i++) {
    const l = addLine(s2, corners[i], corners[(i + 1) % 4], extra, false);
    s2 = l.s;
    lines.push(l.id);
    extra.push(i % 2 === 0 ? { type: "horizontal", line: l.id } : { type: "vertical", line: l.id });
  }
  // The edge along the first corner's row is the width, the next one the height.
  if (o.width != null) extra.push({ type: "length", line: lines[0], d: o.width });
  if (o.height != null) extra.push({ type: "length", line: lines[1], d: o.height });
  return withConstraints(s2, extra);
}

/** A circle about `center`; `diameter` adds a driving diameter dimension. A point the rim click landed on stays on the circle. */
export function drawCircle(s: Sketch, center: Click, r: number, o: { diameter?: boolean; through?: string | null; equal?: string | null } = {}): Sketch {
  const extra: SConstraint[] = [];
  const c = materialize(s, center, extra);
  const id = nextId(c.s, "c");
  const s2 = { ...c.s, entities: [...c.s.entities, { type: "circle", id, center: c.id, r } as SEntity] };
  if (o.through) extra.push({ type: "point_on_circle", p: o.through, circle: id });
  if (o.diameter) extra.push({ type: "diameter", circle: id, d: 2 * r });
  // The size of another circle or arc, as the preview showed (lineInference.ts inferCircleRim); a typed diameter wins.
  else if (o.equal && c.s.entities.some((e) => e.id === o.equal && (e.type === "circle" || e.type === "arc"))) extra.push({ type: "equal", a: id, b: o.equal });
  return withConstraints(s2, extra);
}

/**
 * A counter-clockwise arc about `center` from `start` towards `end`. A new
 * end point lands on the arc's circle; an existing one keeps its place.
 */
export function drawArc(s: Sketch, center: Click, start: Click, end: Click): Sketch {
  const extra: SConstraint[] = [];
  const r = Math.hypot(start.x - center.x, start.y - center.y);
  const c = materialize(s, center, extra);
  const st = materialize(c.s, start, extra);
  const ang = Math.atan2(end.y - center.y, end.x - center.x);
  // A typed end is a value the user gave: it stays put, and the solver settles the centre (2db-03).
  const e2: Click = end.id || end.typed ? end : { id: null, x: center.x + r * Math.cos(ang), y: center.y + r * Math.sin(ang), on: end.on };
  const en = materialize(st.s, e2, extra);
  const id = nextId(en.s, "a");
  const s3 = { ...en.s, entities: [...en.s.entities, { type: "arc", id, center: c.id, start: st.id, end: en.id } as SEntity] };
  return withConstraints(s3, extra);
}

export function drawPoint(s: Sketch, at: Click): Sketch {
  const extra: SConstraint[] = [];
  return withConstraints(materialize(s, at, extra).s, extra);
}

// ---------------------------------------------------------------- typed values

export type Pt = [number, number];

/** Direction of `to` from `from` as a sign per axis; a pointer exactly on the corner reads as up and to the right. */
const signs = (from: Pt, to: Pt | null): Pt => [to && to[0] < from[0] ? -1 : 1, to && to[1] < from[1] ? -1 : 1];

/**
 * The rectangle's far corner for a width and height, on the pointer's side of
 * the first corner. A typed size's sign wins over the pointer (2d-d-11): a
 * negative one goes left or down, and from a typed corner a positive one goes
 * right or up, wherever the pointer happens to be.
 */
export function rectCorner(c0: Pt, pointer: Pt | null, width: number, height: number, typed: { width?: number; height?: number; fromTyped?: boolean } = {}): Pt {
  const [px, py] = signs(c0, pointer);
  const side = (v: number | undefined, fallback: number) => (v == null ? fallback : v < 0 ? -1 : typed.fromTyped ? 1 : fallback);
  return [c0[0] + side(typed.width, px) * Math.abs(width), c0[1] + side(typed.height, py) * Math.abs(height)];
}

/** A line's end for a length and an angle (degrees, counter-clockwise from +x). */
export function lineEnd(from: Pt, length: number, angleDeg: number): Pt {
  const t = (angleDeg * Math.PI) / 180;
  return [from[0] + length * Math.cos(t), from[1] + length * Math.sin(t)];
}

/** The angle of `to` seen from `from`, 0 to 360 degrees counter-clockwise from +x. */
export function angleOf(from: Pt, to: Pt): number {
  const d = (Math.atan2(to[1] - from[1], to[0] - from[0]) * 180) / Math.PI;
  return d < 0 ? d + 360 : d;
}

/** Counter-clockwise sweep from `a` to `b` about `c`, in degrees (0 to 360). */
export function sweepOf(c: Pt, a: Pt, b: Pt): number {
  let d = angleOf(c, b) - angleOf(c, a);
  while (d <= 1e-9) d += 360;
  return d;
}
