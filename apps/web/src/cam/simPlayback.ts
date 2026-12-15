/**
 * Pure simulation playback stepping: advances moves proportionally to elapsed
 * wall-clock time (`dtSec`) and the chosen playback speed multiplier (`1×`, `5×`,
 * `20×`, `100×`, `500×`), accumulating fractional moves without queuing
 * overlapping seeks while a worker seek is still in flight.
 */

/** Moves per second at `1×` speed (20× = 300 moves/s, matching 5 moves/frame at 60 fps). */
export const SIM_BASE_MOVES_PER_SEC = 15;

/** Upper bound on a single frame's delta time (seconds) so backgrounded tabs do not jump. */
export const SIM_MAX_DT_SEC = 0.25;

export interface PlaybackStep {
  /** Next move index to seek to, or `null` if no seek should be dispatched on this frame. */
  nextIndex: number | null;
  /** Remaining fractional move accumulator to carry into the next frame. */
  accum: number;
  /** True once playback has reached `total`. */
  done: boolean;
}

export function stepSimPlayback(
  currentIndex: number,
  total: number,
  speed: number,
  dtSec: number,
  accum: number,
  seekInFlight: boolean,
): PlaybackStep {
  if (total <= 0 || currentIndex >= total) {
    return { nextIndex: null, accum: 0, done: true };
  }
  const dt = Math.min(SIM_MAX_DT_SEC, Math.max(0, dtSec));
  const rate = Math.max(0, speed) * SIM_BASE_MOVES_PER_SEC;
  const nextAccum = accum + rate * dt;
  if (seekInFlight) {
    // Accumulate elapsed progress while waiting for the current seek, without queuing another seek.
    return { nextIndex: null, accum: Math.min(nextAccum, total - currentIndex), done: false };
  }
  const whole = Math.floor(nextAccum);
  if (whole < 1) {
    return { nextIndex: null, accum: nextAccum, done: false };
  }
  const nextIndex = Math.min(total, currentIndex + whole);
  const done = nextIndex >= total;
  return {
    nextIndex,
    accum: done ? 0 : nextAccum - whole,
    done,
  };
}
