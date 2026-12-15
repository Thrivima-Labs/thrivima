/**
 * The cage's displacement field, the same arithmetic as gc-features
 * regen/deform.rs `field` (kept in step by field.test.ts, which checks a
 * number the kernel tests also produce). The viewport uses it to draw the
 * draft surface under the cursor while a handle is dragged, so a drag never
 * waits for the kernel; the exact rebuild runs once, on release.
 */

export type V3 = [number, number, number];

/** Monotone map of [0, 1] whose first `order` derivatives vanish at both ends. */
export function smoothMap(order: number, s: number): number {
  const x = Math.min(1, Math.max(0, s));
  if (order <= 0) return x;
  if (order === 1) return x * x * (3 - 2 * x);
  return x * x * x * (x * (x * 6 - 15) + 10);
}

/** Falloff weight at r = distance / radius. */
export function falloff(cubic: boolean, r: number): number {
  if (r >= 1) return 0;
  return cubic ? 1 - r * r * (3 - 2 * r) : 0.5 * (1 + Math.cos(Math.PI * r));
}

/** Second derivatives of a natural (or period-1 periodic) cubic spline through (x, y). */
function spline(x: readonly number[], y: readonly number[], periodic: boolean): number[] {
  const n = x.length;
  const m = new Array<number>(n).fill(0);
  if (n < 3) return m;
  if (!periodic) {
    const a = new Array<number>(n).fill(0);
    const b = new Array<number>(n).fill(0);
    const c = new Array<number>(n).fill(0);
    const d = new Array<number>(n).fill(0);
    for (let i = 1; i < n - 1; i++) {
      const h0 = x[i] - x[i - 1];
      const h1 = x[i + 1] - x[i];
      a[i] = h0;
      b[i] = 2 * (h0 + h1);
      c[i] = h1;
      d[i] = 6 * ((y[i + 1] - y[i]) / h1 - (y[i] - y[i - 1]) / h0);
    }
    for (let i = 2; i < n - 1; i++) {
      const w = a[i] / b[i - 1];
      b[i] -= w * c[i - 1];
      d[i] -= w * d[i - 1];
    }
    for (let i = n - 2; i >= 1; i--) m[i] = (d[i] - c[i] * m[i + 1]) / b[i];
    return m;
  }
  const h = (i: number) => {
    const j = (i + 1) % n;
    return (j === 0 ? x[0] + 1 : x[j]) - x[i];
  };
  const mat: number[][] = Array.from({ length: n }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i < n; i++) {
    const ip = (i + n - 1) % n;
    const inx = (i + 1) % n;
    const h0 = h(ip);
    const h1 = h(i);
    mat[i][ip] += h0;
    mat[i][i] += 2 * (h0 + h1);
    mat[i][inx] += h1;
    mat[i][n] = 6 * ((y[inx] - y[i]) / h1 - (y[i] - y[ip]) / h0);
  }
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(mat[r][col]) > Math.abs(mat[piv][col])) piv = r;
    [mat[col], mat[piv]] = [mat[piv], mat[col]];
    const p = mat[col][col];
    if (Math.abs(p) < 1e-300) continue;
    for (let r = 0; r < n; r++) {
      const f = mat[r][col] / p;
      if (r !== col && f !== 0) for (let k = col; k <= n; k++) mat[r][k] -= f * mat[col][k];
    }
  }
  for (let i = 0; i < n; i++) m[i] = Math.abs(mat[i][i]) > 1e-300 ? mat[i][n] / mat[i][i] : 0;
  return m;
}

function splineAt(x: readonly number[], y: readonly number[], m: readonly number[], periodic: boolean, q0: number): number {
  const n = x.length;
  if (n === 1) return y[0];
  let x0: number, x1: number, y0: number, y1: number, m0: number, m1: number, q: number;
  if (periodic) {
    q = q0 - Math.floor(q0);
    let i = n - 1;
    for (let k = n - 1; k >= 0; k--) {
      if (x[k] <= q) {
        i = k;
        break;
      }
    }
    const j = (i + 1) % n;
    x0 = q < x[0] ? x[n - 1] - 1 : x[i];
    x1 = j === 0 ? x[0] + 1 : x[j];
    [y0, y1, m0, m1] = [y[i], y[j], m[i], m[j]];
  } else {
    q = q0;
    let i = 0;
    for (let k = n - 1; k >= 0; k--) {
      if (x[k] <= q) {
        i = k;
        break;
      }
    }
    i = Math.min(i, n - 2);
    [x0, x1, y0, y1, m0, m1] = [x[i], x[i + 1], y[i], y[i + 1], m[i], m[i + 1]];
  }
  const hh = x1 - x0;
  const a = (x1 - q) / hh;
  const b = (q - x0) / hh;
  return a * y0 + b * y1 + (((a * a * a - a) * m0 + (b * b * b - b) * m1) * hh * hh) / 6;
}

/** One direction of a cage. */
export interface Axis {
  n: number;
  closed: boolean;
  order: number;
}

export const nodeAt = (a: Axis, i: number) => (a.closed ? i / a.n : i / (a.n - 1));
const coord = (a: Axis, s: number) => (a.closed ? s : smoothMap(a.order, s));
const knots = (a: Axis) => Array.from({ length: a.n }, (_, i) => coord(a, nodeAt(a, i)));

/** Node displacements (index j * u.n + i) interpolated at (s, t). */
export function evalField(u: Axis, v: Axis, nodes: readonly V3[], s: number, t: number): V3 {
  return evalGrid(u, v, nodes, [s], [t])[0];
}

/**
 * The field on a grid of (s, t), index b * ss.length + a: the u-direction
 * splines are built once per node row, so a 25 × 25 draft costs a few
 * hundred tiny solves (well inside a frame).
 */
export function evalGrid(u: Axis, v: Axis, nodes: readonly V3[], ss: readonly number[], ts: readonly number[]): V3[] {
  const ku = knots(u);
  const kv = knots(v);
  const out: V3[] = Array.from({ length: ss.length * ts.length }, () => [0, 0, 0] as V3);
  for (let c = 0; c < 3; c++) {
    // rowAt[a][j]: the field along node row j at sample s_a.
    const rowAt: number[][] = ss.map(() => new Array<number>(v.n).fill(0));
    for (let j = 0; j < v.n; j++) {
      const row = Array.from({ length: u.n }, (_, i) => nodes[j * u.n + i][c]);
      if (row.every((x) => x === 0)) continue;
      const m = spline(ku, row, u.closed);
      ss.forEach((s, a) => (rowAt[a][j] = splineAt(ku, row, m, u.closed, coord(u, s))));
    }
    ss.forEach((_, a) => {
      const col = rowAt[a];
      if (col.every((x) => x === 0)) return;
      const m = spline(kv, col, v.closed);
      ts.forEach((t, b) => (out[b * ss.length + a][c] = splineAt(kv, col, m, v.closed, coord(v, t))));
    });
  }
  return out;
}

/** A cage as the rebuild reports it (status data `cages[]`). */
export interface CageData {
  face: string;
  grid: [number, number];
  closed: [boolean, boolean];
  orders?: [number, number];
  surface?: string;
  nodes: V3[];
  normals: V3[];
  locked: boolean[];
  offsets: V3[];
  samples: { n: [number, number]; points: number[]; normals: number[] };
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);

/**
 * Node offsets from per-node moves, spread over `falloffMm` the way the
 * kernel spreads them (locked nodes never move).
 */
export function spreadMoves(cage: Pick<CageData, "nodes" | "locked">, moves: ReadonlyMap<number, V3>, falloffMm: number, cubic: boolean): V3[] {
  const out: V3[] = cage.nodes.map(() => [0, 0, 0]);
  for (const [q, d] of moves) {
    if (cage.locked[q]) continue;
    if (!(falloffMm > 0)) {
      out[q] = [out[q][0] + d[0], out[q][1] + d[1], out[q][2] + d[2]];
      continue;
    }
    cage.nodes.forEach((p, n) => {
      if (cage.locked[n]) return;
      const w = falloff(cubic, len(sub(p, cage.nodes[q])) / falloffMm);
      if (w > 0) out[n] = [out[n][0] + d[0] * w, out[n][1] + d[1] * w, out[n][2] + d[2] * w];
    });
  }
  return out;
}

/** The draft surface: the face's samples moved by the field (flat xyz, row-major like `samples`). */
export function draftSurface(cage: CageData, offsets: readonly V3[], orders: [number, number] = cage.orders ?? [1, 1]): Float32Array {
  const [ns, nt] = cage.samples.n;
  const u: Axis = { n: cage.grid[0], closed: cage.closed[0], order: orders[0] };
  const v: Axis = { n: cage.grid[1], closed: cage.closed[1], order: orders[1] };
  const ss = Array.from({ length: ns }, (_, a) => a / (ns - 1));
  const ts = Array.from({ length: nt }, (_, b) => b / (nt - 1));
  const d = evalGrid(u, v, offsets, ss, ts);
  const out = new Float32Array(ns * nt * 3);
  const p = cage.samples.points;
  for (let q = 0; q < ns * nt; q++) {
    out[q * 3] = p[q * 3] + d[q][0];
    out[q * 3 + 1] = p[q * 3 + 1] + d[q][1];
    out[q * 3 + 2] = p[q * 3 + 2] + d[q][2];
  }
  return out;
}

/** Triangle indices of an ns × nt sample grid. */
export function gridIndices(ns: number, nt: number): Uint32Array {
  const out = new Uint32Array((ns - 1) * (nt - 1) * 6);
  let k = 0;
  for (let b = 0; b + 1 < nt; b++) {
    for (let a = 0; a + 1 < ns; a++) {
      const q = b * ns + a;
      out.set([q, q + 1, q + ns, q + 1, q + ns + 1, q + ns], k);
      k += 6;
    }
  }
  return out;
}
