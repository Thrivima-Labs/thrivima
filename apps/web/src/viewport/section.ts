/**
 * Section view, the pure half: the cutting planes as the view draws them,
 * what they hide, and how a pick sees the cut. No WebGL here, so the plane
 * maths and the pick filter are unit-tested; ./sectionLayer.ts draws it.
 *
 * A cut plane removes the half-space its normal points into: a point `p` is
 * cut away when `normal · p > constant`. With several planes a point is cut
 * away when any of them cuts it (three's default, union clipping), so a
 * second plane is an additive change everywhere in this file.
 */
import type { Vec3 } from "./types";

/** A resolved cutting plane: unit `normal` pointing into the removed half, and where along it the plane sits (mm). */
export interface CutPlane {
  normal: Vec3;
  constant: number;
}

/** How the cut faces are filled. */
export interface SectionCap {
  /** "body": each body's own colour; else one sRGB 0..1 colour for every cap. */
  color: "body" | readonly [number, number, number];
  hatch: boolean;
  /** 0..1; multiplied by the body's own opacity. */
  opacity: number;
}

/** What a Viewport draws as a section (contract C1, additive). */
export interface SectionView {
  /** One plane today. More planes cut more away. */
  planes: readonly CutPlane[];
  /** The bodies the section cuts; null or absent cuts every body. */
  bodies?: readonly string[] | null;
  /** Filled cut faces; null or absent leaves the cut hollow. */
  cap?: SectionCap | null;
  /** Opacity of the cut-away half drawn as a ghost (0.1 to 0.2); 0 or absent hides it. */
  ghost?: number;
  /** World point (mm) where the 3D drag arrow anchors (e.g. a picked face shifted by offset). */
  anchor?: Vec3 | null;
  /** Human-readable offset readout (e.g. "12.5 mm") shown on the 3D arrow and badge. */
  offsetLabel?: string | null;
}

/** Hits this close to the plane (mm) still belong to the kept half: the rim of the cut is on the plane itself. */
export const SECTION_EPS = 1e-4;

const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Unit vector along `v`, or null when it has no length (or is not finite). */
export function unit(v: readonly number[]): Vec3 | null {
  const l = Math.hypot(v[0], v[1], v[2]);
  return Number.isFinite(l) && l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : null;
}

/** How far `p` is into the removed half (mm): positive is cut away, negative is kept. */
export const cutDistance = (plane: CutPlane, p: readonly number[]) => dot(plane.normal, p) - plane.constant;

/** Whether the planes remove the point. */
export function isCutAway(planes: readonly CutPlane[], p: readonly number[], eps = SECTION_EPS): boolean {
  for (const pl of planes) if (cutDistance(pl, p) > eps) return true;
  return false;
}

/** Whether the section cuts this body (scope). */
export function sectionCuts(view: SectionView | null | undefined, bodyId: string): boolean {
  if (!view || !view.planes.length) return false;
  return !view.bodies || view.bodies.includes(bodyId);
}

/** Whether the section hides a point of a body: the pick filter for faces, edges, vertices and snaps. */
export function sectionHides(view: SectionView | null | undefined, bodyId: string, p: readonly number[]): boolean {
  return sectionCuts(view, bodyId) && isCutAway(view!.planes, p);
}

/**
 * Whether a body whose bounds are a sphere is entirely cut away (true),
 * entirely kept (false) or crossed by a plane (null). Entirely cut: one
 * plane has the whole sphere on its removed side.
 */
export function sphereCut(planes: readonly CutPlane[], center: readonly number[], radius: number): boolean | null {
  let crossed = false;
  for (const pl of planes) {
    const d = cutDistance(pl, center);
    if (d >= radius) return true;
    if (d > -radius) crossed = true;
  }
  return crossed ? null : false;
}

/** Whether a box (its eight corners, world) is entirely cut away: such a body shows nothing, so nothing selects it. */
export function boxCutAway(planes: readonly CutPlane[], min: readonly number[], max: readonly number[]): boolean {
  for (const pl of planes) {
    let all = true;
    for (let k = 0; k < 8 && all; k++) {
      const c = [k & 1 ? max[0] : min[0], k & 2 ? max[1] : min[1], k & 4 ? max[2] : min[2]];
      if (cutDistance(pl, c) <= SECTION_EPS) all = false;
    }
    if (all) return true;
  }
  return false;
}

/** Where a ray meets a plane, as a distance along it; null when it runs parallel or the plane is behind. */
export function rayPlane(origin: readonly number[], direction: readonly number[], plane: CutPlane): number | null {
  const denom = dot(plane.normal, direction);
  if (Math.abs(denom) < 1e-12) return null;
  const t = (plane.constant - dot(plane.normal, origin)) / denom;
  return t > 0 ? t : null;
}

/**
 * The filled cut face of one body along a pick ray: the distance at which
 * the ray meets it, or null when it does not.
 *
 * The cap is seen where the ray comes out of the removed half into the kept
 * half while it is inside the body. `crossings` are the distances at which
 * the ray crosses the body's surface, both sides counted (entries and
 * exits): inside means an odd number of them lie before the plane. With
 * several planes, the nearest cap that no other plane cuts away.
 */
export function capDepth(planes: readonly CutPlane[], origin: readonly number[], direction: readonly number[], crossings: readonly number[]): { depth: number; plane: number } | null {
  let best: { depth: number; plane: number } | null = null;
  planes.forEach((pl, i) => {
    // Into the kept half: against the normal, which points into the removed one.
    if (dot(pl.normal, direction) >= 0) return;
    const t = rayPlane(origin, direction, pl);
    if (t == null || (best && best.depth <= t)) return;
    let before = 0;
    for (const c of crossings) if (c < t) before++;
    if (before % 2 === 0) return;
    const at = [origin[0] + direction[0] * t, origin[1] + direction[1] * t, origin[2] + direction[2] * t];
    if (planes.some((other, j) => j !== i && cutDistance(other, at) > SECTION_EPS)) return;
    best = { depth: t, plane: i };
  });
  return best;
}

/** One body, as the section treats it. */
export interface SectionBody {
  id: string;
  /** The opacity its faces are drawn with (appearance, role, display mode). */
  opacity: number;
  /** A closed solid: only those get a filled cut (a sheet or a surface has no inside). */
  solid: boolean;
  /** A preview or a landing ghost: cut like the rest, never capped or ghosted again. */
  transient?: boolean;
}

/**
 * How one body is drawn under a section: each part of it exactly once.
 * - `clip`: its faces and edges stop at the planes.
 * - `ghost`: the opacity of its cut-away half, or null when that half is not
 *   drawn. Never more than the body's own opacity, so a translucent body
 *   that is also cut away is one translucent body, not two layers.
 * - `cap`: the opacity of its filled cut face, or null for none.
 */
export interface SectionDraw {
  clip: boolean;
  ghost: number | null;
  cap: number | null;
}

export const NO_SECTION: SectionDraw = { clip: false, ghost: null, cap: null };

export function sectionDraw(view: SectionView | null | undefined, body: SectionBody): SectionDraw {
  if (!sectionCuts(view, body.id)) return NO_SECTION;
  const v = view!;
  if (body.transient || body.opacity <= 0) return { clip: true, ghost: null, cap: null };
  const ghost = v.ghost && v.ghost > 0 ? Math.min(v.ghost, body.opacity) : null;
  const capOpacity = v.cap && body.solid ? Math.max(0, Math.min(1, v.cap.opacity)) * body.opacity : 0;
  return { clip: true, ghost, cap: capOpacity > 0 ? capOpacity : null };
}

/**
 * A face's plane from its triangles (body space, or world with `matrix`, a
 * column-major 4x4): its centroid and unit normal, or null when the face is
 * not flat (a cylinder, a fillet) or has no area. Picking a section plane
 * takes only flat faces.
 */
export function planarFace(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  start: number,
  count: number,
  matrix?: ArrayLike<number> | null,
  tolerance = 1e-3,
): { origin: Vec3; normal: Vec3 } | null {
  const n: Vec3 = [0, 0, 0];
  const mid: Vec3 = [0, 0, 0];
  const normals: Vec3[] = [];
  let tris = 0;
  for (let i = start; i + 2 < start + count; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    const t: Vec3 = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    // Slivers have no direction worth comparing; their area still counts for nothing.
    const tn = unit(t);
    if (!tn) continue;
    normals.push(tn);
    n[0] += t[0];
    n[1] += t[1];
    n[2] += t[2];
    for (const k of [a, b, c]) {
      mid[0] += positions[k];
      mid[1] += positions[k + 1];
      mid[2] += positions[k + 2];
    }
    tris++;
  }
  const normal = unit(n);
  if (!tris || !normal) return null;
  if (normals.some((t) => dot(t, normal) < 1 - tolerance)) return null;
  let origin: Vec3 = [mid[0] / (tris * 3), mid[1] / (tris * 3), mid[2] / (tris * 3)];
  if (!matrix) return { origin, normal };
  const m = matrix;
  origin = [
    m[0] * origin[0] + m[4] * origin[1] + m[8] * origin[2] + m[12],
    m[1] * origin[0] + m[5] * origin[1] + m[9] * origin[2] + m[13],
    m[2] * origin[0] + m[6] * origin[1] + m[10] * origin[2] + m[14],
  ];
  // Placements are rigid, so the rotation part turns the normal.
  const turned = unit([
    m[0] * normal[0] + m[4] * normal[1] + m[8] * normal[2],
    m[1] * normal[0] + m[5] * normal[1] + m[9] * normal[2],
    m[2] * normal[0] + m[6] * normal[1] + m[10] * normal[2],
  ]);
  return turned ? { origin, normal: turned } : null;
}

/** A stable key for a view: materials and caps are rebuilt only when what they depend on changes. */
export function sectionShape(view: SectionView | null | undefined): string {
  if (!view || !view.planes.length) return "";
  const cap = view.cap ? `${view.cap.color === "body" ? "body" : view.cap.color.map((c) => c.toFixed(3)).join(",")}/${view.cap.hatch ? 1 : 0}/${view.cap.opacity.toFixed(3)}` : "-";
  return `${view.planes.length}|${view.bodies ? [...view.bodies].sort().join(",") : "*"}|${cap}|${(view.ghost ?? 0).toFixed(3)}`;
}
