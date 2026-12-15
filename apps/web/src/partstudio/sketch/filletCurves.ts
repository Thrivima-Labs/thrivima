/**
 * Fillet between any two curves: lines, arcs and circles, in any mix.
 *
 * The corner fillet (sketchOps.ts) rounds where two lines meet. Outlines
 * made of lobes and notches (a flange, a hook, a link) need the arc of
 * radius R tangent to two circles or arcs, or to an arc and a line, which
 * people otherwise work out with trigonometry outside the app. Given the
 * two curves, where each was picked, and R:
 *
 * - every centre a radius-R circle tangent to both carriers can have is
 *   found (a line's carrier is offset R to either side; a circle's is the
 *   circle R + r or |R - r| about its centre), and the one whose tangent
 *   points lie nearest the picks wins, so the pick says which notch is meant;
 * - the fillet is the short arc between the two tangent points;
 * - a line or an arc is cut back (or out) to its tangent point on the side
 *   it was picked, so the outline stays joined; where the other curve meets
 *   it part-way (a T: a web standing on a base plate's edge) and the far end
 *   is joined to more of the outline, it is split there first and only the
 *   piece at the corner is cut, so the far side stays; a full circle is left whole,
 *   with the arc's end on it, so Trim can take the rest there;
 * - at a corner (`corner`: the point where the two curves meet), only
 *   fillets whose tangent points lie on both curves count, the one nearest
 *   the corner wins, and each curve is cut back from the corner;
 * - with `trim` ("Trim to blend"), a circle the fillet leaves touched by two
 *   blends is trimmed to them (blend.ts), and an arc whose cut-off end is
 *   joined to other geometry is held on the fillet instead of cut, so two
 *   circles and two fillets make a closed outline;
 * - the arc is tangent to both and carries a radius dimension R.
 *
 * Pure: the caller solves and commits.
 */
import { formatLength } from "../../ui/format/numbers";
import { trimBlendsAround } from "./blend";
import { crossings, curveOf, type Curve } from "./curves";
import { isRef } from "./refs";
import { constraintRefs, entityEnds, entityPoints, pointMap, type SConstraint, type SEntity, type Sketch } from "./sketchModel";
import { split } from "./tools/extendSplit";
import { onCurve } from "./trim";

type P = [number, number];
const sub = (a: P, b: P): P => [a[0] - b[0], a[1] - b[1]];
const len = (a: P) => Math.hypot(a[0], a[1]);
const dist = (a: P, b: P) => len(sub(a, b));
const TAU = 2 * Math.PI;
const ccw = (from: number, to: number) => (((to - from) % TAU) + TAU) % TAU;

export interface CurvePick {
  id: string;
  /** Where the curve was clicked: says which side is kept and which fillet is meant. */
  at: P;
}

export type Carrier = { kind: "line"; a: P; d: P; n: P } | { kind: "circle"; c: P; r: number };

export type FilletCurvesResult = { ok: true; sketch: Sketch; arc: string; center: P; t0: P; t1: P } | { ok: false; error: string };

const FILLETABLE = new Set(["line", "arc", "circle"]);

export function carrierOf(s: Sketch, e: SEntity): Carrier | null {
  const P0 = pointMap(s);
  const xy = (id: string): P | null => {
    const q = P0.get(id);
    return q ? [q.x, q.y] : null;
  };
  if (e.type === "line") {
    const a = xy(e.p1), b = xy(e.p2);
    if (!a || !b) return null;
    const v = sub(b, a), L = len(v);
    if (L < 1e-12) return null;
    const d: P = [v[0] / L, v[1] / L];
    return { kind: "line", a, d, n: [-d[1], d[0]] };
  }
  if (e.type === "circle") {
    const c = xy(e.center);
    return c ? { kind: "circle", c, r: e.r } : null;
  }
  if (e.type === "arc") {
    const c = xy(e.center), st = xy(e.start);
    return c && st ? { kind: "circle", c, r: dist(c, st) } : null;
  }
  return null;
}

/** The loci of centres R away from a carrier, as curves `crossings` understands (lines unbounded). */
function offsets(k: Carrier, r: number): Curve[] {
  if (k.kind === "line") {
    return [1, -1].map((sgn): Curve => {
      const a: P = [k.a[0] + k.n[0] * r * sgn, k.a[1] + k.n[1] * r * sgn];
      return { kind: "line", id: "", a, b: [a[0] + k.d[0], a[1] + k.d[1]] };
    });
  }
  const out: Curve[] = [{ kind: "circle", id: "", c: k.c, r: k.r + r }];
  if (Math.abs(k.r - r) > 1e-9) out.push({ kind: "circle", id: "", c: k.c, r: Math.abs(k.r - r) });
  return out;
}

/** Where a circle of radius `r` about `C` touches the carrier, or null if it doesn't. */
function touch(k: Carrier, C: P, r: number): P | null {
  if (k.kind === "line") {
    const t = (C[0] - k.a[0]) * k.d[0] + (C[1] - k.a[1]) * k.d[1];
    const T: P = [k.a[0] + k.d[0] * t, k.a[1] + k.d[1] * t];
    return Math.abs(dist(T, C) - r) < 1e-6 * Math.max(1, r) ? T : null;
  }
  const v = sub(C, k.c), L = len(v);
  if (L < 1e-12) return null;
  const u: P = [v[0] / L, v[1] / L];
  for (const sgn of [1, -1]) {
    const T: P = [k.c[0] + u[0] * k.r * sgn, k.c[1] + u[1] * k.r * sgn];
    if (Math.abs(dist(T, C) - r) < 1e-6 * Math.max(1, r, k.r)) return T;
  }
  return null;
}

/** Every fillet centre for radius `r` between the carriers, with its tangent points. */
export function filletCandidates(ka: Carrier, kb: Carrier, r: number): { C: P; ta: P; tb: P }[] {
  const out: { C: P; ta: P; tb: P }[] = [];
  for (const A of offsets(ka, r))
    for (const B of offsets(kb, r))
      for (const x of crossings(A, B, { infiniteA: true, infiniteB: true, tol: 1e-9 })) {
        const C: P = [x.at[0], x.at[1]];
        const ta = touch(ka, C, r), tb = touch(kb, C, r);
        if (ta && tb && dist(ta, tb) > 1e-9 && !out.some((o) => dist(o.C, C) < 1e-9)) out.push({ C, ta, tb });
      }
  return out;
}

/** Constraints that measure a line's old length, which cutting it back would contradict (an arc keeps its radius). */
const measuresExtent = (k: SConstraint, e: SEntity) =>
  e.type === "line" && (((k.type === "length" || k.type === "midpoint") && k.line === e.id) || (k.type === "equal" && (k.a === e.id || k.b === e.id)));

export interface FilletCurvesOptions {
  /** The point where the two curves meet, when the fillet rounds that corner (cornerPicks). */
  corner?: string;
  /** Trim to blend: circles the fillet leaves between two blends are trimmed to them. */
  trim?: boolean;
}

/** Where along entity `e` point `T` lies: a line's [0, 1], an arc's angle from its start (−1 when off a line's ends or the arc). */
function spanAt(s: Sketch, e: SEntity, T: P, tol: number): number {
  const P0 = pointMap(s);
  const xy = (id: string): P => {
    const q = P0.get(id)!;
    return [q.x, q.y];
  };
  if (e.type === "line") {
    const A = xy(e.p1), B = xy(e.p2), d = sub(B, A), L2 = d[0] * d[0] + d[1] * d[1];
    const t = ((T[0] - A[0]) * d[0] + (T[1] - A[1]) * d[1]) / L2;
    const e2 = tol / Math.sqrt(L2);
    return t < -e2 || t > 1 + e2 ? -1 : Math.max(0, Math.min(1, t));
  }
  if (e.type === "arc") {
    const c = xy(e.center), st = xy(e.start), en = xy(e.end);
    const a0 = Math.atan2(st[1] - c[1], st[0] - c[0]);
    const sweep = ccw(a0, Math.atan2(en[1] - c[1], en[0] - c[0])) || TAU;
    let t = ccw(a0, Math.atan2(T[1] - c[1], T[0] - c[0]));
    const e2 = tol / Math.max(1e-12, dist(c, st));
    if (t > TAU - e2) t = 0;
    return t > sweep + e2 ? -1 : t;
  }
  return 0;
}

/**
 * The fillet of radius `r` between curves `a` and `b` (each picked at a
 * point), as a new sketch. See the module comment.
 */
export function filletCurves(s: Sketch, a: CurvePick, b: CurvePick, r: number, o: FilletCurvesOptions = {}): FilletCurvesResult {
  if (!(r > 0) || !Number.isFinite(r)) return { ok: false, error: "Enter a radius greater than zero." };
  if (a.id === b.id) return { ok: false, error: "Pick two different curves." };
  const ea = s.entities.find((e) => e.id === a.id), eb = s.entities.find((e) => e.id === b.id);
  if (!ea || !eb || isRef(a.id) || isRef(b.id) || !FILLETABLE.has(ea.type) || !FILLETABLE.has(eb.type)) {
    return { ok: false, error: "A fillet joins lines, arcs and circles. Pick two of those." };
  }
  const ka = carrierOf(s, ea), kb = carrierOf(s, eb);
  if (!ka || !kb) return { ok: false, error: "One of these curves has no size, so there is nothing to round." };
  let cands = filletCandidates(ka, kb, r);
  if (!cands.length) return { ok: false, error: `No arc of radius ${formatLength(r)} touches both of these. Try another radius.` };
  const P0c = pointMap(s);
  const cornerAt = o.corner ? P0c.get(o.corner) : undefined;
  let best: { C: P; ta: P; tb: P };
  if (cornerAt) {
    // A corner: the fillet sits in it, touching each curve between the corner and its far end.
    const K: P = [cornerAt.x, cornerAt.y];
    const tol = 1e-7 * Math.max(1, r, Math.abs(K[0]), Math.abs(K[1]));
    cands = cands.filter((c) => spanAt(s, ea, c.ta, tol) >= 0 && spanAt(s, eb, c.tb, tol) >= 0 && dist(c.ta, K) > tol && dist(c.tb, K) > tol);
    if (!cands.length) return { ok: false, error: `A radius of ${formatLength(r)} doesn't fit in this corner: try a smaller one.` };
    best = cands.reduce((x, y) => (dist(x.ta, K) + dist(x.tb, K) <= dist(y.ta, K) + dist(y.tb, K) ? x : y));
  } else {
    best = cands.reduce((x, y) => (dist(x.ta, a.at) + dist(x.tb, b.at) <= dist(y.ta, a.at) + dist(y.tb, b.at) ? x : y));
  }
  const { C, ta, tb } = best;

  // A T or a crossing: split a through-curve where the other meets it, then round the piece at the corner.
  if (!o.corner) {
    const t = splitAtJunction(s, ea, eb, a.at, ta, o) ?? splitAtJunction(s, eb, ea, b.at, tb, o);
    if (t) {
      const pa = t.picked === a.id ? { id: t.piece, at: a.at } : a;
      const pb = t.picked === b.id ? { id: t.piece, at: b.at } : b;
      return filletCurves(t.sketch, pa, pb, r, o);
    }
  }

  const used = new Set<string>([...s.points.map((p) => p.id), ...s.entities.map((e) => e.id)]);
  const fresh = (prefix: string) => {
    let i = 1;
    while (used.has(`${prefix}${i}`)) i++;
    used.add(`${prefix}${i}`);
    return `${prefix}${i}`;
  };
  const ida = fresh("p"), idb = fresh("p"), idc = fresh("p"), aid = fresh("a");
  let points = [...s.points, { id: ida, x: ta[0], y: ta[1] }, { id: idb, x: tb[0], y: tb[1] }, { id: idc, x: C[0], y: C[1] }];
  let constraints: SConstraint[] = [...s.constraints];
  const replaced: string[] = [];
  const P0 = pointMap(s);
  const xy = (id: string): P => {
    const q = P0.get(id)!;
    return [q.x, q.y];
  };

  /** Whether point `pid` is used by geometry other than `e` (an end joined to the rest of an outline). */
  const joined = (e: SEntity, pid: string) => s.entities.some((x) => x.id !== e.id && x.id !== ea.id && x.id !== eb.id && !isRef(x.id) && entityPoints(x).includes(pid));
  const held: string[] = [];
  /** The curve cut back to its tangent point `T` (new point `tid`), keeping the side it was picked on. */
  const extra: SEntity[] = [];
  /**
   * Where the piece of line `e` kept beyond the junction starts, going from its tangent point `T`
   * toward its end `drop`, or null when the whole rest goes. Past the junction with `other` the line
   * stays, except a chord inside a round curve (it runs on to where the line leaves it), a rest that
   * lies wholly inside one, and a loose overshoot past a line (its end joined to nothing).
   */
  const beyond = (e: Extract<SEntity, { type: "line" }>, other: SEntity, T: P, drop: string): P | null => {
    const oc = curveOf(other, P0);
    if (!oc) return null;
    const D = xy(drop);
    const seg: Curve = { kind: "line", id: e.id, a: T, b: D };
    const L = dist(T, D);
    const eps = 1e-7 * Math.max(1, L);
    const xs = crossings(seg, oc, { tol: 1e-9 })
      .map((x) => ({ at: x.at as P, t: dist(x.at as P, T) }))
      .filter((x) => x.t > eps && x.t < L - eps)
      .sort((x, y) => x.t - y.t);
    if (!xs.length) return null;
    if (oc.kind === "line") return joined(e, drop) ? xs[0].at : null;
    const inside = (q: P) => dist(q, oc.c) < oc.r - eps;
    if (inside(T)) return xs[0].at;
    if (xs.length > 1) return xs[1].at;
    return inside(D) ? null : xs[0].at;
  };
  /** Where line `e`'s carrier meets `other`'s carrier nearest `T` (not at T), or null. */
  const cornerOf = (e: Extract<SEntity, { type: "line" }>, other: SEntity, T: P): P | null => {
    const k = carrierOf(s, other);
    if (!k) return null;
    const A = xy(e.p1), B = xy(e.p2);
    const la: Curve = { kind: "line", id: "", a: A, b: B };
    const lb: Curve = k.kind === "line" ? { kind: "line", id: "", a: k.a, b: [k.a[0] + k.d[0], k.a[1] + k.d[1]] } : { kind: "circle", id: "", c: k.c, r: k.r };
    const eps = 1e-7 * Math.max(1, dist(A, B));
    let best: P | null = null;
    for (const x of crossings(la, lb, { infiniteA: true, infiniteB: true, tol: 1e-9 })) {
      const q = x.at as P;
      if (dist(q, T) > eps && (!best || dist(q, T) < dist(best, T))) best = q;
    }
    return best;
  };
  const cut = (e: SEntity, T: P, pick: P, tid: string, other: SEntity): SEntity => {
    // At a corner, the corner's end goes: each curve keeps its far side.
    if (o.corner && e.type === "line" && (e.p1 === o.corner || e.p2 === o.corner)) {
      replaced.push(o.corner);
      return e.p1 === o.corner ? { ...e, p1: tid } : { ...e, p2: tid };
    }
    if (o.corner && e.type === "arc" && (e.start === o.corner || e.end === o.corner)) {
      replaced.push(o.corner);
      return e.start === o.corner ? { ...e, start: tid } : { ...e, end: tid };
    }
    if (e.type === "line") {
      const A = xy(e.p1), B = xy(e.p2), d = sub(B, A);
      const along = (q: P) => (q[0] - A[0]) * d[0] + (q[1] - A[1]) * d[1];
      // The corner the fillet rounds is where the line meets the other curve's carrier nearest T: the
      // line keeps the side of T away from it, wherever on that arm it was clicked (2D-15: a click
      // between the crossing and T used to keep the overshoot). The clicks choose the fillet; with
      // no such corner (a line missing a circle), the pick beyond T toward p2 keeps [T, p2].
      const J = cornerOf(e, other, T);
      const keepP2 = J ? along(J) < along(T) : along(pick) > along(T);
      const drop = keepP2 ? e.p1 : e.p2;
      // A line that runs on past the other curve (a plate's top edge under a boss) keeps what lies
      // beyond the junction: only the corner the fillet replaces goes (3D-31).
      const X = beyond(e, other, T, drop);
      if (X) {
        // An end of the other curve standing on the line (an arc web's foot) is the joint itself.
        const foot = entityEnds(other).find((id) => {
          const q = P0.get(id);
          return !!q && dist([q.x, q.y], X) < 1e-6 * Math.max(1, dist(A, B));
        });
        const xid = foot ?? fresh("p");
        if (!foot) points.push({ id: xid, x: X[0], y: X[1] });
        const nid = fresh("l");
        extra.push({ type: "line", id: nid, p1: keepP2 ? drop : xid, p2: keepP2 ? xid : drop });
        // The far piece stays on the same line, its new end on the other curve: no new freedom.
        const onE = (p: string) => s.constraints.some((k) => k.type === "point_on_line" && k.p === p && k.line === e.id);
        if (!onE(xid)) constraints.push({ type: "point_on_line", p: xid, line: e.id });
        constraints.push({ type: "point_on_line", p: drop, line: e.id });
        if (!foot) constraints.push(onCurve(xid, other));
      } else {
        replaced.push(drop);
        // A piece split off a longer line (3D-31's right half) was held on it by its ends: the new end
        // takes over that hold, or the piece would be free to turn about its far end.
        for (const k of s.constraints) if (k.type === "point_on_line" && k.p === drop && k.line !== e.id) constraints.push({ ...k, p: tid });
      }
      return keepP2 ? { ...e, p1: tid } : { ...e, p2: tid };
    }
    if (e.type === "arc") {
      const c = xy(e.center), st = xy(e.start);
      const a0 = Math.atan2(st[1] - c[1], st[0] - c[0]);
      const ang = (q: P) => ccw(a0, Math.atan2(q[1] - c[1], q[0] - c[0]));
      // Trim to blend: an end joined to more of the outline stays; the fillet's end is held on the arc
      // and the piece between blends goes (trimToBlends).
      if (o.trim && joined(e, ang(pick) > ang(T) ? e.start : e.end)) {
        constraints.push({ type: "point_on_circle", p: tid, circle: e.id });
        held.push(e.id);
        return e;
      }
      if (ang(pick) > ang(T)) {
        replaced.push(e.start);
        return { ...e, start: tid };
      }
      replaced.push(e.end);
      return { ...e, end: tid };
    }
    // A full circle stays whole; the arc's end is held on it.
    constraints.push({ type: "point_on_circle", p: tid, circle: e.id });
    held.push(e.id);
    return e;
  };
  let entities = s.entities.map((e) => (e.id === ea.id ? cut(ea, ta, a.at, ida, eb) : e.id === eb.id ? cut(eb, tb, b.at, idb, ea) : e));
  entities.push(...extra);
  // Measures of a cut line's old length no longer hold.
  constraints = constraints.filter((k) => !(measuresExtent(k, ea) || measuresExtent(k, eb)));

  // The short way round, counter-clockwise from start to end.
  const z = (ta[0] - C[0]) * (tb[1] - C[1]) - (ta[1] - C[1]) * (tb[0] - C[0]);
  const [st, en] = z > 0 ? [ida, idb] : [idb, ida];
  entities = [...entities, { type: "arc", id: aid, center: idc, start: st, end: en }];
  constraints.push({ type: "tangent", a: ea.id, b: aid }, { type: "tangent", a: eb.id, b: aid }, { type: "radius", circle: aid, r });

  // An end the cut left behind goes, with what referred only to it (a corner's coincidence).
  const stillUsed = new Set(entities.flatMap(entityPoints));
  const gone = new Set(replaced.filter((p) => !stillUsed.has(p)));
  if (gone.size) {
    points = points.filter((p) => !gone.has(p.id));
    constraints = constraints.filter((k) => !constraintRefs(k).some((id) => gone.has(id)));
  }
  let out: Sketch = { ...s, points, entities, constraints };
  if (o.trim) out = trimBlendsAround(out, held);
  return { ok: true, sketch: out, arc: aid, center: C, t0: ta, t1: tb };
}

/**
 * Curve `e`, which the fillet cuts at `T` keeping the side of `pick`, split
 * where `other` meets it on the side that goes, when that side's end is
 * joined to other geometry: the far part is outline (a base plate's edge on
 * the far side of a web), not an overshoot. Null when nothing needs splitting.
 */
function splitAtJunction(s: Sketch, e: SEntity, other: SEntity, pick: P, T: P, o: FilletCurvesOptions): { sketch: Sketch; picked: string; piece: string } | null {
  if (e.type !== "line" && e.type !== "arc") return null;
  // A line under a circle or arc is cut by `beyond` in filletCurves: past the junction it also drops
  // the chord inside the round (3D-31: a plate's top edge under a boss). Splitting it here first would
  // keep that chord as outline, and the boss could never be trimmed to the blends.
  if (e.type === "line" && (other.type === "circle" || other.type === "arc")) return null;
  const P0 = pointMap(s);
  const k = curveOf(e, P0), ko = curveOf(other, P0);
  if (!k || !ko || k.kind === "circle") return null;
  // Where along `e` a point lies: a line's [0, 1], an arc's angle from its start.
  const along = (q: P) =>
    k.kind === "line"
      ? ((q[0] - k.a[0]) * (k.b[0] - k.a[0]) + (q[1] - k.a[1]) * (k.b[1] - k.a[1])) / ((k.b[0] - k.a[0]) ** 2 + (k.b[1] - k.a[1]) ** 2)
      : ccw(k.a0, Math.atan2(q[1] - k.c[1], q[0] - k.c[0]));
  const tT = along(T);
  const keepsEnd = along(pick) > tT;
  const dropEnd = e.type === "line" ? (keepsEnd ? e.p1 : e.p2) : keepsEnd ? e.start : e.end;
  const lo = keepsEnd ? 0 : tT, hi = keepsEnd ? tT : k.kind === "line" ? 1 : k.sweep;
  // Trim to blend holds an arc whose cut-off end is joined (cut), so there is nothing to split.
  if (o.trim && e.type === "arc") return null;
  const joinedElsewhere = s.entities.some((x) => x.id !== e.id && x.id !== other.id && !isRef(x.id) && entityPoints(x).includes(dropEnd));
  if (!joinedElsewhere) return null;
  const size = k.kind === "line" ? dist(k.a, k.b) : k.r * k.sweep;
  const gap = Math.max(1e-7, size * 1e-6) / (k.kind === "line" ? size : k.r);
  // The meeting point nearest the fillet, strictly inside the part that would go.
  let X: P | null = null;
  for (const x of crossings(k, ko, { tol: 1e-7 * Math.max(1, size) })) {
    const t = along(x.at);
    if (t <= lo + gap || t >= hi - gap) continue;
    if (!X || Math.abs(t - tT) < Math.abs(along(X) - tT)) X = x.at;
  }
  if (!X) return null;
  // The other curve's end at the junction becomes the joint of the two pieces.
  const end = entityEnds(other).find((id) => {
    const q = P0.get(id);
    return !!q && dist([q.x, q.y], X!) < 1e-6 * Math.max(1, size);
  });
  const res = split(s, { entity: e.id, at: X, crossing: end ? null : other.id, point: end ?? null });
  if (!res.ok) return null;
  // split keeps `e` from its start to the joint and adds `second` from the joint on.
  const startGoes = dropEnd === (e.type === "line" ? e.p1 : e.start);
  return { sketch: res.sketch, picked: e.id, piece: startGoes ? res.second : e.id };
}

/**
 * Picks for a fillet at point `pid` where two curves meet that are not both
 * lines (a line and an arc, two arcs): a point a quarter of the way along
 * each curve from the corner, so each keeps its far side. Null when the
 * point is not such a corner.
 */
export function cornerPicks(s: Sketch, pid: string, skip?: ReadonlySet<string>): [CurvePick, CurvePick] | null {
  // The axes run from the origin: they are references, not sides of a corner there; nor is construction (`skip`).
  const owners = s.entities.filter((e) => !isRef(e.id) && !skip?.has(e.id) && ((e.type === "line" && (e.p1 === pid || e.p2 === pid)) || (e.type === "arc" && (e.start === pid || e.end === pid))));
  if (owners.length !== 2) return null;
  const P0 = pointMap(s);
  const xy = (id: string): P => {
    const q = P0.get(id)!;
    return [q.x, q.y];
  };
  const picks = owners.map((e): CurvePick => {
    if (e.type === "line") {
      const at = xy(pid), far = xy(e.p1 === pid ? e.p2 : e.p1);
      return { id: e.id, at: [at[0] + (far[0] - at[0]) * 0.25, at[1] + (far[1] - at[1]) * 0.25] };
    }
    const arc = e as Extract<SEntity, { type: "arc" }>;
    const c = xy(arc.center), st = xy(arc.start), en = xy(arc.end);
    const a0 = Math.atan2(st[1] - c[1], st[0] - c[0]);
    const sweep = ccw(a0, Math.atan2(en[1] - c[1], en[0] - c[0])) || TAU;
    const R = dist(c, st);
    const t = arc.start === pid ? a0 + sweep * 0.25 : a0 + sweep * 0.75;
    return { id: e.id, at: [c[0] + R * Math.cos(t), c[1] + R * Math.sin(t)] };
  });
  return [picks[0], picks[1]];
}

/**
 * The point two curves share as an end (a line's p1 or p2, an arc's start or end), if any: two
 * curves picked one after the other that meet there are that corner (2d-c-09).
 */
export function sharedEnd(s: Sketch, a: string, b: string): string | null {
  const ea = s.entities.find((e) => e.id === a), eb = s.entities.find((e) => e.id === b);
  if (!ea || !eb || a === b) return null;
  const ends = new Set(entityEnds(eb));
  return entityEnds(ea).find((p) => ends.has(p)) ?? null;
}
