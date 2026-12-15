/**
 * Trim (plan 4.7 M4 task 16, SK-15): remove the piece of a curve between the
 * places where other curves cross it, or that ends at one of its points.
 * Lines, arcs, circles, ellipses, elliptical arcs and splines all trim.
 *
 * Trimming keeps the sketch defined as it was:
 * - the piece that keeps the entity's id keeps its constraints (horizontal,
 *   tangent, radius...), except the ones the trim invalidates (a line's
 *   length, its midpoint, equal lengths);
 * - a new end where a curve crossed lies on that curve, and an existing
 *   point the trim ends at becomes the end itself;
 * - a line or arc cut in two stays one line (its far piece lies on the
 *   first) or one circle (the arcs share their centre and radius);
 * - an end point other geometry still uses stays on the trimmed curve.
 *
 * So the solver sees no new freedom: the degrees of freedom never rise.
 *
 * Ellipses follow the same rules: a whole ellipse becomes the elliptical arc
 * that remains (same centre, major point and ratio; its minor point goes),
 * and an elliptical arc cut in two stays one ellipse: the pieces share the
 * centre and major point, and one end of the second lies on the first,
 * which ties their ratios (gc-sketch has no Equal for ellipses).
 *
 * A spline piece is a fit-point spline again, not an exact sub-curve: the
 * sketch's control-point splines have uniform clamped knots, so a knot-
 * inserted split (de Boor) could not be stored. A fit-point spline keeps the
 * fit points inside the piece (ids, constraints and all) and gets new ones
 * only where the re-fitted curve would stray from the old by more than a
 * thousandth of its size; a control-point spline's piece passes through
 * samples of the old curve. New fit points are free, so a spline's degrees
 * of freedom can rise by theirs; its ends keep their ties.
 */
import { anyCurveOf, anyCurvesOf, crossings, distanceTo, endsOf, extent, isClosed, paramOf, piecePolyline, pointAt, type AnyCurve, type Pt } from "./curves";
import { fitPiece, mayBeNear, type FitPoint } from "./curvesFree";
import { isRef } from "./refs";
import { hiddenIds } from "./tools/meta";
import { constraintRefs, entityEnds, entityPoints, nextId, pointMap, pruneConstraints, type SConstraint, type SEntity, type Sketch } from "./sketchModel";

const TAU = Math.PI * 2;

/** Where a curve is cut: the parameter, and the existing point there or the curve that crosses. */
interface Cut {
  t: number;
  at: Pt;
  point?: string;
  cutter?: string;
}

/** The piece of entity `id` around `at`: parameters [t0, t1] (a circle's t1 may pass 2π) and its cuts. */
export interface TrimPiece {
  id: string;
  curve: AnyCurve;
  t0: number;
  t1: number;
  lo: Cut | null;
  hi: Cut | null;
  /** The piece is the whole entity: trimming it deletes it. */
  whole: boolean;
  /** For drawing in red. */
  polyline: Pt[];
}

/** Size-aware tolerance: a millionth of the sketch's extent, at least 1e-7 mm. */
function tolOf(s: Sketch): number {
  let m = 1;
  for (const p of s.points) m = Math.max(m, Math.abs(p.x), Math.abs(p.y));
  return m * 1e-7;
}

/** Every place `c` is cut, sorted by parameter, without its own ends. */
function cutsOf(s: Sketch, c: AnyCurve, tol: number): Cut[] {
  const e = s.entities.find((x) => x.id === c.id)!;
  const own = new Set(entityPoints(e));
  const ownEnds = endsOf(c);
  const isOwnEnd = (p: Pt) => ownEnds.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < tol * 100);
  const cuts: Cut[] = [];
  const pointAtSpot = (p: Pt): string | undefined => {
    for (const q of s.points) if (!own.has(q.id) && !isRef(q.id) && Math.hypot(q.x - p[0], q.y - p[1]) < tol * 100) return q.id;
    return undefined;
  };
  // Hidden helpers (an ellipse's level axis, an offset's gauge) are not drawn, so they cut nothing.
  const hidden = hiddenIds(s);
  for (const other of anyCurvesOf(s, (id) => id !== c.id && !isRef(id) && !hidden.has(id))) {
    for (const x of crossings(c, other, { tol: tol * 10 })) {
      if (isOwnEnd(x.at)) continue;
      cuts.push({ t: x.ta, at: x.at, point: pointAtSpot(x.at), cutter: other.id });
    }
  }
  // Points that lie on the curve (an end of other geometry, a point put on it). A circle's or arc's
  // centre is no boundary: a notch centred on an edge used to cut that edge at its centre (2d-d-09).
  const centresOnly = new Set(s.entities.flatMap((x) => ("center" in x && typeof x.center === "string" ? [x.center] : [])));
  for (const x of s.entities) for (const q of entityEnds(x)) centresOnly.delete(q);
  for (const q of s.points) {
    if (own.has(q.id) || isRef(q.id) || centresOnly.has(q.id)) continue;
    const at: Pt = [q.x, q.y];
    if (isOwnEnd(at) || ((c.kind === "spline" || c.kind === "ellipse") && !mayBeNear(c, at, tol * 100)) || distanceTo(c, at) > tol * 100) continue;
    cuts.push({ t: paramOf(c, at), at, point: q.id });
  }
  cuts.sort((a, b) => a.t - b.t);
  // One cut per spot; one at an existing point wins.
  const out: Cut[] = [];
  for (const k of cuts) {
    const prev = out.at(-1);
    if (prev && Math.hypot(prev.at[0] - k.at[0], prev.at[1] - k.at[1]) < tol * 100) {
      if (!prev.point && k.point) out[out.length - 1] = { ...k, cutter: k.cutter ?? prev.cutter };
      continue;
    }
    out.push(k);
  }
  // A closed curve's first and last cut can be the same spot across its seam.
  if (isClosed(c) && out.length > 1) {
    const a = out[0], b = out.at(-1)!;
    if (Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1]) < tol * 100) out.pop();
  }
  return out;
}

/** Cuts per sketch object and entity: the hovered piece is asked for on every pointer move. */
const cutCache = new WeakMap<Sketch, Map<string, Cut[]>>();
function cachedCuts(s: Sketch, c: AnyCurve, tol: number): Cut[] {
  let m = cutCache.get(s);
  if (!m) cutCache.set(s, (m = new Map()));
  let cuts = m.get(c.id);
  if (!cuts) m.set(c.id, (cuts = cutsOf(s, c, tol)));
  return cuts;
}

/** The piece of `id` that a trim at `at` removes, or null when `id` can't be trimmed. */
export function trimPiece(s: Sketch, id: string, at: Pt): TrimPiece | null {
  if (isRef(id)) return null;
  const e = s.entities.find((x) => x.id === id);
  if (!e) return null;
  const c = anyCurvesOf(s, (x) => x === id)[0];
  if (!c) return null;
  const tol = tolOf(s);
  const cuts = cachedCuts(s, c, tol);
  const tc = paramOf(c, at);
  const end = extent(c);
  if (isClosed(c)) {
    if (cuts.length < 2) return { id, curve: c, t0: 0, t1: end, lo: null, hi: null, whole: true, polyline: piecePolyline(c, 0, end) };
    // The cut at or before the pointer (wrapping round), and the next one.
    let i = cuts.length - 1;
    for (let k = 0; k < cuts.length; k++) if (cuts[k].t <= tc) i = k;
    const lo = cuts[i], hi = cuts[(i + 1) % cuts.length];
    const t0 = lo.t, t1 = hi.t > lo.t ? hi.t : hi.t + end;
    return { id, curve: c, t0, t1, lo, hi, whole: false, polyline: piecePolyline(c, t0, t1) };
  }
  // An arc's parameter past its sweep is nearer one end: clamp to it.
  const angular = c.kind === "arc" || c.kind === "ellipse";
  const t = angular ? (tc > end ? (tc - end < TAU - tc ? end : 0) : tc) : Math.max(0, Math.min(end, tc));
  const inner = cuts.filter((k) => k.t > 1e-12 && k.t < end - 1e-12);
  let lo: Cut | null = null, hi: Cut | null = null;
  for (const k of inner) {
    if (k.t < t) lo = k;
    else if (!hi) hi = k;
  }
  const t0 = lo?.t ?? 0, t1 = hi?.t ?? end;
  return { id, curve: c, t0, t1, lo, hi, whole: !lo && !hi, polyline: piecePolyline(c, t0, t1) };
}

export interface TrimResult {
  sketch: Sketch;
  /** New entities, with the entity each was cut from (they inherit construction). */
  added: { id: string; from: string }[];
  removed: string[];
}

/** Trim the piece of `id` at `at`; null when there is nothing to trim there. */
export function trimAt(s: Sketch, id: string, at: Pt): TrimResult | null {
  const piece = trimPiece(s, id, at);
  if (!piece) return null;
  if (piece.whole) return deleteEntity(s, id);
  const e = s.entities.find((x) => x.id === id)!;
  let out: Sketch = s;
  const extra: SConstraint[] = [];
  const added: { id: string; from: string }[] = [];

  const hidden = hiddenIds(s);
  const exact = tolOf(s) * 1e-2;
  /** The point a piece ends at, at cut `k`: the existing point, or a new one on the curve that crossed. */
  const endAt = (k: Cut): string => {
    // An existing point a hair off the curve (a typed end, held by its coordinates) can't be the
    // piece's end too: the curve would have to reach it, and the sketch over-defines (2D-50: 13
    // conflicts after three trims). A new end goes on the curve, held on what that point ends.
    const q = k.point ? s.points.find((x) => x.id === k.point) : undefined;
    const near = q && distanceTo(piece.curve, [q.x, q.y]) > exact;
    const holder = near ? ((k.cutter ? s.entities.find((x) => x.id === k.cutter) : undefined) ?? s.entities.find((x) => x.id !== id && !hidden.has(x.id) && entityEnds(x).includes(k.point!))) : undefined;
    if (k.point && !holder) return k.point;
    const pid = nextId(out, "p");
    out = { ...out, points: [...out.points, { id: pid, x: k.at[0], y: k.at[1] }] };
    const cutter = holder ?? (k.cutter ? s.entities.find((x) => x.id === k.cutter) : undefined);
    // A typed end of a curve that only touches this one (a tangent line typed to a few decimals): the
    // two meet nowhere exactly, so holding the new end on both over-defines the sketch (2D-05: 9
    // conflicts). That end stays where it was drawn, free on the trimmed curve.
    if (cutter && !(near && grazes(piece.curve, cutter, out, k.at))) extra.push(onCurve(pid, cutter));
    return pid;
  };
  const setEntity = (next: SEntity) => {
    out = { ...out, entities: out.entities.map((x) => (x.id === id ? next : x)) };
  };
  const addEntity = (next: SEntity) => {
    out = { ...out, entities: [...out.entities, next] };
    added.push({ id: next.id, from: id });
  };
  /** An old end the piece no longer uses but other geometry does: it stays on the trimmed curve. */
  const keepOn = (pid: string, onId: string, kind: "line" | "round" | "curve") => {
    const usedElsewhere = s.entities.some((x) => x.id !== id && entityPoints(x).includes(pid));
    if (usedElsewhere) extra.push(kind === "line" ? { type: "point_on_line", p: pid, line: onId } : kind === "round" ? { type: "point_on_circle", p: pid, circle: onId } : { type: "point_on_curve", p: pid, curve: onId });
  };
  /** A spline piece from v0 to v1 (see the module comment): its point ids, with the given ends. */
  const splinePoints = (sp: Extract<SEntity, { type: "spline" }>, v0: number, v1: number, first: string, last: string): string[] => {
    const P0 = pointMap(s);
    const c = piece.curve;
    // A fit-point spline passes through its points; a control-point one only through its first (a closed one's seam).
    const own: FitPoint[] = [];
    const candidates = sp.interpolate ? sp.points : [sp.points[0]];
    for (const pid of new Set(candidates)) {
      const q = P0.get(pid);
      if (!q) continue;
      const u = pid === sp.points[0] ? 0 : paramOf(c, [q.x, q.y]);
      own.push({ v: u, at: [q.x, q.y], id: pid });
      // Round a closed spline's seam.
      if (isClosed(c)) own.push({ v: u + 1, at: [q.x, q.y], id: pid });
    }
    const ps = c.kind === "spline" ? c.ps : piece.polyline;
    const xs = ps.map((p) => p[0]), ys = ps.map((p) => p[1]);
    const size = Math.max(1e-9, Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)));
    const fit = fitPiece((v) => pointAt(c, v), v0, v1, own, { degree: sp.degree ?? 3, tol: size * 1e-3, start: sp.interpolate ? 0 : Math.max(2, sp.points.length - 2) });
    return fit.map((f, i) => {
      if (i === 0) return first;
      if (i === fit.length - 1) return last;
      if (f.id) return f.id;
      const pid = nextId(out, "p");
      out = { ...out, points: [...out.points, { id: pid, x: f.at[0], y: f.at[1] }] };
      return pid;
    });
  };

  if (e.type === "line") {
    const { lo, hi } = piece;
    if (!lo) {
      setEntity({ ...e, p1: endAt(hi!) });
      keepOn(e.p1, id, "line");
    } else if (!hi) {
      setEntity({ ...e, p2: endAt(lo) });
      keepOn(e.p2, id, "line");
    } else {
      const a = endAt(lo);
      const b = endAt(hi);
      setEntity({ ...e, p2: a });
      const nid = nextId(out, "l");
      addEntity({ type: "line", id: nid, p1: b, p2: e.p2 });
      // The far piece stays on the same line.
      extra.push({ type: "point_on_line", p: b, line: id }, { type: "point_on_line", p: e.p2, line: id });
    }
  } else if (e.type === "arc") {
    const { lo, hi } = piece;
    if (!lo) {
      setEntity({ ...e, start: endAt(hi!) });
      keepOn(e.start, id, "round");
    } else if (!hi) {
      setEntity({ ...e, end: endAt(lo) });
      keepOn(e.end, id, "round");
    } else {
      const a = endAt(lo);
      const b = endAt(hi);
      setEntity({ ...e, end: a });
      const nid = nextId(out, "a");
      addEntity({ type: "arc", id: nid, center: e.center, start: b, end: e.end });
      // The two arcs stay one circle: same centre (shared) and radius.
      extra.push({ type: "equal", a: id, b: nid });
    }
  } else if (e.type === "circle") {
    // A circle becomes the arc that remains, from the far cut round to the near one.
    const a = endAt(piece.hi!);
    const b = endAt(piece.lo!);
    setEntity({ type: "arc", id, center: e.center, start: a, end: b });
  } else if (e.type === "ellipse") {
    // So does an ellipse: the elliptical arc that remains, on the same centre, major point and ratio.
    const a = endAt(piece.hi!);
    const b = endAt(piece.lo!);
    setEntity({ type: "elliptical_arc", id, center: e.center, major: e.major, ratio: e.ratio, start: a, end: b });
  } else if (e.type === "elliptical_arc") {
    const { lo, hi } = piece;
    if (!lo) {
      setEntity({ ...e, start: endAt(hi!) });
      keepOn(e.start, id, "curve");
    } else if (!hi) {
      setEntity({ ...e, end: endAt(lo) });
      keepOn(e.end, id, "curve");
    } else {
      const a = endAt(lo);
      const b = endAt(hi);
      setEntity({ ...e, end: a });
      const nid = nextId(out, "e");
      addEntity({ type: "elliptical_arc", id: nid, center: e.center, major: e.major, ratio: e.ratio, start: b, end: e.end });
      // One ellipse still: an end of the second piece on the first ties their ratios. The end
      // further from the major axis, where the ratio moves it most.
      extra.push({ type: "point_on_curve", p: offAxis(s, e, [b, e.end], out), curve: id });
    }
  } else if (e.type === "spline") {
    const { lo, hi } = piece;
    const first = e.points[0], last = e.points[e.points.length - 1];
    if (isClosed(piece.curve)) {
      // Like a circle: one open spline from the far cut round (through the seam, if it is kept) to the near one.
      const a = endAt(hi!);
      const b = endAt(lo!);
      const [v0, v1] = piece.t1 > 1 ? [piece.t1 - 1, piece.t0] : [piece.t1, piece.t0 + 1];
      setEntity({ ...e, points: splinePoints(e, v0, v1, a, b), interpolate: true });
    } else if (!lo) {
      setEntity({ ...e, points: splinePoints(e, piece.t1, 1, endAt(hi!), last), interpolate: true });
    } else if (!hi) {
      setEntity({ ...e, points: splinePoints(e, 0, piece.t0, first, endAt(lo)), interpolate: true });
    } else {
      const a = endAt(lo);
      const b = endAt(hi);
      const tail = splinePoints(e, piece.t1, 1, b, last);
      setEntity({ ...e, points: splinePoints(e, 0, piece.t0, first, a), interpolate: true });
      const nid = nextId(out, "s");
      addEntity({ ...e, id: nid, points: tail, interpolate: true });
      // Points held on the far piece stay on it.
      const far = new Set(tail);
      const P0 = pointMap(s);
      out = {
        ...out,
        constraints: out.constraints.map((c) => {
          if (c.type !== "point_on_curve" || c.curve !== id || far.has(c.p)) return c;
          const q = P0.get(c.p);
          return q && paramOf(piece.curve, [q.x, q.y]) > piece.t1 ? { ...c, curve: nid } : c;
        }),
      };
    }
  }

  const ends = new Set(entityPoints(out.entities.find((x) => x.id === id)!));
  for (const n of added) for (const p of entityPoints(out.entities.find((x) => x.id === n.id)!)) ends.add(p);
  const constraints = [...out.constraints.filter((c) => keepsAfterTrim(c, e, ends)), ...extra];
  out = { ...out, constraints };
  out = { ...out, constraints: tangentsAfterTrim(out, id, added.map((a) => a.id)) };
  // The old ends nothing uses any more go, with whatever measured them.
  const used = new Set(out.entities.flatMap(entityPoints));
  const wasUsed = new Set(s.entities.flatMap(entityPoints));
  out = { ...out, points: out.points.filter((p) => used.has(p.id) || !wasUsed.has(p.id)) };
  out = pruneConstraints(out);
  // A piece ending at a point already held where it is (a typed end lying on the line, 2D-49) can make
  // the curve's level or upright say nothing new. As fresh objects the callers' pruneInferred may drop
  // them when the trim leaves the sketch redundant; while they still say something they stay.
  const pieces = new Set([id, ...added.map((a) => a.id)]);
  out = { ...out, constraints: out.constraints.map((c) => ((c.type === "horizontal" || c.type === "vertical") && pieces.has(c.line) ? { ...c } : c)) };
  return { sketch: out, added, removed: [] };
}

/**
 * Whether constraint `c` still holds after entity `e` was trimmed. Measures of
 * the old extent go; so does putting a point on the curve when the point is
 * now one of its ends (the end lies on it by construction, and the extra
 * equation would only be redundant).
 */
function keepsAfterTrim(c: SConstraint, e: SEntity, ends: Set<string>): boolean {
  const on = (x: string) => x === e.id;
  switch (c.type) {
    case "length":
      return !on(c.line);
    case "midpoint":
      return !on(c.line);
    case "equal":
      return !(e.type === "line" && (on(c.a) || on(c.b)));
    case "point_on_line":
      return !(on(c.line) && ends.has(c.p));
    case "point_on_circle":
      return !(on(c.circle) && ends.has(c.p));
    case "point_on_curve":
      return !(on(c.curve) && ends.has(c.p));
    default:
      return true;
  }
}

/** Sine of the angle below which two curves meeting at a spot count as touching, not crossing (about 1.1°). */
const GRAZE = 0.02;

/** Unit direction of `c` at the point of it nearest `p`. */
function directionAt(c: AnyCurve, p: Pt): Pt {
  const t = paramOf(c, p), h = extent(c) * 1e-6;
  const a = pointAt(c, t - h), b = pointAt(c, t + h);
  const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [(b[0] - a[0]) / d, (b[1] - a[1]) / d];
}

/** Whether entity `other` runs along `curve` at `at` (tangent there) rather than crossing it. */
function grazes(curve: AnyCurve, other: SEntity, s: Sketch, at: Pt): boolean {
  const o = anyCurveOf(other, pointMap(s));
  if (!o) return false;
  const u = directionAt(curve, at), v = directionAt(o, at);
  return Math.abs(u[0] * v[1] - u[1] * v[0]) < GRAZE;
}

/** The constraint that holds point `p` on `curve`, of the kind gc-sketch takes for it. */
export function onCurve(p: string, curve: SEntity): SConstraint {
  if (curve.type === "line") return { type: "point_on_line", p, line: curve.id };
  if (curve.type === "circle" || curve.type === "arc") return { type: "point_on_circle", p, circle: curve.id };
  return { type: "point_on_curve", p, curve: curve.id };
}

/** Of points `ids`, the one whose eccentric angle on ellipse `e` is furthest from its major axis (positions in `s2`). */
function offAxis(s: Sketch, e: Extract<SEntity, { type: "elliptical_arc" }>, ids: string[], s2: Sketch): string {
  const P = pointMap(s2);
  const c = pointMap(s).get(e.center)!, m = pointMap(s).get(e.major)!;
  const a: Pt = [m.x - c.x, m.y - c.y];
  const score = (id: string) => {
    const q = P.get(id);
    if (!q) return -1;
    const d: Pt = [q.x - c.x, q.y - c.y];
    // |sin| of the angle to the major axis.
    return Math.abs(a[0] * d[1] - a[1] * d[0]) / Math.max(1e-300, Math.hypot(...a) * Math.hypot(...d));
  };
  return ids.reduce((best, id) => (score(id) > score(best) ? id : best));
}

const FREE: ReadonlySet<SEntity["type"]> = new Set(["ellipse", "elliptical_arc", "spline"]);

/**
 * Where two curves meet by construction, as gc-sketch's tangency with an
 * ellipse or spline needs: an end of one is an end of the other (the same
 * point or coincident), or lies on it.
 */
export function meetAtEnd(s: Sketch, x: SEntity, y: SEntity): boolean {
  const same = new Map<string, string>();
  const find = (p: string): string => {
    let r = p;
    while (same.has(r) && same.get(r) !== r) r = same.get(r)!;
    return r;
  };
  for (const c of s.constraints) if (c.type === "coincident") {
    const [a, b] = [find(c.a), find(c.b)];
    if (a !== b) same.set(a, b);
  }
  const on = (p: string, curve: string) =>
    s.constraints.some((c) => (c.type === "point_on_line" && c.line === curve) || (c.type === "point_on_circle" && c.circle === curve) || (c.type === "point_on_curve" && c.curve === curve) ? find(c.p) === find(p) : false);
  const ex = entityEnds(x), ey = entityEnds(y);
  if (ex.some((p) => ey.some((q) => find(p) === find(q)))) return true;
  return ex.some((p) => on(p, y.id)) || ey.some((q) => on(q, x.id));
}

/**
 * Tangencies after a trim: gc-sketch takes a tangency with an ellipse,
 * elliptical arc or spline only where the two meet (or, for a line and an
 * ellipse, anywhere). One whose meeting end went to the new piece follows
 * it; one whose meeting end was trimmed away goes.
 */
function tangentsAfterTrim(s: Sketch, id: string, added: string[]): SConstraint[] {
  const byId = new Map(s.entities.map((e) => [e.id, e]));
  const holds = (a: SEntity, b: SEntity) => {
    if (!FREE.has(a.type) && !FREE.has(b.type)) return true;
    if (meetAtEnd(s, a, b)) return true;
    const pair = new Set([a.type, b.type]);
    return pair.has("line") && (pair.has("ellipse") || pair.has("elliptical_arc"));
  };
  const out: SConstraint[] = [];
  for (const c of s.constraints) {
    if (c.type !== "tangent" || (c.a !== id && c.b !== id)) {
      out.push(c);
      continue;
    }
    const other = byId.get(c.a === id ? c.b : c.a), self = byId.get(id);
    if (!other || !self || holds(self, other)) {
      out.push(c);
      continue;
    }
    const moved = added.find((n) => byId.has(n) && holds(byId.get(n)!, other));
    if (moved) out.push(c.a === id ? { ...c, a: moved } : { ...c, b: moved });
  }
  return out;
}

/** Trimming a piece with no cuts removes the whole entity, as Delete would. */
function deleteEntity(s: Sketch, id: string): TrimResult {
  const entities = s.entities.filter((e) => e.id !== id);
  const used = new Set(entities.flatMap(entityPoints));
  const wasUsed = new Set(s.entities.flatMap(entityPoints));
  const points = s.points.filter((p) => used.has(p.id) || !wasUsed.has(p.id));
  const alive = new Set([...points.map((p) => p.id), ...entities.map((e) => e.id)]);
  const constraints = s.constraints.filter((c) => constraintRefs(c).every((r) => alive.has(r) || isRef(r)));
  return { sketch: { points, entities, constraints }, added: [], removed: [id] };
}

/**
 * Power trim: the pointer dragged from `a` to `b` across the sketch. Every
 * piece the stroke crosses is trimmed, in the order the stroke meets them.
 */
export function trimAlong(s: Sketch, a: Pt, b: Pt): TrimResult | null {
  if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-12) return null;
  const stroke: AnyCurve = { kind: "line", id: "~stroke", a, b };
  const hits: { id: string; at: Pt; t: number }[] = [];
  for (const c of drawnCurves(s)) for (const x of crossings(stroke, c)) hits.push({ id: c.id, at: x.at, t: x.ta });
  if (!hits.length) return null;
  hits.sort((x, y) => x.t - y.t);
  let out = s;
  const added: TrimResult["added"] = [];
  const removed: string[] = [];
  for (const h of hits) {
    // Earlier trims may have renamed or removed the piece: find the curve now at that spot.
    const live = out.entities.find((e) => e.id === h.id) ? h.id : nearestEntity(out, h.at);
    if (!live) continue;
    const r = trimAt(out, live, h.at);
    if (!r) continue;
    out = r.sketch;
    added.push(...r.added);
    removed.push(...r.removed);
  }
  return out === s ? null : { sketch: out, added, removed };
}

function nearestEntity(s: Sketch, at: Pt): string | null {
  const tol = tolOf(s) * 1e3;
  let best: string | null = null, bestD = tol;
  for (const c of drawnCurves(s)) {
    const d = distanceTo(c, at);
    if (d < bestD) {
      bestD = d;
      best = c.id;
    }
  }
  return best;
}

/** The curves a stroke can trim: not the references, nor the hidden helpers. */
function drawnCurves(s: Sketch): AnyCurve[] {
  const hidden = hiddenIds(s);
  return anyCurvesOf(s, (id) => !isRef(id) && !hidden.has(id));
}

/** The pieces a stroke from `a` to `b` would trim, for the red preview while dragging. */
export function strokePieces(s: Sketch, a: Pt, b: Pt): Pt[][] {
  const stroke: AnyCurve = { kind: "line", id: "~stroke", a, b };
  const out: Pt[][] = [];
  for (const c of drawnCurves(s)) for (const x of crossings(stroke, c)) {
    const p = trimPiece(s, c.id, x.at);
    if (p) out.push(p.polyline);
  }
  return out;
}
