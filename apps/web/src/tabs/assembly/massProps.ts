/**
 * Mass properties of triangle meshes for the URDF export: volume, centre of
 * mass and inertia tensor by the signed-tetrahedron method, the
 * parallel-axis combination of parts into one rigid link, and the checks a
 * simulator applies to an inertia tensor before it accepts it.
 *
 * Inertia tensors are 3×3 row-major arrays of 9 numbers.
 */
import { massOf } from "../bomData";
import type { M16 } from "./model";
import { combineRigid, rotateTensor, symEigen } from "../../massprops/rigid";
import type { MeshMassProps } from "../../massprops/mesh";

export type V3 = [number, number, number];
// The integrator lives with the shared mass-properties module; the export keeps its old import path.
export { meshMassProps, type MeshMassProps } from "../../massprops/mesh";

/** A rigid body in SI units: kg, metres, kg·m² about its centre of mass. */
export interface BodyMass {
  mass: number;
  com: V3;
  inertia: number[];
}

/**
 * The body a mesh makes at `density` g/cm³, in SI units: mm³ → kg as
 * `massOf` does, mm → m, and mm⁵·g/cm³ → kg·m² (×1e-6 for g/cm³ → kg/mm³,
 * ×1e-6 for mm² → m²).
 */
export function bodyMass(p: MeshMassProps, density: number): BodyMass {
  return {
    mass: massOf(p.volume, null, density) ?? 0,
    com: [p.com[0] / 1000, p.com[1] / 1000, p.com[2] / 1000],
    inertia: p.inertia.map((v) => v * density * 1e-12),
  };
}

/**
 * One rigid body from several (parallel-axis theorem), expressed in `frame`:
 * a row-major rigid transform from that frame to the bodies' frame, its
 * translation in millimetres like every assembly transform. The result's
 * centre of mass is in metres in `frame`, its inertia about that centre in
 * `frame`'s axes.
 */
export function combineMass(bodies: readonly BodyMass[], frame?: M16): BodyMass {
  const all = combineRigid(bodies.map((b) => ({ mass: b.mass, com: b.com, inertia: b.inertia })));
  const { mass: M, com, inertia: I } = all;
  if (!frame) return { mass: M, com, inertia: I };
  const R = [frame[0], frame[1], frame[2], frame[4], frame[5], frame[6], frame[8], frame[9], frame[10]];
  const t = [frame[3] / 1000, frame[7] / 1000, frame[11] / 1000];
  const r = [com[0] - t[0], com[1] - t[1], com[2] - t[2]];
  // Into the frame: Rᵀ(c − t) and Rᵀ I R.
  const Rt = [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]];
  const local: V3 = [0, 1, 2].map((i) => Rt[i * 3] * r[0] + Rt[i * 3 + 1] * r[1] + Rt[i * 3 + 2] * r[2]) as V3;
  return { mass: M, com: local, inertia: rotateTensor(I, Rt) };
}

/** Eigenvalues of a symmetric 3×3 matrix, ascending (cyclic Jacobi, shared with the mass properties panels). */
export function symEigenvalues(m: readonly number[]): V3 {
  return symEigen(m).values;
}

/**
 * Why a simulator would reject this inertia tensor, or null: it must be
 * symmetric, positive definite and its principal moments must satisfy the
 * triangle inequality (no moment exceeds the sum of the other two).
 */
export function inertiaProblem(I: readonly number[]): string | null {
  if (I.length !== 9 || !I.every(Number.isFinite)) return "inertia has non-finite entries";
  const scale = Math.max(Math.abs(I[0]), Math.abs(I[4]), Math.abs(I[8]), 1e-300);
  if (Math.abs(I[1] - I[3]) > 1e-9 * scale || Math.abs(I[2] - I[6]) > 1e-9 * scale || Math.abs(I[5] - I[7]) > 1e-9 * scale) return "inertia is not symmetric";
  const [e0, e1, e2] = symEigenvalues(I);
  if (!(e0 > 0)) return `inertia is not positive definite (smallest principal moment ${e0.toPrecision(3)})`;
  if (e0 + e1 < e2 * (1 - 1e-6)) return `principal moments ${e0.toPrecision(3)}, ${e1.toPrecision(3)}, ${e2.toPrecision(3)} break the triangle inequality`;
  return null;
}
