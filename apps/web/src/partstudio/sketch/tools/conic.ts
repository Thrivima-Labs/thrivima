/**
 * Conic (feat/sketch-depth): from start to end with end tangents meeting at
 * an apex, its fullness set by rho; as cubic Bézier pieces (control-point
 * splines) within a tolerance of the true rational conic, the apex lines
 * construction and tangent at both ends. Kept apart from generators.ts so
 * the Conic click tool does not load the font and airfoil code.
 */
import type { Click } from "../draw";
import type { Sketch } from "../sketchModel";
import { add, at, dist, SketchEdit, type P } from "./build";
import { deviation } from "./curveMeasure";
import type { Gen } from "./generators";

const DEFAULT_TOL = 0.01;
const pick = (c: Click | P): P => (Array.isArray(c) ? c : at(c));
const pin = (ed: SketchEdit, id: string) => {
  const p = ed.at(id);
  ed.add({ type: "fix", p: id, x: p[0], y: p[1] });
};

// ---------------------------------------------------------------- conic

/** Point of the rational quadratic Bézier (weights 1, w, 1) at t. */
function rq(p0: P, p1: P, p2: P, w: number, t: number): P {
  const a = (1 - t) * (1 - t), b = 2 * w * t * (1 - t), c = t * t;
  const d = a + b + c;
  return [(a * p0[0] + b * p1[0] + c * p2[0]) / d, (a * p0[1] + b * p1[1] + c * p2[1]) / d];
}

type RQ = { p0: P; p1: P; p2: P; w: number };

/** Halves a standard-form rational quadratic at its middle (both halves standard form again). */
function halve(q: RQ): [RQ, RQ] {
  const { p0, p1, p2, w } = q;
  const m: P = [(p0[0] + 2 * w * p1[0] + p2[0]) / (2 + 2 * w), (p0[1] + 2 * w * p1[1] + p2[1]) / (2 + 2 * w)];
  const wn = Math.sqrt((1 + w) / 2);
  const l1: P = [(p0[0] + w * p1[0]) / (1 + w), (p0[1] + w * p1[1]) / (1 + w)];
  const r1: P = [(w * p1[0] + p2[0]) / (1 + w), (w * p1[1] + p2[1]) / (1 + w)];
  return [{ p0, p1: l1, p2: m, w: wn }, { p0: m, p1: r1, p2, w: wn }];
}

/** The cubic Bézier that matches a rational quadratic's ends, end tangents and middle point: inner points k = 4w / 3(1 + w) of the way to the apex. */
function cubicOf(q: RQ): [P, P, P, P] {
  const k = (4 * q.w) / (3 * (1 + q.w));
  return [q.p0, add(q.p0, [k * (q.p1[0] - q.p0[0]), k * (q.p1[1] - q.p0[1])]), add(q.p2, [k * (q.p1[0] - q.p2[0]), k * (q.p1[1] - q.p2[1])]), q.p2];
}

/** The conic's pieces for a tolerance: halved until every piece's cubic is within it (at most 32 pieces). */
export function conicPieces(p0: P, apex: P, p2: P, rho: number, tol: number): { pieces: [P, P, P, P][]; deviation: number } {
  const w = rho / (1 - rho);
  let parts: RQ[] = [{ p0, p1: apex, p2, w }];
  for (let m = 0; ; m++) {
    const cubics = parts.map(cubicOf);
    const dev = Math.max(...parts.map((q, i) => deviation((t) => rq(q.p0, q.p1, q.p2, q.w, t), 0, 1, cubics[i], false, 3, 160)));
    if (dev <= tol || m >= 5) return { pieces: cubics, deviation: dev };
    parts = parts.flatMap(halve);
  }
}

/**
 * A conic from `start` to `end` whose end tangents meet at `apex`; `rho`
 * (0 < rho < 1) sets its fullness: below 0.5 an ellipse, 0.5 a parabola,
 * above a hyperbola. Built of cubic Bézier pieces within `tol` of the true
 * (rational) conic; the apex lines are construction, tangent at both ends.
 */
export function conic(s: Sketch, start: Click | P, end: Click | P, apex: P, rho: number, o: { tol?: number } = {}): Gen {
  const tol = o.tol ?? DEFAULT_TOL;
  if (!(rho > 0 && rho < 1)) return { error: "Rho must be between 0 and 1 (0.5 is a parabola, below an ellipse, above a hyperbola)." };
  if (!(tol > 0)) return { error: "The tolerance must be greater than zero." };
  const a = pick(start), b = pick(end);
  if (dist(a, b) < 1e-6) return { error: "Pick a start and an end apart from each other." };
  const side = (apex[0] - a[0]) * (b[1] - a[1]) - (apex[1] - a[1]) * (b[0] - a[0]);
  if (Math.abs(side) < 1e-9 * dist(a, b) ** 2) return { error: "Move the apex off the line from start to end: it is where the end tangents meet." };
  const { pieces, deviation: dev } = conicPieces(a, apex, b, rho, tol);
  const ed = new SketchEdit(s);
  // Ends made here are pinned; ends picked on existing points stay theirs (shared).
  const endPoint = (c: Click | P, p: P) => {
    if (!Array.isArray(c) && c.id) return ed.click(c);
    const id = Array.isArray(c) ? ed.point(p) : ed.click(c);
    pin(ed, id);
    return id;
  };
  const sid = endPoint(start, a);
  const eid = endPoint(end, b);
  const apexId = ed.point(apex);
  const l1 = ed.line(sid, apexId), l2 = ed.line(apexId, eid);
  const made: string[] = [];
  let prev = sid;
  pieces.forEach((pc, i) => {
    const c1 = ed.point(pc[1]), c2 = ed.point(pc[2]);
    pin(ed, c1);
    pin(ed, c2);
    const last = i === pieces.length - 1;
    const endId = last ? eid : ed.point(pc[3]);
    if (!last) pin(ed, endId);
    made.push(ed.entity({ type: "spline", id: "", points: [prev, c1, c2, endId], degree: 3, interpolate: false }));
    prev = endId;
  });
  ed.add({ type: "tangent", a: l1, b: made[0] }, { type: "tangent", a: l2, b: made[made.length - 1] });
  return {
    sketch: ed.done(),
    construction: [l1, l2],
    made: [...made, l1, l2],
    report: { deviation: dev, tolerance: tol, points: 3 + pieces.length * 3 - 1, entities: made.length, detail: { rho, pieces: pieces.length, kind: rho < 0.5 ? "ellipse" : rho === 0.5 ? "parabola" : "hyperbola" } },
  };
}

