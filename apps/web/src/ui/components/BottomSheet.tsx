/**
 * BottomSheet (mobile pass): a panel that rises from the bottom of a phone
 * screen, under the header and above the bottom bars, with a drag handle and
 * three heights: peek (its header and a line of content), half (the model
 * stays in view above it, the default) and full. A phone on its side shows it
 * at the right, beside the model.
 *
 * The handle is a button: drag it, or tap it (and Enter or Space) to step
 * up through the heights; ↑ and ↓ step one height, Home and End go to peek
 * and full. A downward flick from peek dismisses the sheet (onDismiss).
 * Dragging writes the height straight to the element and commits once.
 */
import { type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode, forwardRef, useEffect, useRef, useState } from "react";
import { cx } from "./cx";
import { PHONE_LANDSCAPE_QUERY } from "../lib/media";
import "./BottomSheet.css";

export type SheetSnap = "peek" | "half" | "full";
export const SHEET_SNAPS: readonly SheetSnap[] = ["peek", "half", "full"];
/** Peek height in CSS px: the handle, a 52 px header and a little of the body (BottomSheet.css, --ui-sheet-peek). */
export const SHEET_PEEK_PX = 120;
/** A release faster than this (px per ms) moves one height in the flick's direction. */
const FLICK = 0.5;
/** Dragging this far under peek dismisses the sheet. */
const DISMISS_SLOP = 56;

/**
 * The height a sheet opens at: half keeps the model in view above it. A phone on its side shows the sheet beside
 * the model, where half of the short screen would hold little more than the sheet's header.
 */
export const openingSnap = (): SheetSnap => (typeof window !== "undefined" && !!window.matchMedia?.(PHONE_LANDSCAPE_QUERY).matches ? "full" : "half");

/** Heights of the three snaps for `avail` px of room. */
export function snapHeights(avail: number): Record<SheetSnap, number> {
  const full = Math.max(SHEET_PEEK_PX, avail);
  return { peek: Math.min(SHEET_PEEK_PX, full), half: Math.max(Math.min(SHEET_PEEK_PX, full), Math.round(full * 0.5)), full };
}

/**
 * Where a drag ends: the nearest height; a flick goes to the next height in
 * its direction from where the finger let go. "dismiss" when pulled well
 * under peek, or flicked down from there.
 */
export function settleSnap(height: number, velocity: number, avail: number): SheetSnap | "dismiss" {
  const h = snapHeights(avail);
  if (height < h.peek - DISMISS_SLOP) return "dismiss";
  if (velocity > FLICK) return [...SHEET_SNAPS].reverse().find((s) => h[s] < height - 1) ?? "dismiss";
  if (velocity < -FLICK) return SHEET_SNAPS.find((s) => h[s] > height + 1) ?? "full";
  return nearest(height, h);
}

function nearest(height: number, h: Record<SheetSnap, number>): SheetSnap {
  return SHEET_SNAPS.reduce((best, s) => (Math.abs(h[s] - height) < Math.abs(h[best] - height) ? s : best), "peek" as SheetSnap);
}

export interface BottomSheetProps {
  /** Names the region; the handle is "Resize <label>". */
  label: string;
  id?: string;
  /** Controlled height; leave undefined to let the sheet keep its own. */
  snap?: SheetSnap;
  defaultSnap?: SheetSnap;
  onSnapChange?: (snap: SheetSnap) => void;
  /** Pulled down past peek. */
  onDismiss?: () => void;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}

export const BottomSheet = /* @__PURE__ */ forwardRef<HTMLDivElement, BottomSheetProps>(function BottomSheet(
  { label, id, snap: snapProp, defaultSnap, onSnapChange, onDismiss, className, style, children },
  ref,
) {
  const [own, setOwn] = useState<SheetSnap>(defaultSnap ?? openingSnap);
  const snap = snapProp ?? own;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{
    kind: "handle" | "header" | "body";
    pointer: number | null;
    x: number;
    y: number;
    h: number;
    avail: number;
    last: { t: number; y: number }[];
    moved: boolean;
    lockedScroll: boolean;
  } | null>(null);
  const [dragging, setDragging] = useState(false);

  const setSnap = (s: SheetSnap) => {
    if (snapProp === undefined) setOwn(s);
    onSnapChange?.(s);
  };
  const avail = () => {
    const el = rootRef.current;
    if (!el) return window.innerHeight;
    const max = parseFloat(getComputedStyle(el).maxHeight);
    return Number.isFinite(max) ? max : window.innerHeight;
  };
  const isInteractive = (target: EventTarget | null) =>
    target instanceof Element &&
    !!target.closest("button, a, input, textarea, select, option, label, [role='button'], [role='menuitem'], [role='slider'], [contenteditable='true']");
  const isScrollAtTop = (target: EventTarget | null, root: HTMLElement) => {
    let cur = target instanceof Element ? target : null;
    while (cur && cur !== root) {
      if (cur.scrollHeight > cur.clientHeight + 2) {
        const oy = getComputedStyle(cur).overflowY;
        if ((oy === "auto" || oy === "scroll" || oy === "overlay") && cur.scrollTop > 1) return false;
      }
      cur = cur.parentElement;
    }
    return true;
  };
  const applyVisualHeight = (el: HTMLDivElement, rawHeight: number, maxAvail: number) => {
    const clamped = Math.min(maxAvail, rawHeight);
    if (clamped >= SHEET_PEEK_PX) {
      el.style.transform = "";
      el.style.height = `${clamped}px`;
    } else {
      el.style.height = `${SHEET_PEEK_PX}px`;
      el.style.transform = `translateY(${Math.max(0, SHEET_PEEK_PX - clamped)}px)`;
    }
  };
  const finishDrag = (el: HTMLDivElement | null, d: NonNullable<typeof drag.current>) => {
    setDragging(false);
    if (!el) return;
    el.style.height = "";
    el.style.transform = "";
    if (!d.moved) return;
    const a = d.last[0];
    const b = d.last[d.last.length - 1];
    const effectiveHeight = Math.max(0, d.h - ((b?.y ?? d.y) - d.y));
    const v = b.t > a.t ? (b.y - a.y) / (b.t - a.t) : 0;
    const next = settleSnap(effectiveHeight, v, d.avail);
    if (next === "dismiss") onDismiss?.();
    else setSnap(next);
  };

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || !rootRef.current) return;
    e.stopPropagation();
    // A new press: a touch drag ends without a click, so the last drag's suppression must not swallow this tap.
    suppressClick.current = false;
    e.currentTarget.setPointerCapture(e.pointerId);
    const h = rootRef.current.getBoundingClientRect().height;
    drag.current = { kind: "handle", pointer: e.pointerId, x: e.clientX, y: e.clientY, h, avail: avail(), last: [{ t: e.timeStamp, y: e.clientY }], moved: false, lockedScroll: false };
  };
  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || d.kind !== "handle" || d.pointer !== e.pointerId || !rootRef.current) return;
    if (!d.moved && Math.abs(e.clientY - d.y) < 4) return;
    if (!d.moved) setDragging(true);
    d.moved = true;
    applyVisualHeight(rootRef.current, d.h - (e.clientY - d.y), d.avail);
    d.last.push({ t: e.timeStamp, y: e.clientY });
    if (d.last.length > 5) d.last.shift();
  };
  const endDrag = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || d.kind !== "handle" || d.pointer !== e.pointerId) return;
    drag.current = null;
    if (d.moved) suppressClick.current = true;
    finishDrag(rootRef.current, d);
  };

  // Dragging from a sheet's header strip (e.g., "Tools", "Features") works just like the handle.
  const onSheetPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !rootRef.current || drag.current) return;
    const target = e.target;
    if (!(target instanceof Element) || target.closest(".ui-sheet-handle")) return;
    const inHeader = !!target.closest(".phone-tools-head, .ui-dock-sheet-head, .ui-panel-head, [data-sheet-drag]");
    if (!inHeader || isInteractive(target)) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const h = rootRef.current.getBoundingClientRect().height;
    drag.current = { kind: "header", pointer: e.pointerId, x: e.clientX, y: e.clientY, h, avail: avail(), last: [{ t: e.timeStamp, y: e.clientY }], moved: false, lockedScroll: false };
  };
  const onSheetPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.kind !== "header" || d.pointer !== e.pointerId || !rootRef.current) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved) {
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) {
        drag.current = null;
        return;
      }
      if (Math.abs(dy) < 6) return;
      setDragging(true);
      d.moved = true;
    }
    applyVisualHeight(rootRef.current, d.h - dy, d.avail);
    d.last.push({ t: e.timeStamp, y: e.clientY });
    if (d.last.length > 5) d.last.shift();
  };
  const endSheetDrag = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.kind !== "header" || d.pointer !== e.pointerId) return;
    drag.current = null;
    finishDrag(rootRef.current, d);
  };

  // Pull-down scroll-top handoff on touch screens: when scrolled to top, sliding down drags the sheet cleanly.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1 || drag.current) return;
      const target = e.target;
      if (!(target instanceof Element) || target.closest(".ui-sheet-handle, .phone-tools-head, .ui-dock-sheet-head, .ui-panel-head, [data-sheet-drag]")) return;
      if (target.closest("input, textarea, select, [role='slider'], [contenteditable='true']")) return;
      if (!isScrollAtTop(target, el)) return;
      const t = e.touches[0];
      drag.current = { kind: "body", pointer: null, x: t.clientX, y: t.clientY, h: el.getBoundingClientRect().height, avail: avail(), last: [{ t: e.timeStamp, y: t.clientY }], moved: false, lockedScroll: false };
    };
    const onTouchMove = (e: TouchEvent) => {
      const d = drag.current;
      if (!d || d.kind !== "body" || d.lockedScroll || e.touches.length !== 1) return;
      const t = e.touches[0];
      const dx = t.clientX - d.x;
      const dy = t.clientY - d.y;
      if (!d.moved) {
        if ((Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) || dy < -4) {
          d.lockedScroll = true;
          return;
        }
        if (dy < 8) return;
        if (!isScrollAtTop(e.target, el)) {
          d.lockedScroll = true;
          return;
        }
        d.moved = true;
        setDragging(true);
      }
      if (e.cancelable) e.preventDefault();
      applyVisualHeight(el, d.h - dy, d.avail);
      d.last.push({ t: e.timeStamp, y: t.clientY });
      if (d.last.length > 5) d.last.shift();
    };
    const onTouchEnd = () => {
      const d = drag.current;
      if (!d || d.kind !== "body") return;
      drag.current = null;
      finishDrag(el, d);
    };
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd, { passive: true });
    el.addEventListener("touchcancel", onTouchEnd, { passive: true });
    return () => {
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchEnd);
    };
  });

  const suppressClick = useRef(false);
  const onClick = () => {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    setSnap(SHEET_SNAPS[(SHEET_SNAPS.indexOf(snap) + 1) % SHEET_SNAPS.length]);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const i = SHEET_SNAPS.indexOf(snap);
    const next = e.key === "ArrowUp" ? Math.min(2, i + 1) : e.key === "ArrowDown" ? Math.max(0, i - 1) : e.key === "Home" ? 0 : e.key === "End" ? 2 : null;
    if (next == null) return;
    e.preventDefault();
    setSnap(SHEET_SNAPS[next]);
  };

  return (
    <div
      ref={(el) => {
        rootRef.current = el;
        if (typeof ref === "function") ref(el);
        else if (ref) ref.current = el;
      }}
      id={id}
      className={cx("ui-sheet", dragging && "is-dragging", className)}
      data-snap={snap}
      role="region"
      aria-label={label}
      tabIndex={-1}
      style={style}
      onPointerDown={onSheetPointerDown}
      onPointerMove={onSheetPointerMove}
      onPointerUp={endSheetDrag}
      onPointerCancel={endSheetDrag}
    >
      <button
        type="button"
        className="ui-sheet-handle"
        data-sheet-handle=""
        aria-label={`Resize ${label}`}
        aria-description={`${snap === "peek" ? "Peeking" : snap === "half" ? "Half height" : "Full height"}. Drag, or tap to change the height.`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onClick={onClick}
        onKeyDown={onKeyDown}
      >
        <span className="ui-sheet-grip" aria-hidden="true" />
      </button>
      <div className="ui-sheet-body">{children}</div>
    </div>
  );
});
