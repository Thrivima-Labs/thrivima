/**
 * Apple Pencil / stylus ergonomics and palm rejection for iPadOS Safari and
 * other pen-capable tablets.
 *
 * Key iPadOS behaviours handled here:
 * - Apple Pencil fires PointerEvent with pointerType === "pen" and button === 0,
 *   including hover moves (buttons === 0) on iPad Pro / Air models with Hover.
 * - Resting a palm on the screen while hovering or drawing fires single-finger
 *   pointerType === "touch" events; PalmGuard rejects those stray touches while
 *   still allowing deliberate two-finger pinch-zoom / pan gestures.
 * - Safari throws NotFoundError from setPointerCapture when palm rejection
 *   cancels a pointer mid-flight, so capture calls are guarded.
 * - High-refresh iPad Pro screens deliver intermediate stylus points via
 *   getCoalescedEvents(), giving smooth 120/240 Hz strokes.
 */

export interface StylusPointerLike {
  pointerId: number;
  pointerType: string;
  buttons?: number;
  timeStamp?: number;
}

/** Reject stray single-finger palm touches for this long after pen activity or hover (ms). */
export const PALM_REJECT_MS = 600;

export const isPen = (e: { pointerType: string }): boolean => e.pointerType === "pen";
export const isTouch = (e: { pointerType: string }): boolean => e.pointerType === "touch";
/** Touch and Apple Pencil both lack a physical right-click button, so long-press opens context menus. */
export const isTouchOrPen = (e: { pointerType: string }): boolean => e.pointerType === "touch" || e.pointerType === "pen";

/** High-frequency stylus points when the browser exposes them, else the event itself. */
export function coalescedEvents(e: PointerEvent): readonly PointerEvent[] {
  const list = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : null;
  return list && list.length > 0 ? list : [e];
}

export function safeSetCapture(el: Element | null | undefined, pointerId: number): void {
  if (!el || typeof el.setPointerCapture !== "function") return;
  try {
    el.setPointerCapture(pointerId);
  } catch {
    /* Safari throws when palm rejection or a system gesture cancels the pointer */
  }
}

export function safeReleaseCapture(el: Element | null | undefined, pointerId: number): void {
  if (!el || typeof el.hasPointerCapture !== "function" || typeof el.releasePointerCapture !== "function") return;
  try {
    if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
  } catch {
    /* already released */
  }
}

/**
 * Stateful palm-rejection guard shared by canvas controllers (3D viewport,
 * 2D sketcher, 3D voice marks, 2D drawing sheet).
 */
export class PalmGuard {
  private activePen: number | null = null;
  private lastPenAt = -Infinity;
  private readonly rejectMs: number;

  constructor(rejectMs = PALM_REJECT_MS) {
    this.rejectMs = rejectMs;
  }

  /** Record pen press, drag or Apple Pencil hover. */
  notePen(e: StylusPointerLike, phase: "down" | "move" | "up", now = performance.now()): void {
    if (!isPen(e)) return;
    this.lastPenAt = now;
    if (phase === "down") this.activePen = e.pointerId;
    else if (phase === "up" && this.activePen === e.pointerId) this.activePen = null;
  }

  /** True while an Apple Pencil tip is down on the glass. */
  get penDown(): boolean {
    return this.activePen !== null;
  }

  /** True while a pen is down or was hovering/drawing within the palm-rejection window. */
  penRecent(now = performance.now()): boolean {
    return this.activePen !== null || now - this.lastPenAt <= this.rejectMs;
  }

  /**
   * True when a touch event looks like a resting palm rather than deliberate navigation:
   * - While the Pencil tip is down on the glass, reject all touch contacts.
   * - Shortly after Pencil hover or lift, reject stray single-finger contacts while
   *   still allowing two-finger pinch-zoom / pan (`activeTouches >= 2`).
   */
  isPalmTouch(e: { pointerType: string }, activeTouches = 1, now = performance.now()): boolean {
    if (!isTouch(e)) return false;
    if (this.activePen !== null) return true;
    return activeTouches <= 1 && now - this.lastPenAt <= this.rejectMs;
  }

  reset(): void {
    this.activePen = null;
  }
}
