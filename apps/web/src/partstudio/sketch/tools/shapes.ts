/**
 * The shapes the advanced drawing tools make, as pure edits of a Sketch (the
 * counterpart of draw.ts): centre and 3-point rectangles, 3-point and tangent
 * arcs, straight, overall and arc slots, and regular polygons. Each returns
 * the whole edit, constraints included, so it is one undo step, and builds
 * from the solver's own constraints so the result stays parametric:
 *
 * | Shape | Constraints | Degrees of freedom left |
 * |---|---|---|
 * | Centre rectangle | H, V on the sides; centre at the middle of a diagonal | centre, width, height |
 * | 3-point rectangle | perpendicular and parallel sides | corner, angle, length, width |
 * | Tangent arc | tangent where it starts (tangency.ts) | end point |
 * | Slot | equal caps, each cap's chord through its centre and square to the centre line | both centres, width |
 * | Overall slot | as Slot, with the ends on the centre line | both ends, width |
 * | Arc slot | each cap's ends on its radius line | centre, start, end angle, width |
 * | Polygon | equal sides; corners on (or sides tangent to) a construction circle | centre, size, turn |
 *
 * Typed values become driving dimensions (`dims`).
 */
import type { Click } from "../draw";
import type { SConstraint, SEntity, Sketch } from "../sketchModel";
import { add, at, circleThrough, cross, degOf, dirOf, dist, dot, len, mul, perp, rotate, SketchEdit, sub, unit, type P } from "./build";
import { tangentJoint } from "./tangency";

export interface ShapeResult {
  sketch: Sketch;
  /** New entities to draw as construction (centre lines, diagonals, the polygon's circle). */
  construction: string[];
  /** What it made, for previews. */
  made: string[];
}

export type ShapeError = { error: string };
export type Shape = ShapeResult | ShapeError;

/** Two clicks this close are one spot: no shape. */
const TINY = 1e-6;
/** Lines within this many degrees of level or upright are made so (as draw.ts). */
const INFER_DEG = 3;

const spotAt = (p: P): Click => ({ id: null, x: p[0], y: p[1] });

function result(ed: SketchEdit, construction: string[]): ShapeResult {
  return { sketch: ed.done(), construction, made: [...ed.made, ...ed.madeHelpers] };
}

/** H or V for a line drawn within INFER_DEG of level or upright. */
function inferHV(ed: SketchEdit, line: string, a: P, b: P): void {
  const ang = Math.abs(degOf(sub(b, a)));
  if (Math.min(ang, 180 - ang) < INFER_DEG) ed.add({ type: "horizontal", line });
  else if (Math.abs(ang - 90) < INFER_DEG) ed.add({ type: "vertical", line });
}

// ---------------------------------------------------------------- rectangles

/**
 * A rectangle about `center` with a corner at `corner`; `width` and `height`
 * (when typed) size it and become dimensions. Its diagonals are construction,
 * and the centre is the middle of one of them.
 */
export function centerRect(s: Sketch, center: Click, corner: Click | P, o: { width?: number; height?: number } = {}): Shape {
  const c = at(center);
  const q: P = Array.isArray(corner) ? corner : at(corner);
  const sx = q[0] < c[0] ? -1 : 1, sy = q[1] < c[1] ? -1 : 1;
  const hx = o.width != null ? o.width / 2 : Math.abs(q[0] - c[0]);
  const hy = o.height != null ? o.height / 2 : Math.abs(q[1] - c[1]);
  if (hx < TINY || hy < TINY) return { error: "Drag out from the centre to give the rectangle a size." };
  const ed = new SketchEdit(s);
  const cid = ed.click(center);
  // Corners counter-clockwise from the one opposite the clicked corner's quadrant: the clicked one is index 2.
  const pts: P[] = [
    [c[0] - sx * hx, c[1] - sy * hy],
    [c[0] + sx * hx, c[1] - sy * hy],
    [c[0] + sx * hx, c[1] + sy * hy],
    [c[0] - sx * hx, c[1] + sy * hy],
  ];
  const clicked = !Array.isArray(corner) && o.width == null && o.height == null ? corner : null;
  const ids = pts.map((p, i) => (i === 2 && clicked ? ed.click(clicked) : ed.point(p)));
  const lines = [0, 1, 2, 3].map((i) => ed.line(ids[i], ids[(i + 1) % 4]));
  // Sides 0 and 2 run along x.
  ed.add({ type: "horizontal", line: lines[0] }, { type: "vertical", line: lines[1] }, { type: "horizontal", line: lines[2] }, { type: "vertical", line: lines[3] });
  const d1 = ed.line(ids[0], ids[2]);
  const d2 = ed.line(ids[1], ids[3]);
  ed.add({ type: "midpoint", p: cid, line: d1 });
  if (o.width != null) ed.add({ type: "length", line: lines[0], d: o.width });
  if (o.height != null) ed.add({ type: "length", line: lines[1], d: o.height });
  return result(ed, [d1, d2]);
}

/** The 3-point rectangle's corners: an edge `a`→`b`, and its width towards `c` (signed, by side). */
export function rect3Corners(a: P, b: P, c: P, width?: number): { corners: P[]; width: number } | null {
  const u = sub(b, a);
  if (len(u) < TINY) return null;
  const n = perp(unit(u));
  const side = dot(sub(c, a), n);
  const w = width != null ? (side < 0 ? -width : width) : side;
  if (Math.abs(w) < TINY) return null;
  return { corners: [a, b, add(b, mul(n, w)), add(a, mul(n, w))], width: Math.abs(w) };
}

/**
 * A rectangle at any angle: the edge `a`→`b`, then its width towards `c`.
 * Sides are perpendicular and parallel; an edge drawn level or upright is
 * made so. `length`, `angle` (of the first edge) and `width` lock as dimensions.
 */
export function rect3(s: Sketch, a: Click, b: Click | P, c: P, o: { length?: number; width?: number } = {}): Shape {
  const pa = at(a);
  const pb: P = Array.isArray(b) ? b : at(b);
  const g = rect3Corners(pa, pb, c, o.width);
  if (!g) return { error: dist(pa, pb) < TINY ? "Click the second corner of the first edge." : "Move away from the first edge to give the rectangle a width." };
  const ed = new SketchEdit(s);
  const ids = [ed.click(a), Array.isArray(b) ? ed.point(pb) : ed.click(b), ed.point(g.corners[2]), ed.point(g.corners[3])];
  const lines = [0, 1, 2, 3].map((i) => ed.line(ids[i], ids[(i + 1) % 4]));
  ed.add({ type: "perpendicular", a: lines[0], b: lines[1] }, { type: "parallel", a: lines[0], b: lines[2] }, { type: "parallel", a: lines[1], b: lines[3] });
  inferHV(ed, lines[0], pa, pb);
  if (o.length != null) ed.add({ type: "length", line: lines[0], d: o.length });
  if (o.width != null) ed.add({ type: "length", line: lines[1], d: o.width });
  return result(ed, []);
}

// ---------------------------------------------------------------- arcs

/** The 3-point arc's circle and direction: through `s` and `e`, bulging towards `m` (or with radius `radius` on `m`'s side). */
export function arc3Geometry(s: P, e: P, m: P, radius?: number): { center: P; r: number; ccw: boolean } | null {
  const chord = dist(s, e);
  if (chord < TINY) return null;
  const side = cross(sub(e, s), sub(m, s));
  if (radius != null) {
    if (!(radius > chord / 2 - 1e-9)) return null;
    const mid = mul(add(s, e), 0.5);
    const h = Math.sqrt(Math.max(0, radius * radius - (chord / 2) ** 2));
    // The centre sits away from the bulge for a minor arc.
    const n = perp(unit(sub(e, s)));
    const center = add(mid, mul(n, side > 0 ? -h : h));
    return { center, r: radius, ccw: side < 0 };
  }
  const c = circleThrough(s, m, e);
  if (!c) return null;
  // A counter-clockwise arc from s to e passes on the right of the chord s→e.
  return { center: c.center, r: c.r, ccw: side < 0 };
}

/** An arc from `start` to `end` through `through`: its direction follows the third point. `radius` locks as a dimension. */
export function arc3(s: Sketch, start: Click, end: Click, through: P, o: { radius?: number } = {}): Shape {
  const g = arc3Geometry(at(start), at(end), through, o.radius);
  if (!g) return { error: o.radius != null ? "That radius is too small to reach both ends." : "Move off the line through both ends to bend the arc." };
  const ed = new SketchEdit(s);
  const a = ed.click(start), b = ed.click(end);
  const c = ed.point(g.center);
  const id = g.ccw ? ed.arc(c, a, b) : ed.arc(c, b, a);
  if (o.radius != null) ed.add({ type: "radius", circle: id, r: o.radius });
  return result(ed, []);
}

/** The curves ending at point `p` that an arc can leave tangentially. */
export function tangentCurvesAt(s: Sketch, p: string): SEntity[] {
  return s.entities.filter((e) => (e.type === "line" && (e.p1 === p || e.p2 === p)) || (e.type === "arc" && (e.start === p || e.end === p)));
}

/** The direction a curve leaves its end point `p` in, continuing it. */
export function continuation(s: Sketch, e: SEntity, p: string): P | null {
  const P0 = new Map(s.points.map((q) => [q.id, [q.x, q.y] as P]));
  if (e.type === "line") {
    const a = P0.get(e.p1), b = P0.get(e.p2);
    if (!a || !b || dist(a, b) < TINY) return null;
    return p === e.p2 ? unit(sub(b, a)) : unit(sub(a, b));
  }
  if (e.type === "arc") {
    const c = P0.get(e.center), q = P0.get(p);
    if (!c || !q) return null;
    const t = perp(unit(sub(q, c)));
    // Travel runs counter-clockwise from start to end: it goes on past the end, and back out of the start.
    return p === e.end ? t : mul(t, -1);
  }
  return null;
}

/** The tangent arc from `p` leaving along `t`, ending at `e` (or of `radius` and `sweep` on `e`'s side). */
export function tangentArcGeometry(p: P, t: P, e: P, o: { radius?: number; sweep?: number } = {}): { center: P; end: P; ccw: boolean; r: number; sweep: number } | null {
  const n = perp(t);
  const d = sub(e, p);
  const side = dot(d, n);
  if (o.radius != null || o.sweep != null) {
    const sign = side < 0 ? -1 : 1;
    const r = o.radius ?? (Math.abs(side) > TINY ? dot(d, d) / (2 * Math.abs(side)) : NaN);
    if (!(r > TINY)) return null;
    const center = add(p, mul(n, sign * r));
    const sweepDeg = o.sweep ?? sweepFrom(center, p, e, sign > 0);
    const end = rotate(p, center, (sign * sweepDeg * Math.PI) / 180);
    return { center, end, ccw: sign > 0, r, sweep: sweepDeg };
  }
  if (Math.abs(side) < 1e-6 * Math.max(1, len(d))) return null;
  const rho = dot(d, d) / (2 * side);
  const center = add(p, mul(n, rho));
  const r = Math.abs(rho);
  return { center, end: e, ccw: rho > 0, r, sweep: sweepFrom(center, p, e, rho > 0) };
}

/** Degrees swept from `a` to `b` about `c`, counter-clockwise when `ccw`. */
function sweepFrom(c: P, a: P, b: P, ccw: boolean): number {
  let d = degOf(sub(b, c)) - degOf(sub(a, c));
  if (!ccw) d = -d;
  while (d <= 1e-9) d += 360;
  while (d > 360) d -= 360;
  return d;
}

/**
 * An arc that leaves point `from` (the end of a line or arc) along it, to
 * `end`; its direction follows the cursor's side. Kept tangent by
 * tangency.ts, so the sketch is never flagged redundant. `radius` and
 * `sweep` (typed) place the end and lock as dimensions (radius only).
 */
export function tangentArc(s: Sketch, from: string, end: Click | P, o: { curve?: string; radius?: number; sweep?: number } = {}): Shape {
  const curves = tangentCurvesAt(s, from);
  const curve = (o.curve ? curves.find((c) => c.id === o.curve) : null) ?? curves.at(-1);
  if (!curve) return { error: "Start a tangent arc at the end of a line or arc." };
  const t = continuation(s, curve, from);
  const p0 = s.points.find((q) => q.id === from);
  if (!t || !p0) return { error: "Start a tangent arc at the end of a line or arc." };
  const p: P = [p0.x, p0.y];
  const e: P = Array.isArray(end) ? end : at(end);
  const g = tangentArcGeometry(p, t, e, o);
  if (!g) return { error: "Move to one side of the line to bend the arc." };
  const ed = new SketchEdit(s);
  const typed = o.radius != null || o.sweep != null;
  const eid = !typed && !Array.isArray(end) ? ed.click(end) : ed.point(g.end);
  const c = ed.point(g.center);
  const id = g.ccw ? ed.arc(c, from, eid) : ed.arc(c, eid, from);
  tangentJoint(ed, curve.id, id, from);
  if (o.radius != null) ed.add({ type: "radius", circle: id, r: o.radius });
  return result(ed, []);
}

// ---------------------------------------------------------------- slots

/** A straight slot's outline about centres `c1`, `c2` at width `w`. */
export function slotOutline(c1: P, c2: P, w: number): { a1: P; b1: P; a2: P; b2: P } | null {
  if (dist(c1, c2) < TINY || !(w > TINY)) return null;
  const n = mul(perp(unit(sub(c2, c1))), w / 2);
  return { a1: add(c1, n), b1: sub(c1, n), a2: add(c2, n), b2: sub(c2, n) };
}

/** Half the width a pointer at `m` gives a slot along `c1`→`c2`: its distance from the centre line. */
export const slotWidthAt = (c1: P, c2: P, m: P) => 2 * Math.abs(dot(sub(m, c1), perp(unit(sub(c2, c1)))));

/** The slot's parts made in an edit, shared by the straight and overall slots. */
function slotBody(ed: SketchEdit, c1: string, c2: string, o: { a1: P; b1: P; a2: P; b2: P }, axis: string) {
  const a1 = ed.point(o.a1), b1 = ed.point(o.b1), a2 = ed.point(o.a2), b2 = ed.point(o.b2);
  // Caps run counter-clockwise round the outside: c1's from a1 (left of c1→c2) to b1, c2's from b2 to a2.
  const cap1 = ed.arc(c1, a1, b1);
  const cap2 = ed.arc(c2, b2, a2);
  const side1 = ed.line(a1, a2);
  const side2 = ed.line(b1, b2);
  const chord1 = ed.hiddenLine(b1, a1, [cap1]);
  const chord2 = ed.hiddenLine(b2, a2, [cap2]);
  ed.add(
    { type: "equal", a: cap1, b: cap2 },
    { type: "point_on_line", p: c1, line: chord1 },
    { type: "perpendicular", a: chord1, b: axis, tangentOf: [cap1, side1] } as SConstraint,
    { type: "point_on_line", p: c2, line: chord2 },
    { type: "perpendicular", a: chord2, b: axis, tangentOf: [cap2, side1] } as SConstraint,
  );
  return { a1, b1, cap1, cap2, side1, side2 };
}

/** A slot from centre `c1` to centre `c2` of width `width`; `length` (centre to centre) and the width lock as dimensions when typed. */
export function slot(s: Sketch, c1: Click, c2: Click | P, width: number, o: { length?: number; lockWidth?: boolean } = {}): Shape {
  const p1 = at(c1), p2: P = Array.isArray(c2) ? c2 : at(c2);
  const out = slotOutline(p1, p2, width);
  if (!out) return { error: dist(p1, p2) < TINY ? "Click the second centre of the slot." : "Move away from the centre line to give the slot a width." };
  const ed = new SketchEdit(s);
  const i1 = ed.click(c1), i2 = Array.isArray(c2) ? ed.point(p2) : ed.click(c2);
  const axis = ed.line(i1, i2);
  inferHV(ed, axis, p1, p2);
  const b = slotBody(ed, i1, i2, out, axis);
  if (o.length != null) ed.add({ type: "length", line: axis, d: o.length });
  if (o.lockWidth) ed.add({ type: "distance", a: b.b1, b: b.a1, d: width });
  return result(ed, [axis]);
}

/** A slot from end `e1` to end `e2` (its overall length) of width `width`. */
export function overallSlot(s: Sketch, e1: Click, e2: Click | P, width: number, o: { length?: number; lockWidth?: boolean } = {}): Shape {
  const p1 = at(e1), p2: P = Array.isArray(e2) ? e2 : at(e2);
  const L = dist(p1, p2);
  if (L < TINY) return { error: "Click the other end of the slot." };
  if (!(width > TINY)) return { error: "Move away from the centre line to give the slot a width." };
  if (width >= L - 1e-6) return { error: "The slot is wider than it is long: make it narrower or longer." };
  const u = unit(sub(p2, p1));
  const c1p = add(p1, mul(u, width / 2)), c2p = sub(p2, mul(u, width / 2));
  const out = slotOutline(c1p, c2p, width)!;
  const ed = new SketchEdit(s);
  const i1 = ed.click(e1), i2 = Array.isArray(e2) ? ed.point(p2) : ed.click(e2);
  const axis = ed.line(i1, i2);
  inferHV(ed, axis, p1, p2);
  const c1 = ed.point(c1p), c2 = ed.point(c2p);
  ed.add({ type: "point_on_line", p: c1, line: axis }, { type: "point_on_line", p: c2, line: axis });
  const b = slotBody(ed, c1, c2, out, axis);
  ed.add({ type: "point_on_circle", p: i1, circle: b.cap1 }, { type: "point_on_circle", p: i2, circle: b.cap2 });
  if (o.length != null) ed.add({ type: "length", line: axis, d: o.length });
  if (o.lockWidth) ed.add({ type: "distance", a: b.b1, b: b.a1, d: width });
  return result(ed, [axis]);
}

/** The arc slot's path: radius, the start and end directions, counter-clockwise from `s` towards the end. */
export function arcSlotPath(o: P, s: P, e: P, sweep?: number): { r: number; a0: number; a1: number } | null {
  const r = dist(o, s);
  if (r < TINY) return null;
  const a0 = degOf(sub(s, o));
  let d = sweep ?? degOf(sub(e, o)) - a0;
  if (sweep == null) {
    while (d <= -180) d += 360;
    while (d > 180) d -= 360;
  }
  if (Math.abs(d) < 1e-3 || Math.abs(d) >= 360) return null;
  return { r, a0, a1: a0 + d };
}

/**
 * A slot bent round `center`: its centre line runs from `start` round to
 * the direction of `end` (the shorter way, or `sweep` degrees), `width`
 * wide. The radius lines to both ends are construction; `radius`, `sweep`
 * and the width lock as dimensions when typed.
 */
export function arcSlot(s: Sketch, center: Click, start: Click | P, end: P, width: number, o: { radius?: number; sweep?: number; lockWidth?: boolean } = {}): Shape {
  const po = at(center);
  let ps: P = Array.isArray(start) ? start : at(start);
  if (o.radius != null) ps = add(po, mul(unit(sub(ps, po)), o.radius));
  const path = arcSlotPath(po, ps, end, o.sweep);
  if (!path) return { error: dist(po, ps) < TINY ? "Click the start of the slot, away from its centre." : "Move round the centre to give the slot a length." };
  const half = width / 2;
  if (!(half > TINY)) return { error: "Move away from the centre line to give the slot a width." };
  if (half >= path.r - 1e-6) return { error: "The slot is wider than its radius allows: make it narrower." };
  // Built counter-clockwise from its first end: a clockwise drag swaps the ends.
  const ccw = path.a1 > path.a0;
  const pe = add(po, mul(dirOf(path.a1), path.r));
  const ed = new SketchEdit(s);
  const io = ed.click(center);
  const iS = Array.isArray(start) || o.radius != null ? ed.point(ps) : ed.click(start);
  const iE = ed.point(pe);
  const [first, last] = ccw ? [iS, iE] : [iE, iS];
  const [pf, pl] = ccw ? [ps, pe] : [pe, ps];
  const uf = unit(sub(pf, po)), ul = unit(sub(pl, po));
  const of = ed.point(add(pf, mul(uf, half))), inf = ed.point(sub(pf, mul(uf, half)));
  const ol = ed.point(add(pl, mul(ul, half))), inl = ed.point(sub(pl, mul(ul, half)));
  const outer = ed.arc(io, of, ol);
  const inner = ed.arc(io, inf, inl);
  const capF = ed.arc(first, inf, of);
  const capL = ed.arc(last, ol, inl);
  const rf = ed.line(io, first);
  const rl = ed.line(io, last);
  ed.add(
    { type: "point_on_line", p: of, line: rf, tangentOf: [capF, outer] } as SConstraint,
    { type: "point_on_line", p: inf, line: rf, tangentOf: [capF, inner] } as SConstraint,
    { type: "point_on_line", p: ol, line: rl, tangentOf: [capL, outer] } as SConstraint,
    { type: "point_on_line", p: inl, line: rl, tangentOf: [capL, inner] } as SConstraint,
  );
  if (o.radius != null) ed.add({ type: "length", line: iS === first ? rf : rl, d: o.radius });
  if (o.sweep != null) ed.add({ type: "angle", a: rf, b: rl, deg: Math.abs(o.sweep) });
  if (o.lockWidth) ed.add({ type: "distance", a: inf, b: of, d: width });
  return result(ed, [rf, rl]);
}

// ---------------------------------------------------------------- polygon

/** A regular polygon's corners: about `c`, with a corner (or, circumscribed, the middle of a side) at `v`. */
export function polygonCorners(c: P, v: P, sides: number, circumscribed: boolean, size?: number): { corners: P[]; r: number } | null {
  const n = Math.round(sides);
  if (n < 3) return null;
  const d = sub(v, c);
  const r0 = size ?? len(d);
  if (!(r0 > TINY)) return null;
  const a0 = len(d) > TINY ? Math.atan2(d[1], d[0]) : 0;
  const step = (2 * Math.PI) / n;
  const R = circumscribed ? r0 / Math.cos(Math.PI / n) : r0;
  const start = circumscribed ? a0 + step / 2 : a0;
  return { corners: Array.from({ length: n }, (_, k) => add(c, [R * Math.cos(start + k * step), R * Math.sin(start + k * step)])), r: r0 };
}

/**
 * A regular polygon of `sides` sides about `center`, its corners on a
 * construction circle through `vertex` (inscribed) or its sides tangent to
 * one (circumscribed). Corners on one circle with equal sides keep it
 * regular; a circumscribed polygon keeps that circle hidden and touches the
 * visible one with its first side (equal tangent sides alone would let an
 * even-sided one lean into a rhombus). `radius` (typed) locks the visible
 * circle's radius as a dimension.
 */
export function polygon(s: Sketch, center: Click, vertex: Click | P, sides: number, o: { circumscribed?: boolean; radius?: number } = {}): Shape {
  const c = at(center);
  const v: P = Array.isArray(vertex) ? vertex : at(vertex);
  const g = polygonCorners(c, v, sides, !!o.circumscribed, o.radius);
  if (!g) return { error: Math.round(sides) < 3 ? "A polygon needs 3 sides or more." : "Drag out from the centre to give the polygon a size." };
  const ed = new SketchEdit(s);
  const cid = ed.click(center);
  const reuse = !o.circumscribed && o.radius == null && !Array.isArray(vertex);
  const ids = g.corners.map((p, k) => (k === 0 && reuse ? ed.click(vertex as Click) : ed.point(p)));
  const n = ids.length;
  const lines = ids.map((_, k) => ed.line(ids[k], ids[(k + 1) % n]));
  const R = dist(c, g.corners[0]);
  const circle = ed.circle(cid, g.r);
  const around = o.circumscribed ? ed.hiddenCircle(cid, R, lines) : circle;
  for (let k = 1; k < n; k++) ed.add({ type: "equal", a: lines[0], b: lines[k] });
  for (const p of ids) ed.add({ type: "point_on_circle", p, circle: around });
  if (o.circumscribed) ed.add({ type: "tangent", a: lines[0], b: circle });
  if (o.radius != null) ed.add({ type: "radius", circle, r: o.radius });
  return result(ed, [circle]);
}

export { spotAt };
