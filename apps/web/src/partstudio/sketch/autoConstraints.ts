/**
 * Automatic constraints: what the drawing tools and point drags attach on
 * their own (coincident, on-curve, midpoint, horizontal, vertical, parallel,
 * perpendicular, tangent, equal), kept honest in three ways.
 *
 * - The pointer's badge shows exactly what the click will add: the click is
 *   drawn on a scratch copy and the constraints it gained are listed
 *   (`clickGlyphs`), so a symbol never promises what the commit won't do.
 * - Nothing inferred over-defines the sketch: after the edit, the solver is
 *   asked, and inferred constraints that are redundant (they free no degree
 *   of freedom) or conflicting are dropped, least telling first
 *   (`pruneInferred`). Constraints the user typed (dimensions) are never touched.
 * - A dragged point snaps to points and curves and, on release, joins what it
 *   snapped to (`dragSnap`), as a click would.
 */
import { constraintKind, type ConstraintKind } from "./icons/constraints";
import { curveSnap, infer, type Inference, type Snap } from "./inference";
import { REF_ORIGIN } from "./refs";
import { drawArc, drawCircle, drawLine, drawPoint, type Click } from "./draw";
import { entityPoints, type SConstraint, type Sketch, type SolveResult } from "./sketchModel";
import type { Tool } from "./tools";

type Pt = [number, number];

/**
 * The kinds the tools infer, and the order they give way in when the solver
 * says the sketch is over-defined: an equal or a parallel goes before a level
 * line, and a join to a point last.
 */
const AUTO_RANK: Partial<Record<SConstraint["type"], number>> = {
  equal: 0,
  parallel: 1,
  perpendicular: 2,
  horizontal: 3,
  vertical: 3,
  tangent: 4,
  midpoint: 5,
  point_on_line: 6,
  point_on_circle: 6,
  point_on_curve: 6,
  coincident: 7,
  fix: 8,
};

/**
 * What holds a typed coordinate (coordInput.ts applyPins): distances from the origin, or a fix.
 * A typed point the shape already places (an arc's end, on its circle) would be held twice; the
 * hold that adds nothing goes, latest first, so typing never over-defines the sketch.
 */
export const PIN_RANK: Partial<Record<SConstraint["type"], number>> = { h_distance: 0, v_distance: 0, distance: 0, fix: 1, coincident: 2 };

/** Solves `pruneInferred` may spend. */
const PRUNE_TRIALS = 24;

const troubled = (r: SolveResult) => r.status === "redundant" || r.status === "conflicting";

/**
 * `after` (an edit of `before`) without the inferred constraints it added
 * that over-define the sketch: each one, least telling first, is dropped if
 * taking it away frees no degree of freedom (it said nothing new) or ends a
 * conflict. A problem the sketch already had is left to the user.
 */
export function pruneInferred(before: Sketch, after: Sketch, solve: (s: Sketch) => SolveResult | null, ranks: Partial<Record<SConstraint["type"], number>> = AUTO_RANK): Sketch {
  const old = new Set(before.constraints);
  const fresh = after.constraints.filter((c) => !old.has(c) && ranks[c.type] != null);
  if (!fresh.length) return after;
  let cur = after;
  let res = solve(cur);
  if (!res || !troubled(res)) return after;
  const prior = solve(before);
  const order = [...fresh].sort((a, b) => ranks[a.type]! - ranks[b.type]! || after.constraints.indexOf(b) - after.constraints.indexOf(a));
  // Each trial is a full solve, and a conflicting one is slow (~1 s with 200 constraints): an
  // edit that adds hundreds (a pattern) froze the page for minutes. Past the budget it stays as is.
  for (const c of order.slice(0, PRUNE_TRIALS)) {
    const trial: Sketch = { ...cur, constraints: cur.constraints.filter((x) => x !== c) };
    const t = solve(trial);
    if (!t) continue;
    const saidNothing = t.status !== "conflicting" && res.status !== "conflicting" && t.dof === res.dof;
    const endsConflict = res.status === "conflicting" && t.status !== "conflicting";
    if (!saidNothing && !endsConflict) continue;
    cur = trial;
    res = t;
    if (!troubled(res) || (prior && res.status === prior.status && res.dof === prior.dof)) break;
  }
  return cur;
}

/** The ids a constraint names (points, lines, curves). */
function refsOf(c: SConstraint): string[] {
  return Object.entries(c).flatMap(([k, v]) => (k !== "type" && typeof v === "string" ? [v] : []));
}

/** The tools whose clicks `clickGlyphs` can draw on a scratch copy. */
export const GLYPH_TOOLS: ReadonlySet<Tool> = new Set<Tool>(["line", "rect", "circle", "arc", "point"]);

/**
 * The constraints a click of `tool` at `click` would add, as glyph kinds,
 * by drawing it on a scratch copy of the sketch: a join to an existing point
 * (coincident), what it lands on (on-curve, midpoint, origin), and for the
 * shape's last click the relations of the new curve (horizontal, vertical,
 * parallel, perpendicular, tangent, equal). A rectangle's own level and
 * upright sides are the shape, not inference, so they are not listed.
 */
export function clickGlyphs(tool: Tool, s: Sketch, clicks: readonly Click[], click: Click, o: { autoHV: boolean }): ConstraintKind[] {
  if (!GLYPH_TOOLS.has(tool)) return [];
  const kinds = new Set<ConstraintKind>();
  const reused = !!click.id && s.points.some((p) => p.id === click.id);
  if (reused) kinds.add("coincident");
  let after: Sketch;
  try {
    if (!clicks.length || tool === "point" || tool === "rect" || (tool === "arc" && clicks.length < 2)) after = drawPoint(s, click);
    else if (tool === "line") after = drawLine(s, clicks[clicks.length - 1], click, { infer: o.autoHV }).sketch;
    else if (tool === "circle") after = drawCircle(s, clicks[0], Math.hypot(click.x - clicks[0].x, click.y - clicks[0].y), { through: click.id, equal: click.snap?.equal });
    else after = drawArc(s, clicks[0], clicks[1], click);
  } catch {
    return [...kinds];
  }
  const had = new Set(s.points.map((p) => p.id));
  const ents = new Set(s.entities.map((e) => e.id));
  // The click's own point: reused, or the last one the shape made (it materializes its clicks in order).
  const own = new Set<string>(after.entities.filter((e) => !ents.has(e.id)).map((e) => e.id));
  const pointId = reused ? click.id : after.points.filter((p) => !had.has(p.id)).at(-1)?.id;
  if (pointId && (tool !== "circle" || !clicks.length)) own.add(pointId);
  const old = new Set(s.constraints);
  for (const c of after.constraints) {
    if (old.has(c) || !refsOf(c).some((id) => own.has(id))) continue;
    const k = constraintKind(c);
    if (k) kinds.add(k);
  }
  return [...kinds];
}

/** Snaps a drag attaches through: points and curves, never the guides (they only line up). */
const ATTACHING = new Set(["end", "mid", "center", "origin", "quad", "intersection", "axis", "on"]);

/** The constraints that join point `p` to what `snap` landed on. */
function joinTo(p: string, snap: Snap, s: Sketch): SConstraint[] {
  const onCurve = (curve: string): SConstraint => {
    const e = s.entities.find((x) => x.id === curve);
    if (!e || e.type === "line") return { type: "point_on_line", p, line: curve };
    if (e.type === "circle" || e.type === "arc") return { type: "point_on_circle", p, circle: curve };
    return { type: "point_on_curve", p, curve };
  };
  switch (snap.kind) {
    case "end":
    case "center":
      // A model vertex (a reference, no sketch point) only places the point.
      return snap.id ? [{ type: "coincident", a: p, b: snap.id }] : [];
    case "origin":
      return [{ type: "coincident", a: p, b: REF_ORIGIN }];
    case "mid":
      return snap.midOf ? [{ type: "midpoint", p, line: snap.midOf }] : [];
    case "intersection":
      return [snap.on, snap.on2].filter((x): x is string => !!x).map(onCurve);
    default:
      return snap.on ? [onCurve(snap.on)] : [];
  }
}

/** Whether `s` already holds `c` (a coincidence either way round). */
function holds(s: Sketch, c: SConstraint): boolean {
  const key = JSON.stringify(c);
  return s.constraints.some((x) => JSON.stringify(x) === key || (c.type === "coincident" && x.type === "coincident" && x.a === c.b && x.b === c.a));
}

/**
 * Where a dragged point `pointId` at `pt` snaps, and what it would join on
 * release: another point (coincident), a line's midpoint, the origin, an
 * axis, or a curve under it (on-curve). Its own curves, and their other
 * points, are left out, so a line never snaps onto itself.
 */
export function dragSnap(s: Sketch, pointId: string, pt: Pt, radius: number): { inf: Inference; constraints: SConstraint[] } | null {
  if (!(radius > 0)) return null;
  const own = s.entities.filter((e) => entityPoints(e).includes(pointId));
  const ownIds = new Set(own.map((e) => e.id));
  const siblings = new Set(own.flatMap(entityPoints));
  const rest: Sketch = {
    ...s,
    points: s.points.filter((p) => p.id !== pointId && !siblings.has(p.id)),
    entities: s.entities.filter((e) => !ownIds.has(e.id)),
  };
  const base = infer(rest, pt, { snapRadius: radius });
  const snap = base.snap && ATTACHING.has(base.snap.kind) ? base.snap : curveSnap(rest, pt, radius);
  if (!snap) return null;
  const constraints = joinTo(pointId, snap, s).filter((c) => !holds(s, c));
  return { inf: { at: snap.at, snap, guides: [] }, constraints };
}
