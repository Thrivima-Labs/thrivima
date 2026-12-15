/** Sketch data (mirrors gc-sketch JSON) and plane frames. */
import * as THREE from "three";
import { refLabel } from "./refs";
import { ellipseParam, ellipsePoint, splineBreaks, splinePoint, type BSpline } from "./spline";

export interface SPoint {
  id: string;
  x: number;
  y: number;
  fixed?: boolean;
}
export type SEntity =
  | { type: "line"; id: string; p1: string; p2: string }
  | { type: "circle"; id: string; center: string; r: number }
  | { type: "arc"; id: string; center: string; start: string; end: string }
  /**
   * `major` is the end of the major axis; `ratio` = minor ÷ major radius,
   * solved like a circle's `r`. `minor`, when present, is a point the solver
   * keeps at the end of the minor axis (a quarter turn counter-clockwise).
   */
  | { type: "ellipse"; id: string; center: string; major: string; ratio: number; minor?: string }
  /** Counter-clockwise from `start` to `end` on the ellipse. */
  | { type: "elliptical_arc"; id: string; center: string; major: string; ratio: number; start: string; end: string }
  /** Through `points` (`interpolate`) or with them as its control polygon; runs from the first to the last. */
  | { type: "spline"; id: string; points: string[]; degree?: number; interpolate?: boolean };

export type SConstraint =
  | { type: "coincident"; a: string; b: string }
  | { type: "fix"; p: string; x: number; y: number }
  | { type: "horizontal"; line: string }
  | { type: "vertical"; line: string }
  | { type: "parallel"; a: string; b: string }
  | { type: "perpendicular"; a: string; b: string }
  | { type: "angle"; a: string; b: string; deg: number }
  | { type: "distance"; a: string; b: string; d: number }
  /** `align`: two points held level or upright (Horizontal or Vertical on points), not a dimension; see `alignmentOf`. */
  | { type: "h_distance"; a: string; b: string; d: number; align?: true }
  | { type: "v_distance"; a: string; b: string; d: number; align?: true }
  | { type: "length"; line: string; d: number }
  | { type: "equal"; a: string; b: string }
  | { type: "radius"; circle: string; r: number }
  | { type: "diameter"; circle: string; d: number }
  | { type: "point_on_line"; p: string; line: string }
  | { type: "point_on_circle"; p: string; circle: string }
  | { type: "midpoint"; p: string; line: string }
  | { type: "symmetric"; a: string; b: string; line: string }
  | { type: "concentric"; a: string; b: string }
  | { type: "tangent"; a: string; b: string }
  /** Curvature continuity (G2) where a spline meets another curve; `g3` also matches the curvature's rate. Includes tangency. */
  | { type: "curvature"; a: string; b: string; g3?: boolean }
  /** Point to the (infinite) line through `line`. */
  | { type: "point_line_distance"; p: string; line: string; d: number }
  /** Between parallel lines: the middle of `b` to the line through `a`. */
  | { type: "line_distance"; a: string; b: string; d: number }
  /** Angle a → b equals angle c → d (counter-clockwise, as `angle` measures). */
  | { type: "equal_angle"; a: string; b: string; c: string; d: string }
  | { type: "major_radius"; ellipse: string; r: number }
  | { type: "minor_radius"; ellipse: string; r: number }
  /** On a line, circle, arc, ellipse, elliptical arc (its whole ellipse) or spline. */
  | { type: "point_on_curve"; p: string; curve: string };

export interface Sketch {
  points: SPoint[];
  entities: SEntity[];
  constraints: SConstraint[];
}

export interface SolveResult {
  status: "under_constrained" | "fully_constrained" | "redundant" | "conflicting";
  dof: number;
  sketch: Sketch;
  max_residual: number;
  unsatisfied: number[];
  constrained_points: string[];
  error?: string;
}

export type Seg =
  | { type: "line"; a: [number, number]; b: [number, number]; entity: string }
  | { type: "arc"; a: [number, number]; b: [number, number]; center: [number, number]; r: number; ccw: boolean; entity: string }
  | { type: "ellipse"; a: [number, number]; b: [number, number]; center: [number, number]; major: [number, number]; ratio: number; ccw: boolean; entity: string }
  | { type: "spline"; a: [number, number]; b: [number, number]; degree: number; poles: [number, number][]; knots: number[]; u0: number; u1: number; entity: string };

export interface Region {
  id: string;
  outer: { segs: Seg[] };
  holes: { segs: Seg[] }[];
  area: number;
  inside: [number, number];
}

export const emptySketch = (): Sketch => ({ points: [], entities: [], constraints: [] });

/** Stored sketch JSON is not always complete (older docs, AI `add_feature`). */
export function asSketch(v: unknown): Sketch {
  const o = v && typeof v === "object" && !Array.isArray(v) ? (v as Partial<Sketch>) : {};
  return {
    points: Array.isArray(o.points) ? o.points : [],
    entities: Array.isArray(o.entities) ? o.entities : [],
    constraints: Array.isArray(o.constraints) ? o.constraints : [],
    // S3b's hidden helpers and pattern definitions (tools/meta.ts), which gc-sketch ignores.
    ...meta(o),
  };
}

const meta = (o: object) => {
  const m = o as { helpers?: unknown; patterns?: unknown; projections?: unknown; driven?: unknown };
  return {
    ...(Array.isArray(m.helpers) ? { helpers: m.helpers } : {}),
    ...(Array.isArray(m.patterns) ? { patterns: m.patterns } : {}),
    // Links to model edges (sketchProject.ts, F5), which the kernel resolves.
    ...(Array.isArray(m.projections) ? { projections: m.projections } : {}),
    // Driven (reference) dimensions (tools/dimDisplay.ts): they measure and constrain nothing.
    ...(Array.isArray(m.driven) ? { driven: m.driven } : {}),
  };
};

export function nextId(s: Sketch, prefix: string): string {
  const used = new Set<string>([...s.points.map((p) => p.id), ...s.entities.map((e) => e.id)]);
  let i = 1;
  while (used.has(`${prefix}${i}`)) i++;
  return `${prefix}${i}`;
}

/**
 * Horizontal or Vertical between two points: the solver has no such
 * constraint, so it is a zero vertical (horizontal) distance. It is a
 * constraint, not a dimension: it shows as the Horizontal or Vertical
 * symbol and has no value to edit (arm report F8, where editing its "0"
 * dropped the alignment). Older sketches stored it without `align`; a zero
 * distance without an expression reads the same way.
 */
export function alignmentOf(c: SConstraint): "horizontal" | "vertical" | null {
  if (c.type !== "h_distance" && c.type !== "v_distance") return null;
  if (!(c.align || (c.d === 0 && !exprOf(c)))) return null;
  return c.type === "v_distance" ? "horizontal" : "vertical";
}

export const isDimension = (c: SConstraint) =>
  !alignmentOf(c) && ["distance", "h_distance", "v_distance", "length", "radius", "diameter", "angle", "point_line_distance", "line_distance", "major_radius", "minor_radius"].includes(c.type);

const DIMENSION_NAMES: Partial<Record<SConstraint["type"], string>> = {
  length: "Length",
  distance: "Distance",
  h_distance: "Horizontal distance",
  v_distance: "Vertical distance",
  radius: "Radius",
  diameter: "Diameter",
  angle: "Angle",
  point_line_distance: "Distance to line",
  line_distance: "Distance between lines",
  major_radius: "Major radius",
  minor_radius: "Minor radius",
};

/** What a dimension measures, in words ("Horizontal distance"); null for other constraints. */
export const dimensionName = (c: SConstraint): string | null => (alignmentOf(c) ? null : DIMENSION_NAMES[c.type] ?? null);

export function dimensionValue(c: SConstraint): number | null {
  if (alignmentOf(c)) return null;
  switch (c.type) {
    case "distance":
    case "h_distance":
    case "v_distance":
    case "length":
    case "diameter":
    case "point_line_distance":
    case "line_distance":
      return c.d;
    case "radius":
    case "major_radius":
    case "minor_radius":
      return c.r;
    case "angle":
      return c.deg;
    default:
      return null;
  }
}

export function withDimensionValue(c: SConstraint, v: number): SConstraint {
  switch (c.type) {
    case "distance":
    case "h_distance":
    case "v_distance":
    case "length":
    case "diameter":
    case "point_line_distance":
    case "line_distance":
      return { ...c, d: v };
    case "radius":
    case "major_radius":
    case "minor_radius":
      return { ...c, r: v };
    case "angle":
      return { ...c, deg: v };
    default:
      return c;
  }
}

/**
 * Entity and point ids a constraint references. Listed per type rather than
 * read off the object, so other string fields (a dimension's `expr`) never
 * pass for references.
 */
export function constraintRefs(c: SConstraint): string[] {
  switch (c.type) {
    case "fix":
      return [c.p];
    case "horizontal":
    case "vertical":
    case "length":
      return [c.line];
    case "radius":
    case "diameter":
      return [c.circle];
    case "point_on_line":
    case "midpoint":
      return [c.p, c.line];
    case "point_on_circle":
      return [c.p, c.circle];
    case "point_on_curve":
      return [c.p, c.curve];
    case "point_line_distance":
      return [c.p, c.line];
    case "major_radius":
    case "minor_radius":
      return [c.ellipse];
    case "equal_angle":
      return [c.a, c.b, c.c, c.d];
    case "line_distance":
      return [c.a, c.b];
    case "symmetric":
      return [c.a, c.b, c.line];
    case "coincident":
    case "parallel":
    case "perpendicular":
    case "angle":
    case "distance":
    case "h_distance":
    case "v_distance":
    case "equal":
    case "concentric":
    case "tangent":
    case "curvature":
      return [c.a, c.b];
  }
}

/** The points an entity is built on. */
export function entityPoints(e: SEntity): string[] {
  switch (e.type) {
    case "line":
      return [e.p1, e.p2];
    case "circle":
      return [e.center];
    case "arc":
      return [e.center, e.start, e.end];
    case "ellipse":
      return e.minor ? [e.center, e.major, e.minor] : [e.center, e.major];
    case "elliptical_arc":
      return [e.center, e.major, e.start, e.end];
    case "spline":
      return [...e.points];
  }
}

/** The end points of an open curve, in order (none for circles and ellipses). */
export function entityEnds(e: SEntity): string[] {
  switch (e.type) {
    case "line":
      return [e.p1, e.p2];
    case "arc":
    case "elliptical_arc":
      return [e.start, e.end];
    case "spline":
      return e.points.length > 1 ? [e.points[0], e.points[e.points.length - 1]] : [];
    default:
      return [];
  }
}

/** The centre point of a circle, arc, ellipse or elliptical arc; null for lines and splines. */
export function entityCenter(e: SEntity | undefined): string | null {
  return e && (e.type === "circle" || e.type === "arc" || e.type === "ellipse" || e.type === "elliptical_arc") ? e.center : null;
}

/** Entity kinds the newer solver handles: they have no trim, offset or fillet yet. */
export const isFreeformCurve = (e: SEntity | undefined) => e?.type === "ellipse" || e?.type === "elliptical_arc" || e?.type === "spline";

/** Drops constraints that reference a point or entity the sketch no longer has. */
export function pruneConstraints(s: Sketch): Sketch {
  const sketch = asSketch(s);
  const alive = new Set([...sketch.points.map((p) => p.id), ...sketch.entities.map((e) => e.id)]);
  const constraints = sketch.constraints.filter((c) => constraintRefs(c).every((r) => alive.has(r)));
  return constraints.length === sketch.constraints.length ? (s.constraints ? s : sketch) : { ...sketch, constraints };
}

export const ENTITY_KIND: Record<SEntity["type"], string> = {
  line: "Line",
  circle: "Circle",
  arc: "Arc",
  ellipse: "Ellipse",
  elliptical_arc: "Elliptical arc",
  spline: "Spline",
};

/** Human name for an entity, from its id: "Line 3", "Circle 1", "Arc 2". */
export function entityLabel(e: SEntity): string {
  const ref = refLabel(e.id);
  if (ref) return ref;
  const n = e.id.match(/\d+$/)?.[0];
  const kind = ENTITY_KIND[e.type];
  return n ? `${kind} ${n}` : kind;
}

// ---------------------------------------------------------------- planes

export interface Frame {
  origin: [number, number, number];
  x: [number, number, number];
  y: [number, number, number];
  n: [number, number, number];
}

export const PRINCIPAL_PLANES: Record<string, Frame> = {
  "plane:top": { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] },
  "plane:front": { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1], n: [0, -1, 0] },
  "plane:right": { origin: [0, 0, 0], x: [0, 1, 0], y: [0, 0, 1], n: [1, 0, 0] },
};

export function frameMatrix(f: Frame): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  m.makeBasis(new THREE.Vector3(...f.x), new THREE.Vector3(...f.y), new THREE.Vector3(...f.n));
  m.setPosition(...f.origin);
  return m;
}

export function toWorld(f: Frame, x: number, y: number): THREE.Vector3 {
  return new THREE.Vector3(...f.origin).addScaledVector(new THREE.Vector3(...f.x), x).addScaledVector(new THREE.Vector3(...f.y), y);
}

export function toPlane(f: Frame, w: THREE.Vector3): [number, number] {
  const d = w.clone().sub(new THREE.Vector3(...f.origin));
  return [d.dot(new THREE.Vector3(...f.x)), d.dot(new THREE.Vector3(...f.y))];
}

/** Frame for a planar face from its centroid and normal (x axis chosen stably). */
export function frameFromNormal(origin: [number, number, number], normal: [number, number, number]): Frame {
  const n = new THREE.Vector3(...normal).normalize();
  const ref = Math.abs(n.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
  const x = new THREE.Vector3().crossVectors(ref, n).normalize();
  if (Math.abs(n.z) >= 0.9) x.set(n.z >= 0 ? 1 : -1, 0, 0).sub(n.clone().multiplyScalar(n.x * (n.z >= 0 ? 1 : -1))).normalize();
  const y = new THREE.Vector3().crossVectors(n, x).normalize();
  return { origin, x: x.toArray() as Frame["x"], y: y.toArray() as Frame["y"], n: n.toArray() as Frame["n"] };
}

/** Sample a segment into 2D points (start inclusive, end exclusive). */
export function sampleSeg(s: Seg, out: [number, number][], perTurn = 72) {
  if (s.type === "line") {
    out.push(s.a);
    return;
  }
  if (s.type === "ellipse") {
    const t0 = ellipseParam(s.center, s.major, s.ratio, s.a);
    let t1 = ellipseParam(s.center, s.major, s.ratio, s.b);
    if (s.ccw) while (t1 <= t0 + 1e-9) t1 += 2 * Math.PI;
    else while (t1 >= t0 - 1e-9) t1 -= 2 * Math.PI;
    const n = Math.max(2, Math.ceil((Math.abs(t1 - t0) / (2 * Math.PI)) * perTurn));
    for (let k = 0; k < n; k++) out.push(ellipsePoint(s.center, s.major, s.ratio, t0 + ((t1 - t0) * k) / n));
    return;
  }
  if (s.type === "spline") {
    const bs: BSpline = { degree: s.degree, poles: s.poles, knots: s.knots };
    const lo = Math.min(s.u0, s.u1), hi = Math.max(s.u0, s.u1);
    const spans = Math.max(1, splineBreaks(bs).filter((b, i, all) => i > 0 && b > lo && all[i - 1] < hi).length);
    const n = Math.max(2, spans * 12);
    for (let k = 0; k < n; k++) out.push(splinePoint(bs, s.u0 + ((s.u1 - s.u0) * k) / n));
    return;
  }
  const a0 = Math.atan2(s.a[1] - s.center[1], s.a[0] - s.center[0]);
  let a1 = Math.atan2(s.b[1] - s.center[1], s.b[0] - s.center[0]);
  if (s.ccw) {
    while (a1 <= a0 + 1e-9) a1 += 2 * Math.PI;
  } else {
    while (a1 >= a0 - 1e-9) a1 -= 2 * Math.PI;
  }
  const n = Math.max(2, Math.ceil((Math.abs(a1 - a0) / (2 * Math.PI)) * perTurn));
  for (let k = 0; k < n; k++) {
    const t = a0 + ((a1 - a0) * k) / n;
    out.push([s.center[0] + s.r * Math.cos(t), s.center[1] + s.r * Math.sin(t)]);
  }
}

export function loopPolyline(segs: Seg[], perTurn = 72): [number, number][] {
  const out: [number, number][] = [];
  for (const s of segs) sampleSeg(s, out, perTurn);
  return out;
}

export function pointMap(s: Sketch): Map<string, SPoint> {
  return new Map(s.points.map((p) => [p.id, p]));
}

/** Measured value for a new dimension on the given selection. */
export function measure(s: Sketch, c: SConstraint): number {
  const P = pointMap(s);
  const ent = (id: string) => s.entities.find((e) => e.id === id);
  const len = (id: string) => {
    const e = ent(id);
    if (e?.type !== "line") return 0;
    const a = P.get(e.p1)!, b = P.get(e.p2)!;
    return Math.hypot(b.x - a.x, b.y - a.y);
  };
  const lineOf = (id: string) => {
    const e = ent(id);
    if (e?.type !== "line") return null;
    const a = P.get(e.p1), b = P.get(e.p2);
    return a && b ? { a, b } : null;
  };
  /** Signed distance from (x, y) to the line through `id`. */
  const toLine = (id: string, x: number, y: number) => {
    const l = lineOf(id);
    if (!l) return 0;
    const dx = l.b.x - l.a.x, dy = l.b.y - l.a.y;
    const n = Math.hypot(dx, dy);
    return n > 1e-12 ? (dx * (y - l.a.y) - dy * (x - l.a.x)) / n : 0;
  };
  const ellipseRadii = (id: string): [number, number] => {
    const e = ent(id);
    if (e?.type !== "ellipse" && e?.type !== "elliptical_arc") return [0, 0];
    const c0 = P.get(e.center), m = P.get(e.major);
    const R = c0 && m ? Math.hypot(m.x - c0.x, m.y - c0.y) : 0;
    return [R, R * Math.abs(e.ratio)];
  };
  const radius = (id: string) => {
    const e = ent(id);
    if (e?.type === "circle") return e.r;
    if (e?.type === "arc") {
      const c0 = P.get(e.center)!, a = P.get(e.start)!;
      return Math.hypot(a.x - c0.x, a.y - c0.y);
    }
    return 0;
  };
  switch (c.type) {
    case "length":
      return len(c.line);
    case "distance": {
      const a = P.get(c.a)!, b = P.get(c.b)!;
      return Math.hypot(b.x - a.x, b.y - a.y);
    }
    case "h_distance":
      return P.get(c.b)!.x - P.get(c.a)!.x;
    case "v_distance":
      return P.get(c.b)!.y - P.get(c.a)!.y;
    case "radius":
      return radius(c.circle);
    case "diameter":
      return radius(c.circle) * 2;
    case "major_radius":
      return ellipseRadii(c.ellipse)[0];
    case "minor_radius":
      return ellipseRadii(c.ellipse)[1];
    case "point_line_distance": {
      const p = P.get(c.p);
      return p ? Math.abs(toLine(c.line, p.x, p.y)) : 0;
    }
    case "line_distance": {
      const l = lineOf(c.b);
      return l ? Math.abs((toLine(c.a, l.a.x, l.a.y) + toLine(c.a, l.b.x, l.b.y)) / 2) : 0;
    }
    case "angle": {
      const la = ent(c.a), lb = ent(c.b);
      if (la?.type !== "line" || lb?.type !== "line") return 0;
      const d = (l: typeof la) => {
        const a = P.get(l.p1)!, b = P.get(l.p2)!;
        return [b.x - a.x, b.y - a.y];
      };
      const [ax, ay] = d(la), [bx, by] = d(lb);
      return (Math.atan2(ax * by - ay * bx, ax * bx + ay * by) * 180) / Math.PI;
    }
    default:
      return 0;
  }
}

/** Expression text stored on a dimension (e.g. "wall * 2"); unknown to the Rust solver, which ignores extra fields. */
export const exprOf = (c: SConstraint): string | undefined => (c as { expr?: string }).expr;

/**
 * Re-evaluate dimension expressions that reference variables so sketches
 * follow variable changes. Returns the same object when nothing changed.
 */
export function applyExpressions(s: Sketch, evalExpr: (text: string) => number | null): Sketch {
  const sketch = asSketch(s);
  let changed = false;
  const constraints = sketch.constraints.map((c) => {
    const e = exprOf(c);
    if (!e) return c;
    const v = evalExpr(e);
    if (v == null) return c;
    // Horizontal/vertical distances are signed (b − a): the stored value keeps the side, the
    // expression the size, as gc-features' sketch evaluation does (F12).
    const negative = (c.type === "h_distance" || c.type === "v_distance") && c.d < 0;
    const value = c.type === "angle" ? v : negative ? -Math.abs(v) : Math.abs(v);
    if (dimensionValue(c) === value) return c;
    changed = true;
    return withDimensionValue(c, value);
  });
  if (!changed) return s.points && s.entities && s.constraints ? s : sketch;
  return { ...sketch, constraints };
}
