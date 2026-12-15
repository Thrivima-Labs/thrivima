/**
 * Generated curves (feat/sketch-depth): conic, equation curve, NACA 4-digit
 * airfoil and stroke text. Each is made of entities gc-sketch already has
 * (splines, lines, arcs, circles), placed exactly when made and pinned, and
 * each reports how far it strays from the true curve as a number:
 *
 * | Generator | Entities | Accuracy | DOF added |
 * |---|---|---|---|
 * | Conic (start, apex, end, rho) | 2^m cubic Bézier pieces (control-point splines) | max deviation from the rational conic ≤ tolerance (m ≤ 5) | 0 (inner control points pinned; ends shared, tangent to the apex lines) |
 * | Equation curve x(t), y(t) | one fit-point spline through samples | ≤ tolerance at every checked sample | 0 (points pinned) |
 * | NACA airfoil | one closed fit-point spline (open trailing edge: plus a line) | ≤ tolerance from the 4-digit formulas | 0 |
 * | Text | lines, arcs and circles of Stroke Sans | exact (the font is lines and arcs) | 0 |
 *
 * "Placed" means the generator's input (rho, the equation, the airfoil's
 * digits, the text) is applied when the curve is made, not held by the
 * solver: to change it, make it again. Sizes typed as expressions are read
 * once, for the same reason.
 */
import { fitPiece } from "../curvesFree";
import type { Sketch } from "../sketchModel";
import { add, dist, rotate, SketchEdit, type P } from "./build";
import { compileExpr } from "./mathExpr";
import { deviation } from "./curveMeasure";

export { deviation, toPolyline } from "./curveMeasure";
export { conic, conicPieces } from "./conic";
import { FONT_NAME, layoutText } from "./strokeFont";

export interface GenReport {
  /** Largest distance from the true curve found by sampling, mm. */
  deviation: number;
  tolerance: number;
  /** Sketch points the curve uses (pinned unless shared). */
  points: number;
  entities: number;
  /** Generator-specific numbers (pieces, chord, thickness, width…). */
  detail: Record<string, number | string>;
}

export interface GenResult {
  sketch: Sketch;
  construction: string[];
  made: string[];
  report: GenReport;
}

export type Gen = GenResult | { error: string };

const TINY = 1e-9;
const DEFAULT_TOL = 0.01;
const pin = (ed: SketchEdit, id: string) => {
  const p = ed.at(id);
  ed.add({ type: "fix", p: id, x: p[0], y: p[1] });
};

// ---------------------------------------------------------------- fit-point curves

/** A pinned fit-point spline through samples of `src` within `tol` (closed when its ends meet). */
function fitted(ed: SketchEdit, src: (v: number) => P, v0: number, v1: number, tol: number, cap: number, start = 7): { id: string; points: number; deviation: number; closed: boolean } | { error: string } {
  const fit = fitPiece(src, v0, v1, [], { degree: 3, tol, start, cap });
  const pts = fit.map((f) => f.at as P);
  const closed = dist(pts[0], pts[pts.length - 1]) <= Math.min(tol, 1e-6);
  if (closed) pts[pts.length - 1] = pts[0];
  const dev = deviation(src, v0, v1, pts, true, 3, Math.max(400, pts.length * 12));
  if (pts.length > cap || !Number.isFinite(dev)) return { error: "The curve could not be fitted." };
  const ids = (closed ? pts.slice(0, -1) : pts).map((p) => ed.point(p));
  for (const id of ids) pin(ed, id);
  const id = ed.entity({ type: "spline", id: "", points: closed ? [...ids, ids[0]] : ids, degree: 3, interpolate: true });
  return { id, points: ids.length, deviation: dev, closed };
}

/**
 * The curve x(t), y(t) for t from `t0` to `t1`, in sketch millimetres about
 * `origin`, as a fit-point spline within `tol` (default 0.01 mm). Closed when
 * it ends where it began.
 */
export function equationCurve(s: Sketch, o: { x: string; y: string; t0: number; t1: number; origin?: P; tol?: number }): Gen {
  const tol = o.tol ?? DEFAULT_TOL;
  const fx = compileExpr(o.x), fy = compileExpr(o.y);
  if ("error" in fx) return { error: `x(t): ${fx.error}` };
  if ("error" in fy) return { error: `y(t): ${fy.error}` };
  if (!(o.t1 > o.t0)) return { error: "The end of t must be greater than its start." };
  if (!(tol > 0)) return { error: "The tolerance must be greater than zero." };
  const origin = o.origin ?? [0, 0];
  const src = (t: number): P => [origin[0] + fx(t), origin[1] + fy(t)];
  for (let i = 0; i <= 64; i++) {
    const p = src(o.t0 + ((o.t1 - o.t0) * i) / 64);
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) return { error: `The curve is undefined at t = ${+(o.t0 + ((o.t1 - o.t0) * i) / 64).toFixed(4)}: check the range (sqrt of a negative, ln of zero, …).` };
  }
  const ed = new SketchEdit(s);
  const f = fitted(ed, src, o.t0, o.t1, tol, 256);
  if ("error" in f) return f;
  if (f.deviation > tol) return { error: `The curve bends too sharply to follow within ${tol} mm with 256 points (it strays ${f.deviation.toFixed(4)} mm): narrow the range of t, or loosen the tolerance.` };
  return { sketch: ed.done(), construction: [], made: [f.id], report: { deviation: f.deviation, tolerance: tol, points: f.points, entities: 1, detail: { closed: f.closed ? "yes" : "no" } } };
}

/** The NACA 4-digit section: m (max camber), p (its position), t (thickness), all chord fractions. */
export function nacaDigits(code: string): { m: number; p: number; t: number } | { error: string } {
  const c = code.trim().toUpperCase().replace(/^NACA\s*/, "");
  if (!/^\d{4}$/.test(c)) return { error: `"${code}" is not a NACA 4-digit code (like 2412 or 0012).` };
  const m = Number(c[0]) / 100, p = Number(c[1]) / 10, t = Number(c.slice(2)) / 100;
  if (!(t > 0)) return { error: "The last two digits (thickness) must not be 00." };
  if (m > 0 && !(p > 0)) return { error: "A cambered section needs its camber position (the second digit) above 0." };
  return { m, p, t };
}

/** The airfoil's outline in chord units, s from 0 (trailing edge, upper) through 1 (leading edge) to 2 (trailing edge, lower). */
export function nacaPoint(d: { m: number; p: number; t: number }, s: number, closedTE: boolean): P {
  const upper = s <= 1;
  const x = upper ? (1 + Math.cos(Math.PI * s)) / 2 : (1 - Math.cos(Math.PI * (s - 1))) / 2;
  const a4 = closedTE ? -0.1036 : -0.1015;
  const yt = 5 * d.t * (0.2969 * Math.sqrt(Math.max(0, x)) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 + a4 * x ** 4);
  let yc = 0, dy = 0;
  if (d.m > 0) {
    if (x < d.p) {
      yc = (d.m / (d.p * d.p)) * (2 * d.p * x - x * x);
      dy = ((2 * d.m) / (d.p * d.p)) * (d.p - x);
    } else {
      yc = (d.m / ((1 - d.p) * (1 - d.p))) * (1 - 2 * d.p + 2 * d.p * x - x * x);
      dy = ((2 * d.m) / ((1 - d.p) * (1 - d.p))) * (d.p - x);
    }
  }
  const th = Math.atan(dy);
  return upper ? [x - yt * Math.sin(th), yc + yt * Math.cos(th)] : [x + yt * Math.sin(th), yc - yt * Math.cos(th)];
}

/**
 * A NACA 4-digit airfoil: leading edge at `origin`, chord `chord` mm along
 * `angle` degrees from +X (counter-clockwise). A closed trailing edge (the
 * modified last coefficient, −0.1036) makes one closed spline; an open one
 * (the original −0.1015) adds a line across the trailing edge. Within `tol`.
 */
export function airfoil(s: Sketch, o: { code: string; chord: number; origin?: P; angle?: number; tol?: number; trailingEdge?: "closed" | "open" }): Gen {
  const d = nacaDigits(o.code);
  if ("error" in d) return d;
  if (!(o.chord > TINY)) return { error: "The chord must be greater than zero." };
  const tol = o.tol ?? DEFAULT_TOL;
  const closedTE = o.trailingEdge !== "open";
  const origin = o.origin ?? [0, 0];
  const ang = ((o.angle ?? 0) * Math.PI) / 180;
  const place = (q: P): P => rotate(add(origin, [q[0] * o.chord, q[1] * o.chord]), origin, ang);
  const src = (v: number) => place(nacaPoint(d, v, closedTE));
  const ed = new SketchEdit(s);
  const f = fitted(ed, src, 0, 2, tol, 256, 15);
  if ("error" in f) return f;
  if (f.deviation > tol) return { error: `The airfoil cannot be followed within ${tol} mm with 256 points (${f.deviation.toFixed(4)} mm): loosen the tolerance.` };
  const made = [f.id];
  if (!closedTE) {
    const e = ed.entities.find((x) => x.id === f.id);
    if (e?.type === "spline") made.push(ed.line(e.points[e.points.length - 1], e.points[0]));
  }
  // Thickest point, in chord fractions, from the formula (for the report).
  let tMax = 0, xAt = 0;
  for (let i = 0; i <= 400; i++) {
    const s1 = i / 400;
    const up = nacaPoint(d, s1, closedTE), lo = nacaPoint(d, 2 - s1, closedTE);
    if (dist(up, lo) > tMax) [tMax, xAt] = [dist(up, lo), (up[0] + lo[0]) / 2];
  }
  return {
    sketch: ed.done(),
    construction: [],
    made,
    report: {
      deviation: f.deviation,
      tolerance: tol,
      points: f.points,
      entities: made.length,
      detail: { code: `NACA ${o.code.replace(/\D/g, "")}`, chord: o.chord, max_thickness_mm: +(tMax * o.chord).toFixed(4), at_chord: +xAt.toFixed(3), max_camber_mm: +(d.m * o.chord).toFixed(4), trailing_edge: closedTE ? "closed" : "open" },
    },
  };
}

// ---------------------------------------------------------------- text

/**
 * Text as sketch geometry in Stroke Sans (single-stroke: lines, arcs and
 * circles a pen or cutter follows, not filled outlines). `height` is the cap
 * height in mm; the baseline starts at `at` and runs along `angle`.
 */
export function text(s: Sketch, o: { text: string; at: P; height: number; angle?: number; spacing?: number }): Gen {
  if (!o.text.trim()) return { error: "Type some text." };
  if (!(o.height > TINY)) return { error: "The text height must be greater than zero." };
  const lay = layoutText(o.text, o.spacing ?? 1);
  if (!lay.strokes.length) return { error: `Stroke Sans has none of these characters: ${lay.missing.join(" ")}` };
  const h = o.height;
  const ang = ((o.angle ?? 0) * Math.PI) / 180;
  const place = (q: readonly [number, number]): P => rotate(add(o.at, [q[0] * h, q[1] * h]), o.at, ang);
  const ed = new SketchEdit(s);
  // One point per distinct spot, so strokes that meet share it (a glyph's loops close).
  const spots: { at: P; id: string }[] = [];
  const pointAt = (q: P): string => {
    const hit = spots.find((x) => dist(x.at, q) < h * 1e-6);
    if (hit) return hit.id;
    const id = ed.point(q);
    pin(ed, id);
    spots.push({ at: q, id });
    return id;
  };
  const made: string[] = [];
  const deg = ang * (180 / Math.PI);
  for (const st of lay.strokes) {
    if (st.kind === "line") {
      const a = place(st.a), b = place(st.b);
      if (dist(a, b) < h * 1e-6) continue;
      made.push(ed.line(pointAt(a), pointAt(b)));
    } else if (st.kind === "circle") {
      const c = ed.point(place(st.c));
      pin(ed, c);
      const id = ed.circle(c, st.r * h);
      ed.add({ type: "radius", circle: id, r: st.r * h });
      made.push(id);
    } else {
      const c = place(st.c);
      const r = st.r * h;
      const a0 = ((st.from + deg) * Math.PI) / 180, a1 = ((st.from + st.sweep + deg) * Math.PI) / 180;
      const pa = pointAt(add(c, [r * Math.cos(a0), r * Math.sin(a0)]));
      const pb = pointAt(add(c, [r * Math.cos(a1), r * Math.sin(a1)]));
      // The ends are pinned and the centre is held by one more equation (pinning it too would be
      // redundant): a radius, or for a half circle, where the radius runs along the arc's own
      // equal-radii condition, the chord through the centre.
      const cid = ed.point(c);
      const id = st.sweep > 0 ? ed.arc(cid, pa, pb) : ed.arc(cid, pb, pa);
      if (Math.abs(Math.abs(st.sweep) - 180) < 1) ed.add({ type: "point_on_line", p: cid, line: ed.hiddenLine(pa, pb, [id]) });
      else ed.add({ type: "radius", circle: id, r });
      made.push(id);
    }
  }
  const width = lay.width * h;
  return {
    sketch: ed.done(),
    construction: [],
    made,
    report: { deviation: 0, tolerance: 0, points: spots.length, entities: made.length, detail: { font: FONT_NAME, style: "single-stroke (not filled)", width_mm: +width.toFixed(3), height_mm: h, missing: lay.missing.join("") } },
  };
}

