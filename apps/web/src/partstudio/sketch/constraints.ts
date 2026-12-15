/**
 * Which constraints a selection can take, and the constraints they make. One
 * list feeds the Constraints menu, the constraint bar beside the selection,
 * the context menu and the C4 commands (`sketch.constraint.<kind>`).
 */
import type { IconComponent } from "../../ui/icons/types";
import { ConstraintIcons, CONSTRAINT_NAMES, type ConstraintKind } from "./icons/constraints";
import { isRef, withRefs } from "./refs";
import { entityCenter, entityEnds, entityPoints, type SConstraint, type SEntity, type Sketch } from "./sketchModel";

export interface Selection {
  pts: string[];
  ents: SEntity[];
  lines: SEntity[];
  /** Circles and arcs. */
  rounds: SEntity[];
  /** Ellipses, elliptical arcs and splines. */
  curves: SEntity[];
  n: number;
}

const ROUND = new Set<SEntity["type"]>(["circle", "arc"]);

export function selectionOf(sketch0: Sketch, selected: Iterable<string>): Selection {
  const ids = [...selected];
  // The origin and the axes count as a point and lines (refs.ts).
  const sketch = ids.some(isRef) ? withRefs(sketch0) : sketch0;
  const pts = ids.filter((id) => sketch.points.some((p) => p.id === id));
  const ents = ids.map((id) => sketch.entities.find((e) => e.id === id)).filter((e): e is SEntity => !!e);
  return { pts, ents, lines: ents.filter((e) => e.type === "line"), rounds: ents.filter((e) => ROUND.has(e.type)), curves: ents.filter((e) => e.type !== "line" && !ROUND.has(e.type)), n: ids.length };
}

export interface ConstraintOption {
  kind: ConstraintKind;
  label: string;
  icon: IconComponent;
  /** What it needs, in words: the tooltip, and the reason when it does not apply. */
  needs: string;
  ok: boolean;
  make: () => SConstraint[];
}

export const CONSTRAINT_ORDER: readonly ConstraintKind[] = [
  "coincident", "horizontal", "vertical", "parallel", "perpendicular", "equal", "tangent", "curvature", "curvature-g3", "concentric", "midpoint", "on-curve", "symmetric", "fix",
];

const NEEDS: Record<ConstraintKind, string> = {
  coincident: "Select two points",
  horizontal: "Select lines, or two points",
  vertical: "Select lines, or two points",
  parallel: "Select two lines",
  perpendicular: "Select two lines",
  equal: "Select two lines, or two circles or arcs",
  tangent: "Select a line and a circle, arc or ellipse, two circles, or a spline and a curve it meets",
  curvature: "Select a spline and a curve it meets (a line, arc, circle, ellipse or spline)",
  "curvature-g3": "Select a spline and a curve it meets (a line, arc, circle, ellipse or spline)",
  concentric: "Select two circles, arcs or ellipses",
  midpoint: "Select a point and a line",
  "on-curve": "Select a point and a curve",
  symmetric: "Select two points and a line",
  fix: "Select points, lines, arcs, circles or curves",
};

/** Fix on a circle or an ellipse holds where it is; its size is not a point, so it stays free. */
const FIX_SIZE_FREE = "Fixes where they are. A circle's or ellipse's size stays free: give it a dimension";

/** Every constraint, with whether the selection can take it. */
export function constraintOptions(sketch: Sketch, sel: Selection): ConstraintOption[] {
  const { pts, lines, rounds, curves, ents, n } = sel;
  const tangentWhy = curves.length && ents.length === 2 && n === 2 ? freeformTangent(sketch, ents[0], ents[1]) : null;
  // G2/G3 is stated where the two meet, like a spline's tangency; one of them must be a spline.
  const splineJoint = ents.length === 2 && n === 2 && ents.some((e) => e.type === "spline");
  const curvatureWhy = splineJoint ? (ents.some((e) => e.type === "ellipse") && ents.some((e) => e.type === "line") ? "" : freeformTangent(sketch, ents[0], ents[1])) : null;
  const curvatureOk = splineJoint && curvatureWhy === "";
  // Points already fixed are left alone: a second Fix on one only makes the sketch over-defined.
  const fixAll = [...new Set([...pts, ...ents.flatMap(entityPoints)])];
  const fixFresh = fixAll.filter((p) => !sketch.constraints.some((c) => c.type === "fix" && c.p === p));
  const fixPoints = fixFresh.length ? fixFresh : fixAll;
  const fixAt = (p: string): SConstraint => {
    const q = sketch.points.find((x) => x.id === p)!;
    return { type: "fix", p, x: q.x, y: q.y };
  };
  const rules: Record<ConstraintKind, [ok: boolean, make: () => SConstraint[]]> = {
    coincident: [pts.length === 2 && n === 2, () => [{ type: "coincident", a: pts[0], b: pts[1] }]],
    // Two points level with each other: a zero vertical distance (and the reverse for vertical).
    horizontal: [(lines.length >= 1 && lines.length === n) || (pts.length === 2 && n === 2), () => (lines.length ? lines.map((l) => ({ type: "horizontal", line: l.id }) as SConstraint) : [{ type: "v_distance", a: pts[0], b: pts[1], d: 0, align: true }])],
    vertical: [(lines.length >= 1 && lines.length === n) || (pts.length === 2 && n === 2), () => (lines.length ? lines.map((l) => ({ type: "vertical", line: l.id }) as SConstraint) : [{ type: "h_distance", a: pts[0], b: pts[1], d: 0, align: true }])],
    parallel: [lines.length === 2 && n === 2, () => [{ type: "parallel", a: lines[0].id, b: lines[1].id }]],
    perpendicular: [lines.length === 2 && n === 2, () => [{ type: "perpendicular", a: lines[0].id, b: lines[1].id }]],
    equal: [(lines.length === 2 || rounds.length === 2) && n === 2, () => [{ type: "equal", a: ents[0].id, b: ents[1].id }]],
    tangent: [n === 2 && ents.length === 2 && (curves.length ? tangentWhy === "" : rounds.length >= 1), () => [{ type: "tangent", a: ents[0].id, b: ents[1].id }]],
    curvature: [curvatureOk, () => [{ type: "curvature", a: ents[0].id, b: ents[1].id }]],
    "curvature-g3": [curvatureOk, () => [{ type: "curvature", a: ents[0].id, b: ents[1].id, g3: true }]],
    concentric: [ents.length === 2 && n === 2 && ents.every((e) => entityCenter(e)), () => [{ type: "concentric", a: ents[0].id, b: ents[1].id }]],
    midpoint: [pts.length === 1 && lines.length === 1 && n === 2, () => [{ type: "midpoint", p: pts[0], line: lines[0].id }]],
    "on-curve": [
      pts.length === 1 && ents.length === 1 && n === 2,
      () => [lines.length ? { type: "point_on_line", p: pts[0], line: lines[0].id } : rounds.length ? { type: "point_on_circle", p: pts[0], circle: rounds[0].id } : { type: "point_on_curve", p: pts[0], curve: ents[0].id }],
    ],
    symmetric: [pts.length === 2 && lines.length === 1 && n === 3, () => [{ type: "symmetric", a: pts[0], b: pts[1], line: lines[0].id }]],
    // The origin and the axes are fixed already. A line, arc or curve is fixed by fixing the points that
    // define it; Fix had taken points only, greyed out with no reason for anything else (QA THR-016).
    fix: [n >= 1 && pts.length + ents.length === n && !pts.some(isRef) && !ents.some((e) => isRef(e.id)), () => fixPoints.map(fixAt)],
  };
  const sizeFree = rules.fix[0] && ents.some((e) => e.type === "circle" || (e.type === "ellipse" && !e.minor));
  return CONSTRAINT_ORDER.map((kind) => {
    const [fits, make] = rules[kind];
    // What the selection already has, or what would contradict it, is not offered.
    const why = fits ? redundancy(sketch, kind, make()) : kind === "tangent" && tangentWhy ? tangentWhy : (kind === "curvature" || kind === "curvature-g3") && curvatureWhy ? curvatureWhy : null;
    const needs = why ?? (kind === "fix" && sizeFree ? FIX_SIZE_FREE : NEEDS[kind]);
    return { kind, label: CONSTRAINT_NAMES[kind], icon: ConstraintIcons[kind], needs, ok: fits && !why, make };
  });
}

/**
 * Whether a tangency with an ellipse, elliptical arc or spline can be stated
 * (gc-sketch states it where the two meet): "" when it can, else why not.
 */
export function freeformTangent(sketch: Sketch, a: SEntity, b: SEntity): string {
  const whole = (e: SEntity) => e.type === "ellipse";
  // A line and a whole ellipse touch anywhere along the line.
  if ((a.type === "line" && whole(b)) || (b.type === "line" && whole(a))) return "";
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    return r;
  };
  for (const c of sketch.constraints) if (c.type === "coincident") parent.set(find(c.a), find(c.b));
  const on = (p: string, e: SEntity) =>
    sketch.constraints.some((c) => (c.type === "point_on_line" && c.line === e.id) || (c.type === "point_on_circle" && c.circle === e.id) || (c.type === "point_on_curve" && c.curve === e.id) ? find((c as { p: string }).p) === find(p) : false);
  const ea = entityEnds(a), eb = entityEnds(b);
  const meet = ea.some((p) => eb.some((q) => find(p) === find(q)) || on(p, b)) || eb.some((q) => on(q, a));
  return meet ? "" : "Join their ends first: a spline or elliptical arc is tangent where it meets the other curve";
}

/** Opposites on the same references: a line can't be both level and upright, two lines both parallel and perpendicular. */
const OPPOSITE: Partial<Record<SConstraint["type"], SConstraint["type"]>> = { horizontal: "vertical", vertical: "horizontal", parallel: "perpendicular", perpendicular: "parallel" };

/** Why adding `made` would change nothing or collapse the geometry, or null when it is useful. */
function redundancy(sketch: Sketch, kind: ConstraintKind, made: SConstraint[]): string | null {
  if (made.length && made.every((c) => hasConstraint(sketch, c))) return `Already ${CONSTRAINT_NAMES[kind].toLowerCase()}`;
  for (const c of made) {
    const opp = OPPOSITE[c.type];
    if (opp && hasConstraint(sketch, { ...c, type: opp } as SConstraint)) {
      return `Already ${CONSTRAINT_NAMES[opp as ConstraintKind].toLowerCase()}: it can't be ${CONSTRAINT_NAMES[kind].toLowerCase()} too`;
    }
  }
  return null;
}

/** Whether `c` (a geometric constraint) already ties exactly these references, so adding it again would only be redundant. */
export function hasConstraint(sketch: Sketch, c: SConstraint): boolean {
  const key = (x: SConstraint) => {
    const { type, ...rest } = x as SConstraint & { expr?: string };
    const refs = Object.entries(rest)
      // G3 is a different constraint from G2 on the same joint.
      .filter(([k, v]) => (typeof v === "string" && k !== "expr") || (k === "g3" && v === true))
      .map(([k, v]) => (k === "g3" ? "g3" : (v as string)))
      .sort();
    return `${type}:${refs.join(",")}`;
  };
  const k = key(c);
  return sketch.constraints.some((x) => key(x) === k);
}
