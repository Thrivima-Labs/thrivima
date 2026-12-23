import { useCallback, useSyncExternalStore } from "react";

/** Whether a media query matches, live. False where matchMedia is missing (tests, old engines). */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (typeof window === "undefined" || !window.matchMedia) return () => {};
      const mq = window.matchMedia(query);
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => (typeof window !== "undefined" && !!window.matchMedia ? window.matchMedia(query).matches : false),
    () => false,
  );
}

/**
 * Phones (plan: mobile pass): portrait up to 599 px wide, and a phone on its
 * side, which is wider but under 500 px tall with a finger for a pointer. The
 * same list is in styles/mobile.css; keep them together.
 */
export const PHONE_QUERY = "(max-width: 599px), (pointer: coarse) and (max-height: 499px)";
/** Tablets: 600 to 1023 px wide, not already a phone on its side. */
export const TABLET_QUERY = "(min-width: 600px) and (max-width: 1023px) and (min-height: 500px)";
/**
 * A phone held sideways: sheets sit at the right, beside the model, instead of under it. The width is asked for too:
 * on Android the keyboard makes an upright phone's page wider than it is tall (360 by 300). Every stylesheet asks the same.
 */
export const PHONE_LANDSCAPE_QUERY = "(pointer: coarse) and (max-height: 499px) and (orientation: landscape) and (min-width: 560px)";
/** Phone or tablet: docks overlay the model and the floating chat bar hosts the Assistant. */
export const COMPACT_QUERY = `${PHONE_QUERY}, ${TABLET_QUERY}`;

export const usePhone = (): boolean => useMediaQuery(PHONE_QUERY);
export const useTablet = (): boolean => useMediaQuery(TABLET_QUERY);
/** Phone or tablet: docks overlay the model and only one of them is open at a time. */
export const useCompact = (): boolean => useMediaQuery(COMPACT_QUERY);
