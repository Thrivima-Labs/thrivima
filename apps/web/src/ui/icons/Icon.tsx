/**
 * Icon conventions (plan section 2.4): Lucide icons and CAD glyphs are drawn at
 * 16, 20 or 24 px with a 1.75 px stroke that stays 1.75 px at every size
 * (absoluteStrokeWidth), in currentColor. The container sets the colour:
 * --text-secondary idle, --text on hover, --accent-text when active.
 *
 * Two ways to get the convention:
 * - render through <Icon icon={Extrude} size={20} />;
 * - or wrap a subtree in Lucide's provider with ICON_DEFAULTS, after which a
 *   bare <Extrude /> or <Trash2 /> follows it too (CAD glyphs read the same
 *   context as Lucide icons).
 */
import { forwardRef } from "react";
import type { LucideProps } from "lucide-react";
import { ICON_STROKE_WIDTH } from "./defaults";
import type { IconComponent } from "./types";
import "./Icon.css";

export { ICON_DEFAULTS, ICON_STROKE_WIDTH } from "./defaults";

/** 16 in trees, menus, panels and chips; 20 in toolbars; 24 in empty states (plan section 2.3). */
export type IconSize = 16 | 20 | 24;
export const ICON_SIZES: readonly IconSize[] = [16, 20, 24];

/** @deprecated The one icon type is IconComponent (./types); this alias goes in integration week. */
export type Glyph = IconComponent;

export interface UiIconProps extends Omit<LucideProps, "ref" | "size"> {
  /** The Lucide icon or CAD glyph to draw. */
  icon: IconComponent;
  size?: IconSize;
  /** Accessible name. Leave it out when a visible label or the control's name says the same: the icon is then aria-hidden. */
  label?: string;
  /** "mono" paints a CAD glyph's accent parts in the icon colour, for dense lists such as the feature tree. */
  tone?: "duo" | "mono";
}

// Marked pure so the wrapper drops out of bundles that never render it.
export const Icon = /* @__PURE__ */ forwardRef<SVGSVGElement, UiIconProps>(function Icon({ icon: G, size = 16, label, tone = "duo", className, ...rest }, ref) {
  const cls = ["ui-icon", tone === "mono" ? "ui-icon-mono" : "", className ?? ""].filter(Boolean).join(" ");
  const a11y = label ? { role: "img", "aria-label": label } : { "aria-hidden": true };
  return <G ref={ref} size={size} strokeWidth={ICON_STROKE_WIDTH} absoluteStrokeWidth {...a11y} {...rest} className={cls} />;
});
