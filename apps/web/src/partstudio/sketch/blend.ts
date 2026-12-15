/**
 * Tangent blends between circles and arcs: the common tangent line, and
 * trimming circles back to the blends that touch them.
 *
 * Book outlines ("two bosses joined by tangent arcs", a lever's straight
 * sides tangent to its end bosses) are circles plus blends. Without these a
 * person computes each tangent point by trigonometry and types it, then
 * trims every circle by hand.
 *
 * - `tangentLine`: the line tangent to two circles/arcs (outer or crossing,
 *   the one whose contacts lie nearest the picks), or from a point to a
 *   circle. Each end lies on its curve and the line stays tangent there
 *   (tangency.ts form, so the solver keeps full rank); it survives solving.
 * - `trimToBlends`: once a circle is touched by two or more blends and each
 *   of them is tied in at its far end, the spans of it between blends that
 *   the outline runs past are removed with Trim (trim.ts), so the circle
 *   becomes the arc the outline follows. Which span goes is read from the
 *   blends themselves: an outline arriving at a contact carries on round the
 *   circle in the direction it was travelling.
 *
 * Pure: the caller solves and commits.
 */
import { SketchEdit } from "./tools/build";
import { tangentJoint } from "./tools/tangency";
import { hiddenIds, tagsOf } from "./tools/meta";
import { isRef } from "./refs";
import { entityEnds, pointMap, type SEntity, type Sketch } from "./sketchModel";
import { trimAt, trimPiece } from "./trim";
import { anyCurvesOf, distanceTo, endsOf, type Pt } from "./curves";
import type { CurvePick } from "./filletCurves";

type P = [number, number];
const sub = (a: P, b: P): P => [a[0] - b[0], a[1] - b[1]];
const add = (a: P, b: P): P => [a[0] + b[0], a[1] + b[1]];
const mul = (a: P, k: number): P => [a[0] * k, a[1] * k];
const dot = (a: P, b: P) => a[0] * b[0] + a[1] * b[1];
const len = (a: P) => Math.hypot(a[0], a[1]);
const dist = (a: P, b: P) => len(sub(a, b));
/** Turned a quarter counter-clockwise. */
const perp = (a: P): P => [-a[1], a[0]];
const TAU = 2 * Math.PI;
const ccw = (from: number, to: number) => (((to - from) % TAU) + TAU) % TAU;

interface Round {
  c: P;
  r: number;
}

/** A circle's or arc's centre and radius. */
function roundOf(s: Sketch, e: SEntity | undefined): Round | null {
  if (!e) return null;
  const P0 = pointMap(s);
  const xy = (id: string): P | null => {
    const q = P0.get(id);
    return q ? [q.x, q.y] : null;
  };
  if (e.type === "circle") {
    const c = xy(e.center);
    return c && e.r > 0 ? { c, r: e.r } : null;
  }
  if (e.type === "arc") {
    const c = xy(e.center), st = xy(e.start);
    return c && st && dist(c, st) > 0 ? { c, r: dist(c, st) } : null;
  }
  return null;
}

/** The (up to four) lines tangent to two circles: their contact points. */
export function commonTangents(a: Round, b: Round): { ta: P; tb: P; crossing: boolean }[] {
  const v0 = sub(b.c, a.c);
  const d = len(v0);
  if (d < 1e-12) return [];
  const v: P = [v0[0] / d, v0[1] / d];
  const out: { ta: P; tb: P; crossing: boolean }[] = [];
  // k = 1: both circles on the same side of the line (outer); k = -1: the line passes between them.
  for (const k of [1, -1]) {
    const rb = k * b.r;
    const c = (a.r - rb) / d;
    if (c * c > 1 + 1e-12) continue;
    const h0 = Math.sqrt(Math.max(0, 1 - c * c));
    for (const h of h0 > 1e-12 ? [h0, -h0] : [0]) {
      const n = add(mul(v, c), mul(perp(v), h));
      out.push({ ta: add(a.c, mul(n, a.r)), tb: add(b.c, mul(n, rb)), crossing: k < 0 });
    }
  }
  return out;
}

/** The (up to two) contact points of lines from `p` tangent to a circle. */
export function pointTangents(p: P, k: Round): P[] {
  const v0 = sub(p, k.c);
  const d = len(v0);
  if (d <= k.r * (1 + 1e-12)) return [];
  const v: P = [v0[0] / d, v0[1] / d];
  const c = k.r / d;
  const h = Math.sqrt(1 - c * c);
  return [h, -h].map((x) => add(k.c, mul(add(mul(v, c), mul(perp(v), x)), k.r)));
}

export type TangentLineResult = { ok: true; sketch: Sketch; line: string; t0: P; t1: P } | { ok: false; error: string };

/** The second pick of a tangent line: another circle or arc, or a point (an existing one, or a spot). */
export type TangentTarget = { kind: "curve"; pick: CurvePick } | { kind: "point"; id: string | null; at: P };

const ROUND = new Set(["circle", "arc"]);

/**
 * The line tangent to curve `a` (a circle or arc picked near `a.at`) and
 * `b`: a second circle or arc (the common tangent whose contacts lie nearest
 * the two picks) or a point (the tangent from it nearest the pick on `a`).
 * With `trim`, circles that now carry two blends are trimmed to them.
 */
export function tangentLine(s: Sketch, a: CurvePick, b: TangentTarget, o: { trim?: boolean } = {}): TangentLineResult {
  const ea = s.entities.find((e) => e.id === a.id);
  if (!ea || isRef(a.id) || !ROUND.has(ea.type)) return { ok: false, error: "A tangent line starts on a circle or an arc. Click one." };
  const ka = roundOf(s, ea);
  if (!ka) return { ok: false, error: "That circle has no size." };
  const ed = new SketchEdit(s);
  let t0: P, t1: P, p0: string, p1: string;
  const touched: string[] = [a.id];
  if (b.kind === "curve") {
    if (b.pick.id === a.id) return { ok: false, error: "Pick a second circle or arc, or a point." };
    const eb = s.entities.find((e) => e.id === b.pick.id);
    if (!eb || isRef(b.pick.id) || !ROUND.has(eb.type)) return { ok: false, error: "A tangent line joins two circles or arcs, or a point and a circle. Pick a circle or arc." };
    const kb = roundOf(s, eb);
    if (!kb) return { ok: false, error: "That circle has no size." };
    const cands = commonTangents(ka, kb);
    if (!cands.length) return { ok: false, error: "One of these circles is inside the other, so no line touches both." };
    const best = cands.reduce((x, y) => (dist(x.ta, a.at) + dist(x.tb, b.pick.at) <= dist(y.ta, a.at) + dist(y.tb, b.pick.at) ? x : y));
    if (dist(best.ta, best.tb) < 1e-9) return { ok: false, error: "These circles touch there: there is no line between them." };
    [t0, t1] = [best.ta, best.tb];
    p0 = ed.point(t0);
    p1 = ed.point(t1);
    const line = ed.line(p0, p1);
    ed.add({ type: "point_on_circle", p: p0, circle: a.id }, { type: "point_on_circle", p: p1, circle: eb.id });
    tangentJoint(ed, line, a.id, p0);
    tangentJoint(ed, line, eb.id, p1);
    touched.push(eb.id);
  } else {
    const cands = pointTangents(b.at, ka);
    if (!cands.length) return { ok: false, error: "That point is inside the circle, so no line from it touches the circle." };
    const best = cands.reduce((x, y) => (dist(x, a.at) <= dist(y, a.at) ? x : y));
    [t0, t1] = [best, b.at];
    p0 = ed.point(t0);
    p1 = b.id && s.points.some((q) => q.id === b.id) ? b.id : ed.point(b.at);
    const line = ed.line(p0, p1);
    ed.add({ type: "point_on_circle", p: p0, circle: a.id });
    tangentJoint(ed, line, a.id, p0);
  }
  const lineId = ed.made[0];
  let out = ed.done();
  if (o.trim) out = trimBlendsAround(out, touched);
  return { ok: true, sketch: out, line: lineId, t0, t1 };
}

/** Whether `x` is held tangent to `id` (a Tangent, or the hidden form tangency.ts makes). */
function tangentPair(s: Sketch, x: string, id: string): boolean {
  return s.constraints.some((c) => {
    const t = tagsOf(c).tangentOf;
    if (t) return (t[0] === x && t[1] === id) || (t[0] === id && t[1] === x);
    return c.type === "tangent" && ((c.a === x && c.b === id) || (c.a === id && c.b === x));
  });
}

interface Contact {
  /** The blend (line or arc) that touches here. */
  blend: string;
  /** The contact point. */
  p: string;
  /** Its angle about the circle's centre. */
  angle: number;
  /** The outline arriving here carries on round the circle counter-clockwise (else clockwise). */
  onCcw: boolean;
}

/** Where blends (lines and arcs tangent to `e`) end on it, and which way the outline runs on from each. */
function contactsOf(s: Sketch, e: SEntity, k: Round): Contact[] {
  const P0 = pointMap(s);
  const xy = (id: string): P | null => {
    const q = P0.get(id);
    return q ? [q.x, q.y] : null;
  };
  const own = new Set(e.type === "arc" ? [e.start, e.end] : []);
  const tol = 1e-6 * Math.max(1, k.r, len(k.c));
  const out: Contact[] = [];
  for (const x of s.entities) {
    if (x.id === e.id || isRef(x.id) || (x.type !== "line" && x.type !== "arc") || !tangentPair(s, x.id, e.id)) continue;
    const ends: [string, string][] = x.type === "line" ? [[x.p1, x.p2], [x.p2, x.p1]] : [[x.start, x.end], [x.end, x.start]];
    for (const [pid, other] of ends) {
      if (own.has(pid)) continue;
      const p = xy(pid);
      if (!p || Math.abs(dist(p, k.c) - k.r) > tol) continue;
      // The direction the blend travels as it arrives at p.
      let d: P;
      if (x.type === "line") {
        const q = xy(other);
        if (!q) continue;
        d = sub(p, q);
      } else {
        const c = xy(x.center);
        if (!c) continue;
        const t = perp(sub(p, c));
        // Arcs run counter-clockwise from start to end: arriving at the end goes that way, at the start the other.
        d = pid === x.end ? t : mul(t, -1);
      }
      out.push({ blend: x.id, p: pid, angle: Math.atan2(p[1] - k.c[1], p[0] - k.c[0]), onCcw: dot(d, perp(sub(p, k.c))) > 0 });
    }
  }
  return out;
}

/** The far end of blend `x` from its contact `pid`. */
function farEnd(x: SEntity, pid: string): string | null {
  if (x.type === "line") return x.p1 === pid ? x.p2 : x.p1;
  if (x.type === "arc") return x.start === pid ? x.end : x.start;
  return null;
}

/**
 * Whether every blend touching round curve `e` is tied in at its far end:
 * that end joins other drawn geometry (a chain's corner, the line a fillet
 * cut back, a circle already trimmed to an arc), or lies on a circle that
 * carries two blends itself. Until then the outline through `e` is still
 * being drawn, and a trim could remove a side a later blend needs (3D-45:
 * after the two top tangents across three circles, the middle one must keep
 * its bottom for the bottom tangents).
 */
function blendsTied(s: Sketch, e: SEntity, cs: Contact[]): boolean {
  const hidden = hiddenIds(s);
  const P0 = pointMap(s);
  for (const c of cs) {
    const x = s.entities.find((y) => y.id === c.blend);
    const far = x && farEnd(x, c.p);
    if (!x || !far) return false;
    const joined = s.entities.some((y) => y.id !== x.id && y.id !== e.id && !isRef(y.id) && !hidden.has(y.id) && entityEnds(y).includes(far));
    if (joined) continue;
    const q = P0.get(far);
    const onTwice = q && s.entities.some((y) => {
      if (y.id === e.id || y.id === x.id || !ROUND.has(y.type) || !tangentPair(s, x.id, y.id)) return false;
      const k = roundOf(s, y);
      return !!k && Math.abs(dist([q.x, q.y], k.c) - k.r) <= 1e-6 * Math.max(1, k.r, len(k.c)) && contactsOf(s, y, k).length >= 2;
    });
    if (!onTwice) return false;
  }
  return true;
}

/**
 * Whether a span of round curve `e` (counter-clockwise from angle `from`,
 * `span` long) holds a junction: a point on it where another drawn curve
 * ends, so the outline may turn onto it there (2D-06: a window's edges end on
 * a boss). Curves that only cross (a centre line, a lobe, a hole circle) and
 * arcs lying on the same circle (a leftover offset arc) don't count.
 */
function spanHasJunction(s: Sketch, e: SEntity, k: Round, from: number, span: number): boolean {
  const hidden = hiddenIds(s);
  const P0 = pointMap(s);
  const tol = 1e-6 * Math.max(1, k.r, len(k.c));
  const ends = new Map<string, SEntity[]>();
  for (const y of s.entities) {
    if (y.id === e.id || isRef(y.id) || hidden.has(y.id)) continue;
    if (y.type === "arc") {
      const ky = roundOf(s, y);
      if (ky && dist(ky.c, k.c) < tol && Math.abs(ky.r - k.r) < tol) continue;
    }
    for (const q of entityEnds(y)) ends.set(q, [...(ends.get(q) ?? []), y]);
  }
  for (const [pid] of ends) {
    const q = P0.get(pid);
    if (!q || Math.abs(dist([q.x, q.y], k.c) - k.r) > tol * 100) continue;
    const t = ccw(from, Math.atan2(q.y - k.c[1], q.x - k.c[0]));
    const eps = 1e-7;
    if (t > eps && t < span - eps) return true;
  }
  return false;
}

/**
 * Trims circle or arc `id` back to the blends that touch it: every span
 * between two contacts that the outline runs past on both sides (it leaves
 * the first clockwise and the second counter-clockwise) goes, piece by piece
 * when other curves cross it (overlapping lobes, a hole circle touching the
 * boss, a centre line: 3D-15, 3D-37). It waits until the blends are tied in
 * (`blendsTied`), and leaves a span alone that a curve ends on. A circle with
 * fewer than two contacts, or whose contacts disagree, is left alone.
 */
export function trimToBlends(s: Sketch, id: string): Sketch {
  let out = s;
  const e = out.entities.find((x) => x.id === id);
  const k = roundOf(out, e);
  if (!e || !k || (e.type !== "circle" && e.type !== "arc")) return out;
  const cs = contactsOf(out, e, k);
  if (cs.length < 2 || !blendsTied(out, e, cs)) return out;
  const P0 = pointMap(out);
  let a0 = 0, sweep = TAU;
  if (e.type === "arc") {
    const st = P0.get(e.start)!, en = P0.get(e.end)!;
    a0 = Math.atan2(st.y - k.c[1], st.x - k.c[0]);
    sweep = ccw(a0, Math.atan2(en.y - k.c[1], en.x - k.c[0])) || TAU;
  }
  const along = cs.map((c) => ({ ...c, t: ccw(a0, c.angle) })).filter((c) => e.type === "circle" || (c.t > 1e-9 && c.t < sweep - 1e-9));
  along.sort((x, y) => x.t - y.t);
  const n = along.length;
  const spans: { from: number; span: number }[] = [];
  for (let i = 0; i < (e.type === "circle" ? n : n - 1); i++) {
    const lo = along[i], hi = along[(i + 1) % n];
    if (lo.onCcw || !hi.onCcw) continue;
    const span = ccw(lo.angle, hi.angle) || TAU;
    if (!spanHasJunction(out, e, k, lo.angle, span)) spans.push({ from: lo.angle, span });
  }
  // The curve's pieces: a span trimmed out of an arc's middle splits it in two.
  const pieces = [id];
  const tol = 1e-7;
  const rel = (from: number, q: Pt) => {
    const t = ccw(from, Math.atan2(q[1] - k.c[1], q[0] - k.c[0]));
    return t > TAU - tol ? 0 : t;
  };
  for (const sp of spans) {
    // Piece by piece, whatever crosses the span, until nothing of the curve is left in it.
    for (let pass = 0; pass < 24; pass++) {
      let did = false;
      for (let j = 1; j < 64 && !did; j++) {
        const ang = sp.from + (sp.span * j) / 64;
        const at: Pt = [k.c[0] + k.r * Math.cos(ang), k.c[1] + k.r * Math.sin(ang)];
        for (const pid of pieces) {
          const x = out.entities.find((y) => y.id === pid);
          const c = x && anyCurvesOf(out, (y) => y === pid)[0];
          if (!x || !c || distanceTo(c, at) > 1e-6 * Math.max(1, k.r)) continue;
          const piece = trimPiece(out, pid, at);
          if (!piece || piece.whole) continue;
          const ends = endsOf(c);
          const pLo = piece.lo?.at ?? ends[0], pHi = piece.hi?.at ?? ends[1];
          if (!pLo || !pHi) continue;
          const rLo = rel(sp.from, pLo), rHi = rel(sp.from, pHi);
          if (rLo > sp.span + tol || rHi > sp.span + tol || rHi < rLo - tol) continue;
          const r = trimAt(out, pid, piece.polyline[Math.floor(piece.polyline.length / 2)] ?? at);
          if (!r) continue;
          out = r.sketch;
          pieces.push(...r.added.map((a) => a.id));
          did = true;
          break;
        }
      }
      if (!did) break;
    }
  }
  // A piece split off keeps the circle by Equal; when one of its ends is held on the circle (a blend's
  // contact), it already shares the centre and that end, so Equal would be redundant.
  for (const pid of pieces.slice(1)) {
    const piece = out.entities.find((y) => y.id === pid);
    if (piece?.type !== "arc") continue;
    const held = out.constraints.some((q) => q.type === "point_on_circle" && q.circle === id && (q.p === piece.start || q.p === piece.end));
    if (held) out = { ...out, constraints: out.constraints.filter((q) => !(q.type === "equal" && ((q.a === id && q.b === pid) || (q.a === pid && q.b === id)))) };
  }
  return out;
}

/**
 * Trim to blend after a blend touched curves `ids`: each is trimmed once its
 * blends are tied in, and so is every circle one blend away, since the new
 * blend may be what ties that one in (a row of bosses closes at its last
 * tangent, not at the boss it touches).
 */
export function trimBlendsAround(s: Sketch, ids: string[]): Sketch {
  let out = s;
  for (const id of ids) out = trimToBlends(out, id);
  const near = new Set<string>();
  for (const id of ids) {
    const e = out.entities.find((x) => x.id === id);
    const k = roundOf(out, e);
    if (!e || !k) continue;
    for (const c of contactsOf(out, e, k)) {
      for (const y of out.entities) {
        if (y.id === id || ids.includes(y.id) || !ROUND.has(y.type) || isRef(y.id) || !tangentPair(out, c.blend, y.id)) continue;
        near.add(y.id);
      }
    }
  }
  for (const id of near) out = trimToBlends(out, id);
  return out;
}

/**
 * What an edit removes from the sketch, as polylines (drawn in red while a
 * fillet is sized, so the side it keeps is plain before Enter: 2D-15). Every
 * stretch of a curve that changed or went, sampled along it, that no curve of
 * `after` covers any more. Hidden helpers are left out.
 */
export function removedPieces(before: Sketch, after: Sketch, polyline: (e: SEntity, P: ReturnType<typeof pointMap>) => Pt[]): Pt[][] {
  const kept = new Map(after.entities.map((e) => [e.id, JSON.stringify(e)]));
  const hidden = hiddenIds(before);
  const P0 = pointMap(before);
  const P1 = pointMap(after);
  const moved = (e: SEntity) => (["p1", "p2", "start", "end", "center"] as const).some((k) => {
    const id = (e as Record<string, unknown>)[k];
    if (typeof id !== "string") return false;
    const a = P0.get(id), b = P1.get(id);
    return !b || !a || a.x !== b.x || a.y !== b.y;
  });
  const changed = before.entities.filter((e) => !isRef(e.id) && !hidden.has(e.id) && (kept.get(e.id) !== JSON.stringify(e) || moved(e)));
  if (!changed.length) return [];
  const hiddenAfter = hiddenIds(after);
  const curves = anyCurvesOf(after, (id) => !isRef(id) && !hiddenAfter.has(id));
  const out: Pt[][] = [];
  for (const e of changed) {
    const raw = polyline(e, P0);
    let size = 0;
    for (let i = 1; i < raw.length; i++) size += dist(raw[i - 1], raw[i]);
    const tol = Math.max(1e-6, size * 1e-4);
    // Even samples, so a line (two points) is tested along its length.
    const ps: Pt[] = raw.slice(0, 1);
    for (let i = 1; i < raw.length; i++) {
      const n = Math.max(1, Math.ceil((dist(raw[i - 1], raw[i]) / Math.max(size, 1e-9)) * 200));
      for (let j = 1; j <= n; j++) ps.push([raw[i - 1][0] + ((raw[i][0] - raw[i - 1][0]) * j) / n, raw[i - 1][1] + ((raw[i][1] - raw[i - 1][1]) * j) / n]);
    }
    let run: Pt[] = [];
    for (const p of ps) {
      const gone = !curves.some((c) => distanceTo(c, p) < tol);
      if (gone) run.push(p);
      else {
        if (run.length > 1) out.push(run);
        run = [];
      }
    }
    if (run.length > 1) out.push(run);
  }
  return out;
}
