/**
 * Extend and Split, as pure edits of a Sketch.
 *
 * Extend runs the end of a line or arc nearest the click on to the first
 * curve it meets, and ties the new end to that curve (on-curve constraint),
 * so it stays there when either moves. An end shared with other curves is
 * left to them: the extended curve gets an end of its own. An elliptical
 * arc runs on round its ellipse. An open spline goes on along its end
 * tangent (Fusion's natural extension) and passes through the new end as a
 * point of its own: the old end stays a point of the spline. Any curve can
 * be the one met, ellipses and splines included.
 *
 * Split breaks a line or arc at a point. The first piece keeps the
 * entity's id and its constraints; the second follows it (collinear, or on
 * the same circle). Constraints whose meaning would change are rewritten:
 * a line's length becomes the distance between its old ends. A midpoint or
 * an equal length can't be kept and is reported.
 */
import { anyCurveOf, crossings as anyCrossings, type AnyCurve } from "../curves";
import { freeCurveOf, freeDeriv, freePointAt, fullEllipse, type FreeCurve } from "../curvesFree";
import { withRefs } from "../refs";
import { constraintRefs, entityPoints, measure, pointMap, type SConstraint, type SEntity, type Sketch } from "../sketchModel";
import { splineCurve, splinePolyline, type V2 } from "../spline";
import { meetAtEnd, onCurve } from "../trim";
import { add, dist, mul, sub, unit, type P } from "./build";
import { circleHits, curveOf, nearestOn, rayHits, type Curve } from "./curves";

const TAU = Math.PI * 2;

export interface ExtendPlan {
  entity: string;
  /** The end point that moves (or that the new end replaces). */
  end: string;
  /** Where it goes. */
  to: P;
  /** The curve it meets there. */
  target: string;
  /** The piece added, for the preview. */
  piece: P[];
  /** A spline: the new end is a point added past `end`, which stays on the curve. */
  append?: boolean;
}

/** `dropped`: dimensions that held the moved end where it was (a typed point's X and Y, the line's length). */
export type ExtendResult = { ok: true; sketch: Sketch; plan: ExtendPlan; dropped?: number } | { ok: false; error: string };

/** What Extend would do for a click at `near` on entity `id`. */
export function planExtend(s: Sketch, id: string, near: P): ExtendPlan | { error: string } {
  const P0 = pointMap(s);
  const e = s.entities.find((x) => x.id === id);
  if (!e) return { error: "Click near the end of a curve." };
  if (e.type === "elliptical_arc" || e.type === "spline") return planExtendFree(s, e, near);
  if (e.type === "circle" || e.type === "ellipse") return { error: `${e.type === "circle" ? "A circle" : "An ellipse"} has no end to extend.` };
  const k = curveOf(s, e, P0);
  if (!k) return { error: "Click near the end of a curve." };
  const others = s.entities.filter((x) => x.id !== id).map((x) => curveOf(s, x, P0)).filter((x): x is Curve => !!x);
  const freeOthers = s.entities.filter((x) => x.id !== id).map((x) => freeCurveOf(x, P0)).filter((x): x is FreeCurve => !!x);
  if (e.type === "line" && k.kind === "line") {
    const atEnd2 = dist(near, k.b) <= dist(near, k.a);
    const [from, to] = atEnd2 ? [k.a, k.b] : [k.b, k.a];
    const d = unit(sub(to, from));
    let best: { t: number; at: P; target: string } | null = null;
    for (const o of others) {
      for (const h of rayHits(to, d, o)) {
        if (h.t > 1e-6 && (!best || h.t < best.t)) best = { ...h, target: o.id };
      }
    }
    for (const h of freeRayHits(to, d, freeOthers)) if (h.t > 1e-6 && (!best || h.t < best.t)) best = h;
    if (!best) return { error: "Nothing lies ahead of that end to extend to." };
    return { entity: id, end: atEnd2 ? e.p2 : e.p1, to: best.at, target: best.target, piece: [to, best.at] };
  }
  if (e.type === "arc" && k.kind === "circle" && k.span) {
    const [a0, a1] = k.span;
    const pa: P = [k.c[0] + k.r * Math.cos(a0), k.c[1] + k.r * Math.sin(a0)];
    const pb: P = [k.c[0] + k.r * Math.cos(a1), k.c[1] + k.r * Math.sin(a1)];
    const atEnd = dist(near, pb) <= dist(near, pa);
    // The end runs on counter-clockwise; the start runs back clockwise.
    let best: { gap: number; angle: number; target: string } | null = null;
    const round: AnyCurve = { kind: "circle", id: "~extend", c: k.c, r: k.r };
    const hits = [
      ...others.map((o) => ({ id: o.id, angles: circleHits(k.c, k.r, o) })),
      ...freeOthers.map((o) => ({ id: o.id, angles: anyCrossings(round, o).map((x) => Math.atan2(x.at[1] - k.c[1], x.at[0] - k.c[0])) })),
    ];
    for (const o of hits) {
      for (const ang of o.angles) {
        let gap = atEnd ? ang - a1 : a0 - ang;
        while (gap <= 1e-9) gap += TAU;
        // Not past the other end (that would swallow the arc).
        if (gap >= TAU - (a1 - a0) - 1e-9) continue;
        if (!best || gap < best.gap) best = { gap, angle: ang, target: o.id };
      }
    }
    if (!best) return { error: "Nothing lies ahead of that end to extend to." };
    const piece: P[] = [];
    const n = Math.max(2, Math.ceil((best.gap / TAU) * 96));
    for (let i = 0; i <= n; i++) {
      const t = atEnd ? a1 + (best.gap * i) / n : a0 - (best.gap * i) / n;
      piece.push([k.c[0] + k.r * Math.cos(t), k.c[1] + k.r * Math.sin(t)]);
    }
    return { entity: id, end: atEnd ? e.end : e.start, to: piece[piece.length - 1], target: best.target, piece };
  }
  return { error: "Click near the end of a curve." };
}

/** Where the ray from `a` along unit `d` meets ellipses and splines: distance along it, the point, the curve. */
function freeRayHits(a: P, d: P, curves: readonly FreeCurve[]): { t: number; at: P; target: string }[] {
  const ray: AnyCurve = { kind: "line", id: "~ray", a, b: add(a, d) };
  return curves.flatMap((o) => anyCrossings(ray, o, { infiniteA: true }).map((x) => ({ t: x.ta, at: x.at as P, target: o.id })));
}

/** Extend for an elliptical arc (round its ellipse) or an open spline (along its end tangent). */
function planExtendFree(s: Sketch, e: Extract<SEntity, { type: "elliptical_arc" | "spline" }>, near: P): ExtendPlan | { error: string } {
  const P0 = pointMap(s);
  const k = freeCurveOf(e, P0);
  if (!k) return { error: "Click near the end of a curve." };
  const others = s.entities.filter((x) => x.id !== e.id).map((x) => anyCurveOf(x, P0)).filter((x): x is AnyCurve => !!x);
  if (k.kind === "ellipse" && e.type === "elliptical_arc") {
    const full = fullEllipse(k);
    const atEnd = dist(near, freePointAt(k, k.sweep)) <= dist(near, freePointAt(k, 0));
    let best: { gap: number; target: string } | null = null;
    for (const o of others)
      for (const x of anyCrossings(full, o)) {
        // The end runs on counter-clockwise; the start runs back clockwise, not past the other end.
        let gap = atEnd ? x.ta - k.sweep : -x.ta;
        while (gap <= 1e-9) gap += TAU;
        while (gap > TAU) gap -= TAU;
        if (gap >= TAU - k.sweep - 1e-9) continue;
        if (!best || gap < best.gap) best = { gap, target: o.id };
      }
    if (!best) return { error: "Nothing lies ahead of that end to extend to." };
    const n = Math.max(2, Math.ceil((best.gap / TAU) * 96));
    const piece = Array.from({ length: n + 1 }, (_, i) => freePointAt(k, atEnd ? k.sweep + (best!.gap * i) / n : -(best!.gap * i) / n) as P);
    return { entity: e.id, end: atEnd ? e.end : e.start, to: piece[piece.length - 1], target: best.target, piece };
  }
  if (e.type !== "spline" || k.kind !== "spline" || k.closed) return { error: "A closed spline has no end to extend." };
  const first = e.points[0], last = e.points[e.points.length - 1];
  const pa = freePointAt(k, 0) as P, pb = freePointAt(k, 1) as P;
  const atEnd = dist(near, pb) <= dist(near, pa);
  const end = atEnd ? last : first;
  // A tangency there holds where the spline ends; the end would move off it.
  const meets = (o: SEntity) => meetAtEnd(s, { type: "line", id: "~end", p1: end, p2: end }, o);
  for (const c of s.constraints) {
    if (c.type !== "tangent" || (c.a !== e.id && c.b !== e.id)) continue;
    const o = s.entities.find((x) => x.id === (c.a === e.id ? c.b : c.a));
    if (o && meets(o)) return { error: "That end is held tangent to another curve: remove the tangency to extend it." };
  }
  if (!e.interpolate && s.entities.some((x) => x.id !== e.id && entityPoints(x).includes(end)))
    return { error: "Other geometry joins that end, and a control-point spline would leave it behind: extend a spline through points, or detach the end first." };
  const tip = atEnd ? pb : pa;
  const t = freeDeriv(k, atEnd ? 1 : 0);
  const d = unit(atEnd ? t : mul(t, -1));
  let best: { t: number; at: P; target: string } | null = null;
  for (const o of others)
    for (const x of anyCrossings({ kind: "line", id: "~ray", a: tip, b: add(tip, d) }, o, { infiniteA: true }))
      if (x.ta > 1e-6 && (!best || x.ta < best.t)) best = { t: x.ta, at: x.at as P, target: o.id };
  if (!best) return { error: "Nothing lies ahead of that end to extend to." };
  // The preview: the spline through its points and the new end, from the old end on.
  const pts = e.points.map((id) => P0.get(id)!).map((p) => [p.x, p.y] as V2);
  const bs = splineCurve(atEnd ? [...pts, best.at] : [best.at, ...pts], e.degree ?? 3, e.interpolate ?? false);
  const piece: P[] = bs ? splinePolyline(bs, 0, 1, 16) : [tip, best.at];
  // Only the part beyond the old end.
  const from = piece.reduce((bi, p, i) => (dist(p, tip) < dist(piece[bi], tip) ? i : bi), 0);
  return { entity: e.id, end, to: best.at, target: best.target, piece: atEnd ? piece.slice(from) : piece.slice(0, from + 1), append: true };
}

/** Extends entity `id` at the end nearest `near` (see the module comment). */
export function extend(s: Sketch, id: string, near: P): ExtendResult {
  const plan = planExtend(s, id, near);
  if ("error" in plan) return { ok: false, error: plan.error };
  const target = s.entities.find((x) => x.id === plan.target)!;
  if (plan.append) {
    const nid = freshId(s, "p");
    const entities = s.entities.map((x) => (x.id === id && x.type === "spline" ? { ...x, points: x.points[0] === plan.end ? [nid, ...x.points] : [...x.points, nid] } : x));
    return { ok: true, sketch: { ...s, points: [...s.points, { id: nid, x: plan.to[0], y: plan.to[1] }], entities, constraints: [...s.constraints, onCurve(nid, target)] }, plan };
  }
  const shared = s.entities.some((x) => x.id !== id && entityUses(x, plan.end));
  const fixed = s.constraints.some((c) => c.type === "fix" && c.p === plan.end) || s.points.find((p) => p.id === plan.end)?.fixed;
  if (fixed) return { ok: false, error: "That end is fixed in place, so it can't move." };
  let points = s.points;
  let entities = s.entities;
  let end = plan.end;
  if (shared) {
    end = freshId(s, "p");
    points = [...points, { id: end, x: plan.to[0], y: plan.to[1] }];
    entities = entities.map((x) => (x.id === id ? replacePoint(x, plan.end, end) : x));
  } else {
    points = points.map((p) => (p.id === end ? { ...p, x: plan.to[0], y: plan.to[1] } : p));
  }
  // The end was typed (or dimensioned) where it was: what held it there and no longer holds goes, so
  // Extend replaces the end's place instead of fighting it; what still holds (an alignment) stays.
  let constraints = s.constraints;
  if (!shared) {
    const moved: Sketch = { ...s, points, entities };
    const owners = new Set(s.entities.filter((x) => entityUses(x, end)).map((x) => x.id));
    constraints = constraints.filter((c) => !(PLACING.has(c.type) && constraintRefs(c).some((r) => r === end || owners.has(r)) && !stillHolds(moved, c)));
  }
  const dropped = s.constraints.length - constraints.length;
  return { ok: true, sketch: { ...s, points, entities, constraints: [...constraints, onCurve(end, target)] }, plan, dropped };
}

/** Dimensions (and alignments) that place a point: the ones an extended end can outgrow. */
const PLACING = new Set<SConstraint["type"]>(["distance", "h_distance", "v_distance", "length", "angle"]);

/** Whether `c` is still true of `s` as drawn. */
function stillHolds(s: Sketch, c: SConstraint): boolean {
  const v = measure(withRefs(s), c);
  if (c.type === "angle") {
    const d = ((((v - c.deg) % 360) + 540) % 360) - 180;
    return Math.abs(d) < 1e-6 || Math.abs(Math.abs(d) - 180) < 1e-6;
  }
  const want = "d" in c && typeof c.d === "number" ? c.d : null;
  return want == null || Math.abs(Math.abs(v) - Math.abs(want)) <= 1e-6 * Math.max(1, Math.abs(want));
}

const entityUses = (e: SEntity, p: string) => entityPoints(e).includes(p);

function replacePoint(e: SEntity, from: string, to: string): SEntity {
  if (e.type === "line") return { ...e, p1: e.p1 === from ? to : e.p1, p2: e.p2 === from ? to : e.p2 };
  if (e.type === "arc" || e.type === "elliptical_arc") return { ...e, start: e.start === from ? to : e.start, end: e.end === from ? to : e.end };
  if (e.type === "spline") return { ...e, points: e.points.map((p) => (p === from ? to : p)) };
  return e;
}

function freshId(s: Sketch, prefix: string, taken: Set<string> = new Set()): string {
  const used = new Set([...s.points.map((p) => p.id), ...s.entities.map((e) => e.id), ...taken]);
  let i = 1;
  while (used.has(`${prefix}${i}`)) i++;
  return `${prefix}${i}`;
}

// ---------------------------------------------------------------- split

export interface SplitPlan {
  entity: string;
  at: P;
  /** A curve crossing there: the new point is tied to it. */
  crossing: string | null;
  /** A point already on the curve there (a line ending on it): the pieces meet at it, a T-junction. */
  point?: string | null;
}

/**
 * Where a split of entity `id` near `near` falls: at a crossing with another
 * curve within `snap` of the click, else at the nearest point of the entity.
 */
export function planSplit(s: Sketch, id: string, near: P, snap: number): SplitPlan | { error: string } {
  const P0 = pointMap(s);
  const e = s.entities.find((x) => x.id === id);
  if (!e) return { error: "Click a line or arc where it should break." };
  if (e.type === "circle") return { error: "A circle has no ends: trim it, or split an arc instead." };
  const k = curveOf(s, e, P0);
  if (!k) return { error: "Click a line or arc where it should break." };
  const base = nearestOn(k, near);
  let at = base.at;
  let crossing: string | null = null;
  let bestD = snap;
  for (const x of s.entities) {
    if (x.id === id) continue;
    const o = curveOf(s, x, P0);
    if (!o) continue;
    for (const p of crossings(k, o)) {
      const d = dist(p, near);
      if (d < bestD) {
        bestD = d;
        at = p;
        crossing = x.id;
      }
    }
  }
  // A point already lying on this curve near the click (held there by an on-curve constraint) becomes the joint.
  let point: string | null = null;
  for (const c of s.constraints) {
    const on = (c.type === "point_on_line" && c.line === id) || (c.type === "point_on_circle" && c.circle === id) ? c.p : null;
    const q = on ? P0.get(on) : undefined;
    if (!q || entityPoints(e).includes(on!)) continue;
    const d = dist([q.x, q.y], near);
    if (d < snap && d <= bestD + 1e-9) {
      bestD = d;
      at = [q.x, q.y];
      point = on;
      crossing = null;
    }
  }
  // Too close to an end: there is nothing to split off.
  const ends: P[] = k.kind === "line" ? [k.a, k.b] : (k.span ?? []).map((t): P => [k.c[0] + k.r * Math.cos(t), k.c[1] + k.r * Math.sin(t)]);
  const size = k.kind === "line" ? dist(k.a, k.b) : k.r;
  if (ends.some((q) => dist(q, at) < Math.max(1e-6, size * 1e-4))) return { error: "Click away from the ends: a split there leaves nothing to split off." };
  return { entity: id, at, crossing, point };
}

/** Where curves `a` and `b` cross, within both. */
export function crossings(a: Curve, b: Curve): P[] {
  if (a.kind === "line") {
    const d = sub(a.b, a.a);
    return rayHits(a.a, d, b).filter((h) => h.t >= -1e-9 && h.t <= 1 + 1e-9).map((h) => h.at);
  }
  return circleHits(a.c, a.r, b)
    .filter((t) => !a.span || onSpanOf(a.span, t))
    .map((t) => add(a.c, mul([Math.cos(t), Math.sin(t)], a.r)));
}

const onSpanOf = (span: [number, number], t: number) => {
  let u = t;
  while (u < span[0] - 1e-9) u += TAU;
  return u <= span[1] + 1e-9;
};

export type SplitResult = { ok: true; sketch: Sketch; second: string; point: string; dropped: string[] } | { ok: false; error: string };

/** Splits entity `id` at `plan.at` (see the module comment). */
export function split(s: Sketch, plan: SplitPlan): SplitResult {
  const e = s.entities.find((x) => x.id === plan.entity);
  if (!e || (e.type !== "line" && e.type !== "arc")) return { ok: false, error: "Click a line or arc where it should break." };
  const m = plan.point ?? freshId(s, "p");
  const second = freshId(s, e.type === "line" ? "l" : "a", new Set([m]));
  const points = plan.point ? s.points : [...s.points, { id: m, x: plan.at[0], y: plan.at[1] }];
  const dropped: string[] = [];
  let constraints: SConstraint[] = [];
  // An existing point that becomes the joint was held on the curve; as an end of both pieces it is on them already.
  const holds = (c: SConstraint) => !!plan.point && ((c.type === "point_on_line" && c.line === e.id) || (c.type === "point_on_circle" && c.circle === e.id)) && c.p === plan.point;
  const source = s.constraints.filter((c) => !holds(c));
  let entities: SEntity[];
  if (e.type === "line") {
    entities = s.entities.flatMap((x): SEntity[] => (x.id === e.id ? [{ ...e, p2: m }, { type: "line", id: second, p1: m, p2: e.p2 }] : [x]));
    let direction = false;
    for (const c of source) {
      if (!constraintRefs(c).includes(e.id)) {
        constraints.push(c);
        continue;
      }
      switch (c.type) {
        case "length":
          {
            // Keeps a typed expression and the label's place; drops the line it no longer measures.
            const { line: _line, ...rest } = c;
            void _line;
            constraints.push({ ...rest, type: "distance", a: e.p1, b: e.p2 });
          }
          break;
        case "midpoint":
          dropped.push("Midpoint");
          break;
        case "equal":
          dropped.push("Equal");
          break;
        case "horizontal":
        case "vertical":
          constraints.push(c, { type: c.type, line: second });
          direction = true;
          break;
        default:
          constraints.push(c);
      }
    }
    // The second piece stays in line with the first.
    if (!direction) constraints.push({ type: "parallel", a: e.id, b: second });
  } else {
    entities = s.entities.flatMap((x): SEntity[] => (x.id === e.id ? [{ ...e, end: m }, { type: "arc", id: second, center: e.center, start: m, end: e.end }] : [x]));
    constraints = [...source];
  }
  if (plan.crossing) {
    const x = s.entities.find((q) => q.id === plan.crossing);
    if (x) constraints.push(x.type === "line" ? { type: "point_on_line", p: m, line: x.id } : { type: "point_on_circle", p: m, circle: x.id });
  }
  return { ok: true, sketch: { ...s, points, entities, constraints }, second, point: m, dropped };
}
