/** Dock sizes and splitter arithmetic (plan sections 2.2, 2.3 and 2.5), pure for tests. */

export type DockSide = "left" | "right";

/** Default, minimum and maximum widths per side (the --dock-* tokens). */
export const DOCK_SIZES: Record<DockSide, { width: number; min: number; max: number }> = {
  left: { width: 264, min: 200, max: 480 },
  right: { width: 320, min: 280, max: 560 },
};

export const RAIL_WIDTH = 40;
export const KEY_STEP = 16;
export const KEY_STEP_LARGE = 64;
/** At this viewport width and wider docks push the canvas; below it they overlay it (D-23). */
export const PUSH_BREAKPOINT = 1280;
/** Dragging this far past the minimum collapses a collapsible dock to its rail. */
export const COLLAPSE_SLOP = 48;

export function clampWidth(width: number, min: number, max: number): number {
  return Math.round(Math.min(max, Math.max(min, width)));
}

/**
 * Width after a key on the splitter, or null when the key does not resize.
 * Arrows move the splitter, so the arrow pointing into the canvas grows the dock;
 * Home and End go to the smallest and largest width (APG window splitter).
 */
export function keyResize(key: string, shift: boolean, side: DockSide, width: number, min: number, max: number): number | null {
  const step = shift ? KEY_STEP_LARGE : KEY_STEP;
  const grow = side === "left" ? "ArrowRight" : "ArrowLeft";
  const shrink = side === "left" ? "ArrowLeft" : "ArrowRight";
  if (key === grow) return clampWidth(width + step, min, max);
  if (key === shrink) return clampWidth(width - step, min, max);
  if (key === "Home") return min;
  if (key === "End") return max;
  return null;
}

/** Width while dragging; `dx` is the pointer's travel since the drag began, positive to the right. */
export function dragWidth(side: DockSide, start: number, dx: number, min: number, max: number): { width: number; collapse: boolean } {
  const raw = side === "left" ? start + dx : start - dx;
  return { width: clampWidth(raw, min, max), collapse: raw < min - COLLAPSE_SLOP };
}
