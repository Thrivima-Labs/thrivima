/**
 * Where a sketch's (0, 0) is (arm report F4). Sketches the tools make store
 * `origin: projected`, as the Component's own sketches have since R5: on a
 * face or a Plane feature, (0, 0) is the world origin projected onto the
 * plane, so it stays put when a later feature (a hole, a fillet) changes the
 * face's outline and moves its centroid. Older sketches have no `origin`
 * and keep the face's centroid, so their geometry does not move. This
 * mirrors gc-features' `sketch_frame` and the web's `sketchFeatureFrame`.
 */
import type { Feature, Frame, ParamValue } from "./types";

/** The parameter value a new sketch stores. */
export const PROJECTED_ORIGIN: ParamValue = { t: "choice", v: "projected" };

export function usesProjectedOrigin(f: Pick<Feature, "params">): boolean {
  const o = f.params.origin;
  return o?.t === "choice" && o.v === "projected";
}

/** `frame` with its origin moved to the world origin's projection onto its plane; the axes stay. */
export function projectedOriginFrame(frame: Frame): Frame {
  const [nx, ny, nz] = frame.n;
  const d = frame.origin[0] * nx + frame.origin[1] * ny + frame.origin[2] * nz;
  return { ...frame, origin: [nx * d, ny * d, nz * d] };
}

/**
 * The frame a sketch on `plane` is drawn in, given the plane's own frame
 * (a face's has its centroid as origin). Principal planes already sit on
 * the world origin.
 */
export function sketchFrameOn(plane: string, planeFrame: Frame | undefined, projected: boolean): Frame | undefined {
  if (!planeFrame || !projected || !(plane.startsWith("face:") || plane.startsWith("feature:"))) return planeFrame;
  return projectedOriginFrame(planeFrame);
}

/** A world point (mm) in the sketch coordinates of `frame` (mm). */
export function toSketchXY(frame: Frame, p: readonly [number, number, number]): [number, number] {
  const d = [p[0] - frame.origin[0], p[1] - frame.origin[1], p[2] - frame.origin[2]];
  return [d[0] * frame.x[0] + d[1] * frame.x[1] + d[2] * frame.x[2], d[0] * frame.y[0] + d[1] * frame.y[1] + d[2] * frame.y[2]];
}
