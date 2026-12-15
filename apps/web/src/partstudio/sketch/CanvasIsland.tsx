/**
 * A small box pinned to a point of the sketch plane, for inline inputs at the
 * geometry: the dimension value editor and the fillet radius box. It is S0's
 * point-anchored island (C3 kit, UX-E): it follows the camera, stays inside
 * the canvas, takes focus on open and gives it back on close, and keys typed
 * in it stay in it (a letter in a value must not switch the sketch tool).
 */
import { useCallback, type ReactNode } from "react";
import { AnchoredIsland, type IslandRect } from "../../ui/components/AnchoredIsland";
import type { OverlayContext } from "../../viewport/types";
import { toWorld, type Frame } from "./sketchModel";

export interface CanvasIslandProps {
  ctx: OverlayContext;
  frame: Frame;
  /** The pinned point, in plane coordinates. */
  at: [number, number];
  /**
   * "below": centred under the point (dimension labels). A screen-space
   * direction: the box sits off the point that way (away from a fillet arc).
   */
  placement: "below" | [number, number];
  className: string;
  /** Accessible name of the group. */
  label: string;
  onEscape?: () => void;
  children: ReactNode;
}

// Clear of the label or corner it belongs to, in CSS px.
const GAP = 14;

/** The viewport chrome an island must not cover (the ViewCube and Views chip mark themselves `data-island-avoid`). */
export function viewportChrome(dom: Element): IslandRect[] {
  const frame = dom.closest(".viewport-frame") ?? dom.parentElement;
  if (!frame) return [];
  return [...frame.querySelectorAll("[data-island-avoid]")].map((e) => {
    const r = e.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  }).filter((r) => r.right > r.left && r.bottom > r.top);
}

export function CanvasIsland({ ctx, frame, at, placement, className, label, onEscape, children }: CanvasIslandProps) {
  const [x, y] = at;
  const anchor = useCallback(() => {
    const w = toWorld(frame, x, y);
    const p = ctx.project([w.x, w.y, w.z]);
    const r = ctx.dom.getBoundingClientRect();
    return { x: r.left + p.x, y: r.top + p.y };
  }, [ctx, frame, x, y]);
  const avoid = useCallback(() => viewportChrome(ctx.dom), [ctx]);
  return (
    <AnchoredIsland anchor={anchor} boundary={ctx.dom} avoid={avoid} placement={placement} gap={GAP} subscribe={ctx.onCameraChange} label={label} className={`sk-island ${className}`} onEscape={onEscape}>
      {children}
    </AnchoredIsland>
  );
}
