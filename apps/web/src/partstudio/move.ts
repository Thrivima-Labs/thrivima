/**
 * Moving a Component body. The mesh only slides on screen; the committed
 * change is a Transform feature (dx, dy, dz), which is one op with an inverse.
 * Rotation in that feature is about the world origin, so a drag only translates.
 */
import { formatLength } from "../ui/format";
import { bodyOfRef } from "./measure";

type V = [number, number, number];

const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * Bodies that should travel with the one under the pointer. A multi-selection
 * moves together when the grabbed body is part of it; otherwise just that body.
 * Fixed parts stay behind; none left means the drag only explains why.
 */
export function dragBodies(
  bodies: readonly { id: string; faces?: { ref: string }[]; faceInfo?: { ref: string }[]; edges?: { ref: string }[] }[],
  selection: readonly string[],
  grabbed: string,
  fixed: ReadonlySet<string> = new Set(),
): string[] {
  const selected = new Set<string>();
  for (const ref of selection) {
    const id = bodyOfRef(bodies, ref);
    if (id) selected.add(id);
  }
  return (selected.has(grabbed) && selected.size > 1 ? [...selected] : [grabbed]).filter((id) => !fixed.has(id));
}

/** World-space translation of a column-major placement. No base means identity. */
export function translateMatrix(base: Float32Array | undefined, dx: number, dy: number, dz: number): Float32Array {
  const m = base && base.length >= 16 ? new Float32Array(base) : new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  m[12] += dx;
  m[13] += dy;
  m[14] += dz;
  return m;
}

/** Where a ray meets a plane, or null when the ray is parallel or points away. */
export function rayPlane(origin: V, dir: V, planePoint: V, planeNormal: V): V | null {
  const denom = dot(dir, planeNormal);
  if (Math.abs(denom) < 1e-9) return null;
  const t = dot([planePoint[0] - origin[0], planePoint[1] - origin[1], planePoint[2] - origin[2]], planeNormal) / denom;
  if (t < 0) return null;
  return [origin[0] + dir[0] * t, origin[1] + dir[1] * t, origin[2] + dir[2] * t];
}

/** Transform deltas as expressions the feature dialog and the kernel both accept. */
export function moveExprs(dx: number, dy: number, dz: number): { dx: string; dy: string; dz: string } {
  return { dx: formatLength(dx), dy: formatLength(dy), dz: formatLength(dz) };
}
