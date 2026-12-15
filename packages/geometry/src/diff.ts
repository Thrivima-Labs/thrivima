/**
 * Geometric diff of two versions of a part: material added (after − before)
 * and removed (before − after), computed with Manifold booleans.
 */
import type { Manifold } from "manifold-3d";
import type { Manifold3D } from "./kernels";
import { toPart } from "./csg";
import type { Part } from "./types";

export interface MeshIn {
  positions: Float32Array;
  indices: Uint32Array;
}

export interface MeshDiff {
  added: Part | null;
  removed: Part | null;
  addedVolume: number;
  removedVolume: number;
  /** Bodies that could not be made watertight (diff skipped for them). */
  skipped: number;
}

export function meshDiff(M: Manifold3D, before: MeshIn[], after: MeshIn[]): MeshDiff {
  const owned: Manifold[] = [];
  let skipped = 0;
  const solid = (ms: MeshIn[]): Manifold | null => {
    const parts: Manifold[] = [];
    for (const m of ms) {
      try {
        // Tessellations from the B-rep kernel duplicate vertices along face
        // seams (for flat shading); merge() welds them into a closed solid.
        const mesh = new M.Mesh({ numProp: 3, vertProperties: m.positions, triVerts: m.indices });
        mesh.merge();
        const s = new M.Manifold(mesh);
        owned.push(s);
        parts.push(s);
      } catch {
        skipped++;
      }
    }
    if (!parts.length) return null;
    const u = parts.length === 1 ? parts[0] : M.Manifold.union(parts);
    if (u !== parts[0]) owned.push(u);
    return u;
  };
  try {
    const a = solid(before);
    const b = solid(after);
    const sub = (x: Manifold | null, y: Manifold | null) => {
      if (!x) return null;
      const r = y ? x.subtract(y) : x;
      if (r !== x) owned.push(r);
      return r.isEmpty() ? null : r;
    };
    const added = sub(b, a);
    const removed = sub(a, b);
    return {
      added: added ? toPart(added, [0.2, 0.75, 0.4, 1], false) : null,
      removed: removed ? toPart(removed, [0.9, 0.3, 0.3, 1], false) : null,
      addedVolume: added?.volume() ?? 0,
      removedVolume: removed?.volume() ?? 0,
      skipped,
    };
  } finally {
    for (const m of owned) m.delete();
  }
}
