/**
 * The drawing canvas: the paper on a pannable, zoomable desk (DT-9).
 *
 * - A plain wheel zooms about the cursor; Ctrl+wheel (a trackpad pinch) does
 *   the same instead of zooming the page. The listener is native and
 *   non-passive: React's onWheel is passive, so preventDefault there only
 *   logs a warning and the page zooms anyway.
 * - The middle button, Space+drag, or a drag on the desk around the paper pans.
 * - The sheet fits the canvas when it opens and whenever its paper size
 *   changes, and keeps fitting while the window resizes until the user zooms
 *   or pans.
 * Zooming changes the paper's CSS size, not a transform, so the SVG is drawn
 * again at every zoom and lines stay crisp.
 */
import { type PointerEvent as ReactPointerEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { isEditableTarget } from "../ui";
import { isPen, isTouch, PalmGuard, safeReleaseCapture, safeSetCapture } from "../ui/lib/stylus";

export interface SheetView {
  /** CSS px per paper millimetre. */
  zoom: number;
  /** The paper's top-left corner in canvas px. */
  x: number;
  y: number;
}

/** 100 % shows the paper at its printed size on a 96 dpi screen. */
export const PX_PER_MM = 96 / 25.4;
export const MIN_ZOOM = 0.05 * PX_PER_MM;
export const MAX_ZOOM = 8 * PX_PER_MM;
const FIT_MARGIN = 24;

const clamp = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

/** `v` zoomed to `zoom` about the canvas point (cx, cy), which stays where it is. */
export function zoomAbout(v: SheetView, zoom: number, cx: number, cy: number): SheetView {
  const z = clamp(zoom);
  const k = z / v.zoom;
  return { zoom: z, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k };
}

/** The view that shows the whole `w` x `h` mm paper centred in a `cw` x `ch` px canvas. */
export function fitView(w: number, h: number, cw: number, ch: number): SheetView {
  const zoom = clamp(Math.min((cw - 2 * FIT_MARGIN) / w, (ch - 2 * FIT_MARGIN) / h));
  return { zoom, x: (cw - w * zoom) / 2, y: (ch - h * zoom) / 2 };
}

/** Wheel delta in px whatever the device reports (lines, pages or pixels). */
function wheelPx(e: WheelEvent, page: number) {
  const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? page : 1;
  return { dx: e.deltaX * k, dy: e.deltaY * k };
}

export interface SheetViewApi {
  view: SheetView | null;
  /** Zoom as a percentage of the printed size. */
  percent: number;
  fit(): void;
  /** Zooms to `zoom` (px per mm) about a canvas point, the canvas centre by default. */
  zoomTo(zoom: number, at?: { x: number; y: number }): void;
  zoomBy(factor: number, at?: { x: number; y: number }): void;
  /** Callback ref for the canvas element: the listeners attach when it mounts, not when the tab does. */
  canvasRef: (el: HTMLDivElement | null) => void;
  panning: boolean;
  spaceHeld: boolean;
  handlers: {
    onPointerDownCapture: (e: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerMove: (e: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerUp: (e: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerCancel: (e: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerEnter: () => void;
    onPointerLeave: () => void;
    onAuxClick: (e: React.MouseEvent) => void;
  };
}

/** Pan and zoom state for a `w` x `h` mm sheet; `fitKey` changes when the sheet should be fitted again. */
export function useSheetView(w: number, h: number, fitKey: string): SheetViewApi {
  // The tab shows a loading state or the new-drawing card first, so the canvas mounts later than the hook.
  const [canvas, setCanvas] = useState<HTMLDivElement | null>(null);
  const canvasEl = useRef<HTMLDivElement | null>(null);
  const canvasRef = useCallback((el: HTMLDivElement | null) => {
    canvasEl.current = el;
    setCanvas(el);
  }, []);
  const [view, setView] = useState<SheetView | null>(null);
  // While true the view follows the canvas size; any zoom or pan by the user ends it.
  const fitted = useRef(true);
  const size = useRef({ w, h });
  size.current = { w, h };

  const canvasSize = () => {
    const el = canvasEl.current;
    return el ? { cw: el.clientWidth, ch: el.clientHeight } : { cw: 0, ch: 0 };
  };

  const fit = useCallback(() => {
    const { cw, ch } = canvasSize();
    if (!cw || !ch) return;
    fitted.current = true;
    setView(fitView(size.current.w, size.current.h, cw, ch));
  }, []);

  const zoomTo = useCallback((zoom: number, at?: { x: number; y: number }) => {
    const { cw, ch } = canvasSize();
    fitted.current = false;
    setView((v) => (v ? zoomAbout(v, zoom, at?.x ?? cw / 2, at?.y ?? ch / 2) : v));
  }, []);

  const zoomBy = useCallback((factor: number, at?: { x: number; y: number }) => {
    const { cw, ch } = canvasSize();
    fitted.current = false;
    setView((v) => (v ? zoomAbout(v, v.zoom * factor, at?.x ?? cw / 2, at?.y ?? ch / 2) : v));
  }, []);

  // Fit when the sheet opens and whenever its paper changes size.
  useLayoutEffect(() => {
    fit();
  }, [fitKey, w, h, fit, canvas]);

  // Keep fitting while the canvas resizes; otherwise keep the middle of the view where it was.
  useEffect(() => {
    const el = canvas;
    if (!el || typeof ResizeObserver === "undefined") return;
    let last = { cw: el.clientWidth, ch: el.clientHeight };
    const ro = new ResizeObserver(() => {
      const now = { cw: el.clientWidth, ch: el.clientHeight };
      if (!now.cw || !now.ch) return;
      if (fitted.current || !last.cw) fit();
      else {
        const dx = (now.cw - last.cw) / 2;
        const dy = (now.ch - last.ch) / 2;
        setView((v) => (v ? { ...v, x: v.x + dx, y: v.y + dy } : v));
      }
      last = now;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit, canvas]);

  // Native and non-passive, so preventDefault works: no page zoom, no scrolling, no warning.
  useEffect(() => {
    const el = canvas;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const { dx, dy } = wheelPx(e, r.height);
      fitted.current = false;
      if (e.shiftKey && !e.ctrlKey && !e.metaKey) {
        // Shift+wheel scrolls sideways, as in every document viewer.
        setView((v) => (v ? { ...v, x: v.x - (dy || dx) } : v));
        return;
      }
      if (!e.ctrlKey && Math.abs(dx) > Math.abs(dy)) {
        // A sideways swipe on a trackpad pans.
        setView((v) => (v ? { ...v, x: v.x - dx } : v));
        return;
      }
      // About 16 % per mouse notch (100 px), with or without Ctrl. A trackpad
      // pinch arrives as Ctrl+wheel with deltas of a few px, so it gets a
      // steeper rate to keep up with the fingers.
      const pinch = e.ctrlKey && Math.abs(dy) < 50;
      const factor = Math.exp(-Math.max(-300, Math.min(300, dy)) * (pinch ? 0.01 : 0.0015));
      const cx = e.clientX - r.left;
      const cy = e.clientY - r.top;
      setView((v) => (v ? zoomAbout(v, v.zoom * factor, cx, cy) : v));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [canvas]);

  // ---------------------------------------------------------------- panning
  const [panning, setPanning] = useState(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const pan = useRef<{ id: number; x: number; y: number } | null>(null);
  const inside = useRef(false);
  const space = useRef(false);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code !== "Space" || !inside.current || isEditableTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      // Over the canvas Space is the hand tool; it must not press a focused button or scroll.
      e.preventDefault();
      if (!space.current) {
        space.current = true;
        setSpaceHeld(true);
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code !== "Space" || !space.current) return;
      space.current = false;
      setSpaceHeld(false);
    };
    const reset = () => {
      space.current = false;
      setSpaceHeld(false);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", reset);
    };
  }, []);

  const touches = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ cx: number; cy: number; spread: number } | null>(null);
  const palm = useRef(new PalmGuard());

  const spreadOf = () => {
    const [a, b] = [...touches.current.values()];
    return { cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, spread: Math.hypot(b.x - a.x, b.y - a.y) };
  };

  const endPan = (e: ReactPointerEvent<HTMLDivElement>) => {
    palm.current.notePen(e, "up");
    if (isTouch(e)) {
      touches.current.delete(e.pointerId);
      if (touches.current.size < 2) {
        pinch.current = null;
        if (touches.current.size === 0) setPanning(false);
      }
      safeReleaseCapture(e.currentTarget, e.pointerId);
    }
    if (!pan.current || pan.current.id !== e.pointerId) return;
    safeReleaseCapture(e.currentTarget, e.pointerId);
    pan.current = null;
    setPanning(false);
  };

  const handlers: SheetViewApi["handlers"] = {
    // Capture phase, so a pan or two-finger pinch never reaches the sheet's tools underneath.
    onPointerDownCapture: (e) => {
      palm.current.notePen(e, "down");
      if (isPen(e)) {
        // Prevent iPadOS Safari Scribble / selection loupe on the drawing sheet, unless tapping an active text editor.
        if (!isEditableTarget(e.target)) e.preventDefault();
      }
      if (isTouch(e)) {
        if (palm.current.isPalmTouch(e, touches.current.size + 1)) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (touches.current.size === 2) {
          e.preventDefault();
          e.stopPropagation();
          pan.current = null;
          for (const id of touches.current.keys()) safeSetCapture(e.currentTarget, id);
          pinch.current = spreadOf();
          setPanning(true);
          return;
        }
      }
      const onDesk = e.target === e.currentTarget;
      const wantsPan = e.button === 1 || (e.button === 0 && (space.current || onDesk));
      if (!wantsPan) return;
      e.preventDefault();
      e.stopPropagation();
      safeSetCapture(e.currentTarget, e.pointerId);
      pan.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
      setPanning(true);
    },
    onPointerMove: (e) => {
      palm.current.notePen(e, "move");
      if (isTouch(e) && touches.current.has(e.pointerId)) {
        const t = touches.current.get(e.pointerId)!;
        t.x = e.clientX;
        t.y = e.clientY;
        if (pinch.current && touches.current.size >= 2) {
          const now = spreadOf();
          const prev = pinch.current;
          const dx = now.cx - prev.cx;
          const dy = now.cy - prev.cy;
          const rect = e.currentTarget.getBoundingClientRect();
          const factor = now.spread > 0 && prev.spread > 0 ? now.spread / prev.spread : 1;
          fitted.current = false;
          setView((v) => {
            if (!v) return v;
            const panned = { ...v, x: v.x + dx, y: v.y + dy };
            return factor !== 1 ? zoomAbout(panned, panned.zoom * factor, now.cx - rect.left, now.cy - rect.top) : panned;
          });
          pinch.current = now;
          return;
        }
      }
      const p = pan.current;
      if (!p || p.id !== e.pointerId) return;
      const dx = e.clientX - p.x;
      const dy = e.clientY - p.y;
      p.x = e.clientX;
      p.y = e.clientY;
      if (!dx && !dy) return;
      fitted.current = false;
      setView((v) => (v ? { ...v, x: v.x + dx, y: v.y + dy } : v));
    },
    onPointerUp: endPan,
    onPointerCancel: endPan,
    onPointerEnter: () => {
      inside.current = true;
    },
    onPointerLeave: () => {
      inside.current = false;
    },
    // Middle-click pastes on Linux and starts autoscroll on Windows.
    onAuxClick: (e) => {
      if (e.button === 1) e.preventDefault();
    },
  };

  const percent = view ? Math.round((view.zoom / PX_PER_MM) * 100) : 100;
  return { view, percent, fit, zoomTo, zoomBy, canvasRef, panning, spaceHeld, handlers };
}

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

/** The desk and the paper on it; `children` draw the sheet at its CSS size, `overlay` floats over the desk. */
export function SheetCanvas({ api, width, height, label, children, overlay }: { api: SheetViewApi; width: number; height: number; label: string; children: ReactNode; overlay?: ReactNode }) {
  const v = api.view;
  return (
    <div
      ref={api.canvasRef}
      className={cx("drawing-canvas", "dt-canvas", api.spaceHeld && "is-pan-ready", api.panning && "is-panning")}
      role="region"
      aria-label={label}
      // Focus comes back here when the in-place note editor closes, so Esc and the sheet's keys keep working.
      tabIndex={-1}
      {...api.handlers}
    >
      <div
        className="dt-paper"
        style={v ? { width: width * v.zoom, height: height * v.zoom, transform: `translate(${v.x}px, ${v.y}px)` } : { width: 0, height: 0, visibility: "hidden" }}
      >
        {children}
      </div>
      {overlay}
    </div>
  );
}
