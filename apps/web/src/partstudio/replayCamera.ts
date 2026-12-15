/**
 * Smart camera choreography for Feature Tree Replay.
 *
 * Computes the ideal 3D viewing angles `(theta, phi)` and framing target for
 * each feature step so a learner automatically sees *exactly* what changed:
 * - Sketches & datum planes angle ~22 deg off normal so both the 2D layout and
 *   its 3D placement on the part stay readable.
 * - Solid/cut/hole/finishing features read the area-weighted outward normal of
 *   the feature's faces (or its offset from the model center when symmetric)
 *   and tilt to a clean 3/4 oblique view so depth & edges pop clearly.
 * - The final step pulls back gently to frame the completed part.
 */
import type { Feature } from "../doc/types";
import type { Vec3 } from "../viewport/types";
import type { RegenBody, RegenResult } from "./regen";
import { facesOfFeature } from "./references";

export interface ReplayCameraPlan {
  kind: "iso" | "focus" | "fit";
  refs?: string[];
  sphere?: { center: Vec3; radius: number };
  theta?: number;
  phi?: number;
  padding?: number;
  minModelShare?: number;
  durationMs?: number;
}

const vlen = (v: readonly number[]) => Math.hypot(v[0], v[1], v[2]);
const norm = (v: readonly number[]): Vec3 => {
  const l = vlen(v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

/** Compute bounding center and radius of all bodies in `res`. */
function modelSphere(res: RegenResult | null | undefined): { center: Vec3; radius: number } | null {
  if (!res?.bodies.length) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const b of res.bodies) {
    const p = b.positions;
    for (let i = 0; i + 2 < p.length; i += 3) {
      if (p[i] < minX) minX = p[i];
      if (p[i + 1] < minY) minY = p[i + 1];
      if (p[i + 2] < minZ) minZ = p[i + 2];
      if (p[i] > maxX) maxX = p[i];
      if (p[i + 1] > maxY) maxY = p[i + 1];
      if (p[i + 2] > maxZ) maxZ = p[i + 2];
    }
  }
  if (!Number.isFinite(minX)) return null;
  const center: Vec3 = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
  const radius = Math.max(5, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2);
  return { center, radius };
}

/** Convert an outward camera look-from vector into Z-up spherical angles (theta, phi) with a 3/4 oblique tilt. */
export function obliqueAnglesFromDirection(dir: Vec3, azimuthOffsetRad = 0.42, elevationBiasRad = 0.28): { theta: number; phi: number } {
  const d = norm(dir);
  const horiz = Math.hypot(d[0], d[1]);
  let theta = horiz > 0.15 ? Math.atan2(d[1], d[0]) + azimuthOffsetRad : Math.PI / 4;
  let phi = Math.acos(Math.max(-1, Math.min(1, d[2])));
  // If pointing nearly straight up (+Z) or straight down (-Z), tilt into an inviting 3/4 view.
  if (phi < 0.42) {
    phi = 0.72; // ~41 deg down from +Z
    theta = Math.PI / 4 + azimuthOffsetRad * 0.5;
  } else if (phi > Math.PI - 0.42) {
    phi = Math.PI - 0.72;
    theta = Math.PI / 4;
  } else {
    // Lift slightly above horizontal so top edges and pockets read clearly.
    phi = Math.max(0.45, Math.min(2.25, phi - elevationBiasRad));
  }
  return { theta, phi };
}

function featureFaceSummary(bodies: readonly RegenBody[], featureId: string): {
  refs: string[];
  normal: Vec3 | null;
  center: Vec3 | null;
} {
  const refs = facesOfFeature(bodies, featureId);
  if (!refs.length) return { refs: [], normal: null, center: null };
  const refSet = new Set(refs);
  let nx = 0, ny = 0, nz = 0;
  let cx = 0, cy = 0, cz = 0;
  let wSum = 0;
  for (const b of bodies) {
    for (const fi of b.faceInfo ?? []) {
      if (!refSet.has(fi.ref)) continue;
      const w = Math.max(1, fi.area ?? 1);
      if (fi.normal) {
        nx += fi.normal[0] * w;
        ny += fi.normal[1] * w;
        nz += fi.normal[2] * w;
      } else if (fi.axis?.dir) {
        nx += fi.axis.dir[0] * w;
        ny += fi.axis.dir[1] * w;
        nz += fi.axis.dir[2] * w;
      }
      if (fi.origin) {
        cx += fi.origin[0] * w;
        cy += fi.origin[1] * w;
        cz += fi.origin[2] * w;
        wSum += w;
      }
    }
  }
  const nLen = Math.hypot(nx, ny, nz);
  return {
    refs,
    normal: nLen > 0.25 * Math.max(1, wSum * 0.1) && nLen > 1e-4 ? norm([nx, ny, nz]) : null,
    center: wSum > 0 ? [cx / wSum, cy / wSum, cz / wSum] : null,
  };
}

/** Plan the ideal smooth camera transition for the current replay step. */
export function planReplayCamera(o: {
  feature?: Feature;
  index: number;
  total: number;
  nextResult?: RegenResult | null;
}): ReplayCameraPlan {
  const { feature: f, index, total, nextResult } = o;
  if (index < 0 || !f) return { kind: "iso", durationMs: 650 };

  const all = modelSphere(nextResult);
  const isDetail = f.kind === "fillet" || f.kind === "chamfer" || f.kind === "hole" || f.kind === "draft" || f.kind === "thread";
  const isBroad = f.kind === "mirror" || f.kind === "shell" || f.kind === "linear_pattern" || f.kind === "circular_pattern" || index === 0;

  // 1. Sketches and datum planes: frame the work plane with a gentle 24 deg 3D tilt.
  if (f.kind === "sketch" || f.kind === "plane") {
    const frame = nextResult?.sketchFrames?.[f.id] ?? nextResult?.planes?.[`feature:${f.id}`];
    if (frame) {
      const { theta, phi } = obliqueAnglesFromDirection(frame.n, 0.32, 0.16);
      return {
        kind: "focus",
        sphere: { center: frame.origin, radius: Math.max(all?.radius ?? 45, 35) },
        theta,
        phi,
        padding: 1.25,
        minModelShare: 0.75,
        durationMs: 750,
      };
    }
    return { kind: "iso", durationMs: 650 };
  }

  // 2. Hole features with explicit hole reports.
  const holes = (nextResult?.holes ?? []).filter((h) => h.feature === f.id);
  const faceInfo = nextResult ? featureFaceSummary(nextResult.bodies, f.id) : { refs: [], normal: null, center: null };
  if (holes.length && !faceInfo.refs.length) {
    const cx = holes.reduce((s, h) => s + h.point[0], 0) / holes.length;
    const cy = holes.reduce((s, h) => s + h.point[1], 0) / holes.length;
    const cz = holes.reduce((s, h) => s + h.point[2], 0) / holes.length;
    const axis = holes[0].axis;
    // Hole axis points into the part; look from -axis.
    const { theta, phi } = obliqueAnglesFromDirection([-axis[0], -axis[1], -axis[2]], 0.35, 0.22);
    return {
      kind: "focus",
      sphere: { center: [cx, cy, cz], radius: Math.max((all?.radius ?? 40) * 0.45, 16) },
      theta,
      phi,
      padding: 1.4,
      minModelShare: 0.4,
      durationMs: 800,
    };
  }

  // 3. Curves (3D sketch, helix, composite curve).
  const curves = (nextResult?.curves ?? []).filter((c) => c.feature === f.id);
  if (curves.length && !faceInfo.refs.length) {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const c of curves) {
      const pts = c.points;
      for (let i = 0; i + 2 < pts.length; i += 3) {
        if (pts[i] < minX) minX = pts[i];
        if (pts[i + 1] < minY) minY = pts[i + 1];
        if (pts[i + 2] < minZ) minZ = pts[i + 2];
        if (pts[i] > maxX) maxX = pts[i];
        if (pts[i + 1] > maxY) maxY = pts[i + 1];
        if (pts[i + 2] > maxZ) maxZ = pts[i + 2];
      }
    }
    if (Number.isFinite(minX)) {
      const center: Vec3 = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
      const radius = Math.max(12, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2);
      return { kind: "focus", sphere: { center, radius }, theta: Math.PI / 4, phi: 0.95, padding: 1.4, minModelShare: 0.5, durationMs: 800 };
    }
  }

  // 4. Solid / Cut / Finishing features with B-rep face provenance.
  if (faceInfo.refs.length) {
    let dir: Vec3 = faceInfo.normal ?? [1, 1, 0.9];
    // If face normals cancelled out (e.g. symmetric boss/slot), bias camera toward the feature's side of the model.
    if (!faceInfo.normal && faceInfo.center && all) {
      const offset: Vec3 = [faceInfo.center[0] - all.center[0], faceInfo.center[1] - all.center[1], faceInfo.center[2] - all.center[2]];
      if (vlen(offset) > all.radius * 0.12) dir = offset;
    }
    const { theta, phi } = obliqueAnglesFromDirection(dir, isDetail ? 0.36 : 0.45, 0.24);
    const isFinal = index === total - 1;
    return {
      kind: "focus",
      refs: isFinal && !isDetail ? undefined : faceInfo.refs,
      sphere: isFinal && !isDetail && all ? all : undefined,
      theta,
      phi,
      padding: isDetail ? 1.55 : isFinal ? 1.3 : 1.35,
      minModelShare: isFinal ? 0.9 : isBroad ? 0.72 : isDetail ? 0.38 : 0.52,
      durationMs: 850,
    };
  }

  return { kind: "fit", durationMs: 700 };
}
