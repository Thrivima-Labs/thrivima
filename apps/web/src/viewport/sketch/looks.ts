/**
 * How each sketch style and state looks (plan §3.11): colour token, opacity,
 * width in CSS px and dashing. Pure data, so tests can hold the table to the
 * spec and a layer can tell which batch a curve goes in.
 */
import type { SkCurveStyle, SkPointStyle, SkState } from "./types";

export interface CurveLook {
  /** Colour token (plan §2.3 sketch tokens). */
  token: string;
  opacity: number;
  /** CSS px. */
  width: number;
  dashed: boolean;
  /** Draw order within the layer: guides under geometry, highlights on top. */
  order: number;
  /**
   * In the sketch being edited, drawn over a 2 px wider line in
   * --select-halo, so it keeps its contrast on a lit face as well as on the
   * background (SK-6, the rule of plan §3.6 for highlight lines).
   */
  halo: boolean;
  /**
   * The halo is a soft glow in the curve's own colour instead of the dark
   * outline: a selected curve reads as lit up, not just recoloured, so it
   * never looks like the hover (which is the same width, a lighter orange).
   */
  glow?: boolean;
}

/**
 * Curve styles a layer draws: C2's, plus the sketch's own origin axes, which
 * only the layer draws (`SketchView.origin`), so C2 does not name them.
 */
export type LayerCurveStyle = SkCurveStyle | "axis";

const CURVE: Record<LayerCurveStyle, CurveLook> = {
  under: { token: "--sk-under", opacity: 1, width: 2, dashed: false, order: 3, halo: true },
  full: { token: "--sk-full", opacity: 1, width: 2, dashed: false, order: 3, halo: true },
  over: { token: "--sk-over", opacity: 1, width: 2, dashed: false, order: 4, halo: true },
  construction: { token: "--sk-construction", opacity: 1, width: 1.25, dashed: true, order: 2, halo: true },
  reference: { token: "--sk-reference", opacity: 1, width: 1.5, dashed: false, order: 1, halo: true },
  // Thinner, lighter and without points: the shape being drawn never reads as committed geometry.
  preview: { token: "--sk-under", opacity: 0.85, width: 1.5, dashed: false, order: 5, halo: false },
  // Faint and dashed: inference and alignment guides, temporary dimension lines (UX-E).
  guide: { token: "--sk-guide", opacity: 1, width: 1, dashed: true, order: 0, halo: false },
  "trim-remove": { token: "--danger", opacity: 1, width: 3, dashed: false, order: 7, halo: true },
  passive: { token: "--sk-full", opacity: 0.6, width: 1.25, dashed: false, order: 3, halo: true },
  // A finished sketch no feature uses yet: as strong as while it was drawn, so Finish does not make it fade away.
  ready: { token: "--sk-ready", opacity: 1, width: 1.75, dashed: false, order: 3, halo: true },
  // The sketch's X and Y axes through its origin: reference, so faint and dashed, under everything.
  axis: { token: "--sk-reference", opacity: 0.55, width: 1, dashed: true, order: 0, halo: false },
};

/** Opacity of everything in a passive sketch, relative to its style (plan §3.11: 0.6). */
export const PASSIVE_OPACITY = 0.6;
/** Width cap of passive curves, CSS px (plan §3.11). */
export const PASSIVE_WIDTH = 1.25;
/** Where a solid hides part of a passive sketch, that part is drawn dashed at this share of its opacity. */
export const HIDDEN_OPACITY = 0.2;
/** A ghosted sketch (selected, or Alt held for pick-through): its hidden parts read clearly through the solid. */
export const GHOST_HIDDEN_OPACITY = 0.75;

/** Styles that are drawn but are not entities of the sketch: never hit, never anchors. */
export const OVERLAY_STYLES: ReadonlySet<LayerCurveStyle> = new Set(["preview", "guide", "trim-remove", "axis"]);

/**
 * A curve's look. Hover and selection turn any style solid (a hovered
 * construction line reads as the thing the next click acts on) and 3 px;
 * an error keeps the style's width and dashes in --danger. In a passive
 * sketch everything is thin and dimmed, its halo too.
 */
export function curveLook(style: LayerCurveStyle, state: SkState = "normal", passive = false): CurveLook {
  const base = CURVE[style];
  let look: CurveLook =
    state === "selected" ? { token: "--select", opacity: 1, width: 3, dashed: false, order: 9, halo: true, glow: true }
    : state === "hover" ? { token: "--preselect", opacity: 1, width: 3, dashed: false, order: 8, halo: true }
    : state === "error" ? { ...base, token: "--danger", order: 6 }
    : base;
  if (passive) {
    // A highlighted passive curve stays bolder than the rest of its sketch so a pick shows.
    const highlighted = state === "selected" || state === "hover";
    const width = highlighted ? 2 : style === "ready" ? look.width : Math.min(look.width, PASSIVE_WIDTH);
    const opacity = style === "passive" || style === "ready" || highlighted ? look.opacity : look.opacity * PASSIVE_OPACITY;
    // The halo stays: a light curve on a lit face needs it as much in a finished sketch.
    look = { ...look, width, opacity, halo: look.halo || style === "passive" || style === "ready" };
  }
  return look;
}

/** Batch key: curves that look alike share one draw call. */
export const lookKey = (l: CurveLook) => `${l.token}|${l.opacity}|${l.width}|${l.dashed}|${l.halo}|${l.glow ? 1 : 0}`;

/** A selected curve's glow: its colour at this alpha, this many CSS px wider than the line. */
export const GLOW_ALPHA = 0.3;
export const GLOW_EXTRA_PX = 8;

export const POINT_FILLED = 0;
export const POINT_RING = 1;

export interface PointLook {
  token: string;
  /** Marker diameter, CSS px (a 1 px halo goes around it). */
  size: number;
  shape: typeof POINT_FILLED | typeof POINT_RING;
}

/**
 * Point markers (plan §3.11): round, 8 px, 10 px when hovered or selected.
 * Free points are hollow rings and constrained ones filled, so constraint
 * state also reads without colour. Passive sketches show only their
 * standalone points (and highlighted ones), small and filled.
 */
export function pointLook(style: SkPointStyle, state: SkState = "normal", passive = false): PointLook {
  let look: PointLook;
  switch (style) {
    case "free":
      look = { token: "--sk-under", size: 8, shape: POINT_RING };
      break;
    case "constrained":
      look = { token: "--sk-full", size: 8, shape: POINT_FILLED };
      break;
    case "reference":
      look = { token: "--sk-reference", size: 8, shape: POINT_FILLED };
      break;
    case "snap-target":
      look = { token: "--preselect", size: 12, shape: POINT_RING };
      break;
    case "snap-active":
      look = { token: "--select", size: 12, shape: POINT_FILLED };
      break;
  }
  if (passive) look = { token: "--sk-full", size: 6, shape: POINT_FILLED };
  if (state === "selected") return { ...look, token: "--select", size: Math.max(look.size, passive ? 8 : 10) };
  if (state === "hover") return { ...look, token: "--preselect", size: Math.max(look.size, passive ? 8 : 10) };
  if (state === "error") return { ...look, token: "--danger" };
  return look;
}

export type RegionState = "normal" | "hover" | "selected" | "candidate";

/** Region fills (plan §3.11): token and opacity per state. */
export const REGION_LOOK: Record<RegionState, { token: string; opacity: number }> = {
  normal: { token: "--sk-under", opacity: 0.08 },
  hover: { token: "--sk-under", opacity: 0.16 },
  candidate: { token: "--preselect", opacity: 0.16 },
  selected: { token: "--select", opacity: 0.3 },
};

export const REGION_STATES: readonly RegionState[] = ["normal", "hover", "candidate", "selected"];

/**
 * Every colour token a point marker can take, in a fixed order: markers
 * store an index into this list and the shader reads the colour from a
 * uniform, so a theme change recolours them without touching a buffer.
 */
export const POINT_TOKENS = ["--sk-under", "--sk-full", "--sk-reference", "--preselect", "--select", "--danger"] as const;

export function pointTokenIndex(token: string): number {
  const i = (POINT_TOKENS as readonly string[]).indexOf(token);
  return i < 0 ? 1 : i;
}
