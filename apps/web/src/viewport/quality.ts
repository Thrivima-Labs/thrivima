/**
 * Progressive quality (plan §3.12): how many pixels the canvas draws, and
 * when the view gives some up to keep moving at 60 fps.
 */

/** The drawing buffer stays under this many device pixels (about a 4K screen). */
export const MAX_BUFFER_PIXELS = 8.3e6;

/**
 * The pixel ratio to draw at: the screen's, at most 2, and no more than
 * keeps the buffer under MAX_BUFFER_PIXELS. `degraded` (the frame guard
 * tripped) draws at 1 while the view moves.
 */
export function targetDpr(deviceRatio: number, cssW: number, cssH: number, degraded = false): number {
  let dpr = Math.min(deviceRatio > 0 ? deviceRatio : 1, 2);
  const area = Math.max(1, cssW * cssH);
  dpr = Math.min(dpr, Math.sqrt(MAX_BUFFER_PIXELS / area));
  if (degraded) dpr = Math.min(dpr, 1);
  // Never so low that edges turn to mush, even on a wall-sized canvas.
  return Math.max(0.5, dpr);
}

/** Frames, while moving, the guard looks at. */
export const GUARD_WINDOW = 30;
/** A median frame slower than this, ms, means the view cannot hold 60 fps at full resolution. */
export const GUARD_SLOW_MS = 20;
/** Still for this long, ms, the view draws at full resolution again. */
export const GUARD_RECOVER_MS = 1000;

/**
 * The 60 fps guard (plan §3.12). While the user moves the view it keeps the
 * last GUARD_WINDOW frame times; when their median passes GUARD_SLOW_MS it
 * degrades (the view draws at DPR 1) until GUARD_RECOVER_MS of stillness.
 * Short programmatic moves (a 300 ms view animation) cannot fill the window
 * at 60 fps, so only sustained dragging trips it.
 */
export class FrameGuard {
  degraded = false;
  private times: number[] = [];
  private last = -Infinity;
  private lastMoving = -Infinity;

  /**
   * One animation frame at `now`; `moving` when the user is moving the view.
   * Returns true when `degraded` changed, so the caller re-applies the pixel ratio.
   */
  frame(now: number, moving: boolean): boolean {
    const prev = this.last;
    this.last = now;
    if (moving) {
      // The first frame of a motion carries the idle gap before it.
      if (now - this.lastMoving < 100) {
        this.times.push(now - prev);
        if (this.times.length > GUARD_WINDOW) this.times.shift();
      }
      this.lastMoving = now;
      if (!this.degraded && this.times.length === GUARD_WINDOW && median(this.times) > GUARD_SLOW_MS) {
        this.degraded = true;
        return true;
      }
      return false;
    }
    if (now - this.lastMoving >= GUARD_RECOVER_MS) {
      this.times.length = 0;
      if (this.degraded) {
        this.degraded = false;
        return true;
      }
    }
    return false;
  }
}

export function median(xs: readonly number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * A phone (ui/lib/media PHONE_QUERY with a coarse pointer): the view drops its
 * costliest extras there, ambient occlusion and MSAA, and keeps DPR 2 at most.
 * Read when the view is made and as AO is re-checked; desktops never match.
 */
export function isPhoneScreen(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(pointer: coarse)").matches && window.matchMedia("(max-width: 599px), (max-height: 499px)").matches;
}
