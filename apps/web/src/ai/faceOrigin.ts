/**
 * The assistant's face sketches store the projected-origin rule (R6, arm
 * report F4): (0, 0) is the world origin projected onto the face, which does
 * not move when the face's outline changes. The tools still take positions
 * from the face's centre, as their descriptions say; this is the offset
 * between the two, added to the geometry they draw.
 */
import type { RegenBody } from "../partstudio/regen";

export const PROJECTED = { t: "choice", v: "projected" } as const;

/** Where the face's centre is in the projected-origin frame of its plane, or null for a principal plane or an unknown face. */
export function faceCentreOffset(bodies: readonly RegenBody[] | undefined, ref: string): [number, number] | null {
  if (!ref.startsWith("face:")) return null;
  for (const b of bodies ?? []) {
    const f = b.faceInfo.find((x) => x.ref === ref);
    if (!f?.origin || !f.normal) continue;
    const fr = kernelAxes(f.normal);
    const dot = (a: readonly number[], v: readonly number[]) => a[0] * v[0] + a[1] * v[1] + a[2] * v[2];
    // The projected origin lies along the normal, so only the in-plane part of the centre counts.
    return [Math.round(dot(f.origin, fr.x) * 1e6) / 1e6, Math.round(dot(f.origin, fr.y) * 1e6) / 1e6];
  }
  return null;
}

/** The sketch axes gc-features gives a plane (`Frame::from_normal`): a face facing down keeps +X as its x. */
export function kernelAxes(normal: readonly number[]): { x: [number, number, number]; y: [number, number, number] } {
  const l = Math.hypot(normal[0], normal[1], normal[2]) || 1;
  const n = [normal[0] / l, normal[1] / l, normal[2] / l];
  const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const ref = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  let x = cross(ref, n);
  if (Math.abs(n[2]) >= 0.9) x = cross(n, cross(ref, n));
  const xl = Math.hypot(x[0], x[1], x[2]) || 1;
  x = x.map((v) => v / xl);
  return { x: x as [number, number, number], y: cross(n, x) as [number, number, number] };
}
