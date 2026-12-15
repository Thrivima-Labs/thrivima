/**
 * What the sketch being edited looks like, as contract C2's `SketchScene`:
 * this module decides every curve's style and state (S3); the viewport's
 * `SketchLayer` decides how each one is drawn (S1). It also keeps the
 * polylines it sampled, for hit tests and annotation anchors, so nothing here
 * depends on the layer's internals.
 */
import type { SketchCurve, SketchPoint, SketchRegion, SketchScene, SkCurveStyle, SkState } from "../../viewport/sketch/types";
import { isRef, REF_ORIGIN, REF_X, REF_Y } from "./refs";
import { constraintRefs, entityPoints, loopPolyline, pointMap, type Frame, type Region, type SConstraint, type SEntity, type SolveResult, type Sketch, type SPoint } from "./sketchModel";
import { ellipsePolyline, ellipseSpan, splineCurve, splinePolyline, type V2 } from "./spline";

export type Pt = [number, number];
export type Poly = Pt[];

/** The solver's verdict on the sketch, as far as drawing it is concerned. */
export type Analysis = Pick<SolveResult, "status" | "dof" | "constrained_points" | "unsatisfied">;

export interface SceneInput {
  frame: Frame;
  sketch: Sketch;
  construction: ReadonlySet<string>;
  regions: readonly Region[];
  analysis: Analysis;
  selected: ReadonlySet<string>;
  /** An entity, point or region id under the pointer. */
  hover: string | null;
  /** More ids drawn as hovered: what a hovered constraint symbol or dimension ties together. */
  highlight?: ReadonlySet<string>;
  /** Ids drawn as conflicting (a value being typed that the sketch can't satisfy, say). */
  conflicts?: ReadonlySet<string>;
  /** Temporary curves of the active tool (rubber band, mirrored copies). */
  preview?: readonly Poly[];
  /** Dashed guides (inference, alignment). */
  guides?: readonly Poly[];
  /** The part a trim would remove, drawn in red. */
  trimRemove?: readonly Poly[];
  /** A point the next click snaps to. */
  snap?: Pt | null;
  /** The snap lands on a point (an endpoint, the origin): drawn as the filled ring rather than the target ring. */
  snapActive?: boolean;
  /** Mark the sketch origin, the target of the origin snap. */
  origin?: boolean;
  /** A fixed grid spacing, mm (the settings' Grid spacing); null follows the zoom. */
  gridSpacing?: number | null;
  /** Curve widths as a multiple of the default. */
  lineWeight?: number;
}

export interface BuiltScene {
  scene: SketchScene;
  /** Entity id → polyline in plane coordinates, as drawn. */
  polylines: Map<string, Poly>;
  /** Regions as drawn, with their area, for hit tests. */
  regions: { id: string; outer: Poly; holes: Poly[]; area: number }[];
}

const TAU = Math.PI * 2;

/** The origin marker's id in the scene: never a sketch point, so picking and selection pass over it. */
export const ORIGIN_ID = "sk-origin";

/** An entity sampled to a polyline (arcs run counter-clockwise from start to end). */
export function entityPolyline(e: SEntity, P: Map<string, SPoint>, perTurn = 96): Poly {
  if (e.type === "line") {
    const a = P.get(e.p1), b = P.get(e.p2);
    return a && b ? [[a.x, a.y], [b.x, b.y]] : [];
  }
  if (e.type === "spline") {
    const pts = e.points.map((id) => P.get(id));
    if (pts.some((p) => !p)) return [];
    const bs = splineCurve(pts.map((p) => [p!.x, p!.y] as V2), e.degree ?? 3, !!e.interpolate);
    return bs ? splinePolyline(bs, 0, 1, 24) : [];
  }
  if (e.type === "ellipse" || e.type === "elliptical_arc") {
    const c = P.get(e.center), m = P.get(e.major);
    if (!c || !m) return [];
    const a: V2 = [m.x - c.x, m.y - c.y];
    const k = Math.abs(e.ratio);
    if (!(Math.hypot(...a) > 1e-9) || !(k > 1e-9)) return [];
    if (e.type === "ellipse") return ellipsePolyline([c.x, c.y], a, k, 0, TAU, perTurn);
    const s0 = P.get(e.start), s1 = P.get(e.end);
    if (!s0 || !s1) return [];
    const [t0, t1] = ellipseSpan([c.x, c.y], a, k, [s0.x, s0.y], [s1.x, s1.y]);
    return ellipsePolyline([c.x, c.y], a, k, t0, t1, perTurn);
  }
  const c = P.get(e.center);
  if (!c) return [];
  if (e.type === "circle") {
    const out: Poly = [];
    for (let k = 0; k <= perTurn; k++) out.push([c.x + e.r * Math.cos((k / perTurn) * TAU), c.y + e.r * Math.sin((k / perTurn) * TAU)]);
    return out;
  }
  const a = P.get(e.start), b = P.get(e.end);
  if (!a || !b) return [];
  return arcPolyline([c.x, c.y], [a.x, a.y], [b.x, b.y], perTurn);
}

/** A counter-clockwise arc about `c` from `a` to the direction of `b`, at `a`'s radius. */
export function arcPolyline(c: Pt, a: Pt, b: Pt, perTurn = 96): Poly {
  const r = Math.hypot(a[0] - c[0], a[1] - c[1]);
  const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
  let a1 = Math.atan2(b[1] - c[1], b[0] - c[0]);
  while (a1 <= a0 + 1e-9) a1 += TAU;
  const n = Math.max(2, Math.ceil(((a1 - a0) / TAU) * perTurn));
  const out: Poly = [];
  for (let k = 0; k <= n; k++) {
    const t = a0 + ((a1 - a0) * k) / n;
    out.push([c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)]);
  }
  return out;
}

export function circlePolyline(c: Pt, r: number, perTurn = 96): Poly {
  return Array.from({ length: perTurn + 1 }, (_, k) => [c[0] + r * Math.cos((k / perTurn) * TAU), c[1] + r * Math.sin((k / perTurn) * TAU)] as Pt);
}

/** Entities whose shape the constraints fully determine: drawn in the "full" style. */
export function definedEntities(s: Sketch, a: Analysis): Set<string> {
  const fixed = new Set(a.constrained_points);
  for (const p of s.points) if (p.fixed) fixed.add(p.id);
  const sized = new Set<string>();
  for (const c of s.constraints) {
    if (c.type === "radius" || c.type === "diameter") sized.add(c.circle);
    if (c.type === "minor_radius") sized.add(c.ellipse);
  }
  const out = new Set<string>();
  for (const e of s.entities) {
    if (!entityPoints(e).every((p) => fixed.has(p))) continue;
    // A circle's radius is a parameter of its own: its centre alone does not size it.
    if (e.type === "circle" && a.status !== "fully_constrained" && !sized.has(e.id)) continue;
    // So is an ellipse's ratio, unless its minor point is pinned (it is one of the points checked above).
    if ((e.type === "elliptical_arc" || (e.type === "ellipse" && !e.minor)) && a.status !== "fully_constrained" && !sized.has(e.id)) continue;
    out.add(e.id);
  }
  return out;
}

/** Point and entity ids the unsatisfied constraints touch: the conflict, drawn in red. */
export function conflictRefs(s: Sketch, a: Analysis): Set<string> {
  const out = new Set<string>();
  if (a.status !== "conflicting") return out;
  for (const i of a.unsatisfied) {
    const c: SConstraint | undefined = s.constraints[i];
    if (c) for (const r of constraintRefs(c)) out.add(r);
  }
  return out;
}

export function buildScene(v: SceneInput): BuiltScene {
  const s = v.sketch;
  const P = pointMap(s);
  const defined = definedEntities(s, v.analysis);
  const conflicts = new Set([...conflictRefs(s, v.analysis), ...(v.conflicts ?? [])]);
  const polylines = new Map<string, Poly>();
  const curves: SketchCurve[] = [];
  // While Trim shows the piece it would remove, that red piece is the feedback: the curve is not lit as hovered over it.
  const hover = v.trimRemove?.length ? null : v.hover;
  const stateOf = (id: string): SkState => (v.selected.has(id) ? "selected" : hover === id || v.highlight?.has(id) ? "hover" : "normal");

  for (const e of s.entities) {
    // The axes are drawn by the overlay and picked on their own (hitTest.ts).
    if (isRef(e.id)) continue;
    const pts = entityPolyline(e, P);
    if (pts.length < 2) continue;
    polylines.set(e.id, pts);
    const style: SkCurveStyle = v.construction.has(e.id) ? "construction" : conflicts.has(e.id) ? "over" : defined.has(e.id) ? "full" : "under";
    curves.push({ id: e.id, pts, style, state: stateOf(e.id) });
  }
  let k = 0;
  // A control-point spline shows its control polygon while it, or one of its points, is selected or pointed at.
  for (const e of s.entities) {
    if (e.type !== "spline" || e.interpolate) continue;
    const lit = v.selected.has(e.id) || hover === e.id || e.points.some((p) => v.selected.has(p) || hover === p);
    if (!lit) continue;
    const pts = e.points.map((id) => P.get(id)).filter((p): p is SPoint => !!p).map((p) => [p.x, p.y] as Pt);
    if (pts.length > 1) curves.push({ id: `guide:ctrl:${e.id}`, pts, style: "guide" });
  }
  for (const pts of v.trimRemove ?? []) if (pts.length > 1) curves.push({ id: `trim:${k++}`, pts, style: "trim-remove" });
  for (const pts of v.preview ?? []) if (pts.length > 1) curves.push({ id: `preview:${k++}`, pts, style: "preview" });
  for (const pts of v.guides ?? []) if (pts.length > 1) curves.push({ id: `guide:${k++}`, pts, style: "guide" });

  const fixed = new Set(v.analysis.constrained_points);
  // A selected curve's own points light with it, so the whole entity reads as picked (drawn only: they are not selected).
  const litPoints = new Set(s.entities.filter((e) => v.selected.has(e.id)).flatMap(entityPoints));
  // Arc centres can lie far outside the part (an R115 arm): Fit frames the curves, not them.
  const arcCentres = new Set(s.entities.flatMap((e) => (e.type === "arc" || e.type === "elliptical_arc" ? [e.center] : [])));
  const pointState = (id: string): SkState => (litPoints.has(id) && stateOf(id) === "normal" ? "selected" : stateOf(id));
  const points: SketchPoint[] = s.points.filter((p) => !isRef(p.id)).map((p) => ({
    id: p.id,
    at: [p.x, p.y],
    style: fixed.has(p.id) || p.fixed ? "constrained" : "free",
    state: conflicts.has(p.id) && pointState(p.id) === "normal" ? "error" : pointState(p.id),
    ...(arcCentres.has(p.id) ? { fit: false as const } : {}),
  }));
  if (v.origin) points.push({ id: ORIGIN_ID, at: [0, 0], style: "reference", state: stateOf(REF_ORIGIN) });
  if (v.snap) points.push({ id: "snap", at: v.snap, style: v.snapActive ? "snap-active" : "snap-target" });

  const regions: BuiltScene["regions"] = v.regions.map((r) => ({
    id: r.id,
    outer: loopPolyline(r.outer.segs, 72),
    holes: r.holes.map((h) => loopPolyline(h.segs, 72)),
    area: r.area,
  }));
  const sceneRegions: SketchRegion[] = regions.map((r) => ({ id: r.id, outer: r.outer, holes: r.holes, state: v.hover === r.id ? "hover" : "normal" }));

  return {
    scene: {
      frame: v.frame,
      active: true,
      curves,
      points,
      regions: sceneRegions,
      // A lit axis is drawn by the overlay alone: the grid's own coloured line would show through its dashes.
      plane: { fill: true, grid: true, axes: { x: stateOf(REF_X) === "normal", y: stateOf(REF_Y) === "normal" } },
      ...(v.gridSpacing ? { gridSpacing: v.gridSpacing } : {}),
      ...(v.lineWeight && v.lineWeight !== 1 ? { lineWeight: v.lineWeight } : {}),
    },
    polylines,
    regions,
  };
}
