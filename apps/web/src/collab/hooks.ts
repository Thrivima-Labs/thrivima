/** Small hooks the collaboration panels share. */
import { useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * The current time, refreshed every `intervalMs` while mounted, so relative
 * times ("2 min ago") in a panel that stays open do not go stale.
 */
export function useNow(intervalMs = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

/** A ref that always holds the latest value: callbacks read it without becoming effect dependencies. */
export function useLatest<T>(value: T) {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}

/**
 * Focuses the element with `id` after the next render: where focus goes back
 * to when an inline composer closes and the button that opened it returns.
 */
export function focusSoon(id: string, frames = 10): void {
  // React may commit a frame or two later when the change came after an await; look again until it has.
  requestAnimationFrame(() => {
    const el = document.getElementById(id);
    if (el) el.focus({ preventScroll: true });
    else if (frames > 0) focusSoon(id, frames - 1);
  });
}

/** Marks an element for a moment (a deep link's target, a thread picked from its pin): the `is-flash` class. */
export function flash(el: Element, ms = 1600): void {
  el.classList.remove("is-flash");
  // Restart the animation when the same element is flashed again.
  void (el as HTMLElement).offsetWidth;
  el.classList.add("is-flash");
  setTimeout(() => el.classList.remove("is-flash"), ms);
}
