/**
 * Ellipse and B-spline math, ported step for step from gc-sketch's
 * `curve.rs` so the browser draws, snaps to and previews the curve the
 * solver and the kernel use. Pure and allocation-light.
 *
 * Ellipse: centre c, major vector a (centre to the end of the major axis),
 * ratio k = minor ÷ major. P(t) = c + a·cos t + b·sin t with b = k·a turned
 * a quarter counter-clockwise; t grows counter-clockwise.
 *
 * Spline: clamped B-spline on [0, 1], by control points or through points
 * (global interpolation, centripetal parameters, averaged knots).
 */
export type V2 = [number, number];

export interface BSpline {
  degree: number;
  poles: V2[];
  /** Full clamped knot vector: poles.length + degree + 1 values on [0, 1]. */
  knots: number[];
}

const TAU = Math.PI * 2;

// ---------------------------------------------------------------- ellipse

export const ellipseMinor = (a: V2, k: number): V2 => [-a[1] * k, a[0] * k];

export function ellipsePoint(c: V2, a: V2, k: number, t: number): V2 {
  const b = ellipseMinor(a, k);
  const s = Math.sin(t), co = Math.cos(t);
  return [c[0] + a[0] * co + b[0] * s, c[1] + a[1] * co + b[1] * s];
}

export function ellipseDeriv(a: V2, k: number, t: number): V2 {
  const b = ellipseMinor(a, k);
  const s = Math.sin(t), co = Math.cos(t);
  return [-a[0] * s + b[0] * co, -a[1] * s + b[1] * co];
}

/** Eccentric angle of `p` (exact on the ellipse), in (-π, π]. */
export function ellipseParam(c: V2, a: V2, k: number, p: V2): number {
  const r2 = Math.max(a[0] * a[0] + a[1] * a[1], 1e-300);
  const d: V2 = [p[0] - c[0], p[1] - c[1]];
  const u = (d[0] * a[0] + d[1] * a[1]) / r2;
  const w = (a[0] * d[1] - a[1] * d[0]) / r2;
  return Math.atan2(w / Math.max(Math.abs(k), 1e-300), u);
}

/** Counter-clockwise ellipse piece from angle t0 to t1 (t1 > t0), sampled. */
export function ellipsePolyline(c: V2, a: V2, k: number, t0 = 0, t1 = TAU, perTurn = 96): V2[] {
  const n = Math.max(2, Math.ceil(((t1 - t0) / TAU) * perTurn));
  const out: V2[] = [];
  for (let i = 0; i <= n; i++) out.push(ellipsePoint(c, a, k, t0 + ((t1 - t0) * i) / n));
  return out;
}

/** The angles an elliptical arc runs between, counter-clockwise from its start to its end. */
export function ellipseSpan(c: V2, a: V2, k: number, start: V2, end: V2): [number, number] {
  const t0 = ellipseParam(c, a, k, start);
  let t1 = ellipseParam(c, a, k, end);
  while (t1 <= t0 + 1e-9) t1 += TAU;
  return [t0, t1];
}

// ---------------------------------------------------------------- B-spline

function span(s: BSpline, u: number): number {
  const p = s.degree, n = s.poles.length;
  if (u >= s.knots[n]) return n - 1;
  if (u <= s.knots[p]) return p;
  let lo = p, hi = n;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (u < s.knots[mid]) hi = mid;
    else lo = mid;
  }
  return lo;
}

/** Non-zero basis functions and their first `nd` derivatives (The NURBS Book, A2.3). */
function basisDerivs(s: BSpline, i: number, u: number, nd: number): number[][] {
  const p = s.degree, k = s.knots;
  const ndu = Array.from({ length: p + 1 }, () => new Array<number>(p + 1).fill(0));
  const left = new Array<number>(p + 1).fill(0), right = new Array<number>(p + 1).fill(0);
  ndu[0][0] = 1;
  for (let j = 1; j <= p; j++) {
    left[j] = u - k[i + 1 - j];
    right[j] = k[i + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      ndu[j][r] = right[r + 1] + left[j - r];
      const temp = ndu[j][r] !== 0 ? ndu[r][j - 1] / ndu[j][r] : 0;
      ndu[r][j] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    ndu[j][j] = saved;
  }
  const ders = Array.from({ length: nd + 1 }, () => new Array<number>(p + 1).fill(0));
  for (let j = 0; j <= p; j++) ders[0][j] = ndu[j][p];
  const a = [new Array<number>(p + 1).fill(0), new Array<number>(p + 1).fill(0)];
  for (let r = 0; r <= p; r++) {
    let s1 = 0, s2 = 1;
    a[0][0] = 1;
    for (let kk = 1; kk <= Math.min(nd, p); kk++) {
      let d = 0;
      const rk = r - kk, pk = p - kk;
      if (r >= kk) {
        a[s2][0] = a[s1][0] / ndu[pk + 1][rk];
        d = a[s2][0] * ndu[rk][pk];
      }
      const j1 = rk >= -1 ? 1 : -rk;
      const j2 = r - 1 <= pk ? kk - 1 : p - r;
      for (let j = j1; j <= j2; j++) {
        a[s2][j] = (a[s1][j] - a[s1][j - 1]) / ndu[pk + 1][rk + j];
        d += a[s2][j] * ndu[rk + j][pk];
      }
      if (r <= pk) {
        a[s2][kk] = -a[s1][kk - 1] / ndu[pk + 1][r];
        d += a[s2][kk] * ndu[r][pk];
      }
      ders[kk][r] = d;
      [s1, s2] = [s2, s1];
    }
  }
  let f = p;
  for (let kk = 1; kk <= nd; kk++) {
    for (let j = 0; j <= p; j++) ders[kk][j] *= f;
    f *= Math.max(0, p - kk);
  }
  return ders;
}

/** Point and first `nd` derivatives at `u`. */
export function splineDerivs(s: BSpline, u: number, nd = 1): V2[] {
  const p = s.degree;
  const i = span(s, u);
  const b = basisDerivs(s, i, u, nd);
  const out: V2[] = [];
  for (let k = 0; k <= nd; k++) {
    let x = 0, y = 0;
    if (k <= p)
      for (let j = 0; j <= p; j++) {
        const q = s.poles[i - p + j];
        x += b[k][j] * q[0];
        y += b[k][j] * q[1];
      }
    out.push([x, y]);
  }
  return out;
}

export const splinePoint = (s: BSpline, u: number): V2 => splineDerivs(s, u, 0)[0];

/** Distinct knots inside the domain, ends included. */
export function splineBreaks(s: BSpline): number[] {
  const out: number[] = [];
  for (const k of s.knots.slice(s.degree, s.poles.length + 1)) if (!out.length || Math.abs(k - out[out.length - 1]) > 1e-14) out.push(k);
  return out;
}

/** Sampled from u0 to u1 (either order), `perSpan` points per knot span crossed. */
export function splinePolyline(s: BSpline, u0 = 0, u1 = 1, perSpan = 16): V2[] {
  const lo = Math.min(u0, u1), hi = Math.max(u0, u1);
  const spans = Math.max(1, splineBreaks(s).filter((b, i, all) => i > 0 && b > lo && all[i - 1] < hi).length);
  const n = Math.max(2, spans * perSpan);
  const out: V2[] = [];
  for (let k = 0; k <= n; k++) out.push(splinePoint(s, u0 + ((u1 - u0) * k) / n));
  return out;
}

/** Parameter of the curve point nearest `q`. */
export function splineClosest(s: BSpline, q: V2): number {
  const br = splineBreaks(s);
  let best = Infinity, u = 0;
  for (let i = 1; i < br.length; i++)
    for (let k = 0; k <= 8; k++) {
      const t = br[i - 1] + ((br[i] - br[i - 1]) * k) / 8;
      const p = splinePoint(s, t);
      const d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2;
      if (d < best) [best, u] = [d, t];
    }
  for (let it = 0; it < 20; it++) {
    const [p, d1, d2] = splineDerivs(s, u, 2);
    const r: V2 = [p[0] - q[0], p[1] - q[1]];
    const f = r[0] * d1[0] + r[1] * d1[1];
    const df = d1[0] * d1[0] + d1[1] * d1[1] + r[0] * d2[0] + r[1] * d2[1];
    if (Math.abs(df) < 1e-300) break;
    const step = f / df;
    u = Math.min(1, Math.max(0, u - step));
    if (Math.abs(step) < 1e-14) break;
  }
  return u;
}

function clampedUniform(n: number, p: number): number[] {
  const k = new Array<number>(p + 1).fill(0);
  const inner = n - p - 1;
  for (let j = 1; j <= inner; j++) k.push(j / (inner + 1));
  for (let j = 0; j <= p; j++) k.push(1);
  return k;
}

/** Solves A x = b in place by Gaussian elimination with partial pivoting (small dense systems). */
function solveDense(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-300) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      if (f) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let v = M[r][n];
    for (let k = r + 1; k < n; k++) v -= M[r][k] * x[k];
    x[r] = v / M[r][r];
  }
  return x;
}

/**
 * The spline a sketch entity's points define: their control polygon, or the
 * curve through them. Degree is capped by the point count; two points make
 * a straight line. Null for fewer than two points.
 */
export function splineCurve(points: readonly V2[], degree = 3, interpolate = false): BSpline | null {
  const n = points.length;
  if (n < 2) return null;
  const p = Math.min(Math.max(1, degree), n - 1);
  if (!interpolate || n === 2) return { degree: p, poles: points.map((q) => [q[0], q[1]] as V2), knots: clampedUniform(n, p) };
  const d = points.slice(1).map((q, i) => Math.sqrt(Math.hypot(q[0] - points[i][0], q[1] - points[i][1])));
  let total = d.reduce((a, b) => a + b, 0);
  if (!(total > 1e-300)) return null;
  for (let i = 0; i < d.length; i++) d[i] = Math.max(d[i], total * 1e-9);
  total = d.reduce((a, b) => a + b, 0);
  const ub = new Array<number>(n).fill(0);
  for (let k = 1; k < n; k++) ub[k] = ub[k - 1] + d[k - 1] / total;
  ub[n - 1] = 1;
  const knots = new Array<number>(p + 1).fill(0);
  for (let j = 1; j < n - p; j++) {
    let sum = 0;
    for (let i = j; i < j + p; i++) sum += ub[i];
    knots.push(sum / p);
  }
  for (let j = 0; j <= p; j++) knots.push(1);
  const shape: BSpline = { degree: p, poles: new Array(n).fill([0, 0]), knots };
  const A = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  ub.forEach((u, k) => {
    const i = span(shape, u);
    const b = basisDerivs(shape, i, u, 0);
    for (let j = 0; j <= p; j++) A[k][i - p + j] = b[0][j];
  });
  const x = solveDense(A, points.map((q) => q[0]));
  const y = solveDense(A, points.map((q) => q[1]));
  if (!x || !y) return null;
  return { ...shape, poles: x.map((v, i) => [v, y[i]] as V2) };
}
