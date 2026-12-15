/**
 * What a line being drawn will be tied to, shown before the click (plan 4.7
 * M4 task 13): perpendicular to the line it starts on, tangent to the arc it
 * starts from, or ending perpendicular on a line or tangent on a circle.
 * The snap carries the relation, so the click adds exactly the constraint
 * the preview showed.
 *
 * Also the small constraint glyphs beside the pointer (what the click will
 * add) and the alignment guides as dashed segments from the point they align
 * with, rather than lines across the whole view.
 */
import { curveOf, endsOf, paramOf, type Curve, type Pt } from "./curves";
import type { Click } from "./draw";
import type { ConstraintKind } from "./icons/constraints";
import type { Inference, Snap } from "./inference";
import { isRef } from "./refs";
import { entityPoints, pointMap, type Sketch } from "./sketchModel";

/** Point-like snaps that already decide where the click lands: nothing overrides them. */
const POINT_KINDS = new Set(["end", "mid", "center", "origin", "quad", "intersection"]);

const unit = (v: Pt): Pt => {
  const n = Math.hypot(v[0], v[1]);
  return n > 1e-12 ? [v[0] / n, v[1] / n] : [0, 0];
};
const dot = (a: Pt, b: Pt) => a[0] * b[0] + a[1] * b[1];

/** The tangent direction of a round curve at point `p` on it. */
function tangentAt(c: Curve, p: Pt): Pt {
  if (c.kind === "line") return unit([c.b[0] - c.a[0], c.b[1] - c.a[1]]);
  const r = unit([p[0] - c.c[0], p[1] - c.c[1]]);
  return [-r[1], r[0]];
}

/** Curves that pass through the start of the line: the ones it is an end of, and the one it lies on. */
function curvesAtStart(s: Sketch, from: Click): Curve[] {
  const P = pointMap(s);
  const ids = new Set<string>();
  if (from.id) for (const e of s.entities) if (!isRef(e.id) && entityPoints(e).includes(from.id) && (e.type !== "circle" && e.type !== "arc" ? true : e.center !== from.id)) ids.add(e.id);
  const on = from.snap?.on ?? from.on;
  if (on && !isRef(on)) ids.add(on);
  if (from.snap?.on2 && !isRef(from.snap.on2)) ids.add(from.snap.on2);
  const out: Curve[] = [];
  for (const id of ids) {
    const e = s.entities.find((x) => x.id === id);
    const c = e && curveOf(e, P);
    if (c) out.push(c);
  }
  return out;
}

/** Which automatic relations the line tool may infer (the sketch settings). */
export interface LineInferOptions {
  tangent?: boolean;
  /** Parallel or perpendicular to any line in the sketch. */
  parallel?: boolean;
  /** As long as another line. */
  equal?: boolean;
}

/** Lines within this many degrees of level or upright: Horizontal and Vertical already say it. */
const LEVEL_DEG = 0.5;

/**
 * Refines the base inference for a line from `from` with the pointer at
 * `pt`. Point snaps stay as they are; otherwise a relation within the snap
 * radius takes the pointer onto it: ending perpendicular on a line or
 * tangent on a circle, leaving the start square to its line or along its
 * arc, parallel or square to another line, and as long as another line.
 */
export function inferLine(s: Sketch, from: Click | null, pt: Pt, base: Inference | null, snapRadius: number, o: LineInferOptions = {}): Inference | null {
  const allow = { tangent: o.tangent ?? true, parallel: o.parallel ?? true, equal: o.equal ?? true };
  if (!from || !(snapRadius > 0)) return base;
  if (base?.snap && POINT_KINDS.has(base.snap.kind)) return base;
  const F: Pt = [from.x, from.y];
  const P = pointMap(s);
  let best: { d: number; at: Pt; snap: Snap; guide: Pt[] } | null = null;
  const offer = (d: number, at: Pt, snap: Snap, guide: Pt[]) => {
    if (d < snapRadius && (!best || d < best.d)) best = { d, at, snap, guide };
  };

  // Ending on a curve: tangent to a circle or arc, perpendicular onto a line.
  for (const e of s.entities) {
    if (isRef(e.id)) continue;
    const c = curveOf(e, P);
    if (!c) continue;
    if (c.kind === "line") {
      const d = unit([c.b[0] - c.a[0], c.b[1] - c.a[1]]);
      const t = dot([F[0] - c.a[0], F[1] - c.a[1]], d);
      const foot: Pt = [c.a[0] + d[0] * t, c.a[1] + d[1] * t];
      const len = Math.hypot(c.b[0] - c.a[0], c.b[1] - c.a[1]);
      if (t <= 1e-9 || t >= len - 1e-9 || Math.hypot(foot[0] - F[0], foot[1] - F[1]) < snapRadius) continue;
      offer(Math.hypot(pt[0] - foot[0], pt[1] - foot[1]), foot, { kind: "perpendicular", at: foot, on: c.id, relation: { kind: "perpendicular", to: c.id } }, [F, foot]);
    } else if (allow.tangent) {
      const v: Pt = [F[0] - c.c[0], F[1] - c.c[1]];
      const D = Math.hypot(...v);
      if (D <= c.r * (1 + 1e-6)) continue;
      const base0 = Math.atan2(v[1], v[0]);
      const half = Math.acos(c.r / D);
      for (const ang of [base0 + half, base0 - half]) {
        const T: Pt = [c.c[0] + c.r * Math.cos(ang), c.c[1] + c.r * Math.sin(ang)];
        if (c.kind === "arc" && paramOf(c, T) > c.sweep + 1e-9) continue;
        if (endsOf(c).some((q) => Math.hypot(q[0] - T[0], q[1] - T[1]) < 1e-9)) continue;
        offer(Math.hypot(pt[0] - T[0], pt[1] - T[1]), T, { kind: "tangent", at: T, on: c.id, relation: { kind: "tangent", to: c.id } }, [F, T]);
      }
    }
  }
  if (best) {
    const b = best as { at: Pt; snap: Snap; guide: Pt[] };
    return { at: b.at, snap: b.snap, guides: [b.guide] };
  }

  // Directions: square to the line through the start or along its arc first,
  // then parallel or square to any other line.
  const L = Math.hypot(pt[0] - F[0], pt[1] - F[1]);
  if (L < snapRadius * 2) return withEqual(s, F, pt, base, snapRadius, allow.equal);
  const towards = (dir: Pt, kind: "perpendicular" | "tangent" | "parallel", to: string) => {
    const along = dot([pt[0] - F[0], pt[1] - F[1]], dir);
    if (along <= 0) return;
    const at: Pt = [F[0] + dir[0] * along, F[1] + dir[1] * along];
    const off = Math.hypot(pt[0] - at[0], pt[1] - at[1]);
    offer(off, at, { kind, at, relation: { kind, to } }, [F, [F[0] + dir[0] * (along + snapRadius * 3), F[1] + dir[1] * (along + snapRadius * 3)]]);
  };
  const atStart = curvesAtStart(s, from);
  for (const c of atStart) {
    if (c.kind === "line") {
      const d = tangentAt(c, F);
      towards([-d[1], d[0]], "perpendicular", c.id);
      towards([d[1], -d[0]], "perpendicular", c.id);
    } else if (allow.tangent) {
      const d = tangentAt(c, F);
      // Only from a point on the curve itself.
      if (Math.abs(Math.hypot(F[0] - c.c[0], F[1] - c.c[1]) - c.r) > snapRadius * 0.1) continue;
      towards(d, "tangent", c.id);
      towards([-d[0], -d[1]], "tangent", c.id);
    }
  }
  if (!best && allow.parallel) {
    const near = new Set(atStart.map((c) => c.id));
    for (const e of s.entities) {
      if (e.type !== "line" || isRef(e.id) || near.has(e.id)) continue;
      const c = curveOf(e, P);
      if (!c || c.kind !== "line") continue;
      const d = unit([c.b[0] - c.a[0], c.b[1] - c.a[1]]);
      const deg = (Math.abs(Math.atan2(d[1], d[0])) * 180) / Math.PI;
      // A level or upright line's parallels and squares are Horizontal and Vertical.
      if (Math.min(deg, 180 - deg) < LEVEL_DEG || Math.abs(deg - 90) < LEVEL_DEG) continue;
      towards(d, "parallel", c.id);
      towards([-d[0], -d[1]], "parallel", c.id);
      towards([-d[1], d[0]], "perpendicular", c.id);
      towards([d[1], -d[0]], "perpendicular", c.id);
    }
  }
  // A level or upright direction already reads as horizontal or vertical: keep that.
  if (!best || (base?.snap && (base.snap.kind === "horizontal" || base.snap.kind === "vertical"))) return withEqual(s, F, pt, base, snapRadius, allow.equal);
  const b = best as { at: Pt; snap: Snap; guide: Pt[] };
  return withEqual(s, F, b.at, { at: b.at, snap: b.snap, guides: [b.guide] }, snapRadius, allow.equal);
}

/**
 * As long as another line: with the direction decided (a relation, a level
 * or upright guide, or the pointer's own), a length within the snap radius
 * of another line's moves the end to it and adds an equal constraint.
 * Ends a point or a curve holds are left where they are.
 */
function withEqual(s: Sketch, F: Pt, pt: Pt, inf: Inference | null, snapRadius: number, allowed: boolean): Inference | null {
  if (!allowed) return inf;
  const sn = inf?.snap ?? null;
  if (sn && (POINT_KINDS.has(sn.kind) || sn.on || sn.kind === "align" || sn.kind === "axis")) return inf;
  const at: Pt = inf ? inf.at : pt;
  const L = Math.hypot(at[0] - F[0], at[1] - F[1]);
  if (L < snapRadius * 2) return inf;
  const dir: Pt = [(at[0] - F[0]) / L, (at[1] - F[1]) / L];
  const P = pointMap(s);
  let match: { id: string; len: number; d: number } | null = null;
  for (const e of s.entities) {
    if (e.type !== "line" || isRef(e.id)) continue;
    const a = P.get(e.p1), b = P.get(e.p2);
    if (!a || !b) continue;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const d = Math.abs(len - L);
    if (len > 1e-9 && d < snapRadius && (!match || d < match.d)) match = { id: e.id, len, d };
  }
  if (!match) return inf;
  const end: Pt = [F[0] + dir[0] * match.len, F[1] + dir[1] * match.len];
  return { at: end, snap: sn ? { ...sn, at: end, equal: match.id } : { kind: "equal", at: end, equal: match.id }, guides: inf?.guides ?? [] };
}

/**
 * A circle's rim click: a radius within the snap radius of another circle's
 * or arc's moves the rim onto it and makes them equal. A rim click on a
 * point keeps that point instead.
 */
export function inferCircleRim(s: Sketch, center: Click | null, pt: Pt, base: Inference | null, snapRadius: number): Inference | null {
  if (!center || !(snapRadius > 0)) return base;
  if (base?.snap && (POINT_KINDS.has(base.snap.kind) || base.snap.on)) return base;
  const C: Pt = [center.x, center.y];
  const r = Math.hypot(pt[0] - C[0], pt[1] - C[1]);
  if (r < snapRadius * 2) return base;
  const P = pointMap(s);
  let match: { id: string; r: number; d: number } | null = null;
  for (const e of s.entities) {
    if (isRef(e.id) || (e.type !== "circle" && e.type !== "arc")) continue;
    const c = curveOf(e, P);
    if (!c || c.kind === "line") continue;
    const d = Math.abs(c.r - r);
    if (d < snapRadius && (!match || d < match.d)) match = { id: e.id, r: c.r, d };
  }
  if (!match) return base;
  const at: Pt = [C[0] + ((pt[0] - C[0]) / r) * match.r, C[1] + ((pt[1] - C[1]) / r) * match.r];
  return { at, snap: { kind: "equal", at, equal: match.id }, guides: [] };
}

/**
 * The guides as segments: from the point each one aligns with (the nearest
 * sketch point on it, the start of the line, or the origin) to the snapped
 * point, a little past both.
 */
export function guideSegments(s: Sketch, inf: Inference, from: Pt | null, overshoot: number): Pt[][] {
  const P = [...pointMap(s).values()].filter((p) => !isRef(p.id)).map((p): Pt => [p.x, p.y]);
  const sources: Pt[] = [...P, [0, 0], ...(from ? [from] : [])];
  return inf.guides.map((g): Pt[] | null => {
    if (g.length !== 2) return g;
    const [a, b] = g;
    const horizontal = Math.abs(a[1] - b[1]) < 1e-9, vertical = Math.abs(a[0] - b[0]) < 1e-9;
    // Already a segment (inferLine's), or not an axis-parallel guide: as it is.
    if (!(horizontal || vertical) || Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e3) return g;
    const on = sources.filter((q) => (horizontal ? Math.abs(q[1] - a[1]) < 1e-9 : Math.abs(q[0] - a[0]) < 1e-9));
    const at = inf.at;
    const src = on.filter((q) => Math.hypot(q[0] - at[0], q[1] - at[1]) > 1e-9).sort((p, q) => Math.hypot(p[0] - at[0], p[1] - at[1]) - Math.hypot(q[0] - at[0], q[1] - at[1]))[0];
    // Nothing to align with on it (a point snap's own cross-hair): no guide.
    if (!src) return null;
    const d = unit([at[0] - src[0], at[1] - src[1]]);
    return [
      [src[0] - d[0] * overshoot, src[1] - d[1] * overshoot],
      [at[0] + d[0] * overshoot, at[1] + d[1] * overshoot],
    ];
  }).filter((g): g is Pt[] => !!g);
}

/** The constraints a click with this inference adds, as glyphs for the pointer's badge. */
export function inferenceGlyphs(inf: Inference | null): ConstraintKind[] {
  const s = inf?.snap;
  if (!s) return [];
  switch (s.kind) {
    case "end":
    case "center":
    case "origin":
      return ["coincident"];
    case "mid":
      return ["midpoint"];
    case "quad":
    case "axis":
      return ["on-curve"];
    case "intersection":
      return ["on-curve"];
    case "horizontal":
      return ["horizontal"];
    case "vertical":
      return ["vertical"];
    case "tangent":
      return s.on ? ["tangent", "on-curve"] : ["tangent"];
    case "perpendicular":
      return s.on ? ["perpendicular", "on-curve"] : ["perpendicular"];
    case "parallel":
      return s.equal ? ["parallel", "equal"] : ["parallel"];
    case "equal":
      return ["equal"];
    case "on":
      return ["on-curve"];
    default:
      return [];
  }
}
