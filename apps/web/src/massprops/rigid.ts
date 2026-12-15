/**
 * Rigid-body mass properties: one module for the Component, the Assembly
 * and the MCP tools (and, through tabs/assembly/massProps.ts, the URDF
 * export), so every place that shows a mass, a centre of mass or an inertia
 * computes it the same way.
 *
 * Conventions:
 * - Units are whatever the caller feeds in; the app uses g, mm and g·mm².
 * - A tensor is a row-major 3×3 array of 9 numbers, about the body's centre
 *   of mass, in the axes its centre is expressed in. Diagonal entries are the
 *   moments (Ixx = ∫(y² + z²) dm), off-diagonal ones the negated products
 *   (Ixy = −∫xy dm): I = ∫(|r|²E − r rᵀ) dm. The kernel (gc_occt
 *   MassProperties::inertia) and the mesh integrator (mesh.ts) give the same
 *   quantity at unit density (mm⁵).
 * - Transforms are row-major 4×4 rigid motions (rotation then translation),
 *   as the assembly solver writes them: c' = R c + t, I' = R I Rᵀ.
 * - Principal moments are ascending (I1 ≤ I2 ≤ I3); their axes are
 *   orthonormal unit vectors, each with its largest component positive.
 */
export type V3 = [number, number, number];
/** Row-major 3×3. */
export type T9 = number[];
/** Row-major 4×4 rigid transform (only the top 3×4 is read). */
export type M16 = readonly number[];

export interface RigidMass {
  mass: number;
  com: V3;
  /** About `com`, axes of the frame `com` is in. */
  inertia: T9;
}

export const ZERO9: T9 = [0, 0, 0, 0, 0, 0, 0, 0, 0];

/** The tensor of a unit-density integral (mm⁵) at `density` g/cm³, in g·mm² (g/cm³ = 1e-3 g/mm³). */
export function inertiaAtDensity(unitInertia: readonly number[], density: number): T9 {
  return unitInertia.map((v) => v * density * 1e-3);
}

/** The body after the rigid motion `m`: the centre moves, the tensor turns (R I Rᵀ). */
export function transformRigid(b: RigidMass, m: M16): RigidMass {
  const R = [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]];
  const c = b.com;
  const com: V3 = [0, 1, 2].map((i) => R[i * 3] * c[0] + R[i * 3 + 1] * c[1] + R[i * 3 + 2] * c[2] + m[i * 4 + 3]) as V3;
  return { mass: b.mass, com, inertia: rotateTensor(b.inertia, R) };
}

/** R I Rᵀ for a row-major 3×3 rotation `R`. */
export function rotateTensor(I: readonly number[], R: readonly number[]): T9 {
  const out = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) {
      let v = 0;
      for (let k = 0; k < 3; k++) for (let l = 0; l < 3; l++) v += R[i * 3 + k] * I[k * 3 + l] * R[j * 3 + l];
      out[i * 3 + j] = v;
    }
  return out;
}

/** The tensor about a point `d` away from the centre of mass (parallel-axis theorem): I + m(|d|²E − d dᵀ). */
export function shiftTensor(I: readonly number[], mass: number, d: readonly number[]): T9 {
  const dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
  return I.map((v, k) => {
    const i = Math.floor(k / 3), j = k % 3;
    return v + mass * ((i === j ? dd : 0) - d[i] * d[j]);
  });
}

/**
 * One rigid body from several in the same frame. Bodies with no mass add
 * nothing; with no mass at all the centre is the origin and the tensor zero.
 */
export function combineRigid(bodies: readonly RigidMass[]): RigidMass {
  const M = bodies.reduce((s, b) => s + (b.mass > 0 ? b.mass : 0), 0);
  const com: V3 = [0, 0, 0];
  if (!(M > 0)) return { mass: 0, com, inertia: [...ZERO9] };
  for (const b of bodies) if (b.mass > 0) for (let k = 0; k < 3; k++) com[k] += (b.mass * b.com[k]) / M;
  let I: T9 = [...ZERO9];
  for (const b of bodies) {
    if (!(b.mass > 0)) continue;
    const s = shiftTensor(b.inertia, b.mass, [b.com[0] - com[0], b.com[1] - com[1], b.com[2] - com[2]]);
    I = I.map((v, k) => v + s[k]);
  }
  // Rounding leaves the off-diagonal pairs a few ulps apart; downstream checks want them equal.
  for (const [a, b] of [[1, 3], [2, 6], [5, 7]]) I[a] = I[b] = (I[a] + I[b]) / 2;
  return { mass: M, com, inertia: I };
}

export interface Eigen {
  /** Ascending. */
  values: V3;
  /** Orthonormal unit eigenvectors, `vectors[k]` for `values[k]`, largest component positive. */
  vectors: [V3, V3, V3];
}

/** Eigen-decomposition of a symmetric 3×3 matrix (cyclic Jacobi rotations). */
export function symEigen(m: readonly number[]): Eigen {
  const a = [[m[0], (m[1] + m[3]) / 2, (m[2] + m[6]) / 2], [(m[1] + m[3]) / 2, m[4], (m[5] + m[7]) / 2], [(m[2] + m[6]) / 2, (m[5] + m[7]) / 2, m[8]]];
  // Columns of v are the eigenvectors.
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = a[0][1] ** 2 + a[0][2] ** 2 + a[1][2] ** 2;
    if (off === 0 || off <= 1e-30 * (a[0][0] ** 2 + a[1][1] ** 2 + a[2][2] ** 2)) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (a[p][q] === 0) continue;
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) {
        const akp = a[k][p], akq = a[k][q];
        a[k][p] = c * akp - s * akq;
        a[k][q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p][k], aqk = a[q][k];
        a[p][k] = c * apk - s * aqk;
        a[q][k] = s * apk + c * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[k][p], vkq = v[k][q];
        v[k][p] = c * vkp - s * vkq;
        v[k][q] = s * vkp + c * vkq;
      }
    }
  }
  const order = [0, 1, 2].sort((x, y) => a[x][x] - a[y][y]);
  const values = order.map((k) => a[k][k]) as V3;
  const vecs = order.map((k) => [v[0][k], v[1][k], v[2][k]] as V3);
  // An eigenvector's sign is arbitrary: each points along the positive side of its largest component, so a
  // box's axes read (1, 0, 0) and not (−1, 0, 0). The three are orthonormal; they need not be right-handed.
  for (const e of vecs) {
    const big = e.reduce((best, x, i) => (Math.abs(x) > Math.abs(e[best]) + 1e-12 ? i : best), 0);
    if (e[big] < 0) for (let i = 0; i < 3; i++) e[i] = -e[i];
  }
  return { values, vectors: vecs as [V3, V3, V3] };
}

export const cross = (a: readonly number[], b: readonly number[]): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const norm = (a: readonly number[]) => Math.sqrt(dot(a, a));

/** Radii of gyration k = √(I/m) for each principal moment; zero without mass. */
export function gyrationRadii(moments: readonly number[], mass: number): V3 {
  return moments.map((I) => (mass > 0 && I > 0 ? Math.sqrt(I / mass) : 0)) as V3;
}

// ---------------------------------------------------------------- closed forms (tests, sanity checks)

/** Solid box a × b × c of `mass`, about its centre, edges along the axes. */
export function boxInertia(mass: number, a: number, b: number, c: number): T9 {
  return [(mass * (b * b + c * c)) / 12, 0, 0, 0, (mass * (a * a + c * c)) / 12, 0, 0, 0, (mass * (a * a + b * b)) / 12];
}

/** Solid cylinder of radius r and height h, axis Z, about its centre. */
export function cylinderInertia(mass: number, r: number, h: number): T9 {
  const side = (mass * (3 * r * r + h * h)) / 12;
  return [side, 0, 0, 0, side, 0, 0, 0, (mass * r * r) / 2];
}
