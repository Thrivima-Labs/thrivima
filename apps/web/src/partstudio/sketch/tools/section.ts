/**
 * Sketch plane ∩ body, from the body's display mesh (feat/sketch-depth):
 *
 * - `sectionLoops`: every triangle cut by the plane gives a segment; the
 *   segments are chained into polylines, one per B-rep face the mesh labels
 *   (so a face change is a break), in sketch coordinates.
 * - `sectionToSketch` mode "curves" (Intersection curve): each face's piece
 *   becomes a line, a circle, an arc (when every point is within the
 *   tolerance of it) or else a fit-point spline;
 * - mode "spline" (Fit curves to section): each loop is joined across faces
 *   and fitted with as few fit-point splines as the tolerance allows, broken
 *   only at sharp corners.
 *
 * The report gives the largest distance from the section's points to what
 * was drawn. The section is of the display mesh, which itself lies within
 * the mesh's chordal deflection of the exact surface (the body's mesh stats
 * say how much): exact on planar faces; on a curved face a cut can cross a
 * facet's diagonal, whose middle lies inside the surface by up to that
 * deflection (a fitted circle splits the difference).
 */
import type { Frame, Sketch } from "../sketchModel";
import { fitPiece } from "../curvesFree";
import { add, dist, dot, mul, sub, type P } from "./build";
import { deviation } from "./curveMeasure";
import { Placed } from "./placed";

type V3 = [number, number, number];

export interface MeshInput {
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
  /** Column-major 4×4 placement of the positions, when the body is moved. */
  matrix?: ArrayLike<number>;
  /** Triangle index ranges per B-rep face (index into `indices`). */
  faces?: readonly { ref: string; start: number; count: number }[];
}

export interface SectionLoop {
  face: string | null;
  pts: P[];
  closed: boolean;
}

const d3 = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The polylines where the plane of `frame` cuts the mesh, per face, in sketch (plane) coordinates. */
export function sectionLoops(mesh: MeshInput, frame: Frame): SectionLoop[] {
  const pos = mesh.positions, idx = mesh.indices, mx = mesh.matrix;
  const vert = (i: number): V3 => {
    const x = pos[3 * i], y = pos[3 * i + 1], z = pos[3 * i + 2];
    if (!mx) return [x, y, z];
    return [mx[0] * x + mx[4] * y + mx[8] * z + mx[12], mx[1] * x + mx[5] * y + mx[9] * z + mx[13], mx[2] * x + mx[6] * y + mx[10] * z + mx[14]];
  };
  const o = frame.origin, n = frame.n;
  const sd = (v: V3) => d3([v[0] - o[0], v[1] - o[1], v[2] - o[2]], n);
  const toPlane = (v: V3): P => [d3([v[0] - o[0], v[1] - o[1], v[2] - o[2]], frame.x), d3([v[0] - o[0], v[1] - o[1], v[2] - o[2]], frame.y)];
  // Size of the mesh for the tolerances below.
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < pos.length; i++) [lo, hi] = [Math.min(lo, pos[i]), Math.max(hi, pos[i])];
  const scale = Math.max(1, hi - lo);
  const eps = scale * 1e-9;
  const ranges = mesh.faces?.length ? mesh.faces.map((f) => ({ face: f.ref as string | null, start: f.start, count: f.count })) : [{ face: null as string | null, start: 0, count: idx.length }];
  const out: SectionLoop[] = [];
  for (const r of ranges) {
    const segs: [P, P][] = [];
    for (let t = r.start; t + 2 < r.start + r.count; t += 3) {
      const v = [vert(idx[t]), vert(idx[t + 1]), vert(idx[t + 2])];
      // A vertex exactly on the plane counts as just above it: no double crossings, no lost ones.
      const s = v.map((p) => {
        const x = sd(p);
        return Math.abs(x) <= eps ? eps : x;
      });
      const pts: P[] = [];
      for (let k = 0; k < 3; k++) {
        const a = k, b = (k + 1) % 3;
        if ((s[a] > 0) !== (s[b] > 0)) {
          const t2 = s[a] / (s[a] - s[b]);
          pts.push(toPlane([v[a][0] + (v[b][0] - v[a][0]) * t2, v[a][1] + (v[b][1] - v[a][1]) * t2, v[a][2] + (v[b][2] - v[a][2]) * t2]));
        }
      }
      if (pts.length === 2 && dist(pts[0], pts[1]) > eps) segs.push([pts[0], pts[1]]);
    }
    out.push(...chain(segs, scale * 1e-7).map((c) => ({ face: r.face, ...c })));
  }
  return out;
}

/** Joins segments end to end into polylines (closed where they come back to their start). */
function chain(segs: [P, P][], tol: number): { pts: P[]; closed: boolean }[] {
  const key = (p: P) => `${Math.round(p[0] / tol)},${Math.round(p[1] / tol)}`;
  const at = new Map<string, number[]>();
  segs.forEach((s, i) => {
    for (const p of s) at.set(key(p), [...(at.get(key(p)) ?? []), i]);
  });
  const used = new Set<number>();
  const out: { pts: P[]; closed: boolean }[] = [];
  const next = (p: P) => (at.get(key(p)) ?? []).find((i) => !used.has(i));
  for (let i = 0; i < segs.length; i++) {
    if (used.has(i)) continue;
    used.add(i);
    let line: P[] = [segs[i][0], segs[i][1]];
    // Forward from the end, then backward from the start.
    for (let j = next(line[line.length - 1]); j != null; j = next(line[line.length - 1])) {
      used.add(j);
      const s = segs[j];
      line.push(key(s[0]) === key(line[line.length - 1]) ? s[1] : s[0]);
    }
    for (let j = next(line[0]); j != null; j = next(line[0])) {
      used.add(j);
      const s = segs[j];
      line = [key(s[0]) === key(line[0]) ? s[1] : s[0], ...line];
    }
    const closed = line.length > 3 && key(line[0]) === key(line[line.length - 1]);
    if (closed) line[line.length - 1] = line[0];
    out.push({ pts: line, closed });
  }
  return out;
}

// ---------------------------------------------------------------- fitting

/** Least-squares circle (Kåsa), with its largest radial misfit. */
function fitCircle(pts: readonly P[]): { c: P; r: number; misfit: number } | null {
  if (pts.length < 3) return null;
  const m = pts.reduce((a, p) => add(a, p), [0, 0] as P).map((v) => v / pts.length) as P;
  let suu = 0, svv = 0, suv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (const p of pts) {
    const u = p[0] - m[0], v = p[1] - m[1];
    suu += u * u; svv += v * v; suv += u * v; suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u;
  }
  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-18) return null;
  const b1 = (suuu + suvv) / 2, b2 = (svvv + svuu) / 2;
  const uc = (b1 * svv - b2 * suv) / det, vc = (suu * b2 - suv * b1) / det;
  const c: P = [m[0] + uc, m[1] + vc];
  const r = Math.sqrt(uc * uc + vc * vc + (suu + svv) / pts.length);
  return { c, r, misfit: Math.max(...pts.map((p) => Math.abs(dist(p, c) - r))) };
}

const lineMisfit = (pts: readonly P[]) => {
  const a = pts[0], b = pts[pts.length - 1];
  const L = dist(a, b);
  if (L < 1e-12) return Infinity;
  const nrm: P = [-(b[1] - a[1]) / L, (b[0] - a[0]) / L];
  return Math.max(...pts.map((p) => Math.abs(dot(sub(p, a), nrm))));
};

/** Arc-length parameterisation of a polyline: v in [0, 1]. */
function polySource(pts: readonly P[]): (v: number) => P {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
  const L = cum[cum.length - 1] || 1;
  return (v) => {
    const target = Math.max(0, Math.min(1, v)) * L;
    let j = 1;
    while (j < cum.length - 1 && cum[j] < target) j++;
    const t = (target - cum[j - 1]) / Math.max(cum[j] - cum[j - 1], 1e-300);
    return add(pts[j - 1], mul(sub(pts[j], pts[j - 1]), t));
  };
}

/** Indices where the polyline turns sharper than `deg` degrees (its corners). */
function corners(pts: readonly P[], closed: boolean, deg: number): number[] {
  const out: number[] = [];
  const cos = Math.cos((deg * Math.PI) / 180);
  const n = pts.length;
  // A closed polyline repeats its first point at the end: neighbours wrap over n − 1 points.
  const m = closed ? n - 1 : n;
  for (let i = closed ? 0 : 1; i < (closed ? m : n - 1); i++) {
    const a = pts[closed ? (i - 1 + m) % m : i - 1], b = pts[i], c = pts[closed ? (i + 1) % m : i + 1];
    const u = sub(b, a), w = sub(c, b);
    const lu = Math.hypot(...u), lw = Math.hypot(...w);
    if (lu < 1e-12 || lw < 1e-12) continue;
    if (dot(u, w) / (lu * lw) < cos) out.push(i);
  }
  return out;
}

export interface SectionReport {
  /** Section polylines found (loops and open pieces). */
  loops: number;
  entities: Record<string, number>;
  /** Largest distance from a section point to what was drawn, mm. */
  deviation: number;
  tolerance: number;
}

export type SectionResult = { ok: true; sketch: Sketch; made: string[]; report: SectionReport } | { ok: false; error: string };

/**
 * Draws the section of `meshes` by the sketch plane into `s`. Mode "curves"
 * (default) keeps each face's piece and names it a line, circle or arc when
 * it is one within `tol`; mode "spline" fits each loop with fit-point
 * splines, broken at corners sharper than 30°.
 */
export function sectionToSketch(s: Sketch, meshes: readonly MeshInput[], frame: Frame, o: { tol?: number; mode?: "curves" | "spline"; pin?: boolean } = {}): SectionResult {
  const tol = o.tol ?? 0.01;
  if (!(tol > 0)) return { ok: false, error: "The tolerance must be greater than zero." };
  const loops = meshes.flatMap((m) => sectionLoops(m, frame)).filter((l) => l.pts.length >= 2);
  if (!loops.length) return { ok: false, error: "The sketch plane does not cut any body: move the plane through the part." };
  const pl = new Placed(s, { pin: o.pin ?? true, merge: tol / 10 });
  const counts: Record<string, number> = {};
  const bump = (k: string, id: string | null) => {
    if (id) counts[k] = (counts[k] ?? 0) + 1;
  };
  let worst = 0;
  const spline = (pts: P[], closed: boolean) => {
    const src = polySource(pts);
    const fit = fitPiece(src, 0, 1, [], { degree: 3, tol, start: 3, cap: 128 });
    const fp = fit.map((f) => f.at as P);
    if (closed) fp[fp.length - 1] = fp[0];
    const dev = deviation((v) => src(v), 0, 1, fp, true, 3, Math.max(200, pts.length * 2));
    worst = Math.max(worst, dev);
    bump("spline", pl.spline(fp, { interpolate: true }));
  };
  const piece = (pts: P[], closed: boolean) => {
    if (pts.length < 2) return;
    const lm = closed ? Infinity : lineMisfit(pts);
    if (lm <= tol) {
      worst = Math.max(worst, lm);
      bump("line", pl.line(pts[0], pts[pts.length - 1]));
      return;
    }
    const c = fitCircle(closed ? pts.slice(0, -1) : pts);
    if (c && c.misfit <= tol) {
      worst = Math.max(worst, c.misfit);
      if (closed) bump("circle", pl.circle(c.c, c.r));
      else {
        const a0 = Math.atan2(pts[0][1] - c.c[1], pts[0][0] - c.c[0]);
        // Sweep: summed turning of the radius along the points (sign = direction).
        let sweep = 0;
        for (let i = 1; i < pts.length; i++) {
          const u = sub(pts[i - 1], c.c), w = sub(pts[i], c.c);
          sweep += Math.atan2(u[0] * w[1] - u[1] * w[0], dot(u, w));
        }
        // The arc's ends are the section's ends (on the circle within the tolerance).
        bump("arc", pl.arc(c.c, c.r, a0, sweep, [pts[0], pts[pts.length - 1]]));
      }
      return;
    }
    spline(pts, closed);
  };
  if ((o.mode ?? "curves") === "curves") {
    for (const l of loops) {
      // A face's piece can still have corners (a planar face's outline): split there.
      const cs = corners(l.pts, l.closed, 20);
      if (!cs.length) piece(l.pts, l.closed);
      else {
        const n = l.pts.length;
        const cuts = l.closed ? cs : [0, ...cs, n - 1];
        for (let k = 0; k + (l.closed ? 0 : 1) < cuts.length; k++) {
          const i0 = cuts[k], i1 = l.closed ? cuts[(k + 1) % cuts.length] : cuts[k + 1];
          const part: P[] = [];
          for (let i = i0; ; i = (i + 1) % (n - (l.closed ? 1 : 0))) {
            part.push(l.pts[i]);
            if (i === i1 && part.length > 1) break;
            if (part.length > n + 1) break;
          }
          piece(part, false);
        }
      }
    }
  } else {
    // Join pieces end to end across faces into whole loops, then fit between corners.
    const whole = chain(loops.flatMap((l) => l.pts.slice(1).map((p, i) => [l.pts[i], p] as [P, P])), tol / 100);
    for (const l of whole) {
      const cs = corners(l.pts, l.closed, 30);
      if (!cs.length) {
        spline(l.pts, l.closed);
        continue;
      }
      const n = l.pts.length - (l.closed ? 1 : 0);
      const cuts = l.closed ? cs : [0, ...cs, l.pts.length - 1];
      for (let k = 0; k + (l.closed ? 0 : 1) < cuts.length; k++) {
        const i0 = cuts[k], i1 = l.closed ? cuts[(k + 1) % cuts.length] : cuts[k + 1];
        const part: P[] = [];
        for (let i = i0; ; i = (i + 1) % n) {
          part.push(l.pts[i]);
          if (i === i1 && part.length > 1) break;
          if (part.length > n + 1) break;
        }
        if (lineMisfit(part) <= tol) {
          worst = Math.max(worst, lineMisfit(part));
          bump("line", pl.line(part[0], part[part.length - 1]));
        } else spline(part, false);
      }
    }
  }
  if (!pl.made.length) return { ok: false, error: "The section is too small to draw at this tolerance." };
  return { ok: true, sketch: pl.done(), made: pl.made, report: { loops: loops.length, entities: counts, deviation: worst, tolerance: tol } };
}
