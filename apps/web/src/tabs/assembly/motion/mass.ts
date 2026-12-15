/**
 * Mass properties for a motion study: each instance's part mesh at its
 * material's density, in the part's own frame (the study moves it by the
 * solved transforms). The same integrals the URDF export uses (massProps.ts).
 */
import { bodyMass, meshMassProps } from "../massProps";
import type { BodyMass } from "./study";

/** A part's mass properties at `density` g/cm³ from its mesh in part coordinates (mm); null without a density or volume. */
export function partBodyMass(positions: ArrayLike<number>, indices: ArrayLike<number> | null, density: number | null | undefined): BodyMass | null {
  if (density == null || !(density > 0) || positions.length < 9) return null;
  const p = meshMassProps(positions, indices);
  if (!(p.volume > 0)) return null;
  const b = bodyMass(p, density);
  return { mass: b.mass, com: b.com, inertia: b.inertia };
}
