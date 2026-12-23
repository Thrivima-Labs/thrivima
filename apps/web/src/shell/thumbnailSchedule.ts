/**
 * When the home-page thumbnail of an open document is taken (thumbnails.ts).
 *
 * A capture draws the whole scene once more and reads it back, on the main
 * thread. On a 266-part robot under a software GL that is seconds, and the
 * old schedule (2 s after every edit, then every 12 s) put those seconds
 * right after the user's clicks. Now a capture waits until the user has left
 * the page alone for a while and the browser is idle, never comes sooner
 * than a multiple of what the last one cost, and a costly scene is drawn at
 * half size. A document whose capture is very slow is pictured rarely: the
 * card can be a few minutes stale, the user is never kept waiting.
 *
 * On a phone's simple view a design is made in one go and left right after,
 * and its card with no picture reads as a design that was lost. There the
 * finished design is owed a picture at once, and one that is still being made
 * gets none (`owed` and `held`).
 */

/** Full and reduced picture sizes (CSS px of the card are about 240 wide; 480 keeps it sharp at DPR 2). */
export const FULL = { w: 480, h: 300 } as const;
export const SMALL = { w: 240, h: 150 } as const;

/** No input for this long before a capture (ms). */
export const QUIET_MS = 4000;
/** An edit settles for this long first (ms). */
export const SETTLE_MS = 2000;
/** A finished design that is owed its picture waits only this long: the view is still moving to fit it (ms). */
export const OWED_MS = 900;
/** After a try that found nothing to picture, the next one comes this much later, and each further one twice that (ms). */
export const BLANK_RETRY_MS = 2500;
/** Never more often than this (ms). */
export const MIN_INTERVAL_MS = 20_000;
/** A capture this slow (ms) is taken at half size from then on. */
export const SLOW_MS = 150;
/** At most this share of the time goes to captures: the next waits `cost / BUDGET`. */
export const BUDGET = 0.02;
/** However slow, a document with changes gets a new picture this often (ms). */
export const MAX_INTERVAL_MS = 10 * 60_000;

export interface ThumbnailState {
  /** ms the last capture blocked the page; null before the first. */
  cost: number | null;
  /** When the last capture ran (ms, page clock); -Infinity before the first. */
  lastAt: number;
  /** When the user last pressed, typed or scrolled. */
  lastInputAt: number;
  /** When the document last changed. */
  lastChangeAt: number;
  /** A change (or the opening) not yet pictured. */
  dirty: boolean;
  /** Finished and not pictured, and whoever made it may go at any moment: neither input nor the last capture's cost holds this one up. */
  owed?: boolean;
  /** A request is still changing it, and what it has done may yet be taken back: no picture until it ends. */
  held?: boolean;
}

/** How long to wait between captures after one that cost `cost` ms. */
export function minInterval(cost: number | null): number {
  if (cost == null) return 0;
  return Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, cost / BUDGET));
}

/** Whether a capture may run now; otherwise how long until it is worth asking again (ms). */
export function captureDue(s: ThumbnailState, now: number): { due: true } | { due: false; retryIn: number } {
  if (!s.dirty || s.held) return { due: false, retryIn: Infinity };
  if (s.owed) {
    const wait = s.lastChangeAt + OWED_MS - now;
    return wait <= 0 ? { due: true } : { due: false, retryIn: wait };
  }
  const waits = [
    s.lastChangeAt + SETTLE_MS - now,
    s.lastInputAt + QUIET_MS - now,
    s.lastAt + minInterval(s.cost) - now,
  ];
  const wait = Math.max(...waits);
  return wait <= 0 ? { due: true } : { due: false, retryIn: Math.max(250, wait) };
}

/** The picture size for a scene whose last capture cost `cost` ms. */
export const captureSize = (cost: number | null) => (cost != null && cost > SLOW_MS ? SMALL : FULL);

/** `graphicad.thumbnails` = "legacy" brings back the old schedule (2 s after a change, then every 12 s), for measuring the difference. */
export function legacySchedule(): boolean {
  try {
    return localStorage.getItem("graphicad.thumbnails") === "legacy";
  } catch {
    return false;
  }
}
