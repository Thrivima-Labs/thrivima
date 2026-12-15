/**
 * Offset: a chain of lines and arcs, or a circle, copied at a distance and
 * tied to the original by one driving dimension, so editing the original or
 * the dimension moves the copy.
 *
 * gc-sketch has no line-to-line distance, so the copy is held by hidden
 * helpers (meta.ts), with exactly one equation per freedom (none redundant):
 *
 * - At a chain end, or where a line meets an arc tangentially, the new point
 *   sits on the original's normal: a hidden line from the old point to the
 *   new one, square to the line (or through the arc's centre), as long as
 *   the dimension. The first such line carries the dimension; the others
 *   are equal to it, unless an offset arc already sets their distance.
 * - At a corner between two lines, the offset lines touch a hidden circle
 *   about the old corner whose radius equals the dimension.
 * - An offset arc shares its original's centre.
 * - A closed chain of lines measures its first offset line from the first
 *   corner with a hidden foot point.
 *
 * Supported: chains whose arcs meet their neighbours tangentially (a
 * rectangle, a filleted rectangle, a slot, an open polyline), single arcs,
 * and circles. A sharp corner at an arc, or a closed chain of arcs only, is
 * refused with the reason.
 *
 * An ellipse, an elliptical arc or a spline offsets, as in Fusion, to a
 * spline through points of its true offset (a closed one for an ellipse or
 * a closed spline), close to within a thousandth of the curve's size. That
 * copy is not tied to the original: gc-sketch has no constraint that holds a
 * point on a curve's normal, so it is a plain spline the user can edit.
 */
import { anyCurveOf } from "../curves";
import { fitPiece, freeClosed, freeExtent, freeParamOf, freePointAt, freeDeriv, offsetFolds, offsetPoint, type FreeCurve } from "../curvesFree";
import { entityPoints, pointMap, type SConstraint, type SEntity, type Sketch } from "../sketchModel";
import { add, cross, dist, dot, mul, perp, SketchEdit, sub, unit, type P } from "./build";
import { hiddenIds } from "./meta";

/** One curve of a chain, in the chain's direction of travel. */
export interface ChainSeg {
  id: string;
  type: "line" | "arc";
  from: string;
  to: string;
}

export interface Chain {
  segs: ChainSeg[];
  closed: boolean;
}

/** `curve`: an ellipse, an elliptical arc or a spline, offset to a spline (see the module comment). */
export type OffsetSource = { kind: "chain"; chain: Chain } | { kind: "circle"; id: string } | { kind: "curve"; id: string };

const FREE = new Set<SEntity["type"]>(["ellipse", "elliptical_arc", "spline"]);

const TINY = 1e-9;

const ends = (e: SEntity): [string, string] | null => (e.type === "line" ? [e.p1, e.p2] : e.type === "arc" ? [e.start, e.end] : null);

/**
 * The chain through entity `id`: with `follow`, every line and arc joined
 * end to end with it where exactly two meet (as a profile is drawn);
 * otherwise `id` alone. A circle is its own source.
 */
export function offsetSource(s: Sketch, id: string, o: { follow?: boolean; construction?: ReadonlySet<string> } = {}): OffsetSource | { error: string } {
  const e = s.entities.find((x) => x.id === id);
  if (!e) return { error: "Point at a curve to offset." };
  if (e.type === "circle") return { kind: "circle", id };
  if (FREE.has(e.type)) return { kind: "curve", id };
  const hidden = hiddenIds(s);
  const isCons = (x: string) => !!o.construction?.has(x);
  // Lines and arcs of the same kind (profile or construction) as the one picked.
  const pool = s.entities.filter((x) => (x.type === "line" || x.type === "arc") && !hidden.has(x.id) && isCons(x.id) === isCons(id));
  const ids = o.follow ? connected(pool, id) : [id];
  return orderChain(s, ids);
}

/** Lines and arcs reachable from `id` through points where exactly two of them meet. */
function connected(pool: SEntity[], id: string): string[] {
  const at = new Map<string, string[]>();
  for (const e of pool) for (const p of ends(e) ?? []) at.set(p, [...(at.get(p) ?? []), e.id]);
  const byId = new Map(pool.map((e) => [e.id, e]));
  const seen = new Set([id]);
  const queue = [id];
  while (queue.length) {
    const cur = byId.get(queue.pop()!);
    if (!cur) continue;
    for (const p of ends(cur) ?? []) {
      const here = at.get(p) ?? [];
      if (here.length !== 2) continue;
      for (const n of here) if (!seen.has(n)) {
        seen.add(n);
        queue.push(n);
      }
    }
  }
  return [...seen];
}

/** `ids` (lines and arcs) as one chain in travel order, or why they are not one. */
export function orderChain(s: Sketch, ids: readonly string[]): OffsetSource | { error: string } {
  const ents = ids.map((id) => s.entities.find((e) => e.id === id)).filter((e): e is SEntity => !!e);
  if (ents.length === 1 && ents[0].type === "circle") return { kind: "circle", id: ents[0].id };
  if (ents.length === 1 && FREE.has(ents[0].type)) return { kind: "curve", id: ents[0].id };
  if (!ents.length || ents.some((e) => e.type === "circle" || FREE.has(e.type))) return { error: "Offset takes one circle, ellipse or spline, or lines and arcs joined end to end." };
  const at = new Map<string, SEntity[]>();
  for (const e of ents) for (const p of ends(e)!) at.set(p, [...(at.get(p) ?? []), e]);
  if ([...at.values()].some((l) => l.length > 2)) return { error: "The chain branches: pick lines and arcs that join end to end without a fork." };
  // Start at an open end when there is one.
  const startPoint = [...at.entries()].find(([, l]) => l.length === 1)?.[0] ?? ends(ents[0])![0];
  const segs: ChainSeg[] = [];
  const used = new Set<string>();
  let p = startPoint;
  for (;;) {
    const next = (at.get(p) ?? []).find((e) => !used.has(e.id));
    if (!next) break;
    used.add(next.id);
    const [a, b] = ends(next)!;
    const to = a === p ? b : a;
    segs.push({ id: next.id, type: next.type as "line" | "arc", from: p, to });
    p = to;
  }
  if (used.size !== ents.length) return { error: "Offset takes lines and arcs joined in one chain: these are not all connected." };
  return { kind: "chain", chain: { segs, closed: segs.length > 1 && p === startPoint } };
}

// ---------------------------------------------------------------- geometry

interface Joint {
  /** The original point. */
  v: string;
  kind: "normal" | "corner";
  /** Its offset position. */
  w: P;
  /** For a normal joint: the arc whose centre the normal passes through, or the line it is square to. */
  arc?: string;
  line?: string;
}

/** Unit tangent of a segment at a vertex, in travel direction. */
function tangentAt(s: Sketch, seg: ChainSeg, vertex: string, P0 = pointMap(s)): P {
  const e = s.entities.find((x) => x.id === seg.id)!;
  if (e.type === "line") {
    const a = P0.get(seg.from)!, b = P0.get(seg.to)!;
    return unit([b.x - a.x, b.y - a.y]);
  }
  if (e.type !== "arc") return [1, 0];
  const c = P0.get(e.center)!, v = P0.get(vertex)!;
  const ccwTangent = perp(unit([v.x - c.x, v.y - c.y]));
  // Travel from start to end runs counter-clockwise.
  return seg.from === e.start ? ccwTangent : mul(ccwTangent, -1);
}

const leftOf = (t: P): P => perp(t);

/**
 * Where each joint of `chain` goes for a signed offset `delta` (positive to
 * the left of the direction of travel), or why it can't.
 */
export function offsetJoints(s: Sketch, chain: Chain, delta: number): Joint[] | { error: string } {
  const P0 = pointMap(s);
  const segs = chain.segs;
  const n = segs.length;
  const out: Joint[] = [];
  const count = chain.closed ? n : n + 1;
  for (let j = 0; j < count; j++) {
    const before = chain.closed ? segs[(j - 1 + n) % n] : segs[j - 1];
    const after = chain.closed ? segs[j % n] : segs[j];
    const v = after ? after.from : before!.to;
    const pv = P0.get(v)!;
    const p: P = [pv.x, pv.y];
    const tb = before ? tangentAt(s, before, v, P0) : null;
    const ta = after ? tangentAt(s, after, v, P0) : null;
    const arcAt = [before, after].find((x) => x?.type === "arc");
    const arcEnt = arcAt ? (s.entities.find((x) => x.id === arcAt.id) as Extract<SEntity, { type: "arc" }>) : null;
    const smooth = !tb || !ta || (Math.abs(cross(tb, ta)) < 1e-6 && dot(tb, ta) > 0);
    if (smooth) {
      const t = (ta ?? tb)!;
      out.push({ v, kind: "normal", w: add(p, mul(leftOf(t), delta)), arc: arcEnt?.id, line: arcEnt ? undefined : (after ?? before)!.id });
      continue;
    }
    if (arcEnt) return { error: "The chain turns a sharp corner at an arc: offset follows smooth joins and corners between lines only." };
    // A corner between lines: where the two offset lines meet.
    const a1 = add(p, mul(leftOf(tb!), delta)), a2 = add(p, mul(leftOf(ta!), delta));
    const den = cross(tb!, ta!);
    const k = cross(sub(a2, a1), ta!) / den;
    out.push({ v, kind: "corner", w: add(a1, mul(tb!, k)) });
  }
  // An offset arc must keep a radius.
  for (const seg of segs) {
    if (seg.type !== "arc") continue;
    const e = s.entities.find((x) => x.id === seg.id) as Extract<SEntity, { type: "arc" }>;
    const c = P0.get(e.center)!, a = P0.get(e.start)!;
    const r = Math.hypot(a.x - c.x, a.y - c.y);
    // Travelling counter-clockwise, the left is the inside.
    const inward = (seg.from === e.start) === delta > 0;
    if (inward && Math.abs(delta) >= r - 1e-9) return { error: "Too far: an arc would shrink to nothing. Use a smaller distance, or the other side." };
  }
  return out;
}

/** The offset copy's curves, for the preview. */
export function offsetPreview(s: Sketch, src: OffsetSource, delta: number): P[][] | { error: string } {
  const P0 = pointMap(s);
  if (src.kind === "circle") {
    const e = s.entities.find((x) => x.id === src.id) as Extract<SEntity, { type: "circle" }>;
    const c = P0.get(e.center)!;
    const r = e.r + delta;
    if (!(r > TINY)) return { error: "Too far: the circle would shrink to nothing." };
    return [Array.from({ length: 97 }, (_, k) => [c.x + r * Math.cos((k / 96) * Math.PI * 2), c.y + r * Math.sin((k / 96) * Math.PI * 2)] as P)];
  }
  if (src.kind === "curve") {
    const c = freeOf(s, src.id);
    if (!c) return { error: "That curve can't be offset." };
    const left = leftDelta(c, delta);
    if (offsetFolds(c, left)) return { error: TOO_FAR_CURVE };
    const n = c.kind === "ellipse" ? 128 : 160;
    return [Array.from({ length: n + 1 }, (_, k) => offsetPoint(c, (freeExtent(c) * k) / n, left) as P)];
  }
  const joints = offsetJoints(s, src.chain, delta);
  if ("error" in joints) return joints;
  const out: P[][] = [];
  const n = src.chain.segs.length;
  src.chain.segs.forEach((seg, i) => {
    const wa = joints[i].w, wb = joints[src.chain.closed ? (i + 1) % n : i + 1].w;
    if (seg.type === "line") return out.push([wa, wb]);
    const e = s.entities.find((x) => x.id === seg.id) as Extract<SEntity, { type: "arc" }>;
    const c = P0.get(e.center)!;
    const cc: P = [c.x, c.y];
    const ccw = seg.from === e.start;
    const [p0, p1] = ccw ? [wa, wb] : [wb, wa];
    const r = dist(cc, p0);
    const a0 = Math.atan2(p0[1] - cc[1], p0[0] - cc[0]);
    let a1 = Math.atan2(p1[1] - cc[1], p1[0] - cc[0]);
    while (a1 <= a0 + 1e-12) a1 += Math.PI * 2;
    const m = Math.max(2, Math.ceil(((a1 - a0) / (Math.PI * 2)) * 96));
    out.push(Array.from({ length: m + 1 }, (_, k) => [cc[0] + r * Math.cos(a0 + ((a1 - a0) * k) / m), cc[1] + r * Math.sin(a0 + ((a1 - a0) * k) / m)] as P));
  });
  return out;
}

/** Signed offset of point `p` from the source: its distance, positive on the left of travel (outside for a circle). */
export function offsetAt(s: Sketch, src: OffsetSource, p: P): number {
  const P0 = pointMap(s);
  if (src.kind === "circle") {
    const e = s.entities.find((x) => x.id === src.id) as Extract<SEntity, { type: "circle" }>;
    const c = P0.get(e.center)!;
    return Math.hypot(p[0] - c.x, p[1] - c.y) - e.r;
  }
  if (src.kind === "curve") {
    const c = freeOf(s, src.id);
    if (!c) return 0;
    const t = freeParamOf(c, p);
    // Past an elliptical arc's sweep, its nearer end.
    const tt = c.kind === "ellipse" && !c.full && t > c.sweep ? (t - c.sweep < Math.PI * 2 - t ? c.sweep : 0) : t;
    const q = freePointAt(c, tt), d = freeDeriv(c, tt);
    const signed = Math.sign(cross(d, sub(p, q))) * dist(p, q);
    return leftDelta(c, signed);
  }
  let best = { d: Infinity, signed: 0 };
  for (const seg of src.chain.segs) {
    const e = s.entities.find((x) => x.id === seg.id)!;
    if (e.type === "line") {
      const a = P0.get(seg.from)!, b = P0.get(seg.to)!;
      const A: P = [a.x, a.y], d = sub([b.x, b.y], A);
      const L2 = dot(d, d);
      const t = L2 > 0 ? Math.max(0, Math.min(1, dot(sub(p, A), d) / L2)) : 0;
      const q = add(A, mul(d, t));
      const dd = dist(p, q);
      if (dd < best.d) best = { d: dd, signed: Math.sign(cross(d, sub(p, A))) * dd };
    } else if (e.type === "arc") {
      const c = P0.get(e.center)!, a = P0.get(e.start)!;
      const r = Math.hypot(a.x - c.x, a.y - c.y);
      const rr = Math.hypot(p[0] - c.x, p[1] - c.y);
      const dd = Math.abs(rr - r);
      // Counter-clockwise travel has the centre on its left.
      const ccw = seg.from === e.start;
      if (dd < best.d) best = { d: dd, signed: (rr < r) === ccw ? dd : -dd };
    }
  }
  return best.signed;
}

// ---------------------------------------------------------------- the edit

export interface OffsetOptions {
  /** The distance, greater than zero. */
  distance: number;
  /** +1 for the left of travel (outside a circle), -1 for the right. */
  side: 1 | -1;
  bothSides?: boolean;
  /** Entities that are construction: their copies are too. */
  construction?: ReadonlySet<string>;
  /** Keep this expression on the driving dimension (a variable). */
  expr?: string;
}

export type OffsetResult = { ok: true; sketch: Sketch; construction: string[]; made: string[]; dimension: number } | { ok: false; error: string };

export function offset(s: Sketch, src: OffsetSource, o: OffsetOptions): OffsetResult {
  if (!(o.distance > TINY)) return { ok: false, error: "Enter a distance greater than zero." };
  const ed = new SketchEdit(s);
  const cons: string[] = [];
  const made: string[] = [];
  let driver: string | null = null;
  const sides: (1 | -1)[] = o.bothSides ? [o.side, (-o.side) as 1 | -1] : [o.side];
  for (const side of sides) {
    const r: Part = src.kind === "circle" ? offsetCircle(ed, src.id, side * o.distance, driver, o) : src.kind === "curve" ? offsetCurve(ed, src.id, side * o.distance) : offsetChain(ed, src.chain, side * o.distance, driver, o);
    if ("error" in r) return { ok: false, error: r.error };
    driver ??= r.driver || null;
    made.push(...r.made);
    for (const id of r.made) if (r.copyOf.get(id) && o.construction?.has(r.copyOf.get(id)!)) cons.push(id);
  }
  const sketch = ed.done();
  const dimension = sketch.constraints.findIndex((c) => c.type === "length" && c.line === driver);
  return { ok: true, sketch, construction: cons, made, dimension };
}

/** `driver`: the dimension line the copies share; empty for a spline offset, which has none. */
type Part = { made: string[]; copyOf: Map<string, string>; driver: string } | { error: string };

const TOO_FAR_CURVE = "Too far: the curve bends tighter than that on this side, so its copy would fold over itself. Use a smaller distance, or the other side.";

const freeOf = (s: Sketch, id: string): FreeCurve | null => {
  const e = s.entities.find((x) => x.id === id);
  const c = e && FREE.has(e.type) ? anyCurveOf(e, pointMap(s)) : null;
  return c && (c.kind === "ellipse" || c.kind === "spline") ? c : null;
};

/** Offsets are signed outward for a closed curve (as for a circle) and to the left of travel for an open one; this gives the left-of-travel distance. */
const leftDelta = (c: FreeCurve, delta: number) => (freeClosed(c) && c.kind === "ellipse" ? -delta : delta);

/** The offset of an ellipse, elliptical arc or spline: a fit-point spline through points of its true offset. */
function offsetCurve(ed: SketchEdit, id: string, signed: number): Part {
  const c = freeOf(ed.snapshot(), id);
  if (!c) return { error: "That curve can't be offset." };
  const delta = leftDelta(c, signed);
  if (offsetFolds(c, delta)) return { error: TOO_FAR_CURVE };
  const ext = freeExtent(c);
  const at = (v: number) => offsetPoint(c, v, delta);
  const box = Array.from({ length: 33 }, (_, k) => at((ext * k) / 32));
  const xs = box.map((p) => p[0]), ys = box.map((p) => p[1]);
  const size = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const fit = fitPiece(at, 0, ext, [], { degree: 3, tol: Math.max(1e-6, size * 1e-3), start: 7, cap: 96 });
  const closed = freeClosed(c);
  // A closed copy ends on its first point.
  const ids = (closed ? fit.slice(0, -1) : fit).map((f) => ed.point(f.at));
  const copy = ed.entity({ type: "spline", id: "", points: closed ? [...ids, ids[0]] : ids, degree: 3, interpolate: true });
  return { made: [copy], copyOf: new Map([[copy, id]]), driver: "" };
}

const lengthDim = (line: string, d: number, expr?: string): SConstraint => (expr ? ({ type: "length", line, d, expr } as SConstraint) : { type: "length", line, d });

function offsetCircle(ed: SketchEdit, id: string, delta: number, driver: string | null, o: OffsetOptions): Part {
  const e = ed.entities.find((x) => x.id === id) as Extract<SEntity, { type: "circle" }>;
  const c = ed.at(e.center);
  const r = e.r + delta;
  if (!(r > TINY)) return { error: "Too far: the circle would shrink to nothing." };
  const copy = ed.circle(e.center, r);
  // Two hidden points on a level line through the centre, one on each circle: their distance is the offset.
  const pOld = ed.point([c[0] + e.r, c[1]]);
  const pNew = ed.point([c[0] + r, c[1]]);
  const gauge = ed.hiddenLine(pOld, pNew, [id, copy]);
  ed.add(
    { type: "point_on_circle", p: pOld, circle: id },
    { type: "point_on_circle", p: pNew, circle: copy },
    { type: "point_on_line", p: e.center, line: gauge },
    { type: "horizontal", line: gauge },
    driver ? { type: "equal", a: gauge, b: driver } : lengthDim(gauge, Math.abs(delta), o.expr),
  );
  return { made: [copy], copyOf: new Map([[copy, id]]), driver: driver ?? gauge };
}

function offsetChain(ed: SketchEdit, chain: Chain, delta: number, driverIn: string | null, o: OffsetOptions): Part {
  const s = ed.snapshot();
  const joints = offsetJoints(s, chain, delta);
  if ("error" in joints) return joints;
  const segs = chain.segs;
  const n = segs.length;
  if (chain.closed && segs.every((x) => x.type === "arc")) return { error: "A closed chain of arcs only can't be offset yet: offset a circle, or include a line." };
  const wid = joints.map((j) => ed.point(j.w));
  const jointAfter = (i: number) => (chain.closed ? (i + 1) % n : i + 1);
  const copyOf = new Map<string, string>();
  const copies: string[] = [];
  segs.forEach((seg, i) => {
    const e = ed.entities.find((x) => x.id === seg.id)!;
    const a = wid[i], b = wid[jointAfter(i)];
    let id: string;
    if (e.type === "line") id = seg.from === e.p1 ? ed.line(a, b) : ed.line(b, a);
    else if (e.type === "arc") id = seg.from === e.start ? ed.arc(e.center, a, b) : ed.arc(e.center, b, a);
    else return;
    copies.push(id);
    copyOf.set(id, seg.id);
  });

  let driver = driverIn;
  let kRef: string | null = null;
  const owners = (extra: string[]) => [...copies, ...extra];

  // An offset arc's two ends share one radius, so along a run of arcs only
  // the first joint needs a distance of its own; the arcs carry it on. In a
  // closed chain the run after a line starts there (a chain of arcs only was
  // refused above).
  const fromArc = new Set<number>();
  joints.forEach((_, j) => {
    const before = chain.closed ? segs[(j - 1 + n) % n] : segs[j - 1];
    if (before?.type === "arc") fromArc.add(j);
  });

  // Lines between two corners measure their distance with corner circles, whose radius one circle ties to the dimension.
  const needsCircle = segs.some((seg, i) => seg.type === "line" && joints[i].kind === "corner" && joints[jointAfter(i)].kind === "corner");
  joints.forEach((j, i) => {
    if (j.kind !== "normal") return;
    const normal = ed.hiddenLine(j.v, wid[i], owners([]));
    if (j.arc) {
      const arc = ed.entities.find((x) => x.id === j.arc) as Extract<SEntity, { type: "arc" }>;
      ed.add({ type: "point_on_line", p: arc.center, line: normal });
    } else ed.add({ type: "perpendicular", a: normal, b: j.line! });
    if (fromArc.has(i)) return;
    if (!driver) {
      driver = normal;
      ed.add(lengthDim(normal, Math.abs(delta), o.expr));
    } else ed.add({ type: "equal", a: normal, b: driver });
    // The corner circles' radius follows the first measured joint.
    if (!kRef && needsCircle) {
      kRef = ed.hiddenCircle(j.v, Math.abs(delta), owners([]));
      ed.add({ type: "point_on_circle", p: wid[i], circle: kRef });
    }
  });

  // A closed chain of lines: the first corner measures the first offset line through a hidden foot.
  let footLine: string | null = null;
  if (!joints.some((j) => j.kind === "normal")) {
    const first = copies[0];
    const v0 = joints[0].v;
    const pv = ed.at(v0);
    const wa = joints[0].w, wb = joints[1 % joints.length].w;
    const d = sub(wb, wa);
    const t = dot(sub(pv, wa), d) / dot(d, d);
    const foot = ed.point(add(wa, mul(d, t)));
    const gauge = ed.hiddenLine(v0, foot, owners([]));
    kRef = ed.hiddenCircle(v0, Math.abs(delta), owners([]));
    ed.add(
      { type: "point_on_line", p: foot, line: first },
      { type: "perpendicular", a: gauge, b: first },
      { type: "point_on_circle", p: foot, circle: kRef },
      driver ? { type: "equal", a: gauge, b: driver } : lengthDim(gauge, Math.abs(delta), o.expr),
    );
    driver ??= gauge;
    footLine = first;
  }

  // An offset line with a corner end keeps its original's direction (one
  // equation, with no second solution to jump to); between two corners it
  // also touches the hidden circle about its first corner, which sets its
  // distance. The first line of a closed chain has the foot for that.
  segs.forEach((seg, i) => {
    if (seg.type !== "line") return;
    const copy = copies[i];
    const a = i, b = jointAfter(i);
    const corners = [a, b].filter((j) => joints[j].kind === "corner");
    if (!corners.length) return;
    ed.add({ type: "parallel", a: copy, b: seg.id, internal: true } as SConstraint);
    if (corners.length < 2 || copy === footLine) return;
    const v = joints[a].v;
    const k = ed.hiddenCircle(v, Math.abs(delta), owners([]));
    ed.add({ type: "equal", a: k, b: kRef! }, { type: "tangent", a: copy, b: k });
  });
  // Every helper serves all the copies: they live and go together.
  for (const h of ed.madeHelpers) ed.own(h, copies);
  return { made: copies, copyOf, driver: driver! };
}

/** The points of an offset's copies (for tests). */
export const pointsOf = (s: Sketch, ids: string[]) => s.entities.filter((e) => ids.includes(e.id)).flatMap(entityPoints);
