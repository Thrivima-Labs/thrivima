/**
 * Contract C11 (producer S1): the main viewport the user last worked in, for
 * code outside the tab that owns it (S4 thumbnails, S6 comment fly-to).
 */
import type { ViewportHandle } from "./types";

// Mounted viewports, least recently focused first: the active one is last,
// and unmounting it hands over to the one used before it.
const order: ViewportHandle[] = [];

/** The most recently focused mounted viewport, or null when none is mounted. */
export function getActiveViewport(): ViewportHandle | null {
  return order.at(-1) ?? null;
}

/**
 * Called by the Viewport. A newly mounted view becomes active only when no
 * other is mounted, so a transient one (the 3D-diff modal) does not take
 * over the tab underneath until the user works in it.
 */
export function mountViewport(h: ViewportHandle): void {
  if (!order.includes(h)) order.unshift(h);
}

/** Called by the Viewport on pointer down or focus inside it. */
export function focusViewport(h: ViewportHandle): void {
  const i = order.indexOf(h);
  if (i < 0 || i === order.length - 1) return;
  order.splice(i, 1);
  order.push(h);
}

/** Called by the Viewport when it unmounts. */
export function unmountViewport(h: ViewportHandle): void {
  const i = order.indexOf(h);
  if (i >= 0) order.splice(i, 1);
}

const modelReadySubs = new Set<() => void>();

/** Called by Viewport whenever non-empty 3D geometry commits to the scene (S4 thumbnails). */
export function notifyViewportModelReady(): void {
  for (const fn of [...modelReadySubs]) fn();
}

/** Subscribe to Viewport non-empty geometry updates (returns unsubscribe function). */
export function onViewportModelReady(fn: () => void): () => void {
  modelReadySubs.add(fn);
  return () => {
    modelReadySubs.delete(fn);
  };
}
