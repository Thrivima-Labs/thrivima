/**
 * A box pinned to a point on screen (UX-E; requested by S3): the sketch
 * dimension editor and fillet radius box, the live readout that follows the
 * cursor while drawing ("80.00 mm × 50.00 mm"), a value label at a 3D point
 * (extrude depth, hole diameter), a mate's "Cylindrical face · Part 2" hint.
 *
 * - The anchor is in viewport coordinates. Pass a function to have it read
 *   again on every reposition, and `subscribe` to the event that moves it
 *   (an OverlayContext's onCameraChange); `ref.reposition()` does it on demand.
 * - It stays inside `boundary` (the canvas) with 8 px to spare, flipping to
 *   the other side of the point first.
 * - It renders into <body> with fixed positioning, so no panel or header
 *   clips it, and the canvas never sees its pointer events.
 * - "panel" islands take focus when they open and give it back when they
 *   close; keys typed in them stay in them (a letter in a value must not
 *   switch the sketch tool); Esc calls `onEscape`.
 * - "label" islands are read-only: they ignore the pointer and are hidden
 *   from assistive tech unless `live` (then announced politely).
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode, type RefObject, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { cx } from "./cx";
import { positionIsland, type IslandPlacement, type IslandPoint, type IslandRect } from "./islandPlacement";
import "./AnchoredIsland.css";

export type { IslandPlacement, IslandPoint, IslandRect } from "./islandPlacement";

export interface AnchoredIslandProps {
  /** The point, in viewport (client) coordinates; null hides the island. A function is called on every reposition. */
  anchor: IslandPoint | null | (() => IslandPoint | null);
  /** Stay inside this element's box (the canvas) or rectangle; default the window. A function is read on every reposition. */
  boundary?: Element | IslandRect | null | (() => Element | IslandRect | null);
  /** Default "below" for panels, [1, 1] (below-right, beside the cursor) for labels. */
  placement?: IslandPlacement;
  /** Distance from the point, CSS px. Default 12. */
  gap?: number;
  /** Space kept clear inside the boundary, CSS px. Default 8. */
  padding?: number;
  /** Boxes to keep clear of, in viewport coordinates (the ViewCube and Views chip); read on every reposition. */
  avoid?: () => readonly IslandRect[];
  /** Repositions when the callback it is given is called; returns an unsubscribe. `ctx.onCameraChange` fits as is. */
  subscribe?: (reposition: () => void) => () => void;
  /** Hide while the point is outside the boundary. Default false for panels, true for labels. */
  hideWhenOutside?: boolean;
  /** "panel" (default): fields and buttons. "label": a read-only readout. */
  variant?: "panel" | "label";
  /** The accessible name: "Length", "Fillet radius", "Sketch readout". */
  label: string;
  /** Panels: "group" (default) or "dialog". */
  role?: "group" | "dialog";
  /** Labels: announce changes politely (role=status). Default false: a readout that follows the cursor would chatter. */
  live?: boolean;
  className?: string;
  /**
   * Panels: what gets focus on open. Default: `[data-autofocus]`, else the
   * first field, else the first button. False leaves focus where it is.
   */
  initialFocus?: RefObject<HTMLElement | null> | false;
  /** Panels: give focus back to what had it when the island closes. Default true. */
  returnFocus?: boolean;
  /** Panels: Esc pressed inside it. The island does not close itself: the owner unmounts it. */
  onEscape?: () => void;
  children: ReactNode;
}

export interface AnchoredIslandHandle {
  /** Reads the anchor and boundary again and moves the island; cheap enough for every pointer move. */
  reposition(): void;
  readonly element: HTMLDivElement | null;
}

const stop = (e: SyntheticEvent) => e.stopPropagation();
const FOCUSABLE = "input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex='-1'])";

export const AnchoredIsland = forwardRef<AnchoredIslandHandle, AnchoredIslandProps>(function AnchoredIsland(
  { anchor, boundary, placement, gap, padding, avoid, subscribe, hideWhenOutside, variant = "panel", label, role = "group", live = false, className, initialFocus, returnFocus = true, onEscape, children },
  ref,
) {
  const el = useRef<HTMLDivElement>(null);
  const isLabel = variant === "label";
  // The latest props, so reposition() needs no re-render and keeps one identity.
  const latest = useRef({ anchor, boundary, placement, gap, padding, avoid, hideWhenOutside, isLabel });
  latest.current = { anchor, boundary, placement, gap, padding, avoid, hideWhenOutside, isLabel };

  const reposition = useCallback(() => {
    const node = el.current;
    if (!node) return;
    const p = latest.current;
    const at = typeof p.anchor === "function" ? p.anchor() : p.anchor;
    const b = typeof p.boundary === "function" ? p.boundary() : p.boundary;
    positionIsland(node, at, {
      boundary: b ?? null,
      placement: p.placement ?? (p.isLabel ? [1, 1] : "below"),
      gap: p.gap,
      padding: p.padding,
      avoid: p.avoid?.(),
      hideWhenOutside: p.hideWhenOutside ?? p.isLabel,
    });
  }, []);

  useImperativeHandle(ref, () => ({ reposition, get element() { return el.current; } }), [reposition]);

  // Every render may bring a new anchor or new content: place before paint.
  useLayoutEffect(reposition);

  useEffect(() => {
    const node = el.current;
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => reposition());
    if (node) ro?.observe(node);
    window.addEventListener("resize", reposition);
    // Scrolling a panel moves the elements anchors are taken from.
    window.addEventListener("scroll", reposition, true);
    const off = subscribe?.(reposition);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
      off?.();
    };
  }, [reposition, subscribe]);

  // Focus in on open and back out on close (panels only).
  useEffect(() => {
    if (isLabel) return;
    const node = el.current;
    if (!node) return;
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const target = () => (initialFocus === false ? null : (initialFocus?.current ?? node.querySelector<HTMLElement>("[data-autofocus]") ?? node.querySelector<HTMLElement>(FOCUSABLE)));
    const grab = () => {
      const t = target();
      if (!t || node.contains(document.activeElement)) return;
      t.focus({ preventScroll: true });
      if (t instanceof HTMLInputElement) t.select();
    };
    grab();
    // Opened from a pointerdown on the canvas, whose mousedown then moves focus to the page: take it back after it.
    const t = setTimeout(grab, 0);
    return () => {
      clearTimeout(t);
      if (!returnFocus || !before?.isConnected) return;
      const active = document.activeElement;
      if (!active || active === document.body || node.contains(active)) before.focus({ preventScroll: true });
    };
    // Focus moves once per island, not on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLabel]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.key === "Escape" && onEscape && !e.defaultPrevented && !e.nativeEvent.isComposing) {
      e.preventDefault();
      onEscape();
    }
  };

  if (typeof document === "undefined") return null;
  const a11y = isLabel
    ? live
      ? { role: "status", "aria-label": label, "aria-live": "polite" as const }
      : { "aria-hidden": true as const }
    : { role, "aria-label": label };
  return createPortal(
    <div
      ref={el}
      className={cx("ui-island", isLabel ? "ui-island--label" : "ui-island--panel", className)}
      {...a11y}
      // Hidden until the first placement, which runs before paint.
      style={{ visibility: "hidden" }}
      {...(isLabel
        ? null
        : { onKeyDown, onKeyUp: stop, onPointerDown: stop, onMouseDown: stop, onClick: stop, onDoubleClick: stop, onContextMenu: stop, onWheel: stop })}
    >
      {children}
    </div>,
    document.body,
  );
});
