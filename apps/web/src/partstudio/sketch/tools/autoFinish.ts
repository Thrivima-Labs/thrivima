/**
 * Auto-constrain (feat/sketch-depth): the constraints a drawing already
 * shows but does not hold, found and added in one step, typically when a
 * sketch is finished:
 *
 * 1. coincident: two points within the tolerance (ends that nearly meet,
 *    centres that nearly coincide);
 * 2. point on curve: an end lying on another curve's middle (a T-joint);
 * 3. horizontal / vertical: a line within the angle tolerance of level or
 *    upright;
 * 4. tangent: a line and an arc (or two arcs) that share an end and leave it
 *    in the same direction, held the way tangency.ts does (full rank).
 *
 * Each candidate is tried with the real solver and kept only if the sketch
 * stays consistent and not redundant, and nothing moves further than the
 * tolerance: so it never fights a dimension or redraws what the user drew.
 * The result says what was added and the degrees of freedom before and after.
 */
import { anyCurveOf } from "../curves";
import { constraintRefs, entityEnds, entityPoints, pointMap, type SConstraint, type SEntity, type SolveResult, type Sketch } from "../sketchModel";
import { dist, SketchEdit, type P } from "./build";
import { hiddenIds, tagsOf } from "./meta";
import { tangentJoint } from "./tangency";

export interface AutoReport {
  added: Record<"coincident" | "point_on_curve" | "horizontal" | "vertical" | "tangent", number>;
  /** Candidates the solver turned down (redundant, conflicting, or they would move geometry). */
  declined: number;
  dofBefore: number;
  dofAfter: number;
}

export type AutoResult = { ok: true; sketch: Sketch; report: AutoReport } | { ok: false; error: string };

const unitDir = (a: P, b: P): P => {
  const l = dist(a, b) || 1;
  return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
};

export function autoConstrain(s: Sketch, construction: Iterable<string>, solve: (s: Sketch) => SolveResult | null, o: { tol?: number; angleDeg?: number } = {}): AutoResult {
  const tol = o.tol ?? 0.01;
  const ang = ((o.angleDeg ?? 0.5) * Math.PI) / 180;
  const first = solve(s);
  if (!first) return { ok: false, error: "The sketch could not be solved." };
  if (first.status === "conflicting") return { ok: false, error: "The sketch has conflicting constraints: fix those first." };
  const hidden = hiddenIds(s);
  const cons = new Set(construction);
  const drawn = s.entities.filter((e) => !hidden.has(e.id) && !cons.has(e.id));
  const P0 = pointMap(s);
  const xy = (id: string): P | null => {
    const p = P0.get(id);
    return p ? [p.x, p.y] : null;
  };
  // Points in drawn geometry (not helpers' private ones).
  const pts = [...new Set(drawn.flatMap(entityPoints))];
  const already = new Set<string>();
  for (const k of s.constraints) {
    if (k.type === "coincident") already.add([k.a, k.b].sort().join("|"));
    if (k.type === "horizontal" || k.type === "vertical") already.add(`hv|${k.line}`);
    const tg = tagsOf(k).tangentOf;
    if (k.type === "tangent") already.add(`t|${[k.a, k.b].sort().join("|")}`);
    if (tg) already.add(`t|${[...tg].sort().join("|")}`);
    if (k.type === "point_on_line" || k.type === "point_on_circle" || k.type === "point_on_curve" || k.type === "midpoint") already.add(`on|${k.p}`);
  }
  const fixedish = new Set(s.constraints.filter((k) => k.type === "fix").map((k) => (k as { p: string }).p));

  // `allow`: how far the candidate may move geometry (its own tolerance: an angle over a length).
  type Cand = { kind: keyof AutoReport["added"]; apply: (ed: SketchEdit) => void; allow?: number };
  const cands: Cand[] = [];
  // 1. coincident points
  for (let i = 0; i < pts.length; i++)
    for (let j = i + 1; j < pts.length; j++) {
      const a = xy(pts[i]), b = xy(pts[j]);
      if (!a || !b || dist(a, b) > tol || already.has([pts[i], pts[j]].sort().join("|"))) continue;
      // Two ends of one line are never merged.
      if (drawn.some((e) => entityEnds(e).includes(pts[i]) && entityEnds(e).includes(pts[j]))) continue;
      if (fixedish.has(pts[i]) && fixedish.has(pts[j])) continue;
      const [p, q] = [pts[i], pts[j]];
      cands.push({ kind: "coincident", apply: (ed) => ed.add({ type: "coincident", a: p, b: q }) });
    }
  // 2. an end on another curve's middle
  const ends = [...new Set(drawn.flatMap(entityEnds))];
  for (const p of ends) {
    if (already.has(`on|${p}`)) continue;
    const at = xy(p);
    if (!at) continue;
    for (const e of drawn) {
      if (entityPoints(e).includes(p)) continue;
      const c = anyCurveOf(e, P0);
      if (!c || c.kind === "spline" || c.kind === "ellipse") continue;
      const near = c.kind === "line" ? onSegment(c.a, c.b, at, tol) : Math.abs(dist(at, c.c) - c.r) <= tol && (c.kind === "circle" || onArc(c, at));
      if (!near) continue;
      // Not at the curve's own end (that is a coincidence, above).
      if (entityEnds(e).some((q) => {
        const qq = xy(q);
        return qq && dist(qq, at) <= tol;
      })) continue;
      const k: SConstraint = e.type === "line" ? { type: "point_on_line", p, line: e.id } : { type: "point_on_circle", p, circle: e.id };
      cands.push({ kind: "point_on_curve", apply: (ed) => ed.add(k) });
      break;
    }
  }
  // 3. level and upright lines
  for (const e of drawn) {
    if (e.type !== "line" || already.has(`hv|${e.id}`)) continue;
    const a = xy(e.p1), b = xy(e.p2);
    if (!a || !b || dist(a, b) < tol) continue;
    const t = Math.abs(Math.atan2(b[1] - a[1], b[0] - a[0]));
    const allow = tol + dist(a, b) * Math.sin(ang);
    if (Math.min(t, Math.PI - t) <= ang) cands.push({ kind: "horizontal", apply: (ed) => ed.add({ type: "horizontal", line: e.id }), allow });
    else if (Math.abs(t - Math.PI / 2) <= ang) cands.push({ kind: "vertical", apply: (ed) => ed.add({ type: "vertical", line: e.id }), allow });
  }
  // 4. tangent joints
  const leaving = (e: SEntity, p: string): P | null => {
    if (e.type === "line") {
      const a = xy(e.p1), b = xy(e.p2);
      if (!a || !b) return null;
      return p === e.p1 ? unitDir(a, b) : unitDir(b, a);
    }
    if (e.type === "arc") {
      const c = xy(e.center), q = xy(p);
      if (!c || !q) return null;
      const r = unitDir(c, q);
      // Counter-clockwise travel leaves the start along +90°, the end backwards.
      return p === e.start ? [-r[1], r[0]] : [r[1], -r[0]];
    }
    return null;
  };
  for (let i = 0; i < drawn.length; i++)
    for (let j = i + 1; j < drawn.length; j++) {
      const a = drawn[i], b = drawn[j];
      if (a.type === "line" && b.type === "line") continue;
      if ((a.type !== "line" && a.type !== "arc") || (b.type !== "line" && b.type !== "arc")) continue;
      if (already.has(`t|${[a.id, b.id].sort().join("|")}`)) continue;
      const shared = entityEnds(a).find((p) => entityEnds(b).includes(p));
      if (!shared) continue;
      const da = leaving(a, shared), db = leaving(b, shared);
      if (!da || !db) continue;
      // Tangent: they leave the joint in opposite directions (one continues the other).
      if (da[0] * db[0] + da[1] * db[1] > -Math.cos(ang)) continue;
      const span = Math.max(...[a, b].flatMap((e) => entityPoints(e).map((p) => xy(p)).filter((q): q is P => !!q).map((q) => dist(q, xy(shared)!))));
      cands.push({ kind: "tangent", apply: (ed) => void tangentJoint(ed, a.id, b.id, shared), allow: tol + span * Math.sin(ang) });
    }

  const added: AutoReport["added"] = { coincident: 0, point_on_curve: 0, horizontal: 0, vertical: 0, tangent: 0 };
  let declined = 0;
  let cur = s;
  let curDof = first.dof;
  const baseRedundant = first.status === "redundant";
  for (const c of cands) {
    const ed = new SketchEdit(cur);
    c.apply(ed);
    const next = ed.done();
    // Skip a candidate whose references a kept one already merged away.
    if (next.constraints.some((k) => constraintRefs(k).some((r) => !next.points.some((p) => p.id === r) && !next.entities.some((e) => e.id === r)))) {
      declined++;
      continue;
    }
    const r = solve(next);
    const moved = r ? Math.max(0, ...r.sketch.points.map((p) => {
      const q = P0.get(p.id);
      return q ? Math.hypot(p.x - q.x, p.y - q.y) : 0;
    })) : Infinity;
    if (!r || r.status === "conflicting" || (r.status === "redundant" && !baseRedundant) || r.max_residual > 1e-6 || moved > (c.allow ?? tol) || r.dof >= curDof) {
      declined++;
      continue;
    }
    cur = next;
    curDof = r.dof;
    added[c.kind]++;
  }
  return { ok: true, sketch: cur, report: { added, declined, dofBefore: first.dof, dofAfter: curDof } };
}

function onSegment(a: P, b: P, p: P, tol: number): boolean {
  const d: P = [b[0] - a[0], b[1] - a[1]];
  const l2 = d[0] * d[0] + d[1] * d[1];
  if (l2 < 1e-24) return false;
  const t = ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / l2;
  if (t <= 0 || t >= 1) return false;
  return Math.hypot(a[0] + t * d[0] - p[0], a[1] + t * d[1] - p[1]) <= tol;
}

function onArc(c: { c: P; a0: number; sweep: number }, p: P): boolean {
  const ang = Math.atan2(p[1] - c.c[1], p[0] - c.c[0]);
  const rel = (((ang - c.a0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  return rel > 1e-9 && rel < c.sweep - 1e-9;
}
