/**
 * Mass properties of a triangle mesh by the signed-tetrahedron method: the
 * path for geometry with no B-rep (OpenSCAD tabs, meshes from linked
 * documents, the URDF export's per-link meshes). Same quantity as the
 * kernel's `inertia`: ∫(|r|²E − r rᵀ) dV about the centre, mm⁵.
 */
import type { M16, V3 } from "./rigid";

/** Geometry of one closed mesh, before a density is applied (millimetres). */
export interface MeshMassProps {
  /** mm³; positive for an outward-facing mesh. */
  volume: number;
  /** Centre of mass, mm, in the frame the transform maps to. */
  com: V3;
  /** ∫(|r|²E − r rᵀ) dV about the centre of mass, mm⁵ (multiply by a density for an inertia). */
  inertia: number[];
  triangles: number;
  /** Boundary edges exist or the mesh faces inward: the result is a best guess. */
  openMesh: boolean;
}

// Tessellations repeat a vertex for every face that touches it; welding on
// a 0.1 µm grid finds the shared corners again, as threeMfModel does.
const weldKey = (x: number, y: number, z: number) => `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;

/**
 * Mass properties of a triangle mesh (part space, mm) placed by the
 * row-major rigid `transform`. Integrals are taken about the mesh's own
 * bounding-box centre, not the assembly origin, so a small part far from
 * the origin keeps its precision when the centre-of-mass shift subtracts
 * two large, nearly equal numbers.
 */
export function meshMassProps(positions: ArrayLike<number>, indices: ArrayLike<number> | null, transform?: M16): MeshMassProps {
  const nv = Math.floor(positions.length / 3);
  const P = new Float64Array(nv * 3);
  const m = transform;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < nv; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    const p = m
      ? [m[0] * x + m[1] * y + m[2] * z + m[3], m[4] * x + m[5] * y + m[6] * z + m[7], m[8] * x + m[9] * y + m[10] * z + m[11]]
      : [x, y, z];
    for (let k = 0; k < 3; k++) {
      P[i * 3 + k] = p[k];
      if (p[k] < lo[k]) lo[k] = p[k];
      if (p[k] > hi[k]) hi[k] = p[k];
    }
  }
  const o: V3 = nv ? [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2] : [0, 0, 0];
  const corners = indices ? indices.length : nv;
  const triangles = Math.floor(corners / 3);

  // Welded ids for the closedness check.
  const ids = new Map<string, number>();
  const weld = new Uint32Array(nv);
  for (let i = 0; i < nv; i++) {
    const k = weldKey(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
    let id = ids.get(k);
    if (id === undefined) { id = ids.size; ids.set(k, id); }
    weld[i] = id;
  }
  const nw = ids.size;
  // Directed edge counts: a closed, consistently oriented surface uses every
  // edge once in each direction.
  const edges = new Map<number, number>();
  const edge = (a: number, b: number) => edges.set(a * nw + b, (edges.get(a * nw + b) ?? 0) + 1);

  let V = 0;
  const s1 = [0, 0, 0];
  const s2 = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let t = 0; t < triangles; t++) {
    const ia = indices ? indices[t * 3] : t * 3, ib = indices ? indices[t * 3 + 1] : t * 3 + 1, ic = indices ? indices[t * 3 + 2] : t * 3 + 2;
    const wa = weld[ia], wb = weld[ib], wc = weld[ic];
    if (wa !== wb && wb !== wc && wa !== wc) { edge(wa, wb); edge(wb, wc); edge(wc, wa); }
    const a = [P[ia * 3] - o[0], P[ia * 3 + 1] - o[1], P[ia * 3 + 2] - o[2]];
    const b = [P[ib * 3] - o[0], P[ib * 3 + 1] - o[1], P[ib * 3 + 2] - o[2]];
    const c = [P[ic * 3] - o[0], P[ic * 3 + 1] - o[1], P[ic * 3 + 2] - o[2]];
    // 6 × the signed volume of the tetrahedron (o, a, b, c).
    const d = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    V += d / 6;
    const s = [a[0] + b[0] + c[0], a[1] + b[1] + c[1], a[2] + b[2] + c[2]];
    for (let i = 0; i < 3; i++) {
      s1[i] += (d / 24) * s[i];
      // ∫xᵢxⱼ over a tetrahedron with one corner at the origin = V/20 · (Σ pᵢpⱼ + Σpᵢ Σpⱼ).
      for (let j = i; j < 3; j++) s2[i * 3 + j] += (d / 120) * (a[i] * a[j] + b[i] * b[j] + c[i] * c[j] + s[i] * s[j]);
    }
  }
  let open = false;
  for (const [key, n] of edges) {
    const a = Math.floor(key / nw), b = key - a * nw;
    if ((edges.get(b * nw + a) ?? 0) !== n) { open = true; break; }
  }
  // An inside-out mesh integrates to the negated quantities; flip them back.
  const sign = V < 0 ? -1 : 1;
  if (V < 0) open = true;
  V *= sign;
  for (let i = 0; i < 3; i++) for (let j = i; j < 3; j++) { s2[i * 3 + j] *= sign; s2[j * 3 + i] = s2[i * 3 + j]; }
  for (let i = 0; i < 3; i++) s1[i] *= sign;
  if (!(V > 0)) return { volume: 0, com: o, inertia: [0, 0, 0, 0, 0, 0, 0, 0, 0], triangles, openMesh: true };
  const c: V3 = [s1[0] / V, s1[1] / V, s1[2] / V];
  // Second moments about the centre of mass, then I = tr(C)·E − C.
  const C = s2.map((v, k) => v - V * c[Math.floor(k / 3)] * c[k % 3]);
  const tr = C[0] + C[4] + C[8];
  const inertia = C.map((v, k) => (k % 4 === 0 ? tr : 0) - v);
  return { volume: V, com: [c[0] + o[0], c[1] + o[1], c[2] + o[2]], inertia, triangles, openMesh: open };
}
