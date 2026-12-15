/**
 * The icon convention in numbers (plan section 2.4), in one place: Lucide's
 * provider takes ICON_DEFAULTS; components spread ICON_STROKE on an icon they
 * size themselves. No React or CSS here, so any module can import it.
 */
export const ICON_STROKE_WIDTH = 1.75;

/** Props for Lucide's LucideProvider: the same look for every icon below it. */
export const ICON_DEFAULTS = { size: 16, strokeWidth: ICON_STROKE_WIDTH, absoluteStrokeWidth: true } as const;

/** Stroke props for an icon a component sizes itself, decorative (hidden from assistive tech). */
export const ICON_STROKE = { strokeWidth: ICON_STROKE_WIDTH, absoluteStrokeWidth: true, "aria-hidden": true, focusable: false } as const;
