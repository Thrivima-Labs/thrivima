/**
 * Lighter meshes for robot exports: decimation by vertex clustering (visual
 * meshes at a level of detail) and convex hulls (collision meshes).
 *
 * Clustering snaps every vertex to a grid and keeps one vertex per occupied
 * cell, at the mean of the vertices in it; triangles that collapse are
 * dropped. It is linear in the mesh size, never moves a surface by more than
 * a cell, and keeps the overall shape and size, which is what a simulator's
 * visual mesh needs. The cell is searched so that the result lands near the
 * wanted triangle count.
 */
import { ConvexHull } from "three/addons/math/ConvexHull.js";
import * as THREE from "three";

export interface IndexedMesh { positions: Float32Array; indices: Uint32Array }

/** Shares the corners a tessellation repeats (one vertex per face that touches it). */
export function weld(positions: ArrayLike<number>, indices: ArrayLike<number> | null, eps = 1e-4): IndexedMesh {
  const nv = Math.floor(positions.length / 3);
  const map = new Map<string, number>();
  const remap = new Uint32Array(nv);
  const out: number[] = [];
  for (let i = 0; i < nv; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    const k = `${Math.round(x / eps)},${Math.round(y / eps)},${Math.round(z / eps)}`;
    let id = map.get(k);
    if (id === undefined) {
      id = out.length / 3;
      map.set(k, id);
      out.push(x, y, z);
    }
    remap[i] = id;
  }
  const n = indices ? indices.length : nv - (nv % 3);
  const idx = new Uint32Array(n);
  for (let t = 0; t < n; t++) idx[t] = remap[indices ? indices[t] : t];
  return { positions: new Float32Array(out), indices: idx };
}

function cluster(m: IndexedMesh, cell: number): IndexedMesh {
  const P = m.positions;
  const nv = P.length / 3;
  const cells = new Map<string, number>();
  const sum: number[] = [];
  const count: number[] = [];
  const of = new Uint32Array(nv);
  for (let i = 0; i < nv; i++) {
    const k = `${Math.floor(P[i * 3] / cell)},${Math.floor(P[i * 3 + 1] / cell)},${Math.floor(P[i * 3 + 2] / cell)}`;
    let c = cells.get(k);
    if (c === undefined) {
      c = count.length;
      cells.set(k, c);
      sum.push(0, 0, 0);
      count.push(0);
    }
    sum[c * 3] += P[i * 3];
    sum[c * 3 + 1] += P[i * 3 + 1];
    sum[c * 3 + 2] += P[i * 3 + 2];
    count[c]++;
    of[i] = c;
  }
  const pos = new Float32Array(count.length * 3);
  for (let c = 0; c < count.length; c++) for (let k = 0; k < 3; k++) pos[c * 3 + k] = sum[c * 3 + k] / count[c];
  const seen = new Set<string>();
  const idx: number[] = [];
  const I = m.indices;
  for (let t = 0; t + 2 < I.length; t += 3) {
    const a = of[I[t]], b = of[I[t + 1]], c = of[I[t + 2]];
    if (a === b || b === c || a === c) continue;
    // The same three cells in the same winding: one triangle is enough.
    const r = a < b ? (a < c ? [a, b, c] : [c, a, b]) : b < c ? [b, c, a] : [c, a, b];
    const key = `${r[0]},${r[1]},${r[2]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    idx.push(a, b, c);
  }
  return { positions: pos, indices: new Uint32Array(idx) };
}

/**
 * About `ratio` of the triangles of a mesh (0 < ratio ≤ 1), never fewer than
 * `floor`. A mesh already small enough is returned welded but otherwise as is.
 */
export function decimate(positions: ArrayLike<number>, indices: ArrayLike<number> | null, ratio: number, floor = 64): IndexedMesh {
  const m = weld(positions, indices);
  const tris = m.indices.length / 3;
  const want = Math.max(floor, Math.round(tris * ratio));
  if (ratio >= 1 || tris <= want) return m;
  let lo = 0, hi = 0;
  const P = m.positions;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) {
    min[k] = Math.min(min[k], P[i + k]);
    max[k] = Math.max(max[k], P[i + k]);
  }
  const diag = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  if (!(diag > 0)) return m;
  // Triangles fall roughly with the square of the cell size: start from that guess, then bisect on the result.
  hi = diag / 2;
  lo = diag * 1e-5;
  let best = m;
  for (let k = 0; k < 14; k++) {
    const cell = Math.sqrt(lo * hi);
    const r = cluster(m, cell);
    const n = r.indices.length / 3;
    if (n >= want) {
      best = r;
      lo = cell;
      if (n <= want * 1.15) break;
    } else {
      hi = cell;
    }
  }
  return best;
}

/** The convex hull of a point set (mm or m alike), as a closed outward triangle mesh; null for fewer than 4 points in general position. */
export function convexHull(positions: ArrayLike<number>): IndexedMesh | null {
  const n = Math.floor(positions.length / 3);
  if (n < 4) return null;
  const pts: THREE.Vector3[] = [];
  // Hulls of big meshes: weld relative to the bounding-box diagonal so small metre-scale parts never collapse.
  let w: ArrayLike<number> = positions;
  if (n > 4000) {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i + 2 < positions.length; i += 3) {
      const x = positions[i], y = positions[i + 1], z = positions[i + 2];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
    const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
    const eps = diag > 0 && Number.isFinite(diag) ? Math.max(1e-9, diag * 1e-4) : 1e-6;
    w = weld(positions, null, eps).positions;
  }
  for (let i = 0; i + 2 < w.length; i += 3) pts.push(new THREE.Vector3(w[i], w[i + 1], w[i + 2]));
  let hull: ConvexHull;
  try {
    hull = new ConvexHull().setFromPoints(pts);
  } catch {
    return null;
  }
  const pos: number[] = [];
  const idx: number[] = [];
  const ids = new Map<THREE.Vector3, number>();
  const vid = (p: THREE.Vector3) => {
    let k = ids.get(p);
    if (k === undefined) {
      k = pos.length / 3;
      ids.set(p, k);
      pos.push(p.x, p.y, p.z);
    }
    return k;
  };
  for (const face of hull.faces) {
    let e = face.edge;
    const ring: number[] = [];
    do {
      ring.push(vid(e.head().point));
      e = e.next;
    } while (e !== face.edge);
    for (let k = 1; k + 1 < ring.length; k++) idx.push(ring[0], ring[k], ring[k + 1]);
  }
  return idx.length >= 12 ? { positions: new Float32Array(pos), indices: new Uint32Array(idx) } : null;
}

/** Triangles kept per level of detail of a visual mesh. */
export const LOD_RATIO = { full: 1, high: 0.5, medium: 0.2, low: 0.05 } as const;
export type MeshLod = keyof typeof LOD_RATIO;
