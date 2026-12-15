/**
 * From the section as the document stores it (@graphicad/ai-core
 * sectionView.ts) to what the viewport draws (viewport/section.ts), and the
 * plane a picked face gives. Pure, so it is unit-tested.
 */
import { OFFSET_LIMIT, sectionPlane, sourceFrame, type ActiveSection, type SectionSettings } from "@graphicad/ai-core";
import { planarFace, type SectionView } from "../viewport/section";
import { snapSectionOffset } from "../viewport/sectionGizmo";
import type { Vec3, ViewBody } from "../viewport/types";

/** Formats a section offset in mm for canvas badges and arrow readouts. */
export function formatSectionOffset(mm: number): string {
  const rounded = Math.round(mm * 10) / 10;
  const clean = Object.is(rounded, -0) ? 0 : rounded;
  return `${clean < 0 ? "−" : ""}${Math.abs(clean)} mm`;
}

/**
 * Computes the new `offset` when dragging the 3D section arrow by `deltaAlongRemovedNormal`
 * mm along `sectionPlane(base).normal` (into the open removed half). Accounts for both
 * `flip` and `keep_other` so the plane always tracks the cursor 1-to-1 in world space.
 */
export function slideSectionOffset(
  base: Pick<ActiveSection, "offset" | "keep_other">,
  deltaAlongRemovedNormal: number,
  mmPerPx: number,
  fine: boolean,
): number {
  // When `keep_other` is false, `plane.normal === facing`, so +delta increases offset.
  // When `keep_other` is true, `plane.normal === -facing`, so +delta decreases offset.
  const sign = base.keep_other ? -1 : 1;
  const raw = base.offset + deltaAlongRemovedNormal * sign;
  const snapped = snapSectionOffset(raw, mmPerPx, fine);
  return Math.max(-OFFSET_LIMIT, Math.min(OFFSET_LIMIT, snapped));
}

/** The view's section, or null when it is off. `bodyIds`: the ids the view draws, which a scope names (parts, or instances). */
export function toViewSection(a: ActiveSection | null | undefined, bodyIds: readonly string[]): SectionView | null {
  if (!a?.on) return null;
  const p = sectionPlane(a);
  let bodies: string[] | null = null;
  if (a.scope.kind === "bodies") {
    const want = new Set(a.scope.bodies);
    bodies = bodyIds.filter((id) => want.has(id) || want.has(id.split("/")[0]));
  }
  const hasOrigin = a.source.kind === "face" || (a.source.kind === "normal" && (a.source.origin[0] !== 0 || a.source.origin[1] !== 0 || a.source.origin[2] !== 0));
  return {
    planes: [{ normal: p.normal, constant: p.constant }],
    bodies,
    cap: a.cap.on ? { color: a.cap.color, hatch: a.cap.hatch, opacity: a.cap.opacity } : null,
    ghost: a.ghost.on ? a.ghost.opacity : 0,
    anchor: hasOrigin ? p.at : null,
    offsetLabel: formatSectionOffset(a.offset),
  };
}

/** The flat face `ref` of a drawn body, in world mm: the source of a section plane, or null when the face is curved or unknown. */
export function faceSource(body: ViewBody | undefined, ref: string): { origin: Vec3; normal: Vec3 } | null {
  const f = body?.faces?.find((x) => x.ref === ref);
  if (!body || !f) return null;
  return planarFace(body.positions, body.indices, f.start, f.count, body.matrix ?? null);
}

const boxCache = new WeakMap<Float32Array, { min: Vec3; max: Vec3 }>();

/** A body's box in its own space (cached by its positions array). */
function localBox(positions: Float32Array): { min: Vec3; max: Vec3 } {
  let b = boxCache.get(positions);
  if (!b) {
    const min: Vec3 = [Infinity, Infinity, Infinity];
    const max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i + 2 < positions.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const v = positions[i + k];
        if (v < min[k]) min[k] = v;
        if (v > max[k]) max[k] = v;
      }
    }
    b = { min, max };
    boxCache.set(positions, b);
  }
  return b;
}

/**
 * How far the offset can usefully go: the bodies' extent along the source
 * normal measured from the source's origin, a little padded, so the slider
 * sweeps the plane from one side of the model to the other.
 */
export function offsetRange(s: SectionSettings, bodies: readonly ViewBody[]): { min: number; max: number } {
  const f = sourceFrame(s.source);
  const n = s.flip ? f.normal.map((v) => -v) : f.normal;
  let lo = Infinity, hi = -Infinity;
  for (const b of bodies) {
    if (b.ghost || !b.positions.length) continue;
    const { min, max } = localBox(b.positions);
    if (!Number.isFinite(min[0])) continue;
    const m = b.matrix;
    for (let k = 0; k < 8; k++) {
      const c = [k & 1 ? max[0] : min[0], k & 2 ? max[1] : min[1], k & 4 ? max[2] : min[2]];
      const w = m ? [m[0] * c[0] + m[4] * c[1] + m[8] * c[2] + m[12], m[1] * c[0] + m[5] * c[1] + m[9] * c[2] + m[13], m[2] * c[0] + m[6] * c[1] + m[10] * c[2] + m[14]] : c;
      const d = n[0] * (w[0] - f.origin[0]) + n[1] * (w[1] - f.origin[1]) + n[2] * (w[2] - f.origin[2]);
      lo = Math.min(lo, d);
      hi = Math.max(hi, d);
    }
  }
  if (!Number.isFinite(lo)) return { min: -100, max: 100 };
  const pad = Math.max(1, (hi - lo) * 0.02);
  // The current offset stays reachable even when the model moved away from it.
  return { min: Math.min(Math.floor(lo - pad), Math.floor(s.offset)), max: Math.max(Math.ceil(hi + pad), Math.ceil(s.offset)) };
}

/** A step for the offset slider that gives a few hundred positions across the range. */
export function offsetStep(range: { min: number; max: number }): number {
  const span = range.max - range.min;
  const raw = span / 400;
  const p = 10 ** Math.floor(Math.log10(Math.max(raw, 1e-3)));
  return raw / p >= 5 ? 5 * p : raw / p >= 2 ? 2 * p : p;
}

type P2 = [number, number];

/**
 * Model references a sketch snaps to (the sketch face's edges and corners,
 * in plane coordinates) without what the section cuts away: a corner that is
 * cut is dropped, an edge is cut where it crosses the plane (the crossing
 * found along each segment), and keeps the runs that stay. `cut` gives a
 * plane point's signed distance into the removed half (> 0 is cut away), or
 * null when the section does not cut what the ref belongs to.
 */
export function clipSketchReferences<E extends { ref: string; pts: P2[] }, V extends { ref: string; at: P2 }>(
  refs: { edges: E[]; vertices: V[] },
  cut: (ref: string, x: number, y: number) => number | null,
): { edges: E[]; vertices: V[] } {
  const EPS = 1e-6;
  const vertices = refs.vertices.filter((v) => (cut(v.ref, v.at[0], v.at[1]) ?? -1) <= EPS);
  const edges: E[] = [];
  for (const e of refs.edges) {
    const d = e.pts.map((p) => cut(e.ref, p[0], p[1]));
    if (d.every((v) => v == null || v <= EPS)) {
      edges.push(e);
      continue;
    }
    let run: P2[] = [];
    const flush = () => {
      if (run.length >= 2) edges.push({ ...e, pts: run });
      run = [];
    };
    for (let i = 0; i < e.pts.length; i++) {
      const di = d[i] ?? -1;
      if (i > 0) {
        const dp = d[i - 1] ?? -1;
        // The segment crosses the plane: the crossing ends one run or starts the next.
        if ((dp <= EPS) !== (di <= EPS)) {
          const t = dp / (dp - di);
          const a = e.pts[i - 1], b = e.pts[i];
          const x: P2 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
          run.push(x);
          if (di > EPS) flush();
        }
      }
      if (di <= EPS) run.push(e.pts[i]);
    }
    flush();
  }
  return { edges, vertices };
}
