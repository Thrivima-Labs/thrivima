/**
 * A side dock with a splitter (plan sections 2.2 and 2.5). At 1280 px and
 * wider it pushes the canvas; below it floats over the canvas with a shadow
 * and no scrim, so a narrow window keeps its canvas size. A collapsible dock
 * shrinks to a 40 px rail; below 1280 px it starts as the rail and opens as a
 * flyout.
 *
 * Splitter: drag, ←/→ by 16 px (Shift: 64), Home/End for the smallest and
 * largest width, Enter to collapse, double-click to reset. Width and the
 * wide-window collapsed state are remembered per `persistKey`; the flyout of a
 * narrow window always starts closed. A ref gives commands (Ctrl+\) toggle,
 * expand and collapse, which act on whichever form is showing. The canvas size
 * is never animated; only the overlay fades in.
 *
 * Phones (mobile pass): an open dock is a BottomSheet (drag handle, peek,
 * half and full) instead of a side frame, and a collapsible dock's rail is a
 * pill with its word over the canvas's top corner; its sheet has that word as
 * its title, and a Close at the right. Phones and tablets show one overlaid
 * dock at a time: opening one closes the others (sheets.ts).
 */
import { phrase } from "../../i18n";
import { ListTree, PanelLeftOpen, PanelRightOpen, X } from "lucide-react";
import { type CSSProperties, forwardRef, type KeyboardEvent, type PointerEvent, type ReactNode, useContext, useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import { DockStack, DockTopContext } from "./DockTop";
import { BottomSheet, openingSnap, type SheetSnap } from "../components/BottomSheet";
import { Button } from "../components/Button";
import { IconButton } from "../components/IconButton";
import { useBackCloses } from "../../shell/phone/back";
import type { IconComponent } from "../icons/types";
import { usePersistentState } from "../lib/persist";
import { PHONE_LANDSCAPE_QUERY, useCompact, useMediaQuery, usePhone } from "../lib/media";
import { clampWidth, DOCK_SIZES, type DockSide, dragWidth, keyResize, PUSH_BREAKPOINT } from "./resize";
import { announceSheet, onOtherSheet } from "./sheets";
import { useScreenLayout } from "../layout/screenLayout";
import "./ResizableDock.css";

export interface ResizableDockProps {
  side: DockSide;
  /** Names the region; the splitter is "Resize <label>" and the rail button "Show <label>". */
  label: string;
  /** Width (and the collapsed state in wide windows) are remembered under this key. */
  persistKey?: string;
  defaultWidth?: number;
  minWidth?: number;
  maxWidth?: number;
  /** "auto": push at 1280 px and wider, overlay below. */
  mode?: "auto" | "push" | "overlay";
  /** Collapses to a 40 px rail. */
  collapsible?: boolean;
  /**
   * Collapsed state in wide (push) windows, controlled; leave undefined to let
   * the dock keep and remember its own. Narrow windows use a flyout instead.
   */
  collapsed?: boolean;
  defaultCollapsed?: boolean;
  /** Reports wide-window collapse changes (not the narrow-window flyout). */
  onCollapsedChange?: (collapsed: boolean) => void;
  /** Extra rail content under the expand button while collapsed (icons for the panel's sections). */
  rail?: ReactNode;
  /** Phones, a collapsible dock: the word on its pill and the title of its sheet ("Steps"). Without it, the label. */
  phoneLabel?: string;
  phoneIcon?: IconComponent;
  /** Phones: what stands between the sheet's title and its Close. */
  phoneActions?: ReactNode;
  /** Esc inside an overlay dock; collapsible overlays collapse by default. */
  onEscape?: () => void;
  /**
   * A dock that cannot collapse, shown as a phone's sheet and pulled down, or
   * closed because another dock opened on a phone or tablet. Collapsible docks collapse.
   */
  onSheetDismiss?: () => void;
  className?: string;
  id?: string;
  children: ReactNode;
}

/** For commands such as Ctrl+\: acts on the rail in wide windows and on the flyout in narrow ones. */
export interface ResizableDockHandle {
  toggle(): void;
  expand(): void;
  collapse(): void;
  readonly collapsed: boolean;
}

const isWidth = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export const ResizableDock = /* @__PURE__ */ forwardRef<ResizableDockHandle, ResizableDockProps>(function ResizableDock({
  side: placedSide,
  label,
  persistKey,
  defaultWidth,
  minWidth,
  maxWidth,
  mode = "auto",
  collapsible = false,
  collapsed: collapsedProp,
  defaultCollapsed = false,
  onCollapsedChange,
  rail,
  phoneLabel = label,
  phoneIcon = ListTree,
  phoneActions,
  onEscape,
  onSheetDismiss,
  className,
  id,
  children,
}, ref) {
  // The left-handed layout mirrors the screen: every dock moves to the other side, its splitter and keys with it.
  const { mirrored } = useScreenLayout();
  const phone = usePhone();
  const mirror = mirrored && !phone;
  const side: DockSide = mirror ? (placedSide === "left" ? "right" : "left") : placedSide;
  const sizes = DOCK_SIZES[side];
  const min = minWidth ?? sizes.min;
  const max = Math.max(min, maxWidth ?? sizes.max);
  const initial = clampWidth(defaultWidth ?? sizes.width, min, max);
  const [stored, setStored] = usePersistentState<number>(persistKey ? `${persistKey}.width` : null, initial, isWidth);
  const width = clampWidth(stored, min, max);

  const wide = useMediaQuery(`(min-width: ${PUSH_BREAKPOINT}px)`);
  const overlay = mode === "overlay" || (mode === "auto" && !wide);

  // Wide windows remember the collapsed state; in narrow ones the dock is a flyout that starts closed.
  const [storedCollapsed, setStoredCollapsed] = usePersistentState<boolean>(persistKey && collapsible ? `${persistKey}.collapsed` : null, defaultCollapsed);
  const pushCollapsed = collapsedProp ?? storedCollapsed;
  const [flyoutOpen, setFlyoutOpen] = useState(false);
  useEffect(() => setFlyoutOpen(false), [overlay]);
  const collapsed = collapsible ? (overlay ? !flyoutOpen : pushCollapsed) : false;
  const compact = useCompact();
  const sheet = phone && overlay;
  const [snap, setSnap] = useState<SheetSnap>(openingSnap);
  // A phone that is turned gets the height that suits its new side, not the one it was opened with.
  const sideways = useMediaQuery(PHONE_LANDSCAPE_QUERY);
  useEffect(() => setSnap(openingSnap()), [sideways]);

  const rootRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const expandRef = useRef<HTMLButtonElement>(null);
  const focusAfter = useRef<"frame" | "expand" | null>(null);
  const drag = useRef<{ pointer: number; x: number; start: number; width: number; collapse: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  const autoId = useId();
  const frameId = id ?? `dock-${autoId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  // Phones and tablets: one overlaid dock at a time, so the model stays in view.
  const dismissRef = useRef<() => void>(() => {});
  dismissRef.current = () => {
    if (collapsible) setFlyoutOpen(false);
    else onSheetDismiss?.();
  };
  const shown = overlay && compact && !collapsed;
  useEffect(() => {
    if (shown) announceSheet(frameId);
  }, [shown, frameId]);
  const sheetRef = useRef(sheet);
  sheetRef.current = sheet;
  useEffect(
    () =>
      shown
        ? onOtherSheet(frameId, (kind) => {
            // A dialog over the canvas (a feature dialog): on a phone the tree's sheet, which opened it,
            // steps aside and a panel's sheet peeks under the dialog; side frames stay.
            if (kind === "dialog") {
              if (!sheetRef.current) return;
              if (collapsible) setFlyoutOpen(false);
              else setSnap("peek");
            } else dismissRef.current();
          })
        : undefined,
    [shown, frameId],
  );

  const setCollapsed = (next: boolean, focus: "frame" | "expand" | null) => {
    if (!collapsible || next === collapsed) return;
    // Collapsing removes the frame; focus inside it moves to the rail's button rather than the page.
    focusAfter.current = focus ?? (next && frameRef.current?.contains(document.activeElement) ? "expand" : null);
    if (overlay) {
      setFlyoutOpen(!next);
      return;
    }
    if (collapsedProp === undefined) setStoredCollapsed(next);
    onCollapsedChange?.(next);
  };

  // A phone's sheet covers the model like a page does, so Back puts it away before it leaves the design.
  const closeSheet = () => {
    if (collapsible) setCollapsed(true, null);
    else (onSheetDismiss ?? onEscape)?.();
  };
  useBackCloses(sheet && !collapsed && (collapsible || !!(onSheetDismiss ?? onEscape)), closeSheet);

  useImperativeHandle(ref, () => ({
    toggle: () => setCollapsed(!collapsed, null),
    expand: () => setCollapsed(false, null),
    collapse: () => setCollapsed(true, null),
    get collapsed() {
      return collapsed;
    },
  }));

  // Focus follows an expand or collapse the user asked for from the keyboard or a button.
  useEffect(() => {
    const target = focusAfter.current;
    focusAfter.current = null;
    if (target === "frame" && !collapsed) frameRef.current?.focus({ preventScroll: true });
    if (target === "expand" && collapsed) expandRef.current?.focus({ preventScroll: true });
  }, [collapsed]);

  const onSplitterKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === "Enter" && collapsible) {
      e.preventDefault();
      setCollapsed(true, "expand");
      return;
    }
    const next = keyResize(e.key, e.shiftKey, side, width, min, max);
    if (next == null) return;
    e.preventDefault();
    setStored(next);
  };

  // Dragging writes the width straight to the DOM and commits once, so a long
  // panel does not re-render on every pointer move.
  const setLiveWidth = (w: number) => {
    rootRef.current?.style.setProperty("--ui-dock-w", `${w}px`);
    rootRef.current?.querySelector(".ui-dock-splitter")?.setAttribute("aria-valuenow", String(w));
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { pointer: e.pointerId, x: e.clientX, start: width, width, collapse: false };
    setDragging(true);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    const r = dragWidth(side, d.start, e.clientX - d.x, min, max);
    d.width = r.width;
    d.collapse = collapsible && r.collapse;
    rootRef.current?.classList.toggle("will-collapse", d.collapse);
    setLiveWidth(r.width);
  };
  const endDrag = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    drag.current = null;
    setDragging(false);
    rootRef.current?.classList.remove("will-collapse");
    if (d.collapse) {
      setLiveWidth(d.start);
      setCollapsed(true, null);
    } else if (d.width !== width) setStored(d.width);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape" || e.defaultPrevented || !overlay || collapsed) return;
    if (!rootRef.current?.contains(e.target as Node)) return;
    if (onEscape) onEscape();
    else if (collapsible) setCollapsed(true, "expand");
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const ExpandIcon = side === "left" ? PanelLeftOpen : PanelRightOpen;
  // A studio's left dock carries the document navigator above its own content (DockTop.tsx).
  const top = useContext(DockTopContext);
  const body = top != null && placedSide === "left" ? <DockStack top={top}>{children}</DockStack> : children;
  const showRail = collapsible && (collapsed || overlay);
  const style = { "--ui-dock-w": `${width}px` } as CSSProperties;

  return (
    <div
      ref={rootRef}
      className={["ui-dock", `is-${side}`, overlay ? "is-overlay" : "is-push", sheet && "is-sheet", collapsed && "is-collapsed", showRail && "has-rail", dragging && "is-dragging", className]
        .filter(Boolean)
        .join(" ")}
      style={style}
      onKeyDown={onKeyDown}
    >
      {showRail && (
        <div className="ui-dock-rail-slot">
          {sheet ? (
            <Button ref={expandRef} variant="ghost" icon={phoneIcon} className="ui-dock-pill" aria-expanded={!collapsed} aria-controls={collapsed ? undefined : frameId} onClick={() => setCollapsed(!collapsed, collapsed ? "frame" : null)}>
              {phoneLabel}
            </Button>
          ) : (
            <IconButton
              ref={expandRef}
              label={`Show ${label}`}
              icon={ExpandIcon}
              size={32}
              tooltipSide={side === "left" ? "right" : "left"}
              aria-expanded={!collapsed}
              aria-controls={collapsed ? undefined : frameId}
              onClick={() => setCollapsed(!collapsed, collapsed ? "frame" : null)}
            />
          )}
          {rail}
        </div>
      )}
      {!collapsed && sheet && (
        <BottomSheet
          ref={frameRef}
          id={frameId}
          label={label}
          className="ui-dock-sheet"
          snap={snap}
          onSnapChange={setSnap}
          onDismiss={closeSheet}
        >
          {collapsible && (
            <div className="ui-dock-sheet-head">
              <h2>{phrase(phoneLabel)}</h2>
              {phoneActions}
              <IconButton label="Close" icon={X} onClick={() => setCollapsed(true, "expand")} />
            </div>
          )}
          <div className="ui-dock-body">{body}</div>
        </BottomSheet>
      )}
      {!collapsed && !sheet && (
        <div ref={frameRef} id={frameId} className="ui-dock-frame" role="region" aria-label={label} tabIndex={-1}>
          <div className="ui-dock-body">{body}</div>
          <div
            className="ui-dock-splitter"
            role="separator"
            aria-orientation="vertical"
            aria-label={`Resize ${label}`}
            aria-controls={frameId}
            aria-valuenow={width}
            aria-valuemin={min}
            aria-valuemax={max}
            tabIndex={0}
            onKeyDown={onSplitterKey}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onDoubleClick={() => setStored(initial)}
          />
        </div>
      )}
    </div>
  );
});
