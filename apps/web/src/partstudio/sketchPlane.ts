/**
 * The plane a sketch sits on: origin planes, plane features, and planar
 * faces. Regeneration publishes frames in `result.planes`; FaceInfo is the
 * fallback so a selected face still starts a sketch when that map is empty.
 */
import type { Feature } from "../doc/types";
import type { FaceInfo, RegenBody } from "./regen";
import { PRINCIPAL_PLANES, frameFromNormal, type Frame } from "./sketch/sketchModel";

export function isPlanarFace(f: FaceInfo): boolean {
  if (f.type.toLowerCase() === "plane") return true;
  // Incomplete records still sketch if they look like a plane, not a cylinder.
  return !!f.origin && !!f.normal && f.radius == null && !f.axis;
}

export function faceInfoOf(bodies: readonly RegenBody[] | undefined, ref: string): FaceInfo | undefined {
  if (!ref.startsWith("face:")) return undefined;
  for (const b of bodies ?? []) {
    const f = b.faceInfo.find((x) => x.ref === ref);
    if (f) return f;
  }
  return undefined;
}

/** True when `ref` is a plane or a planar face a sketch can sit on. */
export function isSketchableRef(
  ref: string,
  planes: Record<string, Frame> | undefined,
  bodies?: readonly RegenBody[],
): boolean {
  if (ref.startsWith("plane:") || PRINCIPAL_PLANES[ref]) return true;
  if (ref.startsWith("frame:")) return !!frameRef(ref);
  if (planes?.[ref]) return true;
  const f = faceInfoOf(bodies, ref);
  return !!f && isPlanarFace(f) && !!f.origin && !!f.normal;
}

/** Sketch frame for a plane or face ref, or null when it is not planar. */
export function sketchFrameOf(
  ref: string,
  planes: Record<string, Frame> | undefined,
  bodies?: readonly RegenBody[],
): Frame | null {
  if (PRINCIPAL_PLANES[ref]) return PRINCIPAL_PLANES[ref];
  if (planes?.[ref]) return planes[ref];
  if (ref.startsWith("frame:")) return frameRef(ref);
  const f = faceInfoOf(bodies, ref);
  if (f?.origin && f.normal && isPlanarFace(f)) return frameFromNormal(f.origin, f.normal);
  return null;
}

/**
 * An explicit plane, `frame:ox,oy,oz;nx,ny,nz[;xx,xy,xz]` (gc-features
 * `Ref::Frame`, `Frame::parse`): the same normalising rules, so the client
 * draws the sketch where the kernel builds it. Null when malformed.
 */
export function frameRef(ref: string): Frame | null {
  const g = ref.slice("frame:".length).split(";").map((p) => p.split(",").map((v) => (v.trim() === "" ? NaN : Number(v))));
  if (g.length < 2 || g.length > 3 || g.some((v) => v.length !== 3 || v.some((x) => !Number.isFinite(x)))) return null;
  const [o, nRaw, xRaw] = g as [number, number, number][];
  const nl = Math.hypot(...nRaw);
  if (nl < 1e-12) return null;
  const n = nRaw.map((v) => v / nl) as [number, number, number];
  if (xRaw) {
    const d = xRaw[0] * n[0] + xRaw[1] * n[1] + xRaw[2] * n[2];
    const x = [xRaw[0] - d * n[0], xRaw[1] - d * n[1], xRaw[2] - d * n[2]];
    const xl = Math.hypot(...x);
    if (xl > 1e-9) {
      const xu = x.map((v) => v / xl) as [number, number, number];
      const y: [number, number, number] = [n[1] * xu[2] - n[2] * xu[1], n[2] * xu[0] - n[0] * xu[2], n[0] * xu[1] - n[1] * xu[0]];
      return { origin: o, x: xu, y, n };
    }
  }
  return frameFromNormal(o, n);
}

/**
 * Where a sketch's (0, 0) sits on a face or construction plane (arm report
 * F4). Sketches made since R5 store `origin: projected`: the world origin
 * projected onto the plane, so it stays put when the face's outline changes.
 * Older sketches have no `origin` and keep the face's
 * centre, so their geometry does not move. Mirrors gc-features' frame rule.
 */
export const PROJECTED_ORIGIN = { t: "choice", v: "projected" } as const;

export function usesProjectedOrigin(f: Pick<Feature, "params">): boolean {
  const o = f.params.origin;
  return o?.t === "choice" && o.v === "projected";
}

/** `frame` with its origin moved to the world origin's projection onto its plane; axes unchanged. */
export function projectedOriginFrame(frame: Frame): Frame {
  const [nx, ny, nz] = frame.n;
  const d = frame.origin[0] * nx + frame.origin[1] * ny + frame.origin[2] * nz;
  return { ...frame, origin: [nx * d, ny * d, nz * d] };
}

/**
 * The frame a sketch feature is drawn in: the kernel's own when it sent one
 * (the plane as it was at the sketch's place in history), else the plane's
 * frame with the sketch's origin rule.
 */
export function sketchFeatureFrame(
  f: Pick<Feature, "id" | "params">,
  planes: Record<string, Frame> | undefined,
  bodies?: readonly RegenBody[],
  sketchFrames?: Record<string, Frame>,
): Frame | null {
  const kernel = sketchFrames?.[f.id];
  if (kernel) return kernel;
  const plane = f.params.plane;
  const ref = plane?.t === "refs" ? plane.v[0] ?? "plane:top" : "plane:top";
  const frame = sketchFrameOf(ref, planes, bodies);
  // An explicit frame keeps its own origin, as the kernel does (only faces and plane features project theirs).
  return frame && usesProjectedOrigin(f) && !PRINCIPAL_PLANES[ref] && !ref.startsWith("frame:") ? projectedOriginFrame(frame) : frame;
}
