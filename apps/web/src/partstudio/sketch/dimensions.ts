/**
 * Dimensions as drawings: extension lines, dimension lines, arrows and where
 * the value sits (plan 4.7 M3), and the smart Dimension tool that infers the
 * kind of dimension from what was picked and where the pointer is.
 *
 * A dimension may carry `at`, its text position in plane coordinates, set
 * where the user placed or dragged it. The solver ignores the field, as it
 * ignores `expr`. Without one, the text goes outside the shape at a fixed
 * distance on screen.
 */
import { formatLength } from "../../ui/format";
import { formatSketchLength } from "./tools/prefs";
import type { Pt } from "./scene";
import { isRef, withRefs } from "./refs";
import { ellipseParam } from "./spline";
import { entityCenter, entityPoints, measure, pointMap, type SConstraint, type SEntity, type Sketch, type SPoint } from "./sketchModel";

export interface DimGeom {
  /** Extension lines, dimension lines and leaders, in plane coordinates. */
  lines: [Pt, Pt][];
  /** Arrowheads: the tip and the direction the arrow points (plane), drawn at a constant size on screen. */
  arrows: { tip: Pt; dir: Pt }[];
  /** Angle arcs: centre, radius and the angles they run between (counter-clockwise from a0 by sweep). */
  arcs: { c: Pt; r: number; a0: number; sweep: number }[];
  /** Where the value is written. */
  text: Pt;
}

const sub = (a: Pt, b: Pt): Pt => [a[0] - b[0], a[1] - b[1]];
const add = (a: Pt, b: Pt): Pt => [a[0] + b[0], a[1] + b[1]];
const mul = (a: Pt, k: number): Pt => [a[0] * k, a[1] * k];
const dot = (a: Pt, b: Pt) => a[0] * b[0] + a[1] * b[1];
const len = (a: Pt) => Math.hypot(a[0], a[1]);
const unit = (a: Pt): Pt => {
  const n = len(a);
  return n > 1e-12 ? [a[0] / n, a[1] / n] : [1, 0];
};
const perp = (a: Pt): Pt => [-a[1], a[0]];
const xy = (p: SPoint): Pt => [p.x, p.y];

/** The stored text position of a dimension, if it was placed. */
export const placedAt = (c: SConstraint): Pt | null => {
  const at = (c as { at?: unknown }).at;
  return Array.isArray(at) && at.length === 2 && at.every((v) => typeof v === "number" && Number.isFinite(v)) ? (at as Pt) : null;
};

export const withPlacedAt = (c: SConstraint, at: Pt | null): SConstraint => {
  const { at: _old, ...rest } = c as SConstraint & { at?: Pt };
  void _old;
  return (at ? { ...rest, at: [round6(at[0]), round6(at[1])] } : rest) as SConstraint;
};

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

/** The middle of each connected shape, by point id: "outside" points away from it. */
export function shapeCentres(s: Sketch): Map<string, Pt> {
  const parent = new Map<string, string>();
  const find = (a: string): string => {
    let r = a;
    while (parent.get(r) !== undefined && parent.get(r) !== r) r = parent.get(r)!;
    parent.set(a, r);
    return r;
  };
  for (const p of s.points) parent.set(p.id, p.id);
  for (const e of s.entities) {
    const [first, ...rest] = entityPoints(e);
    for (const q of rest) if (parent.has(first) && parent.has(q)) parent.set(find(q), find(first));
  }
  const box = new Map<string, [number, number, number, number]>();
  for (const p of s.points) {
    const r = find(p.id);
    const b = box.get(r) ?? [Infinity, Infinity, -Infinity, -Infinity];
    // A circle reaches its radius past its centre point.
    box.set(r, [Math.min(b[0], p.x), Math.min(b[1], p.y), Math.max(b[2], p.x), Math.max(b[3], p.y)]);
  }
  const out = new Map<string, Pt>();
  for (const p of s.points) {
    const b = box.get(find(p.id))!;
    out.set(p.id, [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]);
  }
  return out;
}

interface Ctx {
  P: Map<string, SPoint>;
  ent: (id: string) => SEntity | undefined;
  centres: Map<string, Pt>;
  /** Plane units per CSS pixel. */
  wpp: number;
}

export function dimContext(s: Sketch, wpp: number, centres = shapeCentres(s)): Ctx {
  const P = pointMap(s);
  const byId = new Map(s.entities.map((e) => [e.id, e]));
  return { P, ent: (id) => byId.get(id), centres, wpp };
}

/** The ends of line `id` and the foot of `p` on the line through them. */
function footOn(id: string, p: Pt, k: Ctx): { foot: Pt; a: Pt; b: Pt } | null {
  const l = k.ent(id);
  if (l?.type !== "line") return null;
  const a = k.P.get(l.p1), b = k.P.get(l.p2);
  if (!a || !b) return null;
  const A = xy(a), B = xy(b);
  const d = sub(B, A);
  const L2 = dot(d, d);
  const t = L2 > 1e-24 ? dot(sub(p, A), d) / L2 : 0;
  return { foot: add(A, mul(d, t)), a: A, b: B };
}

/** The two points an aligned, horizontal or vertical dimension measures between. */
function endsOf(c: SConstraint, k: Ctx): [Pt, Pt] | null {
  if (c.type === "point_line_distance") {
    const p = k.P.get(c.p);
    const f = p ? footOn(c.line, xy(p), k) : null;
    return p && f ? [f.foot, xy(p)] : null;
  }
  if (c.type === "line_distance") {
    // From the middle of b to its foot on a: the solver measures there.
    const lb = k.ent(c.b);
    if (lb?.type !== "line") return null;
    const p = k.P.get(lb.p1), q = k.P.get(lb.p2);
    if (!p || !q) return null;
    const m = mul(add(xy(p), xy(q)), 0.5);
    const f = footOn(c.a, m, k);
    return f ? [f.foot, m] : null;
  }
  if (c.type === "length") {
    const l = k.ent(c.line);
    if (l?.type !== "line") return null;
    const a = k.P.get(l.p1), b = k.P.get(l.p2);
    return a && b ? [xy(a), xy(b)] : null;
  }
  if (c.type === "distance" || c.type === "h_distance" || c.type === "v_distance") {
    const a = k.P.get(c.a), b = k.P.get(c.b);
    return a && b ? [xy(a), xy(b)] : null;
  }
  return null;
}

function roundOf(id: string, k: Ctx): { c: Pt; r: number; e: SEntity } | null {
  const e = k.ent(id);
  if (!e || (e.type !== "circle" && e.type !== "arc")) return null;
  const c = k.P.get(e.center);
  if (!c) return null;
  if (e.type === "circle") return { c: xy(c), r: e.r, e };
  const a = k.P.get(e.start);
  return a ? { c: xy(c), r: Math.hypot(a.x - c.x, a.y - c.y), e } : null;
}

/** The text position a dimension gets when it was never placed: outside its shape, a fixed distance away on screen. */
export function defaultAt(c: SConstraint, k: Ctx): Pt | null {
  const gap = 26 * k.wpp;
  const outward = (m: Pt, n: Pt, ref: string | undefined): Pt => {
    const centre = (ref ? k.centres.get(ref) : undefined) ?? m;
    const side = Math.sign(dot(sub(m, centre), n)) || 1;
    return mul(n, side);
  };
  switch (c.type) {
    case "length":
    case "distance": {
      const ends = endsOf(c, k);
      if (!ends) return null;
      const [a, b] = ends;
      const m = mul(add(a, b), 0.5);
      const n = perp(unit(sub(b, a)));
      const ref = c.type === "length" ? (k.ent(c.line) as Extract<SEntity, { type: "line" }> | undefined)?.p1 : c.a;
      return add(m, mul(outward(m, n, ref), gap));
    }
    case "point_line_distance":
    case "line_distance": {
      // Beside the middle of the perpendicular, clear of it.
      const ends = endsOf(c, k);
      if (!ends) return null;
      const [a, b] = ends;
      const m = mul(add(a, b), 0.5);
      return add(m, mul(perp(unit(sub(b, a))), gap));
    }
    case "major_radius":
    case "minor_radius": {
      const g = ellipseAxis(c, k);
      return g ? add(g.rim, mul(g.w, gap * 0.9)) : null;
    }
    case "h_distance":
    case "v_distance": {
      const ends = endsOf(c, k);
      if (!ends) return null;
      const [a, b] = ends;
      const horizontal = c.type === "h_distance";
      const m = mul(add(a, b), 0.5);
      const n: Pt = horizontal ? [0, 1] : [1, 0];
      const o = outward(m, n, c.a);
      // Beyond both points, so the dimension line clears them.
      const far = horizontal ? (o[1] > 0 ? Math.max(a[1], b[1]) : Math.min(a[1], b[1])) : o[0] > 0 ? Math.max(a[0], b[0]) : Math.min(a[0], b[0]);
      return horizontal ? [m[0], far + o[1] * gap] : [far + o[0] * gap, m[1]];
    }
    case "radius":
    case "diameter": {
      const r = roundOf(c.circle, k);
      if (!r) return null;
      let dir: Pt = unit([1, 1]);
      if (r.e.type === "arc") {
        // The middle of the arc.
        const a = k.P.get(r.e.start)!, b = k.P.get(r.e.end)!;
        const a0 = Math.atan2(a.y - r.c[1], a.x - r.c[0]);
        let a1 = Math.atan2(b.y - r.c[1], b.x - r.c[0]);
        while (a1 <= a0) a1 += Math.PI * 2;
        dir = [Math.cos((a0 + a1) / 2), Math.sin((a0 + a1) / 2)];
        // The label box (about 80 × 18 px) must clear the arc as well as its centre point: right after
        // drawing, the next click is on the arc's middle (select it, tangent to it), and a label 23 px
        // out along a diagonal still covered it (3D-03, 3D-11).
        return add(r.c, mul(dir, r.r + k.wpp * (14 + Math.abs(dir[0]) * 40 + Math.abs(dir[1]) * 9)));
      }
      return add(r.c, mul(dir, r.r + gap * 0.9));
    }
    case "angle": {
      const g = angleFrame(c, k);
      if (!g) return null;
      const bis = unit(add(g.da, g.db));
      return add(g.x, mul(len(bis) > 0 ? bis : perp(g.da), Math.max(g.reach * 0.45, 48 * k.wpp)));
    }
    default:
      return null;
  }
}

/** Where two lines of an angle dimension meet, and their directions (p1 → p2). */
function angleFrame(c: Extract<SConstraint, { type: "angle" }>, k: Ctx) {
  const la = k.ent(c.a), lb = k.ent(c.b);
  if (la?.type !== "line" || lb?.type !== "line") return null;
  const a1 = k.P.get(la.p1), a2 = k.P.get(la.p2), b1 = k.P.get(lb.p1), b2 = k.P.get(lb.p2);
  if (!a1 || !a2 || !b1 || !b2) return null;
  const da = unit(sub(xy(a2), xy(a1))), db = unit(sub(xy(b2), xy(b1)));
  // An angle to an axis is drawn at the line's start, from a short reference line in the axis's direction (as a
  // drafter draws an angle to the horizontal), not where the axis would meet the line far off.
  const axisA = isRef(la.id), axisB = isRef(lb.id);
  if (axisA !== axisB) {
    const o1 = xy(axisA ? b1 : a1), o2 = xy(axisA ? b2 : a2);
    const reach = len(sub(o2, o1));
    return axisA ? { x: o1, da, db, ra: 0, rb: reach, reach } : { x: o1, da, db, ra: reach, rb: 0, reach };
  }
  const den = da[0] * db[1] - da[1] * db[0];
  if (Math.abs(den) < 1e-9) return null;
  const w = sub(xy(b1), xy(a1));
  const t = (w[0] * db[1] - w[1] * db[0]) / den;
  const x = add(xy(a1), mul(da, t));
  // How far each line runs from the corner along its direction: extension lines start there.
  const ra = Math.max(0, dot(sub(xy(a1), x), da), dot(sub(xy(a2), x), da));
  const rb = Math.max(0, dot(sub(xy(b1), x), db), dot(sub(xy(b2), x), db));
  return { x, da, db, ra, rb, reach: Math.min(ra, rb) || Math.max(ra, rb) };
}

/** The drawing of a dimension with its text at `at` (plane coordinates). */
export function dimGeometry(c: SConstraint, k: Ctx, at: Pt): DimGeom | null {
  const over = 5 * k.wpp; // extension lines run a little past the dimension line
  const gap = 3 * k.wpp; // and start a little off the geometry
  switch (c.type) {
    case "major_radius":
    case "minor_radius": {
      const g = ellipseAxis(c, k);
      if (!g) return null;
      const outside = len(sub(at, g.c)) > g.r;
      const lines: [Pt, Pt][] = [[g.c, outside ? at : g.rim]];
      return { lines, arrows: [{ tip: g.rim, dir: g.w }], arcs: [], text: at };
    }
    case "length":
    case "distance":
    case "h_distance":
    case "v_distance":
    case "point_line_distance":
    case "line_distance": {
      const ends = endsOf(c, k);
      if (!ends) return null;
      const [a, b] = ends;
      const u: Pt = c.type === "h_distance" ? [1, 0] : c.type === "v_distance" ? [0, 1] : unit(sub(b, a));
      const n = perp(u);
      // Both ends move out to the dimension line, which passes through the text.
      const ta = dot(sub(at, a), n), tb = dot(sub(at, b), n);
      const A2 = add(a, mul(n, ta)), B2 = add(b, mul(n, tb));
      const lines: [Pt, Pt][] = [];
      for (const [p, t, q] of [[a, ta, A2], [b, tb, B2]] as const) {
        const s = Math.sign(t) || 1;
        if (Math.abs(t) > gap) lines.push([add(p, mul(n, gap * s)), add(q, mul(n, over * s))]);
      }
      lines.push([A2, B2]);
      // Text past either end: the dimension line reaches out to it.
      const along = dot(sub(at, A2), u), span = dot(sub(B2, A2), u);
      const lo = Math.min(0, span), hi = Math.max(0, span);
      if (along < lo) lines.push([add(A2, mul(u, lo)), add(A2, mul(u, along))]);
      if (along > hi) lines.push([add(A2, mul(u, hi)), add(A2, mul(u, along))]);
      // A foot beyond the line's ends: the line runs on, as an extension line, to meet the dimension.
      const lineId = c.type === "point_line_distance" ? c.line : c.type === "line_distance" ? c.a : null;
      if (lineId) {
        const f = footOn(lineId, a, k);
        if (f) {
          const d = sub(f.b, f.a), L2 = dot(d, d);
          const t = L2 > 1e-24 ? dot(sub(a, f.a), d) / L2 : 0;
          if (t < 0) lines.push([f.a, add(a, mul(unit(sub(a, f.a)), over))]);
          if (t > 1) lines.push([f.b, add(a, mul(unit(sub(a, f.b)), over))]);
        }
      }
      const d = unit(sub(B2, A2));
      return { lines, arrows: len(sub(B2, A2)) > 1e-9 ? [{ tip: A2, dir: mul(d, -1) }, { tip: B2, dir: d }] : [], arcs: [], text: at };
    }
    case "radius":
    case "diameter": {
      const r = roundOf(c.circle, k);
      if (!r) return null;
      const w = unit(sub(at, r.c));
      const rim = add(r.c, mul(w, r.r));
      const outside = len(sub(at, r.c)) > r.r;
      if (c.type === "radius") {
        return { lines: [[r.c, outside ? at : rim]], arrows: [{ tip: rim, dir: w }], arcs: [], text: at };
      }
      const far = add(r.c, mul(w, -r.r));
      const lines: [Pt, Pt][] = [[far, rim]];
      if (outside) lines.push([rim, at]);
      return { lines, arrows: [{ tip: rim, dir: w }, { tip: far, dir: mul(w, -1) }], arcs: [], text: at };
    }
    case "angle": {
      const g = angleFrame(c, k);
      if (!g) return null;
      const r = Math.max(len(sub(at, g.x)), 12 * k.wpp);
      const a0 = Math.atan2(g.da[1], g.da[0]);
      // The angle the solver measures: from line a's direction to line b's.
      const sweep = Math.atan2(g.da[0] * g.db[1] - g.da[1] * g.db[0], dot(g.da, g.db));
      const end = a0 + sweep;
      const tangent = (t: number, s: number): Pt => mul([-Math.sin(t), Math.cos(t)], s);
      const lines: [Pt, Pt][] = [];
      // Extension lines from where the lines stop out to the arc, when the arc passes beyond them.
      for (const [t, reach] of [[a0, g.ra], [end, g.rb]] as const) {
        const dir: Pt = [Math.cos(t), Math.sin(t)];
        if (r > reach + gap) lines.push([add(g.x, mul(dir, reach + gap)), add(g.x, mul(dir, r + over))]);
      }
      return {
        lines,
        arrows: [
          { tip: add(g.x, mul([Math.cos(a0), Math.sin(a0)], r)), dir: tangent(a0, -Math.sign(sweep) || -1) },
          { tip: add(g.x, mul([Math.cos(end), Math.sin(end)], r)), dir: tangent(end, Math.sign(sweep) || 1) },
        ],
        arcs: [{ c: g.x, r, a0, sweep }],
        text: at,
      };
    }
    default:
      return null;
  }
}

/** "80.00 mm", "⌀20.00 mm", "R5.00 mm", "45.00°": two decimals and the unit (SK-10). */
export function formatDimension(c: SConstraint, v: number): string {
  if (c.type === "angle") return `${formatLength(Math.abs(v)).replace(/ mm$/, "")}°`;
  const l = formatSketchLength(Math.abs(v));
  if (c.type === "diameter") return `⌀${l}`;
  if (c.type === "radius" || c.type === "major_radius" || c.type === "minor_radius") return `R${l}`;
  return l;
}

/** An ellipse radius dimension's centre, the axis end it measures to, the unit direction there and its length. */
function ellipseAxis(c: Extract<SConstraint, { type: "major_radius" | "minor_radius" }>, k: Ctx): { c: Pt; rim: Pt; w: Pt; r: number } | null {
  const e = k.ent(c.ellipse);
  if (e?.type !== "ellipse" && e?.type !== "elliptical_arc") return null;
  const ce = k.P.get(e.center), m = k.P.get(e.major);
  if (!ce || !m) return null;
  const C = xy(ce);
  const a = sub(xy(m), C);
  const axis: Pt = c.type === "major_radius" ? a : mul(perp(a), Math.abs(e.ratio));
  const r = len(axis);
  const w = unit(axis);
  return { c: C, rim: add(C, axis), w, r };
}

// ---------------------------------------------------------------- the smart Dimension tool

export type DimPick = { kind: "point" | "entity"; id: string };

export type Inferred = { c: SConstraint } | { error: string } | null;

const isLevel = (s: Sketch, l: Extract<SEntity, { type: "line" }>, which: "horizontal" | "vertical") => {
  if (s.constraints.some((c) => c.type === which && c.line === l.id)) return true;
  const P = pointMap(s);
  const a = P.get(l.p1), b = P.get(l.p2);
  if (!a || !b) return false;
  const ang = Math.abs((Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI) % 180;
  return which === "horizontal" ? Math.min(ang, 180 - ang) < 0.5 : Math.abs(ang - 90) < 0.5;
};

/** Points a and b ordered so that the measured horizontal (or vertical) distance is positive. */
function ordered(s: Sketch, type: "h_distance" | "v_distance", a: string, b: string): SConstraint {
  const P = pointMap(s);
  const pa = P.get(a)!, pb = P.get(b)!;
  const swap = type === "h_distance" ? pb.x < pa.x : pb.y < pa.y;
  return { type, a: swap ? b : a, b: swap ? a : b, d: 0 };
}

/**
 * Two points: the pointer above or below them gives a horizontal distance,
 * left or right a vertical one, and anywhere else the aligned distance.
 */
function pointPair(s: Sketch, a: string, b: string, cursor: Pt): SConstraint {
  const P = pointMap(s);
  const pa = P.get(a)!, pb = P.get(b)!;
  const x0 = Math.min(pa.x, pb.x), x1 = Math.max(pa.x, pb.x), y0 = Math.min(pa.y, pb.y), y1 = Math.max(pa.y, pb.y);
  const inX = cursor[0] >= x0 && cursor[0] <= x1, inY = cursor[1] >= y0 && cursor[1] <= y1;
  if (inX && !inY && x1 - x0 > 1e-9) return ordered(s, "h_distance", a, b);
  if (inY && !inX && y1 - y0 > 1e-9) return ordered(s, "v_distance", a, b);
  return { type: "distance", a, b, d: 0 };
}

/**
 * What the picks so far measure, with the pointer at `cursor`: null while
 * one more pick is needed (a single point), an error for pairs the solver
 * cannot dimension yet.
 */
export function inferDimension(s0: Sketch, picks0: readonly DimPick[], cursor: Pt): Inferred {
  // The origin and the axes can be picked like a point and lines (refs.ts).
  const s = picks0.some((p) => isRef(p.id)) ? withRefs(s0) : s0;
  // What each pick is follows from the sketch (a caller may not know the origin is a point).
  const picks = picks0.map((p): DimPick => ({ ...p, kind: s.points.some((q) => q.id === p.id) ? "point" : "entity" }));
  const ent = (id: string) => s.entities.find((e) => e.id === id);
  if (!picks.length) return null;
  if (picks.every((p) => isRef(p.id)) && picks.length === 2) return { error: "The origin and the axes are fixed: pick a point or a curve of the sketch with them." };
  if (picks.length === 1) {
    const [p] = picks;
    // An axis has no length of its own: it waits for what it is measured to.
    if (p.kind === "point" || isRef(p.id)) return null;
    const e = ent(p.id);
    if (e?.type === "line") return { c: { type: "length", line: e.id, d: 0 } };
    if (e?.type === "circle") return { c: { type: "diameter", circle: e.id, d: 0 } };
    if (e?.type === "arc") return { c: { type: "radius", circle: e.id, r: 0 } };
    if (e?.type === "ellipse" || e?.type === "elliptical_arc") {
      // The pointer nearer the major axis's ends measures the major radius, nearer the minor's the minor.
      const P = pointMap(s);
      const c = P.get(e.center), m = P.get(e.major);
      if (!c || !m) return null;
      const t = ellipseParam([c.x, c.y], [m.x - c.x, m.y - c.y], e.ratio, cursor);
      return { c: Math.abs(Math.cos(t)) >= Math.abs(Math.sin(t)) ? { type: "major_radius", ellipse: e.id, r: 0 } : { type: "minor_radius", ellipse: e.id, r: 0 } };
    }
    if (e?.type === "spline") return { error: "A spline has no single size. Dimension its points, or between a point and a line, instead." };
    return null;
  }
  const [p, q] = picks;
  if (p.kind === "point" && q.kind === "point") return p.id === q.id ? null : { c: pointPair(s, p.id, q.id, cursor) };
  const centre = (x: DimPick) => {
    const e = x.kind === "entity" ? ent(x.id) : undefined;
    return entityCenter(e);
  };
  // Circles and arcs with points or each other: between their centres.
  const cp = p.kind === "point" ? p.id : centre(p), cq = q.kind === "point" ? q.id : centre(q);
  if (cp && cq && (centre(p) || centre(q))) return cp === cq ? { error: "Those share a centre, so there is no distance to dimension." } : { c: pointPair(s, cp, cq, cursor) };
  const ep = p.kind === "entity" ? ent(p.id) : undefined, eq = q.kind === "entity" ? ent(q.id) : undefined;
  if (ep?.type === "line" && eq?.type === "line") {
    if (ep.id === eq.id) return { c: { type: "length", line: ep.id, d: 0 } };
    const ang = Math.abs(measure(s, { type: "angle", a: ep.id, b: eq.id, deg: 0 })) % 180;
    if (Math.min(ang, 180 - ang) > 0.5) return { c: { type: "angle", a: ep.id, b: eq.id, deg: 0 } };
    if (isLevel(s, ep, "horizontal")) return { c: ordered(s, "v_distance", ep.p1, eq.p1) };
    if (isLevel(s, ep, "vertical")) return { c: ordered(s, "h_distance", ep.p1, eq.p1) };
    // Slanted and parallel: the distance between them, square to both. An axis is the line it is measured from.
    const [from, to] = isRef(eq.id) ? [eq, ep] : [ep, eq];
    return { c: { type: "line_distance", a: from.id, b: to.id, d: 0 } };
  }
  const line = ep?.type === "line" ? ep : eq?.type === "line" ? eq : undefined;
  // A circle or arc to a line: from its centre.
  const pt = p.kind === "point" ? p.id : q.kind === "point" ? q.id : centre(p) ?? centre(q);
  if (line && pt) {
    if (isLevel(s, line, "horizontal")) return { c: ordered(s, "v_distance", line.p1, pt) };
    if (isLevel(s, line, "vertical")) return { c: ordered(s, "h_distance", line.p1, pt) };
    if (line.p1 === pt || line.p2 === pt) return { error: "That point is an end of the line. Pick a point off it." };
    return { c: { type: "point_line_distance", p: pt, line: line.id, d: 0 } };
  }
  return { error: "Those two can't be dimensioned together. Pick a line, a circle, an ellipse, two points or two lines." };
}

/** The value a new dimension starts with: what it measures now (positive, angles with their sign). */
export function measuredValue(s: Sketch, c: SConstraint): number {
  const v = measure(withRefs(s), c);
  return c.type === "angle" ? v : Math.abs(v);
}
