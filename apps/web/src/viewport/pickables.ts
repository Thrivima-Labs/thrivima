/**
 * Pickable sources (part of contract C1, producer S1): things other than
 * bodies that the viewport's single, depth-sorted ray cast can hit. Passive
 * sketches are the first (SketchLayer implements this); pins and mate
 * connectors can follow.
 *
 * How it works:
 * - A source registers with `OverlayContext.addPickable(source)` and calls
 *   the returned function when it goes away (dispose). Register passive
 *   sketches only: the sketch being edited picks for itself, and the view's
 *   picking is off while a sketch is active.
 * - On every click, hover, double-click, context menu, Alt+click ("select
 *   other") and box selection, the viewport asks each registered source whose
 *   `pickEnabled()` is true and whose `pickKinds` meet the consumer's
 *   `pickFilter`.
 * - The viewport merges the sources' hits with its own (faces, edges,
 *   bodies, origin planes), sorts them by `depth`, applies `pickFilter`, and
 *   hands the consumer exactly one hit per click (or all of them, nearest
 *   first, for "select other"). Within a few pixels of depth, smaller things
 *   win: points, then curves and edges, then regions, then faces and planes,
 *   so a sketch drawn on a face is picked over the face.
 *
 * Sources answer geometric questions only: they never call consumer
 * callbacks and never change the view. Keep this interface stable; add
 * optional members only.
 */
import type * as THREE from "three";
import type { PickHit, PickKind, Ref } from "./types";

/** One pick: a ray through the pointer, in world space. */
export interface PickQuery {
  /** From the camera through the pointer; `direction` is normalised. */
  readonly ray: THREE.Ray;
  /** The camera the current frame was drawn with. */
  readonly camera: THREE.Camera;
  /** The pointer in CSS px from the canvas's top-left corner. */
  readonly pointer: { readonly x: number; readonly y: number };
  /**
   * Points and curves count as hit within this many CSS px of the pointer
   * (measured on screen, so it is the same at every zoom and depth).
   */
  readonly tolerancePx: number;
  /**
   * Sketched points and curves count as hit within this many CSS px when set
   * (thin lines on faces need a wider reach than model edges); else `tolerancePx`.
   */
  readonly sketchTolerancePx?: number;
  /** The kinds the consumer accepts now; a source may skip the others. */
  readonly kinds: ReadonlySet<PickKind>;
  /** A world point in CSS px from the canvas's top-left; `visible` is false outside the view frustum. */
  toScreen(p: THREE.Vector3): { x: number; y: number; visible: boolean };
}

/** One box selection: a screen rectangle. */
export interface BoxQuery {
  /** CSS px from the canvas's top-left corner. */
  readonly rect: { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };
  /** "window": entirely inside the rectangle; "crossing": inside or touching it. */
  readonly mode: "window" | "crossing";
  readonly camera: THREE.Camera;
  readonly kinds: ReadonlySet<PickKind>;
  toScreen(p: THREE.Vector3): { x: number; y: number; visible: boolean };
}

export interface PickableSource {
  /** Every kind this source can return; the viewport skips it when the filter allows none of them. */
  readonly pickKinds: ReadonlySet<PickKind>;
  /** False while the source should not be picked (hidden, disposed, being edited). */
  pickEnabled(): boolean;
  /**
   * Every entity under the pointer, at most one hit per ref, in any order.
   * `depth` is the distance from `query.ray.origin` to the hit, measured
   * like THREE.Intersection.distance: for a region, to where the ray meets
   * its plane; for a point or curve within the tolerance, to the point of
   * the ray nearest to it. Set `feature` to the feature that owns the
   * entity. Sketch refs are "region:<feature>:<id>", "spoint:<feature>:<id>"
   * and "sline:<feature>:<id>", with the kinds "sketch-region",
   * "sketch-point" and "sketch-curve".
   */
  pick(query: PickQuery): PickHit[];
  /** The refs this source has inside the rectangle (optional: sources without it are left out of box selection). */
  boxSelect?(query: BoxQuery): Ref[];
}

/** Distance from `ray.origin` to the point of the ray nearest to `p`: a pick depth for a point or a curve. */
export function depthAlong(ray: THREE.Ray, p: THREE.Vector3): number {
  const dx = p.x - ray.origin.x, dy = p.y - ray.origin.y, dz = p.z - ray.origin.z;
  return Math.max(0, dx * ray.direction.x + dy * ray.direction.y + dz * ray.direction.z);
}

/** Distance in px from the point (px, py) to the screen segment a-b. */
export function screenSegmentDistance(px: number, py: number, a: { x: number; y: number }, b: { x: number; y: number }): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / len2)) : 0;
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}
