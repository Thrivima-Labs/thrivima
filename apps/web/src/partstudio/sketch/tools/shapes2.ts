/**
 * The drawing vocabulary added on feat/sketch-depth, as pure edits of a
 * Sketch like shapes.ts: each returns the whole edit (one undo step) built
 * from the solver's own constraints, so the result stays parametric. No new
 * entity kind: every shape is points, lines, arcs and circles held by
 * constraints gc-sketch already has, so the server and the WASM solver read
 * these sketches unchanged.
 *
 * | Shape | Constraints | Degrees of freedom left |
 * |---|---|---|
 * | 2-point circle | one point on it, centre the middle of a hidden chord to the other | 4 (the circle, and the diameter's turn) |
 * | 3-point circle | the three points on it | 6 (circle, and each point slides round it) |
 * | 2-tangent circle | tangent to both curves (+ radius) | 1 (its radius), 0 with a radius |
 * | 3-tangent circle | tangent to all three curves | 0 relative to them |
 * | Rounded rectangle | H/V sides, each arc tangent to its sides, equal radii, radius dimension | 4 (position, width, height) |
 * | Edge-centre rectangle | perpendicular and parallel sides, the click the middle of the first edge | 5 |
 * | Centre-point slot | as Slot, the centre the middle of its centre line | 4 + width |
 * | 3-point arc slot | as Arc slot, on the circle through the three clicks | as Arc slot |
 * | Polygon by edge | equal sides, corners on a construction circle | 4 |
 * | Midpoint line | the first click the line's midpoint | 4 (3 if level or upright) |
 *
 * A polygon is not an entity: it is N lines held regular by equal-length and
 * on-circle constraints (polygon in shapes.ts does the same), so trims,
 * fillets and dimensions work on its sides like any line.
 */
import type { Click } from "../draw";
import { pointMap, type SEntity, type Sketch } from "../sketchModel";
import { add, at, circleThrough, cross, degOf, dist, dot, len, mul, perp, sub, unit, SketchEdit, type P } from "./build";
import { arcSlot, slot, type Shape, type ShapeResult } from "./shapes";
import { tangentJoint } from "./tangency";
import { carrierOf, filletCandidates } from "../filletCurves";

const TINY = 1e-6;
const INFER_DEG = 3;
const pick = (c: Click | P): P => (Array.isArray(c) ? c : at(c));

function result(ed: SketchEdit, construction: string[]): ShapeResult {
  return { sketch: ed.done(), construction, made: [...ed.made, ...ed.madeHelpers] };
}

function inferHV(ed: SketchEdit, line: string, a: P, b: P): void {
  const ang = Math.abs(degOf(sub(b, a)));
  if (Math.min(ang, 180 - ang) < INFER_DEG) ed.add({ type: "horizontal", line });
  else if (Math.abs(ang - 90) < INFER_DEG) ed.add({ type: "vertical", line });
}

/** The point a click stands for, or a new one at a bare position. */
const pointFor = (ed: SketchEdit, c: Click | P): string => (Array.isArray(c) ? ed.point(c) : ed.click(c));

// ---------------------------------------------------------------- circles

/** A circle with `a` and `b` at the two ends of a diameter. `diameter` (typed) places `b` and locks as a dimension. */
export function circle2(s: Sketch, a: Click, b: Click | P, o: { diameter?: number } = {}): Shape {
  const pa = at(a);
  let pb = pick(b);
  if (o.diameter != null) pb = add(pa, mul(unit(sub(pb, pa)), o.diameter));
  const d = dist(pa, pb);
  if (d < TINY) return { error: "Click the other end of the diameter, away from the first." };
  const ed = new SketchEdit(s);
  const ia = ed.click(a);
  const ib = o.diameter != null || Array.isArray(b) ? ed.point(pb) : ed.click(b);
  const c = ed.point(mul(add(pa, pb), 0.5));
  const circle = ed.circle(c, d / 2);
  const chord = ed.hiddenLine(ia, ib, [circle]);
  // With the centre the chord's middle, one point on the circle puts the other there too (a second would be redundant).
  ed.add({ type: "point_on_circle", p: ia, circle }, { type: "midpoint", p: c, line: chord });
  if (o.diameter != null) ed.add({ type: "diameter", circle, d: o.diameter });
  return result(ed, []);
}

/** The circle through three clicks; each stays on it. */
export function circle3(s: Sketch, a: Click, b: Click, c: Click | P): Shape {
  const g = circleThrough(at(a), at(b), pick(c));
  if (!g) return { error: "The three points are in a line: move the third off it." };
  const ed = new SketchEdit(s);
  const ids = [ed.click(a), ed.click(b), pointFor(ed, c)];
  const center = ed.point(g.center);
  const circle = ed.circle(center, g.r);
  for (const p of ids) ed.add({ type: "point_on_circle", p, circle });
  return result(ed, []);
}

/** A curve a tangent circle can touch, in plain numbers: an infinite line or a circle. */
type Touch = { kind: "line"; p: P; n: P; side: number } | { kind: "circle"; c: P; r: number; inside: boolean };

/** What `id` is as a tangency target, with its side taken from `guess` (where the user pointed). */
function touchOf(s: Sketch, id: string, guess: P): Touch | { error: string } {
  const e = s.entities.find((x) => x.id === id);
  const P0 = pointMap(s);
  const xy = (pid: string): P | null => {
    const q = P0.get(pid);
    return q ? [q.x, q.y] : null;
  };
  if (!e) return { error: `There is no curve ${id}.` };
  if (e.type === "line") {
    const a = xy(e.p1), b = xy(e.p2);
    if (!a || !b || dist(a, b) < TINY) return { error: "That line has no length." };
    const n = perp(unit(sub(b, a)));
    return { kind: "line", p: a, n, side: dot(sub(guess, a), n) < 0 ? -1 : 1 };
  }
  if (e.type === "circle" || e.type === "arc") {
    const c = xy(e.center);
    if (!c) return { error: "That curve has no centre." };
    const r = e.type === "circle" ? e.r : dist(c, xy(e.start) ?? c);
    if (!(r > TINY)) return { error: "That circle has no size." };
    return { kind: "circle", c, r, inside: dist(guess, c) < r };
  }
  return { error: "A tangent circle touches lines, circles and arcs; for an ellipse or spline, draw the circle and add Tangent." };
}

/** Residual of circle (c, r) touching `t` on the chosen side. */
function touchResidual(t: Touch, c: P, r: number): number {
  if (t.kind === "line") return t.side * dot(sub(c, t.p), t.n) - r;
  return t.inside ? t.r - r - dist(c, t.c) : dist(c, t.c) - (t.r + r);
}

/** Newton on the unknowns that are free (centre, and the radius unless given), from `guess`. */
function solveTouch(ts: Touch[], guess: P, r0: number, fixedR: boolean): { c: P; r: number } | null {
  let x = [guess[0], guess[1], r0];
  const nUnk = fixedR ? 2 : 3;
  const f = (v: number[]) => ts.map((t) => touchResidual(t, [v[0], v[1]], v[2]));
  for (let it = 0; it < 60; it++) {
    const r = f(x);
    const norm = Math.hypot(...r);
    if (norm < 1e-12) break;
    // Numeric Jacobian (m × nUnk), then a Gauss-Newton step via the normal equations.
    const J = r.map(() => new Array<number>(nUnk).fill(0));
    for (let k = 0; k < nUnk; k++) {
      const h = 1e-7 * Math.max(1, Math.abs(x[k]));
      const xp = [...x];
      xp[k] += h;
      const rp = f(xp);
      for (let i = 0; i < r.length; i++) J[i][k] = (rp[i] - r[i]) / h;
    }
    const A = Array.from({ length: nUnk }, (_, i) => Array.from({ length: nUnk }, (_, j) => J.reduce((acc, row) => acc + row[i] * row[j], 0) + (i === j ? 1e-12 : 0)));
    const g = Array.from({ length: nUnk }, (_, i) => J.reduce((acc, row, m) => acc + row[i] * r[m], 0));
    const step = solveSmall(A, g);
    if (!step) return null;
    // Damped: halve until the residual drops (keeps it on the side it started).
    let lambda = 1;
    let next = x;
    for (let k = 0; k < 30; k++) {
      next = x.map((v, i) => (i < nUnk ? v - lambda * step[i] : v));
      if (next[2] > 0 && Math.hypot(...f(next)) < norm) break;
      lambda /= 2;
    }
    x = next;
  }
  const res = Math.hypot(...f(x));
  if (!(x[2] > TINY) || res > 1e-7 * Math.max(1, x[2])) return null;
  return { c: [x[0], x[1]], r: x[2] };
}

function solveSmall(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-300) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = c + 1; r < n; r++) {
      const k = M[r][c] / M[c][c];
      for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let v = M[r][n];
    for (let j = r + 1; j < n; j++) v -= M[r][j] * x[j];
    x[r] = v / M[r][r];
  }
  return x;
}

/**
 * Every circle of radius `r` tangent to curves `a` and `b` (lines, circles,
 * arcs), each side of each: touching a circle from outside, from inside, or
 * holding it inside ("around both"). Null when a curve is not one of those.
 */
export function tangentCircleCandidates(s: Sketch, a: string, b: string, r: number): { c: P; ta: P; tb: P }[] | null {
  const ea = s.entities.find((e) => e.id === a), eb = s.entities.find((e) => e.id === b);
  const ka = ea && carrierOf(s, ea), kb = eb && carrierOf(s, eb);
  if (!ka || !kb) return null;
  return filletCandidates(ka, kb, r).map((x) => ({ c: x.C, ta: x.ta, tb: x.tb }));
}

/**
 * Of the circles of radius `r`, the one the pointer means: the one whose
 * curve passes nearest `p` (the pointer shows where the circle goes), a
 * nearer centre breaking a tie.
 */
export function nearestCircle<T extends { c: P }>(cands: readonly T[], p: P, r: number): T | null {
  const score = (x: T) => Math.abs(dist(p, x.c) - r) + 0.01 * dist(p, x.c);
  return cands.length ? cands.reduce((x, y) => (score(x) <= score(y) ? x : y)) : null;
}

/**
 * Where the circle tangent to `curves` (two with a radius, or three) near
 * `guess` sits. Two curves and a radius: the circle of that radius whose
 * curve passes nearest `guess`, among all of them (outside, inside, or
 * round both), so the pointer decides the side. Otherwise the side of each
 * curve it touches is the side `guess` is on (inside a circle: touching it
 * from within).
 */
export function tangentCircleGeometry(s: Sketch, curves: readonly string[], guess: P, radius?: number): { c: P; r: number } | { error: string } {
  if (curves.length < 2 || curves.length > 3) return { error: "Pick two or three curves." };
  if (new Set(curves).size !== curves.length) return { error: "Pick different curves." };
  if (curves.length === 2 && radius != null) {
    const cands = tangentCircleCandidates(s, curves[0], curves[1], radius);
    if (cands) {
      const best = nearestCircle(cands, guess, radius);
      return best ? { c: best.c, r: radius } : { error: "No circle of that radius touches both curves: try another radius." };
    }
  }
  const ts: Touch[] = [];
  for (const id of curves) {
    const t = touchOf(s, id, guess);
    if ("error" in t) return t;
    ts.push(t);
  }
  const fixedR = curves.length === 2;
  // A start radius from how far the guess is from the curves (each on its side).
  const ds = ts.map((t) => Math.abs(touchResidual(t, guess, 0)));
  const r0 = radius ?? Math.max(TINY * 10, ds.reduce((a, b) => a + b, 0) / ds.length);
  if (fixedR && radius == null) {
    // Two curves and no radius: the pointer's own distance sets it (the circle through the pointer's spot).
    const sol = solveTouch(ts, guess, r0, true);
    return sol ?? { error: "No circle touches both curves there: move the pointer between them." };
  }
  const sol = solveTouch(ts, guess, r0, fixedR);
  if (sol) return sol;
  return { error: curves.length === 3 ? "No circle touches all three curves on those sides: point inside the space they enclose." : "That radius cannot reach both curves: make it larger." };
}

/**
 * A circle tangent to two curves (radius from the pointer or typed) or three
 * (fully set by them). Tangent constraints keep it touching as they move.
 */
export function tangentCircle(s: Sketch, curves: readonly string[], guess: P, o: { radius?: number } = {}): Shape {
  const g = tangentCircleGeometry(s, curves, guess, o.radius);
  if ("error" in g) return g;
  const ed = new SketchEdit(s);
  const c = ed.point(g.c);
  const circle = ed.circle(c, g.r);
  for (const id of curves) ed.add({ type: "tangent", a: id, b: circle });
  if (o.radius != null) ed.add({ type: "radius", circle, r: o.radius });
  return result(ed, []);
}

// ---------------------------------------------------------------- rectangles

/**
 * A rectangle with rounded corners: four lines and four arcs, each arc
 * tangent to the two sides it joins (tangency.ts, so the solver keeps full
 * rank), all four radii equal and the radius a dimension. From two opposite
 * corners, or (`center`) from the centre and a corner.
 */
export function roundedRect(s: Sketch, a: Click, b: Click | P, radius: number, o: { center?: boolean; width?: number; height?: number } = {}): Shape {
  const pa = at(a);
  const pb = pick(b);
  let x0: number, x1: number, y0: number, y1: number;
  if (o.center) {
    const hx = o.width != null ? o.width / 2 : Math.abs(pb[0] - pa[0]);
    const hy = o.height != null ? o.height / 2 : Math.abs(pb[1] - pa[1]);
    [x0, x1, y0, y1] = [pa[0] - hx, pa[0] + hx, pa[1] - hy, pa[1] + hy];
  } else {
    const sx = pb[0] < pa[0] ? -1 : 1, sy = pb[1] < pa[1] ? -1 : 1;
    const qx = o.width != null ? pa[0] + sx * o.width : pb[0];
    const qy = o.height != null ? pa[1] + sy * o.height : pb[1];
    [x0, x1] = [Math.min(pa[0], qx), Math.max(pa[0], qx)];
    [y0, y1] = [Math.min(pa[1], qy), Math.max(pa[1], qy)];
  }
  const w = x1 - x0, h = y1 - y0;
  if (w < TINY || h < TINY) return { error: "Drag out to give the rectangle a size." };
  if (!(radius > TINY)) return { error: "Enter a corner radius greater than zero." };
  if (radius * 2 >= Math.min(w, h) - 1e-9) return { error: `The corner radius must be under half the shorter side (${(Math.min(w, h) / 2).toFixed(3)} mm).` };
  const r = radius;
  const ed = new SketchEdit(s);
  // Counter-clockwise from the bottom edge: each side's start and end, then each corner's centre.
  const sides: [P, P][] = [
    [[x0 + r, y0], [x1 - r, y0]],
    [[x1, y0 + r], [x1, y1 - r]],
    [[x1 - r, y1], [x0 + r, y1]],
    [[x0, y1 - r], [x0, y0 + r]],
  ];
  const ends = sides.map(([p, q]) => [ed.point(p), ed.point(q)] as const);
  const lines = ends.map(([p, q]) => ed.line(p, q));
  const centres: P[] = [[x1 - r, y0 + r], [x1 - r, y1 - r], [x0 + r, y1 - r], [x0 + r, y0 + r]];
  const arcs: string[] = [];
  for (let k = 0; k < 4; k++) {
    const c = ed.point(centres[k]);
    // Corner k joins side k's end to side k+1's start, counter-clockwise.
    arcs.push(ed.arc(c, ends[k][1], ends[(k + 1) % 4][0]));
  }
  ed.add({ type: "horizontal", line: lines[0] }, { type: "vertical", line: lines[1] }, { type: "horizontal", line: lines[2] }, { type: "vertical", line: lines[3] });
  for (let k = 0; k < 4; k++) {
    tangentJoint(ed, lines[k], arcs[k], ends[k][1]);
    tangentJoint(ed, lines[(k + 1) % 4], arcs[k], ends[(k + 1) % 4][0]);
  }
  for (let k = 1; k < 4; k++) ed.add({ type: "equal", a: arcs[0], b: arcs[k] });
  ed.add({ type: "radius", circle: arcs[0], r });
  const construction: string[] = [];
  if (o.center) {
    // The centre is the middle of the line between opposite corner centres (equal radii make it the rectangle's middle).
    const cid = ed.click(a);
    const diag = ed.hiddenLine(arcCentre(ed, arcs[3]), arcCentre(ed, arcs[1]), arcs);
    ed.add({ type: "midpoint", p: cid, line: diag });
  }
  if (o.width != null) ed.add({ type: "line_distance", a: lines[1], b: lines[3], d: w });
  if (o.height != null) ed.add({ type: "line_distance", a: lines[0], b: lines[2], d: h });
  return result(ed, construction);
}

const arcCentre = (ed: SketchEdit, arc: string): string => (ed.entities.find((e) => e.id === arc) as Extract<SEntity, { type: "arc" }>).center;

/**
 * A rectangle from the middle of one edge: `mid` is that edge's midpoint,
 * `end` one end of it (its direction and half its length), then the width
 * towards `widthAt`. Square corners at any angle; an edge drawn level or
 * upright is made so.
 */
export function edgeCenterRect(s: Sketch, mid: Click, end: Click | P, widthAt: P, o: { length?: number; width?: number; infer?: boolean } = {}): Shape {
  const pm = at(mid);
  let pe = pick(end);
  if (o.length != null) pe = add(pm, mul(unit(sub(pe, pm)), o.length / 2));
  const half = sub(pe, pm);
  if (len(half) < TINY) return { error: "Click the end of the edge, away from its middle." };
  const ps = sub(pm, half);
  const n = perp(unit(half));
  const side = dot(sub(widthAt, pm), n);
  const wv = o.width != null ? (side < 0 ? -o.width : o.width) : side;
  if (Math.abs(wv) < TINY) return { error: "Move away from the edge to give the rectangle a width." };
  const corners: P[] = [ps, pe, add(pe, mul(n, wv)), add(ps, mul(n, wv))];
  const ed = new SketchEdit(s);
  const keepEnd = o.length == null && !Array.isArray(end);
  const ids = [ed.point(corners[0]), keepEnd ? ed.click(end as Click) : ed.point(corners[1]), ed.point(corners[2]), ed.point(corners[3])];
  const lines = [0, 1, 2, 3].map((i) => ed.line(ids[i], ids[(i + 1) % 4]));
  ed.add({ type: "perpendicular", a: lines[0], b: lines[1] }, { type: "parallel", a: lines[0], b: lines[2] }, { type: "parallel", a: lines[1], b: lines[3] });
  // Agents give exact angles (infer false) and orient the edge themselves.
  if (o.infer !== false) inferHV(ed, lines[0], ps, pe);
  const m = ed.click(mid);
  ed.add({ type: "midpoint", p: m, line: lines[0] });
  if (o.length != null) ed.add({ type: "length", line: lines[0], d: o.length });
  if (o.width != null) ed.add({ type: "length", line: lines[1], d: o.width });
  return result(ed, []);
}

// ---------------------------------------------------------------- lines

/** A line about its middle: `mid`, then one end (the other mirrors it). The middle stays its midpoint, a constraint. */
export function midLine(s: Sketch, mid: Click, end: Click | P, o: { length?: number; infer?: boolean } = {}): Shape {
  const pm = at(mid);
  let pe = pick(end);
  if (o.length != null) pe = add(pm, mul(unit(sub(pe, pm)), o.length / 2));
  if (dist(pm, pe) < TINY) return { error: "Click the end of the line, away from its middle." };
  const ps = sub(mul(pm, 2), pe);
  const ed = new SketchEdit(s);
  const keepEnd = o.length == null && !Array.isArray(end);
  const line = ed.line(ed.point(ps), keepEnd ? ed.click(end as Click) : ed.point(pe));
  ed.add({ type: "midpoint", p: ed.click(mid), line });
  if (o.infer !== false) inferHV(ed, line, ps, pe);
  if (o.length != null) ed.add({ type: "length", line, d: o.length });
  return result(ed, []);
}

// ---------------------------------------------------------------- slots

/** A straight slot about its centre: `center`, then one end's centre `cap`, then the width. The centre stays the middle of the centre line. */
export function centerSlot(s: Sketch, center: Click, cap: Click | P, width: number, o: { length?: number; lockWidth?: boolean } = {}): Shape {
  const pc = at(center);
  let pk = pick(cap);
  if (o.length != null) pk = add(pc, mul(unit(sub(pk, pc)), o.length / 2));
  if (dist(pc, pk) < TINY) return { error: "Click the centre of one end, away from the slot's centre." };
  const other = sub(mul(pc, 2), pk);
  const keepCap = o.length == null && !Array.isArray(cap);
  const base = slot(s, { id: null, x: other[0], y: other[1] }, keepCap ? (cap as Click) : pk, width, { length: o.length, lockWidth: o.lockWidth });
  if ("error" in base) return base;
  const axis = base.construction[0];
  const ed = new SketchEdit(base.sketch);
  const c = ed.click(center);
  ed.add({ type: "midpoint", p: c, line: axis });
  return { sketch: ed.done(), construction: base.construction, made: [...base.made, ...ed.made, ...ed.madeHelpers] };
}

/** The arc slot through three clicks: its centre line starts at `start`, passes `through` and ends at `end`'s direction. */
export function arc3SlotGeometry(start: P, end: P, through: P): { center: P; r: number; sweep: number } | null {
  const g = circleThrough(start, through, end);
  if (!g) return null;
  const a0 = degOf(sub(start, g.center)), am = degOf(sub(through, g.center)), a1 = degOf(sub(end, g.center));
  const ccw = (from: number, to: number) => ((to - from) % 360 + 360) % 360;
  // Counter-clockwise from the start, does the arc reach the through point before the end?
  const sweepCcw = ccw(a0, a1);
  const viaCcw = ccw(a0, am) < sweepCcw;
  return { center: g.center, r: g.r, sweep: viaCcw ? sweepCcw : -(360 - sweepCcw) };
}

/** A slot bent along the arc through `start`, `through` and `end`, `width` wide (arcSlot with its centre found from the clicks). */
export function arc3Slot(s: Sketch, start: Click, end: Click | P, through: P, width: number, o: { lockWidth?: boolean } = {}): Shape {
  const g = arc3SlotGeometry(at(start), pick(end), through);
  if (!g) return { error: "The three points are in a line: move the middle one off it to bend the slot." };
  if (Math.abs(g.sweep) >= 359.9) return { error: "The slot goes all the way round: move the end." };
  return arcSlot(s, { id: null, x: g.center[0], y: g.center[1] }, start, pick(end), width, { sweep: g.sweep, lockWidth: o.lockWidth });
}

// ---------------------------------------------------------------- polygon by edge

/** A regular polygon's corners from one edge `a`→`b`, on the side of `side` (left of a→b when absent). */
export function polygonEdgeCorners(a: P, b: P, sides: number, side?: P): { corners: P[]; center: P; R: number } | null {
  const n = Math.round(sides);
  const L = dist(a, b);
  if (n < 3 || L < TINY) return null;
  const left = side == null || cross(sub(b, a), sub(side, a)) >= 0;
  const u = unit(sub(b, a));
  const nrm = left ? perp(u) : mul(perp(u), -1);
  const apothem = L / (2 * Math.tan(Math.PI / n));
  const center = add(mul(add(a, b), 0.5), mul(nrm, apothem));
  const R = L / (2 * Math.sin(Math.PI / n));
  const step = ((left ? 1 : -1) * 2 * Math.PI) / n;
  const a0 = Math.atan2(a[1] - center[1], a[0] - center[0]);
  const corners = Array.from({ length: n }, (_, k) => add(center, [R * Math.cos(a0 + k * step), R * Math.sin(a0 + k * step)]) as P);
  return { corners, center, R };
}

/**
 * A regular polygon on the edge `a`→`b`, built on the side of the pointer:
 * equal sides, corners on a construction circle about a new centre point.
 * `length` (typed) sizes the edge and locks as a dimension.
 */
export function polygonByEdge(s: Sketch, a: Click, b: Click | P, sides: number, o: { side?: P; length?: number; infer?: boolean } = {}): Shape {
  const pa = at(a);
  let pb = pick(b);
  if (o.length != null) pb = add(pa, mul(unit(sub(pb, pa)), o.length));
  const g = polygonEdgeCorners(pa, pb, sides, o.side);
  if (!g) return { error: Math.round(sides) < 3 ? "A polygon needs 3 sides or more." : "Click the other end of the edge." };
  const ed = new SketchEdit(s);
  const cid = ed.point(g.center);
  const keepB = o.length == null && !Array.isArray(b);
  const ids = g.corners.map((p, k) => (k === 0 ? ed.click(a) : k === 1 && keepB ? ed.click(b as Click) : ed.point(p)));
  const n = ids.length;
  const lines = ids.map((_, k) => ed.line(ids[k], ids[(k + 1) % n]));
  const circle = ed.circle(cid, g.R);
  for (let k = 1; k < n; k++) ed.add({ type: "equal", a: lines[0], b: lines[k] });
  for (const p of ids) ed.add({ type: "point_on_circle", p, circle });
  if (o.infer !== false) inferHV(ed, lines[0], pa, pb);
  if (o.length != null) ed.add({ type: "length", line: lines[0], d: o.length });
  return result(ed, [circle]);
}

