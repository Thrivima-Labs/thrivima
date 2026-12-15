/**
 * Contract C2: SketchScene (producer S1; consumers S3 for the active sketch
 * and S2 for passive sketches). Plan §4.2 and §3.11; extend additively only.
 *
 * A scene is plain data in plane coordinates (mm, in the sketch frame). The
 * layer that renders it knows nothing about solving: S3 decides every
 * style and state, S1 decides how each one looks.
 */
import type { Frame } from "../../partstudio/sketch/sketchModel";

// One definition of a plane frame for every stream; sketchModel owns it.
export type { Frame };

export type SkCurveStyle = "under" | "full" | "over" | "construction" | "reference" | "preview" | "guide" | "trim-remove" | "passive" | "ready";
export type SkPointStyle = "free" | "constrained" | "reference" | "snap-target" | "snap-active";
export type SkState = "normal" | "hover" | "selected" | "error";

export interface SketchScene {
  frame: Frame;
  /** The sketch being edited (drawn on top, with points) rather than a passive one in the model. */
  active: boolean;
  /** Polylines in plane coordinates; `id` is the entity id, so hit tests can name it. */
  curves: { id: string; pts: [number, number][]; style: SkCurveStyle; state?: SkState }[];
  /** `fit: false`: drawn and picked, but left out of Fit (an arc's centre, far outside a large-radius arc). */
  points: { id: string; at: [number, number]; style: SkPointStyle; state?: SkState; fit?: false }[];
  /** `candidate`: a dialog field is picking regions and this one would be accepted. */
  regions: { id: string; outer: [number, number][]; holes: [number, number][][]; state?: "normal" | "hover" | "selected" | "candidate" }[];
  /**
   * A finished (passive) sketch that no feature uses yet: its closed regions
   * keep their fill and its curves are drawn "ready", so after Finish it still
   * reads as the profile the next feature will use. Added after Round 4.
   */
  open?: boolean;
  /**
   * Marks the sketch being edited (with `active`): the plane fill, the
   * sketch-plane grid, and the model dimmed to 35 % behind the sketch unless
   * `dimModel` is false (plan §3.11).
   *
   * `axes`: whether the grid draws the plane's own X and Y axes in the colour
   * of the world axis each lies along (default: both). A sketcher that
   * highlights an axis itself (hovered, picked for a dimension) turns that
   * one off, so its highlight is the only line there and never reads as
   * dashed over red.
   */
  plane?: { fill: boolean; grid: boolean; dimModel?: boolean; axes?: { x: boolean; y: boolean } };
  /**
   * The sketch-plane grid drawn at this spacing, mm (zoomed out, at its
   * multiples of 10 that stay at least 8 px apart; never finer). Absent or 0:
   * the spacing follows the zoom. Added in Round 4 (S3's "Grid spacing").
   */
  gridSpacing?: number | null;
  /** Curve widths as a multiple of the default (1), the sketch's "Line weight". Added in Round 4. */
  lineWeight?: number;
}

export interface SketchLayerHandle {
  render(s: SketchScene): void;
  /** A pointer position on the sketch plane, or null when the view is edge-on to it. */
  planePoint(e: { clientX: number; clientY: number }): [number, number] | null;
  dispose(): void;
  /** Spacing of the sketch-plane grid's finest lines that are at least half drawn, mm; null when no grid is drawn. */
  gridSpacing?(): number | null;
  /** Calls `cb` with the grid spacing whenever it changes (S3's "Grid 5 mm"); returns the unsubscribe function. */
  onGridSpacing?(cb: (mm: number) => void): () => void;
}

// Element types of a scene, for producers that build the arrays piece by piece.
export type SketchCurve = SketchScene["curves"][number];
export type SketchPoint = SketchScene["points"][number];
export type SketchRegion = SketchScene["regions"][number];
