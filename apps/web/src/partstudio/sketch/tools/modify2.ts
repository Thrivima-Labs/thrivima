/**
 * Modify and construct tools added on feat/sketch-depth, as pure edits of a
 * Sketch (one undo step each), with measured outcomes for the UI and MCP:
 *
 * - spline edits: insert a point, remove a point, reverse direction (the
 *   shape change is measured: the largest distance between the old curve
 *   and the new one, in mm);
 * - point divide: N equal pieces along a curve; on a line, arc or circle the
 *   points are held equally spaced by equal hidden chords (they follow the
 *   curve), on an ellipse or spline they sit at equal arc length, each on it;
 * - loose ends: the open ends of the visible profile, and a tie-all that
 *   joins pairs closer than a tolerance (coincident) or lands an end on a
 *   curve it nearly touches (point on curve);
 * - break offset: detaches an offset copy from its original (the offset
 *   dimension and its hidden links go; the copy keeps its shape: its sides'
 *   parallels, and the tangency where an arc meets a line);
 * - intersect: two curves cut (or extended) to meet, keeping the side of each
 *   that was picked;
 * - move, rotate, scale a selection, and copy, cut and paste.
 */
import { anyCurveOf } from "../curves";
import { constraintRefs, entityEnds, entityPoints, pointMap, pruneConstraints, type SConstraint, type SEntity, type Sketch } from "../sketchModel";
import { splineCurve, splinePoint, type V2 } from "../spline";
import { add, cross, dist, dot, mul, rotate, sub, unit, SketchEdit, type P } from "./build";
import { deviation } from "./curveMeasure";
import { helpersOf, hiddenIds, withMeta, type Helper } from "./meta";
import { tangentJoint } from "./tangency";
import { mergePoint } from "../weld";
import { REF_ORIGIN } from "../refs";

export type EditResult = { ok: true; sketch: Sketch; made: string[]; note?: string; measured?: Record<string, number> } | { ok: false; error: string };

const TINY = 1e-9;
const xyOf = (s: Sketch) => {
  const P0 = pointMap(s);
  return (id: string): P => {
    const q = P0.get(id);
    if (!q) throw new Error(`no point ${id}`);
    return [q.x, q.y];
  };
};

/** Removes entities, the points only they used, and every constraint that loses a reference. */
export function removeEntities(s: Sketch, ids: readonly string[]): Sketch {
  const gone = new Set(ids);
  const entities = s.entities.filter((e) => !gone.has(e.id));
  const used = new Set(entities.flatMap(entityPoints));
  const own = new Set(s.entities.filter((e) => gone.has(e.id)).flatMap(entityPoints));
  const points = s.points.filter((p) => used.has(p.id) || !own.has(p.id));
  return pruneConstraints(withMeta({ ...s, points, entities }, { helpers: helpersOf(s).filter((h) => !gone.has(h.id)) }));
}

// ---------------------------------------------------------------- splines

const splineOf = (s: Sketch, id: string) => {
  const e = s.entities.find((x) => x.id === id);
  return e?.type === "spline" ? e : null;
};

function curveSamples(s: Sketch, e: Extract<SEntity, { type: "spline" }>): (u: number) => P {
  const at = xyOf(s);
  const bs = splineCurve(e.points.map(at) as V2[], e.degree ?? 3, !!e.interpolate);
  return (u) => (bs ? (splinePoint(bs, u) as P) : [NaN, NaN]);
}

/** How far the spline `id` moved between `a` and `b`: the old curve's largest distance from the new one. */
function shapeChange(a: Sketch, b: Sketch, id: string): number {
  const ea = splineOf(a, id), eb = splineOf(b, id);
  if (!ea || !eb) return 0;
  const at = xyOf(b);
  return deviation(curveSamples(a, ea), 0, 1, eb.points.map(at), !!eb.interpolate, eb.degree ?? 3, 200);
}

/**
 * A new point on spline `id` near `near`: on a fit-point spline it goes on
 * the curve between the fit points it falls between; on a control-point
 * spline it splits the nearest leg of the control polygon.
 */
export function insertSplinePoint(s: Sketch, id: string, near: P): EditResult {
  const e = splineOf(s, id);
  if (!e) return { ok: false, error: "Pick a spline." };
  const at = xyOf(s);
  const pts = e.points.map(at);
  const ed = new SketchEdit(s);
  let index: number, where: P;
  if (e.interpolate) {
    const f = curveSamples(s, e);
    // Nearest parameter by sampling, then the fit points either side of it (by chord-length position).
    let bu = 0, bd = Infinity;
    for (let i = 0; i <= 400; i++) {
      const d = dist(f(i / 400), near);
      if (d < bd) [bd, bu] = [d, i / 400];
    }
    where = f(bu);
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.sqrt(dist(pts[i - 1], pts[i])));
    const total = cum[cum.length - 1] || 1;
    const u = cum.map((c) => c / total);
    index = 1;
    while (index < pts.length - 1 && u[index] < bu) index++;
  } else {
    let best = Infinity;
    index = 1;
    where = pts[0];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const d2 = sub(b, a);
      const t = Math.max(0, Math.min(1, dot(sub(near, a), d2) / Math.max(dot(d2, d2), TINY)));
      const q = add(a, mul(d2, t));
      if (dist(q, near) < best) [best, index, where] = [dist(q, near), i, q];
    }
  }
  if (dist(where, pts[index - 1]) < 1e-6 || dist(where, pts[index]) < 1e-6) return { ok: false, error: "There is a point there already: pick between two points." };
  const pid = ed.point(where);
  ed.entities = ed.entities.map((x) => (x.id === id && x.type === "spline" ? { ...x, points: [...x.points.slice(0, index), pid, ...x.points.slice(index)] } : x));
  const next = ed.done();
  const moved = shapeChange(s, next, id);
  return { ok: true, sketch: next, made: [pid], measured: { shape_change_mm: moved, points: e.points.length + 1 }, note: e.interpolate ? `The curve now passes through the new point; elsewhere it moved by up to ${moved.toFixed(4)} mm.` : `The new control point shifts the curve by up to ${moved.toFixed(4)} mm.` };
}

/** Removes point `pid` from spline `id` (not an end); the point goes too unless something else uses it. */
export function removeSplinePoint(s: Sketch, id: string, pid: string): EditResult {
  const e = splineOf(s, id);
  if (!e) return { ok: false, error: "Pick a spline." };
  const closed = e.points.length > 2 && e.points[0] === e.points[e.points.length - 1];
  const k = e.points.indexOf(pid);
  if (k < 0) return { ok: false, error: "That point is not on this spline." };
  if (k === 0 || k === e.points.length - 1) return { ok: false, error: closed ? "That is where the closed spline starts: remove another point." : "An end of the spline cannot be removed: trim the spline instead." };
  const least = closed ? 4 : e.interpolate ? 2 : 3;
  if (e.points.length - 1 < least) return { ok: false, error: `The spline needs at least ${least} points.` };
  const entities = s.entities.map((x) => (x.id === id && x.type === "spline" ? { ...x, points: x.points.filter((_q, i) => i !== k) } : x));
  const usedElsewhere = entities.some((x) => entityPoints(x).includes(pid));
  const points = usedElsewhere ? s.points : s.points.filter((p) => p.id !== pid);
  const next = pruneConstraints({ ...s, points, entities });
  const moved = shapeChange(s, next, id);
  return { ok: true, sketch: next, made: [], measured: { shape_change_mm: moved, points: e.points.length - 1 }, note: `The curve moved by up to ${moved.toFixed(4)} mm.` };
}

/** Runs spline `id` the other way: the same curve, its start and end swapped. */
export function reverseSpline(s: Sketch, id: string): EditResult {
  const e = splineOf(s, id);
  if (!e) return { ok: false, error: "Pick a spline." };
  const entities = s.entities.map((x) => (x.id === id && x.type === "spline" ? { ...x, points: [...x.points].reverse() } : x));
  const next = { ...s, entities };
  return { ok: true, sketch: next, made: [], measured: { shape_change_mm: shapeChange(s, next, id) }, note: "Its start is now where its end was." };
}

// ---------------------------------------------------------------- point divide

/** `n` equal pieces along curve `id`: n − 1 points (n points round a circle or ellipse). */
export function divideCurve(s: Sketch, id: string, n: number): EditResult {
  const e = s.entities.find((x) => x.id === id);
  if (!e) return { ok: false, error: "Pick a curve." };
  const count = Math.round(n);
  if (!(count >= 2 && count <= 200)) return { ok: false, error: "Divide into 2 to 200 pieces." };
  const at = xyOf(s);
  const ed = new SketchEdit(s);
  const made: string[] = [];
  if (e.type === "line" || e.type === "arc" || e.type === "circle") {
    let chain: string[];
    if (e.type === "line") {
      const a = at(e.p1), b = at(e.p2);
      const mids = Array.from({ length: count - 1 }, (_, k) => ed.point(add(a, mul(sub(b, a), (k + 1) / count))));
      for (const p of mids) ed.add({ type: "point_on_line", p, line: id });
      chain = [e.p1, ...mids, e.p2];
      made.push(...mids);
    } else {
      const c = at(e.center);
      const r = e.type === "circle" ? e.r : dist(c, at(e.start));
      const a0 = e.type === "circle" ? 0 : Math.atan2(at(e.start)[1] - c[1], at(e.start)[0] - c[0]);
      let sweep = 2 * Math.PI;
      if (e.type === "arc") {
        const a1 = Math.atan2(at(e.end)[1] - c[1], at(e.end)[0] - c[0]);
        sweep = (((a1 - a0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI;
      }
      const inner = e.type === "circle" ? count : count - 1;
      const mids = Array.from({ length: inner }, (_, k) => ed.point(add(c, [r * Math.cos(a0 + (sweep * (k + (e.type === "circle" ? 0 : 1))) / count), r * Math.sin(a0 + (sweep * (k + (e.type === "circle" ? 0 : 1))) / count)])));
      for (const p of mids) ed.add({ type: "point_on_circle", p, circle: id });
      chain = e.type === "circle" ? [...mids, mids[0]] : [e.start, ...mids, e.end];
      made.push(...mids);
    }
    // Equal hidden chords between neighbours keep the pieces equal as the curve changes.
    const chords = chain.slice(1).map((p, k) => ed.hiddenLine(chain[k], p, [id, ...made]));
    for (let k = 1; k < chords.length; k++) ed.add({ type: "equal", a: chords[0], b: chords[k] });
    return { ok: true, sketch: ed.done(), made, measured: { points: made.length, pieces: count }, note: `${made.length} points held equally spaced along it.` };
  }
  const c = anyCurveOf(e, pointMap(s));
  if (!c || (c.kind !== "spline" && c.kind !== "ellipse")) return { ok: false, error: "That curve cannot be divided." };
  // Equal arc length: a dense polyline, then points at k/n of its length, each held on the curve.
  const poly = curvePolyline(s, e);
  const cum = [0];
  for (let i = 1; i < poly.length; i++) cum.push(cum[i - 1] + dist(poly[i - 1], poly[i]));
  const L = cum[cum.length - 1];
  const closed = e.type === "ellipse" || (e.type === "spline" && e.points[0] === e.points[e.points.length - 1]);
  const ks = closed ? Array.from({ length: count }, (_, k) => k) : Array.from({ length: count - 1 }, (_, k) => k + 1);
  for (const k of ks) {
    const target = (L * k) / count;
    let j = 1;
    while (j < cum.length - 1 && cum[j] < target) j++;
    const t = (target - cum[j - 1]) / Math.max(cum[j] - cum[j - 1], TINY);
    const p = ed.point(add(poly[j - 1], mul(sub(poly[j], poly[j - 1]), t)));
    ed.add({ type: "point_on_curve", p, curve: id });
    made.push(p);
  }
  return { ok: true, sketch: ed.done(), made, measured: { points: made.length, pieces: count, length_mm: L }, note: `${made.length} points at equal arc length (${(L / count).toFixed(3)} mm apart along it), each held on the curve and free to slide.` };
}

function curvePolyline(s: Sketch, e: SEntity): P[] {
  const P0 = pointMap(s);
  const c = anyCurveOf(e, P0);
  if (!c) return [];
  const out: P[] = [];
  const N = 2000;
  if (c.kind === "spline") {
    for (let i = 0; i <= N; i++) out.push(splinePoint(c.bs, i / N) as P);
  } else if (c.kind === "ellipse") {
    const b: P = [-c.a[1] * c.k, c.a[0] * c.k];
    for (let i = 0; i <= N; i++) {
      const t = c.t0 + (c.sweep * i) / N;
      out.push(add(c.c, add(mul(c.a, Math.cos(t)), mul(b, Math.sin(t)))));
    }
  }
  return out;
}

// ---------------------------------------------------------------- loose ends

export interface LooseEnd {
  point: string;
  entity: string;
  at: P;
  /** The nearest other loose end, and how far. */
  nearest: { point: string; gap: number } | null;
}

/** Open ends of the visible profile: an end point no other drawn curve ends at, joins or holds. */
export function looseEnds(s: Sketch, construction: Iterable<string> = []): LooseEnd[] {
  const skip = new Set([...construction, ...hiddenIds(s)]);
  const drawn = s.entities.filter((e) => !skip.has(e.id));
  const at = xyOf(s);
  // Points joined by coincident constraints count as one.
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) && parent.get(r) !== r) r = parent.get(r)!;
    return r;
  };
  for (const k of s.constraints) if (k.type === "coincident") parent.set(find(k.a), find(k.b));
  const ends = new Map<string, { point: string; entity: string }[]>();
  for (const e of drawn) {
    if (e.type === "spline" && e.points.length > 2 && e.points[0] === e.points[e.points.length - 1]) continue;
    for (const p of entityEnds(e)) {
      const key = find(p);
      ends.set(key, [...(ends.get(key) ?? []), { point: p, entity: e.id }]);
    }
  }
  // An end held on another drawn curve (point on line/circle/curve, midpoint) is joined too.
  const heldOn = new Set<string>();
  const drawnIds = new Set(drawn.map((e) => e.id));
  for (const k of s.constraints) {
    if ((k.type === "point_on_line" || k.type === "midpoint") && drawnIds.has(k.line)) heldOn.add(find(k.p));
    if (k.type === "point_on_circle" && drawnIds.has(k.circle)) heldOn.add(find(k.p));
    if (k.type === "point_on_curve" && drawnIds.has(k.curve)) heldOn.add(find(k.p));
  }
  const loose = [...ends.entries()].filter(([key, list]) => list.length === 1 && !heldOn.has(key)).map(([, list]) => list[0]);
  return loose.map((l) => {
    let nearest: LooseEnd["nearest"] = null;
    for (const o of loose) {
      if (o.point === l.point) continue;
      const g = dist(at(l.point), at(o.point));
      if (!nearest || g < nearest.gap) nearest = { point: o.point, gap: g };
    }
    return { point: l.point, entity: l.entity, at: at(l.point), nearest };
  });
}

/**
 * The loose ends of outlines left open: ends of curves whose other end joins another curve. A lone line
 * (an axis, a path, a helper) has both ends loose and is not counted; a typed chain cut off partway is
 * (usability run: such a chain stayed open with only a small hint, and its region was missing).
 */
export function openChainEnds(s: Sketch, construction: Iterable<string> = []): LooseEnd[] {
  const loose = looseEnds(s, construction);
  const perEntity = new Map<string, number>();
  for (const l of loose) perEntity.set(l.entity, (perEntity.get(l.entity) ?? 0) + 1);
  return loose.filter((l) => perEntity.get(l.entity) === 1);
}

/**
 * Ties every loose end within `tol` mm: pairs of ends become coincident
 * (closest pairs first); an end left over that lies within `tol` of another
 * drawn curve is held on it. Says how many were tied, how many remain and
 * the largest gap closed.
 */
export function tieLooseEnds(s: Sketch, construction: Iterable<string>, tol: number, solve?: (s: Sketch) => { status: string } | null): EditResult {
  if (!(tol > 0)) return { ok: false, error: "The tolerance must be greater than zero." };
  const cons = [...construction];
  const ends = looseEnds(s, cons);
  const pairs: { a: string; b: string; gap: number }[] = [];
  for (let i = 0; i < ends.length; i++)
    for (let j = i + 1; j < ends.length; j++) {
      const g = dist(ends[i].at, ends[j].at);
      if (g <= tol && ends[i].entity !== ends[j].entity) pairs.push({ a: ends[i].point, b: ends[j].point, gap: g });
    }
  pairs.sort((x, y) => x.gap - y.gap);
  const used = new Set<string>();
  const add: SConstraint[] = [];
  let widest = 0;
  // With the solver, each pair is joined on its own and kept only if the sketch still solves, so
  // one pair that can't be joined no longer stops all the others (it is named in the note instead).
  let cur = s;
  const refused: string[] = [];
  const conflicts = (x: Sketch) => solve?.(x)?.status === "conflicting";
  for (const p of pairs) {
    if (used.has(p.a) || used.has(p.b)) continue;
    if (solve) {
      const joined = joinEnds(cur, p.a, p.b, conflicts);
      if (!joined) {
        const at = ends.find((x) => x.point === p.a)?.at;
        refused.push(at ? `at ${+at[0].toFixed(3)}, ${+at[1].toFixed(3)}` : p.a);
        continue;
      }
      cur = joined;
    } else add.push({ type: "coincident", a: p.a, b: p.b });
    used.add(p.a);
    used.add(p.b);
    widest = Math.max(widest, p.gap);
  }
  if (solve) s = cur;
  // Ends near another curve's middle: held on it.
  const skip = new Set([...cons, ...hiddenIds(s)]);
  const P0 = pointMap(s);
  let onCurve = 0;
  for (const e of ends) {
    if (used.has(e.point) || !s.points.some((q) => q.id === e.point)) continue;
    let best: { id: string; d: number; type: SEntity["type"] } | null = null;
    for (const x of s.entities) {
      if (skip.has(x.id) || x.id === e.entity || entityPoints(x).includes(e.point)) continue;
      const c = anyCurveOf(x, P0);
      if (!c) continue;
      const d = distToCurve(c, e.at);
      if (d <= tol && (!best || d < best.d)) best = { id: x.id, d, type: x.type };
    }
    if (best) {
      used.add(e.point);
      onCurve++;
      widest = Math.max(widest, best.d);
      add.push(best.type === "line" ? { type: "point_on_line", p: e.point, line: best.id } : best.type === "circle" || best.type === "arc" ? { type: "point_on_circle", p: e.point, circle: best.id } : { type: "point_on_curve", p: e.point, curve: best.id });
    }
  }
  let next = { ...s, constraints: [...s.constraints, ...add] };
  // An end held on a curve that the solver can't accept is left loose, as a refused pair is.
  if (solve && onCurve && conflicts(next)) {
    next = s;
    used.forEach((id) => add.some((k) => "p" in k && k.p === id) && used.delete(id));
    onCurve = 0;
  }
  const remaining = looseEnds(next, cons).length;
  const why = refused.length
    ? ` ${refused.length} pair${refused.length === 1 ? "" : "s"} (${refused.slice(0, 4).join("; ")}${refused.length > 4 ? "; …" : ""}) can't be joined: dimensions or fixes hold both ends apart. Delete one, then tie again.`
    : "";
  return {
    ok: true,
    sketch: next,
    made: [],
    measured: { found: ends.length, tied: used.size, joined_pairs: used.size / 2 - onCurve / 2, held_on_curve: onCurve, refused_pairs: refused.length, remaining, largest_gap_mm: widest },
    note: used.size ? `Tied ${used.size} of ${ends.length} loose ends (largest gap ${widest.toFixed(4)} mm); ${remaining} remain.${why}` : `No loose ends tied (${ends.length} found within reach: ${tol} mm).${why}`,
  };
}

/** Pin constraints that hold one point in place on its own: a fix, or a distance from the origin. */
const pinsOf = (s: Sketch, p: string) =>
  s.constraints.filter((k) => (k.type === "fix" && k.p === p) || ((k.type === "h_distance" || k.type === "v_distance" || k.type === "distance") && ((k.a === p && k.b === REF_ORIGIN) || (k.b === p && k.a === REF_ORIGIN))));

/**
 * Joins ends `a` and `b`: first as a coincidence; if that conflicts (both are
 * pinned a hair apart), `b` merges into `a` without its own pins, so `a`'s
 * place wins. Null when neither solves.
 */
function joinEnds(s: Sketch, a: string, b: string, conflicts: (s: Sketch) => boolean): Sketch | null {
  const tied: Sketch = { ...s, constraints: [...s.constraints, { type: "coincident", a, b }] };
  if (!conflicts(tied)) return tied;
  // Merge one end into the other, dropping the pins of the one that moves. Try both ways: when
  // only one end can move (the other lies on a fixed arc), merging the wrong way still conflicts.
  for (const [from, into] of [[b, a], [a, b]] as const) {
    const dropped = new Set(pinsOf(s, from));
    const merged = mergePoint({ ...s, constraints: s.constraints.filter((k) => !dropped.has(k)) }, from, into);
    if (!conflicts(merged)) return merged;
  }
  return null;
}

function distToCurve(c: NonNullable<ReturnType<typeof anyCurveOf>>, p: P): number {
  if (c.kind === "line") {
    const d = sub(c.b, c.a);
    const t = Math.max(0, Math.min(1, dot(sub(p, c.a), d) / Math.max(dot(d, d), TINY)));
    return dist(add(c.a, mul(d, t)), p);
  }
  if (c.kind === "circle") return Math.abs(dist(p, c.c) - c.r);
  if (c.kind === "arc") {
    const ang = Math.atan2(p[1] - c.c[1], p[0] - c.c[0]);
    const rel = (((ang - c.a0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    if (rel <= c.sweep + 1e-12) return Math.abs(dist(p, c.c) - c.r);
    const e0: P = add(c.c, [c.r * Math.cos(c.a0), c.r * Math.sin(c.a0)]);
    const e1: P = add(c.c, [c.r * Math.cos(c.a0 + c.sweep), c.r * Math.sin(c.a0 + c.sweep)]);
    return Math.min(dist(p, e0), dist(p, e1));
  }
  let best = Infinity;
  if (c.kind === "spline") for (let i = 0; i <= 400; i++) best = Math.min(best, dist(splinePoint(c.bs, i / 400) as P, p));
  else {
    const b: P = [-c.a[1] * c.k, c.a[0] * c.k];
    for (let i = 0; i <= 400; i++) {
      const t = c.t0 + (c.sweep * i) / 400;
      best = Math.min(best, dist(add(c.c, add(mul(c.a, Math.cos(t)), mul(b, Math.sin(t)))), p));
    }
  }
  return best;
}

// ---------------------------------------------------------------- break offset

/**
 * Detaches offset copies (any of `ids`, an offset's entities) from their
 * original: the hidden helpers that tie them and the offset dimension go, an
 * arc's shared centre becomes its own point, and each copy line keeps its
 * direction relative to its neighbours through the parallels it had. Where an
 * arc met a line tangentially it still does.
 */
export function breakOffset(s: Sketch, ids: readonly string[]): EditResult {
  const copies = new Set(ids.filter((id) => s.entities.some((e) => e.id === id)));
  if (!copies.size) return { ok: false, error: "Pick an offset copy." };
  const helpers = helpersOf(s);
  const hidden = hiddenIds(s);
  // An offset's links are the helpers serving its copies that reach geometry outside their
  // owners: a normal from one of the original's points, a circle about its corner, a gauge
  // whose private points sit on the original circle. A shape's own helper (a rounded
  // corner's tangency) touches only its owners. The copy side of an offset's parallel is `a`.
  const isTie = (h: Helper) => {
    const e = s.entities.find((x) => x.id === h.id);
    if (!e) return false;
    const owners = new Set(h.owners);
    const ownerPts = new Set(s.entities.filter((x) => owners.has(x.id)).flatMap(entityPoints));
    const usedByOthers = (p: string) => s.entities.some((x) => x.id !== h.id && !hidden.has(x.id) && entityPoints(x).includes(p));
    const hp = entityPoints(e);
    if (hp.some((p) => usedByOthers(p) && !ownerPts.has(p))) return true;
    const priv = new Set(hp.filter((p) => !usedByOthers(p)));
    return s.constraints.some((k) => {
      const refs = constraintRefs(k);
      if (!refs.some((r) => r === h.id || priv.has(r))) return false;
      return refs.some((r) => r !== h.id && !priv.has(r) && !owners.has(r) && !ownerPts.has(r) && !hidden.has(r));
    });
  };
  // A circle's offset shares its centre and is measured by a gauge both circles own: owners that
  // mix the pick with geometry outside it are a link too.
  const mixed = (h: Helper) => {
    const own = h.owners.map((o) => s.entities.find((e) => e.id === o));
    if (own.length !== 2 || own.some((e) => e?.type !== "circle")) return false;
    const [a, b] = own as Extract<SEntity, { type: "circle" }>[];
    return a.center === b.center && (copies.has(a.id) || copies.has(b.id));
  };
  let tie = helpers.filter((h) => h.owners.some((o) => copies.has(o)) && (isTie(h) || mixed(h)));
  // The rest of a chain's offset: every copy its helpers serve (a mixed helper also serves the original: not that).
  for (const h of tie) if (!mixed(h)) for (const o of h.owners) if (s.entities.some((e) => e.id === o) && !hidden.has(o)) copies.add(o);
  tie = helpers.filter((h) => h.owners.some((o) => copies.has(o)) && (isTie(h) || mixed(h)));
  const internalParallel = s.constraints.filter((k) => k.type === "parallel" && (k as { internal?: boolean }).internal && copies.has(k.a) && !copies.has(k.b));
  if (!tie.length && !internalParallel.length) return { ok: false, error: "That is not an offset copy (or it is already detached)." };
  const goneHelpers = new Set(tie.map((h) => h.id));
  let next: Sketch = removeEntities(s, [...goneHelpers]);
  const ed = new SketchEdit(next);
  // Shared centres: each copy arc gets its own centre point at the same place.
  const at = xyOf(next);
  const originals = new Set(next.entities.filter((e) => !copies.has(e.id)).flatMap(entityPoints));
  ed.entities = ed.entities.map((e) => {
    if (!copies.has(e.id) || (e.type !== "arc" && e.type !== "circle") || !originals.has(e.center)) return e;
    const c = ed.point(at(e.center));
    return { ...e, center: c };
  });
  // The copy line's old tie to its original becomes a tie to its neighbour copy's direction where it had one.
  ed.constraints = ed.constraints.filter((k) => !internalParallel.includes(k));
  const copyLines = ed.entities.filter((e) => copies.has(e.id) && e.type === "line") as Extract<SEntity, { type: "line" }>[];
  const origOf = new Map(internalParallel.map((k) => (k.type === "parallel" ? (copies.has(k.a) ? [k.a, k.b] : [k.b, k.a]) : ["", ""]) as [string, string]));
  for (const k of s.constraints) {
    if ((k.type === "horizontal" || k.type === "vertical") && [...origOf.values()].includes(k.line)) {
      const copy = [...origOf.entries()].find(([, o]) => o === k.line)?.[0];
      if (copy) ed.add({ type: k.type, line: copy });
    }
  }
  // Perpendicular corners of the original carry over between their copies.
  for (const k of s.constraints) {
    if (k.type !== "perpendicular") continue;
    const ca = [...origOf.entries()].find(([, o]) => o === k.a)?.[0], cb = [...origOf.entries()].find(([, o]) => o === k.b)?.[0];
    if (ca && cb) ed.add({ type: "perpendicular", a: ca, b: cb });
  }
  // Tangent joints between a copy arc and a copy line.
  for (const e of ed.entities) {
    if (!copies.has(e.id) || e.type !== "arc") continue;
    for (const l of copyLines) {
      const shared = [e.start, e.end].find((p) => p === l.p1 || p === l.p2);
      if (shared) tangentJoint(ed, l.id, e.id, shared);
    }
  }
  next = ed.done();
  return { ok: true, sketch: next, made: [], measured: { copies: copies.size, links_removed: goneHelpers.size + internalParallel.length }, note: `Detached ${copies.size} curve${copies.size > 1 ? "s" : ""} from the original: it no longer follows it.` };
}

// ---------------------------------------------------------------- intersect

type Full = { kind: "line"; a: P; d: P } | { kind: "circle"; c: P; r: number };

function fullOf(s: Sketch, e: SEntity): Full | null {
  const at = xyOf(s);
  if (e.type === "line") return { kind: "line", a: at(e.p1), d: sub(at(e.p2), at(e.p1)) };
  if (e.type === "arc") return { kind: "circle", c: at(e.center), r: dist(at(e.center), at(e.start)) };
  return null;
}

function meet(a: Full, b: Full): P[] {
  if (a.kind === "line" && b.kind === "line") {
    const den = cross(a.d, b.d);
    if (Math.abs(den) < TINY * Math.hypot(...a.d) * Math.hypot(...b.d)) return [];
    const t = cross(sub(b.a, a.a), b.d) / den;
    return [add(a.a, mul(a.d, t))];
  }
  if (a.kind === "circle" && b.kind === "line") return meet(b, a);
  if (a.kind === "line" && b.kind === "circle") {
    const u = unit(a.d);
    const f = sub(a.a, b.c);
    const B = dot(f, u), C = dot(f, f) - b.r * b.r;
    const disc = B * B - C;
    if (disc < -TINY) return [];
    const r = Math.sqrt(Math.max(0, disc));
    return [add(a.a, mul(u, -B - r)), add(a.a, mul(u, -B + r))];
  }
  if (a.kind === "circle" && b.kind === "circle") {
    const d = dist(a.c, b.c);
    if (d < TINY || d > a.r + b.r + TINY || d < Math.abs(a.r - b.r) - TINY) return [];
    const x = (d * d + a.r * a.r - b.r * b.r) / (2 * d);
    const h = Math.sqrt(Math.max(0, a.r * a.r - x * x));
    const u = unit(sub(b.c, a.c));
    const m = add(a.c, mul(u, x));
    return [add(m, mul([-u[1], u[0]], h)), add(m, mul([u[1], -u[0]], h))];
  }
  return [];
}

/**
 * Cuts (or extends) curves `a` and `b` (lines or arcs) to where they meet,
 * keeping the side of each that was picked (`atA`, `atB`): the two kept
 * pieces end at one shared new point. Of two crossings, the one nearer the
 * picks is used.
 */
export function intersect(s: Sketch, a: string, atA: P, b: string, atB: P): EditResult {
  if (a === b) return { ok: false, error: "Pick two different curves." };
  const ea = s.entities.find((e) => e.id === a), eb = s.entities.find((e) => e.id === b);
  if (!ea || !eb) return { ok: false, error: "Pick two curves." };
  const fa = fullOf(s, ea), fb = fullOf(s, eb);
  if (!fa || !fb) return { ok: false, error: "Intersect works on lines and arcs." };
  const xs = meet(fa, fb);
  if (!xs.length) return { ok: false, error: ea.type === "line" && eb.type === "line" ? "The lines are parallel: they never meet." : "These curves never meet, even extended." };
  const X = xs.reduce((best, x) => (dist(x, atA) + dist(x, atB) < dist(best, atA) + dist(best, atB) ? x : best));
  const ed = new SketchEdit(s);
  const xid = ed.point(X);
  const at = xyOf(s);
  const replace = (e: SEntity, pick: P): SEntity | { error: string } => {
    if (e.type === "line") {
      const p1 = at(e.p1), d = sub(at(e.p2), p1);
      const tX = dot(sub(X, p1), d) / dot(d, d), tK = dot(sub(pick, p1), d) / dot(d, d);
      if (Math.abs(tK - tX) * Math.hypot(...d) < 1e-6) return { error: "Pick each curve away from where they meet: the side you pick is kept." };
      // The kept piece runs from the end on the picked side to X.
      return tK < tX ? { ...e, p2: xid } : { ...e, p1: xid };
    }
    if (e.type === "arc") {
      const c = at(e.center);
      const ang = (p: P) => Math.atan2(p[1] - c[1], p[0] - c[0]);
      const a0 = ang(at(e.start));
      const rel = (p: P) => ((((ang(p) - a0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI));
      const sweep = rel(at(e.end)) || 2 * Math.PI;
      const rx = rel(X), rk = rel(pick);
      if (rx <= sweep + 1e-9) {
        // X on the arc: keep the piece holding the pick.
        return rk <= rx ? { ...e, end: xid } : { ...e, start: xid };
      }
      // X past an end: extend whichever end is nearer to it round the circle.
      const pastEnd = rx - sweep, beforeStart = 2 * Math.PI - rx;
      return pastEnd <= beforeStart ? { ...e, end: xid } : { ...e, start: xid };
    }
    return { error: "Intersect works on lines and arcs." };
  };
  const na = replace(ea, atA), nb = replace(eb, atB);
  if ("error" in na) return { ok: false, error: na.error };
  if ("error" in nb) return { ok: false, error: nb.error };
  ed.entities = ed.entities.map((e) => (e.id === a ? na : e.id === b ? nb : e));
  // Points the two curves let go of go too, when nothing else uses them.
  const dropped = [...entityEnds(ea), ...entityEnds(eb)].filter((p) => !ed.entities.some((e) => entityPoints(e).includes(p)));
  ed.points = ed.points.filter((p) => !dropped.includes(p.id));
  const next = pruneConstraints(ed.done());
  return { ok: true, sketch: next, made: [xid], measured: { x: X[0], y: X[1] }, note: `They now meet at (${X[0].toFixed(3)}, ${X[1].toFixed(3)}).` };
}

// ---------------------------------------------------------------- move, rotate, scale

export type Transform = { kind: "move"; dx: number; dy: number } | { kind: "rotate"; about: P; deg: number } | { kind: "scale"; about: P; factor: number };

const LENGTH_DIMS = new Set(["distance", "h_distance", "v_distance", "length", "radius", "diameter", "point_line_distance", "line_distance", "major_radius", "minor_radius"]);

/**
 * Moves, turns or scales the entities (and loose points) `ids`. Pins on the
 * moved points move with them. Scaling also scales the circles' radii and
 * the length dimensions wholly inside the selection (one driven by a
 * variable is left, and said); turning drops horizontal/vertical on the
 * selection unless the turn is a multiple of 90° (which swaps them).
 */
export function transform(s: Sketch, ids: readonly string[], t: Transform): EditResult {
  const set = new Set(ids);
  const ents = s.entities.filter((e) => set.has(e.id));
  const pts = new Set([...ents.flatMap(entityPoints), ...ids.filter((id) => s.points.some((p) => p.id === id))]);
  if (!pts.size) return { ok: false, error: "Select what to move first." };
  if (t.kind === "scale" && !(t.factor > TINY)) return { ok: false, error: "The scale factor must be greater than zero." };
  const map = (p: P): P => (t.kind === "move" ? [p[0] + t.dx, p[1] + t.dy] : t.kind === "rotate" ? rotate(p, t.about, (t.deg * Math.PI) / 180) : add(t.about, mul(sub(p, t.about), t.factor)));
  const points = s.points.map((p) => (pts.has(p.id) ? (([x, y]) => ({ ...p, x, y }))(map([p.x, p.y])) : p));
  const entities = s.entities.map((e) => (set.has(e.id) && e.type === "circle" && t.kind === "scale" ? { ...e, r: e.r * t.factor } : e));
  const inside = (k: SConstraint) => constraintRefs(k).every((r) => pts.has(r) || set.has(r));
  const quarter = t.kind === "rotate" ? Math.round(t.deg / 90) : 0;
  const right = t.kind === "rotate" && Math.abs(t.deg - quarter * 90) < 1e-9;
  let dropped = 0, keptExpr = 0, scaled = 0;
  const constraints: SConstraint[] = [];
  for (const k of s.constraints) {
    if (k.type === "fix" && pts.has(k.p)) {
      const [x, y] = map([k.x, k.y]);
      constraints.push({ ...k, x, y });
      continue;
    }
    if (t.kind === "rotate" && (k.type === "horizontal" || k.type === "vertical") && set.has(k.line)) {
      if (!right) {
        dropped++;
        continue;
      }
      constraints.push(Math.abs(quarter) % 2 === 1 ? { ...k, type: k.type === "horizontal" ? "vertical" : "horizontal" } : k);
      continue;
    }
    if (t.kind === "scale" && LENGTH_DIMS.has(k.type) && inside(k) && !(k as { align?: boolean }).align) {
      if ((k as { expr?: string }).expr) {
        keptExpr++;
        constraints.push(k);
        continue;
      }
      scaled++;
      const v = k as unknown as Record<string, number>;
      constraints.push((k.type === "radius" || k.type === "major_radius" || k.type === "minor_radius" ? { ...k, r: v.r * t.factor } : { ...k, d: v.d * t.factor }) as SConstraint);
      continue;
    }
    constraints.push(k);
  }
  const notes: string[] = [];
  if (dropped) notes.push(`${dropped} horizontal/vertical constraint${dropped > 1 ? "s" : ""} removed by the turn`);
  if (scaled) notes.push(`${scaled} dimension${scaled > 1 ? "s" : ""} scaled`);
  if (keptExpr) notes.push(`${keptExpr} dimension${keptExpr > 1 ? "s" : ""} driven by a variable left as is (the solver will hold ${keptExpr > 1 ? "them" : "it"})`);
  return { ok: true, sketch: { ...s, points, entities, constraints }, made: [], measured: { points: pts.size, removed_constraints: dropped, scaled_dimensions: scaled, kept_variable_dimensions: keptExpr }, note: notes.join("; ") || undefined };
}

// ---------------------------------------------------------------- copy, cut, paste

/** What Copy keeps: the selection's entities, points, the constraints wholly inside it and their hidden helpers. */
export interface Clip {
  kind: "graphicad.sketch-clip";
  version: 1;
  points: Sketch["points"];
  entities: SEntity[];
  constraints: SConstraint[];
  construction: string[];
  helpers: Helper[];
  /** Where the selection's box starts (bottom-left), for paste at a spot. */
  origin: P;
}

export function copyEntities(s: Sketch, ids: readonly string[], construction: Iterable<string> = []): Clip | { error: string } {
  const set = new Set(ids);
  const helperList = helpersOf(s).filter((h) => h.owners.every((o) => set.has(o)) && h.owners.length > 0);
  for (const h of helperList) set.add(h.id);
  const entities = s.entities.filter((e) => set.has(e.id));
  if (!entities.length && !ids.some((id) => s.points.some((p) => p.id === id))) return { error: "Select what to copy first." };
  const pts = new Set([...entities.flatMap(entityPoints), ...ids.filter((id) => s.points.some((p) => p.id === id))]);
  const points = s.points.filter((p) => pts.has(p.id)).map((p) => ({ ...p }));
  const constraints = s.constraints.filter((k) => constraintRefs(k).every((r) => pts.has(r) || set.has(r)));
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
  const cons = new Set(construction);
  return { kind: "graphicad.sketch-clip", version: 1, points, entities, constraints, construction: entities.filter((e) => cons.has(e.id)).map((e) => e.id), helpers: helperList, origin: [Math.min(...xs), Math.min(...ys)] };
}

/** Pastes `clip` into `s` moved by `offset` (or with its box's corner at `at`), under fresh ids. */
export function pasteClip(s: Sketch, clip: Clip, place: { offset?: P; at?: P } = {}): { sketch: Sketch; construction: string[]; made: string[] } | { error: string } {
  if (clip?.kind !== "graphicad.sketch-clip") return { error: "The clipboard does not hold sketch geometry." };
  const d: P = place.at ? sub(place.at, clip.origin) : place.offset ?? [0, 0];
  const ed = new SketchEdit(s);
  const rename = new Map<string, string>();
  for (const p of clip.points) rename.set(p.id, ed.point([p.x + d[0], p.y + d[1]]));
  const r = (id: string) => rename.get(id) ?? id;
  const made: string[] = [];
  const helperIds = new Set(clip.helpers.map((h) => h.id));
  for (const e of clip.entities) {
    const pts = entityPoints(e).map(r);
    let ne: SEntity;
    switch (e.type) {
      case "line": ne = { ...e, p1: pts[0], p2: pts[1] }; break;
      case "circle": ne = { ...e, center: pts[0] }; break;
      case "arc": ne = { ...e, center: pts[0], start: pts[1], end: pts[2] }; break;
      case "ellipse": ne = { ...e, center: pts[0], major: pts[1], ...(e.minor ? { minor: pts[2] } : {}) }; break;
      case "elliptical_arc": ne = { ...e, center: pts[0], major: pts[1], start: pts[2], end: pts[3] }; break;
      case "spline": ne = { ...e, points: e.points.map(r) }; break;
    }
    const id = ed.entity(ne);
    rename.set(e.id, id);
    if (!helperIds.has(e.id)) made.push(id);
  }
  // Hidden helpers come along under their new ids, serving the pasted copies.
  for (const h of clip.helpers) ed.helpers.push({ ...h, id: r(h.id), owners: h.owners.map(r) });
  for (const k of clip.constraints) {
    const o: Record<string, unknown> = { ...k };
    for (const key of ["a", "b", "c", "d", "p", "line", "circle", "curve", "ellipse"]) if (typeof o[key] === "string" && rename.has(o[key] as string)) o[key] = r(o[key] as string);
    if (k.type === "fix") Object.assign(o, { x: k.x + d[0], y: k.y + d[1] });
    ed.add(o as SConstraint);
  }
  const construction = clip.construction.map(r);
  return { sketch: ed.done(), construction, made };
}

export { removeEntities as cutEntities };
