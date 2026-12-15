/**
 * The pre-C2 `SketchView` (what the Sketcher and the Component pass to
 * `SketchLayer.update` today) as a C2 `SketchScene`, so both inputs draw
 * through one path. Deleted with `update` in integration week; until then it
 * also shows how a producer derives styles from solver output.
 */
import type { LayerCurveStyle } from "./looks";
import type { SketchCurve, SketchPoint, SketchRegion, SketchScene } from "./types";
import type { Frame } from "./types";
import { entityPoints, loopPolyline, pointMap, sampleSeg, type Region, type SEntity, type Sketch, type SPoint } from "../../partstudio/sketch/sketchModel";
import { ellipsePolyline, ellipseSpan, splineCurve, splinePolyline, type V2 } from "../../partstudio/sketch/spline";

export interface SketchView {
  sketch: Sketch;
  construction: Set<string>;
  regions: Region[];
  selected: Set<string>;
  selectedRegions: Set<string>;
  hover: string | null;
  /** Points the solver found fully determined (`SolveResult.constrained_points`). */
  constrainedPoints: Set<string>;
  /** Temporary geometry for the active tool (plane coords polylines): thinner and lighter than committed geometry. */
  preview: [number, number][][];
  /**
   * Dashed guide lines (--sk-guide, 1 px, screen-constant dashes), drawn
   * under the geometry: temporary dimension lines while drawing (UX-E),
   * inference and alignment guides.
   */
  guides?: [number, number][][];
  /** Ids of entities and points in conflict (the solver's unsatisfied constraints): drawn over-defined. */
  conflicts?: ReadonlySet<string>;
  /** Degrees of freedom left; 0 draws every entity fully defined. */
  dof?: number;
  /**
   * The sketch being edited: the plane fill, the sketch-plane grid, and the
   * model dimmed to 35 % behind the sketch (plan §3.11). Ignored for a
   * passive sketch.
   */
  plane?: { fill: boolean; grid: boolean };
  /** A passive sketch whose regions a dialog field is picking: every region shows as a candidate. */
  pickingRegions?: boolean;
  /** A passive sketch no feature uses yet (`SketchScene.open`): filled regions and "ready" curves. */
  open?: boolean;
  /** The inferred point the next click snaps to: a ring, filled once the snap is taken (`active`). Never hit. */
  snap?: { at: [number, number]; active?: boolean } | null;
  /** Draw the sketch's origin and its X and Y axes as faint dashed reference. Never hit. */
  origin?: boolean;
}

/** Segments per full turn when circles and arcs become polylines. */
export const CURVE_SEGMENTS_PER_TURN = 96;

/** An entity as a polyline in plane coordinates, or null when a point it needs is missing. */
export function entityPolyline(e: SEntity, P: ReadonlyMap<string, SPoint>): [number, number][] | null {
  if (e.type === "line") {
    const a = P.get(e.p1), b = P.get(e.p2);
    return a && b ? [[a.x, a.y], [b.x, b.y]] : null;
  }
  if (e.type === "spline") {
    const pts = e.points.map((id) => P.get(id));
    if (pts.some((p) => !p)) return null;
    const bs = splineCurve(pts.map((p) => [p!.x, p!.y] as V2), e.degree ?? 3, !!e.interpolate);
    return bs ? splinePolyline(bs, 0, 1, 24) : null;
  }
  if (e.type === "ellipse" || e.type === "elliptical_arc") {
    const c = P.get(e.center), m = P.get(e.major);
    if (!c || !m) return null;
    const a: V2 = [m.x - c.x, m.y - c.y];
    const k = Math.abs(e.ratio);
    if (e.type === "ellipse") return ellipsePolyline([c.x, c.y], a, k, 0, Math.PI * 2, CURVE_SEGMENTS_PER_TURN);
    const s0 = P.get(e.start), s1 = P.get(e.end);
    if (!s0 || !s1) return null;
    const [t0, t1] = ellipseSpan([c.x, c.y], a, k, [s0.x, s0.y], [s1.x, s1.y]);
    return ellipsePolyline([c.x, c.y], a, k, t0, t1, CURVE_SEGMENTS_PER_TURN);
  }
  const c = P.get(e.center);
  if (!c) return null;
  if (e.type === "circle") {
    const out: [number, number][] = [];
    for (let k = 0; k <= CURVE_SEGMENTS_PER_TURN; k++) {
      const t = (k / CURVE_SEGMENTS_PER_TURN) * Math.PI * 2;
      out.push([c.x + e.r * Math.cos(t), c.y + e.r * Math.sin(t)]);
    }
    return out;
  }
  const a = P.get(e.start), b = P.get(e.end);
  if (!a || !b) return null;
  const out: [number, number][] = [];
  sampleSeg({ type: "arc", a: [a.x, a.y], b: [b.x, b.y], center: [c.x, c.y], r: Math.hypot(a.x - c.x, a.y - c.y), ccw: true, entity: e.id }, out, CURVE_SEGMENTS_PER_TURN);
  out.push([b.x, b.y]);
  return out;
}

/**
 * Entities whose position and size are fully determined. The solver reports
 * determined points only, so a circle also needs its radius pinned: by a
 * radius or diameter, by equality with a dimensioned circle, by a determined
 * point on it, or by tangency to a determined line. Anything the rules miss
 * stays under-defined (blue), which only asks the user for one more
 * dimension; `dof === 0` settles every entity.
 */
export function definedEntities(s: Sketch, constrained: ReadonlySet<string>, dof?: number): Set<string> {
  if (dof === 0) return new Set(s.entities.map((e) => e.id));
  const pinned = new Set(s.points.filter((p) => p.fixed).map((p) => p.id));
  const fixed = (id: string) => constrained.has(id) || pinned.has(id);
  const dimensioned = new Set<string>();
  for (const c of s.constraints) {
    if (c.type === "radius" || c.type === "diameter") dimensioned.add(c.circle);
    if (c.type === "minor_radius") dimensioned.add(c.ellipse);
  }
  const byId = new Map(s.entities.map((e) => [e.id, e]));
  const lineDefined = (id: string) => {
    const e = byId.get(id);
    return e?.type === "line" && fixed(e.p1) && fixed(e.p2);
  };
  const radiusKnown = (id: string) => {
    if (dimensioned.has(id)) return true;
    return s.constraints.some((c) => {
      if (c.type === "equal" && (c.a === id || c.b === id)) return dimensioned.has(c.a === id ? c.b : c.a);
      if (c.type === "point_on_circle" && c.circle === id) return fixed(c.p);
      if (c.type === "tangent" && (c.a === id || c.b === id)) return lineDefined(c.a === id ? c.b : c.a);
      return false;
    });
  };
  const out = new Set<string>();
  for (const e of s.entities) {
    const ok =
      e.type === "line" ? fixed(e.p1) && fixed(e.p2)
      : e.type === "arc" ? fixed(e.center) && fixed(e.start) && fixed(e.end)
      : e.type === "circle" ? fixed(e.center) && radiusKnown(e.id)
      : e.type === "spline" ? e.points.every(fixed)
      // An ellipse's ratio is a value of its own, like a circle's radius.
      : entityPoints(e).every(fixed) && ((e.type === "ellipse" && !!e.minor) || dimensioned.has(e.id));
    if (ok) out.add(e.id);
  }
  return out;
}

/**
 * Entity polylines kept between scenes: during a drag only the entities
 * that moved are sampled again, so a circle's 97 points are not rebuilt
 * (and thrown away) on every frame.
 */
export class PolylineCache {
  private entries = new Map<string, { params: number[]; pts: [number, number][]; used: number }>();
  private readonly scratch: number[] = [];
  private generation = 0;

  /** The entity's polyline, sampled again only when a point or the radius it depends on moved. */
  get(e: SEntity, P: ReadonlyMap<string, SPoint>): [number, number][] | null {
    const n = entityParams(e, P, this.scratch);
    if (n < 0) return null;
    const hit = this.entries.get(e.id);
    if (hit && hit.params.length === n && hit.params.every((v, i) => v === this.scratch[i])) {
      hit.used = this.generation;
      return hit.pts;
    }
    const pts = entityPolyline(e, P);
    if (!pts) return null;
    this.entries.set(e.id, { params: this.scratch.slice(0, n), pts, used: this.generation });
    return pts;
  }

  /** Call after each scene: forgets entities that were not asked for since the last call. */
  sweep() {
    for (const [id, x] of this.entries) if (x.used !== this.generation) this.entries.delete(id);
    this.generation++;
  }

  get size() {
    return this.entries.size;
  }
}

/** The numbers an entity's polyline depends on, written to `out`; their count, or -1 when a point is missing. */
function entityParams(e: SEntity, P: ReadonlyMap<string, SPoint>, out: number[]): number {
  const ids = entityPoints(e);
  let n = 0;
  for (const id of ids) {
    const p = P.get(id);
    if (!p) return -1;
    out[n++] = p.x;
    out[n++] = p.y;
  }
  if (e.type === "circle") out[n++] = e.r;
  if (e.type === "ellipse" || e.type === "elliptical_arc") out[n++] = e.ratio;
  // A spline's shape also depends on how it is defined.
  if (e.type === "spline") {
    out[n++] = e.degree ?? 3;
    out[n++] = e.interpolate ? 1 : 0;
  }
  return n;
}

/** A curve the layer draws but never hits: C2 styles plus the origin axes. */
export type OverlayCurve = Omit<SketchCurve, "style"> & { style: LayerCurveStyle };

export interface ViewScene {
  /** The sketch's own geometry: entities (their ids name hit-test results), points and regions. */
  scene: SketchScene;
  /** Tool previews, guides and the origin axes: drawn, never hit. */
  overlays: OverlayCurve[];
  /** The snap marker and the origin: drawn, never hit. */
  markers: SketchPoint[];
}

/** Half the length of the origin axes for a view `wpp` mm per CSS px: past the screen edge at any zoom the view allows. */
export const originAxisHalf = (wpp: number) => Math.max(200, wpp * 2400);

/** A `SketchView` as C2 styles and states (plan §3.11); `cache` keeps unchanged entities' polylines. */
export function sceneOfView(v: SketchView, frame: Frame, active: boolean, cache?: PolylineCache, wpp = 0.1): ViewScene {
  const s = v.sketch;
  const P = pointMap(s);
  const defined = active ? definedEntities(s, v.constrainedPoints, v.dof) : null;
  const conflicts = v.conflicts;
  const stateOf = (id: string) => (v.selected.has(id) ? "selected" : v.hover === id ? "hover" : conflicts?.has(id) ? "error" : "normal") as SketchCurve["state"];

  const curves: SketchCurve[] = [];
  for (const e of s.entities) {
    const pts = cache ? cache.get(e, P) : entityPolyline(e, P);
    if (!pts) continue;
    const style: SketchCurve["style"] =
      v.construction.has(e.id) ? "construction"
      : !active ? (v.open ? "ready" : "passive")
      : conflicts?.has(e.id) ? "over"
      : defined!.has(e.id) ? "full"
      : "under";
    const state = stateOf(e.id);
    // An over-defined curve is already red: its error state would say it twice.
    curves.push({ id: e.id, pts, style, state: state === "error" && style === "over" ? "normal" : state });
  }

  const all = v.dof === 0;
  // Arc centres can lie far outside the part: Fit frames the curves, as it does in the sketch (scene.ts), so a
  // finished sketch is framed the way it was drawn (book survey 3da-01).
  const arcCentres = new Set(s.entities.flatMap((e) => (e.type === "arc" || e.type === "elliptical_arc" ? [e.center] : [])));
  const points: SketchPoint[] = s.points.map((p) => ({
    id: p.id,
    at: [p.x, p.y],
    style: all || p.fixed || v.constrainedPoints.has(p.id) ? "constrained" : "free",
    state: stateOf(p.id),
    ...(arcCentres.has(p.id) ? { fit: false as const } : {}),
  }));

  const idle = !active && v.pickingRegions ? "candidate" : "normal";
  const regions: SketchRegion[] = v.regions.map((r) => ({
    id: r.id,
    outer: loopPolyline(r.outer.segs),
    holes: r.holes.map((h) => loopPolyline(h.segs)),
    state: v.selectedRegions.has(r.id) ? "selected" : v.hover === r.id ? "hover" : idle,
  }));

  const overlays: OverlayCurve[] = [
    ...(v.guides ?? []).map((pts, i): OverlayCurve => ({ id: `guide:${i}`, pts, style: "guide" })),
    ...v.preview.map((pts, i): OverlayCurve => ({ id: `preview:${i}`, pts, style: "preview" })),
  ];
  const markers: SketchPoint[] = [];
  if (v.origin && active) {
    const L = originAxisHalf(wpp);
    overlays.push({ id: "axis:x", pts: [[-L, 0], [L, 0]], style: "axis" }, { id: "axis:y", pts: [[0, -L], [0, L]], style: "axis" });
    markers.push({ id: "origin", at: [0, 0], style: "reference" });
  }
  if (v.snap && active) markers.push({ id: "snap", at: v.snap.at, style: v.snap.active ? "snap-active" : "snap-target" });

  cache?.sweep();
  return {
    scene: { frame, active, curves, points, regions, plane: active ? v.plane : undefined, ...(!active && v.open ? { open: true } : {}) },
    overlays,
    markers,
  };
}
