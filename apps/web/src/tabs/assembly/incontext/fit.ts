/**
 * Fit check for trying an iteration on (design: "Design in context", M1):
 * does a part, placed where the solver puts it, run into its neighbours?
 *
 * An approximation that is cheap enough to run on every hover: a bounding-box
 * broad phase, then surface samples of each part, pulled a little inside it,
 * tested for being inside the other part (ray parity along +X, triangles
 * binned in a Y-Z grid). Pulling the samples in means parts that only touch
 * (a mated face) never count as a clash; parts that overlap by more than
 * `inset` do. The exact check (gc-assembly interference, parry) is compiled
 * out of the browser build for size and moves to the server in M5.
 */

export type M16 = readonly number[];

export interface PlacedMesh {
  id: string;
  positions: Float32Array;
  indices: Uint32Array;
  /** Row-major rigid transform, part → assembly. */
  transform: M16;
}

export interface Clash {
  a: string;
  b: string;
  /** Samples of either part found inside the other (a rough size of the overlap). */
  samples: number;
  /** A world point inside the overlap, for a marker. */
  at: [number, number, number];
}

const apply = (m: M16, x: number, y: number, z: number): [number, number, number] => [
  m[0] * x + m[1] * y + m[2] * z + m[3],
  m[4] * x + m[5] * y + m[6] * z + m[7],
  m[8] * x + m[9] * y + m[10] * z + m[11],
];

interface World {
  id: string;
  pos: Float64Array;
  idx: Uint32Array;
  min: [number, number, number];
  max: [number, number, number];
  /** +1 when triangles wind outward (positive signed volume), -1 when inward. */
  sign: number;
  grid?: Grid;
}

function toWorld(m: PlacedMesh): World {
  const n = m.positions.length / 3;
  const pos = new Float64Array(n * 3);
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) {
    const p = apply(m.transform, m.positions[i * 3], m.positions[i * 3 + 1], m.positions[i * 3 + 2]);
    for (let k = 0; k < 3; k++) {
      pos[i * 3 + k] = p[k];
      if (p[k] < min[k]) min[k] = p[k];
      if (p[k] > max[k]) max[k] = p[k];
    }
  }
  let vol = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const a = m.indices[t] * 3, b = m.indices[t + 1] * 3, c = m.indices[t + 2] * 3;
    vol += pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1]) - pos[a + 1] * (pos[b] * pos[c + 2] - pos[b + 2] * pos[c]) + pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c]);
  }
  return { id: m.id, pos, idx: m.indices, min, max, sign: vol < 0 ? -1 : 1 };
}

const overlaps = (a: World, b: World, pad: number) => [0, 1, 2].every((k) => a.min[k] - pad <= b.max[k] && b.min[k] - pad <= a.max[k]);

/** Triangles binned by their Y-Z footprint, for rays along +X. */
interface Grid {
  n: number;
  y0: number;
  z0: number;
  dy: number;
  dz: number;
  cells: number[][];
}

function buildGrid(w: World): Grid {
  const tris = w.idx.length / 3;
  const n = Math.max(4, Math.min(64, Math.round(Math.sqrt(tris / 4))));
  const dy = Math.max((w.max[1] - w.min[1]) / n, 1e-9), dz = Math.max((w.max[2] - w.min[2]) / n, 1e-9);
  const cells: number[][] = Array.from({ length: n * n }, () => []);
  const cl = (v: number) => Math.max(0, Math.min(n - 1, v));
  for (let t = 0; t < tris; t++) {
    let ylo = Infinity, yhi = -Infinity, zlo = Infinity, zhi = -Infinity;
    for (let k = 0; k < 3; k++) {
      const v = w.idx[t * 3 + k] * 3;
      ylo = Math.min(ylo, w.pos[v + 1]); yhi = Math.max(yhi, w.pos[v + 1]);
      zlo = Math.min(zlo, w.pos[v + 2]); zhi = Math.max(zhi, w.pos[v + 2]);
    }
    const i0 = cl(Math.floor((ylo - w.min[1]) / dy)), i1 = cl(Math.floor((yhi - w.min[1]) / dy));
    const j0 = cl(Math.floor((zlo - w.min[2]) / dz)), j1 = cl(Math.floor((zhi - w.min[2]) / dz));
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) cells[i * n + j].push(t);
  }
  return { n, y0: w.min[1], z0: w.min[2], dy, dz, cells };
}

/** Odd number of crossings of the ray from p along +X: p is inside the closed mesh. */
function inside(w: World, p: [number, number, number]): boolean {
  if (p[0] < w.min[0] || p[0] > w.max[0] || p[1] < w.min[1] || p[1] > w.max[1] || p[2] < w.min[2] || p[2] > w.max[2]) return false;
  const g = (w.grid ??= buildGrid(w));
  const i = Math.max(0, Math.min(g.n - 1, Math.floor((p[1] - g.y0) / g.dy)));
  const j = Math.max(0, Math.min(g.n - 1, Math.floor((p[2] - g.z0) / g.dz)));
  // A slightly skewed ray keeps it off shared edges and vertices of axis-aligned meshes.
  const py = p[1] + 1.37e-7, pz = p[2] + 2.91e-7;
  let crossings = 0;
  for (const t of g.cells[i * g.n + j]) {
    const a = w.idx[t * 3] * 3, b = w.idx[t * 3 + 1] * 3, c = w.idx[t * 3 + 2] * 3;
    const ay = w.pos[a + 1] - py, az = w.pos[a + 2] - pz;
    const by = w.pos[b + 1] - py, bz = w.pos[b + 2] - pz;
    const cy = w.pos[c + 1] - py, cz = w.pos[c + 2] - pz;
    // Barycentric test of (0,0) in the triangle's Y-Z projection.
    const d = (by - ay) * (cz - az) - (cy - ay) * (bz - az);
    if (Math.abs(d) < 1e-18) continue;
    const u = (-(ay) * (cz - az) + (az) * (cy - ay)) / d;
    const v = ((by - ay) * -az - (bz - az) * -ay) / d;
    if (u < 0 || v < 0 || u + v > 1) continue;
    const x = w.pos[a] + u * (w.pos[b] - w.pos[a]) + v * (w.pos[c] - w.pos[a]);
    if (x > p[0]) crossings++;
  }
  return crossings % 2 === 1;
}

/** Surface samples of `w` (triangle centroids, then vertices), each moved `inset` inside along the face normal. */
function* samples(w: World, inset: number, max: number): Generator<[number, number, number]> {
  const tris = w.idx.length / 3;
  const step = Math.max(1, Math.floor(tris / max));
  for (let t = 0; t < tris; t += step) {
    const a = w.idx[t * 3] * 3, b = w.idx[t * 3 + 1] * 3, c = w.idx[t * 3 + 2] * 3;
    const e1 = [w.pos[b] - w.pos[a], w.pos[b + 1] - w.pos[a + 1], w.pos[b + 2] - w.pos[a + 2]];
    const e2 = [w.pos[c] - w.pos[a], w.pos[c + 1] - w.pos[a + 1], w.pos[c + 2] - w.pos[a + 2]];
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const len = Math.hypot(n[0], n[1], n[2]);
    if (len < 1e-12) continue;
    // Step against the outward normal to go inside the part.
    const k = (-inset * w.sign) / len;
    yield [
      (w.pos[a] + w.pos[b] + w.pos[c]) / 3 + n[0] * k,
      (w.pos[a + 1] + w.pos[b + 1] + w.pos[c + 1]) / 3 + n[1] * k,
      (w.pos[a + 2] + w.pos[b + 2] + w.pos[c + 2]) / 3 + n[2] * k,
    ];
  }
}

export interface FitOptions {
  /** How far inside a part a sample sits, mm: overlaps thinner than this are ignored. Default 0.05. */
  inset?: number;
  /** Samples per part. Default 1500. */
  maxSamples?: number;
}

/**
 * Clashes between each of `focus` and every other mesh. With no `focus`,
 * every pair is checked. Pairs are reported once, `a` < `b` by input order.
 */
export function findClashes(meshes: readonly PlacedMesh[], focus?: ReadonlySet<string>, opts: FitOptions = {}): Clash[] {
  const inset = opts.inset ?? 0.05;
  const maxSamples = opts.maxSamples ?? 1500;
  const world = meshes.map(toWorld);
  const out: Clash[] = [];
  for (let i = 0; i < world.length; i++) {
    for (let j = i + 1; j < world.length; j++) {
      const a = world[i], b = world[j];
      if (focus && !focus.has(a.id) && !focus.has(b.id)) continue;
      if (!overlaps(a, b, 0)) continue;
      let count = 0;
      let at: [number, number, number] | null = null;
      for (const [x, y] of [[a, b], [b, a]] as const) {
        for (const p of samples(x, inset, maxSamples)) {
          if (inside(y, p)) {
            count++;
            at ??= p;
          }
        }
      }
      if (count > 0 && at) out.push({ a: a.id, b: b.id, samples: count, at });
    }
  }
  return out;
}

/** Distance from `p` to the closest point of a triangle mesh (all in the mesh's own coordinates). */
export function distanceToMesh(positions: Float32Array, indices: Uint32Array, p: readonly [number, number, number] | readonly number[]): number {
  let best = Infinity;
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    const d = pointTriangle(p, [positions[a], positions[a + 1], positions[a + 2]], [positions[b], positions[b + 1], positions[b + 2]], [positions[c], positions[c + 1], positions[c + 2]]);
    if (d < best) best = d;
  }
  return best;
}

type V = readonly number[];
const sub = (a: V, b: V) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const addScaled = (a: V, b: V, s: number) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];

/** Ericson, Real-Time Collision Detection 5.1.5: closest point on triangle abc to p, returned as a distance. */
function pointTriangle(p: V, a: V, b: V, c: V): number {
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  const dist = (q: V) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  if (d1 <= 0 && d2 <= 0) return dist(a);
  const bp = sub(p, b);
  const d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return dist(b);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return dist(addScaled(a, ab, d1 / (d1 - d3)));
  const cp = sub(p, c);
  const d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return dist(c);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return dist(addScaled(a, ac, d2 / (d2 - d6)));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return dist(addScaled(b, sub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6))));
  const denom = 1 / (va + vb + vc);
  const v = vb * denom, w = vc * denom;
  return dist(addScaled(addScaled(a, ab, v), ac, w));
}
